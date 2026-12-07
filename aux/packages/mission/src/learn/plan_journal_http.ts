// R158 (CHANGELOG R158: "Visible and editable by the owner"): the planner's lessons on the overlord, for the Learned skills list
// (static/learn.mjs "Planner lessons"):
//   GET  /mission/api/planner/lessons          {apps:[{app, app_name?, lessons:[{id, kind, text, ...}], dropped:[...]}]}
//   POST /mission/api/planner/lessons/delete   {app?, id}           one lesson (Hermes learning_mutations.py delete_node: by its id)
//   POST /mission/api/planner/lessons/accept   {app?, id}           "This was done": a refused page becomes the app's way of showing done
//   POST /mission/api/planner/lessons/clear    {confirm: "delete all planner lessons"}
// Only the overlord mounts it (the machine that plans); elsewhere the page gets 404 and shows no planner section.

import type http from "node:http";

import { CLEAR_PLANNER_CONFIRM, type PlanJournalStore } from "./plan_journal.ts";

const ROUTE = /^\/mission\/api\/planner\/lessons(?:\/(delete|accept|clear))?\/?$/;
const BODY_MAX = 16_384;

function send(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

const fail = (res: http.ServerResponse, status: number, code: string, message: string): true => {
  send(res, status, { error: { code, message, retryable: false } });
  return true;
};

async function bodyOf(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  let size = 0;
  const parts: Buffer[] = [];
  for await (const c of req as AsyncIterable<Buffer | string>) {
    const b = typeof c === "string" ? Buffer.from(c) : c;
    size += b.length;
    if (size > BODY_MAX) throw new Error("too_large");
    parts.push(b);
  }
  const text = Buffer.concat(parts).toString("utf8").trim();
  if (!text) return {};
  const v = JSON.parse(text) as unknown;
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("not an object");
  return v as Record<string, unknown>;
}

/** Answers the planner lesson routes; false for any other path. */
export async function handlePlannerHttp(store: PlanJournalStore | null | undefined, req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
  const m = ROUTE.exec(new URL(req.url || "/", "http://mission.local").pathname);
  if (!m) return false;
  if (!store) return fail(res, 404, "E_NOT_FOUND", "This machine does not plan missions, so it keeps no planner lessons.");
  const action = m[1];
  if (!action) {
    if (req.method !== "GET") return fail(res, 405, "E_BAD_REQUEST", "method not allowed");
    send(res, 200, { apps: store.lessonsFor() });
    return true;
  }
  if (req.method !== "POST") return fail(res, 405, "E_BAD_REQUEST", "method not allowed");
  let body: Record<string, unknown>;
  try {
    body = await bodyOf(req);
  } catch {
    return fail(res, 400, "E_BAD_REQUEST", "The request was not a small JSON object.");
  }
  const app = typeof body["app"] === "string" ? body["app"] : "";
  const id = typeof body["id"] === "string" ? body["id"] : "";
  if (action === "clear") {
    if (body["confirm"] !== CLEAR_PLANNER_CONFIRM) return fail(res, 400, "E_BAD_REQUEST", `Say "${CLEAR_PLANNER_CONFIRM}" to delete every planner lesson.`);
    const apps = store.clear(body["confirm"]);
    send(res, 200, { cleared: apps, message: apps === 0 ? "There were no planner lessons." : `I deleted the planner lessons of ${apps} app${apps === 1 ? "" : "s"}.` });
    return true;
  }
  if (!id) return fail(res, 400, "E_BAD_REQUEST", "Say which lesson (its id).");
  const done = action === "delete" ? store.remove(app, id) : store.accept(app, id);
  if (!done) return fail(res, 404, "E_NOT_FOUND", action === "delete" ? "That lesson is not there any more." : "Only a lesson about what the app showed can be marked as done.");
  send(res, 200, action === "delete" ? { deleted: id, message: "Lesson deleted. The planner will not use it again." } : { accepted: id, message: "Noted: the next check of a step like this accepts what the app showed." });
  return true;
}
