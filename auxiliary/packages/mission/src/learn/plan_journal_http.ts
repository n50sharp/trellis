// The planner's lessons on the overlord, for the Learned skills list
// (static/learn.mjs "Planner lessons"):
//   GET  /mission/api/planner/lessons          {apps:[{app, app_name?, lessons:[{id, kind, text, ...}], dropped:[...]}]}
//   POST /mission/api/planner/lessons/delete   {app?, id}           one lesson (Hermes learning_mutations.py delete_node: by its id)
//   POST /mission/api/planner/lessons/accept   {app?, id}           "This was done": a refused page becomes the app's way of showing done
//   POST /mission/api/planner/lessons/clear    {confirm: "delete all planner lessons"}
// Only the overlord mounts it (the machine that plans); elsewhere the page gets 404 and shows no planner section.

import type http from "node:http";

import { CLEAR_PLANNER_CONFIRM, type PlanJournalStore } from "./plan_journal.ts";
import { fail as httpFail, readJsonObject, sendError, sendJson } from "../http.ts";

const ROUTE = /^\/mission\/api\/planner\/lessons(?:\/(delete|accept|clear))?\/?$/;
const BODY_MAX = 16_384;

const fail = (res: http.ServerResponse, status: number, code: string, message: string): true => {
  sendError(res, httpFail(code, message, status), { retryable: false });
  return true;
};

/** Answers the planner lesson routes; false for any other path. */
export async function handlePlannerHttp(store: PlanJournalStore | null | undefined, req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
  const m = ROUTE.exec(new URL(req.url || "/", "http://mission.local").pathname);
  if (!m) return false;
  if (!store) return fail(res, 404, "E_NOT_FOUND", "This machine does not plan missions, so it keeps no planner lessons.");
  const action = m[1];
  if (!action) {
    if (req.method !== "GET") return fail(res, 405, "E_BAD_REQUEST", "method not allowed");
    sendJson(res, 200, { apps: store.lessonsFor() });
    return true;
  }
  if (req.method !== "POST") return fail(res, 405, "E_BAD_REQUEST", "method not allowed");
  let body: Record<string, unknown>;
  try {
    body = await readJsonObject(req, { maxBytes: BODY_MAX });
  } catch {
    return fail(res, 400, "E_BAD_REQUEST", "The request was not a small JSON object.");
  }
  const app = typeof body["app"] === "string" ? body["app"] : "";
  const id = typeof body["id"] === "string" ? body["id"] : "";
  if (action === "clear") {
    if (body["confirm"] !== CLEAR_PLANNER_CONFIRM) return fail(res, 400, "E_BAD_REQUEST", `Say "${CLEAR_PLANNER_CONFIRM}" to delete every planner lesson.`);
    const apps = store.clear(body["confirm"]);
    sendJson(res, 200, { cleared: apps, message: apps === 0 ? "There were no planner lessons." : `I deleted the planner lessons of ${apps} app${apps === 1 ? "" : "s"}.` });
    return true;
  }
  if (!id) return fail(res, 400, "E_BAD_REQUEST", "Say which lesson (its id).");
  const done = action === "delete" ? store.remove(app, id) : store.accept(app, id);
  if (!done) return fail(res, 404, "E_NOT_FOUND", action === "delete" ? "That lesson is not there any more." : "Only a lesson about what the app showed can be marked as done.");
  sendJson(res, 200, action === "delete" ? { deleted: id, message: "Lesson deleted. The planner will not use it again." } : { accepted: id, message: "Noted: the next check of a step like this accepts what the app showed." });
  return true;
}
