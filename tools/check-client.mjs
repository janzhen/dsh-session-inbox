/**
 * Offline smoke harness for the Session inbox client half.
 *
 * The client bundle is a plain script that registers a factory with the browser's
 * module loader, and its one seat renders inside the shipped app. That seat is
 * not reachable from a bare Node process, and this environment has no browser
 * automation, so this harness supplies the smallest fakes that let the real
 * `client.js` run unmodified:
 *
 *   - `window.__ModuleLoader__`, `document`, `localStorage` and the event targets
 *     the bundle touches — the storage document is a watched ledger rather than a
 *     convenience: the plugin owns exactly one document, the recent list, and the
 *     ledger is how "exactly one, read once, written only on a real change" is
 *     held to;
 *   - a hook runtime that renders a component function again on demand, which is
 *     how a test changes the fakes it feeds in and asks for another pass;
 *   - a `ctx` that records slot registrations, injections, dictionaries, host
 *     lookups and the effects `apply()` installs.
 *
 * What it checks: the single registration and its absent inject face, the
 * dictionaries, admission and the notice rule behind the recent list, the cap that
 * list keeps and the panel's own ceiling over it, what archiving and clearing each
 * do to it, the one document it is kept in, group precedence and every row mark,
 * the count's type and number — and the sentence the panel head, the tooltip and
 * the accessible name share — with the recent list kept out of that number, the
 * corner's one mark and the absence of anything beside it, and the measured panel
 * placement. It does not check pixels or real app integration — that stays with
 * the browser.
 *
 * Run: node tools/check-client.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const CLIENT_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'client.js');
const DOCK_SLOT = 'shell.overlay';
/** The one document the plugin keeps: the recent list's ordered identities. */
const RECENT_KEY = 'dsh-session-inbox:recent';

let checks = 0;
let failures = 0;

function ok(condition, label) {
  checks += 1;
  if (condition === true) console.log('  ok   ' + label);
  else {
    failures += 1;
    console.log('  FAIL ' + label);
  }
}

function eq(actual, expected, label) {
  checks += 1;
  if (JSON.stringify(actual) === JSON.stringify(expected)) console.log('  ok   ' + label);
  else {
    failures += 1;
    console.log('  FAIL ' + label + '\n         expected ' + JSON.stringify(expected) + '\n         actual   ' + JSON.stringify(actual));
  }
}

/** A monotonic clock, so a row's relative time never depends on how fast the suite runs. */
let clock = 1700000000000;
Date.now = () => (clock += 1000);

// ---------------------------------------------------------------------------
// Hook runtime: state, refs and dependency-compared effects survive re-renders.
// ---------------------------------------------------------------------------

const hookRuntime = { current: null };

function createRoot(component, initialProps) {
  const hooks = [];
  let props = initialProps;
  let index = 0;
  let pending = [];
  let dirty = false;

  const runtime = {
    useState(initial) {
      const at = index;
      index += 1;
      if (hooks[at] === undefined) hooks[at] = { value: typeof initial === 'function' ? initial() : initial };
      const slot = hooks[at];
      return [slot.value, (next) => {
        const value = typeof next === 'function' ? next(slot.value) : next;
        if (Object.is(value, slot.value) === true) return;
        slot.value = value;
        dirty = true;
      }];
    },
    useRef(initial) {
      const at = index;
      index += 1;
      if (hooks[at] === undefined) hooks[at] = { current: initial };
      return hooks[at];
    },
    useEffect(effect, deps) {
      const at = index;
      index += 1;
      const slot = hooks[at];
      const changed = slot === undefined
        || deps === undefined
        || slot.deps === undefined
        || deps.length !== slot.deps.length
        || deps.some((value, position) => Object.is(value, slot.deps[position]) === false);
      if (changed === false) return;
      hooks[at] = { deps: deps === undefined ? undefined : deps.slice(), cleanup: slot === undefined ? undefined : slot.cleanup, effect };
      pending.push(at);
    },
  };

  const render = (nextProps) => {
    if (nextProps !== undefined) props = nextProps;
    index = 0;
    pending = [];
    const outer = hookRuntime.current;
    hookRuntime.current = runtime;
    let element;
    try {
      element = component(props);
    } finally {
      hookRuntime.current = outer;
    }
    for (const at of pending) {
      const slot = hooks[at];
      if (typeof slot.cleanup === 'function') slot.cleanup();
      slot.cleanup = undefined;
      const cleanup = slot.effect();
      slot.cleanup = typeof cleanup === 'function' ? cleanup : undefined;
    }
    dirty = false;
    return element;
  };

  render();
  return {
    render,
    /**
     * Render once — the catalog and status the fakes feed in are plain mutable
     * values, so a test that changed them must be able to ask for a pass — then
     * keep rendering while state setters ask for more (bounded, so a loop is loud).
     */
    flush(limit = 25) {
      render();
      let passes = 0;
      while (dirty === true && passes < limit) {
        render();
        passes += 1;
      }
      if (dirty === true) throw new Error('render loop did not settle');
      return passes;
    },
  };
}

const React = {
  createElement(type, config, ...children) {
    const flat = [];
    for (const child of children) {
      if (Array.isArray(child) === true) flat.push(...child.flat(Infinity).filter((item) => item !== null && item !== undefined && item !== false));
      else if (child !== null && child !== undefined && child !== false) flat.push(child);
    }
    // A ref is how the placement pass reaches the box it measured. There is no
    // DOM here, so the ref is handed the smallest node that can answer
    // `getBoundingClientRect`: whatever box the current test put under this
    // element's class name, or a zero box — which the pass reads as "nothing to
    // measure yet" and leaves alone.
    if (config !== undefined && config.ref !== undefined && config.ref !== null) {
      config.ref.current = { getBoundingClientRect: () => boxes.get(config.className) ?? ZERO_BOX };
    }
    return { $$element: true, type, props: Object.assign({}, config, { children: flat }) };
  },
  useState(initial) { return hookRuntime.current.useState(initial); },
  useRef(initial) { return hookRuntime.current.useRef(initial); },
  useEffect(effect, deps) { return hookRuntime.current.useEffect(effect, deps); },
  // Nothing is ever painted here, so a layout effect is just an effect.
  useLayoutEffect(effect, deps) { return hookRuntime.current.useEffect(effect, deps); },
};

/**
 * The boxes a laid-out page would report, keyed by element class name. The
 * placement pass is pure arithmetic over these, so a test states the geometry
 * it wants to check instead of imitating a browser.
 */
const ZERO_BOX = { top: 0, right: 0, bottom: 0, left: 0, width: 0, height: 0 };
const boxes = new Map();

/** Replace the box table; `{ left, top, width, height }` per class name. */
function useBoxes(next) {
  boxes.clear();
  for (const [className, box] of Object.entries(next === undefined ? {} : next)) {
    boxes.set(className, {
      left: box.left,
      top: box.top,
      width: box.width,
      height: box.height,
      right: box.left + box.width,
      bottom: box.top + box.height,
    });
  }
}

/** The layout viewport the placement pass reads, and clamps into. */
function useViewport(width, height) {
  for (const target of [document.documentElement, window]) {
    target.clientWidth = width;
    target.clientHeight = height;
    target.innerWidth = width;
    target.innerHeight = height;
  }
}

// ---------------------------------------------------------------------------
// Browser and Cordis stand-ins.
// ---------------------------------------------------------------------------

/**
 * A storage document that logs every touch. The plugin owns exactly one document —
 * the recent list's ordered identities — so the sections below read this ledger
 * rather than treating it as scenery: which keys were opened, how many times, and
 * what was written are all part of what is being checked.
 */
function createStorage(seed) {
  const map = new Map(Object.entries(seed === undefined ? {} : seed));
  const touched = [];
  return {
    getItem: (key) => {
      touched.push('getItem ' + key);
      return map.has(key) === true ? map.get(key) : null;
    },
    setItem: (key, value) => {
      touched.push('setItem ' + key);
      map.set(key, String(value));
    },
    removeItem: (key) => {
      touched.push('removeItem ' + key);
      map.delete(key);
    },
    clear: () => {
      touched.push('clear');
      map.clear();
    },
    key: (at) => [...map.keys()][at] ?? null,
    get length() { return map.size; },
    touched,
  };
}

function createDocument() {
  const head = {
    children: [],
    appendChild(node) { head.children.push(node); },
    removeChild(node) {
      const at = head.children.indexOf(node);
      if (at !== -1) head.children.splice(at, 1);
    },
  };
  return {
    head,
    // The layout viewport: the placement pass reads it, and a test resizes it.
    documentElement: { clientWidth: 1280, clientHeight: 800 },
    hasFocus: () => false,
    createElement(tag) {
      return {
        tag,
        attributes: {},
        textContent: '',
        setAttribute(name, value) { this.attributes[name] = value; },
        remove() { head.removeChild(this); },
      };
    },
    querySelector: () => null,
  };
}

function define(name, value) {
  try {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  } catch (error) {
    globalThis[name] = value;
  }
}

/** Point the page's storage at another document, the way a fresh page load would. */
function useStorage(storage) {
  define('localStorage', storage);
}

const harnessNotifications = [];
class FakeNotification {
  constructor(title, options) {
    this.title = title;
    this.options = options;
    this.closed = false;
    this.onclick = null;
    harnessNotifications.push(this);
  }
  static permission = 'granted';
  static requestPermission() { return Promise.resolve('granted'); }
  close() { this.closed = true; }
}

/** Load the real bundle once; every `apply` below runs against these fakes. */
function loadPlugin(options) {
  const listeners = [];
  const documentStub = createDocument();
  const window = {
    __ModuleLoader__: { load() {} },
    addEventListener(type, listener) { listeners.push({ type, listener }); },
    removeEventListener(type, listener) {
      const at = listeners.findIndex((entry) => entry.listener === listener);
      if (at !== -1) listeners.splice(at, 1);
    },
    focus() {},
    matchMedia: () => ({ matches: false }),
    innerWidth: 1280,
    innerHeight: 800,
  };
  define('window', window);
  define('document', documentStub);
  define('Notification', FakeNotification);
  useStorage(createStorage());
  let captured;
  window.__ModuleLoader__.load = (definition) => { captured = definition; };
  vm.runInThisContext(readFileSync(CLIENT_PATH, 'utf8'), { filename: 'client.js' });
  if (captured === undefined) throw new Error('the bundle registered no factory');
  // Shipped artwork is faked as a marker component: enough to prove which path the
  // plugin takes, without reimplementing the icon set in the harness. Every row mark
  // the dock draws comes from `StateDot`, including the recent list's idle step.
  const artwork = options !== undefined && options.bareArtwork === true ? {} : {
    StateDot: function StateDot(props) {
      return React.createElement('span', { 'data-shipped': 'state-dot', 'data-state': props.state, 'data-appearance': props.appearance });
    },
  };
  const required = [];
  const exports = captured.factory((id) => {
    required.push(id);
    if (id === 'react') return React;
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return artwork;
    throw new Error('unexpected module request: ' + id);
  });
  return { exports, listeners, required, document: documentStub, window };
}

/** One `ctx` recording every registration, injection, dictionary, lookup and effect. */
function createCtx() {
  const registrations = [];
  const injections = [];
  const labels = [];
  const dictionaries = {};
  const opened = [];
  const gets = [];
  const cleanups = [];
  const ctx = {
    effect(callback, label) {
      labels.push(label);
      const cleanup = callback();
      if (typeof cleanup === 'function') cleanups.push(cleanup);
      return () => {};
    },
    interval() { return () => {}; },
    get(name) {
      gets.push(name);
      if (name === 'uiWorkspace') return { openSession: (id) => opened.push(id) };
      return undefined;
    },
    locale: {
      register(ns, id, dict) { dictionaries[ns + ':' + id] = dict; return () => {}; },
      bind: () => (key) => key,
      subscribe: () => () => {},
    },
    slots: {
      inject(key, callback) { injections.push(key); callback(); return () => {}; },
      register(options, component) { registrations.push({ options, component }); return () => {}; },
    },
  };
  return { ctx, registrations, injections, labels, dictionaries, opened, gets, cleanups };
}

