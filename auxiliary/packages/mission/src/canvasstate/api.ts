// GET /mission/api/missions/<id>/canvas-state[?rev=<rev>] -> the shared canvas view ({unchanged:true,rev} when rev is current);
// POST same {op:"slot",slot,key} | {op:"add_pane",pane,slot?} | {op:"remove_pane",key} -> the new view. Owner = proxied Trellis-Login.
import type http from "node:http";
import { cleanRow, type CanvasState, type SlotName } from "./state.ts";
import { handleMinionPanes } from "./minion_panes.ts";
import { fail, readJsonObject, sendError, sendJson } from "../http.ts";

export interface CanvasStateApiDeps {
  state: CanvasState;
  owner: (req: http.IncomingMessage) => string | null;
}

const RE = /^\/mission\/api\/missions\/([^/]+)\/canvas-state$/;

const slotOf = (v: unknown): SlotName | null => (v === "main" ? "main" : v === "second" ? "second" : null);

export async function handleCanvasState(deps: CanvasStateApiDeps, req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
  // What a minion's panes look like (list, frame) is served from the same mount
  if (await handleMinionPanes({ owner: deps.owner }, req, res)) return true;
  const url = new URL(req.url || "/", "http://mission.local");
  const m = RE.exec(url.pathname);
  if (!m) return false;
  try {
    if (!deps.owner(req)) return sendError(res, fail("E_UNAUTHENTICATED", "no owner login", 401)), true;
    let id: string;
    try { id = decodeURIComponent(m[1]!); } catch { return sendError(res, fail("E_BAD_REQUEST", "bad mission id", 400)), true; }
    if (req.method === "POST") {
      const b = await readJsonObject(req, { maxBytes: 64_000, tooLargeStatus: 413 });
      if (b.op === "slot") {
        const slot = slotOf(b.slot);
        if (!slot || typeof b.key !== "string") throw fail("E_BAD_REQUEST", "slot must be main or second and key a string", 400);
        await deps.state.setSlot(id, slot, b.key);
      } else if (b.op === "add_pane") {
        const row = cleanRow(b.pane);
        if (!row) throw fail("E_BAD_REQUEST", "pane needs pane_id and node_id", 400);
        const slot = b.slot === undefined ? undefined : slotOf(b.slot);
        if (b.slot !== undefined && !slot) throw fail("E_BAD_REQUEST", "slot must be main or second", 400);
        await deps.state.addOwnerPane(id, row, slot ?? undefined);
      } else if (b.op === "remove_pane") {
        if (typeof b.key !== "string" || !b.key) throw fail("E_BAD_REQUEST", "key is required", 400);
        await deps.state.removeOwnerPane(id, b.key);
      } else {
        throw fail("E_BAD_REQUEST", "unknown op", 400);
      }
    } else if (req.method !== "GET") {
      return sendError(res, fail("E_BAD_REQUEST", "method not allowed", 405)), true;
    }
    const view = await deps.state.view(id);
    if (req.method === "GET" && url.searchParams.get("rev") === view.rev) return sendJson(res, 200, { rev: view.rev, unchanged: true }), true;
    sendJson(res, 200, view);
  } catch (err) {
    sendError(res, err);
  }
  return true;
}
