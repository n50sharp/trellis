// GET and POST /mission/api/<id>/mode and GET /mission/api/sops (spec 012 HTTP shapes). The owner login comes from the
// proxied request (Trellis-Login) as human:<login>, the way chat/api.ts does. One click, no confirm step.
import type http from "node:http";
import type { Mode, Modes } from "./modes.ts";
import { fail, readJsonObject, sendError, sendJson } from "../http.ts";

export interface SopInfo {
  name: string;
  description: string;
  version: string;
  entries: number;
  valid: boolean;
  reason?: string;
}

export interface ModeApiDeps {
  modes: Modes;
  /** The SOPs the overlord knows (over its skills and fleet-memory skill items, via parseSopSkill). */
  listSops?: () => Promise<SopInfo[]> | SopInfo[];
  /** The three counters of the mode view; zeros when absent. */
  counts?: (mission_id: string) => { sop_acts_5m: number; pending_confirmations: number; open_recommendations: number };
}

const MODE_RE = /^\/mission\/api\/([^/]+)\/mode$/;
const SOPS_PATH = "/mission/api/sops";

/** Serve the mode and SOP routes; false when the path is not one of them. */
export async function handleMode(deps: ModeApiDeps, req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
  const url = new URL(req.url || "/", "http://mission.local");
  const m = MODE_RE.exec(url.pathname);
  const isSops = url.pathname === SOPS_PATH;
  if (!m && !isSops) return false;
  try {
    if (isSops) {
      if (req.method !== "GET") throw fail("E_BAD_REQUEST", "method not allowed");
      sendJson(res, 200, { sops: deps.listSops ? await deps.listSops() : [] });
      return true;
    }
    const mission_id = decodeURIComponent(m![1]!);
    if (req.method === "GET") {
      const view = deps.modes.get(mission_id);
      sendJson(res, 200, { ...view, counts: deps.counts?.(mission_id) ?? { sop_acts_5m: 0, pending_confirmations: 0, open_recommendations: 0 } });
      return true;
    }
    if (req.method !== "POST") throw fail("E_BAD_REQUEST", "method not allowed");
    const login = req.headers["trellis-login"];
    if (typeof login !== "string" || login.trim() === "") throw fail("E_UNAUTHENTICATED", "no owner login");
    const b = await readJsonObject(req);
    if (!("mode" in b)) throw fail("E_BAD_REQUEST", "mode is required");
    if (b.sops !== undefined && (!Array.isArray(b.sops) || !b.sops.every((x) => typeof x === "string"))) {
      throw fail("E_BAD_REQUEST", "sops must be a list of names");
    }
    const r = await deps.modes.set({
      mission_id,
      scope: (b.scope as "mission" | "minion" | undefined) ?? "mission",
      ...(typeof b.minion === "string" ? { minion: b.minion } : {}),
      mode: b.mode as Mode | null,
      ...(b.sops !== undefined ? { sops: b.sops as string[] } : {}),
      by: `human:${login.trim()}`,
    });
    sendJson(res, 200, { ok: true, event_id: r.event_id, from: r.from, to: r.to });
    return true;
  } catch (err) {
    sendError(res, err, { retryable: false });
    return true;
  }
}
