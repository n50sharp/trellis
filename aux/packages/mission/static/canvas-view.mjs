// R51 (v0.10.9): the live, read-only view of a pane open on a minion. The page asks the main machine for one small
// picture of the pane about every 1.5 s and shows it. Mind the load: it asks only while the view is on screen (the tab is
// visible and a slot is showing it), and never has two requests in flight for one view.
export const SHOT_EVERY_MS = 2000;

/** Plain words for why a picture could not be had. */
export function shotProblem(err, name) {
  const code = err?.code || "";
  const who = name || "That machine";
  if (code === "E_OFFLINE") return `${who} is offline. This view comes back when it does.`;
  if (code === "E_NOT_FOUND") return "That app has been closed on the machine.";
  if (code === "E_UNAVAILABLE" && /first picture/.test(err?.message || "")) return "Waiting for the first picture of this tab.";
  if (code === "E_UNAVAILABLE") return `${who} has no browser to show.`;
  return "Can't see this app right now. Trying again.";
}

/**
 * One slot's view. img/note: elements. fetchFrame(node, paneId) -> Promise<string data URL>, rejects with {code}.
 * every/stopEvery: setInterval/clearInterval (injected for tests). visible(): false while the tab is hidden.
 * isOffline(node) -> name when the machine is known to be offline (says so at once, asks nothing).
 */
export function createShotView({ img, note, fetchFrame, every, stopEvery, visible = () => true, ms = SHOT_EVERY_MS, nameOf = () => "", isOffline = () => false }) {
  let target = null; // {node, pane}
  let timer = null;
  let inflight = -1; // the seq of the request in flight: one per shown pane
  let seq = 0;

  const say = (text) => {
    if (!note) return;
    note.textContent = text;
    note.hidden = !text;
  };
  const clearTimer = () => {
    if (timer !== null) stopEvery?.(timer);
    timer = null;
  };

  async function tick() {
    if (!target || inflight === seq || !visible()) return;
    const { node, pane } = target;
    if (isOffline(node)) return say(shotProblem({ code: "E_OFFLINE" }, nameOf(node)));
    const mine = seq;
    inflight = mine;
    try {
      const url = await fetchFrame(node, pane);
      if (mine !== seq) return;
      if (img) {
        img.src = url;
        img.hidden = false;
      }
      say("");
    } catch (err) {
      if (mine === seq) say(shotProblem(err, nameOf(node)));
    } finally {
      if (inflight === mine) inflight = -1;
    }
  }

  function arm() {
    clearTimer();
    if (!target || !visible() || !every) return;
    timer = every(() => void tick(), ms);
    timer?.unref?.();
  }

  return {
    /** Shows the pane `pane` of machine `node`: asks at once, then keeps asking while visible. */
    start(node, pane) {
      if (target && target.node === node && target.pane === pane) return;
      seq++;
      target = { node, pane };
      if (img) {
        img.removeAttribute?.("src");
        img.hidden = true;
      }
      say("");
      arm();
      void tick();
    },
    stop() {
      seq++;
      target = null;
      clearTimer();
      if (img) {
        img.removeAttribute?.("src");
        img.hidden = true;
      }
      say("");
    },
    /** The tab was hidden or shown again. */
    visibilityChanged() {
      if (!visible()) return clearTimer();
      arm();
      void tick();
    },
    get active() { return target !== null; },
    get polling() { return timer !== null; },
  };
}
