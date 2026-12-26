'use strict';
// Leads the page back to StackRun by itself when the hour is over, or the app has stopped, for an app that was entered
// from there. Nothing is shown in Paperclip: it is open beside StackRun's page, which has the clock. enter.js serves
// this file to the browser and front.js puts it into the pages.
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

  let page = null;
  // The end by this browser's steady clock, from the seconds the app says are left: the visitor's clock plays no part.
  let failures = 0;
  let failedAt = 0;
  let looking = false;
  let next;
  let end;
  let gone = false;
  const leave = () => {
    gone = true;
    clearTimeout(next);
    clearTimeout(end);
    location.replace(page);
  };

  async function check() {
    if (looking || gone) return;
    looking = true;
    clearTimeout(next);
    try {
      // A paused or deleted app answers with another page, or not at all.
      const state = await (await fetch('/_stackrun/state', { cache: 'no-store', signal: AbortSignal.timeout(WAIT) })).json();
      if (!Number.isFinite(state.left)) throw new Error('not the front');
      failures = 0;
      page = state.page;
      clearTimeout(end);
      if (state.left <= 0) return leave();
      end = setTimeout(leave, state.left * 1000);
    } catch {
      // Without a connection of one's own, going away would only reach the browser's error page.
      if (navigator.onLine !== false) {
        if (!failures) failedAt = performance.now();
        failures += 1;
        if (page && failures > 2 && performance.now() - failedAt >= GONE) leave();
      }
    }
    looking = false;
    if (!gone) next = setTimeout(check, failures ? AGAIN : EVERY);
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') check();
  });
  check();
})();