function registrationOf(registrations, slot) {
  const found = registrations.find((entry) => entry.options.name === slot);
  if (found === undefined) throw new Error('no registration for slot ' + slot);
  return found;
}

/**
 * One page under test: its own storage document and its own `apply`. The plugin
 * owns a single seat whose props are the standard kit the slot runtime hands
 * every occupant, so there is no inject face to pull and no second seat to share
 * anything with.
 * @param label - section heading, or undefined for a silent booth.
 * @param seed - what the page's storage already held at load, keyed by storage key.
 */
function booth(plugin, label, seed) {
  if (label !== undefined) console.log('\n# ' + label);
  const storage = createStorage(seed);
  useStorage(storage);
  const record = createCtx();
  plugin.exports.apply(record.ctx);
  const dock = registrationOf(record.registrations, DOCK_SLOT);
  return { storage, record, dock };
}

// ---------------------------------------------------------------------------
// Catalog fixtures and tree readers.
// ---------------------------------------------------------------------------

function session(id, extra) {
  return Object.assign({
    id,
    displayTitle: id.toUpperCase(),
    cwd: '/work/' + id,
    running: false,
    retainedBy: {},
    blank: false,
    updatedAt: 1000,
  }, extra);
}

function snapshot(rows, phase = 'ready') {
  const byId = {};
  for (const row of rows) byId[row.id] = row;
  return { ids: rows.map((row) => row.id), byId, phase, projectionsBySession: {} };
}

/**
 * A workspace snapshot shaped the way the runtime hands one to the root hook the
 * dock reads the archive set through. `archivedSessionIds` is the registry-global
 * archive set, which is the one membership this panel filters on.
 */
function workspaceSnapshot(archivedSessionIds, extra) {
  return Object.assign({
    phase: 'ready',
    state: 'idle',
    archivedSessionIds,
  }, extra);
}

function statuses(entries) {
  const map = new Map();
  for (const [id, value] of Object.entries(entries)) {
    map.set(id, Object.assign({ running: false, pendingInteraction: undefined, completionUnread: false }, value));
  }
  return map;
}

/** A dock instance fed by a mutable catalog/status/workspace triple. */
function dockRoot(registration, live) {
  return createRoot(registration.component, {
    useSessions: (selector) => selector(live.sessions),
    useSessionStatus: (selector) => selector(live.status),
    useWorkspaces: (selector) => selector(live.workspaces),
  });
}

function findAll(node, predicate, out = []) {
  if (node === null || typeof node !== 'object') return out;
  if (Array.isArray(node) === true) {
    for (const item of node) findAll(item, predicate, out);
    return out;
  }
  if (node.$$element !== true) return out;
  if (predicate(node) === true) out.push(node);
  for (const child of node.props.children) findAll(child, predicate, out);
  return out;
}

function textOf(node) {
  if (typeof node === 'string') return node;
  if (typeof node === 'number') return String(node);
  if (node === null || typeof node !== 'object') return '';
  if (Array.isArray(node) === true) return node.map(textOf).join('');
  if (node.$$element !== true) return '';
  return node.props.children.map(textOf).join('');
}

/** Group label → the InboxRow elements that group renders, as `id:state` pairs. */
function readGroups(tree) {
  const groups = {};
  const nodes = findAll(tree, (node) => node.type === 'div' && node.props.className === 'dshSessionInbox_group');
  for (const node of nodes) {
    const label = textOf(node.props.children[0].props.children[0]);
    const rows = findAll(node, (child) => typeof child.type === 'function' && child.props.row !== undefined);
    groups[label] = rows.map((row) => row.props.row.id + ':' + row.props.row.state);
  }
  return groups;
}

function rowsOf(groups, label) {
  return groups[label] ?? [];
}

/** The group headings in the order the panel renders them. */
function groupOrder(tree) {
  return findAll(tree, (node) => node.type === 'div' && node.props.className === 'dshSessionInbox_group')
    .map((node) => textOf(node.props.children[0].props.children[0]));
}

/** The InboxRow element for one Session, wherever it renders. */
function rowElement(tree, id) {
  return findAll(tree, (node) => typeof node.type === 'function' && node.props.row !== undefined && node.props.row.id === id)[0];
}

/** The count the button wears, as the class naming its type and the figure it draws. */
function badgeOf(tree) {
  const nodes = findAll(tree, (node) => typeof node.props.className === 'string' && node.props.className.startsWith('dshSessionInbox_dockCount'));
  if (nodes.length === 0) return null;
  return { text: textOf(nodes[0]), className: nodes[0].props.className };
}

/** Whether the button wears a corner mark that is not a number. There is no such
 * mark any more — the corner holds a number or nothing — so every check that reads
 * this is asserting its absence, which is the point of keeping it. */
function dotNode(tree) {
  return findAll(tree, (node) => node.props.className === 'dshSessionInbox_dockDot')[0] ?? null;
}

/** The running wash the button used to carry, which it no longer does. The corner
 * holds a number or nothing, and the material never moves, so every check that
 * reads this is asserting its absence: a node here is the turning disc coming back
 * — the one animation this plugin owned, and the one it gave up. */
function washOf(tree) {
  return findAll(tree, (node) => typeof node.props.className === 'string' && node.props.className.startsWith('dshSessionInbox_wash'))[0] ?? null;
}

/** The button's tray glyph, found by what it is rather than by where it sits: a
 * layer added in front must not be able to hide it from a check that used to count
 * children. */
function glyphOf(tree) {
  const children = fabOf(tree).props.children;
  const list = Array.isArray(children) === true ? children : [children];
  const child = list.find((node) => node !== null && typeof node === 'object' && node.$$element === true && typeof node.type === 'function');
  return drawDeep(child);
}

/** The panel head's own summary line, which exists only while the card is open. */
function hintOf(tree) {
  const nodes = findAll(tree, (node) => node.props.className === 'dshSessionInbox_panelHint');
  if (nodes.length === 0) throw new Error('the panel rendered no head line');
  return textOf(nodes[0]);
}

/** How many Sessions one page has asked the runtime to open, ever. */
function edgeOpened(booth) {
  return booth.record.opened.length;
}

/** The recent rows a dock draws, with its panel opened if it was shut. */
function recentRowsOf(root) {
  return rowsOf(readGroups(openedTree(root)), 'recent');
}

/** The identities one page's memory document holds. The shape is JSON because that
 * is the whole of what is stored: ordered identities and nothing else. */
function rememberedIn(booth) {
  return JSON.parse(booth.storage.getItem(RECENT_KEY) ?? '[]');
}

/** The tree with the panel open, whatever state the previous case left behind. */
function openedTree(root) {
  const tree = root.render();
  if (panelNode(tree) !== null) return tree;
  return pressFab(root);
}

/** The floating button, which is the only way to open the panel. */
function fabOf(tree) {
  const nodes = findAll(tree, (node) => typeof node.props.className === 'string' && node.props.className.startsWith('dshSessionInbox_fab'));
  if (nodes.length === 0) throw new Error('the dock rendered no button');
  return nodes[0];
}

/** The panel element, wherever it currently sits, or null while the card is shut. */
function panelNode(tree) {
  return findAll(tree, (node) => typeof node.props.className === 'string' && node.props.className === 'dshSessionInbox_panel')[0] ?? null;
}

/** The panel element, which only exists while the card is open. */
function panelOf(tree) {
  const node = panelNode(tree);
  if (node === null) throw new Error('the dock rendered no panel');
  return node;
}

/** The panel's own placed corner, which is all the stylesheet reader sees. */
function panelCorner(tree) {
  return panelOf(tree).props.style;
}

/** Press the button's own keyboard path, which toggles the panel. */
function pressFab(root) {
  fabOf(root.render()).props.onKeyDown({ key: 'Enter', preventDefault() {} });
  root.flush();
  return root.render();
}

/**
 * Render an element down to the host element it finally draws, through up to
 * `depth` component wrappers — the only way to see what an icon element actually
 * becomes, since a component element is not its own output.
 */
function drawDeep(element, depth = 2) {
  let current = element;
  for (let step = 0; step < depth && current !== null && current !== undefined && typeof current.type === 'function'; step += 1) {
    current = createRoot(current.type, current.props).render();
  }
  return current;
}

// ---------------------------------------------------------------------------
// 1. Wiring: one seat, the dictionaries, the stylesheet, one document of its own.
// ---------------------------------------------------------------------------

/** The page's storage holding one recent list, as a previous page load left it. */
function seedRecent(ids) {
  return { [RECENT_KEY]: JSON.stringify(ids) };
}

const plugin = loadPlugin();
const base = booth(plugin, 'wiring');

eq(base.record.injections, [DOCK_SLOT], 'the plugin injects into one slot: the frame overlay');
eq(base.record.registrations.length, 1, 'the plugin registers exactly one seat');
eq(base.record.registrations.map((entry) => entry.options.id), ['session-inbox'], 'the seat keeps its own cell id');
eq(base.record.registrations.filter((entry) => entry.options.name === 'conversation.input.right').length, 0, 'no seat is registered in the composer row any more');
eq(base.dock.options.order, 100, 'the dock keeps the order it claims in the overlay layer');
eq(base.dock.options.label(), 'title', 'the seat names itself with the plugin title');
eq(base.dock.options.inject, undefined, 'the overlay seat declares no inject face: every fact it reads is a standard prop');
eq(base.record.labels, [
  'session-inbox: locale zh',
  'session-inbox: locale en',
  'session-inbox: stylesheet',
  'session-inbox: overlay entry',
], 'apply installs two dictionaries, one stylesheet and one seat, and nothing else');
// The plugin owns exactly one document, and it reads it once, before the first
// render — the panel's opening paint has to carry the list already — and writes
// nothing until a catalog moment has actually changed it.
eq(base.storage.touched, ['getItem ' + RECENT_KEY], 'apply reads its one document, and touches no other');
ok(plugin.listeners.length === 0, 'apply installs no listener at all: there is no second copy of the recent list to keep in step');

eq(base.record.dictionaries['sessionInbox:zh'].close, '关闭收件箱', 'the zh dictionary is registered under the plugin namespace');

for (const locale of ['zh', 'en']) {
  const dict = base.record.dictionaries['sessionInbox:' + locale];
  ok(dict !== undefined, locale + ' dictionary is registered');
  eq(typeof dict.recent === 'string' && dict.recent !== '', true, locale + ' dictionary names the recent list');
  eq(dict.pinned, undefined, locale + ' dictionary drops the pinned drawer');
  eq([dict.later, dict.laterAdd, dict.laterRemove].every((value) => value === undefined), true, locale + ' dictionary drops the three deferral words');
}

eq(base.record.dictionaries['sessionInbox:zh'].recent, '最近', 'the zh dictionary names the list 最近');
eq(base.record.dictionaries['sessionInbox:en'].recent, 'Recent', 'the en dictionary names the list Recent');

