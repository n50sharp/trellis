// D66 (v0.11.7): budget guard. A canvas that nobody can see (tab in the background, or its card minimized so the iframe
// is display:none and 0x0) must not hold one of the browser's 6 connections to the site with a never-ending stream.

/** True when this canvas can be seen: page visible and the frame has a size. */
export function isViewable(win, doc) {
  if (doc?.visibilityState === "hidden") return false;
  if (typeof win?.innerWidth === "number" && typeof win?.innerHeight === "number" && win.innerWidth === 0 && win.innerHeight === 0) return false;
  return true;
}

/**
 * Calls pause() when the canvas stops being viewable and resume() when it is viewable again. check() re-reads the state
 * (wire it to visibilitychange and resize). Returns the current answer.
 */
export function createViewGate(win, doc, { pause, resume }) {
  let paused = false;
  return {
    check() {
      const viewable = isViewable(win, doc);
      if (!viewable && !paused) {
        paused = true;
        pause();
      } else if (viewable && paused) {
        paused = false;
        resume();
      }
      return viewable;
    },
    isPaused: () => paused,
  };
}
