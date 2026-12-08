// R51 (v0.10.9): the minion side of "see what a minion's agent sees". Two read-only pane ops ride the existing pane_op
// fleet path (pane_route.ts): "list" answers the panes open on this machine as JSON, "screenshot" answers one small JPEG
// of a pane as a data URL. Nothing here clicks, types or takes a lease; it only looks.
export interface ShotPage { send(method: string, params?: Record<string, unknown>, opts?: { timeoutMs?: number }): Promise<unknown> }
export interface FleetPanes {
  /** The PaneController list: every pane on this machine when called without an agent. */
  list?(): Array<Record<string, unknown>>;
  /** The PaneController get: the pane (any agent's) with its page session. */
  get?(paneId: string): { closed?: boolean; agentId?: string; page?: ShotPage } | undefined;
  /** D34/D36: a picture of a tab the owner attached through the browser extension (it has no CDP page here), already
   * stepped down to fit SHOT_MAX_CHARS. undefined = not an attached tab; "waiting" = attached, no picture yet. */
  extShot?(paneId: string): { jpeg: Uint8Array } | "waiting" | undefined | Promise<{ jpeg: Uint8Array } | "waiting" | undefined>;
}

const LIST_MAX = 50;
/** Largest picture sent over the fleet (base64 chars). Quality steps down until it fits. */
export const SHOT_MAX_CHARS = 100_000;
export const SHOT_QUALITIES = [40, 25, 12] as const;

const s = (v: unknown, n = 300): string => (typeof v === "string" ? v.slice(0, n) : "");

/** The panes open on this machine, as JSON text (small: id, title, app, url, who opened it). */
export function listPaneRows(panes: FleetPanes): string {
  const rows = (panes.list?.() ?? []).slice(0, LIST_MAX).flatMap((p) => {
    const pane_id = s(p.pane_id, 128);
    if (!pane_id) return [];
    const app = s(p.app, 2048);
    const row: Record<string, string> = { pane_id, app, url: s(p.url, 2048) || app, title: s(p.title) || app };
    // R180: nothing hidden: every pane is listed (hidden headless ones too) with its mission, session and an attached tab's add-on version
    for (const k of ["source", "agent_id", "opened_by", "mission_id", "mission_name", "session_name", "ext_version", "ext_browser"] as const) if (s(p[k])) row[k] = s(p[k]);
    // D34: how recently the pane came to be, so the overlord can show the freshest one first
    const at = s(p.opened_at, 40) || s(p.active_at, 40);
    if (at) row.active_at = at;
    return [row];
  });
  return JSON.stringify(rows);
}

const notFound = (id: string) => Object.assign(new Error(`E_NOT_FOUND: no open pane ${id}`), { code: "E_NOT_FOUND" });

/** One JPEG of the pane's page as a data URL; throws {code:E_NOT_FOUND} for a closed pane. */
export async function capturePane(panes: FleetPanes, paneId: string): Promise<string> {
  const p = panes.get?.(paneId);
  if (!p) {
    // D34: an extension tab: the picture the extension last sent (no CDP page, so no Page.captureScreenshot)
    const e = await panes.extShot?.(paneId);
    if (e === "waiting") throw Object.assign(new Error("E_UNAVAILABLE: waiting for the first picture of this tab"), { code: "E_UNAVAILABLE" });
    if (e) {
      // D36: never send what the fleet refuses; a real page at the live screencast quality is 110k-175k chars
      const b64 = Buffer.from(e.jpeg).toString("base64");
      if (b64.length > SHOT_MAX_CHARS) throw Object.assign(new Error("E_UNAVAILABLE: the picture is too large to send"), { code: "E_UNAVAILABLE" });
      return `data:image/jpeg;base64,${b64}`;
    }
  }
  if (!p || p.closed || !p.page) throw notFound(paneId);
  for (const quality of SHOT_QUALITIES) {
    const r = (await p.page.send("Page.captureScreenshot", { format: "jpeg", quality }, { timeoutMs: 5_000 })) as { data?: string } | undefined;
    if (!r?.data) throw Object.assign(new Error("E_UNAVAILABLE: the page gave no picture"), { code: "E_UNAVAILABLE" });
    if (r.data.length <= SHOT_MAX_CHARS) return `data:image/jpeg;base64,${r.data}`;
  }
  throw Object.assign(new Error("E_UNAVAILABLE: the picture is too large to send"), { code: "E_UNAVAILABLE" });
}