ok(plugin.document.head.children.length === 1, 'apply installs one document-level stylesheet');
ok(plugin.document.head.children[0].attributes['data-plugin-css'] === 'dsh-session-inbox', 'the stylesheet is tagged for its owner');
ok(plugin.document.head.children[0].textContent.includes('dshSessionInbox_laterBtn') === false, 'the stylesheet carries no composer-control rules any more');
ok(plugin.document.head.children[0].textContent.includes('--dshSessionInbox-later') === false, 'no rule names a deferred colour any more');
ok(plugin.document.head.children[0].textContent.includes('--dsw-alias-button-floating-fill'), 'the floating button takes the platform floating surface');
ok(plugin.document.head.children[0].textContent.includes('--dsw-elevation-panel'), 'the floating button takes the platform elevation');
ok(plugin.document.head.children[0].textContent.includes('--dsw-specific-menu'), 'the panel takes the platform dropdown surface');
ok(plugin.document.head.children[0].textContent.includes('--dsw-elevation-prominent'), 'the panel takes the platform dropdown elevation');
const sheet = () => plugin.document.head.children[0].textContent;
const cssRule = (selector) => sheet().split('\n').find((line) => line.startsWith(selector + ' {'));
/** Whether a rule exists and says this, without throwing when it does not exist yet. */
const ruleHas = (selector, text) => {
  const rule = cssRule(selector);
  return rule !== undefined && rule.includes(text);
};
/** What one rule declares for a property, or undefined when it declares nothing. */
const declared = (selector, property) => {
  const rule = cssRule(selector);
  if (rule === undefined) return undefined;
  const found = rule.match(new RegExp('(?:^|[; ])' + property + ': ([^;]+);'));
  return found === null ? undefined : found[1];
};
/** Everything the sheet declares for the count, whatever type it declares it for. */
const countRules = () => sheet().split('\n').filter((line) => line.startsWith('.dshSessionInbox_dockCount'));
/** The count's own type rules, one per type it can wear and no other. */
const countVariants = () => countRules().filter((line) => /^\.dshSessionInbox_dockCount[A-Z]/.test(line));
// The count used to wear one red whatever it was counting. It now wears the type
// it is counting, so no count rule names the error red any more.
ok(countRules().length > 0 && countRules().every((line) => line.includes('--dsw-alias-state-error-primary') === false), 'no count rule wears the error red any more');
// One mapping: the dock names each state's colour once, and the panel's row marks
// and the count all read those names. A second copy of the mapping is how those
// surfaces drift apart.
ok(ruleHas('.dshSessionInbox_dock', '--dshSessionInbox-wait: var(--dsw-alias-state-warn-primary)'), 'the dock names the waiting colour');
ok(ruleHas('.dshSessionInbox_dock', '--dshSessionInbox-unread: var(--dsw-alias-state-success-primary)'), 'the dock names the finished colour');
ok(ruleHas('.dshSessionInbox_markWait', 'background: var(--dshSessionInbox-wait)'), 'the row mark reads the same waiting colour');
ok(ruleHas('.dshSessionInbox_markUnread', 'background: var(--dshSessionInbox-unread)'), 'the row mark reads the same finished colour');
// The recent row's mark is the panel's own base rule rather than a class of its own:
// a Session with nothing to report has no state to name, and `StateDot`'s idle step
// is that same neutral token, so a second rule would only restate it.
ok(ruleHas('.dshSessionInbox_mark', 'background: var(--dsw-alias-state-idle-primary)'), 'the base mark is the platform idle step, which is what a recent row wears');
ok(sheet().includes('dshSessionInbox_markIdle') === false, 'and no rule restates that token under a second name');
// The pin set's mark is gone with the pin set: no glyph, no borrowed checklist step,
// and nothing left naming a pin in the stylesheet at all.
for (const gone of ['dshSessionInbox_pin', 'dshSessionInbox_dockDot', 'dshSessionInbox_markPinned', 'IconPinFillRegular']) {
  ok(sheet().includes(gone) === false, 'no rule survives for the pinned row mark: ' + gone);
}
// A turn in flight and the recent list get no rule here at all: neither is a type
// the count can wear, because neither is a backlog for the number to claim.
eq(countVariants().map((line) => line.slice(0, line.indexOf(' '))),
  ['.dshSessionInbox_dockCountWait', '.dshSessionInbox_dockCountUnread'],
  'the count names a colour for the two types it can show, and no third');
ok(ruleHas('.dshSessionInbox_dockCountWait', 'background: var(--dshSessionInbox-wait)'), 'the count takes the waiting colour');
ok(ruleHas('.dshSessionInbox_dockCountUnread', 'background: var(--dshSessionInbox-unread)'), 'the count takes the finished colour');
// The fills the count can wear are the same hex in both schemes, so the ink is
// frozen dark rather than taken from a token that flips with the theme and would
// leave the digits at 2:1 in one of them.
ok(ruleHas('.dshSessionInbox_dock', '--dshSessionInbox-ink: #0f1115'), 'the count ink is frozen, because its fills do not flip with the theme');
ok(ruleHas('.dshSessionInbox_dockCount', 'color: var(--dshSessionInbox-ink)'), 'the count reads that one ink');
// The corner holds one mark, and it is the number: the recent list is not something
// owed, so there is nothing else for the corner to draw.
ok(ruleHas('.dshSessionInbox_dockCount', 'top: -3px; right: -3px'), 'the number sits in the button corner it declares');
// The button carries no state of its own. The wash that used to turn inside the
// disc for as long as anything was running is gone, rules and all — and with it the
// only animation this plugin owned, because motion on a state that asks nothing of
// the user is not something the corner should spend.
for (const gone of ['dshSessionInbox_wash', 'dshSessionInboxWash']) {
  ok(sheet().includes(gone) === false, 'no rule survives for the running wash: ' + gone);
}
// The app paints every corner as a superellipse — `--dsw-corner-shape` on `:root`,
// applied to `*` under `@supports` — and a radius alone cannot hold a shape against
// that. The number declares a round one, so it opts back out the way the app's own
// round controls do; without this the pill's ends square off.
ok(ruleHas('.dshSessionInbox_dockCount', 'corner-shape: round'), 'the number opts out of the app-wide superellipse, so it stays the pill its radius declares');
// The number draws no rim. The theme's rim token is a translucent ink built for glass
// surfaces, and on a mark it can only composite with what it encloses — so it either
// whispers, or draws nothing at all when the fill is that same ink. The fill is the
// whole mark instead, and it stands off the button by itself.
eq(declared('.dshSessionInbox_dockCount', 'border'), undefined, 'the number draws no rim');
// A full-width row is content-box by default, so its own side padding would push
// it past the body and summon a horizontal scrollbar.
ok(cssRule('.dshSessionInbox_row').includes('box-sizing: border-box'), 'a full-width row cannot outgrow the panel by its own padding');
// The row is a container of two buttons, so the ring belongs to the buttons rather
// than to the row: a ring around the container would enclose the clear control too,
// and say the whole strip is one thing a keypress would act on.
ok(ruleHas('.dshSessionInbox_open', 'cursor: pointer'), "the Session action is the strip's pointer target");
ok(ruleHas('.dshSessionInbox_open:focus-visible', 'outline: 2px solid var(--dsw-alias-brand-primary)'), 'and it carries the focus ring, on its own');
// Revealed on hover means never revealed where nothing can hover, and the control is
// still a real button under a finger: the one place it is drawn at rest.
ok(sheet().includes('@media (hover: none)'), 'the sheet answers for a device that cannot hover');
ok(ruleHas('  .dshSessionInbox_clear', 'opacity: 1'), 'by drawing the clear control at rest there, so it is never an invisible tap target');
ok(cssRule('.dshSessionInbox_row:focus-visible') === undefined, 'while the row itself draws no ring, because it is not the thing a keypress acts on');
ok(cssRule('.dshSessionInbox_panelBody').includes('overflow-y: auto; overflow-x: hidden'), 'the panel body scrolls vertically only');
// The card's width is its content's, held between a floor and a ceiling, and
// capped by the window: the placement pass measures what this produces.
ok(cssRule('.dshSessionInbox_panel').includes('width: max-content'), 'the card is as wide as its widest row, not a fixed 420px');
ok(cssRule('.dshSessionInbox_panel').includes('min-width: 280px'), 'a short inbox still reads as a card');
ok(cssRule('.dshSessionInbox_panel').includes('max-width: min(420px, calc(100vw - 32px))'), 'one long title cannot turn the card into a banner, or outgrow the window');

// ---------------------------------------------------------------------------
// 2. Admission: what gets remembered, and when it is news.
//
// A Session is remembered the moment it is *noticed* — the first time it appears
// in one of the live groups — and re-entering after having left is a fresh notice,
// which puts it back at the front. Merely still being there is not: a running turn
// holds a Session in its group for minutes on end, and re-dating the list on every
// message would make its order mean nothing.
// ---------------------------------------------------------------------------

const admitBooth = booth(plugin, 'admission and the notice');
const admitLive = {
  sessions: snapshot([session('a', { updatedAt: 5000 }), session('b', { updatedAt: 4000 }), session('c', { updatedAt: 3000 })]),
  status: statuses({}),
  workspaces: workspaceSnapshot([]),
};
const admitRoot = dockRoot(admitBooth.dock, admitLive);
const admitRecent = () => recentRowsOf(admitRoot);
const remembered = () => rememberedIn(admitBooth);
/** Move the fixture to another catalog moment and let the dock settle on it. */
const moment = (status, sessions) => {
  if (sessions !== undefined) admitLive.sessions = sessions;
  admitLive.status = status;
  admitRoot.flush();
};

// Nothing is live yet, so the list is empty and stays empty: an idle Session in
// the catalog is not something the user has been asked about.
eq(admitRecent(), [], 'a Session that has never been live is not remembered');
eq(remembered(), [], 'and nothing is written for it');

// 'b' starts running: it is noticed, and it is remembered.
moment(statuses({ b: { running: true } }));
eq(admitRecent(), [], 'a Session that is live is in its own group, not in the recent list');
eq(remembered(), ['b'], 'but it is remembered the moment it is noticed');

// 'a' starts waiting on the user. It joins at the front, because it is the later
// notice.
moment(statuses({ a: { pendingInteraction: { key: 'k', kind: 'approval', sessionId: 'a' } }, b: { running: true } }));
eq(remembered(), ['a', 'b'], 'a second Session noticed later takes the front');

// 'b' stops running and is not unread either — the moment between a turn ending
// and its result being marked. It leaves every group, so it is out of the dock's
// live set while staying in the memory.
moment(statuses({ a: { pendingInteraction: { key: 'k', kind: 'approval', sessionId: 'a' } } }));
eq(remembered(), ['a', 'b'], 'a Session that stops running is still remembered, and nothing moves');
eq(admitRecent(), ['b:idle'], 'it is the recent list that keeps it on screen: this is the row the drawer exists for');

// 'b' finishes unread: it has come back into the groups after having left them,
// which is a fresh notice, so it overtakes 'a' — even though it never left the list.
moment(statuses({ a: { pendingInteraction: { key: 'k', kind: 'approval', sessionId: 'a' } }, b: { completionUnread: true } }));
eq(remembered(), ['b', 'a'], 'a Session that comes back into a group is news again, and goes to the front');

// 'b' is read, so it leaves every group again. Its place is untouched by going quiet.
moment(statuses({ a: { pendingInteraction: { key: 'k', kind: 'approval', sessionId: 'a' } } }));
eq(admitRecent(), ['b:idle'], 'the finished-and-read Session is the one the recent list exists to keep');
eq(remembered(), ['b', 'a'], 'and its place is untouched by going quiet');

// The same two catalog moments again, with nothing changed in between. A turn in
// flight holds its Session in `running` for minutes on end, and the list must not
// re-date itself on every render of it.
moment(statuses({ a: { pendingInteraction: { key: 'k', kind: 'approval', sessionId: 'a' } } }));
eq(remembered(), ['b', 'a'], 'a catalog moment that changed nothing moves nothing');

// 'b' runs again — the user replied — so it is news once more.
moment(statuses({ a: { pendingInteraction: { key: 'k', kind: 'approval', sessionId: 'a' } }, b: { running: true } }));
eq(remembered(), ['b', 'a'], 'a Session returning to running is news, and it is already at the front');

// 'c' is noticed for the first time, and takes the front.
moment(statuses({ a: { pendingInteraction: { key: 'k', kind: 'approval', sessionId: 'a' } }, b: { running: true }, c: { completionUnread: true } }));
eq(remembered(), ['c', 'b', 'a'], 'a newly noticed Session enters at the front');

// A Session that leaves the catalog entirely is still remembered, and comes back
// into the list when the catalog carries it again: this is a memory of identities,
// not a projection of the catalog.
moment(statuses({ a: { pendingInteraction: { key: 'k', kind: 'approval', sessionId: 'a' } }, c: { completionUnread: true } }),
  snapshot([session('a', { updatedAt: 5000 }), session('c', { updatedAt: 3000 })]));
eq(remembered(), ['c', 'b', 'a'], 'a Session dropping out of the catalog does not drop out of the memory');
eq(admitRecent(), [], 'and it draws no row while there is nothing to draw it from');

