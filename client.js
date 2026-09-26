/**
 * Session inbox — a draggable floating button at the bottom-right of the frame.
 *
 * One seat: the root-scoped `shell.overlay` occupant draws the button and the
 * panel. All read-only data comes from the standard props that scope already
 * carries — `useSessions` for the catalog rows, `useSessionStatus` for the
 * per-session facts (`running`, `pendingInteraction`, `completionUnread`), and
 * `useWorkspaces` for the set of Sessions the user has filed away.
 *
 * Those runtime facts cover every attention state except one: the moment a
 * Session is looked at, its completion-unread flag clears, so a Session read but
 * not yet handled vanishes from every group at once. The recent list is what
 * covers that gap, and it is this package's own memory rather than the runtime's:
 * a Session enters it the moment it is noticed, and stays there after it stops
 * asking, so the way back to it survives the very state change that hid it.
 *
 * That memory is the one thing this plugin stores. It holds ordered Session
 * identities under a single key — everything else about a row is re-derived from
 * the catalog on every render, so the stored form cannot disagree with what the
 * app is showing — and it is browser-local, the way the runtime's own Session
 * ordering is. A page whose storage cannot answer keeps the same list in memory
 * and simply never writes one.
 *
 * A turn in flight is the one attention state with no visual channel while the
 * panel is closed. It is the tail of the count's own order rather than one of the
 * counted types — it asks nothing of the user — and the corner holds a number and
 * nothing else, so nothing up there can say it either. The button's own material
 * says it instead: a wash inside the disc that turns slowly for as long as any
 * Session is running. It is deliberately ambient rather than a second alarm: the
 * accessible name already reports the running rows in words, and what a glance at
 * a closed panel gets is the material being alive.
 *
 * That wash wears the system accent, which makes it the one activity signal in
 * this app that carries a hue — every row spinner, and the running mark in this
 * panel, are neutral. The trade is deliberate. On an opaque white disc a neutral
 * wash can only be a smudge, and running is the state with no other visual
 * channel at all; the cost is that a colour this app otherwise spends on the
 * user's own side of the conversation now also means "something is in flight".
 *
 * Layout notes: the overlay layer is `position:absolute; inset:0` with
 * `pointer-events:none`, and each direct occupant re-enables pointer events.
 * The root box is therefore a shrink-to-fit `position:fixed` element (only as
 * big as the button) so it never blocks the frame underneath; the popover and
 * the dismiss backdrop are positioned children of that box.
 *
 * The popover's width is its content's (the stylesheet holds the floor and the
 * ceiling), so where it lands is measured rather than assumed: a layout effect
 * reads the rendered card and the button, hangs the card off whichever side of
 * the button has the room, and clamps it into the viewport. See
 * `panelPlacement`.
 */
