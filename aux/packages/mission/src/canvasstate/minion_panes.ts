// The owner watches the panes open on each minion from the Operation page. Two read-only questions go to a
// minion over the existing pane-op fleet path (pane_route.ts, no new fleet kind): "list" (which panes are open) and
// "screenshot" (one small JPEG of a pane, about every 1-2 s while the view is on screen).
//   GET /mission/api/minion-panes?node=<id>                  -> {panes:[{pane_id,node_id,title,app,url,source,...}]}
//   GET /mission/api/minion-panes/frame?node=<id>&pane_id=   -> {image:"data:image/jpeg;base64,...",at, act?}
// v1.4.0 cu9 (docs/v1.4.0/cu0-computer-use-design.md section 3 "Agent overlay"): a native window's (desktop:<handle>) answer may
// be JSON {image, act} where act is Kheira's last act on that window (pane desktop/node.ts NodeDesktop.shot); it reaches the page
// cleaned, for desktop panes only. A plain data URL (a web pane, an older machine) still works and carries no act.
// Errors: 503 E_OFFLINE (the machine did not answer), 404 E_NOT_FOUND (pane closed), 409 E_UNAVAILABLE (no browser there).
// The source is registered by aux-node's createPaneRouter (the same in-process pattern as pane_canvas.ts), so the route
// is the one Agent Chat already uses. One request in flight per machine/pane: screens asking at once share it.
import type http from "node:http";
import { cleanRow, dedupePanesById, type CanvasPaneRow } from "./state.ts";
import { fail, sendError, sendJson } from "../http.ts";
import { isDesktopPaneId } from "../openapp/minion.ts";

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
// Shorter than the canvas's fastest tick (4 a second, canvas-view.mjs FAST_SMALL_MS) so a fast view gets a new picture each time;
// screens asking at the same moment still share one.
const FRESH_MS = 200;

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
  // A tab the owner attached whose first picture has not come yet is not closed and not missing a browser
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
        // When the pane came up (cleanRow keeps known fields only), so the page can show the freshest one first
        const at = (r as { active_at?: unknown })?.active_at;
        if (row && typeof at === "string" && at) (row as { active_at?: string }).active_at = at.slice(0, 40);
        return row ? [row] : [];
      }));
    }, now);
  } catch (err) {
    throw plain(err, node);
  }
}

/** Kheira's last act on a native window, as the canvas overlay draws it (shares of the window, 0..1 from its top-left). */
export interface MinionPaneAct {
  verb: string;
  label: string;
  at: string;
  /** How long ago, by the machine's own clock (the page's clock may differ). */
  age_ms: number;
  x?: number;
  y?: number;
  box?: { x: number; y: number; w: number; h: number };
  win_w?: number;
  win_h?: number;
  app?: string;
}

const share = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1;
const text = (v: unknown, max: number): string | undefined => (typeof v === "string" && v ? v.slice(0, max) : undefined);
const size = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v > 0 && v < 100_000;

/** Keeps only the known fields of an act, in range; undefined when it is not one. */
function cleanAct(raw: unknown): MinionPaneAct | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const a = raw as Record<string, unknown>;
  const verb = text(a.verb, 32);
  const label = text(a.label, 160);
  const at = text(a.at, 40);
  if (!verb || !label || !at || typeof a.age_ms !== "number" || !Number.isFinite(a.age_ms) || a.age_ms < 0) return undefined;
  const out: MinionPaneAct = { verb, label, at, age_ms: a.age_ms };
  if (share(a.x) && share(a.y)) Object.assign(out, { x: a.x, y: a.y });
  const b = a.box as Record<string, unknown> | undefined;
  if (b && typeof b === "object" && share(b.x) && share(b.y) && share(b.w) && share(b.h)) out.box = { x: b.x, y: b.y, w: b.w, h: b.h };
  if (size(a.win_w) && size(a.win_h)) Object.assign(out, { win_w: a.win_w, win_h: a.win_h });
  const app = text(a.app, 60);
  if (app) out.app = app;
  return out;
}

/** The machine's answer: a data URL, or (a desktop window, cu9) JSON {image, act}. */
function frameOf(answer: string, paneId: string): { image: string; act?: MinionPaneAct } {
  let image = answer;
  let act: MinionPaneAct | undefined;
  if (answer.startsWith("{")) {
    const o = JSON.parse(answer) as { image?: unknown; act?: unknown };
    image = typeof o?.image === "string" ? o.image : "";
    act = isDesktopPaneId(paneId) ? cleanAct(o?.act) : undefined;
  }
  if (!image.startsWith("data:image/")) throw new Error("E_INTERNAL: not a picture");
  return act ? { image, act } : { image };
}

export async function minionPaneFrame(node: string, paneId: string, now: () => number = Date.now): Promise<{ image: string; at: number; act?: MinionPaneAct }> {
  if (!source) throw new MinionPaneError("E_UNAVAILABLE", 409, "Watching other machines is not set up here.");
  const run = source;
  try {
    return await shared(`shot\0${node}\0${paneId}`, async () => {
      const frame = frameOf(await run({ node, pane_id: paneId, kind: "screenshot" }), paneId);
      return { ...frame, at: now() };
    }, now);
  } catch (err) {
    throw plain(err, node);
  }
}

export interface MinionPanesApiDeps { owner: (req: http.IncomingMessage) => string | null }

/** Serves the two GET routes above; false when the path is not one of them. */
export async function handleMinionPanes(deps: MinionPanesApiDeps, req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
  const url = new URL(req.url || "/", "http://mission.local");
  const isList = url.pathname === "/mission/api/minion-panes";
  const isFrame = url.pathname === "/mission/api/minion-panes/frame";
  if (!isList && !isFrame) return false;
  if (!deps.owner(req)) return sendError(res, fail("E_UNAUTHENTICATED", "no owner login", 401)), true;
  if (req.method !== "GET") return sendError(res, fail("E_BAD_REQUEST", "method not allowed", 405)), true;
  const node = url.searchParams.get("node") ?? "";
  const paneId = url.searchParams.get("pane_id") ?? "";
  if (!node || node.length > 128 || (isFrame && (!paneId || paneId.length > 128))) {
    return sendError(res, fail("E_BAD_REQUEST", isFrame ? "node and pane_id are required" : "node is required", 400)), true;
  }
  try {
    sendJson(res, 200, isList ? { panes: await listMinionPanes(node) } : await minionPaneFrame(node, paneId));
  } catch (err) {
    sendError(res, err instanceof MinionPaneError ? err : new MinionPaneError("E_INTERNAL", 500, "internal error"));
  }
  return true;
}