moment(statuses({ a: { pendingInteraction: { key: 'k', kind: 'approval', sessionId: 'a' } }, c: { completionUnread: true } }),
  snapshot([session('a', { updatedAt: 5000 }), session('b', { updatedAt: 4000 }), session('c', { updatedAt: 3000 })]));
eq(remembered(), ['c', 'b', 'a'], 'its place is kept exactly where it was, rather than re-noticed on the way back');
eq(admitRecent(), ['b:idle'], 'and it draws its row again');

// ---------------------------------------------------------------------------
// 2b. A move between groups is a notice.
//
// The rule is about *which* group a Session is in, not merely whether it is in one:
// a Session that finishes its turn while another keeps asking has moved house, and
// that is the runtime telling the user something they have not seen. Measured on the
// union of the groups instead, this moment is invisible — nothing entered or left —
// and the Session that just finished stays wherever it happened to be.
// ---------------------------------------------------------------------------

const moveBooth = booth(plugin, 'a move between groups', seedRecent(['a', 'b']));
const moveLive = {
  sessions: snapshot([session('a', { updatedAt: 5000 }), session('b', { updatedAt: 4000 })]),
  status: statuses({ a: { pendingInteraction: { key: 'k', kind: 'approval', sessionId: 'a' } }, b: { running: true } }),
  workspaces: workspaceSnapshot([]),
};
const moveRoot = dockRoot(moveBooth.dock, moveLive);
const moveRemembered = () => rememberedIn(moveBooth);

moveRoot.flush();
eq(moveRemembered(), ['a', 'b'], 'both Sessions are live and remembered, the waiting one in front');
moveLive.status = statuses({ a: { pendingInteraction: { key: 'k', kind: 'approval', sessionId: 'a' } }, b: { completionUnread: true } });
moveRoot.flush();
eq(moveRemembered(), ['b', 'a'], 'a Session that finishes while another is still asking is news, and takes the front');

// Staying put is still not a notice: the same two groups, reported again.
moveLive.status = statuses({ a: { pendingInteraction: { key: 'k', kind: 'approval', sessionId: 'a' } }, b: { completionUnread: true } });
moveRoot.flush();
eq(moveRemembered(), ['b', 'a'], 'and holding the same two groups moves nothing');

// ---------------------------------------------------------------------------
// 3. The recent list and the one document it keeps.
// ---------------------------------------------------------------------------

const recentBooth = booth(plugin, 'the recent list', seedRecent(['old-b', 'old-a']));
const recentLive = {
  sessions: snapshot([
    session('old-a', { updatedAt: 900 }),
    session('old-b', { updatedAt: 800 }),
    // Running on load, so the boot pass notices it: it is one of the Sessions the
    // user had going, which is exactly what the recent list is for.
    session('live-c', { updatedAt: 700, running: true }),
    // Idle and never noticed by this page: it is in the catalog, and that is all.
    session('idle-d', { updatedAt: 600 }),
    session('gone-e', { updatedAt: 500 }),
  ]),
  status: statuses({ 'live-c': { running: true } }),
  workspaces: workspaceSnapshot([]),
};
const recentRoot = dockRoot(recentBooth.dock, recentLive);
const recentRows = () => recentRowsOf(recentRoot);
/** What the recent list's own document holds, read back through JSON. */
const storedRecent = () => JSON.parse(recentBooth.storage.getItem(RECENT_KEY) ?? 'null');

recentRows();
eq(recentBooth.storage.touched, ['getItem ' + RECENT_KEY, 'setItem ' + RECENT_KEY],
  'the recent list reads and writes exactly one document, and it is its own');
eq(storedRecent(), ['live-c', 'old-b', 'old-a'], 'the boot pass files the Session it finds running ahead of the ones it was already holding');
eq(recentBooth.storage.touched.includes('removeItem ' + RECENT_KEY), false, 'a shorter list is written, never a removal');
eq(recentBooth.storage.touched.includes('clear'), false, 'the plugin clears nothing: the document is not its to empty');
eq(recentRows(), ['old-b:idle', 'old-a:idle'], 'the restored Sessions draw as recent rows, most recent first');
eq(recentRows().includes('live-c:idle'), false, 'and the one that is running draws in its own group rather than twice');

// A document holding more than the cap is trimmed to it on the way in, rather than
// being drawn long: the cap is a property of the memory, not of the next write.
const overBooth = booth(plugin, undefined, seedRecent(['x0', 'x1', 'x2', 'x3', 'x4', 'x5', 'x6', 'x7', 'x8', 'x9', 'x10', 'x11']));
const overIds = Array.from({ length: 12 }, (_, at) => 'x' + at);
const overRoot = dockRoot(overBooth.dock, {
  sessions: snapshot(overIds.map((id, at) => session(id, { updatedAt: 9000 - at }))),
  status: statuses({}),
  workspaces: workspaceSnapshot([]),
});
const overRows = recentRowsOf(overRoot);
eq(rememberedIn(overBooth), overIds.slice(0, 10), 'a document longer than the cap is trimmed to the ten most recent it holds');

// Filing a Session frees its place rather than merely emptying it: a document that
// spends two of its ten on filed identities still remembers ten reachable ones, and
// trimming happens after the filter so nothing reachable is dropped for a place a
// filed Session was never going to keep.
const filedBooth = booth(plugin, undefined, seedRecent(['arch1', 'arch2', 'k00', 'k01', 'k02', 'k03', 'k04', 'k05', 'k06', 'k07', 'k08', 'k09', 'k10']));
const filedIds = Array.from({ length: 11 }, (_, at) => 'k' + String(at).padStart(2, '0'));
const filedRoot = dockRoot(filedBooth.dock, {
  sessions: snapshot(['arch1', 'arch2'].concat(filedIds).map((id, at) => session(id, { updatedAt: 9900 - at }))),
  status: statuses({}),
  workspaces: workspaceSnapshot([], { archivedSessionIds: ['arch1', 'arch2'] }),
});
const filedDrawn = recentRowsOf(filedRoot);
eq(rememberedIn(filedBooth), filedIds.slice(0, 10), 'a filed identity frees its place instead of holding one, so ten reachable Sessions are still remembered');
eq(filedDrawn.length, 10, 'and ten of them draw');
eq(filedDrawn.includes('k09:idle'), true, 'including the one a filed identity would otherwise have displaced');

// A document holding the same identity twice is one Session, not two: the second
// entry would draw a second row under a duplicate key and hold a second place.
const dupBooth = booth(plugin, undefined, seedRecent(['dup', 'other', 'dup']));
const dupRoot = dockRoot(dupBooth.dock, {
  sessions: snapshot([session('dup', { updatedAt: 200 }), session('other', { updatedAt: 100 })]),
  status: statuses({}),
  workspaces: workspaceSnapshot([]),
});
eq(recentRowsOf(dupRoot), ['dup:idle', 'other:idle'], 'a repeated identity draws one row, on its first mention');
eq(rememberedIn(dupBooth), ['dup', 'other'], 'and holds one place in the memory');

// A document longer than the cap is trimmed before it is consulted, not after. The
// two orders differ for exactly one Session: the one sitting past the ten. Read as
// already-seen it is never noticed, and then the trim drops it — so a Session that
// was running when the page opened, the one thing the first moment exists to file,
// would leave neither a row nor a memory when its turn ended.
const pastBooth = booth(plugin, undefined, seedRecent(['dead0', 'dead1', 'dead2', 'dead3', 'dead4', 'dead5', 'dead6', 'dead7', 'dead8', 'dead9', 'alive']));
const pastLive = {
  sessions: snapshot(['dead0', 'dead1', 'dead2', 'dead3', 'dead4', 'dead5', 'dead6', 'dead7', 'dead8', 'dead9', 'alive'].map((id) => session(id))),
  status: statuses({ alive: { running: true } }),
  workspaces: workspaceSnapshot([]),
};
const pastRoot = dockRoot(pastBooth.dock, pastLive);
pastRoot.flush();
eq(rememberedIn(pastBooth).includes('alive'), true, 'a Session running on load is remembered even when the document already overflowed the cap');
pastLive.status = statuses({});
pastRoot.flush();
eq(recentRowsOf(pastRoot).includes('alive:idle'), true, 'so its way back survives the turn it was running');

// An entry that is not an identity is not an identity: a value the document cannot
// vouch for is dropped rather than coerced into a name that no Session can have.
for (const [payload, label] of [
  ['["ok",{"x":1},"ok2"]', 'an object among the identities'],
  ['[["deep"],"ok","ok2"]', 'a nested array among the identities'],
  ['["ok",null,"ok2"]', 'a null among the identities'],
]) {
  const oddBooth = booth(plugin, undefined, { [RECENT_KEY]: payload });
  const oddRoot = dockRoot(oddBooth.dock, {
    sessions: snapshot([session('ok'), session('ok2')]),
    status: statuses({}),
    workspaces: workspaceSnapshot([]),
  });
  eq(recentRowsOf(oddRoot), ['ok:idle', 'ok2:idle'], label + ' is dropped, and the identities beside it are kept');
}

// A document this build cannot read is not a document to repair: a first run, a
// value another build wrote, a hand-edited string — all of them read as "nothing
// remembered", and the page goes on working with a list in memory.
for (const [payload, label] of [
  ['not json at all', 'a document holding something that is not JSON'],
  ['{"recent":["a"]}', 'a document holding an object rather than a list'],
  ['"a string"', 'a document holding a bare string'],
]) {
  const boothFor = booth(plugin, undefined, { [RECENT_KEY]: payload });
  const liveFor = { sessions: snapshot([session('a')]), status: statuses({ a: { running: true } }), workspaces: workspaceSnapshot([]) };
  const rowsFor = recentRowsOf(dockRoot(boothFor.dock, liveFor));
  eq(rowsFor, [], label + ' remembers nothing, rather than being rendered');
}

// ---------------------------------------------------------------------------
// 3b. The cap: ten remembered, and the eleventh oldest is forgotten.
// ---------------------------------------------------------------------------

const capBooth = booth(plugin, 'the recent list is capped');
const capIds = Array.from({ length: 14 }, (_, at) => 's' + String(at).padStart(2, '0'));
const capLive = {
  sessions: snapshot(capIds.map((id, at) => session(id, { updatedAt: 5000 - at }))),
  status: statuses({}),
  workspaces: workspaceSnapshot([]),
};
const capRoot = dockRoot(capBooth.dock, capLive);
const capRemembered = () => rememberedIn(capBooth);
/** Notice one more Session than the cap, newest last, so the order is unambiguous. */
for (const id of capIds) {
  capLive.status = statuses({ [id]: { running: true } });
  capRoot.flush();
}

capRoot.flush();
eq(capRemembered().length, 10, 'the list remembers ten Sessions and no more');
eq(capRemembered(), capIds.slice(4).reverse(), 'and it is the four oldest notices that fall off, not the four least recently rendered');

// The place the cap frees is taken from the quietest Session, never from one that is
// still live. Evicting by age alone would take it from a Session whose turn is
// running — and because that Session never leaves its group, it is never noticed
// again either, so when the turn finally ends it would be in no group and no memory
// at all. Quiet rows sit at the tail, so the tail is where the room comes from.
const evictBooth = booth(plugin, 'what the cap forgives');
const evictIds = ['s0', 's1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9'];
const evictLive = {
  sessions: snapshot(evictIds.concat(['k0', 'k1']).map((id) => session(id))),
  status: statuses(Object.fromEntries(evictIds.map((id) => [id, { running: true }]))),
  workspaces: workspaceSnapshot([]),
};
const evictRoot = dockRoot(evictBooth.dock, evictLive);
const evictRemembered = () => rememberedIn(evictBooth);
evictRoot.flush();
eq(evictRemembered().length, 10, 'ten running Sessions fill the memory');

evictLive.status = statuses(Object.assign(
  Object.fromEntries(evictIds.map((id) => [id, { running: true }])),
  { k0: { completionUnread: true } },
));
evictRoot.flush();
eq(evictRemembered().includes('s0'), true, 'a Session that was already held is not what the cap forgives first');

