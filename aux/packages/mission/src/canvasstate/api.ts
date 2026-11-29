// GET /mission/api/missions/<id>/canvas-state[?rev=<rev>] -> the shared canvas view ({unchanged:true,rev} when rev is current);
// POST same {op:"slot",slot,key} | {op:"add_pane",pane,slot?} | {op:"remove_pane",key} -> the new view. Owner = proxied Trellis-Login.
import type http from "node:http";
import { cleanRow, type CanvasState, type SlotName } from "./state.ts";
import { handleMinionPanes } from "./minion_panes.ts";

export interface CanvasStateApiDeps {
  state: CanvasState;
  owner: (req: http.IncomingMessage) => string | null;
}

const RE = /^\/mission\/api\/missions\/([^/]+)\/canvas-state$/;

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

async function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of req) {
    const b = Buffer.isBuffer(c) ? c : Buffer.from(c);
    n += b.length;
    if (n > 64_000) throw Object.assign(new Error("body too large"), { status: 413, code: "E_BAD_REQUEST" });
    chunks.push(b);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  const v = JSON.parse(raw) as unknown;
  if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
  throw Object.assign(new Error("JSON body must be an object"), { status: 400, code: "E_BAD_REQUEST" });
}

const slotOf = (v: unknown): SlotName | null => (v === "main" ? "main" : v === "second" ? "second" : null);

export async function handleCanvasState(deps: CanvasStateApiDeps, req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
  // R51: what a minion's panes look like (list, frame) is served from the same mount
  if (await handleMinionPanes({ owner: deps.owner }, req, res)) return true;
  const url = new URL(req.url || "/", "http://mission.local");
  const m = RE.exec(url.pathname);
  if (!m) return false;
  try {
    if (!deps.owner(req)) return json(res, 401, { error: { code: "E_UNAUTHENTICATED", message: "no owner login" } }), true;
    let id: string;
    try { id = decodeURIComponent(m[1]!); } catch { return json(res, 400, { error: { code: "E_BAD_REQUEST", message: "bad mission id" } }), true; }
    if (req.method === "POST") {
      const b = await readBody(req);
      if (b.op === "slot") {
        const slot = slotOf(b.slot);
        if (!slot || typeof b.key !== "string") throw Object.assign(new Error("slot must be main or second and key a string"), { status: 400, code: "E_BAD_REQUEST" });
        await deps.state.setSlot(id, slot, b.key);
      } else if (b.op === "add_pane") {
        const row = cleanRow(b.pane);
        if (!row) throw Object.assign(new Error("pane needs pane_id and node_id"), { status: 400, code: "E_BAD_REQUEST" });
        const slot = b.slot === undefined ? undefined : slotOf(b.slot);
        if (b.slot !== undefined && !slot) throw Object.assign(new Error("slot must be main or second"), { status: 400, code: "E_BAD_REQUEST" });
        await deps.state.addOwnerPane(id, row, slot ?? undefined);
      } else if (b.op === "remove_pane") {
        if (typeof b.key !== "string" || !b.key) throw Object.assign(new Error("key is required"), { status: 400, code: "E_BAD_REQUEST" });
        await deps.state.removeOwnerPane(id, b.key);
      } else {
        throw Object.assign(new Error("unknown op"), { status: 400, code: "E_BAD_REQUEST" });
      }
    } else if (req.method !== "GET") {
      return json(res, 405, { error: { code: "E_BAD_REQUEST", message: "method not allowed" } }), true;
    }
    const view = await deps.state.view(id);
    if (req.method === "GET" && url.searchParams.get("rev") === view.rev) return json(res, 200, { rev: view.rev, unchanged: true }), true;
    json(res, 200, view);
  } catch (err) {
    const e = err as { status?: number; code?: string; message?: string };
    json(res, e.status ?? 500, { error: { code: e.code ?? "E_INTERNAL", message: e.message ?? "internal error" } });
  }
  return true;
}
