// D78 (Kheira v1.0.3): Shared helpers for agent-opened panes on Operation & minion canvases.
// R180 (v1.0.20): a pane counts as the agent's when the agent of the selected mission/session acts in it, whoever opened it (an owner's
// attached tab included): the main machine names that pane (canvas-state agent_pane / minion panes agent_pane), and the picker says
// "agent is here" / "owner tab" / the session using it.

/** `<node>\0<pane>` (the picker's option value). */
export function paneKeyOf(pane) {
  if (!pane?.pane_id) return "";
  return `${pane.node_id || pane.minion || ""}\0${pane.pane_id}`;
}

/** True when `agentKey` (`<node>\0<pane>`, or a bare pane id / `\0<pane>` on the minion page) names this pane. */
export function isAgentHere(pane, agentKey) {
  if (!pane?.pane_id || typeof agentKey !== "string" || !agentKey) return false;
  const at = agentKey.indexOf("\0");
  if (at < 0) return agentKey === pane.pane_id;
  const node = agentKey.slice(0, at);
  return agentKey.slice(at + 1) === pane.pane_id && (!node || node === (pane.node_id || pane.minion || ""));
}

/** True when a pane is the agent's: opened by an agent (task agent or chat helper), or the pane the agent acts in now (agentKey). */
export function isAgentOpenedPane(pane, agentKey = "") {
  return Boolean(pane && (pane.source === "mission_task" || pane.source === "agent" || isAgentHere(pane, agentKey)));
}

/** R180: who a pane is for, in plain words: "owner tab" (an attached tab) or who opened it, "agent is here", and the session using it. */
export function paneWho(pane, { agentKey = "", opener = "" } = {}) {
  if (!pane) return [];
  const out = [];
  if (pane.source === "browser_ext") out.push("owner tab");
  else if (opener) out.push(opener);
  if (isAgentHere(pane, agentKey)) out.push("agent is here");
  const session = typeof pane.session_name === "string" ? pane.session_name.trim().slice(0, 40) : "";
  if (session && !out.includes(session)) out.push(session);
  return out;
}

function originOf(raw) {
  if (typeof raw !== "string" || !raw.trim()) return "";
  try {
    const u = new URL(raw.trim());
    return u.protocol === "http:" || u.protocol === "https:" ? u.origin.toLowerCase() : "";
  } catch {
    return "";
  }
}

/** Normalized app identity: URL origin when available, else trimmed lowercase app/title. */
export function paneAppOrigin(pane) {
  if (!pane) return "";
  return originOf(pane.url) || originOf(pane.origin) || originOf(pane.app);
}

/** True when two panes show the same app (same URL/origin, or same app name / title when no URL origin). */
export function sameAppPane(a, b) {
  if (!a || !b) return false;
  const oa = paneAppOrigin(a);
  const ob = paneAppOrigin(b);
  if (oa && ob) return oa === ob;
  const appA = typeof a.app === "string" ? a.app.trim().toLowerCase() : "";
  const appB = typeof b.app === "string" ? b.app.trim().toLowerCase() : "";
  if (appA && appB) return appA === appB;
  const titleA = typeof a.title === "string" ? a.title.trim().toLowerCase() : "";
  const titleB = typeof b.title === "string" ? b.title.trim().toLowerCase() : "";
  return Boolean(titleA && titleB && titleA === titleB);
}