evictLive.status = statuses({
  s0: { running: true }, s1: { running: true }, s2: { running: true }, s3: { running: true },
  s4: { running: true }, s5: { running: true }, s6: { running: true }, s7: { running: true },
  s8: { running: true }, k0: { running: true }, k1: { running: true },
});
evictRoot.flush();
eq(evictRemembered().includes('s0'), true, 'and one that is live is still not the one forgiveness lands on');
eq(evictRemembered().indexOf('k0') >= 0, true, 'while a Session that is live is kept');

// A preserved Session has to survive its own turn: the point of keeping it is that
// its way back is still there once it stops.
evictLive.status = statuses({ k0: { running: true } });
evictRoot.flush();
eq(recentRowsOf(evictRoot).includes('s0:idle'), true, 'and a kept Session draws its recent row once it goes quiet');

// The same property where it matters most: one Session runs for a long time while
// ten others are noticed, one after another. The long turn must still be there when
// it ends, however many notices came and went while it ran.
const longBooth = booth(plugin, 'a long turn under the cap');
const longQuiet = Array.from({ length: 10 }, (_, at) => 'q' + at);
const longLive = {
  sessions: snapshot(['lr'].concat(longQuiet).map((id, at) => session(id, { updatedAt: 2000 - at }))),
  status: statuses({ lr: { running: true } }),
  workspaces: workspaceSnapshot([]),
};
const longRoot = dockRoot(longBooth.dock, longLive);
longRoot.flush();
for (const id of longQuiet) {
  longLive.status = statuses({ lr: { running: true }, [id]: { running: true } });
  longRoot.flush();
  longLive.status = statuses({ lr: { running: true } });
  longRoot.flush();
}
eq(rememberedIn(longBooth).includes('lr'), true, 'a long turn is not evicted by ten notices that come and go while it runs');
longLive.status = statuses({});
longRoot.flush();
eq(recentRowsOf(longRoot).includes('lr:idle'), true, 'so its way back is there when the turn finally ends');

// Every Session goes quiet at once. The recent list is the only group left, so it
// is also where the panel's own ceiling shows: ten remembered, ten drawn, and the
// four the cap forgot are simply gone.
capLive.status = statuses({});
capRoot.flush();
const capTree = openedTree(capRoot);
eq(readGroups(capTree).recent.length, 10, 'letting every Session go quiet leaves exactly the ten remembered ones');
eq(groupOrder(capTree), ['recent'], 'and the recent group is the panel, under its own heading');
eq(readGroups(capTree).recent[0], 's13:idle', 'the most recent notice leads, where the last Session to run was');

// ---------------------------------------------------------------------------
// 3c. Archive: a filed Session is never remembered, and leaves when it is filed.
// ---------------------------------------------------------------------------

const archBooth = booth(plugin, 'archiving a Session');
const archLive = {
  sessions: snapshot([session('a', { updatedAt: 3000 }), session('b', { updatedAt: 2000 })]),
  status: statuses({ a: { running: true } }),
  workspaces: workspaceSnapshot([]),
};
const archRoot = dockRoot(archBooth.dock, archLive);
const archRemembered = () => rememberedIn(archBooth);

eq(archRemembered(), ['a'], 'a running Session is remembered');
archLive.workspaces = workspaceSnapshot([], { archivedSessionIds: ['a'] });
archRoot.flush();
eq(archRemembered(), [], 'filing that Session takes it out of the memory, and off the list');
archLive.workspaces = workspaceSnapshot([], { archivedSessionIds: ['a', 'b'] });
archLive.status = statuses({ b: { running: true } });
archRoot.flush();
eq(archRemembered(), [], 'and an archived Session is never noticed in the first place, however live it is');

// A snapshot that cannot answer is not an empty archive: nothing is filtered on a
// set nobody has confirmed, so a reconnect does not blink rows away and back.
archLive.workspaces = workspaceSnapshot([], { phase: 'pending' });
archLive.status = statuses({ a: { completionUnread: true } });
archRoot.flush();
eq(archRemembered(), ['a'], 'an unanswered archive snapshot filters nothing back in either');
archLive.workspaces = workspaceSnapshot([], { archivedSessionIds: ['a'] });
archRoot.flush();
eq(archRemembered(), [], 'and the filter applies again the moment the snapshot can answer');

// Unarchiving does not put it back — that would be filing being undone by the
// archive set rather than by a notice — but the next notice does, so a Session the
// user restores and works in becomes reachable again.
const unBooth = booth(plugin, 'unarchiving a Session');
const unLive = {
  sessions: snapshot([session('u')]),
  status: statuses({ u: { running: true } }),
  workspaces: workspaceSnapshot([]),
};
const unRoot = dockRoot(unBooth.dock, unLive);
const unRemembered = () => rememberedIn(unBooth);

unRoot.flush();
eq(unRemembered(), ['u'], 'a running Session is remembered');
unLive.workspaces = workspaceSnapshot([], { archivedSessionIds: ['u'] });
unRoot.flush();
eq(unRemembered(), [], 'filing it takes it out');
unLive.workspaces = workspaceSnapshot([], { archivedSessionIds: [] });
unLive.status = statuses({});
unRoot.flush();
eq(unRemembered(), [], 'unarchiving it while it is quiet does not put it back on its own');
eq(recentRowsOf(unRoot), [], 'so it draws no recent row either');
unLive.status = statuses({ u: { running: true } });
unRoot.flush();
eq(unRemembered(), ['u'], 'but the next notice does, because that is what the memory is made of');
unLive.status = statuses({});
unRoot.flush();
eq(recentRowsOf(unRoot), ['u:idle'], 'and the way back to it is there once it stops');

// ---------------------------------------------------------------------------
// 3d. Clearing: the one thing the user does to the recent list itself.
//
// A cleared Session is gone, and stays gone while nothing about it changes — which
// is the whole point, since the Sessions worth clearing are the ones still running.
// It comes back the moment it is noticed again, because that is a new event and not
// a quieter rendering of the old one. Clearing is not archiving: it touches this
// plugin's own memory and nothing the runtime owns.
// ---------------------------------------------------------------------------

const clearBooth = booth(plugin, 'clearing a recent row', seedRecent(['b', 'a']));
const clearLive = {
  sessions: snapshot([session('a', { updatedAt: 3000 }), session('b', { updatedAt: 2000 })]),
  status: statuses({}),
  workspaces: workspaceSnapshot([]),
};
const clearRoot = dockRoot(clearBooth.dock, clearLive);
const clearTree = () => openedTree(clearRoot);
const clearRemembered = () => rememberedIn(clearBooth);
/** The clear control one row draws, or undefined when it draws none. */
const clearButtonOf = (id) => {
  const row = rowElement(clearTree(), id);
  if (row === undefined) return undefined;
  const children = createRoot(row.type, row.props).render().props.children;
  return children.find((node) => node.props !== undefined && node.props.className === 'dshSessionInbox_clear');
};
/** Press it the way a click does, and report whether the Session opened instead. */
const pressClear = (id) => {
  const before = clearBooth.record.opened.length;
  clearButtonOf(id).props.onClick();
  clearRoot.flush();
  return clearBooth.record.opened.length - before;
};

eq(rowsOf(readGroups(clearTree()), 'recent'), ['b:idle', 'a:idle'], 'both remembered Sessions draw before anything is cleared');
ok(clearButtonOf('b') !== undefined, 'a recent row carries its own clear control');
eq(clearButtonOf('b').props['aria-label'], 'remove', 'and names it through the dictionary, with the row it belongs to');
eq(clearButtonOf('b').props.title, 'b'.toUpperCase(), 'the title is the row it would remove, so a hover explains itself');

const openedInstead = pressClear('b');
eq(openedInstead, 0, 'clearing is not also opening: the control is a sibling of the action, not a child of it');
eq(rowsOf(readGroups(clearTree()), 'recent'), ['a:idle'], 'the cleared row leaves the panel');
eq(clearRemembered(), ['a'], 'and leaves the memory');

// Rendering again while nothing has changed spends nothing at all. This is the case
// the one-shot rule is for: the Session is cleared, the catalog keeps reporting the
// same facts about it, and the clear has to survive every one of those renders.
clearRoot.flush();
clearRoot.flush();
eq(clearRemembered(), ['a'], 'a clear is not spent by renders, however many happen while nothing changes');
eq(rowsOf(readGroups(clearTree()), 'recent'), ['a:idle'], 'nor does the cleared row walk back in meanwhile');

// A new notice is what brings it back, and "starts running" is one: the Session has
// left every group and come back into a different one, which is the user being told
// something they have not seen. It draws in its own group rather than the recent
// list — a live Session is never listed twice — but it is remembered again, so the
// way back to it survives the moment it goes quiet.
clearLive.status = statuses({ b: { running: true } });
clearRoot.flush();
eq(rowsOf(readGroups(clearTree()), 'running'), ['b:run'], 'a cleared Session that starts running draws in the running group');
eq(rowsOf(readGroups(clearTree()), 'recent'), ['a:idle'], 'and not in the recent list beside it');
eq(clearRemembered(), ['b', 'a'], 'but it is remembered again, because starting to run is a fresh notice');

// And so it is still reachable when it goes quiet, which is the whole point of the
// list: the Session the user cleared and then worked in comes back as a way back.
clearLive.status = statuses({});
clearRoot.flush();
eq(rowsOf(readGroups(clearTree()), 'recent'), ['b:idle', 'a:idle'], 'and it draws its recent row once it stops, most recent first');

// Clearing the last remembered Session leaves an empty list, not a broken one.
pressClear('a');
eq(rowsOf(readGroups(clearTree()), 'recent'), ['b:idle'], 'clearing another Session leaves the rest alone');
pressClear('b');
eq(rowsOf(readGroups(clearTree()), 'recent'), [], 'clearing them all leaves the recent group gone');
eq(clearRemembered(), [], 'with nothing left in the memory either');

// The row's two controls are siblings and both are real buttons, which is what gives
// each one Enter, Space and a focus ring from the browser, and what keeps the clear
// control from being a button inside a button — where the outer role would make it
// presentational and a screen reader could lose the name that says what it does.
const kbBooth = booth(plugin, undefined, seedRecent(['kb', 'other']));
const kbRoot = dockRoot(kbBooth.dock, {
  sessions: snapshot([session('kb'), session('other')]),
  status: statuses({}),
  workspaces: workspaceSnapshot([]),
});
const kbDiv = createRoot(rowElement(openedTree(kbRoot), 'kb').type, rowElement(openedTree(kbRoot), 'kb').props).render();
const kbOpen = kbDiv.props.children.find((node) => node.props !== undefined && node.props.className === 'dshSessionInbox_open');
const kbClear = kbDiv.props.children.find((node) => node.props !== undefined && node.props.className === 'dshSessionInbox_clear');
eq(kbDiv.props.role, undefined, 'the row is a container, not a button');
eq(kbOpen.type, 'button', 'the Session action is a real button, so the browser activates it from the keyboard');
eq(kbOpen.props['aria-label'], 'KB', 'and it is named for the Session it opens');
eq(kbClear.type, 'button', 'the clear control is a real button too');
eq(kbClear.props['aria-label'], 'remove', 'named for what it removes');
const openChildren = kbOpen.props.children.map((node) => node.props === undefined ? '' : node.props.className);
eq(openChildren.includes('dshSessionInbox_clear'), false, 'and the clear control is not one of the action button’s children, so neither role swallows the other');

// ---------------------------------------------------------------------------
// 4. Groups: precedence, the recent list, and the panel's own ceiling.
// ---------------------------------------------------------------------------

const groupsBooth = booth(plugin, 'groups');
const live = {
  sessions: snapshot([session('a'), session('b'), session('c'), session('d')]),
  status: statuses({ b: { completionUnread: true }, c: { running: true } }),
  workspaces: workspaceSnapshot([]),
};
const root = dockRoot(groupsBooth.dock, live);

