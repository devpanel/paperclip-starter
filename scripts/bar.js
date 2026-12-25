'use strict';
// The bar above Paperclip for somebody who came from StackRun: the minutes left and the way back. enter.js serves this
// file to the browser and front.js puts it into Paperclip's pages.
(() => {
  // Not again inside a frame.
  if (window.top !== window) return;

  const EVERY = 20000;
  // After a look that failed, look again soon. The app has stopped when nothing has answered for GONE: longer than a
  // restart of its front, and with EVERY still under a minute.
  const AGAIN = 5000;
  const GONE = 20000;
  // How long one look may take. Chosen, not measured: the front answers the look itself, so only an app that is
  // stopped or cut off takes this long, and three such looks in a row still end within a minute of the stop.
  const WAIT = 8000;
  // When the minutes change colour and say what happens then. Chosen: time enough to finish what one is writing before
  // the pause, and short enough that the warning is not there for much of the hour.
  const SOON = 300000;

  // Room for the bar. Paperclip is not ours to change, so this names what it pins to the top or sizes to the window.
  // The body keeps scrolling the document, which Paperclip's phone pages count on. No transform anywhere: its menus
  // would open in the wrong place.
  const room = `
:root {
  --sr-bar: calc(36px + env(safe-area-inset-top, 0px));
  /* The notch is above the bar now, not above Paperclip. */
  --sz-safe-top: 0px !important;
  --sz-100dvh: calc(100dvh - var(--sr-bar)) !important;
  --sz-calc-3: min(840px, calc(100dvh - 2rem - var(--sr-bar))) !important;
  --sz-calc-16: min(calc(100dvh - 2rem - var(--sr-bar)), 46rem) !important;
  --sz-calc-18: calc(100dvh - 2rem - var(--sr-bar)) !important;
  --sz-calc-20: min(calc(100dvh - 2rem - var(--sr-bar)), 42rem) !important;
  /* Where a dialog starts on a phone, the full one for a new task, and the lost-connection note. */
  --sz-calc-26: calc(var(--sr-bar) + 1rem) !important;
  --new-issue-dialog-top-gap: calc(var(--sr-bar) + 1rem) !important;
  --connection-banner-top: calc(var(--sr-bar) + .5rem) !important;
}
html body { box-sizing: border-box; padding-top: var(--sr-bar) !important; }
.h-dvh, .h-screen, .h-svh { height: calc(100dvh - var(--sr-bar)) !important; }
.min-h-dvh, .min-h-screen, .min-h-svh, .md\\:min-h-screen { min-height: calc(100dvh - var(--sr-bar)) !important; }
.max-h-dvh, .max-h-screen { max-height: calc(100dvh - var(--sr-bar)) !important; }
.max-h-\\[calc\\(100vh-2rem\\)\\] { max-height: calc(100dvh - 2rem - var(--sr-bar)) !important; }
/* The phone: the header that stays while the page scrolls, empty pages, and the chat that fills the window. */
.paperclip-app-shell[data-mobile=true] .app-breadcrumb { top: var(--sr-bar) !important; }
/* In the chat the shell itself starts below the bar, and its header must not move down a second time. */
.paperclip-app-shell[data-mobile=true]:has([data-task-chat-shell]) .app-breadcrumb { top: 0 !important; }
/* The phone's full-window pickers, such as the project of a new task. Paperclip's own width for them. */
@media (width <= 40rem) {
  html [data-mobile-entity-picker] {
    top: calc(var(--sr-bar) + 1rem) !important;
    height: calc(var(--mobile-entity-picker-visual-viewport-height) - var(--sr-bar) - 1rem - max(1rem, env(safe-area-inset-bottom))) !important;
  }
}
.paperclip-app-shell[data-mobile=true] .app-content-column:has(.empty-state, .empty-state-page) { min-height: calc(100dvh - var(--sr-bar)) !important; }
.paperclip-app-shell:is([data-mobile=true], [data-keyboard-open=true]):has([data-task-chat-shell]),
.paperclip-app-shell[data-keyboard-open=true]:has([data-classic-task-shell]) {
  top: var(--sr-bar) !important; height: calc(var(--mobile-chat-viewport-height) - var(--sr-bar)) !important;
}
/* Whatever is pinned to the window's top: the phone's side menu, side panels, covers of dialogs. */
.fixed.inset-0, .fixed.inset-y-0, .fixed.top-0 { top: var(--sr-bar) !important; }
.fixed.top-0.h-full { height: calc(100% - var(--sr-bar)) !important; }
/* A dialog that fills the window. */
[data-slot=dialog-content].inset-0, [data-slot=sheet-content].inset-0 {
  top: var(--sr-bar) !important; height: calc(100dvh - var(--sr-bar)) !important; max-height: calc(100dvh - var(--sr-bar)) !important;
}
/* A dialog in the middle of a wide window. One that Paperclip has placed itself, for the keyboard, is left there. */
@media (min-width: 768px) {
  [data-slot=dialog-content]:not(.inset-0):not([style*="top:"]), [data-slot=alert-dialog-content]:not(.inset-0), .fixed.top-1\\/2 {
    top: calc(50% + var(--sr-bar) / 2) !important;
  }
}`;

  // A quiet dark strip; one warning colour. Nothing moves.
  const look = `
div { position: fixed; top: 0; left: 0; right: 0; z-index: 2147483647; box-sizing: border-box;
  height: calc(36px + env(safe-area-inset-top, 0px)); padding: env(safe-area-inset-top, 0px) 12px 0;
  display: flex; align-items: center; gap: 12px; white-space: nowrap; overflow: hidden;
  background: #1c2430; color: #e8ecf2; font: 13px/1.2 system-ui, sans-serif; }
span { font-variant-numeric: tabular-nums; }
.soon { color: #ffb84d; font-weight: 600; }
a { margin-left: auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; padding: 4px; color: inherit; text-decoration: underline; }
a:focus-visible { outline: 2px solid #8ab4ff; outline-offset: -2px; }
[hidden] { display: none; }`;

  // Style sheets made here are not stopped by a content security policy that forbids inline styles.
  const sheet = (text) => {
    const made = new CSSStyleSheet();
    made.replaceSync(text);
    return made;
  };
  const make = (tag, attributes) => {
    const node = document.createElement(tag);
    for (const name in attributes) node.setAttribute(name, attributes[name]);
    return node;
  };

  // In its own shadow tree, so that neither styles the other, and before the body: first for the keyboard, and still
  // usable while a dialog of Paperclip's has switched the body off.
  const host = make('stackrun-bar');
  const shadow = host.attachShadow({ mode: 'open' });
  const strip = make('div', { role: 'region', 'aria-label': 'StackRun trial' });
  // A timer is not read out by itself.
  const time = make('span', { role: 'timer' });
  const link = make('a');
  time.hidden = true;
  link.hidden = true;
  strip.append(time, link);
  shadow.adoptedStyleSheets = [sheet(look)];
  shadow.append(strip);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet(room)];
  document.documentElement.insertBefore(host, document.body);

  // The end by this browser's steady clock, from the seconds the app says are left: the visitor's clock plays no part.
  let end = null;
  let page = null;
  let signedIn = null;
  let failures = 0;
  let failedAt = 0;
  let looking = false;
  let next;
  let tick;
  let gone = false;

  const leave = () => {
    gone = true;
    clearTimeout(next);
    clearTimeout(tick);
    location.replace(page);
  };
  const show = () => {
    clearTimeout(tick);
    if (gone || end === null) return;
    const left = end - performance.now();
    if (left <= 0) return leave();
    // Whose time it is comes from Paperclip a moment later, or never: the way back does not wait for it.
    time.hidden = !signedIn;
    const soon = left <= SOON;
    time.textContent = `Trial: ${Math.ceil(left / 60000)} min left${soon ? ', then it pauses' : ''}`;
    time.className = soon ? 'soon' : '';
    link.textContent = signedIn === false ? 'Started this on StackRun? Open it from there' : 'Back to StackRun';
    link.href = page;
    link.hidden = false;
    // Again when the number changes.
    tick = setTimeout(show, left % 60000 || 60000);
  };

  const ask = (url) => fetch(url, { cache: 'no-store', credentials: 'same-origin', signal: AbortSignal.timeout(WAIT) });
  async function check() {
    if (looking || gone) return;
    looking = true;
    clearTimeout(next);
    try {
      // A paused or deleted app answers with another page, or not at all.
      const state = await (await ask('/_stackrun/state')).json();
      if (!Number.isFinite(state.left)) throw new Error('not the front');
      failures = 0;
      page = state.page;
      end = performance.now() + state.left * 1000;
      if (state.left > 0) {
        show();
        // Paperclip's own word on who is here. When it says neither, the last answer stays.
        try {
          const session = await ask('/api/auth/get-session');
          if (session.ok) signedIn = Boolean((await session.json())?.user);
          else if (session.status === 401) signedIn = false;
        } catch { /* asked again next time */ }
      }
    } catch {
      // Without a connection of one's own, going away would only reach the browser's error page.
      if (navigator.onLine !== false) {
        if (!failures) failedAt = performance.now();
        failures += 1;
        if (page && failures > 2 && performance.now() - failedAt >= GONE) leave();
      }
    }
    looking = false;
    if (gone) return;
    show();
    if (!gone) next = setTimeout(check, failures ? AGAIN : EVERY);
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') check();
  });
  check();
})();
