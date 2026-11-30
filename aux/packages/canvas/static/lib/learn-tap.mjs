// "Watch me" tap (R72). While the owner records a skill (the Operation page told this canvas the session id), every batch of
// the owner's input is shown to the learn service BEFORE it is delivered to the app, so the element under a click is looked
// up on the page as the owner saw it. Never blocks input for long: a failing or slow recorder only shows a note.

/** Event types a recording uses; moves and key-ups carry nothing a replay needs. */
export const LEARN_EVENT_TYPES = new Set(["down", "tap", "wheel", "key_down", "text"]);

/** @param {unknown} events */
export function learnEvents(events) {
  return Array.isArray(events) ? events.filter((e) => e && LEARN_EVENT_TYPES.has(e.type)) : [];
}

/**
 * @param {{ fetch: typeof fetch, onProblem?: (msg: string) => void, timeoutMs?: number, base?: string }} o
 */
export function createLearnTap(o) {
  const doFetch = o.fetch;
  const base = o.base ?? "/mission/api/learn";
  const timeoutMs = o.timeoutMs ?? 4000;
  let session = "";
  let chain = Promise.resolve();
  let lastProblemAt = 0;

  function problem(msg) {
    const now = Date.now();
    if (now - lastProblemAt < 1000) return;
    lastProblemAt = now;
    o.onProblem?.(msg);
  }

  async function send(events) {
    const sid = session;
    if (!sid) return;
    const ctl = typeof AbortController === "function" ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : null;
    try {
      const res = await doFetch(`${base}/${encodeURIComponent(sid)}/events`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ events }),
        ...(ctl ? { signal: ctl.signal } : {}),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        problem(`Not recorded: ${data?.error?.message || `HTTP ${res.status}`}`);
      }
    } catch (err) {
      problem(`Not recorded: ${err?.name === "AbortError" ? "the recorder did not answer" : err?.message || "network error"}`);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  return {
    set(id) {
      session = typeof id === "string" ? id : "";
    },
    active() {
      return session !== "";
    },
    /** Resolves when the recorder has looked at the batch (in order with the earlier ones). Resolves at once when not recording. */
    tap(events) {
      const list = learnEvents(events);
      if (!session || list.length === 0) return chain;
      chain = chain.then(() => send(list));
      return chain;
    },
  };
}
