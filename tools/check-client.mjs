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
 *     the bundle touches — the storage document is a tripwire rather than a
 *     dependency: the plugin owns no state, so it must never open one;
 *   - a hook runtime that renders a component function again on demand, which is
 *     how a test changes the fakes it feeds in and asks for another pass;
 *   - a `ctx` that records slot registrations, injections, dictionaries, host
 *     lookups and the effects `apply()` installs.
 *
 * What it checks: the single registration and its absent inject face, the
 * dictionaries, how the drawer reads the runtime's pin set through the standard
 * `useWorkspaces` prop (an unanswered snapshot files nothing, a ready one files
 * the pins in pin order), group precedence and the pinned row's mark, the
 * count's type and number — and the sentence the panel head, the tooltip and the
 * accessible name share — with the pinned drawer kept out of that number, the
 * bare dot the button draws in the number's place, the running wash's showing
 * state and the stylesheet facts behind it, and the measured panel placement. It
 * does not check pixels or real app integration — that stays with the browser.
 * The wash is the clearest example of that line: this harness can prove the class
 * is on the button exactly when a Session is running and that the rule it names
 * is the accent at one strength on one period, and it cannot prove the result
 * reads as "in flight" to anyone looking at it.
 *
 * Run: node tools/check-client.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const CLIENT_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'client.js');
