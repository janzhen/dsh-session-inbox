/**
 * Session inbox — a draggable floating button at the bottom-right of the frame.
 *
 * Two seats make one feature. The root-scoped `shell.overlay` occupant draws
 * the button and the panel; the Session-scoped `conversation.input.right`
 * occupant draws the single control that defers the Session being read, in the
 * composer's tool row beside the model selector. All read-only data comes from
 * the standard props those scopes already carry: `useSessions` for the catalog
 * rows and `useSessionStatus` for the per-session facts (`running`,
 * `pendingInteraction`, `completionUnread`).
 *
 * Those runtime facts cover every attention state except one: the moment a
 * Session is looked at, its completion-unread flag clears, so a Session read but
 * not yet handled vanishes. The deferred queue fills exactly that gap. It is
 * owned by this package rather than the runtime's flag, because that flag is
 * private, is cleared for whichever Session is on screen, and never survives a
 * reload. Its one removal rule is copied from the runtime: entering a Session in
 * the main view takes it out of the queue, whichever surface opened it.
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
    /** Cell key of the composer-row defer control that fills the dock's queue. */
    const LATER_ID = 'session-inbox.later';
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
     * Browser-local storage key of the deferred queue: one JSON object mapping a
     * Session identity to the moment it was deferred. Deliberately not the
     * runtime's completion-unread flag — see the module doc above.
     */
    const LATER_KEY = 'dsh.session-inbox.later.v1';
    /** Bound on remembered deferrals, so one bad document cannot grow without limit. */
    const LATER_MAX = 200;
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
   both read these, so one state cannot come out two colours in one panel. The ink
   is frozen rather than taken from a theme token: the waiting and finished fills
   are the same hex in both schemes and the deferral's is a mid grey in either, so
   a token that flips with the scheme would leave the digits near 2:1 in one of
   them, while this one clears 5:1 on all three. */
.dshSessionInbox_dock { position: fixed; z-index: 40; --dshSessionInbox-wait: var(--dsw-alias-state-warn-primary); --dshSessionInbox-unread: var(--dsw-alias-state-success-primary); --dshSessionInbox-later: var(--dsw-alias-label-tertiary); --dshSessionInbox-ink: #0f1115; }
.dshSessionInbox_backdrop { position: fixed; inset: 0; z-index: 1; background: transparent; }
.dshSessionInbox_fab { position: relative; z-index: 3; box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; width: 44px; height: 44px; padding: 0; border: 0; border-radius: 100px; background: var(--dsw-alias-button-floating-fill, var(--dsw-alias-bg-layer-1)); color: var(--dsw-alias-label-primary); --dsw-elevation-stroke-color: var(--dsw-alias-border-l3); box-shadow: var(--dsw-elevation-panel, 0 4px 16px rgba(0,0,0,.24)); cursor: grab; touch-action: none; }
.dshSessionInbox_fab:hover { background: var(--dsw-alias-button-floating-hover, var(--dsw-alias-bg-layer-2)); }
.dshSessionInbox_fab:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
.dshSessionInbox_fabOpen { --dsw-elevation-stroke-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-brand-primary); }
.dshSessionInbox_fabDragging { cursor: grabbing; }
/* The count wears the type it counts: amber while something waits on the user,
   green once a turn finished, the neutral step for a deferral. It is the same
   vocabulary the panel's row marks speak, so the colour of the count and the
   colour of the row it is counting are one statement. */
.dshSessionInbox_dockCount { box-sizing: border-box; position: absolute; top: -3px; right: -3px; display: inline-flex; align-items: center; justify-content: center; min-width: 17px; height: 17px; padding: 0 4px; border: 1.5px solid var(--dsw-alias-bg-base); border-radius: 9px; color: var(--dshSessionInbox-ink); font-size: 10px; font-weight: 600; line-height: 1; }
/* One rule per type the count can wear, each naming the colour the whole panel
   already gave that state. The class is this base name plus the row state with its
   first letter up — the very convention countClassOf builds, which is what keeps
   the script from needing a second list of states. A turn in flight has no rule
   here and no class: while nothing is actionable there is no number to draw, so
   there is no count at all. */
