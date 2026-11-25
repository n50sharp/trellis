// GET and POST /mission/api/<id>/mode and GET /mission/api/sops (spec 012 HTTP shapes). The owner login comes from the
// proxied request (Trellis-Login) as human:<login>, the way chat/api.ts does. One click, no confirm step.
import type http from "node:http";
import type { Mode, Modes } from "./modes.ts";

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
  /** The SOPs the overlord knows (T164 over its skills and fleet-memory skill items, T158 parseSopSkill). */
  listSops?: () => Promise<SopInfo[]> | SopInfo[];
  /** The three counters of the mode view (T161/T164 feed them); zeros when absent. */
  counts?: (mission_id: string) => { sop_acts_5m: number; pending_confirmations: number; open_recommendations: number };
}

const STATUS: Record<string, number> = { E_BAD_REQUEST: 400, E_UNAUTHENTICATED: 401, E_NOT_FOUND: 404, E_CONFLICT: 409 };
const MODE_RE = /^\/mission\/api\/([^/]+)\/mode$/;
const SOPS_PATH = "/mission/api/sops";

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

function fail(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

async function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    throw fail("E_BAD_REQUEST", "invalid JSON body");
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) throw fail("E_BAD_REQUEST", "JSON body must be an object");
  return v as Record<string, unknown>;
}

/** Serve the mode and SOP routes; false when the path is not one of them. */
export async function handleMode(deps: ModeApiDeps, req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
  const url = new URL(req.url || "/", "http://mission.local");
  const m = MODE_RE.exec(url.pathname);
  const isSops = url.pathname === SOPS_PATH;
  if (!m && !isSops) return false;
  try {
    if (isSops) {
      if (req.method !== "GET") throw fail("E_BAD_REQUEST", "method not allowed");
      json(res, 200, { sops: deps.listSops ? await deps.listSops() : [] });
      return true;
    }
    const mission_id = decodeURIComponent(m![1]!);
    if (req.method === "GET") {
      const view = deps.modes.get(mission_id);
      json(res, 200, { ...view, counts: deps.counts?.(mission_id) ?? { sop_acts_5m: 0, pending_confirmations: 0, open_recommendations: 0 } });
      return true;
    }
    if (req.method !== "POST") throw fail("E_BAD_REQUEST", "method not allowed");
    const login = req.headers["trellis-login"];
    if (typeof login !== "string" || login.trim() === "") throw fail("E_UNAUTHENTICATED", "no owner login");
    const b = await readBody(req);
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
    json(res, 200, { ok: true, event_id: r.event_id, from: r.from, to: r.to });
    return true;
  } catch (err) {
    const code = err && typeof err === "object" && "code" in err && typeof err.code === "string" ? err.code : "E_INTERNAL";
    json(res, STATUS[code] ?? 500, { error: { code, message: err instanceof Error ? err.message : code, retryable: false } });
    return true;
  }
}
