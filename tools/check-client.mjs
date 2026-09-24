/**
 * Offline smoke harness for the Session inbox client half.
 *
 * The client bundle is a plain script that registers a factory with the browser's
 * module loader, and its two seats render inside the shipped app. Neither is
 * reachable from a bare Node process, and this environment has no browser
 * automation, so this harness supplies the smallest fakes that let the real
 * `client.js` run unmodified:
 *
 *   - `window.__ModuleLoader__`, `document`, `localStorage` and the event targets
 *     the bundle touches;
 *   - a hook runtime that renders a component function again on demand, which is
 *     what the deferred queue's removal rule needs (it is an edge detector over
 *     successive catalog snapshots, not a pure per-render function);
 *   - a `ctx` that records slot registrations, injections, dictionaries and the
 *     effects `apply()` installs.
 *
 * What it checks: the two registrations, the dictionaries, the queue's storage
 * round-trip and defensive reads, group precedence, the count's type and number
 * (and the sentence the panel head, the tooltip and the accessible name share),
 * the removal rule, pruning, and the composer control's states. It does not check
 * pixels or real app integration — that stays with the browser.
 *
 * Run: node tools/check-client.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const CLIENT_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'client.js');
const LATER_KEY = 'dsh.session-inbox.later.v1';
const DOCK_SLOT = 'shell.overlay';
const LATER_SLOT = 'conversation.input.right';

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

/** A monotonic clock, so deferral order never depends on how fast the suite runs. */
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