.dshSessionInbox_dockCountWait { background: var(--dshSessionInbox-wait); }
.dshSessionInbox_dockCountUnread { background: var(--dshSessionInbox-unread); }
.dshSessionInbox_dockCountLater { background: var(--dshSessionInbox-later); }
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
.dshSessionInbox_row { box-sizing: border-box; display: flex; align-items: center; gap: 8px; width: 100%; min-height: 34px; padding: 6px 8px; border: none; border-radius: 8px; background: transparent; cursor: pointer; }
.dshSessionInbox_row:hover { background: var(--dsw-alias-interactive-bg-hover); }
.dshSessionInbox_row:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: -2px; }
/* The row marks are StateDot's, so these classes only stand in for a
   composition whose artwork module lacks that primitive. */
.dshSessionInbox_mark { width: 10px; height: 10px; flex: none; box-sizing: border-box; border-radius: 50%; background: var(--dsw-alias-state-idle-primary); }
.dshSessionInbox_markWait { background: var(--dshSessionInbox-wait); }
.dshSessionInbox_markUnread { background: var(--dshSessionInbox-unread); }
.dshSessionInbox_markLater { background: transparent; border: 1.5px solid var(--dshSessionInbox-later); }
/* The catch-all for a row state this build does not know, which no group produces
   today: a neutral disc is the honest thing to draw when nothing else fits. */
.dshSessionInbox_markOther { background: var(--dsw-alias-label-tertiary); }
/* The running mark's own spinner, for a composition whose artwork module lacks
   StateDot. It repeats that primitive's ongoing drawing — the same 24-unit
   geometry, 1.5s period and dash cycle — because a solid dot here would read as
   "deferred", not "in flight". The reduced-motion stop is the primitive's too. */
.dshSessionInbox_spinner { flex: none; color: var(--dsw-alias-label-tertiary); }
.dshSessionInbox_spinnerMotion { transform-origin: center; animation: dshSessionInboxSpin 1.5s linear infinite; }
.dshSessionInbox_spinnerTrack { fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; opacity: 0.25; }
.dshSessionInbox_spinnerArc { fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-dasharray: 12 150; animation: dshSessionInboxDash 1.5s ease-in-out infinite; }
@keyframes dshSessionInboxSpin { to { transform: rotate(360deg); } }
@keyframes dshSessionInboxDash { 0% { stroke-dasharray: 12 150; stroke-dashoffset: 0; } 50% { stroke-dasharray: 24 150; stroke-dashoffset: -6; } 100% { stroke-dasharray: 12 150; stroke-dashoffset: 0; } }
@media (prefers-reduced-motion: reduce) {
  .dshSessionInbox_spinnerMotion { animation: none; }
  .dshSessionInbox_spinnerArc { animation: none; stroke-dasharray: 18 150; stroke-dashoffset: -3; }
}
/* The platform's ongoing state is its only non-dot: it draws a 14px ring where the
   solid states draw a 10px dot. The slot carries that difference, not the artwork,
   so a running row cannot start its title 4px right of every other row's. */
