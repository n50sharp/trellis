// D66 (v0.11.7): a browser allows 6 HTTP/1.1 connections per host (the tailnet https front is HTTP/1.1).
// Long-lived (never-ending) requests on the Operation page: the one page stream (/mission/api/stream),
// plus at most one held canvas stream per canvas that is on screen. Every other call needs a free connection.
// Chosen: canvas panes keep a held stream (a short poll would lose the live picture); a minion-only pane already
// uses the short-poll picture (R51), which holds nothing. Hidden or minimized canvases pause their stream.

export const BROWSER_CONNECTIONS = 6;
export const NORMAL_CALLS_RESERVED = 3;

/**
 * @param {{ pageStream?: boolean, canvases?: Array<{ visible: boolean, held: boolean }> }} input
 * held = the slot shows an embedded canvas (iframe with a stream), not a short-poll picture or an empty slot.
 */
export function connectionBudget({ pageStream = true, canvases = [] } = {}) {
  const heldCanvases = canvases.filter((c) => c && c.visible && c.held).length;
  const held = (pageStream ? 1 : 0) + heldCanvases;
  const free = BROWSER_CONNECTIONS - held;
  return { held, free, ok: free >= NORMAL_CALLS_RESERVED, heldCanvases };
}