function createStorage(seed) {
  const map = new Map(Object.entries(seed === undefined ? {} : seed));
  return {
    getItem: (key) => (map.has(key) === true ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); },
    clear: () => { map.clear(); },
    key: (at) => [...map.keys()][at] ?? null,
    get length() { return map.size; },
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
  // Shipped artwork is faked as marker components: enough to prove which path the
  // plugin takes, without reimplementing the icon set in the harness.
  const artwork = options !== undefined && options.bareArtwork === true ? {} : {
    IconClockOutlineRegular: function IconClockOutlineRegular(props) {
      return React.createElement('svg', { 'data-shipped': 'clock', width: props.size });
    },
    Tooltip: function Tooltip() {},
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

/** One `ctx` recording every registration, injection, dictionary and effect. */
function createCtx() {
  const registrations = [];
  const injections = [];
  const labels = [];
  const dictionaries = {};
  const opened = [];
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
  return { ctx, registrations, injections, labels, dictionaries, opened, cleanups };
}

function registrationOf(registrations, slot) {
  const found = registrations.find((entry) => entry.options.name === slot);
  if (found === undefined) throw new Error('no registration for slot ' + slot);
  return found;
}

/**
 * One page under test: its own storage document, its own `apply`, and the queue
 * both of its seats share.
 * @param label - section heading, or undefined for a silent booth.
 */
function booth(plugin, label) {
  if (label !== undefined) console.log('\n# ' + label);
  const storage = createStorage();
  useStorage(storage);
  const record = createCtx();
  plugin.exports.apply(record.ctx);
  const dock = registrationOf(record.registrations, DOCK_SLOT);
  const later = registrationOf(record.registrations, LATER_SLOT);
  return { storage, record, dock, later, queue: dock.options.inject().later, laterQueue: later.options.inject().later };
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

function statuses(entries) {
  const map = new Map();
  for (const [id, value] of Object.entries(entries)) {
    map.set(id, Object.assign({ running: false, pendingInteraction: undefined, completionUnread: false }, value));
  }
  return map;
}

/** A dock instance fed by a mutable catalog/status pair. */
function dockRoot(registration, queue, live) {
  return createRoot(registration.component, {
    later: queue,
    useSessions: (selector) => selector(live.sessions),
    useSessionStatus: (selector) => selector(live.status),
    useSessionRetainInfo: () => undefined,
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

/** The composer control's own button, unwrapped from whatever bubble anchors it. */
function laterButtonOf(tree) {
  if (tree !== null && tree !== undefined && tree.type === 'button') return tree;
  const nodes = findAll(tree, (node) => node.type === 'button');
  if (nodes.length === 0) throw new Error('the composer seat rendered no button');
  return nodes[0];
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
// 1. Wiring: registrations, dictionaries, stylesheet, storage listener.
// ---------------------------------------------------------------------------

const plugin = loadPlugin();
const base = booth(plugin, 'wiring');

eq(base.record.injections, [DOCK_SLOT, LATER_SLOT], 'both seats inject into their slots');
eq(base.record.registrations.map((entry) => entry.options.id), ['session-inbox', 'session-inbox.later'], 'each seat has its own cell id');
eq(base.later.options.order, undefined, 'the composer control claims no position, so the seat default orders it');
eq(base.later.options.locale, 'sessionInbox', 'the composer control declares its dictionary namespace');
eq(base.record.dictionaries['sessionInbox:zh'].close, '关闭收件箱', 'the zh dictionary is registered under the plugin namespace');
ok(plugin.document.head.children.length === 1, 'apply installs one document-level stylesheet');
ok(plugin.document.head.children[0].attributes['data-plugin-css'] === 'dsh-session-inbox', 'the stylesheet is tagged for its owner');
ok(plugin.document.head.children[0].textContent.includes('dshSessionInbox_laterBtn'), 'the stylesheet carries the composer control rules');
ok(plugin.document.head.children[0].textContent.includes('--dsw-alias-interactive-bg-hover'), 'the composer control hovers with the token its neighbours use');
ok(plugin.document.head.children[0].textContent.includes('width: 28px; height: 28px'), 'the composer control matches the 28px size of the controls beside it');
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
/** Everything the sheet declares for the count, whatever type it declares it for. */
const countRules = () => sheet().split('\n').filter((line) => line.startsWith('.dshSessionInbox_dockCount'));
/** The count's own type rules, one per type it can wear and no other. */
const countVariants = () => countRules().filter((line) => /^\.dshSessionInbox_dockCount[A-Z]/.test(line));
// The count used to wear one red whatever it was counting. It now wears the type
// it is counting, so no count rule names the error red any more.
ok(countRules().length > 0 && countRules().every((line) => line.includes('--dsw-alias-state-error-primary') === false), 'no count rule wears the error red any more');
// One mapping, three surfaces: the dock names each state's colour once, and both
// the panel's row marks and the count read those names. A second copy of the
// mapping is how the two drift apart.
ok(ruleHas('.dshSessionInbox_dock', '--dshSessionInbox-wait: var(--dsw-alias-state-warn-primary)'), 'the dock names the waiting colour');
ok(ruleHas('.dshSessionInbox_dock', '--dshSessionInbox-unread: var(--dsw-alias-state-success-primary)'), 'the dock names the finished colour');
ok(ruleHas('.dshSessionInbox_dock', '--dshSessionInbox-later: var(--dsw-alias-label-tertiary)'), 'the dock names the deferred colour');
ok(ruleHas('.dshSessionInbox_markWait', 'background: var(--dshSessionInbox-wait)'), 'the row mark reads the same waiting colour');
ok(ruleHas('.dshSessionInbox_markUnread', 'background: var(--dshSessionInbox-unread)'), 'the row mark reads the same finished colour');
ok(ruleHas('.dshSessionInbox_markLater', 'border: 1.5px solid var(--dshSessionInbox-later)'), 'the row mark reads the same deferred colour');
// A turn in flight gets no rule here at all: it is not a type the count can wear,
// because there is nothing actionable to number while it runs.
eq(countVariants().map((line) => line.slice(0, line.indexOf(' '))),
  ['.dshSessionInbox_dockCountWait', '.dshSessionInbox_dockCountUnread', '.dshSessionInbox_dockCountLater'],
  'the count names a colour for the three types it can show, and no fourth');
ok(ruleHas('.dshSessionInbox_dockCountWait', 'background: var(--dshSessionInbox-wait)'), 'the count takes the waiting colour');
ok(ruleHas('.dshSessionInbox_dockCountUnread', 'background: var(--dshSessionInbox-unread)'), 'the count takes the finished colour');
ok(ruleHas('.dshSessionInbox_dockCountLater', 'background: var(--dshSessionInbox-later)'), 'the count takes the deferred colour');
// The three fills are the same hex in both schemes, so the ink is frozen dark
// rather than taken from a token that flips with the theme and would leave the
// digits at 2:1 in one of them.
ok(ruleHas('.dshSessionInbox_dock', '--dshSessionInbox-ink: #0f1115'), 'the count ink is frozen, because its fills do not flip with the theme');
ok(ruleHas('.dshSessionInbox_dockCount', 'color: var(--dshSessionInbox-ink)'), 'the count reads that one ink');
// A full-width row is content-box by default, so its own side padding would push
// it past the body and summon a horizontal scrollbar.
ok(cssRule('.dshSessionInbox_row').includes('box-sizing: border-box'), 'a full-width row cannot outgrow the panel by its own padding');
ok(cssRule('.dshSessionInbox_panelBody').includes('overflow-y: auto; overflow-x: hidden'), 'the panel body scrolls vertically only');
// The card's width is its content's, held between a floor and a ceiling, and
// capped by the window: the placement pass measures what this produces.
ok(cssRule('.dshSessionInbox_panel').includes('width: max-content'), 'the card is as wide as its widest row, not a fixed 420px');
ok(cssRule('.dshSessionInbox_panel').includes('min-width: 280px'), 'a short inbox still reads as a card');
ok(cssRule('.dshSessionInbox_panel').includes('max-width: min(420px, calc(100vw - 32px))'), 'one long title cannot turn the card into a banner, or outgrow the window');
ok(plugin.listeners.some((entry) => entry.type === 'storage') === true, 'apply listens for other tabs writing the queue');
ok(base.laterQueue === base.queue, 'both seats share one queue instance');

for (const locale of ['zh', 'en']) {
  const dict = base.record.dictionaries['sessionInbox:' + locale];
  ok(dict !== undefined, locale + ' dictionary is registered');
  eq([dict.later, dict.laterAdd, dict.laterRemove].every((value) => typeof value === 'string' && value !== ''), true, locale + ' dictionary names the queue, its add and its remove');
}

// ---------------------------------------------------------------------------
// 2. The queue: mark, persist, reload, defensive reads.
// ---------------------------------------------------------------------------

console.log('\n# queue storage');
base.queue.mark('a');
eq(JSON.parse(base.storage.getItem(LATER_KEY)), { a: base.queue.get().a }, 'a mark is persisted');
ok(typeof base.queue.get().a === 'number' && base.queue.get().a > 0, 'a mark records when it was deferred');
const markedAt = base.queue.get().a;
base.queue.mark('a');
eq(base.queue.get().a, markedAt, 'deferring the same session twice keeps the first moment');
base.queue.clear('missing');
eq(Object.keys(base.queue.get()), ['a'], 'clearing an undeferred session changes nothing');

// A later page load reads the same document back.
useStorage(base.storage);
const reloaded = createCtx();
plugin.exports.apply(reloaded.ctx);
eq(Object.keys(registrationOf(reloaded.registrations, DOCK_SLOT).options.inject().later.get()), ['a'], 'a fresh apply reads the queue back');

console.log('\n# queue storage, hostile documents');
useStorage(createStorage({ [LATER_KEY]: '{ not json' }));
const corruptCtx = createCtx();
plugin.exports.apply(corruptCtx.ctx);
eq(Object.keys(registrationOf(corruptCtx.registrations, DOCK_SLOT).options.inject().later.get()), [], 'a corrupt document reads as an empty queue');
useStorage(createStorage({ [LATER_KEY]: JSON.stringify({ good: 12, bad: 'x', alsoBad: -1, list: [] }) }));
const shapeCtx = createCtx();
plugin.exports.apply(shapeCtx.ctx);
eq(Object.keys(registrationOf(shapeCtx.registrations, DOCK_SLOT).options.inject().later.get()), ['good'], 'only positive numeric entries survive a foreign document');
const refusing = createStorage();
refusing.setItem = () => { throw new Error('quota'); };
useStorage(refusing);
const refusingCtx = createCtx();
plugin.exports.apply(refusingCtx.ctx);
const refusingQueue = registrationOf(refusingCtx.registrations, DOCK_SLOT).options.inject().later;
refusingQueue.mark('a');
eq(Object.keys(refusingQueue.get()), ['a'], 'a refused write still defers in memory');

// ---------------------------------------------------------------------------
// 3. Groups and the badge.
// ---------------------------------------------------------------------------

const groupsBooth = booth(plugin, 'groups');
const store = groupsBooth.queue;
const live = { sessions: snapshot([session('a')]), status: statuses({}) };
const root = dockRoot(groupsBooth.dock, store, live);

store.mark('a');
store.mark('c');
store.mark('d');
live.sessions = snapshot([session('a'), session('b'), session('c'), session('d')]);
live.status = statuses({ b: { completionUnread: true }, c: { running: true } });
root.flush();
let tree = pressFab(root);
let groups = readGroups(tree);
eq(rowsOf(groups, 'later'), ['d:later', 'a:later'], 'deferred idle sessions fill the queue, most recently deferred first');
eq(rowsOf(groups, 'running'), ['c:run'], 'a deferred session that is running shows as running instead');
eq(rowsOf(groups, 'unread'), ['b:unread'], 'a finished session stays in its own group');
eq(badgeOf(tree), { text: '3', className: 'dshSessionInbox_dockCount dshSessionInbox_dockCountUnread' }, 'the badge counts the deferred pair and the finished one, and takes the finished colour, under its one count style');
const tray = drawDeep(fabOf(tree).props.children[0]);
eq(tray.props.strokeWidth / Number(tray.props.viewBox.split(' ')[2]), 1 / 16, 'the floating button glyph keeps the shipped 1-in-16 stroke weight');

live.status = statuses({ a: { completionUnread: true }, c: { running: true }, d: { pendingInteraction: { key: 'k', kind: 'question', sessionId: 'd' } } });
root.flush();
groups = readGroups(root.render());
eq(rowsOf(groups, 'later'), [], 'nothing stays in the deferral group once another state applies');
eq(rowsOf(groups, 'unread'), ['a:unread'], 'a deferred session that finishes unread shows as unfinished');
eq(rowsOf(groups, 'running'), ['c:run'], 'a deferred session that runs again shows as running');
eq(rowsOf(groups, 'waiting'), ['d:wait'], 'a deferred session that asks something shows as waiting');
eq(badgeOf(root.render()), { text: '2', className: 'dshSessionInbox_dockCount dshSessionInbox_dockCountWait' }, 'the count is the same whatever is pending, running sessions stay uncounted, and the waiting row wins the colour');

live.status = statuses({});
root.flush();
tree = root.render();
groups = readGroups(tree);
eq(rowsOf(groups, 'later'), ['d:later', 'c:later', 'a:later'], 'the deferrals return to their own group once the other states clear');

// With one row of every kind present, the panel's group order is the one the
// plugin's own docs claim: waiting, unread, later, running.
live.sessions = snapshot([session('a'), session('b'), session('c'), session('d')]);
store.mark('a');
store.mark('d');
live.status = statuses({ b: { completionUnread: true }, c: { running: true }, d: { pendingInteraction: { key: 'k', kind: 'question', sessionId: 'd' } } });
root.flush();
tree = root.render();
eq(groupOrder(tree), ['waiting', 'unread', 'later', 'running'], 'the panel reads waiting, then unread, then later, then running');
const laterRow = rowElement(tree, 'd');
eq(laterRow.props.row.laterAt > 0, true, 'a deferred row carries the moment it was deferred');
/** The mark slot one row draws, through the row component and the mark component. */
const markSlotOf = (id) => {
  const row = rowElement(tree, id);
  return drawDeep(createRoot(row.type, row.props).render().props.children[0], 1);
};
/** The state mark inside that slot, drawn down to the element carrying the state. */
const marks = (id) => drawDeep(markSlotOf(id).props.children[0], 2);
const markOf = (id) => [marks(id).props['data-state'], marks(id).props['data-appearance']];

// Every state wears the platform's own vocabulary, the same one the Session list
// draws: a deferral is the hollow pending step, a finished turn is done, a turn in
// flight is the spinner, and something waiting on the user is attention.
live.status = statuses({ b: { completionUnread: true }, c: { running: true } });
root.flush();
tree = root.render();
eq(markOf('d'), ['idle', 'step'], 'a deferral wears the platform hollow pending step');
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

// The same four rows in a composition whose artwork module lacks `StateDot`. Three
// of them are the same dot in the same colour; the running one has to stay a
// spinner, because motion is most of what separates it from the deferral's ring.
const bareDockPlugin = loadPlugin({ bareArtwork: true });
const bareDockBooth = booth(bareDockPlugin, 'row marks, artwork missing');
const bareLive = {
  sessions: snapshot([session('a'), session('b'), session('c'), session('d')]),
  status: statuses({ a: { pendingInteraction: { key: 'k', kind: 'approval', sessionId: 'a' } }, b: { completionUnread: true }, c: { running: true } }),
};
bareDockBooth.queue.mark('d');
const bareTree = pressFab(dockRoot(bareDockBooth.dock, bareDockBooth.queue, bareLive));
const bareSlotOf = (id) => {
  const row = rowElement(bareTree, id);
  return drawDeep(createRoot(row.type, row.props).render().props.children[0], 1);
};
const bareMarkOf = (id) => drawDeep(bareSlotOf(id).props.children[0], 3);

eq(bareMarkOf('a').props.className, 'dshSessionInbox_mark dshSessionInbox_markWait', 'without the primitive a waiting row keeps the shipped attention colour');
eq(bareMarkOf('b').props.className, 'dshSessionInbox_mark dshSessionInbox_markUnread', 'without the primitive a finished row keeps the shipped done colour');
eq(bareMarkOf('d').props.className, 'dshSessionInbox_mark dshSessionInbox_markLater', 'without the primitive a deferral keeps the shipped hollow step');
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
// The number is the actionable backlog — waiting, finished, deferred — because a
// turn in flight needs nothing from the user. Running is reported rather than
// counted: it never becomes the number and never becomes the type the count
// wears, so with nothing actionable there is no count at all. The panel's head,
// the button's tooltip and its accessible name all read one sentence, so they are
// checked together.
// ---------------------------------------------------------------------------

const signalBooth = booth(plugin, 'the count');
const signalLive = { sessions: snapshot([]), status: statuses({}) };
const signalRoot = dockRoot(signalBooth.dock, signalBooth.queue, signalLive);
const approval = (id) => ({ pendingInteraction: { key: 'k', kind: 'approval', sessionId: id } });
const MANY = Array.from({ length: 100 }, (_, at) => 'many' + at);
const HALF = Array.from({ length: 60 }, (_, at) => 'half' + at);
const OTHERS = Array.from({ length: 60 }, (_, at) => 'other' + at);
const unreadAll = (ids) => Object.fromEntries(ids.map((id) => [id, { completionUnread: true }]));
const waitingAll = (ids) => Object.fromEntries(ids.map((id) => [id, approval(id)]));

/** One case: the rows, their statuses, the deferrals, and what each surface says. */
function signalCase(entry) {
  for (const id of Object.keys(signalBooth.queue.get())) signalBooth.queue.clear(id);
  for (const id of entry.deferred) signalBooth.queue.mark(id);
  signalLive.sessions = snapshot(entry.rows.map((id) => session(id)));
  signalLive.status = statuses(entry.status);
  signalRoot.flush();
  const tree = openedTree(signalRoot);
  const fab = fabOf(tree);
  return {
    badge: badgeOf(tree),
    hint: hintOf(tree),
    label: fab.props['aria-label'],
    title: fab.props.title,
  };
}

const SIGNALS = [
  {
    what: 'a waiting session outranks a finished one, a deferral and two turns in flight',
    rows: ['w', 'f', 'l', 'r1', 'r2'],
    status: { w: approval('w'), f: { completionUnread: true }, r1: { running: true }, r2: { running: true } },
    deferred: ['l'],
    badge: { text: '3', className: 'dshSessionInbox_dockCount dshSessionInbox_dockCountWait' },
    hint: '3 pending, 2 running',
    label: 'title, 3 pending, 1 waiting, 1 unread, 1 later, 2 running',
  },
  {
    what: 'a finished session takes the count once nothing waits',
    rows: ['f'],
    status: { f: { completionUnread: true } },
    deferred: [],
    badge: { text: '1', className: 'dshSessionInbox_dockCount dshSessionInbox_dockCountUnread' },
    hint: '1 pending',
    label: 'title, 1 pending, 1 unread',
  },
  {
    what: 'a deferral is the last actionable type, so it outranks a turn in flight',
    rows: ['l', 'r'],
    status: { r: { running: true } },
    deferred: ['l'],
    badge: { text: '1', className: 'dshSessionInbox_dockCount dshSessionInbox_dockCountLater' },
    hint: '1 pending, 1 running',
    label: 'title, 1 pending, 1 later, 1 running',
  },
  {
    what: 'turns in flight alone leave nothing to count, so there is no count at all',
    rows: ['r1', 'r2', 'r3'],
    status: { r1: { running: true }, r2: { running: true }, r3: { running: true } },
    deferred: [],
    badge: null,
    hint: 'none, 3 running',
    label: 'title, 3 running',
  },
  {
    what: 'nothing pending and nothing running leaves no count at all',
    rows: [],
    status: {},
    deferred: [],
    badge: null,
    hint: 'none',
    label: 'title',
  },
  {
    what: 'the number is capped where it is drawn and where it is spoken',
    rows: MANY,
    status: unreadAll(MANY),
    deferred: [],
    badge: { text: '99+', className: 'dshSessionInbox_dockCount dshSessionInbox_dockCountUnread' },
    hint: '99+ pending',
    label: 'title, 99+ pending, 99+ unread',
  },
  {
    what: 'the cap starts one past ninety-nine',
    rows: MANY.slice(0, 99),
    status: unreadAll(MANY.slice(0, 99)),
    deferred: [],
    badge: { text: '99', className: 'dshSessionInbox_dockCount dshSessionInbox_dockCountUnread' },
    hint: '99 pending',
    label: 'title, 99 pending, 99 unread',
  },
  {
    what: 'a group stays under the cap while the two of them together are capped',
    rows: HALF.concat(OTHERS),
    status: Object.assign(waitingAll(HALF), unreadAll(OTHERS)),
    deferred: [],
    badge: { text: '99+', className: 'dshSessionInbox_dockCount dshSessionInbox_dockCountWait' },
    hint: '99+ pending',
    label: 'title, 99+ pending, 60 waiting, 60 unread',
  },
];

for (const entry of SIGNALS) {
  const said = signalCase(entry);
  eq(said.badge, entry.badge, entry.what + ' — the count');
  eq(said.hint, entry.hint, entry.what + ' — the panel head');
  eq(said.label, entry.label, entry.what + ' — the button name');
  eq(said.title, entry.label + ' · drag', entry.what + ' — the tooltip is the same sentence');
}

// ---------------------------------------------------------------------------
// 4. Pruning follows the catalog's readiness.
// ---------------------------------------------------------------------------

const pruneBooth = booth(plugin, 'pruning');
const pruneLive = { sessions: snapshot([session('keep')], 'pending'), status: statuses({}) };
const pruneRoot = dockRoot(pruneBooth.dock, pruneBooth.queue, pruneLive);
pruneBooth.queue.mark('gone');
pruneRoot.flush();
eq(Object.keys(pruneBooth.queue.get()), ['gone'], 'a catalog that has not answered yet prunes nothing');
pruneLive.sessions = snapshot([session('keep')], 'ready');
pruneRoot.flush();
eq(Object.keys(pruneBooth.queue.get()), [], 'a ready catalog drops deferrals for deleted sessions');

// ---------------------------------------------------------------------------
// 5. The removal rule: entering a session in the main view dequeues it.
// ---------------------------------------------------------------------------

const edge = booth(plugin, 'removal rule');
// The page loads with the deferred session already on screen: the first main-view
// observation only seeds the baseline, so a reload keeps the queue.
const edgeLive = { sessions: snapshot([session('a', { retainedBy: { mainView: 1 } }), session('b')]), status: statuses({}) };
const edgeRoot = dockRoot(edge.dock, edge.queue, edgeLive);
edge.queue.mark('a');
edgeRoot.flush();
eq(Object.keys(edge.queue.get()), ['a'], 'a load that restores the deferred session keeps it queued');

// The rule is the main view, not the panel's own open path.
edgeLive.sessions = snapshot([session('a'), session('b', { retainedBy: { mainView: 1 } })]);
edgeRoot.flush();
eq(Object.keys(edge.queue.get()), ['a'], 'another session taking the main view clears nothing');
edgeLive.sessions = snapshot([session('a'), session('b')]);
edgeRoot.flush();
eq(Object.keys(edge.queue.get()), ['a'], 'a catalog moment without a main view clears nothing');
edgeLive.sessions = snapshot([session('a'), session('b', { retainedBy: { mainView: 1 } })]);
edgeRoot.flush();
eq(Object.keys(edge.queue.get()), ['a'], 're-selecting the same session is not an entry');
edgeLive.sessions = snapshot([session('a', { retainedBy: { mainView: 1 } }), session('b')]);
edgeRoot.flush();
eq(Object.keys(edge.queue.get()), [], 'entering the deferred session dequeues it');

// The primary flow: the session is on screen, the user defers it there, and the
// snapshots that follow are not a fresh entry, so the queue keeps it.
const laterOnEdge = createRoot(edge.later.component, {
  later: edge.queue,
  sessionId: 'a',
  t: (key) => key,
  useSessions: (selector) => selector(edgeLive.sessions),
});
laterButtonOf(laterOnEdge.render()).props.onClick();
eq(Object.keys(edge.queue.get()), ['a'], 'the composer control defers the session being read');
edgeLive.sessions = snapshot([session('a', { retainedBy: { mainView: 1 }, updatedAt: 2000 }), session('b')]);
edgeRoot.flush();
eq(Object.keys(edge.queue.get()), ['a'], 'snapshots of the session being read do not dequeue it');

// The panel row covers the one case the main-view rule cannot see: the deferred
// session is already the on-screen one, so no main-view change follows the click.
edge.queue.mark('a');
edgeRoot.flush();
const rowA = rowElement(pressFab(edgeRoot), 'a');
ok(rowA !== undefined, 'a deferred session already on screen still renders as a panel row');
rowA.props.onOpen('a');
eq(Object.keys(edge.queue.get()), [], 'opening a deferred row clears it even without a main-view change');
eq(edge.record.opened, ['a'], 'opening a row still opens the session');

// ---------------------------------------------------------------------------
// 6. The composer-row control.
// ---------------------------------------------------------------------------

const laterBooth = booth(plugin, 'composer control');
const laterLive = { sessions: snapshot([session('a')]) };
/** The composer seat's props for the current catalog: the queue plus the slot's own standard props. */
function laterPropsFor(sessionId) {
  return {
    later: laterBooth.laterQueue,
    sessionId,
    t: (key) => key,
    useSessions: (selector) => selector(laterLive.sessions),
  };
}
const laterRoot = createRoot(laterBooth.later.component, laterPropsFor('a'));

// The shipped bubble anchors the control, exactly as the controls beside it do.
let bubble = laterRoot.render();
eq(bubble.type === 'button', false, 'the control is anchored by a tooltip, not left to the native title');
eq(bubble.props.label, 'laterAdd', 'the bubble carries the localized action name');
eq(bubble.props.side, 'top', 'the bubble opens upward, the way the composer row does');
eq(bubble.props.portal, undefined, 'the bubble stays in the composer card, which does not clip');
let button = laterButtonOf(bubble);
eq(button.type, 'button', 'the composer seat renders a button');
eq(button.props.title, undefined, 'no native title competes with the shipped bubble');
eq(button.props['aria-label'], 'laterAdd', 'an undeferred session offers to keep it for later');
eq(button.props['aria-pressed'], 'false', 'the control reports its unpressed state');
eq(button.props.className, 'dshSessionInbox_laterBtn', 'an unpressed control carries only the base class');
// The glyph is a component element, so render it to see what it actually draws.
const glyph = drawDeep(button.props.children[0]);
eq(glyph.props['data-shipped'], 'clock', 'the clock is the shipped artwork, not an imitation');
eq(glyph.props.width, 14, 'the shipped clock is asked for the composer row 14px size');
button.props.onClick();
laterRoot.flush();
ok(laterBooth.laterQueue.get().a !== undefined, 'pressing the control defers the session');
bubble = laterRoot.render();
button = laterButtonOf(bubble);
eq(bubble.props.label, 'laterRemove', 'a deferred session offers to leave the queue');
eq(button.props['aria-pressed'], 'true', 'the control reports its pressed state');
eq(button.props.className, 'dshSessionInbox_laterBtn dshSessionInbox_laterBtnOn', 'the pressed state is styled');
button.props.onClick();
laterRoot.flush();
eq(Object.keys(laterBooth.laterQueue.get()), [], 'pressing it again clears the deferral');

laterLive.sessions = snapshot([session('a', { blank: true })]);
eq(createRoot(laterBooth.later.component, laterPropsFor('a')).render(), null, 'a blank session gets no control');
laterLive.sessions = snapshot([session('a', { origin: 'subagent' })]);
eq(createRoot(laterBooth.later.component, laterPropsFor('a')).render(), null, 'a subagent session gets no control');

// A composition whose artwork module lacks the clock and the bubble still gets a
// working control: the fallback repeats the shipped drawing rather than inventing
// a second look.
const bareBooth = booth(loadPlugin({ bareArtwork: true }), 'composer control, artwork missing');
bareBooth.laterQueue.mark('a');
laterLive.sessions = snapshot([session('a')]);
const bareButton = laterButtonOf(createRoot(bareBooth.later.component, {
  later: bareBooth.laterQueue,
  sessionId: 'a',
  t: (key) => key,
  useSessions: (selector) => selector(laterLive.sessions),
}).render());
eq(bareButton.props.title, 'laterRemove', 'without the bubble the control falls back to a native title');
const fallbackGlyph = drawDeep(bareButton.props.children[0]);
eq(fallbackGlyph.type, 'svg', 'without the shipped clock the control draws its own');
eq([fallbackGlyph.props.viewBox, fallbackGlyph.props.strokeWidth], ['0 0 16 16', 1], 'the fallback repeats the shipped 16-unit, 1px-stroke drawing');

// ---------------------------------------------------------------------------
// 7. Placement: the card is measured, and clamped into the window.
// ---------------------------------------------------------------------------

// Its own plugin instance: the listener counts below are this section's window's,
// not whichever stub an earlier booth left installed.
const placePlugin = loadPlugin();
const placeBooth = booth(placePlugin, 'panel placement');
const placeLive = { sessions: snapshot([session('a')]), status: statuses({ a: { completionUnread: true } }) };
/** The button at the default bottom-right corner of a 1280×800 window. */
const BUTTON = { left: 1216, top: 736, width: 44, height: 44 };
const WIDE = { width: 1280, height: 800 };

/** The corner a freshly opened card lands on, for one window and one pair of boxes. */
function placedCorner(viewport, boxTable) {
  useViewport(viewport.width, viewport.height);
  useBoxes(boxTable);
  return panelCorner(pressFab(dockRoot(placeBooth.dock, placeBooth.queue, placeLive)));
}

const CARD = { left: 0, top: 0, width: 300, height: 260 };
const cardAt = (width, height) => ({ left: 0, top: 0, width: width, height: height });

// Before anything is measured the card keeps the corner the button's own box
// implies; the layout effect replaces it before the frame is painted, so this
// value is a starting point rather than something a user ever sees.
useViewport(WIDE.width, WIDE.height);
useBoxes();
eq(panelCorner(pressFab(dockRoot(placeBooth.dock, placeBooth.queue, placeLive))),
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
const watched = dockRoot(placeBooth.dock, placeBooth.queue, placeLive);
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