.dshSessionInbox_markSlot { display: inline-flex; flex: none; align-items: center; justify-content: center; width: 14px; height: 14px; }
.dshSessionInbox_main { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1; }
.dshSessionInbox_title { font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dshSessionInbox_meta { font-size: 11px; color: var(--dsw-alias-label-secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dshSessionInbox_empty { padding: 16px 8px; font-size: 13px; color: var(--dsw-alias-label-secondary); }
.dshSessionInbox_laterBtn { box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; padding: 0; border: .5px solid transparent; border-radius: 14px; background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; }
.dshSessionInbox_laterBtn:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.dshSessionInbox_laterBtn:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
.dshSessionInbox_laterBtnOn { border-color: var(--dsw-alias-border-l4); background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.dshSessionInbox_laterBtnOn:hover { background: var(--dsw-alias-interactive-bg-active, var(--dsw-alias-interactive-bg-hover)); }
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
      later: '稍后',
      laterAdd: '稍后处理',
      laterRemove: '移出稍后',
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
      later: 'Later',
      laterAdd: 'Keep for later',
      laterRemove: 'Remove from Later',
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
     * The shipped artwork module, resolved once. Both seats draw platform artwork
     * from it, so their geometry and stroke match the controls beside them by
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

    /**
     * Read the deferred queue out of browser storage as a plain identity →
     * deferral-time map. Every failure mode (no storage at all, a document some
     * other program wrote, wrong value types, an over-long list) degrades to
     * "nothing deferred" instead of throwing into a render.
     * @returns the validated map, never null.
     */
    function readLater() {
      const out = {};
      try {
        if (typeof localStorage === 'undefined') return out;
        const raw = localStorage.getItem(LATER_KEY);
        if (raw === null || raw === '') return out;
        const parsed = JSON.parse(raw);
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return out;
        const ids = Object.keys(parsed);
        for (let i = 0; i < ids.length && i < LATER_MAX; i += 1) {
          const at = parsed[ids[i]];
          if (typeof at === 'number' && at > 0) out[ids[i]] = at;
        }
      } catch (error) {
        // a refused or unreadable document is an empty queue, never a crash
      }
      return out;
    }

    /** Persist one queue snapshot; a refused write leaves the in-memory queue authoritative. */
    function writeLater(map) {
      try {
        if (typeof localStorage === 'undefined') return;
        localStorage.setItem(LATER_KEY, JSON.stringify(map));
      } catch (error) {
        // private mode or a full quota: the queue stays page-local
      }
    }

    /** Whether two queue snapshots hold the same identities at the same deferral times. */
    function sameLater(left, right) {
      const ids = Object.keys(left);
      if (ids.length !== Object.keys(right).length) return false;
      for (let i = 0; i < ids.length; i += 1) {
        if (right[ids[i]] !== left[ids[i]]) return false;
      }
      return true;
    }

    /**
     * The deferred queue shared by the inbox panel and the composer-row control.
     * Both seats register under one `apply`, so the instance is the page's single
     * truth: a mark made in the composer shows up in the panel without either side
     * knowing about the other. `get()` keeps object identity between changes, so a
     * React subscriber re-renders only on an actual queue change.
     * @returns the queue surface both seats hold.
     */
    function createLaterStore() {
      let value = readLater();
      const listeners = new Set();
      const publish = (next) => {
        value = next;
        writeLater(next);
        listeners.forEach((listener) => {
          listener();
        });
      };
      return {
        subscribe(listener) {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        get() {
          return value;
        },
        /** Defer one Session; a Session already deferred keeps its original moment. */
        mark(id) {
          const key = String(id);
          if (value[key] !== undefined) return;
          const next = Object.assign({}, value);
          next[key] = Date.now();
          publish(next);
        },
        /** Take one Session out of the queue, whether it was handled or deferred by mistake. */
        clear(id) {
          const key = String(id);
          if (value[key] === undefined) return;
          const next = Object.assign({}, value);
          delete next[key];
          publish(next);
        },
        /**
         * Forget identities a ready catalog no longer lists, so deleted Sessions
         * do not accumulate. A catalog that is absent or still loading is left
         * alone: its silence is not evidence of deletion.
         */
        prune(byId) {
          if (byId === undefined || byId === null) return;
          const ids = Object.keys(value);
          let next;
          for (let i = 0; i < ids.length; i += 1) {
            if (Object.prototype.hasOwnProperty.call(byId, ids[i]) === true) continue;
            if (next === undefined) next = Object.assign({}, value);
            delete next[ids[i]];
          }
          if (next !== undefined) publish(next);
        },
        /** Adopt another tab's write to the same document. */
        reload() {
          const next = readLater();
          if (sameLater(value, next) === true) return;
          value = next;
          listeners.forEach((listener) => {
            listener();
          });
        },
      };
    }

    /**
     * Subscribe one component to the deferred queue.
     * @param store - the queue both seats share.
     * @returns the current queue map, re-rendering the caller on every change.
     */
    function useLater(store) {
      const pair = React.useState(() => store.get());
      const setValue = pair[1];
      React.useEffect(() => {
        const sync = () => setValue(store.get());
        const off = store.subscribe(sync);
        // A mark landing between the render and this effect must not be missed.
        sync();
        return off;
      }, [store]);
      return pair[0];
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
     * The four attention states in the order the user acts on them: something
     * asking a question, then a turn that finished unread, then what the user put
     * off, and last a turn still in flight — which asks nothing of them at all.
     * Each entry is a group key `buildGroups` returns, the row state that group
     * holds, and whether it still asks something of the user.
     *
     * This is the only place the two are paired, and the only place their order is
     * decided: the panel renders its groups in it, the count takes the first
     * non-empty one as the type it shows, and `buildGroups` files each row by it.
     * Nothing else may restate a precedence.
     */
    const TYPE_ORDER = [
      ['waiting', 'wait', true],
      ['unread', 'unread', true],
      ['later', 'later', true],
      ['running', 'run', false],
    ];

    /** The group a row state files under, read off `TYPE_ORDER` rather than restated. */
    const GROUP_OF_STATE = new Map(TYPE_ORDER.map(([group, state]) => [state, group]));

    /**
     * The class one count wears for the type it is showing: the base name plus the
     * row state with its first letter up. The stylesheet spells out the same
     * convention where it declares the three variants, and that pair is what keeps
     * the script from needing a second list of states.
     */
    function countClassOf(state) {
      return 'dshSessionInbox_dockCount' + state.charAt(0).toUpperCase() + state.slice(1);
    }

    /**
     * Everything one catalog moment has to say about the count, in one voice.
     *
     * The number is the actionable backlog — what the user still has to answer,
     * read, or pick back up. A turn in flight asks nothing of them, so it never
     * enters the number and never becomes the count's type: it is reported, not
     * counted. One cap covers every figure, so the number drawn on the button and
     * the number spoken with it are always the same scale.
     * @param groups - the four groups `buildGroups` returns.
     * @param t - the bound dictionary of this seat's namespace.
     * @returns `state`, the type the count wears, or null when nothing is
     *   actionable and there is no count at all; `count`, the figure it draws,
     *   null on that same condition; `hint`, the panel's own head line; and
     *   `sentence`, the words the button is named with, or null when there is
     *   nothing at all to report.
     */
    function countSentence(groups, t) {
      const stated = TYPE_ORDER.map(([group, state, actionable]) => ({
        group: group,
        state: state,
        actionable: actionable === true,
        size: groups[group].length,
      }));
      const backlog = stated.filter((entry) => entry.actionable === true);
      const flight = stated.filter((entry) => entry.actionable === false);
      const shown = stated.filter((entry) => entry.size > 0);
      const capped = (value) => (value > 99 ? '99+' : String(value));
      const describe = (entry) => capped(entry.size) + ' ' + t(entry.group);
      const pending = backlog.reduce((sum, entry) => sum + entry.size, 0);
      const dominant = backlog.find((entry) => entry.size > 0);
      const running = flight.find((entry) => entry.size > 0);
      const count = capped(pending);
      const head = pending > 0 ? count + ' ' + t('pending') : t('none');
      const owed = dominant !== undefined;
      return {
        state: owed ? dominant.state : null,
        count: owed ? count : null,
        // The panel's head stops at the running tail: the group headings right
        // below it already count every other type.
        hint: running === undefined ? head : head + ', ' + describe(running),
        // The button lists them all, and drops the "nothing pending" head when
        // running is all there is, because a zero is no news.
        sentence: shown.length === 0 ? null : (pending > 0 ? [head] : []).concat(shown.map(describe)).join(', '),
      };
    }

    /**
     * Split the session catalog into the attention groups this dock shows.
     *
     * Precedence is deliberate: a deferred Session that is asking something right
     * now, finished unread, or running again belongs to that group instead, so one
     * Session is never listed twice and nothing actionable hides inside the
     * deferral bucket. The deferral therefore only has to surface the rows that
     * would otherwise stay hidden — which is exactly the Session a user read and
     * has not handled yet.
     * @param later - deferred queue map; absent entries simply never defer.
     */
    function buildGroups(sessions, status, later) {
      const buckets = {};
      for (let i = 0; i < TYPE_ORDER.length; i += 1) buckets[TYPE_ORDER[i][0]] = [];
      const ids = sessions === undefined || sessions === null ? undefined : sessions.ids;
      const byId = sessions === undefined || sessions === null ? undefined : sessions.byId;
      if (Array.isArray(ids) && byId !== undefined && byId !== null) {
        for (let i = 0; i < ids.length; i += 1) {
          const id = ids[i];
          const summary = byId[id];
          if (summary === undefined || summary === null) continue;
          if (summary.blank === true) continue;
          if (summary.origin === 'subagent') continue;
          const state = statusOf(status, id);
          const pending = state === undefined ? undefined : state.pendingInteraction;
          const isPending = pending !== undefined && pending !== null;
          const isUnread = state !== undefined && state.completionUnread === true;
          const isRunning = state !== undefined && typeof state.running === 'boolean'
            ? state.running === true
            : summary.running === true;
          const deferredAt = later === undefined || later === null ? undefined : later[id];
          const isDeferred = typeof deferredAt === 'number' && deferredAt > 0;
          const row = {
            id: id,
            title: rowTitle(summary),
            where: baseName(summary.cwd),
            at: typeof summary.updatedAt === 'number' ? summary.updatedAt : 0,
            laterAt: isDeferred === true ? deferredAt : 0,
            main: isMainView(summary),
            pendingKind: isPending && typeof pending.kind === 'string' ? pending.kind : '',
            detail: isPending ? pendingDetail(pending) : '',
            state: isPending ? 'wait' : isUnread ? 'unread' : isRunning ? 'run' : isDeferred === true ? 'later' : 'idle',
          };
          const bucket = buckets[GROUP_OF_STATE.get(row.state)];
          if (bucket !== undefined) bucket.push(row);
        }
      }
      const newest = function (left, right) { return right.at - left.at; };
      buckets.waiting.sort(newest);
      buckets.unread.sort(newest);
      buckets.running.sort(newest);
      // Deferrals read as a queue of their own: the most recently deferred first,
      // rather than by whenever the Session itself last changed.
      buckets.later.sort(function (left, right) { return right.laterAt - left.laterAt; });
      return { waiting: buckets.waiting, later: buckets.later, unread: buckets.unread, running: buckets.running };
    }

    return {
      inject: ['slots', 'timer', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, 'zh', ZH), 'session-inbox: locale zh');
        ctx.effect(() => ctx.locale.register(NS, 'en', EN), 'session-inbox: locale en');
        const t = ctx.locale.bind(NS);

        /**
         * The page's single deferred queue, shared by both seats registered below.
         * Owned here rather than by a component so the composer control and the
         * panel observe the same instance.
         */
        const laterStore = createLaterStore();

        /**
         * The dock's rules live in one sheet inserted at the document, not in a
         * React child of the dock: the composer control renders in another tree and
         * must be styled just as well.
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

        /** Another tab writing the same document replaces this page's queue. */
        ctx.effect(() => {
          if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return () => {};
          const onStorage = (event) => {
            if (event.key === null || event.key === LATER_KEY) laterStore.reload();
          };
          window.addEventListener('storage', onStorage);
          return () => {
            window.removeEventListener('storage', onStorage);
          };
        }, 'session-inbox: deferred queue across tabs');

        /** Drag bookkeeping for the single dock instance; null while not dragging. */
        let drag = null;

        /**
         * Open one Session in the main view. Opening is also the deferred queue's
         * exit, matching the runtime's own completion-unread rule: the Session
         * becoming the main view clears it. This handles the one case that rule
         * cannot see — the Session is already the on-screen one, so no main-view
         * change follows the click.
         */
        const openSession = (sessionId) => {
          laterStore.clear(sessionId);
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
         * something waits on the user, a spinner while a turn runs, green when a
         * turn finished unread. A deferral is neither finished nor in flight, so it
         * wears the primitive's hollow pending step. Everything below is only for a
         * composition whose artwork module lacks the primitive, and it repeats the
         * shipped drawing rather than inventing a second look: the same colours and
         * shapes, and `SpinnerGlyph` keeps the motion too.
         */
        const ROW_MARK = {
          wait: { state: 'warning', appearance: 'dot' },
          unread: { state: 'done', appearance: 'dot' },
          run: { state: 'ongoing', appearance: 'dot' },
          later: { state: 'idle', appearance: 'step' },
        };

        /**
         * The running mark's own spinner. The primitive's ongoing state is the one
         * mark that is not a dot, and motion is most of what says so: a solid disc in
         * its place would read as "deferred", which the row already has a mark for.
         * So this repeats the shipped drawing — the same 24-unit ring, 2-unit stroke
         * and 1.5s period, at the same 14px edge — the way `ClockGlyph` repeats the
         * shipped clock.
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
            const fallback = props.state === 'wait' ? 'dshSessionInbox_markWait'
              : props.state === 'unread' ? 'dshSessionInbox_markUnread'
                : props.state === 'later' ? 'dshSessionInbox_markLater' : 'dshSessionInbox_markOther';
            glyph = React.createElement('span', { className: 'dshSessionInbox_mark ' + fallback, 'aria-hidden': 'true' });
          }
          // The slot is what the row's flex line measures: the spinner's 14px and the
          // dots' 10px both leave the title on one column.
          return React.createElement('span', { className: 'dshSessionInbox_markSlot' }, glyph);
        }

        /**
         * The defer control's clock. The shipped `IconClockOutlineRegular` is the
         * artwork the composer row's own controls draw, so stroke and proportions
         * match them by construction; the inline copy below repeats that same
         * 16-unit, 1px-stroke drawing for a composition that lacks the export.
         */
        function ClockGlyph(props) {
          const size = typeof props.size === 'number' ? props.size : 14;
          const ShippedClock = primitive('IconClockOutlineRegular');
          if (ShippedClock !== undefined) return React.createElement(ShippedClock, { size: size });
          return React.createElement('svg', {
            width: size,
            height: size,
            viewBox: '0 0 16 16',
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: 1,
            'aria-hidden': 'true',
            focusable: 'false',
          }, [
            React.createElement('path', {
              key: 'face',
              d: 'M8 14.5C11.5899 14.5 14.5 11.5899 14.5 8C14.5 4.41015 11.5899 1.5 8 1.5C4.41015 1.5 1.5 4.41015 1.5 8C1.5 11.5899 4.41015 14.5 8 14.5Z',
            }),
            React.createElement('path', { key: 'hands', d: 'M8 4V8.5L11.25 10.25' }),
          ]);
        }

        /**
         * The composer-row seat: the only way into the deferred queue, because
         * the decision it records ("read it, no time to handle it yet") is made
         * while the Session is on screen — and by then the inbox row is gone. It
         * leads the tool row's right group, so it sits where the eye already is
         * once the last message has been read, without joining the controls that
         * decide how the next message is sent. Blank and subagent Sessions render
         * nothing: the inbox filters both out, so deferring one would create a
         * queue entry nobody can see.
         *
         * The owner hands this seat no control props (`renderSlot(key, {})`), so
         * the Session comes from the slot's own standard `sessionId`.
         */
        function LaterComposerAction(props) {
          const later = useLater(props.later);
          const summary = props.useSessions((state) => state.byId[props.sessionId]);
          if (summary === undefined || summary === null) return null;
          if (summary.blank === true) return null;
          if (summary.origin === 'subagent') return null;
          const deferred = later[props.sessionId] !== undefined;
          const label = props.t(deferred === true ? 'laterRemove' : 'laterAdd');
          const ShippedTooltip = primitive('Tooltip');
          const button = React.createElement('button', Object.assign({
            type: 'button',
            className: 'dshSessionInbox_laterBtn' + (deferred === true ? ' dshSessionInbox_laterBtnOn' : ''),
            'aria-label': label,
            'aria-pressed': deferred === true ? 'true' : 'false',
            onClick: function () {
              if (deferred === true) props.later.clear(props.sessionId);
              else props.later.mark(props.sessionId);
            },
          }, ShippedTooltip === undefined ? { title: label } : {}), React.createElement(ClockGlyph, { size: 14 }));
          // The shipped bubble is what the controls beside this one use — the same
          // upward side and delay, no portal, because the composer card does not
          // clip. The native title above only stands in when that primitive is
          // unavailable.
          if (ShippedTooltip === undefined) return button;
          return React.createElement(ShippedTooltip, {
            label: label,
            side: 'top',
            delayMs: 500,
          }, button);
        }

        function InboxRow(props) {
          const row = props.row;
          const meta = [row.state === 'wait'
            ? waitWord(props.t, row.pendingKind)
            : props.t(row.state === 'unread' ? 'unread' : row.state === 'later' ? 'later' : 'running')];
          if (row.where !== '') meta.push(row.where);
          const time = relTime(row.at, props.now, props.t);
          if (time !== '') meta.push(time);
          return React.createElement('div', {
            className: 'dshSessionInbox_row',
            role: 'button',
            tabIndex: 0,
            title: row.title,
            onClick: function () { props.onOpen(row.id); },
            onKeyDown: function (event) {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                props.onOpen(row.id);
              }
            },
          }, [
            React.createElement(RowMark, { key: 'mark', state: row.state }),
            React.createElement('span', { key: 'text', className: 'dshSessionInbox_main' }, [
              React.createElement('span', { key: 'title', className: 'dshSessionInbox_title' }, row.title),
              React.createElement('span', { key: 'meta', className: 'dshSessionInbox_meta' }, meta.join(' · ')),
            ]),
          ]);
        }

        function InboxDock(props) {
          const sessions = props.useSessions((state) => state);
          const status = props.useSessionStatus((state) => state);
          const later = useLater(props.later);
          /** Last observed main-view occupants; null until the first one seeds the baseline. */
          const mainSeen = React.useRef(null);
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

          /**
           * Forget deferrals for Sessions a ready catalog no longer lists. A
           * catalog that has not answered yet is left alone, because absence there
           * means "not loaded" rather than "deleted".
           */
          React.useEffect(() => {
            if (sessions.phase !== 'ready') return;
            props.later.prune(sessions.byId);
          }, [sessions, props.later]);

          /**
           * The queue's one removal rule, copied from the runtime's completion-unread
           * handling: entering a Session in the main view takes it out of the queue,
           * whichever surface opened it — the sidebar, this panel, a notification, a
           * restored Session.
           *
           * Two edges need care. The first main-view observation after a page load
           * only seeds the baseline, so a reload never dequeues the Session it
           * restored (unlike the runtime's flag, this queue survives a reload on
           * purpose). A snapshot with no main view at all — an archive or a close in
           * flight — keeps the previous observation instead of clearing anything.
           */
          React.useEffect(() => {
            const mainNow = [];
            for (let i = 0; i < sessions.ids.length; i += 1) {
              const id = sessions.ids[i];
              const summary = sessions.byId[id];
              if (summary === undefined || summary === null) continue;
              if ((summary.retainedBy.mainView ?? 0) > 0) mainNow.push(id);
            }
            if (mainNow.length === 0) return;
            const previous = mainSeen.current;
            mainSeen.current = mainNow;
            if (previous === null) return;
            for (let i = 0; i < mainNow.length; i += 1) {
              if (previous.indexOf(mainNow[i]) === -1) props.later.clear(mainNow[i]);
            }
          }, [sessions, props.later]);

          const groups = buildGroups(sessions, status, later);
          const now = Date.now();
          const said = countSentence(groups, t);
          /** What the button is called: the inbox, plus what is in it when there is anything. */
          const name = said.sentence === null ? t('title') : t('title') + ', ' + said.sentence;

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
            collect(groups.waiting, 'wait');
            collect(groups.unread, 'unread');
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
            for (let i = 0; i < groups.running.length; i += 1) {
              runningNow.add(String(groups.running[i].id));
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

          const fabChildren = [React.createElement(TrayGlyph, { key: 'glyph', size: 20 })];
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
              })
            ))),
          ]);

          // Groups read in the order the user acts on them — the very order the
          // count reads to decide which type it is showing.
          const bodyChildren = [];
          for (let i = 0; i < TYPE_ORDER.length; i += 1) {
            const rows = groups[TYPE_ORDER[i][0]];
            if (rows.length > 0) bodyChildren.push(renderGroup(TYPE_ORDER[i][0], t(TYPE_ORDER[i][0]), rows));
          }
          if (bodyChildren.length === 0) {
            bodyChildren.push(React.createElement('div', {
              key: 'empty',
              className: 'dshSessionInbox_empty',
            }, t('empty')));
          }

          // The stylesheet rides the document head (installed by `apply`), so the
          // composer seat renders styled as well.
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

        ctx.effect(() => ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: DOCK_ID,
          order: 100,
          label: () => t('title'),
          inject: () => ({ later: laterStore }),
        }, InboxDock)), 'session-inbox: overlay entry');

        // The composer-row seat the queue is filled from: the tool row's right
        // group, ahead of the model selector. It takes the slot's default order,
        // which puts it at that group's leading edge; only the slot's own
        // Session-scoped standard props are needed.
        ctx.effect(() => ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
          name: 'conversation.input.right',
          id: LATER_ID,
          locale: NS,
          inject: () => ({ later: laterStore }),
        }, LaterComposerAction)), 'session-inbox: composer entry');
      },
    };
  },
});