const DOCK_SLOT = 'shell.overlay';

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
 * A storage document that logs every touch. The plugin keeps no state of its
 * own, so the sections below assert this log stays empty: one `getItem` here
 * would mean a second, staler copy of the runtime's pin set had appeared.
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
  useStorage(createStorage());
  let captured;
  window.__ModuleLoader__.load = (definition) => { captured = definition; };
  vm.runInThisContext(readFileSync(CLIENT_PATH, 'utf8'), { filename: 'client.js' });
  if (captured === undefined) throw new Error('the bundle registered no factory');
  // Shipped artwork is faked as a marker component: enough to prove which path the
  // plugin takes, without reimplementing the icon set in the harness. The dock draws
  // its dot states from `StateDot` and its pinned mark from `IconPinFillRegular`.
  const artwork = options !== undefined && options.bareArtwork === true ? {} : {
    StateDot: function StateDot(props) {
      return React.createElement('span', { 'data-shipped': 'state-dot', 'data-state': props.state, 'data-appearance': props.appearance });
    },
    IconPinFillRegular: function IconPinFillRegular(props) {
      return React.createElement('svg', { 'data-shipped': 'pin', width: props.size, height: props.size, className: props.className });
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
 */
function booth(plugin, label) {
  if (label !== undefined) console.log('\n# ' + label);
  const storage = createStorage();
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
 * dock reads the pin set through. `pinnedSessionIds` is the registry-global pin
 * set in pin order, most recently pinned first.
 */
function workspaceSnapshot(pinnedSessionIds, extra) {
  return Object.assign({
    phase: 'ready',
    state: 'idle',
    pinnedSessionIds,
    archivedSessionIds: [],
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

/** The drawer's own corner mark, or null when the button wears a number instead. */
function dotNode(tree) {
  return findAll(tree, (node) => node.props.className === 'dshSessionInbox_dockDot')[0] ?? null;
}

/** The running wash the button always carries, as whether it is showing. The
 * element is mounted either way — that is the point of it — so what a check reads
 * is the class that fades it in, and the fact that it stays out of the a11y tree
 * while the button's own name does the reporting. */
function washOf(tree) {
  const nodes = findAll(tree, (node) => typeof node.props.className === 'string' && node.props.className.startsWith('dshSessionInbox_wash'));
  if (nodes.length === 0) return null;
  return {
    on: nodes[0].props.className.includes('dshSessionInbox_washOn'),
    hidden: nodes[0].props['aria-hidden'] === 'true',
  };
}

/** The button's tray glyph, found by what it is rather than by where it sits: the
 * wash is a sibling of it, and a layer added in front must not be able to hide it
 * from a check that used to count children. */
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
// 1. Wiring: one seat, the dictionaries, the stylesheet, no state of its own.
// ---------------------------------------------------------------------------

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
eq(base.storage.touched, [], 'apply opens no storage document: the plugin keeps no state of its own');
ok(plugin.listeners.length === 0, 'apply installs no listener at all: there is no second copy of the pin set to keep in step');

eq(base.record.dictionaries['sessionInbox:zh'].close, '关闭收件箱', 'the zh dictionary is registered under the plugin namespace');

for (const locale of ['zh', 'en']) {
  const dict = base.record.dictionaries['sessionInbox:' + locale];
  ok(dict !== undefined, locale + ' dictionary is registered');
  eq(typeof dict.pinned === 'string' && dict.pinned !== '', true, locale + ' dictionary names the pinned drawer');
  eq([dict.later, dict.laterAdd, dict.laterRemove].every((value) => value === undefined), true, locale + ' dictionary drops the three deferral words');
}

eq(base.record.dictionaries['sessionInbox:zh'].pinned, '置顶', 'the zh dictionary names the drawer 置顶');
eq(base.record.dictionaries['sessionInbox:en'].pinned, 'Pinned', 'the en dictionary names the drawer Pinned');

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
// The drawer is the one mark with two jobs, and they want different greys. The panel's
// pinned mark is the platform's own pin glyph, so it takes the ink the Session list
// draws that glyph in; the button's dot is picked for weight on a 44px disc and is the
// base palette's cool grey, which is one value in both schemes.
ok(ruleHas('.dshSessionInbox_pin', 'color: var(--dsw-alias-label-caption)'), "the pinned row mark takes the ink the Session list draws its pin in, not the button's grey");
ok(ruleHas('.dshSessionInbox_pin', 'flex: none'), 'and it holds its own size on the row line');
// The hollow step the pinned row used to wear is gone with the shape it borrowed: the
// platform draws that circle for a checklist step that has not run, which is the one
// thing a pinned row is not.
ok(sheet().includes('dshSessionInbox_markPinned') === false, 'no rule draws the borrowed pending step any more');
// A turn in flight and a pinned drawer get no rule here at all: neither is a type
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
// The drawer's mark on the button: the number's corner holds either a figure or
// this dot, never both, so the two can never be read as one statement.
ok(ruleHas('.dshSessionInbox_dockCount', 'top: -3px; right: -3px') && ruleHas('.dshSessionInbox_dockDot', 'top: -3px; right: -3px'), "the dot sits in the number's own corner, so the two can never stand side by side");
// One corner, one box: the mark that stands there borrows the count's height rather
// than naming one of its own, so the button cannot resize with what it is holding.
eq(declared('.dshSessionInbox_dockDot', 'height'), declared('.dshSessionInbox_dockCount', 'height'), "the dot stands in the count's own box, not a size of its own");
// The running wash is the button's own material rather than a third thing the
// corner could hold. It names the system accent at one fixed strength, turns on a
// period of its own, and is always mounted so the turn is continuous; only the
// class the script adds changes, and that class fades rather than mounts.
ok(ruleHas('.dshSessionInbox_wash', 'color-mix(in srgb, var(--dsw-alias-brand-primary-new-colorprimary-new-color) 16%, transparent)'), 'the running wash is the system accent at one fixed strength');
ok(ruleHas('.dshSessionInbox_wash', 'conic-gradient'), 'the wash is a gradient inside the disc rather than a ring drawn beside it');
ok(ruleHas('.dshSessionInbox_wash', '6s linear infinite'), 'the wash turns on its own slow period, far under the row spinners');
ok(ruleHas('.dshSessionInbox_wash', 'opacity: 0') && ruleHas('.dshSessionInbox_washOn', 'opacity: 1'), 'the wash is faded in by its class rather than mounted by it');
ok(cssRule('.dshSessionInbox_wash').includes('transition: opacity 240ms'), 'the wash arrives over a fade rather than a jump');
ok(ruleHas('.dshSessionInbox_wash', 'z-index: -1'), 'the wash sits over the fill and under everything the button draws on top of itself');
ok(cssRule('.dshSessionInbox_wash').includes('pointer-events: none'), 'the wash never takes a pointer from the drag handle it covers');
// The number and the dot opt out of the app's superellipse because each is a
// small round mark. The wash must not: it has to be the button's own shape, and
// pinning it to a circle would leave the lobes short of the disc on its diagonals.
ok(cssRule('.dshSessionInbox_wash').includes('corner-shape') === false, "the wash takes the button's own corner shape rather than pinning a circle inside it");
ok(sheet().includes('.dshSessionInbox_wash { animation: none; }'), 'the wash keeps its shape and loses its turn for a reader who asked for less motion');
ok(declared('.dshSessionInbox_dockDot', 'height') !== undefined, 'and that box is a size the stylesheet actually declares');
ok(ruleHas('.dshSessionInbox_dockDot', 'border-radius: 50%'), 'the dot is a round disc, not a figure in a pill');
// The app paints every corner as a superellipse — `--dsw-corner-shape` on `:root`,
// applied to `*` under `@supports` — and a radius alone cannot hold a shape against
// that. Both marks declare a round one, so both opt back out, the way the app's own
// round controls do; without this the dot is a squircle and the pill's ends square off.
ok(ruleHas('.dshSessionInbox_dockCount', 'corner-shape: round'), 'the number opts out of the app-wide superellipse, so it stays the pill its radius declares');
ok(ruleHas('.dshSessionInbox_dockDot', 'corner-shape: round'), 'and the drawer dot stays the circle its radius declares, for the same reason');
// Neither mark draws a rim. The theme's rim token is a translucent ink built for glass
// surfaces, and on a mark it can only composite with what it encloses — so it either
// whispers, or draws nothing at all when the fill is that same ink. Each fill is the
// whole mark instead, and each stands off the button by itself.
eq(declared('.dshSessionInbox_dockCount', 'border'), undefined, 'the number draws no rim');
eq(declared('.dshSessionInbox_dockDot', 'border'), undefined, 'and the drawer dot draws none either');
// The drawer's fill is a static grey rather than a state colour or the scheme's own
// tertiary: one value in both schemes, so the mark reads the same either way, and light
// enough on the light disc that a mark nobody is asking about carries no weight.
ok(ruleHas('.dshSessionInbox_dockDot', 'background: var(--dsw-static-neutral-bluish-400)'), 'the dot is a static grey, one value in both schemes, not a state colour');
// A full-width row is content-box by default, so its own side padding would push
// it past the body and summon a horizontal scrollbar.
ok(cssRule('.dshSessionInbox_row').includes('box-sizing: border-box'), 'a full-width row cannot outgrow the panel by its own padding');
ok(cssRule('.dshSessionInbox_panelBody').includes('overflow-y: auto; overflow-x: hidden'), 'the panel body scrolls vertically only');
// The card's width is its content's, held between a floor and a ceiling, and
// capped by the window: the placement pass measures what this produces.
ok(cssRule('.dshSessionInbox_panel').includes('width: max-content'), 'the card is as wide as its widest row, not a fixed 420px');
ok(cssRule('.dshSessionInbox_panel').includes('min-width: 280px'), 'a short inbox still reads as a card');
ok(cssRule('.dshSessionInbox_panel').includes('max-width: min(420px, calc(100vw - 32px))'), 'one long title cannot turn the card into a banner, or outgrow the window');

// ---------------------------------------------------------------------------
// 2. The pin set: the runtime's own, read through a standard prop.
//
// The drawer is the runtime's pin set and nothing else. The dock reads it
// through `useWorkspaces`, the same kind of standard prop `useSessions` already
// is, and keeps no copy: a snapshot that cannot answer means "unknown", which
// files nothing rather than filing an empty drawer.
// ---------------------------------------------------------------------------

const pinBooth = booth(plugin, 'the pin set');
const pinLive = {
  // The pin order is the only order the drawer uses, so the fixture makes it the
  // opposite of the recency order: 'b' was pinned last, though 'a' changed later.
  sessions: snapshot([session('a', { updatedAt: 5000 }), session('b', { updatedAt: 1000 })]),
  status: statuses({}),
  workspaces: workspaceSnapshot(['b', 'a']),
};
const pinRoot = dockRoot(pinBooth.dock, pinLive);
/** The drawer's rows at this moment, with the card open so the groups exist. */
const pinnedRows = () => rowsOf(readGroups(openedTree(pinRoot)), 'pinned');

eq(pinnedRows(), ['b:pinned', 'a:pinned'], "the drawer reads in the runtime's own pin order, most recently pinned first, not by recency");

// A snapshot that has not arrived is not an empty pin set: the drawer files nothing
// rather than reading the model's starting placeholder as an answer. A stream that
// failed is the other case — by then the set it carries is Host-confirmed, and the
// model keeps its last projection visible, so the inbox keeps drawing it.
pinLive.workspaces = workspaceSnapshot(['b', 'a'], { phase: 'pending' });
eq(pinnedRows(), [], 'a snapshot that has not answered files nothing as pinned');
pinLive.workspaces = workspaceSnapshot(['b', 'a'], { state: 'error' });
eq(pinnedRows(), ['b:pinned', 'a:pinned'], 'a dead stream keeps the set the host already confirmed on screen');
pinLive.workspaces = null;
eq(pinnedRows(), [], 'a missing snapshot files nothing as pinned');
pinLive.workspaces = workspaceSnapshot(undefined);
eq(pinnedRows(), [], 'a snapshot carrying no pin array files nothing as pinned');
pinLive.workspaces = workspaceSnapshot(['b', 'a']);
eq(pinnedRows(), ['b:pinned', 'a:pinned'], 'the drawer comes back with the snapshot, without a reload');

// The pin set is the runtime's data, and this plugin may only read it.
pinLive.workspaces = workspaceSnapshot(['b', 'a', 'b']);
eq(pinnedRows(), ['b:pinned', 'a:pinned'], 'a repeated identity files one row, on its first mention');
const pins = ['b', 'ghost'];
pinLive.workspaces = workspaceSnapshot(pins);
eq(pinnedRows(), ['b:pinned'], 'a pin for a Session the catalog does not carry draws no row');
ok(pinLive.workspaces.pinnedSessionIds === pins, "the very array the snapshot handed over is still the runtime's own");
eq(pinBooth.storage.touched, [], 'reading the pin set opens no storage document, because the plugin keeps no copy of it');

// ---------------------------------------------------------------------------
// 3. Groups and the badge.
// ---------------------------------------------------------------------------

const groupsBooth = booth(plugin, 'groups');
const live = {
  sessions: snapshot([session('a'), session('b'), session('c'), session('d')]),
  status: statuses({ b: { completionUnread: true }, c: { running: true } }),
  workspaces: workspaceSnapshot(['d', 'c', 'a']),
};
const root = dockRoot(groupsBooth.dock, live);

root.flush();
let tree = pressFab(root);
let groups = readGroups(tree);
eq(rowsOf(groups, 'pinned'), ['d:pinned', 'a:pinned'], 'pinned idle sessions fill the drawer, in pin order');
eq(rowsOf(groups, 'running'), ['c:run'], 'a pinned session that is running shows as running instead');
eq(rowsOf(groups, 'unread'), ['b:unread'], 'a finished session stays in its own group');
eq(badgeOf(tree), { text: '1', className: 'dshSessionInbox_dockCount dshSessionInbox_dockCountUnread' }, 'the badge counts the finished one and not the drawer, and takes the finished colour, under its one count style');
const tray = glyphOf(tree);
eq(tray.props.strokeWidth / Number(tray.props.viewBox.split(' ')[2]), 1 / 16, 'the floating button glyph keeps the shipped 1-in-16 stroke weight');

live.status = statuses({ a: { completionUnread: true }, c: { running: true }, d: { pendingInteraction: { key: 'k', kind: 'question', sessionId: 'd' } } });
root.flush();
groups = readGroups(root.render());
eq(rowsOf(groups, 'pinned'), [], 'nothing stays in the drawer once another state applies');
eq(rowsOf(groups, 'unread'), ['a:unread'], 'a pinned session that finishes unread shows as unfinished');
eq(rowsOf(groups, 'running'), ['c:run'], 'a pinned session that runs again shows as running');
eq(rowsOf(groups, 'waiting'), ['d:wait'], 'a pinned session that asks something shows as waiting');
eq(badgeOf(root.render()), { text: '2', className: 'dshSessionInbox_dockCount dshSessionInbox_dockCountWait' }, 'the count is the same whatever is pending, running and pinned sessions stay uncounted, and the waiting row wins the colour');

live.status = statuses({});
root.flush();
groups = readGroups(root.render());
eq(rowsOf(groups, 'pinned'), ['d:pinned', 'c:pinned', 'a:pinned'], 'the pins file back into the drawer once the other states clear, still in the runtime order');

// With one row of every kind present, the panel's group order is the one the
// plugin's own docs claim: waiting, unread, pinned, running.
live.workspaces = workspaceSnapshot(['a', 'd']);
live.status = statuses({ b: { completionUnread: true }, c: { running: true }, d: { pendingInteraction: { key: 'k', kind: 'question', sessionId: 'd' } } });
root.flush();
tree = root.render();
eq(groupOrder(tree), ['waiting', 'unread', 'pinned', 'running'], 'the panel reads waiting, then unread, then pinned, then running');
eq(rowElement(tree, 'a').props.row.laterAt, undefined, 'a row carries no deferral timestamp any more');
/** The mark slot one row draws, through the row component and the mark component. */
const markSlotOf = (id) => {
  const row = rowElement(tree, id);
  return drawDeep(createRoot(row.type, row.props).render().props.children[0], 1);
};
/** The state mark inside that slot, drawn down to the element carrying the state. */
const marks = (id) => drawDeep(markSlotOf(id).props.children[0], 2);
const markOf = (id) => [marks(id).props['data-state'], marks(id).props['data-appearance']];

// Every row wears the platform's own vocabulary, the same one the Session list
// draws: a pinned row wears the platform's pin glyph — pinning is a decision, not a
// state — a finished turn is done, a turn in flight is the spinner, and something
// waiting on the user is attention.
live.workspaces = workspaceSnapshot(['a', 'd']);
live.status = statuses({ b: { completionUnread: true }, c: { running: true } });
root.flush();
tree = root.render();
const pinnedMark = marks('a');
eq(pinnedMark.props['data-shipped'], 'pin', 'a pinned row wears the platform pin mark, not a state dot');
eq([pinnedMark.props.width, pinnedMark.props.className], [14, 'dshSessionInbox_pin'], "and takes the size the Session list draws it at with the ink the panel names for it");
eq(markOf('b'), ['done', 'dot'], 'a finished session wears the platform done state');
eq(markOf('c'), ['ongoing', 'dot'], 'a running session wears the platform spinner, as the Session list does');

// The platform draws its ongoing state as a 14px ring where every solid state is a
// 10px dot, so the mark owns a fixed slot: the artwork keeps its own size and the
// row's title still starts on one column whichever mark precedes it.
eq(markSlotOf('b').props.className, 'dshSessionInbox_markSlot', 'a finished row draws its dot inside the mark slot');
eq(markSlotOf('c').props.className, 'dshSessionInbox_markSlot', 'a running row draws its wider spinner inside that same slot');
const slotRule = cssRule('.dshSessionInbox_markSlot');
ok(slotRule !== undefined && slotRule.includes('width: 14px') && slotRule.includes('height: 14px'), 'the slot is one fixed size, so a wider mark cannot move the title');
ok(slotRule.includes('flex: none'), 'a long title cannot squeeze the slot');
ok(slotRule.includes('align-items: center') && slotRule.includes('justify-content: center'), 'every mark shares one axis inside the slot, whatever its size');

live.status = statuses({ a: { pendingInteraction: { key: 'k', kind: 'approval', sessionId: 'a' } } });
root.flush();
tree = root.render();
eq(markOf('a'), ['warning', 'dot'], 'a session waiting on you wears the platform attention state');

// The same four rows in a composition whose artwork module is missing entirely. The
// dot states keep the same dot in the same colour and the running one has to stay a
// spinner, because motion is most of what separates a turn in flight from a state
// dot — but the pinned row falls back to the panel's own copy of the platform's pin
// rather than to any state shape, because a pin is what that icon means everywhere
// else in the app.
const bareDockPlugin = loadPlugin({ bareArtwork: true });
const bareDockBooth = booth(bareDockPlugin, 'row marks, artwork missing');
const bareLive = {
  sessions: snapshot([session('a'), session('b'), session('c'), session('d')]),
  status: statuses({ a: { pendingInteraction: { key: 'k', kind: 'approval', sessionId: 'a' } }, b: { completionUnread: true }, c: { running: true } }),
  workspaces: workspaceSnapshot(['d']),
};
const bareTree = pressFab(dockRoot(bareDockBooth.dock, bareLive));
const bareSlotOf = (id) => {
  const row = rowElement(bareTree, id);
  return drawDeep(createRoot(row.type, row.props).render().props.children[0], 1);
};
const bareMarkOf = (id) => drawDeep(bareSlotOf(id).props.children[0], 3);

eq(bareMarkOf('a').props.className, 'dshSessionInbox_mark dshSessionInbox_markWait', 'without the primitive a waiting row keeps the shipped attention colour');
eq(bareMarkOf('b').props.className, 'dshSessionInbox_mark dshSessionInbox_markUnread', 'without the primitive a finished row keeps the shipped done colour');
const barePin = bareMarkOf('d');
eq(barePin.type, 'svg', 'without the primitive a pinned row still draws a pin rather than a state dot');
eq([barePin.props.className, barePin.props.width, barePin.props.viewBox], ['dshSessionInbox_pin', 14, '0 0 16 16'], "the fallback pin repeats the shipped icon's 14px edge, its 16-unit box and the panel's ink");
eq(barePin.props.children.map((path) => path.props.d), [
  'M9.96976 1.70572L13.1554 3.93629L10.9019 8.12317L11.5158 11.605L10.7192 12.7427L2.52767 7.00693L3.3243 5.86922L6.80612 5.25528L9.96976 1.70572Z',
  'M6.05285 9.47511C6.27284 9.16094 6.70586 9.08458 7.02003 9.30457C7.3342 9.52455 7.41055 9.95757 7.19057 10.2717L3.98587 14.4708L3.21223 13.9291L6.05285 9.47511Z',
], 'the fallback pin repeats the shipped geometry, both the shaded body and the needle');
eq(barePin.props.children.map((path) => path.props.fill), ['currentColor', 'currentColor'], 'and paints both paths in the ink the class hands it');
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
// 3b. The count: one number, one type.
//
// The number is the actionable backlog — waiting and finished — because a turn
// in flight needs nothing from the user and a pinned Session was put aside by
// their own hand. Running is reported after the number rather than counted in
// it, and the drawer never joins it at all: it shows as a bare dot in the
// number's place. The panel's head, the button's tooltip and its accessible name
// all read one sentence, so they are checked together. The one surface running
// does own is the button's material, so each case carries the wash's showing
// state too — and because these cases run with the card open, that state is also
// where "opening the panel does not quiet the button" is held.
// ---------------------------------------------------------------------------

const signalBooth = booth(plugin, 'the count');
const signalLive = { sessions: snapshot([]), status: statuses({}), workspaces: workspaceSnapshot([]) };
const signalRoot = dockRoot(signalBooth.dock, signalLive);
const approval = (id) => ({ pendingInteraction: { key: 'k', kind: 'approval', sessionId: id } });
const MANY = Array.from({ length: 100 }, (_, at) => 'many' + at);
const HALF = Array.from({ length: 60 }, (_, at) => 'half' + at);
const OTHERS = Array.from({ length: 60 }, (_, at) => 'other' + at);
const HELD = Array.from({ length: 60 }, (_, at) => 'held' + at);
const unreadAll = (ids) => Object.fromEntries(ids.map((id) => [id, { completionUnread: true }]));
const waitingAll = (ids) => Object.fromEntries(ids.map((id) => [id, approval(id)]));

/** One case: the rows, their statuses, the pins, and what each surface says. */
function signalCase(entry) {
  signalLive.sessions = snapshot(entry.rows.map((id) => session(id)));
  signalLive.status = statuses(entry.status);
  signalLive.workspaces = workspaceSnapshot(entry.pinned);
  signalRoot.flush();
  const tree = openedTree(signalRoot);
  const fab = fabOf(tree);
  return {
    badge: badgeOf(tree),
    dot: dotNode(tree) !== null,
    hint: hintOf(tree),
    label: fab.props['aria-label'],
    title: fab.props.title,
    wash: washOf(tree),
  };
}

const SIGNALS = [
  {
    what: 'a waiting session outranks a finished one, a pinned one and two turns in flight',
    rows: ['w', 'f', 'p', 'r1', 'r2'],
    status: { w: approval('w'), f: { completionUnread: true }, r1: { running: true }, r2: { running: true } },
    pinned: ['p'],
    badge: { text: '2', className: 'dshSessionInbox_dockCount dshSessionInbox_dockCountWait' },
    dot: false,
    hint: '2 pending, 2 running',
    label: 'title, 2 pending, 1 waiting, 1 unread, 1 pinned, 2 running',
    wash: { on: true, hidden: true },
  },
  {
    what: 'a finished session takes the count once nothing waits',
    rows: ['f'],
    status: { f: { completionUnread: true } },
    pinned: [],
    badge: { text: '1', className: 'dshSessionInbox_dockCount dshSessionInbox_dockCountUnread' },
    dot: false,
    hint: '1 pending',
    label: 'title, 1 pending, 1 unread',
    wash: { on: false, hidden: true },
  },
  {
    what: 'a pinned session alone is held, not counted, so the button draws the drawer dot instead of a number',
    rows: ['p'],
    status: {},
    pinned: ['p'],
    badge: null,
    dot: true,
    hint: 'none',
    label: 'title, 1 pinned',
    wash: { on: false, hidden: true },
  },
  {
    what: 'the dot stands while a turn runs beside the drawer, which is reported and never counted',
    rows: ['p', 'r'],
    status: { r: { running: true } },
    pinned: ['p'],
    badge: null,
    dot: true,
    hint: 'none, 1 running',
    label: 'title, 1 pinned, 1 running',
    wash: { on: true, hidden: true },
  },
  {
    what: 'turns in flight alone leave nothing to count, so there is no count and no dot',
    rows: ['r1', 'r2', 'r3'],
    status: { r1: { running: true }, r2: { running: true }, r3: { running: true } },
    pinned: [],
    badge: null,
    dot: false,
    hint: 'none, 3 running',
    label: 'title, 3 running',
    wash: { on: true, hidden: true },
  },
  {
    what: 'nothing pending, pinned or running leaves no count and no mark at all',
    rows: [],
    status: {},
    pinned: [],
    badge: null,
    dot: false,
    hint: 'none',
    label: 'title',
    wash: { on: false, hidden: true },
  },
  {
    what: 'the number is capped where it is drawn and where it is spoken',
    rows: MANY,
    status: unreadAll(MANY),
    pinned: [],
    badge: { text: '99+', className: 'dshSessionInbox_dockCount dshSessionInbox_dockCountUnread' },
    dot: false,
    hint: '99+ pending',
    label: 'title, 99+ pending, 99+ unread',
    wash: { on: false, hidden: true },
  },
  {
    what: 'the cap starts one past ninety-nine',
    rows: MANY.slice(0, 99),
    status: unreadAll(MANY.slice(0, 99)),
    pinned: [],
    badge: { text: '99', className: 'dshSessionInbox_dockCount dshSessionInbox_dockCountUnread' },
    dot: false,
    hint: '99 pending',
    label: 'title, 99 pending, 99 unread',
    wash: { on: false, hidden: true },
  },
  {
    what: 'a group stays under the cap while the two of them together are capped',
    rows: HALF.concat(OTHERS),
    status: Object.assign(waitingAll(HALF), unreadAll(OTHERS)),
    pinned: [],
    badge: { text: '99+', className: 'dshSessionInbox_dockCount dshSessionInbox_dockCountWait' },
    dot: false,
    hint: '99+ pending',
    label: 'title, 99+ pending, 60 waiting, 60 unread',
    wash: { on: false, hidden: true },
  },
  {
    what: 'the drawer never joins a capped number, however many rows it holds',
    rows: MANY.concat(HELD),
    status: unreadAll(MANY),
    pinned: HELD,
    badge: { text: '99+', className: 'dshSessionInbox_dockCount dshSessionInbox_dockCountUnread' },
    dot: false,
    hint: '99+ pending',
    label: 'title, 99+ pending, 99+ unread, 60 pinned',
    wash: { on: false, hidden: true },
  },
];

for (const entry of SIGNALS) {
  const said = signalCase(entry);
  eq(said.badge, entry.badge, entry.what + ' — the count');
  eq(said.dot, entry.dot, entry.what + ' — the corner mark');
  eq(said.hint, entry.hint, entry.what + ' — the panel head');
  eq(said.label, entry.label, entry.what + ' — the button name');
  eq(said.title, entry.label + ' · drag', entry.what + ' — the tooltip is the same sentence');
  // The wash is not part of the sentence: it is the material saying the one thing
  // neither the number nor the dot can. These cases run with the card open, so it
  // is also where "opening the panel does not quiet the button" is held.
  eq(said.wash, entry.wash, entry.what + ' — the running wash');
}

// ---------------------------------------------------------------------------
// 4. The drawer is derived and read-only: the catalog draws the rows, the
// runtime owns the array, and this plugin owns nothing to prune.
// ---------------------------------------------------------------------------

const goneBooth = booth(plugin, 'a pin outlives its catalog entry');
const gonePins = ['keep', 'gone'];
const goneLive = {
  sessions: snapshot([session('keep'), session('gone')]),
  status: statuses({}),
  workspaces: workspaceSnapshot(gonePins),
};
const goneRoot = dockRoot(goneBooth.dock, goneLive);
eq(rowsOf(readGroups(pressFab(goneRoot)), 'pinned'), ['keep:pinned', 'gone:pinned'], 'both pins draw while the catalog still carries them');
goneLive.sessions = snapshot([session('keep')]);
goneRoot.flush();
eq(rowsOf(readGroups(goneRoot.render()), 'pinned'), ['keep:pinned'], 'a Session leaving the catalog takes its row out of the drawer');
eq(goneLive.workspaces.pinnedSessionIds, ['keep', 'gone'], "and the runtime's own array is untouched, because there is no plugin-side copy to prune");
ok(goneLive.workspaces.pinnedSessionIds === gonePins, 'the same array object comes back, never a rebuilt or trimmed one');
eq(goneBooth.storage.touched, [], "nor is any of it written into a document of the plugin's own");

// ---------------------------------------------------------------------------
// 5. Opening a Session: the plugin reads the pin set and never writes it.
//
// What used to be the removal rule — entering a Session dropped it from the
// plugin's own queue — is not a thing this plugin may do any more: pinning and
// unpinning belong to the runtime's controls, so opening a Session says nothing
// about whether it stays pinned.
// ---------------------------------------------------------------------------

const edge = booth(plugin, 'opening a Session');
const edgePins = ['a'];
const edgeLive = {
  sessions: snapshot([session('a', { retainedBy: { mainView: 1 } }), session('b')]),
  status: statuses({}),
  workspaces: workspaceSnapshot(edgePins),
};
const edgeRoot = dockRoot(edge.dock, edgeLive);
/** The drawer's rows at this moment, with the card held open. */
const edgeRows = () => rowsOf(readGroups(openedTree(edgeRoot)), 'pinned');

eq(edgeRows(), ['a:pinned'], 'a load that restores the pinned Session on screen keeps it in the drawer');
edgeLive.sessions = snapshot([session('a'), session('b', { retainedBy: { mainView: 1 } })]);
edgeRoot.flush();
eq(edgeRows(), ['a:pinned'], 'another Session taking the main view clears nothing');
edgeLive.sessions = snapshot([session('a', { retainedBy: { mainView: 1 } }), session('b')]);
edgeRoot.flush();
eq(edgeRows(), ['a:pinned'], 'entering the pinned Session leaves the pin set alone');

// The panel's own path: the row asks the runtime to open the Session and the
// card closes, and the pin set it was read from is not the plugin's to change.
const rowA = rowElement(edgeRoot.render(), 'a');
ok(rowA !== undefined, 'a pinned Session still renders as a panel row');
rowA.props.onOpen('a');
edgeRoot.flush();
eq(edge.record.opened, ['a'], 'opening a row still opens the Session');
eq(edgePins, ['a'], 'and leaves the pin set exactly as the runtime wrote it');
ok(edgeLive.workspaces.pinnedSessionIds === edgePins, 'the very array the snapshot handed over is unchanged');
eq(edge.record.gets, ['uiWorkspace'], 'the one host service the dock asks for is the one that opens a Session, so there is no pin writer for it to call');
eq(rowsOf(readGroups(openedTree(edgeRoot)), 'pinned'), ['a:pinned'], 'the row is still there when the card is opened again');

// ---------------------------------------------------------------------------
// 6. The corner mark: the drawer's dot, drawn only when there is no number.
//
// The number and the dot share one corner because they never mean the same
// thing: a number is a backlog, and pinning a Session is the user's own
// statement that it is not one. So the dot is drawn only in the number's
// absence, and the button's name keeps listing every group either way.
// ---------------------------------------------------------------------------

const markBooth = booth(plugin, 'the corner mark');
const markLive = {
  sessions: snapshot([session('p'), session('r')]),
  status: statuses({ r: { running: true } }),
  workspaces: workspaceSnapshot(['p']),
};
const markRoot = dockRoot(markBooth.dock, markLive);

let markTree = markRoot.render();
const dot = dotNode(markTree);
ok(dot !== null, 'with nothing to count and a pin in the drawer the button draws a corner mark');
eq(dot.type, 'span', 'the mark is the span the stylesheet names');
eq(dot.props.className, 'dshSessionInbox_dockDot', 'the mark is not a count and carries no figure');
eq(dot.props['aria-hidden'], 'true', 'the dot is decoration: the button keeps its own name');
eq(textOf(dot), '', 'the dot draws no digits, unlike the count');
const markFab = fabOf(markTree);
eq(markFab.props['aria-label'], 'title, 1 pinned, 1 running', 'the name still lists every group, the drawer included');
eq(markFab.props.title, 'title, 1 pinned, 1 running · drag', 'the tooltip is that same sentence');

// The number takes the corner back: one corner holds one mark.
markLive.sessions = snapshot([session('p'), session('f'), session('r')]);
markLive.status = statuses({ f: { completionUnread: true }, r: { running: true } });
markTree = markRoot.render();
eq(dotNode(markTree), null, 'a number in the corner leaves no dot beside it');
eq(badgeOf(markTree), { text: '1', className: 'dshSessionInbox_dockCount dshSessionInbox_dockCountUnread' }, 'the number is what that corner holds');

// And it hands the corner back the moment the last counted row clears.
markLive.status = statuses({ r: { running: true } });
markTree = markRoot.render();
eq(badgeOf(markTree), null, 'the last counted row clearing takes the number away');
ok(dotNode(markTree) !== null, "and the drawer's dot takes the corner back, without a reload");

// Nothing counted and nothing pinned leaves the corner bare. The catalog keeps the
// pinned Session in it, so the two checks below turn on the snapshot alone.
markLive.sessions = snapshot([session('p'), session('r')]);
markLive.workspaces = workspaceSnapshot([]);
markTree = markRoot.render();
eq([badgeOf(markTree), dotNode(markTree)], [null, null], 'nothing to count and nothing pinned leaves the corner bare');

// An unanswered snapshot is not an empty drawer, but it is not a reason to guess
// either: the button says nothing about a pin set it cannot read. A dead stream is
// the other case — what it carries was confirmed before it died, so the dot stays.
markLive.workspaces = workspaceSnapshot(['p'], { phase: 'pending' });
markTree = markRoot.render();
eq(dotNode(markTree), null, 'a snapshot that has not answered draws no dot');
markLive.workspaces = workspaceSnapshot(['p'], { state: 'error' });
markTree = markRoot.render();
ok(dotNode(markTree) !== null, 'a dead stream keeps drawing the drawer the host already confirmed');
eq(badgeOf(markTree), null, 'and there is still nothing to count');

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
