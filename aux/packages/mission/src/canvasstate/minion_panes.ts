// R51 (v0.10.9): the owner watches the panes open on each minion from the Operation page. Two read-only questions go to a
// minion over the existing pane-op fleet path (pane_route.ts, no new fleet kind): "list" (which panes are open) and
// "screenshot" (one small JPEG of a pane, about every 1-2 s while the view is on screen).
//   GET /mission/api/minion-panes?node=<id>                  -> {panes:[{pane_id,node_id,title,app,url,source,...}]}
//   GET /mission/api/minion-panes/frame?node=<id>&pane_id=   -> {image:"data:image/jpeg;base64,...",at}
// Errors: 503 E_OFFLINE (the machine did not answer), 404 E_NOT_FOUND (pane closed), 409 E_UNAVAILABLE (no browser there).
// The source is registered by aux-node's createPaneRouter (the same in-process pattern as pane_canvas.ts), so the route
// is the one Agent Chat already uses. One request in flight per machine/pane: screens asking at once share it.
import type http from "node:http";
import { cleanRow, dedupePanesById, type CanvasPaneRow } from "./state.ts";

export type MinionPaneRun = (op: { node: string; pane_id: string; kind: "list" | "screenshot" }) => Promise<string>;

let source: MinionPaneRun | null = null;
/** Called once by the pane router; replaces any earlier source (a test or a restart). */
export function setMinionPaneSource(run: MinionPaneRun | null): void {
  source = run;
  inflight.clear();
  cache.clear();
}

const inflight = new Map<string, Promise<unknown>>();
const cache = new Map<string, { at: number; value: unknown }>();
const FRESH_MS = 400;

function shared<T>(key: string, run: () => Promise<T>, now: () => number): Promise<T> {
  const hit = cache.get(key);
  if (hit && now() - hit.at < FRESH_MS) return Promise.resolve(hit.value as T);
  const cur = inflight.get(key);
  if (cur) return cur as Promise<T>;
  const p = run().then((value) => { cache.set(key, { at: now(), value }); return value; }).finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

export class MinionPaneError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, status: number, message: string) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/** Turns what the fleet path threw into a plain answer. A machine that does not answer is "offline". */
function plain(err: unknown, node: string): MinionPaneError {
  const msg = err instanceof Error ? err.message : String(err);
  const code = /^(E_[A-Z_]+)/.exec(msg)?.[1] ?? "";
  if (code === "E_NOT_FOUND") return new MinionPaneError("E_NOT_FOUND", 404, "That pane has been closed.");
  // D34: a tab the owner attached whose first picture has not come yet is not closed and not missing a browser
  if (code === "E_UNAVAILABLE" && /first picture/.test(msg)) return new MinionPaneError("E_UNAVAILABLE", 409, "Waiting for the first picture of this tab.");
  if (code === "E_UNAVAILABLE") return new MinionPaneError("E_UNAVAILABLE", 409, "This machine has no browser to show.");
  return new MinionPaneError("E_OFFLINE", 503, `${node} is offline or not answering.`);
}

export async function listMinionPanes(node: string, now: () => number = Date.now): Promise<CanvasPaneRow[]> {
  if (!source) throw new MinionPaneError("E_UNAVAILABLE", 409, "Watching other machines is not set up here.");
  const run = source;
  try {
    return await shared(`list\0${node}`, async () => {
      const text = await run({ node, pane_id: "", kind: "list" });
      const rows = JSON.parse(text) as unknown;
      if (!Array.isArray(rows)) return [];
      return dedupePanesById(rows.flatMap((r) => {
        const row = cleanRow({ ...(r as object), node_id: node });
        // D34: when the pane came up (cleanRow keeps known fields only), so the page can show the freshest one first
        const at = (r as { active_at?: unknown })?.active_at;
        if (row && typeof at === "string" && at) (row as { active_at?: string }).active_at = at.slice(0, 40);
        return row ? [row] : [];
      }));
    }, now);
  } catch (err) {
    throw plain(err, node);
  }
}

export async function minionPaneFrame(node: string, paneId: string, now: () => number = Date.now): Promise<{ image: string; at: number }> {
  if (!source) throw new MinionPaneError("E_UNAVAILABLE", 409, "Watching other machines is not set up here.");
  const run = source;
  try {
    return await shared(`shot\0${node}\0${paneId}`, async () => {
      const image = await run({ node, pane_id: paneId, kind: "screenshot" });
      if (!image.startsWith("data:image/")) throw new Error("E_INTERNAL: not a picture");
      return { image, at: now() };
    }, now);
  } catch (err) {
    throw plain(err, node);
  }
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

export interface MinionPanesApiDeps { owner: (req: http.IncomingMessage) => string | null }

/** Serves the two GET routes above; false when the path is not one of them. */
export async function handleMinionPanes(deps: MinionPanesApiDeps, req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
  const url = new URL(req.url || "/", "http://mission.local");
  const isList = url.pathname === "/mission/api/minion-panes";
  const isFrame = url.pathname === "/mission/api/minion-panes/frame";
  if (!isList && !isFrame) return false;
  if (!deps.owner(req)) return json(res, 401, { error: { code: "E_UNAUTHENTICATED", message: "no owner login" } }), true;
  if (req.method !== "GET") return json(res, 405, { error: { code: "E_BAD_REQUEST", message: "method not allowed" } }), true;
  const node = url.searchParams.get("node") ?? "";
  const paneId = url.searchParams.get("pane_id") ?? "";
  if (!node || node.length > 128 || (isFrame && (!paneId || paneId.length > 128))) {
    return json(res, 400, { error: { code: "E_BAD_REQUEST", message: isFrame ? "node and pane_id are required" : "node is required" } }), true;
  }
  try {
    json(res, 200, isList ? { panes: await listMinionPanes(node) } : await minionPaneFrame(node, paneId));
  } catch (err) {
    const e = err instanceof MinionPaneError ? err : new MinionPaneError("E_INTERNAL", 500, "internal error");
    json(res, e.status, { error: { code: e.code, message: e.message } });
  }
  return true;
}
