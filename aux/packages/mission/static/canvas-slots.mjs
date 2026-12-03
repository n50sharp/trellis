// D78 (Kheira v1.0.3): Shared helpers for agent-opened panes on Operation & minion canvases.

/** True when a pane was opened by an agent (task agent or chat helper), not the owner or browser extension. */
export function isAgentOpenedPane(pane) {
  return Boolean(pane && (pane.source === "mission_task" || pane.source === "agent"));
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