// 'b' and 'c' are live, so they are noticed. 'a' and 'd' are not, so they are not.
root.flush();
let tree = pressFab(root);
let groups = readGroups(tree);
eq(rowsOf(groups, 'recent'), [], 'nothing is remembered yet beyond the two live Sessions');
eq(rowsOf(groups, 'running'), ['c:run'], 'a live Session shows in its own group');
eq(rowsOf(groups, 'unread'), ['b:unread'], 'a finished turn stays in its own group');
eq(badgeOf(tree), { text: '1', className: 'dshSessionInbox_dockCount dshSessionInbox_dockCountUnread' }, 'the badge counts the finished one and nothing else, under its one count style');
const tray = glyphOf(tree);
eq(tray.props.strokeWidth / Number(tray.props.viewBox.split(' ')[2]), 1 / 16, 'the floating button glyph keeps the shipped 1-in-16 stroke weight');

// 'b' leaves the live groups and comes back unread, so it is news again and takes
// the front from 'c'. Then both go quiet and the list is the two of them.
live.status = statuses({ c: { running: true } });
root.flush();
live.status = statuses({ b: { completionUnread: true }, c: { running: true } });
root.flush();
live.status = statuses({});
root.flush();
groups = readGroups(root.render());
eq(rowsOf(groups, 'recent'), ['b:idle', 'c:idle'], 'the two Sessions that went quiet fill the recent list, the later notice first');
eq(rowsOf(groups, 'waiting'), [], 'and nothing is left waiting');

// 'a' and 'd' are noticed too, so the panel now has one row of every kind. The
// order is the one the user acts in: what is asking, what finished, what is
// running, and last the way back.
live.status = statuses({ a: { running: true }, d: { running: true } });
root.flush();
live.status = statuses({ b: { completionUnread: true }, c: { running: true }, d: { pendingInteraction: { key: 'k', kind: 'question', sessionId: 'd' } } });
root.flush();
tree = root.render();
eq(groupOrder(tree), ['waiting', 'unread', 'running', 'recent'], 'the panel reads waiting, then unread, then running, then recent');
eq(rowElement(tree, 'a').props.row.laterAt, undefined, 'a row carries no deferral timestamp any more');
/** The mark slot one row draws, through the row component and the mark component. */
const markSlotOf = (id) => {
  const row = rowElement(tree, id);
  // The row is a container: its first child is the button that opens the Session,
  // and the mark is the first thing inside that button.
  return drawDeep(createRoot(row.type, row.props).render().props.children[0].props.children[0], 1);
};
/** The state mark inside that slot, drawn down to the element carrying the state. */
const marks = (id) => drawDeep(markSlotOf(id).props.children[0], 2);
const markOf = (id) => [marks(id).props['data-state'], marks(id).props['data-appearance']];

// Every row wears the platform's own vocabulary, the same one the Session list
// draws: a finished turn is done, a turn in flight is the spinner, something
// waiting on the user is attention, and a quiet recent row is the neutral idle step
// rather than a shape of its own.
eq(markOf('b'), ['done', 'dot'], 'a finished session wears the platform done state');
eq(markOf('c'), ['ongoing', 'dot'], 'a running session wears the platform spinner, as the Session list does');
eq(markOf('a'), ['idle', 'dot'], 'a recent row wears the platform idle state, which is a dot like the rest');
ok(ruleHas('.dshSessionInbox_mark', 'background: var(--dsw-alias-state-idle-primary)'), 'and the panel names that idle mark with the platform state token, not a colour of its own');

// The platform draws its ongoing state as a 14px ring where every solid state is a
// 10px dot, so the mark owns a fixed slot: the artwork keeps its own size and the
// row's title still starts on one column whichever mark precedes it.
eq(markSlotOf('b').props.className, 'dshSessionInbox_markSlot', 'a finished row draws its dot inside the mark slot');
eq(markSlotOf('c').props.className, 'dshSessionInbox_markSlot', 'a running row draws its wider spinner inside that same slot');
eq(markSlotOf('a').props.className, 'dshSessionInbox_markSlot', 'a recent row draws its idle dot inside that same slot, so the quiet rows keep the loud rows’ column');
const slotRule = cssRule('.dshSessionInbox_markSlot');
ok(slotRule !== undefined && slotRule.includes('width: 14px') && slotRule.includes('height: 14px'), 'the slot is one fixed size, so a wider mark cannot move the title');
ok(slotRule.includes('flex: none'), 'a long title cannot squeeze the slot');
ok(slotRule.includes('align-items: center') && slotRule.includes('justify-content: center'), 'every mark shares one axis inside the slot, whatever its size');

live.status = statuses({ a: { pendingInteraction: { key: 'k', kind: 'approval', sessionId: 'a' } } });
root.flush();
tree = root.render();
eq(markOf('a'), ['warning', 'dot'], 'a session waiting on you wears the platform attention state');

// ---------------------------------------------------------------------------
// 4b. The panel's ceiling: ten rows, spent in the order the groups are read.
//
// The backlog is what the ceiling exists to protect, so it is spent first: with
// twelve Sessions asking, the ten most recently changed are the ten that show, and
// everything below them — the recent list, and then the running group — is what
// gives way. An empty group costs nothing.
// ---------------------------------------------------------------------------

const ceilingBooth = booth(plugin, 'the panel ceiling');
const ceilingIds = Array.from({ length: 12 }, (_, at) => 'w' + String(at).padStart(2, '0'));
const ceilingLive = {
  // The catalog is in ascending recency order, so the newest waiting row is the
  // last one in the list — which is the one the ceiling must keep.
  sessions: snapshot(ceilingIds.map((id, at) => session(id, { updatedAt: 1000 + at }))),
  status: statuses(Object.fromEntries(ceilingIds.map((id) => [id, { pendingInteraction: { key: 'k', kind: 'question', sessionId: id } }]))),
  workspaces: workspaceSnapshot([]),
};
const ceilingRoot = dockRoot(ceilingBooth.dock, ceilingLive);

const ceilingTree = openedTree(ceilingRoot);
const ceilingGroups = readGroups(ceilingTree);
const ceilingShown = groupOrder(ceilingTree).reduce((total, label) => total + readGroups(ceilingTree)[label].length, 0);
eq(ceilingShown, 10, 'the panel draws ten rows and no more');
eq(groupOrder(ceilingTree), ['waiting'], 'a backlog that fills the ceiling is the whole panel: the recent list and the running group give way entirely');
eq(ceilingGroups.waiting[0], 'w11:wait', 'the most recently changed Session leads');
eq(ceilingGroups.waiting[9], 'w02:wait', 'and the ceiling cuts the oldest two, not the newest');

// "Show more" is not a feature of this panel, but a wrong number would be: the
// group heading reports what it draws, not what it holds.
const heading = findAll(ceilingTree, (node) => node.props.className === 'dshSessionInbox_groupHead')[0];
eq(textOf(heading.props.children[1]), '10', 'the group heading counts the rows it draws rather than the rows it holds');

// The same four rows in a composition whose artwork module is missing entirely. The
// dot states keep the same dot in the same colour and the running one has to stay a
// spinner, because motion is most of what separates a turn in flight from a state
// dot — including the quiet one the recent list wears, which is still a dot and must
// not become a shape of its own.
const bareDockPlugin = loadPlugin({ bareArtwork: true });
const bareDockBooth = booth(bareDockPlugin, 'row marks, artwork missing', seedRecent(['d']));
const bareLive = {
  sessions: snapshot([session('a'), session('b'), session('c'), session('d')]),
  status: statuses({ a: { pendingInteraction: { key: 'k', kind: 'approval', sessionId: 'a' } }, b: { completionUnread: true }, c: { running: true } }),
  workspaces: workspaceSnapshot([]),
};
const bareRoot = dockRoot(bareDockBooth.dock, bareLive);
const bareTree = pressFab(bareRoot);
const bareSlotOf = (id) => {
  const row = rowElement(bareTree, id);
  // The row is a container: its first child is the button that opens the Session,
  // and the mark is the first thing inside that button.
  return drawDeep(createRoot(row.type, row.props).render().props.children[0].props.children[0], 1);
};
const bareMarkOf = (id) => drawDeep(bareSlotOf(id).props.children[0], 3);

eq(bareMarkOf('a').props.className, 'dshSessionInbox_mark dshSessionInbox_markWait', 'without the primitive a waiting row keeps the shipped attention colour');
eq(bareMarkOf('b').props.className, 'dshSessionInbox_mark dshSessionInbox_markUnread', 'without the primitive a finished row keeps the shipped done colour');
eq(bareMarkOf('d').props.className, 'dshSessionInbox_mark', 'without the primitive a recent row falls to the base mark, which is the neutral idle dot');
ok(ruleHas('.dshSessionInbox_mark', 'background: var(--dsw-alias-state-idle-primary)'), 'and that base mark carries the platform idle token rather than a colour of its own');
eq(bareMarkOf('d').props.className.includes('markOther'), false, 'so it does not wear the catch-all meant for a state this build cannot name');
const bareSpinner = bareMarkOf('c');
eq(bareSpinner.type, 'svg', 'without the primitive a running row still draws a spinner rather than a second grey dot');
eq([bareSpinner.props.width, bareSpinner.props.viewBox], [14, '0 0 24 24'], 'the fallback spinner repeats the shipped 14px edge and 24-unit box');
eq(bareSpinner.props.children[0].props.children.map((ring) => [ring.props.r, ring.props.className]), [
  ['9.5', 'dshSessionInbox_spinnerTrack'],
  ['9.5', 'dshSessionInbox_spinnerArc'],
], 'the fallback spinner repeats the shipped ring geometry, the arc over the track');
const bareSheet = () => bareDockPlugin.document.head.children[0].textContent;
ok(bareSheet().includes('@keyframes dshSessionInboxSpin'), 'the fallback brings the rotation the primitive would have supplied');
ok(bareSheet().includes('@keyframes dshSessionInboxDash'), 'the fallback brings the arc cycle too, so the pair reads as one drawing');
ok(bareSheet().includes('prefers-reduced-motion'), 'the fallback spinner stops for a reader who asked for less motion');
eq(bareSlotOf('c').props.className, 'dshSessionInbox_markSlot', 'the fallback spinner sits in the same slot, so the title column still holds');

// ---------------------------------------------------------------------------
// 8. The count: one number, one type.
//
// The number is the actionable backlog — waiting and finished — because a turn in
// flight needs nothing from the user. Running is reported after the number rather
// than counted in it, and the recent list joins neither the number nor the button's
// own name: a way back to a Session that has stopped asking is not something owed.
// The panel's head, the button's tooltip and its accessible name all read one
// sentence, so they are checked together. Running is reported in that sentence
// rather than counted in the number, and these cases run with the card open: what
// the corner draws is the number, and the rows behind it are where running is drawn.
// ---------------------------------------------------------------------------

const signalBooth = booth(plugin, 'the count');
const signalLive = { sessions: snapshot([]), status: statuses({}), workspaces: workspaceSnapshot([]) };
const signalRoot = dockRoot(signalBooth.dock, signalLive);
const approval = (id) => ({ pendingInteraction: { key: 'k', kind: 'approval', sessionId: id } });
const MANY = Array.from({ length: 100 }, (_, at) => 'many' + at);
const HALF = Array.from({ length: 60 }, (_, at) => 'half' + at);
const OTHERS = Array.from({ length: 60 }, (_, at) => 'other' + at);
const QUIET = Array.from({ length: 60 }, (_, at) => 'quiet' + at);
const unreadAll = (ids) => Object.fromEntries(ids.map((id) => [id, { completionUnread: true }]));
const waitingAll = (ids) => Object.fromEntries(ids.map((id) => [id, approval(id)]));

/** One case: the rows, their statuses, what is filed, and what each surface says. */
function signalCase(entry) {
  signalLive.sessions = snapshot(entry.rows.map((id) => session(id)));
  signalLive.workspaces = workspaceSnapshot([], { archivedSessionIds: entry.archived });
  // A case may name Sessions that have already been and gone: they run first, so
  // they are noticed and remembered, and then the case's own statuses take over.
  if (entry.remembered !== undefined) {
    const running = Object.fromEntries(entry.remembered.map((id) => [id, { running: true }]));
    signalLive.status = statuses(Object.assign({}, entry.status, running));
    signalRoot.flush();
  }
  signalLive.status = statuses(entry.status);
  signalRoot.flush();
  const tree = openedTree(signalRoot);
  const fab = fabOf(tree);
  return {
    badge: badgeOf(tree),
    dot: dotNode(tree) !== null,
    hint: hintOf(tree),
    label: fab.props['aria-label'],
    title: fab.props.title,
    recent: rowsOf(readGroups(tree), 'recent'),
  };
}

