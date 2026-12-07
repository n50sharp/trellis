// v1.0.12 (card t_13f3b8df item 4): one way to stop a running exploring session from anywhere: the owner's Stop in Watch/Learn, the
// owner's "/stop" or "stop" in Agent Chat. Before, a stop ended only the data-call capture or the agent turn, and Kheira went on with
// its feature pass, the test runs (which click) and the review, then posted "finished ... saved".
// Design taken from Hermes agent/estop.py (engage / is_engaged / paused_reply): one sticky stop that every later phase looks at,
// and one plain reply. Here it is in memory and per session, keyed by every id the owner's stop can name (the chat's session id,
// the exploring session id, the pane id), so whoever calls stopExploring needs no other wiring.

const stops = new Map<string, Set<() => void>>();

/** Registers `fn` under each key (empty keys are skipped) until the returned function is called. */
export function onExploreStop(keys: readonly (string | undefined)[], fn: () => void): () => void {
  const used = [...new Set(keys.map((k) => k?.trim() ?? "").filter((k) => k !== ""))];
  for (const k of used) {
    const set = stops.get(k) ?? new Set();
    set.add(fn);
    stops.set(k, set);
  }
  return () => {
    for (const k of used) {
      const set = stops.get(k);
      set?.delete(fn);
      if (set && set.size === 0) stops.delete(k);
    }
  };
}

/** Stops every exploring session registered under `key` (a chat session id, an exploring session id or a pane id). True when one was running. */
export function stopExploring(key: unknown): boolean {
  if (typeof key !== "string" || key.trim() === "") return false;
  const set = stops.get(key.trim());
  if (!set || set.size === 0) return false;
  for (const fn of [...set]) {
    try {
      fn();
    } catch {
      // one listener's fault never keeps the others from stopping
    }
  }
  return true;
}

/** Is an exploring session registered under `key` right now? (a bare "stop" in chat can be routed to stopExploring when true) */
export function isExploring(key: unknown): boolean {
  return typeof key === "string" && (stops.get(key.trim())?.size ?? 0) > 0;
}