window.__ModuleLoader__.load({
  id: 'dsh-session-inbox',
  factory(require) {
    const React = require('react');

    const DOCK_ID = 'session-inbox';
    const NS = 'sessionInbox';
    /**
     * The card's inset from the viewport edge, paired with the `32px` the
     * stylesheet subtracts from `100vw` (16px a side).
     */
    const PANEL_MARGIN = 16;
    /** Space between the button and the card it opens. */
    const PANEL_GAP = 10;
    const DRAG_THRESHOLD = 4;
    /**
     * Where the recent list keeps its one document. This is the plugin's only
     * stored state, and it holds ordered identities and nothing else: every other
     * fact about a row is re-derived from the runtime's catalog on each render, so
     * the document cannot disagree with what the app is showing.
     */
    const RECENT_KEY = 'dsh-session-inbox:recent';
    /**
     * How many Sessions the recent list remembers. One person can hold roughly
     * this many conversations in their head at once, so the eleventh oldest is
     * forgotten rather than the list becoming a second sidebar.
     */
    const RECENT_LIMIT = 10;

    /**
     * How many rows the panel ever draws. A card taller than this is a second
     * window rather than a glance, so the ceiling is spent in `TYPE_ORDER`: what is
     * asking comes first, then what finished, then what is running, and the recent
     * list is the way back that gives way first. An empty group costs nothing.
     */
    const PANEL_LIMIT = 10;
    /**
     * Mark colour when the OS (and therefore the notification surface) is light.
     * Frozen copy of the light theme's `--dsw-alias-label-primary`
     * (`--dsw-static-neutral-bluish-1000`), baked in on purpose: the notification
     * icon must not break if that token is ever renamed or restyled.
     */
    const MARK_ON_LIGHT = '#0f1115';
    /**
     * Mark colour when the OS (and therefore the notification surface) is dark.
     * Frozen copy of the dark theme's `--dsw-alias-label-primary`
     * (`--dsw-static-neutral-bluish-50`), baked in for the same reason.
     */
    const MARK_ON_DARK = '#f9fafb';

    const CSS = `
/* The one place a state's colour is named. The panel's row marks and the count
   both read these, so one state cannot come out two colours in one panel. What the
   number is written in is frozen rather than taken from a theme token: its two fills
   are the same hex in both schemes, so a token that flipped with the scheme would
   leave the digits near 2:1 in one of them, while this one clears 5:1 on both. */
.dshSessionInbox_dock { position: fixed; z-index: 40; --dshSessionInbox-wait: var(--dsw-alias-state-warn-primary); --dshSessionInbox-unread: var(--dsw-alias-state-success-primary); --dshSessionInbox-ink: #0f1115; }
.dshSessionInbox_backdrop { position: fixed; inset: 0; z-index: 1; background: transparent; }
.dshSessionInbox_fab { position: relative; z-index: 3; box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; width: 44px; height: 44px; padding: 0; border: 0; border-radius: 100px; background: var(--dsw-alias-button-floating-fill, var(--dsw-alias-bg-layer-1)); color: var(--dsw-alias-label-primary); --dsw-elevation-stroke-color: var(--dsw-alias-border-l3); box-shadow: var(--dsw-elevation-panel, 0 4px 16px rgba(0,0,0,.24)); cursor: grab; touch-action: none; }
.dshSessionInbox_fab:hover { background: var(--dsw-alias-button-floating-hover, var(--dsw-alias-bg-layer-2)); }
.dshSessionInbox_fab:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
.dshSessionInbox_fabOpen { --dsw-elevation-stroke-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-brand-primary); }
.dshSessionInbox_fabDragging { cursor: grabbing; }
/* The running channel: a wash inside the disc, under everything the button draws
   on top of itself. It is always mounted and faded rather than mounted and
   unmounted, so the slow turn is one continuous thing that never restarts at an
   arbitrary moment; the class the script adds is what says a turn is in flight.
   Its ink is the system's accent rather than the neutral the row spinners use,
   because the disc is opaque white in the light scheme and a neutral wash on
   white can only be a smudge. z-index -1 puts it above the button's own fill and
   below the glyph: that depends on the button being a stacking context, which
   its own z-index 3 is what makes it.
   No corner-shape here, unlike the count: the wash has to
   be the button's own shape, and the button takes the app's superellipse. Pinning
   this to a circle would leave the rotating lobes stopping short of the disc
   along its diagonals. */
.dshSessionInbox_wash { position: absolute; inset: 0; z-index: -1; border-radius: 100px; pointer-events: none; color: color-mix(in srgb, var(--dsw-alias-brand-primary-new-colorprimary-new-color) 16%, transparent); background-image: conic-gradient(from 0deg, transparent 0deg, currentColor 90deg, transparent 180deg, currentColor 270deg, transparent 360deg); opacity: 0; transition: opacity 240ms ease; animation: dshSessionInboxWash 6s linear infinite; }
.dshSessionInbox_washOn { opacity: 1; }
@keyframes dshSessionInboxWash { to { transform: rotate(360deg); } }
/* The count wears the type it counts: amber while something waits on the user,
   green once a turn finished. It is the same vocabulary the panel's row marks
   speak, so the colour of the count and the colour of the row it is counting are
   one statement.
   The app paints every corner as a superellipse — its theme sets a corner-shape
   custom property on the root element and applies it to every element under
   @supports — which is the right language for its cards and rows and the wrong one
   for this corner: the number is a pill and declares itself round, and it
   say so with border-radius. They opt back out to round the way the app's own round
   controls do, so the corner keeps the shape declared here. */
.dshSessionInbox_dockCount { box-sizing: border-box; position: absolute; top: -3px; right: -3px; display: inline-flex; align-items: center; justify-content: center; min-width: 17px; height: 17px; padding: 0 4px; border-radius: 9px; corner-shape: round; color: var(--dshSessionInbox-ink); font-size: 10px; font-weight: 600; line-height: 1; }
/* One rule per type the count can wear, each naming the colour the whole panel
   already gave that state. The class is this base name plus the row state with its
   first letter up — the very convention countClassOf builds, which is what keeps
   the script from needing a second list of states. Nothing else has a rule here: a
   turn in flight is reported without being counted, and the recent list is not a
   backlog at all, so neither is ever a number. */
.dshSessionInbox_dockCountWait { background: var(--dshSessionInbox-wait); }
.dshSessionInbox_dockCountUnread { background: var(--dshSessionInbox-unread); }
/* The panel is a dropdown card: the shipped menu surface, its backdrop blur and
   its elevation, so it reads as the same material as the app's own menus.
   Its width is the content's: as wide as the widest row wants to be, floored so
   a short title still reads as a card rather than a chip, ceilinged so one long
   title cannot turn it into a banner, and never wider than the window it has to
   fit in. Where that box lands is measured — see panelPlacement in the script. */
.dshSessionInbox_panel { position: absolute; z-index: 2; box-sizing: border-box; display: flex; flex-direction: column; width: max-content; min-width: 280px; max-width: min(420px, calc(100vw - 32px)); max-height: 60vh; border: 0; border-radius: 16px; background: var(--dsw-specific-menu, var(--dsw-alias-bg-overlay)); backdrop-filter: var(--dsw-menu-backdrop-filter, blur(40px) saturate(150%)); color: var(--dsw-alias-label-primary); --dsw-elevation-stroke-color: var(--dsw-alias-border-l1); box-shadow: var(--dsw-elevation-prominent, 0 12px 32px rgba(0,0,0,.28)); overflow: hidden; }
.dshSessionInbox_panelHead { display: flex; align-items: center; gap: 8px; flex: none; padding: 12px 11px 6px 14px; }
.dshSessionInbox_panelTitle { margin: 0; font-size: 14px; font-weight: 600; }
.dshSessionInbox_panelHint { font-size: 12px; color: var(--dsw-alias-label-secondary); }
.dshSessionInbox_close { margin-left: auto; display: inline-flex; align-items: center; justify-content: center; width: 22px; height: 22px; padding: 0; border: none; border-radius: 6px; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 13px; line-height: 1; cursor: pointer; }
.dshSessionInbox_close:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.dshSessionInbox_panelBody { display: flex; flex-direction: column; gap: 10px; min-height: 0; padding: 3px 6px 6px; overflow-y: auto; overflow-x: hidden; }
.dshSessionInbox_group { display: flex; flex-direction: column; gap: 2px; }
.dshSessionInbox_groupHead { display: flex; align-items: center; gap: 6px; padding: 4px 8px 2px; font-size: 12px; font-weight: 600; color: var(--dsw-alias-label-secondary); }
.dshSessionInbox_rows { display: flex; flex-direction: column; gap: 0; }
.dshSessionInbox_row { box-sizing: border-box; display: flex; align-items: center; gap: 8px; width: 100%; min-height: 34px; padding: 6px 8px; border-radius: 8px; background: transparent; }
.dshSessionInbox_row:hover { background: var(--dsw-alias-interactive-bg-hover); }
/* The Session's own action, and the row's only wide target. It is a real button so
   the browser gives it Enter, Space and a focus ring; the row around it is only a
   container, which is what keeps the clear control out of a button inside a button. */
.dshSessionInbox_open { display: flex; align-items: center; gap: 8px; flex: 1; min-width: 0; padding: 0; border: none; border-radius: 6px; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.dshSessionInbox_open:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
/* The dot states are StateDot's, so these classes only stand in for a composition
   whose artwork module lacks that primitive. The base is the idle dot, which is the
   bottom of the ladder rather than a state: a Session that has stopped asking and
   stopped running has nothing to report, and the heading above its group already
   says why it is listed. It is the neutral footprint the platform paints for its own
   idle state — the very token StateDot uses — so the one full group of quiet rows
   stays in the same column as the loud ones instead of shifting their titles
   sideways. */
.dshSessionInbox_mark { width: 10px; height: 10px; flex: none; box-sizing: border-box; border-radius: 50%; background: var(--dsw-alias-state-idle-primary); }
.dshSessionInbox_markWait { background: var(--dshSessionInbox-wait); }
.dshSessionInbox_markUnread { background: var(--dshSessionInbox-unread); }
/* The catch-all for a row state this build does not know, which no group produces
   today: a neutral disc is the honest thing to draw when nothing else fits. */
.dshSessionInbox_markOther { background: var(--dsw-alias-label-tertiary); }
/* The running mark's own spinner, for a composition whose artwork module lacks
   StateDot. It repeats that primitive's ongoing drawing — the same 24-unit
   geometry, 1.5s period and dash cycle — because a solid dot here would read as
   one more state dot, not as a turn in flight. The reduced-motion stop is the
   primitive's too. */
.dshSessionInbox_spinner { flex: none; color: var(--dsw-alias-label-tertiary); }
.dshSessionInbox_spinnerMotion { transform-origin: center; animation: dshSessionInboxSpin 1.5s linear infinite; }
.dshSessionInbox_spinnerTrack { fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; opacity: 0.25; }
.dshSessionInbox_spinnerArc { fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-dasharray: 12 150; animation: dshSessionInboxDash 1.5s ease-in-out infinite; }
@keyframes dshSessionInboxSpin { to { transform: rotate(360deg); } }
@keyframes dshSessionInboxDash { 0% { stroke-dasharray: 12 150; stroke-dashoffset: 0; } 50% { stroke-dasharray: 24 150; stroke-dashoffset: -6; } 100% { stroke-dasharray: 12 150; stroke-dashoffset: 0; } }
@media (prefers-reduced-motion: reduce) {
  .dshSessionInbox_spinnerMotion { animation: none; }
  .dshSessionInbox_spinnerArc { animation: none; stroke-dasharray: 18 150; stroke-dashoffset: -3; }
  /* The wash keeps its shape and loses its turn. Frozen at the gradient's own
     origin it is two lobes sitting level, which still reads as a tint on the
     material; the fade that brings it in is left alone, because a 240ms opacity
     change is not motion the eye has to track. */
  .dshSessionInbox_wash { animation: none; }
}
/* The platform's ongoing state is its only non-dot: it draws a 14px ring where the
   solid states draw a 10px dot. The slot carries that difference, not the artwork,
   so a running row cannot start its title 4px right of every other row's. */
.dshSessionInbox_markSlot { display: inline-flex; flex: none; align-items: center; justify-content: center; width: 14px; height: 14px; }
.dshSessionInbox_main { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1; }
/* The clear control on a recent row, and the only thing in this panel the user can
   do to the list itself. It is revealed on hover or keyboard focus rather than drawn
   at rest: a row that is not being considered should read as one line of text, and
   the control is one keystroke away for anyone navigating by keyboard. Its quiet ink
   matches the panel's close control, because both of them dismiss something. */
.dshSessionInbox_clear { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 22px; height: 22px; padding: 0; border: none; border-radius: 6px; background: transparent; color: var(--dsw-alias-label-tertiary); font: inherit; font-size: 13px; line-height: 1; opacity: 0; cursor: pointer; }
.dshSessionInbox_row:hover .dshSessionInbox_clear, .dshSessionInbox_clear:focus-visible { opacity: 1; }
/* Where nothing can hover, the reveal never happens and the control would sit
   invisible under a finger while still clearing the row. It is drawn at rest there
   instead: a control that cannot be discovered is worse than one more mark on a row. */
@media (hover: none) {
  .dshSessionInbox_clear { opacity: 1; }
}
.dshSessionInbox_clear:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.dshSessionInbox_clear:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: -2px; }
.dshSessionInbox_title { font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dshSessionInbox_meta { font-size: 11px; color: var(--dsw-alias-label-secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dshSessionInbox_empty { padding: 16px 8px; font-size: 13px; color: var(--dsw-alias-label-secondary); }
`;

    const ZH = {
      title: '收件箱',
      pending: '待处理',
      none: '没有待处理',
      waiting: '等待你回答',
      waitApprove: '等待审批',
      waitPlan: '计划待确认',
      unread: '已完成',
      running: '运行中',
      recent: '最近',
      remove: '从最近中移除 {title}',
      close: '关闭收件箱',
      empty: '所有会话都处理完了。',
      drag: '可拖动',
      justNow: '刚刚',
      minutes: '分钟前',
      hours: '小时前',
      days: '天前',
    };

    const EN = {
      title: 'Inbox',
      pending: 'pending',
      none: 'Nothing pending',
      waiting: 'Waiting for you',
      waitApprove: 'Approval needed',
      waitPlan: 'Plan review',
      unread: 'Finished',
      running: 'Running',
      recent: 'Recent',
      remove: 'Remove {title} from recent',
      close: 'Close inbox',
      empty: 'Everything is handled.',
      drag: 'draggable',
      justNow: 'just now',
      minutes: 'min ago',
      hours: 'h ago',
      days: 'd ago',
    };

    function clamp(value, min, max) {
      if (value < min) return min;
      if (value > max) return max;
      return value;
    }

    /**
     * The box the card has to stay inside. The layout viewport is the honest one
     * here: it excludes the scrollbar that the stylesheet's `100vw` includes.
     * @returns `{ width, height }`, zeroed when nothing can answer.
     */
    function viewportSize() {
      const root = typeof document === 'undefined' ? null : document.documentElement;
      if (root !== undefined && root !== null && root.clientWidth > 0 && root.clientHeight > 0) {
        return { width: root.clientWidth, height: root.clientHeight };
      }
      const view = typeof window === 'undefined' ? null : window;
      if (view === null) return { width: 0, height: 0 };
      return {
        width: view.innerWidth > 0 ? view.innerWidth : 0,
        height: view.innerHeight > 0 ? view.innerHeight : 0,
      };
    }

    /**
     * Where the card lands, given what the button and the rendered card measure.
     *
     * The card hangs off the button — to the button's left when that side can
     * hold it, otherwise to its right, above it when there is room above,
     * otherwise below — and the result is then clamped into the viewport. That
     * clamp is the point of measuring at all: a button dragged near an edge, or
     * a window too narrow to hold the card beside it, can only move the card,
     * never cut it off.
     *
     * @param card - the rendered panel's box.
     * @param anchor - the button's box.
     * @param viewport - the box both have to stay inside.
     * @returns `{ left, top }` in viewport coordinates, or null when there is
     * nothing to measure yet.
     */
    function panelPlacement(card, anchor, viewport) {
      if (card.width <= 0 || card.height <= 0) return null;
      if (viewport.width <= 0 || viewport.height <= 0) return null;
      const leftmost = anchor.right - card.width;
      const above = anchor.top - PANEL_GAP - card.height;
      return {
        left: clamp(
          leftmost >= PANEL_MARGIN ? leftmost : anchor.left,
          PANEL_MARGIN,
          Math.max(PANEL_MARGIN, viewport.width - PANEL_MARGIN - card.width),
        ),
        top: clamp(
          above >= PANEL_MARGIN ? above : anchor.bottom + PANEL_GAP,
          PANEL_MARGIN,
          Math.max(PANEL_MARGIN, viewport.height - PANEL_MARGIN - card.height),
        ),
      };
    }

    function baseName(path) {
      if (typeof path !== 'string' || path === '') return '';
      const parts = path.split('/');
      for (let i = parts.length - 1; i >= 0; i -= 1) {
        if (parts[i] !== '') return parts[i];
      }
      return path;
    }

    function relTime(at, now, t) {
      if (typeof at !== 'number' || at <= 0) return '';
      const minutes = Math.floor(Math.max(0, now - at) / 60000);
      if (minutes < 1) return t('justNow');
      if (minutes < 60) return minutes + ' ' + t('minutes');
      const hours = Math.floor(minutes / 60);
      if (hours < 24) return hours + ' ' + t('hours');
      return Math.floor(hours / 24) + ' ' + t('days');
    }

    function statusOf(status, id) {
      if (status === undefined || status === null || typeof status.get !== 'function') return undefined;
      const value = status.get(id);
      return value === undefined || value === null ? undefined : value;
    }

    /**
     * The shipped artwork module, resolved once. The dock draws platform artwork
     * from it, so its geometry and stroke match the controls beside it by
     * construction rather than by imitation. Resolution failure is cached too:
     * one lookup, and every caller degrades to its own drawing.
     * @returns the module, or null when it cannot be resolved.
     */
    let artworkCache;
    function primitives() {
      if (artworkCache === undefined) {
        try {
          artworkCache = require('@deepseek-ai/dsh-client-ui-primitives');
        } catch (error) {
          artworkCache = null;
        }
      }
      return artworkCache;
    }

    /**
     * One component export of the shipped artwork module.
     * @param name - export name.
     * @returns the component, or undefined when this composition lacks it.
     */
    function primitive(name) {
      const module = primitives();
      if (module === null) return undefined;
      const value = module[name];
      return typeof value === 'function' ? value : undefined;
    }

    /** Whether this page is the focused window, i.e. whether the user is looking at it. */
    function pageHasFocus() {
      try {
        if (typeof document === 'undefined' || typeof document.hasFocus !== 'function') return false;
        return document.hasFocus() === true;
      } catch (error) {
        return false;
      }
    }

    /**
     * Whether the OS is in dark mode. Unknown counts as light: a dark mark on a
     * light notification is the safer wrong guess.
     * @returns true when the browser reports the dark scheme.
     */
    function systemPrefersDark() {
      try {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
        return window.matchMedia('(prefers-color-scheme: dark)').matches === true;
      } catch (error) {
        return false;
      }
    }

    /**
     * The fill for the notification mark. The notification surface is drawn by the
     * OS, so the system scheme alone decides the colour; the app's own theme is
     * deliberately ignored, because pinning the app to the other scheme must not
     * make the icon sink into the notification behind it.
     * @returns a CSS colour usable inside the icon's SVG.
     */
    function markFill() {
      return systemPrefersDark() === true ? MARK_ON_DARK : MARK_ON_LIGHT;
    }

    /**
     * The page's storage document, or null when it cannot be had at all.
     *
     * `window` is only one of the places a document may live in a composition that
     * runs this bundle: a host is free to answer with the store alone, so the bare
     * global is the fallthrough rather than the assumption. Nothing here creates or
     * repairs one — an absent document is not a fault, it is a page whose recent
     * list lives in memory for as long as the page does.
     * @returns a Storage-shaped object, or null when there is none.
     */
    function storageDocument() {
      try {
        const view = typeof window === 'undefined' ? null : window;
        if (view !== null && view.localStorage !== undefined && view.localStorage !== null) return view.localStorage;
        return typeof localStorage === 'undefined' ? null : localStorage;
      } catch (error) {
        return null;
      }
    }

    /**
     * The recent list's own document, read back. It holds ordered identities and
     * nothing else, so anything that is not an array of identities — a first run,
     * another build's format, a hand-edited value — reads as "nothing remembered"
     * rather than as garbage to render.
     *
     * Every failure is silent by design: a page whose storage is refused, disabled
     * or full still has a working recent list in memory, and none of those
     * conditions is something the user could act on.
     * @returns the remembered identities, most recent first, or [] when there are none.
     */
    function loadRecent() {
      try {
        const store = storageDocument();
        if (store === null) return [];
        const raw = store.getItem(RECENT_KEY);
        if (raw === null) return [];
        const value = JSON.parse(raw);
        if (Array.isArray(value) !== true) return [];
        // An entry has to be an identity to be read as one, and an identity appears
        // once. Neither is a thing this plugin can write — it stores the identities
        // the catalog handed it, each on its first mention — so both can only come
        // from a document that has been edited or written by something else. Coercing
        // instead would invent a name no Session can have (`[object Object]`,
        // `a,b`), spend one of the ten places on it, and write it back on the next
        // change; a repeat would draw a second row under a duplicate key.
        const ids = [];
        const seen = new Set();
        for (let i = 0; i < value.length; i += 1) {
          const entry = value[i];
          if (typeof entry !== 'string' && typeof entry !== 'number') continue;
          const id = String(entry);
          if (seen.has(id) === true) continue;
          seen.add(id);
          ids.push(id);
        }
        return ids;
      } catch (error) {
        return [];
      }
    }

    /**
     * Put the recent list back. Written whole on every real change rather than
     * patched in place: the list is short, a whole write cannot half-apply, and a
     * shorter list overwrites a longer one without a removal step.
     * @param ids - the identities to remember, most recent first.
     */
    function saveRecent(ids) {
      try {
        const store = storageDocument();
        if (store === null) return;
        store.setItem(RECENT_KEY, JSON.stringify(ids));
      } catch (error) {
        // a refused or full store leaves the list in memory for this page's life
      }
    }

    /**
     * Whether two remembered lists say different things, order included. Short
     * lists of identities, compared element by element: this is what decides
     * whether a catalog moment is worth a write.
     * @returns true when the lists differ.
     */
    function differs(left, right) {
      if (left === null || left === undefined) return true;
      if (left.length !== right.length) return true;
      for (let i = 0; i < left.length; i += 1) {
        if (left[i] !== right[i]) return true;
      }
      return false;
    }


    /** Whether the session is retained by the main view (the one already on screen). */
    function isMainView(summary) {
      const retainedBy = summary.retainedBy;
      if (retainedBy === undefined || retainedBy === null) return false;
      return typeof retainedBy.mainView === 'number' && retainedBy.mainView > 0;
    }

    /** Human-facing title for a session row, falling back to its identity. */
    function rowTitle(summary) {
      return typeof summary.displayTitle === 'string' && summary.displayTitle !== ''
        ? summary.displayTitle
        : String(summary.id);
    }

    /**
     * The state word for a session that is waiting on the user, chosen by what is
     * actually waiting: an approval, a plan review, or a plain question.
     * @param t - namespace translate function.
     * @param kind - the pending interaction's own discriminator.
     * @returns the word both the row meta and the notification lead with.
     */
    function waitWord(t, kind) {
      if (kind === 'approval') return t('waitApprove');
      if (kind === 'plan-review') return t('waitPlan');
      return t('waiting');
    }

    /**
     * Flatten arbitrary prose into one bounded notification line: notifications
     * collapse newlines anyway, and an unbounded question would push the useful
     * part off the banner.
     * @param value - candidate text.
     * @param limit - maximum characters kept.
     * @returns single-line text, or '' when there is nothing to show.
     */
    function oneLine(value, limit) {
      if (typeof value !== 'string') return '';
      const flat = value.replace(/\s+/g, ' ').trim();
      if (flat === '') return '';
      return flat.length > limit ? flat.slice(0, limit - 1) + '…' : flat;
    }

    /**
     * What a pending request actually wants, read as leaf strings only. Approvals
     * name the tool and its reason; questions and plan reviews carry the question
     * batch, whose first entry speaks for the request.
     * @param interaction - the session's pending interaction, if any.
     * @returns a bounded one-line description, or '' when there is none.
     */
    function pendingDetail(interaction) {
      if (interaction === undefined || interaction === null) return '';
      if (interaction.kind === 'approval') {
        const tool = oneLine(interaction.toolName, 40);
        const reason = oneLine(interaction.reason, 90);
        if (tool !== '' && reason !== '') return tool + ' · ' + reason;
        return tool !== '' ? tool : reason;
      }
      const questions = interaction.questions;
      if (Array.isArray(questions) && questions.length > 0) {
        const first = questions[0];
        if (first !== undefined && first !== null) {
          const text = oneLine(first.question, 120);
          if (text !== '') return text;
        }
      }
      return '';
    }

    /**
     * The four groups in the order the user acts on them: something asking a
     * question, then a turn that finished unread, then a turn still in flight —
     * which asks nothing of them at all — and last the recent list, which is not
     * attention at all but the way back to a Session that has stopped asking.
     *
     * Each entry is a group key `buildGroups` returns, the row state that group
     * holds, and the part that group plays in what the button says. `counted`
     * joins the number — the backlog the user still has to answer or read. `tail`
     * is reported after the number without joining it. `memory` is neither: a
     * return path is not something owed, so the recent list stays out of the
     * number, out of the button's own name, and out of the panel's head line.
     *
     * This is the only place the three are paired, and the only place their order
     * is decided: the panel renders its groups in it, the count takes the first
     * non-empty counted group as the type it shows, and `buildGroups` files each
     * row by it. Nothing else may restate a precedence.
     */
    const TYPE_ORDER = [
      ['waiting', 'wait', 'counted'],
      ['unread', 'unread', 'counted'],
      ['running', 'run', 'tail'],
      ['recent', 'idle', 'memory'],
    ];

    /** The group a row state files under, read off `TYPE_ORDER` rather than restated. */
    const GROUP_OF_STATE = new Map(TYPE_ORDER.map(([group, state]) => [state, group]));

    /**
     * The class one count wears for the type it is showing: the base name plus the
     * row state with its first letter up. The stylesheet spells out the same
     * convention where it declares its variants, and that pair is what keeps the
     * script from needing a second list of states.
     */
    function countClassOf(state) {
      return 'dshSessionInbox_dockCount' + state.charAt(0).toUpperCase() + state.slice(1);
    }

    /**
     * Everything one catalog moment has to say about the count, in one voice.
     *
     * The number is the backlog — what the user still has to answer or read. Two
     * things stay outside it on purpose: a turn in flight asks nothing of them, and
     * the recent list is a way back rather than something owed. The first is still
     * reported after the number; the second is reported by nothing at all, since no
     * figure up there should sound an alarm about a Session that has gone quiet. One
     * cap covers every figure, so the number drawn on the button and the number
     * spoken with it are the same scale.
     * @param groups - the four groups `buildGroups` returns.
     * @param t - the bound dictionary of this seat's namespace.
     * @returns `state`, the type the count wears, or null when nothing is counted
     *   and there is no count at all; `count`, the figure it draws, null on that
     *   same condition; `inFlight`, whether any Session is running at all, which is
     *   the button's own material signal rather than anything the corner says;
     *   `hint`, the panel's own head line; and `sentence`, the words the button is
     *   named with, or null when there is nothing at all to report.
     */
    function countSentence(groups, t) {
      const stated = TYPE_ORDER.map(([group, state, role]) => ({
        group: group,
        state: state,
        role: role,
        size: groups[group].length,
      }));
      const backlog = stated.filter((entry) => entry.role === 'counted');
      const tail = stated.find((entry) => entry.role === 'tail');
      // `memory` is reported by nothing: it is not owed, so the number, the
      // button's own name and the panel's head line all leave it out. Filtering
      // rather than naming the group keeps this the one place a role is read.
      const shown = stated.filter((entry) => entry.size > 0 && entry.role !== 'memory');
      const capped = (value) => (value > 99 ? '99+' : String(value));
      const describe = (entry) => capped(entry.size) + ' ' + t(entry.group);
      const pending = backlog.reduce((sum, entry) => sum + entry.size, 0);
      const dominant = backlog.find((entry) => entry.size > 0);
      const count = capped(pending);
      const head = pending > 0 ? count + ' ' + t('pending') : t('none');
      const owed = dominant !== undefined;
      return {
        state: owed ? dominant.state : null,
        count: owed ? count : null,
        // Read here rather than re-derived from the groups at the render site:
        // this function is where a row's role is decided, and a second reading of
        // it is how the button's material and the panel's groups drift apart.
        inFlight: tail !== undefined && tail.size > 0,
        // The panel's head stops at the running tail: the group headings right
        // below it already count every other type.
        hint: tail === undefined || tail.size === 0 ? head : head + ', ' + describe(tail),
        // The button lists them all, and drops the "nothing pending" head when
        // running is all there is, because a zero is no news.
        sentence: shown.length === 0 ? null : (pending > 0 ? [head] : []).concat(shown.map(describe)).join(', '),
      };
    }

    /**
     * A summary plus the runtime's status for it, as the three live facts.
     * @returns `{ pending, unread, running }`, the pending interaction being the
     *   whole object rather than a boolean because the row needs its kind and text.
     */
    function liveStateOf(summary, state) {
      const pending = state === undefined ? undefined : state.pendingInteraction;
      return {
        pending: pending === undefined || pending === null ? undefined : pending,
        unread: state !== undefined && state.completionUnread === true,
        running: state !== undefined && typeof state.running === 'boolean'
          ? state.running === true
          : summary.running === true,
      };
    }

    /**
     * The sessions this app draws at all, in catalog order. One place decides what
     * is a row: the app's own list carries every session it knows, and the inbox
     * shows the ones a person is actually working in — never a blank, never a
     * subagent, never one the user has filed away.
     *
     * Both faces are handed back because both readers need one: the groups walk the
     * order, and the recent list looks rows up by identity. Building them together
     * is what keeps the two from disagreeing about what is showable.
     * @param archived - the identities the user has put away, or null while unknown.
     * @returns `{ rows, byId }` — the eligible summaries in order, and by identity.
     */
    function showableSessions(sessions, status, archived) {
      const ids = sessions === undefined || sessions === null ? undefined : sessions.ids;
      const byId = sessions === undefined || sessions === null ? undefined : sessions.byId;
      if (Array.isArray(ids) !== true || byId === undefined || byId === null) return { rows: [], byId: {} };
      const filed = new Set(Array.isArray(archived) ? archived.map(String) : []);
      const rows = [];
      const index = {};
      for (let i = 0; i < ids.length; i += 1) {
        const id = ids[i];
        const summary = byId[id];
        if (summary === undefined || summary === null) continue;
        if (summary.blank === true) continue;
        if (summary.origin === 'subagent') continue;
        if (filed.has(String(id)) === true) continue;
        rows.push({ summary: summary, live: liveStateOf(summary, statusOf(status, id)) });
        index[String(id)] = summary;
      }
      return { rows: rows, byId: index };
    }

    /**
     * The recent list after one catalog moment: what to remember, in order.
     *
     * A Session is *noticed* the moment it appears in one of the live groups, and
     * that is the only way in. Re-entering after having left is a fresh notice — a
     * Session that was running and finished, that answered and ran again, or that
     * went quiet and was asked something new has done something the user has not
     * seen, so it goes back to the front. Merely being there does not: a running
     * turn keeps a Session in its group for minutes on end, and re-dating the list
     * on every message would make its order meaningless.
     *
     * Nothing leaves the list on its own. A Session that stops asking and stops
     * running stays remembered — that is the whole point of remembering it, since
     * it is precisely the Session that would otherwise vanish from the panel.
     *
     * `members` is what the dock loaded into its live groups on this pass — the
     * exact membership the user could see — so a transition in and out of it is a
     * transition in and out of the panel, not in the raw catalog.
     * @param state - the previous moment, or null before the first one.
     * @param stored - what the document held when this page loaded.
     * @param groups - the group each live Session is in.
     * @param cleared - the clears that still stand, each with the group it was made in.
     * @param known - the showable catalog by identity, which is what tells an
     *   identity the dock can draw from one it is only holding for later.
     * @returns the identities to remember, most recent first.
     */
    function stepRecent(state, stored, groups, archived, cleared, known) {
      const before = state === null ? null : state.groups;
      const filed = new Set(Array.isArray(archived) ? archived.map(String) : []);
      // A filed Session is dropped from the memory itself rather than only from the
      // drawing: leaving it in would let an archived identity hold one of the ten
      // places, quietly evicting a Session the user can still reach.
      let next = (state === null ? stored : state.stored)
        .filter((id) => filed.has(id) !== true)
        .slice(0, RECENT_LIMIT);
      // What the memory holds from here on, and the only thing the "already seen"
      // test may consult: a document that arrived longer than the cap leaves the
      // Sessions past the tenth out of `next`, so treating them as seen would drop
      // them from the memory without ever having noticed them.
      const held = new Set(next);
      // Clearing is spent by a later notice and not by time. The clear records the
      // group the Session was in when it was made, and it stands for as long as that
      // group is the one the Session is still in — so a turn that keeps running cannot
      // walk the Session back in, however many times the dock renders meanwhile, and a
      // Session that was already quiet when it was cleared is not spent by the very
      // next moment merely for being live.
      for (const [id, held] of Array.from(cleared)) {
        if (held !== (groups.get(id) ?? '')) cleared.delete(id);
      }
      // Iterated in catalog order, which is the order the groups were built in. Two
      // notices in one moment therefore settle by the catalog rather than by the
      // panel's own precedence — a distinction that only shows for a single moment,
      // and which the next notice resolves.
      const live = [];
      for (const id of groups.keys()) {
        if (cleared.has(id) === true) continue;
        // A Session is *noticed* when the group it is in changes. On the first moment
        // there is no previous group to compare against, so the document itself is the
        // record of what has been seen: a running Session it never heard of is the turn
        // the user already had going, and it belongs at the front. After that, moving
        // house is a notice whether or not the Session was already live — which is what
        // puts a turn that just finished above one that is still asking.
        const seen = before === null ? held.has(id) === true : before.get(id) === groups.get(id);
        if (seen !== true) live.push(id);
      }
      if (live.length > 0) {
        const bumped = new Set(live);
        const rest = next.filter((id) => bumped.has(id) !== true);
        next = live.concat(rest);
        if (next.length > RECENT_LIMIT) next = forgive(rest, groups, live, known);
      }
      return next;
    }

    /**
     * What the cap forgives when a notice makes the list one too long.
     *
     * Not simply the oldest. A Session the runtime is still reporting must be kept:
     * it never leaves its group, so it is never noticed again on its own, and losing
     * its place loses it for good — when the turn finally ends it would be in no
     * group and in no memory at all. That is the Session the memory exists for.
     *
     * So the room comes from the quiet ones, oldest first, and a live Session is
     * spent only when there is nothing quiet left. The notices being added are live
     * by definition and are placed ahead of everything.
     *
     * @param rest - the identities already remembered, in order, minus the notices.
     * @param groups - the group each live Session is in; anything absent is quiet.
     * @param live - the notices themselves, most important first.
     * @returns the identities to remember, most recent first.
     */
    function forgive(rest, groups, live, known) {
      const quiet = [];
      const stillLive = [];
      const unknown = [];
      for (let i = 0; i < rest.length; i += 1) {
        // Liveness is asked first, and deliberately: a Session the runtime is still
        // reporting is the one identity that cannot win its place back on its own, so
        // nothing about the catalog may band it as the least useful thing here.
        if (groups.has(rest[i]) === true) stillLive.push(rest[i]);
        else if (known !== undefined && known[rest[i]] === undefined) unknown.push(rest[i]);
        else quiet.push(rest[i]);
      }
      // Room is kept for the ones worth keeping rather than left to the end of a
      // slice, and the least useful identities give way first: one the catalog cannot
      // draw at all, then a quiet row, then — only once there is nothing else left —
      // a Session the runtime is still reporting. Each band keeps the order it was
      // already in, so the oldest of a band is the first to go.
      const kept = Math.max(0, RECENT_LIMIT - live.length - stillLive.length);
      const quietRoom = Math.min(quiet.length, kept);
      const unknownRoom = Math.max(0, kept - quietRoom);
      // Never longer than the cap, whatever the moment produced: a moment can carry
      // more notices than the memory holds, and the overflow has to be decided here
      // rather than silently dropped by the next moment's trim.
      return live.concat(stillLive, quiet.slice(0, quietRoom), unknown.slice(0, unknownRoom)).slice(0, RECENT_LIMIT);
    }

    /**
     * The group one row belongs to, which is the row state's group. The state is what
     * `buildGroups` files by, and `TYPE_ORDER` is the only place that filing is
     * decided, so this reads it rather than naming a group a second time.
     * @param row - a row `buildGroups` produced.
     * @returns the group key, or '' when the state names no group.
     */
    function groupOf(row) {
      const group = GROUP_OF_STATE.get(row.state);
      return group === undefined ? '' : group;
    }

    /**
     * Split the session catalog into the groups this dock shows.
     *
     * Precedence is by `TYPE_ORDER`, one Session to one group: a Session asking
     * something right now, finished unread, or running belongs to that group, so
     * nothing actionable is ever listed twice. The recent list is what is left —
     * the Sessions that were noticed and have since stopped asking — and it is
     * read last, from the order the list itself keeps rather than from the
     * catalog's own recency: this is a memory of where the user has been, and
     * re-dating it on every message would make that memory unreadable.
     *
     * @param live - what `showableSessions` returned for this catalog moment.
     * @param recent - the remembered identities, most recent first.
     */
    function buildGroups(live, recent) {
      const buckets = {};
      for (let i = 0; i < TYPE_ORDER.length; i += 1) buckets[TYPE_ORDER[i][0]] = [];
      const groups = new Map();
      for (let i = 0; i < live.rows.length; i += 1) {
        const summary = live.rows[i].summary;
        const status = live.rows[i].live;
        if (status.pending === undefined && status.unread !== true && status.running !== true) continue;
        const row = {
          id: summary.id,
          title: rowTitle(summary),
          where: baseName(summary.cwd),
          at: typeof summary.updatedAt === 'number' ? summary.updatedAt : 0,
          main: isMainView(summary),
          pendingKind: status.pending === undefined || typeof status.pending.kind !== 'string' ? '' : status.pending.kind,
          detail: status.pending === undefined ? '' : pendingDetail(status.pending),
          state: status.pending !== undefined ? 'wait' : status.unread === true ? 'unread' : 'run',
        };
        const bucket = buckets[GROUP_OF_STATE.get(row.state)];
        if (bucket !== undefined) bucket.push(row);
        groups.set(String(summary.id), groupOf(row));
      }
      const newest = function (left, right) { return right.at - left.at; };
      buckets.waiting.sort(newest);
      buckets.unread.sort(newest);
      buckets.running.sort(newest);
      // The memory, in its own order, and only for rows no live group claimed.
      const order = Array.isArray(recent) ? recent : [];
      for (let i = 0; i < order.length; i += 1) {
        const id = String(order[i]);
        if (groups.has(id) === true) continue;
        const summary = live.byId[id];
        if (summary === undefined || summary === null) continue;
        buckets.recent.push({
          id: summary.id,
          title: rowTitle(summary),
          where: baseName(summary.cwd),
          at: typeof summary.updatedAt === 'number' ? summary.updatedAt : 0,
          main: isMainView(summary),
          pendingKind: '',
          detail: '',
          state: 'idle',
        });
      }
      return { waiting: buckets.waiting, unread: buckets.unread, running: buckets.running, recent: buckets.recent, groups: groups };
    }

    /**
     * Spend the panel's ceiling over the groups, in the order they are read.
     *
     * This is the only place the ceiling is applied, and it is applied to what is
     * drawn and to nothing else: the button's own number is read from the groups
     * before this runs, because a hundred waiting Sessions are a hundred waiting
     * Sessions whether ten of them fit on the card or not. Trimming in place rather
     * than copying keeps the group headings counting what they draw: this is what
     * they were left with.
     * @param groups - the groups `buildGroups` returned.
     */
    function capGroups(groups) {
      const drawn = { groups: groups.groups };
      let room = PANEL_LIMIT;
      for (let i = 0; i < TYPE_ORDER.length; i += 1) {
        const bucket = groups[TYPE_ORDER[i][0]];
        // A copy, never the caller's array: the moment's own rows are what the count,
        // the head line and the announce effect reason about, and trimming them here
        // would quietly make all three read the ceiling as if it were the truth.
        drawn[TYPE_ORDER[i][0]] = bucket.length > room ? bucket.slice(0, room) : bucket.slice();
        room -= drawn[TYPE_ORDER[i][0]].length;
      }
      return drawn;
    }

    /**
     * The archive set as this dock reads it: the identities the workspace snapshot
     * carries, or null while it cannot answer at all. An unanswered snapshot is not
     * an empty archive — before the first baseline the model starts that array
     * empty, and an empty array is exactly what an empty archive looks like — so
     * this reader says "not known" rather than handing a placeholder on as an answer.
     *
     * Nothing here decides what to draw: an archived Session is filtered out of the
     * recent list, and the live groups are the runtime's own live facts, which an
     * archive does not change. A reconnect, and even a dead stream, leave the last
     * Host-confirmed set in place, so a reader should keep applying it rather than
     * blink rows back in.
     *
     * The selector hands back the snapshot's own array rather than a set built from
     * it: a subscriber compares the selected value by identity, and a value rebuilt
     * on every notification would re-run every effect that reads it — including the
     * one that writes the recent list — whether or not the archive had changed.
     * @param snapshot - the workspace snapshot the root hook hands over.
     * @returns the identities to keep out of the recent list, or null while unknown.
     */
    function selectArchived(snapshot) {
      if (snapshot === undefined || snapshot === null) return null;
      if (snapshot.phase !== 'ready') return null;
      const ids = snapshot.archivedSessionIds;
      return Array.isArray(ids) ? ids : null;
    }

    return {
      inject: ['slots', 'timer', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, 'zh', ZH), 'session-inbox: locale zh');
        ctx.effect(() => ctx.locale.register(NS, 'en', EN), 'session-inbox: locale en');
        const t = ctx.locale.bind(NS);

        /**
         * The dock's rules live in one sheet inserted at the document rather than in
         * a React child of the dock, so they are installed once for the plugin's
         * whole lifetime and leave with it, whatever the overlay does with the
         * dock's own tree.
         */
        ctx.effect(() => {
          if (typeof document === 'undefined' || typeof document.createElement !== 'function') return () => {};
          if (document.head === undefined || document.head === null) return () => {};
          const tag = document.createElement('style');
          tag.setAttribute('data-plugin-css', 'dsh-session-inbox');
          tag.textContent = CSS;
          document.head.appendChild(tag);
          return () => {
            tag.remove();
          };
        }, 'session-inbox: stylesheet');

        /** Drag bookkeeping for the single dock instance; null while not dragging. */
        let drag = null;

        /**
         * The remembered list and the live membership of the last catalog moment.
         *
         * It lives beside `drag` rather than in the component because it has to
         * outlive a render: the transition the list is built from is the difference
         * between two catalog moments, and a render only ever knows one of them.
         */
        let recentState = null;
        /**
         * What the document currently holds, in a box.
         *
         * A box rather than a plain variable because `forgetRecent` is called from a
         * handler a render produced, and that handler still sees the `recentSaved` of
         * the render it was made in. Writing the cleared list through the box is what
         * keeps the render effect from putting the cleared Session back a moment
         * later, out of the value it remembered instead of the value that is.
         */
        const recentSaved = { current: null };
        /**
         * Sessions the user has cleared, each mapped to the group it was in at the
         * moment of the click. The memory's rule is that only a notice puts a Session
         * in it, and a Session that keeps running is not being noticed again while it
         * runs — but it *is* still a member of its group, so without this the very
         * next render would file it straight back. Holding the group makes the block
         * last exactly until the Session moves, and no longer.
         */
        const clearedRecent = new Map();

        /**
         * What the document held when this page loaded, and where the first catalog
         * moment reads it from. Read once, here, before anything renders: settling it
         * against that first moment is what puts the list on the panel's opening
         * paint rather than filling it in a pass later.
         *
         * It is a seed rather than a standing answer. Once the dock has a memory of
         * its own, that memory is what every later render works from — a copy of the
         * startup read consulted again would be a second, older answer, and it would
         * walk a Session the user had just cleared straight back into the list.
         */
        let recentLoaded = loadRecent();

        /**
         * Take one Session out of the memory, because the user asked.
         *
         * It leaves the list, and stays out until it is noticed again: the rule the
         * whole memory runs on is that only a notice puts a Session in it, and
         * clearing is not one. That is what makes this work on a Session that is
         * still running — nothing about it changes after the click, so nothing puts
         * it back.
         *
         * The startup read is not amended, because it is a record of what the page
         * found; `remembered` is what the dock works from once it exists.
         */
        const forgetRecent = (id) => {
          if (recentState === null) return;
          clearedRecent.set(String(id), recentState.groups.get(String(id)) ?? '');
          recentState.stored = recentState.stored.filter((kept) => kept !== String(id));
          // Written here rather than left to the render effect: this is a change the
          // user made rather than one a catalog moment produced, and a page that is
          // closed before the next render should still have honoured it.
          recentSaved.current = recentState.stored;
          saveRecent(recentSaved.current);
        };

        /**
         * Open one Session in the main view. Nothing here touches the recent list:
         * opening a Session is navigation, not a notice, so it says nothing about
         * where that Session sits in the memory — and it cannot, since a Session
         * being opened is usually a Session already in a live group.
         */
        const openSession = (sessionId) => {
          const uiWorkspace = ctx.get('uiWorkspace');
          if (uiWorkspace !== undefined && uiWorkspace !== null) uiWorkspace.openSession(sessionId);
        };

        /**
         * Notification artwork. There is no served URL for the brand mark, so it
         * rides as a data URI composed from the geometry
         * `@deepseek-ai/dsh-client-ui-primitives` exports for exactly this purpose.
         * The fill follows the system scheme only; if that export is unavailable the
         * notification keeps the browser default icon.
         */
        let notifyIconCache = { fill: '', uri: undefined };

        const notifyIcon = () => {
          const fill = markFill();
          if (notifyIconCache.uri !== undefined && notifyIconCache.fill === fill) return notifyIconCache.uri;
          let uri;
          const artwork = primitives();
          const box = artwork === null ? undefined : artwork.FISH_LOGO_VIEWBOX;
          const path = artwork === null ? undefined : artwork.FISH_LOGO_PATH;
          if (box !== undefined && box !== null && typeof path === 'string') {
            uri = 'data:image/svg+xml,' + encodeURIComponent(
              '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 '
                + String(box.width) + ' ' + String(box.height)
                + '"><path d="' + path + '" fill="' + fill + '"/></svg>',
            );
          }
          notifyIconCache = { fill: fill, uri: uri };
          return uri;
        };

        /**
         * Notification bookkeeping for this page session: ask for permission only
         * once, never announce a session state that was already announced, and keep
         * the previous membership of the list's running group (see the announce
         * effect).
         */
        const notice = { asked: false, primed: false, seen: new Set(), running: new Set() };

        /**
         * Post one system notification for a group row, when the browser allows it.
         * The body leads with what the row is about (which kind of request is
         * waiting, or that the turn finished), then the request's own words, then
         * where it happened; the time rides the platform's own `timestamp` field
         * instead of being frozen into the text.
         */
        const notifySession = (row) => {
          if (typeof Notification === 'undefined') return;
          if (Notification.permission !== 'granted') return;
          try {
            const parts = [row.state === 'wait' ? waitWord(t, row.pendingKind) : t('unread')];
            if (typeof row.detail === 'string' && row.detail !== '') parts.push(row.detail);
            if (row.where !== '') parts.push(row.where);
            const note = new Notification(row.title, {
              body: parts.join(' · '),
              tag: 'dsh-session-inbox:' + String(row.id) + ':' + row.state,
              icon: notifyIcon(),
              requireInteraction: row.state === 'wait',
              timestamp: row.at > 0 ? row.at : undefined,
            });
            note.onclick = () => {
              try {
                window.focus();
              } catch (error) {
                // a refused focus must not block the navigation below
              }
              openSession(row.id);
              note.close();
            };
          } catch (error) {
            // some platforms forbid constructing notifications from a page
          }
        };

        function TrayGlyph(props) {
          const size = typeof props.size === 'number' ? props.size : 20;
          return React.createElement('svg', {
            width: size,
            height: size,
            viewBox: '0 0 24 24',
            fill: 'none',
            stroke: 'currentColor',
            // 1.5 units on this 24-unit grid is the same 1-in-16 stroke the shipped
            // icons draw with, so this mark does not outweigh them beside the frame.
            strokeWidth: 1.5,
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
            'aria-hidden': 'true',
            focusable: 'false',
          }, [
            React.createElement('path', { key: 'tray', d: 'M3.5 12.5h4.2l1.4 2.6h5.8l1.4-2.6h4.2' }),
            React.createElement('path', { key: 'body', d: 'M6 4.5h12l2.5 8v5.2a1.8 1.8 0 0 1-1.8 1.8H5.3a1.8 1.8 0 0 1-1.8-1.8v-5.2z' }),
          ]);
        }

        /**
         * One row's state mark, on the platform's own state vocabulary: the shipped
         * `StateDot` carries the same meanings the Session list uses — amber while
         * something waits on the user, a spinner while a turn runs, green when a turn
         * finished unread, and the neutral idle step for a Session with nothing to
         * report, which is every row of the recent list. Everything below is only
         * for a composition whose artwork module lacks the primitive, and it repeats
         * the shipped drawing rather than inventing a second look: the same colours
         * and shapes, and `SpinnerGlyph` keeps the motion too.
         */
        const ROW_MARK = {
          wait: { state: 'warning', appearance: 'dot' },
          unread: { state: 'done', appearance: 'dot' },
          run: { state: 'ongoing', appearance: 'dot' },
          idle: { state: 'idle', appearance: 'dot' },
        };

        /**
         * The running mark's own spinner. The primitive's ongoing state is the one
         * mark that is not a dot, and motion is most of what says so: a solid disc in
         * its place would read as one more state dot, which says nothing about a turn
         * in flight. So this repeats the shipped drawing — the same 24-unit ring,
         * 2-unit stroke and 1.5s period, at the same 14px edge.
         */
        function SpinnerGlyph(props) {
          const size = typeof props.size === 'number' ? props.size : 14;
          return React.createElement('svg', {
            className: 'dshSessionInbox_spinner',
            width: size,
            height: size,
            viewBox: '0 0 24 24',
            'aria-hidden': 'true',
            focusable: 'false',
          }, React.createElement('g', { className: 'dshSessionInbox_spinnerMotion' }, [
            React.createElement('circle', { key: 'track', className: 'dshSessionInbox_spinnerTrack', cx: '12', cy: '12', r: '9.5' }),
            React.createElement('circle', { key: 'arc', className: 'dshSessionInbox_spinnerArc', cx: '12', cy: '12', r: '9.5' }),
          ]));
        }

        function RowMark(props) {
          const mark = ROW_MARK[props.state];
          const ShippedStateDot = primitive('StateDot');
          let glyph;
          if (ShippedStateDot !== undefined && mark !== undefined) {
            glyph = React.createElement(ShippedStateDot, { state: mark.state, appearance: mark.appearance });
          } else if (props.state === 'run') {
            glyph = React.createElement(SpinnerGlyph, { size: 14 });
          } else {
            // A recent row is the base mark and needs no class of its own: the base
            // rule is already the platform's neutral idle step. `markOther` is the
            // catch-all for a state this build cannot name, and an idle row is not
            // that — naming it so would paint it in the tertiary ink instead.
            const fallback = props.state === 'wait' ? 'dshSessionInbox_markWait'
              : props.state === 'unread' ? 'dshSessionInbox_markUnread'
                : props.state === 'idle' ? '' : 'dshSessionInbox_markOther';
            glyph = React.createElement('span', { className: ('dshSessionInbox_mark ' + fallback).trim(), 'aria-hidden': 'true' });
          }
          // The slot is what the row's flex line measures: the spinner's 14px and the
          // dots' 10px both leave the title on one column.
          return React.createElement('span', { className: 'dshSessionInbox_markSlot' }, glyph);
        }

        function InboxRow(props) {
          const row = props.row;
          // A recent row has no state to name, and the heading above it already says
          // why it is listed: the meta line carries where it happened and when, and
          // stops there rather than repeating the group's own word on every row.
          const meta = [];
          if (row.state !== 'idle') {
            meta.push(row.state === 'wait'
              ? waitWord(props.t, row.pendingKind)
              : props.t(row.state === 'unread' ? 'unread' : 'running'));
          }
          if (row.where !== '') meta.push(row.where);
          const time = relTime(row.at, props.now, props.t);
          if (time !== '') meta.push(time);
          const children = [
            React.createElement(RowMark, { key: 'mark', state: row.state }),
            React.createElement('span', { key: 'text', className: 'dshSessionInbox_main' }, [
              React.createElement('span', { key: 'title', className: 'dshSessionInbox_title' }, row.title),
              React.createElement('span', { key: 'meta', className: 'dshSessionInbox_meta' }, meta.join(' · ')),
            ]),
          ];
          // The clear control belongs to the memory, so only a remembered row carries
          // one: a Session in a live group is in the panel because the runtime says
          // so, and there is nothing here to dismiss. It is a sibling of the button
          // that opens the Session, never a child of it.
          const clearButton = typeof props.onClear === 'function'
            ? React.createElement('button', {
              key: 'clear',
              type: 'button',
              className: 'dshSessionInbox_clear',
              'data-row': String(row.id),
              title: row.title,
              'aria-label': props.t('remove', { title: row.title }),
              onClick: function () { props.onClear(row.id); },
            }, '✕')
            : null;
          // The row is a container, and the Session's own action is a button inside it.
          // A row that *was* the button — `role="button"`, with the clear control as a
          // child — would make that control a button inside a button: the role makes
          // its children presentational, so the control can lose the name a screen
          // reader would announce, and a validator calls the nesting what it is. Two
          // real buttons side by side have no such problem, and each is activated by
          // the browser rather than by a key handler of ours.
          return React.createElement('div', { className: 'dshSessionInbox_row' }, [
            React.createElement('button', {
              key: 'open',
              type: 'button',
              className: 'dshSessionInbox_open',
              title: row.title,
              'aria-label': row.title,
              onClick: function () { props.onOpen(row.id); },
            }, children),
          ].concat(clearButton === null ? [] : [clearButton]));
        }

        function InboxDock(props) {
          const sessions = props.useSessions((state) => state);
          const status = props.useSessionStatus((state) => state);
          const archived = props.useWorkspaces(selectArchived);
          const positionPair = React.useState({ right: 20, bottom: 20 });
          const position = positionPair[0];
          const setPosition = positionPair[1];
          const openPair = React.useState(false);
          const open = openPair[0];
          const setOpen = openPair[1];
          /** The button's own box, and the card's once it has rendered. */
          const dockRef = React.useRef(null);
          const panelRef = React.useRef(null);
          /** The card's placed corner, in the button's coordinates; null until measured. */
          const placementPair = React.useState(null);
          const placement = placementPair[0];
          const setPlacement = placementPair[1];
          const draggingPair = React.useState(false);
          const dragging = draggingPair[0];
          const setDragging = draggingPair[1];
          const tickPair = React.useState(0);
          const setTick = tickPair[1];
          React.useEffect(() => ctx.interval(() => {
            setTick((value) => value + 1);
          }, 60000), []);
          React.useEffect(() => ctx.locale.subscribe(() => {
            setTick((value) => value + 1);
          }), []);

          const live = showableSessions(sessions, status, archived);
          // Two passes over the same rows, because the memory has to be settled before
          // the recent band can be built and the memory is settled from the live
          // groups. The first pass wants only which group each Session claimed — the
          // one thing `buildGroups` derives that does not depend on the memory at all
          // — and the second builds the panel from what the first one settled.
          const claimed = buildGroups(live, []);
          const remembered = stepRecent(recentState, recentLoaded, claimed.groups, archived, clearedRecent, live.byId);
          // The seed is spent on the moment that read it: from here on the dock's own
          // memory is the answer, so nothing can consult an older one.
          recentLoaded = [];
          recentState = { stored: remembered, groups: claimed.groups };
          // `full` is every row this moment produced; `drawn` is the ten of them the
          // card has room for. Everything that reasons about the Sessions themselves
          // reads `full` — the count, the head line, the announce effect — because the
          // ceiling is a limit on the drawing and on nothing else.
          const full = buildGroups(live, remembered);
          const said = countSentence(full, t);
          const drawn = capGroups(full);
          const now = Date.now();
          /** What the button is called: the inbox, plus what is in it when there is anything. */
          const name = said.sentence === null ? t('title') : t('title') + ', ' + said.sentence;
          /**
           * Write the recent list whenever it says something the page has not stored
           * yet, and only then: the list is read during render, so writing on every
           * render would turn each unrelated notification into storage traffic and
           * make the document's own log unreadable as evidence.
           */
          React.useEffect(() => {
            if (recentState === null || differs(recentSaved.current, recentState.stored) !== true) return;
            // A page that has never stored anything has nothing to correct by writing
            // an empty list over the absence.
            if (recentSaved.current === null && recentState.stored.length === 0) return;
            recentSaved.current = recentState.stored;
            saveRecent(recentSaved.current);
          }, [sessions, status, archived]);

          /**
           * Announce newly arrived attention items. The first pass only seeds what
           * is already pending, so a reload never replays history. Something is
           * suppressed only while the user is actually looking at it: the page must
           * hold focus, and the row must be the session on screen or behind the open
           * popover. An unfocused window still gets notified about its own session —
           * including when another browser window is the focused one, which no web
           * API can tell apart from another application being focused.
           */
          React.useEffect(() => {
            const current = new Map();
            const collect = (rows, kind) => {
              for (let i = 0; i < rows.length; i += 1) {
                current.set(String(rows[i].id) + '|' + kind, rows[i]);
              }
            };
            // The uncapped groups, not the drawn ones: the panel's ceiling is a limit
            // on what the card shows, and reading it here would let a row pushed off
            // the card read as a turn that had ended — announcing a completion that
            // never happened, and spending the real one's edge — while a row that came
            // back on would be announced a second time for the same request.
            collect(full.waiting, 'wait');
            collect(full.unread, 'unread');
            const watching = pageHasFocus();
            current.forEach((row, key) => {
              if (notice.seen.has(key) === true) return;
              notice.seen.add(key);
              if (notice.primed !== true) return;
              if (watching === true && row.main === true) return;
              if (watching === true && open === true) return;
              notifySession(row);
            });
            /**
             * The exit from the list's own running group is the completion edge. The
             * runtime never marks the main-view session completion-unread (it is "the
             * one already on screen"), so that session leaves `running` and lands in no
             * group at all — which is exactly the case a background window needs to
             * hear about. Anything the list still tracks is skipped here, so a session
             * that finishes into `unread`, or stops in order to ask a question, is
             * announced once, by the loop above.
             */
            const runningNow = new Set();
            for (let i = 0; i < full.running.length; i += 1) {
              runningNow.add(String(full.running[i].id));
            }
            if (notice.primed === true && watching === false) {
              notice.running.forEach((id) => {
                if (runningNow.has(id) === true) return;
                if (current.has(id + '|wait') === true) return;
                if (current.has(id + '|unread') === true) return;
                const summary = sessions.byId === undefined || sessions.byId === null ? undefined : sessions.byId[id];
                if (summary === undefined || summary === null) return;
                if (isMainView(summary) !== true) return;
                notifySession({
                  id: id,
                  title: rowTitle(summary),
                  where: baseName(summary.cwd),
                  at: typeof summary.updatedAt === 'number' ? summary.updatedAt : 0,
                  pendingKind: '',
                  detail: '',
                  state: 'unread',
                });
              });
            }
            notice.running = runningNow;
            const stale = [];
            notice.seen.forEach((key) => {
              if (current.has(key) !== true) stale.push(key);
            });
            for (let i = 0; i < stale.length; i += 1) notice.seen.delete(stale[i]);
            notice.primed = true;
          }, [sessions, status]);

          /**
           * Ask for notification permission on the first open. The click that got
           * here is the user gesture the browser requires; afterwards `permission`
           * is no longer 'default', and `notice.asked` covers a dismissed prompt.
           */
          const askForNotifications = () => {
            if (notice.asked === true) return;
            if (typeof Notification === 'undefined') return;
            if (Notification.permission !== 'default') return;
            notice.asked = true;
            const settle = () => setTick((value) => value + 1);
            try {
              const attempt = Notification.requestPermission();
              if (attempt !== undefined && attempt !== null && typeof attempt.then === 'function') {
                attempt.then(settle, settle);
              }
            } catch (error) {
              // legacy callback-style implementations carry no promise
            }
          };

          const openInbox = () => {
            // The corner is measured after the card renders, not guessed from the
            // button's position: see the placement effect below.
            setPlacement(null);
            setOpen(true);
            askForNotifications();
          };

          const onPointerDown = (event) => {
            if (event.pointerType === 'mouse' && event.button !== 0) return;
            const rect = event.currentTarget.getBoundingClientRect();
            drag = {
              pointerId: event.pointerId,
              startX: event.clientX,
              startY: event.clientY,
              startRight: position.right,
              startBottom: position.bottom,
              // Left/top edge at drag start; bounding by these keeps the button
              // inside the viewport without reading window dimensions.
              maxRight: position.right + rect.left,
              maxBottom: position.bottom + rect.top,
              moved: false,
            };
            if (typeof event.currentTarget.setPointerCapture === 'function') {
              event.currentTarget.setPointerCapture(event.pointerId);
            }
          };

          const onPointerMove = (event) => {
            if (drag === null || drag.pointerId !== event.pointerId) return;
            const dx = event.clientX - drag.startX;
            const dy = event.clientY - drag.startY;
            if (drag.moved !== true) {
              if (Math.abs(dx) < DRAG_THRESHOLD && Math.abs(dy) < DRAG_THRESHOLD) return;
              drag.moved = true;
              setDragging(true);
              if (open === true) setOpen(false);
            }
            setPosition({
              right: clamp(drag.startRight - dx, 0, drag.maxRight),
              bottom: clamp(drag.startBottom - dy, 0, drag.maxBottom),
            });
          };

          const endDrag = (event, allowToggle) => {
            if (drag === null || drag.pointerId !== event.pointerId) return;
            const moved = drag.moved === true;
            drag = null;
            setDragging(false);
            if (typeof event.currentTarget.releasePointerCapture === 'function') {
              try {
                event.currentTarget.releasePointerCapture(event.pointerId);
              } catch (error) {
                // capture was already released
              }
            }
            if (allowToggle === true && moved !== true) {
              if (open === true) setOpen(false);
              else openInbox();
            }
          };

          const onKeyDown = (event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            if (open === true) setOpen(false);
            else openInbox();
          };

          const fabChildren = [
            // Always mounted, so the turn it carries is one continuous rotation
            // rather than a shape that restarts whenever a Session starts
            // running; the class is what fades it in and out.
            React.createElement('span', {
              key: 'wash',
              className: 'dshSessionInbox_wash' + (said.inFlight === true ? ' dshSessionInbox_washOn' : ''),
              'aria-hidden': 'true',
            }),
            React.createElement(TrayGlyph, { key: 'glyph', size: 20 }),
          ];
          // One corner, one mark, and only ever a number: the recent list is not
          // something owed, so with nothing counted the corner is simply empty. The
          // running wash is the one thing up here that can say something without a
          // figure, and it is the button's own material rather than a mark.
          if (said.state !== null) {
            fabChildren.push(React.createElement('span', {
              key: 'count',
              className: 'dshSessionInbox_dockCount ' + countClassOf(said.state),
            }, said.count));
          }

          /**
           * Placement, measured rather than assumed. The card's width belongs to
           * its content, so only the rendered box says how much room it needs;
           * the layout effect reads it before the frame is painted and pins the
           * card to a corner that fits. The watchers keep that true while the
           * card is open: a row arriving can change its height, and a resized
           * window can change the room around it.
           */
          React.useLayoutEffect(() => {
            if (open !== true) return undefined;
            const place = () => {
              const panel = panelRef.current;
              const dock = dockRef.current;
              if (panel === null || dock === null) return;
              const anchor = dock.getBoundingClientRect();
              const next = panelPlacement(panel.getBoundingClientRect(), anchor, viewportSize());
              if (next === null) return;
              // The card is the button box's own child, so the measured corner is
              // re-expressed in that box's coordinates.
              const placed = { left: next.left - anchor.left, top: next.top - anchor.top };
              setPlacement((current) => (
                current !== null && current.left === placed.left && current.top === placed.top ? current : placed
              ));
            };
            place();
            const watcher = typeof ResizeObserver === 'undefined' || panelRef.current === null
              ? null
              : new ResizeObserver(place);
            if (watcher !== null) watcher.observe(panelRef.current);
            if (typeof window.addEventListener === 'function') window.addEventListener('resize', place);
            return () => {
              if (watcher !== null) watcher.disconnect();
              if (typeof window.removeEventListener === 'function') window.removeEventListener('resize', place);
            };
          }, [open]);

          // Before the first measurement the card sits where the button's own
          // corner would put it, which the layout effect replaces before paint.
          const panelStyle = placement === null
            ? { right: '0px', bottom: 'calc(100% + ' + PANEL_GAP + 'px)' }
            : { left: placement.left + 'px', top: placement.top + 'px' };

          const renderGroup = (key, label, rows) => React.createElement('div', {
            key: key,
            className: 'dshSessionInbox_group',
          }, [
            React.createElement('div', { key: 'head', className: 'dshSessionInbox_groupHead' }, [
              React.createElement('span', { key: 'label' }, label),
              React.createElement('span', { key: 'count' }, String(rows.length)),
            ]),
            React.createElement('div', { key: 'rows', className: 'dshSessionInbox_rows' }, rows.map((row) => (
              React.createElement(InboxRow, {
                key: String(row.id),
                row: row,
                now: now,
                t: t,
                onOpen: (id) => {
                  openSession(id);
                  setOpen(false);
                },
                // Only the recent group hands one over: this callback's presence is
                // what says a row may be dismissed.
                onClear: key === 'recent' ? (id) => {
                  forgetRecent(id);
                  // A render, so the row goes at once. The list lives outside React,
                  // so nothing else would ask for one.
                  setTick((value) => value + 1);
                } : undefined,
              })
            ))),
          ]);

          // Groups read in the order the user acts on them — the very order the
          // count reads to decide which type it is showing.
          const bodyChildren = [];
          for (let i = 0; i < TYPE_ORDER.length; i += 1) {
            const rows = drawn[TYPE_ORDER[i][0]];
            if (rows.length > 0) bodyChildren.push(renderGroup(TYPE_ORDER[i][0], t(TYPE_ORDER[i][0]), rows));
          }
          if (bodyChildren.length === 0) {
            bodyChildren.push(React.createElement('div', {
              key: 'empty',
              className: 'dshSessionInbox_empty',
            }, t('empty')));
          }

          // The stylesheet rides the document head (installed by `apply`), so the
          // card is styled from the moment it mounts.
          const children = [];
          if (open === true) {
            children.push(React.createElement('div', {
              key: 'backdrop',
              className: 'dshSessionInbox_backdrop',
              onClick: function () { setOpen(false); },
            }));
            children.push(React.createElement('div', {
              key: 'panel',
              ref: panelRef,
              className: 'dshSessionInbox_panel',
              style: panelStyle,
              role: 'dialog',
              'aria-label': t('title'),
              onKeyDown: function (event) {
                if (event.key !== 'Escape') return;
                event.stopPropagation();
                setOpen(false);
              },
            }, [
              React.createElement('div', { key: 'head', className: 'dshSessionInbox_panelHead' }, [
                React.createElement('h2', { key: 'title', className: 'dshSessionInbox_panelTitle' }, t('title')),
                React.createElement('span', { key: 'hint', className: 'dshSessionInbox_panelHint' }, said.hint),
                React.createElement('button', {
                  key: 'close',
                  type: 'button',
                  className: 'dshSessionInbox_close',
                  autoFocus: true,
                  'aria-label': t('close'),
                  onClick: function () { setOpen(false); },
                }, '✕'),
              ]),
              React.createElement('div', { key: 'body', className: 'dshSessionInbox_panelBody' }, bodyChildren),
            ]));
          }
          children.push(React.createElement('button', {
            key: 'fab',
            type: 'button',
            className: 'dshSessionInbox_fab'
              + (open === true ? ' dshSessionInbox_fabOpen' : '')
              + (dragging === true ? ' dshSessionInbox_fabDragging' : ''),
            title: name + ' · ' + t('drag'),
            'aria-label': name,
            'aria-expanded': open === true ? 'true' : 'false',
            onPointerDown: onPointerDown,
            onPointerMove: onPointerMove,
            onPointerUp: function (event) { endDrag(event, true); },
            onPointerCancel: function () {
              drag = null;
              setDragging(false);
            },
            onKeyDown: onKeyDown,
          }, fabChildren));

          return React.createElement('div', {
            ref: dockRef,
            className: 'dshSessionInbox_dock',
            style: { right: position.right + 'px', bottom: position.bottom + 'px' },
          }, children);
        }

        // The one seat: the frame's overlay layer. Its standard props carry
        // everything the dock reads — the catalog, the per-Session status, and the
        // workspace snapshot the archive filter comes from — so nothing is injected.
        ctx.effect(() => ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: DOCK_ID,
          order: 100,
          label: () => t('title'),
        }, InboxDock)), 'session-inbox: overlay entry');
      },
    };
  },
});