const SIGNALS = [
  {
    what: 'a waiting session outranks a finished one and two turns in flight',
    rows: ['w', 'f', 'r1', 'r2'],
    status: { w: approval('w'), f: { completionUnread: true }, r1: { running: true }, r2: { running: true } },
    badge: { text: '2', className: 'dshSessionInbox_dockCount dshSessionInbox_dockCountWait' },
    dot: false,
    hint: '2 pending, 2 running',
    label: 'title, 2 pending, 1 waiting, 1 unread, 2 running',
  },
  {
    what: 'a finished session takes the count once nothing waits',
    rows: ['f'],
    status: { f: { completionUnread: true } },
    badge: { text: '1', className: 'dshSessionInbox_dockCount dshSessionInbox_dockCountUnread' },
    dot: false,
    hint: '1 pending',
    label: 'title, 1 pending, 1 unread',
  },
  {
    what: 'turns in flight alone leave nothing to count, so the corner stays bare',
    rows: ['r1', 'r2', 'r3'],
    status: { r1: { running: true }, r2: { running: true }, r3: { running: true } },
    badge: null,
    dot: false,
    hint: 'none, 3 running',
    label: 'title, 3 running',
  },
  {
    what: 'nothing pending, running or filed leaves no count and no mark at all',
    rows: [],
    status: {},
    badge: null,
    dot: false,
    hint: 'none',
    label: 'title',
  },
  {
    what: 'the number is capped where it is drawn and where it is spoken',
    rows: MANY,
    status: unreadAll(MANY),
    badge: { text: '99+', className: 'dshSessionInbox_dockCount dshSessionInbox_dockCountUnread' },
    dot: false,
    hint: '99+ pending',
    label: 'title, 99+ pending, 99+ unread',
  },
  {
    what: 'the cap starts one past ninety-nine',
    rows: MANY.slice(0, 99),
    status: unreadAll(MANY.slice(0, 99)),
    badge: { text: '99', className: 'dshSessionInbox_dockCount dshSessionInbox_dockCountUnread' },
    dot: false,
    hint: '99 pending',
    label: 'title, 99 pending, 99 unread',
  },
  {
    what: 'a group stays under the cap while the two of them together are capped',
    rows: HALF.concat(OTHERS),
    status: Object.assign(waitingAll(HALF), unreadAll(OTHERS)),
    badge: { text: '99+', className: 'dshSessionInbox_dockCount dshSessionInbox_dockCountWait' },
    dot: false,
    hint: '99+ pending',
    label: 'title, 99+ pending, 60 waiting, 60 unread',
  },
  {
    what: 'the recent list never joins a capped number, however many quiet Sessions it holds',
    rows: MANY.concat(QUIET),
    // The quiet ones run first and then stop, so they are noticed and remembered.
    // The hundred unread ones are what the number counts. Being remembered is not
    // something owed, so none of it reaches the number or the button's own name.
    remembered: QUIET,
    status: unreadAll(MANY),
    badge: { text: '99+', className: 'dshSessionInbox_dockCount dshSessionInbox_dockCountUnread' },
    dot: false,
    hint: '99+ pending',
    label: 'title, 99+ pending, 99+ unread',
    // Ten is the panel's ceiling and every one of them is an unread row, so the
    // recent list is what gives way. That it holds sixty rows is a separate fact,
    // and the one this case is named for.
    recent: [],
  },
];

for (const entry of SIGNALS) {
  const said = signalCase(entry);
  eq(said.badge, entry.badge, entry.what + ' — the count');
  eq(said.dot, entry.dot, entry.what + ' — the corner mark');
  eq(said.hint, entry.hint, entry.what + ' — the panel head');
  eq(said.label, entry.label, entry.what + ' — the button name');
  eq(said.title, entry.label + ' · drag', entry.what + ' — the tooltip is the same sentence');
  if (entry.recent !== undefined) {
    eq(said.recent, entry.recent, entry.what + ' — the recent rows');
  }
}

// The corner holds one mark and never two: with no number to draw it stays bare,
// because the recent list is not a backlog and so has nothing to say up there.
const quietOnly = booth(plugin, undefined, seedRecent(['q']));
const quietTree = openedTree(dockRoot(quietOnly.dock, {
  sessions: snapshot([session('q')]),
  status: statuses({}),
  workspaces: workspaceSnapshot([]),
}));
eq(rowsOf(readGroups(quietTree), 'recent'), ['q:idle'], 'a remembered Session that is not live draws its recent row');
eq(badgeOf(quietTree), null, 'and it is still not a number: the corner counts what is owed');
eq(dotNode(quietTree), null, 'nor does it bring back the drawer dot the pin set used to wear');

// ---------------------------------------------------------------------------
// 9. What the memory does with a catalog that moves under it: an identity outlives
// the row it came from, and only filing a Session away prunes it.
// ---------------------------------------------------------------------------

const goneBooth = booth(plugin, 'a remembered Session outlives its catalog entry');
const goneLive = {
  sessions: snapshot([session('keep', { running: true }), session('gone', { running: true })]),
  status: statuses({ keep: { running: true }, gone: { running: true } }),
  workspaces: workspaceSnapshot([]),
};
const goneRoot = dockRoot(goneBooth.dock, goneLive);
const goneRemembered = () => rememberedIn(goneBooth);
const goneRecent = () => recentRowsOf(goneRoot);

eq(goneRemembered(), ['keep', 'gone'], 'the memory holds both Sessions while the catalog carries them');
// They are running, so they draw in the running group rather than the recent list.
eq(goneRecent(), [], 'and neither of them draws a recent row while it is still live');

goneLive.sessions = snapshot([session('keep', { running: true })]);
goneLive.status = statuses({ keep: { running: true } });
goneRoot.flush();
eq(goneRemembered(), ['keep', 'gone'], 'a Session leaving the catalog is still remembered: the memory is identities, not a projection of the catalog');
eq(goneRecent(), [], 'but a remembered identity the catalog does not carry draws no row, and the other one is still running anyway');
eq(goneBooth.storage.touched.includes('removeItem ' + RECENT_KEY), false, 'nothing is pruned out of the document either');

// The row comes back on its own when the catalog carries the Session again, which
// is the whole reason the identity was kept rather than pruned.
goneLive.sessions = snapshot([session('keep', { running: true }), session('gone')]);
goneRoot.flush();
eq(goneRecent(), ['gone:idle'], 'and the row comes back with the catalog, without a reload');

// ---------------------------------------------------------------------------
// 5. Opening a Session: the dock asks the runtime to navigate, and that is all.
//
// What used to be the removal rule — entering a Session dropped it from the
// plugin's own queue — is not a thing this plugin may do any more. Opening a row
// says nothing about whether the Session stays remembered.
// ---------------------------------------------------------------------------

const edge = booth(plugin, 'opening a Session');
const edgeLive = {
  sessions: snapshot([session('a', { retainedBy: { mainView: 1 } }), session('b')]),
  status: statuses({ a: { running: true } }),
  workspaces: workspaceSnapshot([]),
};
const edgeRoot = dockRoot(edge.dock, edgeLive);
/** The recent rows at this moment, with the card held open. */
const edgeRows = () => recentRowsOf(edgeRoot);

edgeRoot.flush();
eq(edgeRows(), [], 'a Session that is running draws in its own group, not in the recent list');

// The panel's own path: the row asks the runtime to open the Session and the card
// closes. The memory it was read from is not the plugin's to change on the way.
const rowA = rowElement(edgeRoot.render(), 'a');
ok(rowA !== undefined, 'a running Session still renders as a panel row');
rowA.props.onOpen('a');
edgeRoot.flush();
eq(edge.record.opened, ['a'], 'opening a row still opens the Session');
eq(edge.record.gets, ['uiWorkspace'], 'the one host service the dock asks for is the one that opens a Session, so there is no memory writer for it to call');
eq(rememberedIn(edge), ['a'], 'and opening it leaves the memory exactly as it was');

// Which Session holds the main view makes no difference to any of it: a Session is
// remembered because it was noticed, not because it is the one on screen.
edgeLive.sessions = snapshot([session('a', { retainedBy: { mainView: 1 } }), session('b')]);
edgeRoot.flush();
eq(rememberedIn(edge), ['a'], 'another Session taking the main view clears nothing');
edgeLive.sessions = snapshot([session('a'), session('b', { retainedBy: { mainView: 1 } })]);
edgeRoot.flush();
eq(rememberedIn(edge), ['a'], 'and entering the remembered Session leaves it remembered');

// ---------------------------------------------------------------------------
// 5b. Opening a Session in the inbox promotes it to the front of recent
// ---------------------------------------------------------------------------

const promoBooth = booth(plugin, 'opening a Session promotes it to the front', seedRecent(['first', 'second', 'third']));
const promoLive = {
  sessions: snapshot([
    session('first'),
    session('second'),
    session('third'),
    session('runner'),
  ]),
  status: statuses({ runner: { running: true } }),
  workspaces: workspaceSnapshot([]),
};
const promoRoot = dockRoot(promoBooth.dock, promoLive);
promoRoot.flush();

eq(rememberedIn(promoBooth), ['runner', 'first', 'second', 'third'], 'runner was noticed on boot and placed at front');

// 1. Opening a recent row moves it to index 0:
const rowThird = rowElement(openedTree(promoRoot), 'third');
ok(rowThird !== undefined, 'session third is rendered');
rowThird.props.onOpen('third');
promoRoot.flush();
eq(promoBooth.record.opened, ['third'], 'opening session third calls openSession');
eq(rememberedIn(promoBooth), ['third', 'runner', 'first', 'second'], 'opening session third promotes it to index 0 in memory');
eq(rowsOf(readGroups(openedTree(promoRoot)), 'recent'), ['third:idle', 'first:idle', 'second:idle'], 'and third draws first in the recent group');

// 2. Opening a running row puts it at index 0 of memory:
const rowRunner = rowElement(openedTree(promoRoot), 'runner');
ok(rowRunner !== undefined, 'session runner is rendered in running group');
rowRunner.props.onOpen('runner');
promoRoot.flush();
eq(rememberedIn(promoBooth), ['runner', 'third', 'first', 'second'], 'opening running session promotes it to index 0');

// 3. Opening a session that was previously cleared un-clears it and puts it at index 0:
const clearTestBooth = booth(plugin, 'opening a cleared session restores it', seedRecent(['x', 'y']));
const clearTestLive = {
  sessions: snapshot([session('x'), session('y'), session('z')]),
  status: statuses({}),
  workspaces: workspaceSnapshot([]),
};
const clearTestRoot = dockRoot(clearTestBooth.dock, clearTestLive);
clearTestRoot.flush();
const clearTreeNow = () => openedTree(clearTestRoot);
const clearButton = (id) => {
  const row = rowElement(clearTreeNow(), id);
  if (row === undefined) return undefined;
  const children = createRoot(row.type, row.props).render().props.children;
  return children.find((node) => node.props !== undefined && node.props.className === 'dshSessionInbox_clear');
};
clearButton('y').props.onClick();
clearTestRoot.flush();
eq(rememberedIn(clearTestBooth), ['x'], 'session y was cleared from memory');
// y starts running and renders in the running group
clearTestLive.status = statuses({ y: { running: true } });
clearTestRoot.flush();
const rowY = rowElement(clearTreeNow(), 'y');
ok(rowY !== undefined, 'y is now rendered in running group');
rowY.props.onOpen('y');
clearTestRoot.flush();
eq(rememberedIn(clearTestBooth), ['y', 'x'], 'opening cleared session y restores it to index 0 of memory');

// 4. Capacity and forgiveness: opening beyond RECENT_LIMIT keeps running sessions
const capTestBooth = booth(plugin, 'opening under capacity limit protects running sessions', seedRecent([
  's1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9', 's10'
]));
const capTestLive = {
  sessions: snapshot([
    session('s1'), session('s2'), session('s3'), session('s4'), session('s5'),
    session('s6'), session('s7'), session('s8'), session('s9'), session('s10'),
    session('newbie'),
  ]),
  status: statuses({ s10: { running: true }, newbie: { completionUnread: true } }),
  workspaces: workspaceSnapshot([]),
};
const capTestRoot = dockRoot(capTestBooth.dock, capTestLive);
capTestRoot.flush();
const rowNewbie = rowElement(openedTree(capTestRoot), 'newbie');
ok(rowNewbie !== undefined, 'newbie is rendered as unread row');
rowNewbie.props.onOpen('newbie');
capTestRoot.flush();
const capTestRemembered = rememberedIn(capTestBooth);
eq(capTestRemembered.length, 10, 'memory length does not exceed 10');
eq(capTestRemembered[0], 'newbie', 'newbie is at index 0');
ok(capTestRemembered.includes('s10'), 'running session s10 is protected and not evicted');
ok(!capTestRemembered.includes('s9'), 'oldest quiet session s9 was evicted instead');

// 5. Opening waiting and unread rows promotes them, while external navigation does not:
const actBooth = booth(plugin, 'opening waiting and unread rows promotes them', seedRecent(['r1', 'r2']));
const actLive = {
  sessions: snapshot([
    session('r1'), session('r2'), session('w1'), session('u1')
  ]),
  status: statuses({
    w1: { pendingInteraction: { kind: 'approval', toolName: 'test', reason: 'ok' } },
    u1: { completionUnread: true },
  }),
  workspaces: workspaceSnapshot([]),
};
const actRoot = dockRoot(actBooth.dock, actLive);
actRoot.flush();
// Click unread row u1:
const rowU1 = rowElement(openedTree(actRoot), 'u1');
ok(rowU1 !== undefined, 'unread row u1 is rendered');
rowU1.props.onOpen('u1');
actRoot.flush();
eq(rememberedIn(actBooth)[0], 'u1', 'opening unread row u1 promotes it to index 0');

// Click waiting row w1:
const rowW1 = rowElement(openedTree(actRoot), 'w1');
ok(rowW1 !== undefined, 'waiting row w1 is rendered');
rowW1.props.onOpen('w1');
actRoot.flush();
eq(rememberedIn(actBooth)[0], 'w1', 'opening waiting row w1 promotes it to index 0');

// External navigation (changing mainView without plugin interaction) does not affect order:
actLive.sessions = snapshot([
  session('r1'), session('r2', { retainedBy: { mainView: 1 } }), session('w1'), session('u1')
]);
actRoot.flush();
eq(rememberedIn(actBooth)[0], 'w1', 'external mainView change leaves w1 at index 0');

// 6. Desktop notification click promotes session:
const noteBooth = booth(plugin, 'desktop notification click promotes session', seedRecent(['n1', 'n2']));
harnessNotifications.length = 0;
const noteLive = {
  sessions: snapshot([session('n1'), session('n2')]),
  status: statuses({}),
  workspaces: workspaceSnapshot([]),
};
const noteRoot = dockRoot(noteBooth.dock, noteLive);
noteRoot.flush();
// Introduce n3 with pending interaction on subsequent update so primed announcement fires
noteLive.sessions = snapshot([session('n1'), session('n2'), session('n3')]);
noteLive.status = statuses({ n3: { pendingInteraction: { kind: 'approval', toolName: 'bash', reason: 'run' } } });
noteRoot.flush();
ok(harnessNotifications.length > 0, 'a desktop notification was posted for n3');
const n3Note = harnessNotifications[harnessNotifications.length - 1];

// Introduce n4 which takes index 0 ahead of n3
noteLive.sessions = snapshot([session('n1'), session('n2'), session('n3'), session('n4')]);
noteLive.status = statuses({
  n3: { pendingInteraction: { kind: 'approval', toolName: 'bash', reason: 'run' } },
  n4: { pendingInteraction: { kind: 'approval', toolName: 'bash', reason: 'run' } },
});
noteRoot.flush();
eq(rememberedIn(noteBooth)[0], 'n4', 'n4 is currently at index 0');

// Now user clicks n3's notification
n3Note.onclick();
noteRoot.flush();
eq(rememberedIn(noteBooth)[0], 'n3', 'clicking desktop notification for n3 promoted n3 back to index 0');

// ---------------------------------------------------------------------------
// 6. The corner: one mark, and the recent list is not one of the things that puts
// something there.
//
// The number is a backlog. A way back to a Session that has stopped asking is not
// a backlog, and the pin set's bare dot went with the pin set: with nothing counted
// the corner is simply empty, however full the recent list is and whatever is
// running behind it. One of those Sessions is running in the case below, which is
// where the absence of a second mark — and of the turning disc altogether — is held.
// ---------------------------------------------------------------------------

const markBooth = booth(plugin, 'the corner mark', seedRecent(['p', 'q']));
const markLive = {
  sessions: snapshot([session('p'), session('q'), session('r')]),
  status: statuses({ r: { running: true } }),
  workspaces: workspaceSnapshot([]),
};
const markRoot = dockRoot(markBooth.dock, markLive);

let markTree = openedTree(markRoot);
eq(badgeOf(markTree), null, 'a recent list on its own puts no number in the corner');
eq(dotNode(markTree), null, 'and draws no mark there either: the corner is for what is owed');
eq(washOf(markTree), null, 'nor does the material carry the turn in flight any more: nothing up there moves');
eq(fabOf(markTree).props['aria-label'], 'title, 1 running', 'and the name reports running, leaving the recent list out of the sentence');
eq(rowsOf(readGroups(markTree), 'recent'), ['p:idle', 'q:idle'], 'while the panel does draw them, under their own heading');

// A number arrives and the corner becomes the number. Nothing about the recent
// list changes: it never had the corner to begin with.
markLive.status = statuses({ r: { running: true }, f: { completionUnread: true } });
markLive.sessions = snapshot([session('p'), session('q'), session('r'), session('f')]);
markRoot.flush();
markTree = markRoot.render();
eq(badgeOf(markTree), { text: '1', className: 'dshSessionInbox_dockCount dshSessionInbox_dockCountUnread' }, 'a finished turn is what the corner counts');
eq(dotNode(markTree), null, 'and there is still no second mark beside it');

// The turn finishes too, and the corner goes back to being empty rather than
// falling back to a mark for the recent list.
markLive.status = statuses({});
markRoot.flush();
markTree = markRoot.render();
eq(badgeOf(markTree), null, 'the last counted row clearing takes the number away');
eq(dotNode(markTree), null, 'and nothing takes its place');

// ---------------------------------------------------------------------------
// 8b. The ceiling is a limit on the drawing, and on nothing else.
//
// The rows a moment produces and the rows the panel can show are two different
// things, and the announce effect reasons about the first: read from the drawn rows,
// a Session pushed off a full card would look like one that had gone away, and the
// page would announce a turn as finished while it was still running — spending the
// edge, so the real completion would never be announced at all.
// ---------------------------------------------------------------------------

const fullBooth = booth(plugin, 'the full set and the drawn set');
const wideIds = Array.from({ length: 14 }, (_, at) => 'w' + String(at).padStart(2, '0'));
const wideLive = {
  sessions: snapshot(wideIds.map((id, at) => session(id, { updatedAt: 1000 + at }))),
  status: statuses(Object.fromEntries(wideIds.map((id) => [id, { pendingInteraction: { key: 'k', kind: 'question', sessionId: id } }]))),
  workspaces: workspaceSnapshot([]),
};
const wideRoot = dockRoot(fullBooth.dock, wideLive);
const wideTree = openedTree(wideRoot);
const allRows = groupOrder(wideTree).reduce((total, label) => total + readGroups(wideTree)[label].length, 0);
eq(allRows, 10, 'the card draws ten rows');
eq(!!badgeOf(wideTree), true, 'while the number on the button is the backlog itself, which is fourteen');

// ---------------------------------------------------------------------------
// 7. Placement: the card is measured, and clamped into the window.
// ---------------------------------------------------------------------------

// Its own plugin instance: the listener counts below are this section's window's,
// not whichever stub an earlier booth left installed.
const placePlugin = loadPlugin();
const placeBooth = booth(placePlugin, 'panel placement');
const placeLive = {
  sessions: snapshot([session('a')]),
  status: statuses({ a: { completionUnread: true } }),
  workspaces: workspaceSnapshot([]),
};
/** The button at the default bottom-right corner of a 1280×800 window. */
const BUTTON = { left: 1216, top: 736, width: 44, height: 44 };
const WIDE = { width: 1280, height: 800 };

/** The corner a freshly opened card lands on, for one window and one pair of boxes. */
function placedCorner(viewport, boxTable) {
  useViewport(viewport.width, viewport.height);
  useBoxes(boxTable);
  return panelCorner(pressFab(dockRoot(placeBooth.dock, placeLive)));
}

const CARD = { left: 0, top: 0, width: 300, height: 260 };
const cardAt = (width, height) => ({ left: 0, top: 0, width: width, height: height });

// Before anything is measured the card keeps the corner the button's own box
// implies; the layout effect replaces it before the frame is painted, so this
// value is a starting point rather than something a user ever sees.
useViewport(WIDE.width, WIDE.height);
useBoxes();
eq(panelCorner(pressFab(dockRoot(placeBooth.dock, placeLive))),
  { right: '0px', bottom: 'calc(100% + 10px)' }, 'an unmeasured card still has a corner to sit in');

eq(placedCorner(WIDE, { dshSessionInbox_dock: BUTTON, dshSessionInbox_panel: CARD }),
  { left: '-256px', top: '-270px' }, 'the card hangs off the button, clear of it by the gap');
// The width is the rendered card's, so a narrower card sits closer to the button:
// nothing here is derived from a 420px constant.
eq(placedCorner(WIDE, { dshSessionInbox_dock: BUTTON, dshSessionInbox_panel: cardAt(280, 200) }),
  { left: '-236px', top: '-210px' }, 'a narrower card sits closer to the button, because the measured box decides');

// The case the fixed-constant rule got wrong: a window too narrow for the card
// beside the button. The card moves inside the window instead of hanging off it.
eq(placedCorner({ width: 320, height: 800 }, {
  dshSessionInbox_dock: { left: 256, top: 736, width: 44, height: 44 },
  dshSessionInbox_panel: cardAt(288, 200),
}), { left: '-240px', top: '-210px' }, 'a card that fits on neither side of the button is clamped into the window');

// A button with no room above it opens the card downwards, whatever row of the
// window it sits in.
eq(placedCorner(WIDE, {
  dshSessionInbox_dock: { left: 1216, top: 20, width: 44, height: 44 },
  dshSessionInbox_panel: CARD,
}), { left: '-256px', top: '54px' }, 'a button with no room above opens the card below itself');

// And a card with no room below either is pinned to the margin rather than
// pushed past it.
eq(placedCorner({ width: 1280, height: 300 }, {
  dshSessionInbox_dock: { left: 1216, top: 20, width: 44, height: 44 },
  dshSessionInbox_panel: CARD,
}), { left: '-256px', top: '4px' }, 'a card taller than the room left is pinned to the margin');

// Two things invalidate a corner: the card growing a row, and the window being
// resized. Both are watched while the card is open, and neither outlives it.
const watched = dockRoot(placeBooth.dock, placeLive);
const resizeWatchers = () => placePlugin.listeners.filter((entry) => entry.type === 'resize').length;
useViewport(WIDE.width, WIDE.height);
useBoxes({ dshSessionInbox_dock: BUTTON, dshSessionInbox_panel: CARD });
const watchersBefore = resizeWatchers();
pressFab(watched);
eq(resizeWatchers(), watchersBefore + 1, 'an open card watches for the window resizing under it');
pressFab(watched);
eq(resizeWatchers(), watchersBefore, 'a closed card stops watching');

// ---------------------------------------------------------------------------

console.log('\n' + (failures === 0 ? 'PASS' : 'FAIL') + ' — ' + (checks - failures) + '/' + checks + ' checks');
process.exit(failures === 0 ? 0 : 1);
