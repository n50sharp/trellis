// v1.4.0 cu8e (design 6.2 "'Always' decisions are listed in Setup with 'Ask again'"; 11b Cheng Q4: no fixed ban list, the list is
// only what the owner allowed; Q8: a foreground yes is per mission and never listed; docs/v1.4.0/cu8d-allowed-apps-list.md).
// The apps this machine's Kheira may always use, on the Owner and AI page of the overlord (missions.ts http() chain) and of every
// minion (minion_pages.ts), each machine with its own list:
//   GET  /mission/api/desktop/apps          {apps:[{app_id, name, kind, since}]}
//   POST /mission/api/desktop/apps/forget   {app_id}  ->  {apps:[...]} (Ask again; 404 when the app is not listed)
// There is NO route that adds an app: Always is only ever given in the mission chat's ask (consent.ts, cu8). A node with no
// desktop registers no store and answers 404 E_NOT_FOUND, so the page hides the section. The store is cu8's (consent.ts
// ConsentStore: list / forget); panes.ts registers it with setNodeDesktopApps when it builds the desktop and clears it on close.
// Route shape: mission/src/memory/memory_http.ts (setNodeMemoryView / nodeMemoryHttp) and learn/plan_journal_http.ts.

import type http from "node:http";

import { fail as httpFail, readJsonObject, sendError, sendJson } from "../../mission/src/http.ts";
import type { AllowedApp, ConsentStore } from "../../pane/src/desktop/consent.ts";

export const DESKTOP_APPS_API = "/mission/api/desktop/apps";
const ROUTE = /^\/mission\/api\/desktop\/apps(?:\/(forget))?\/?$/;
const BODY_MAX = 4096;
const APP_ID_MAX = 1024;

const fail = (res: http.ServerResponse, status: number, code: string, message: string, headers: Record<string, string> = {}): true => {
  sendError(res, httpFail(code, message, status), { retryable: false, headers });
  return true;
};

let nodeStore: ConsentStore | null = null;

/** panes.ts: this node's Always store (null when the desktop closes, or the node has none). */
export function setNodeDesktopApps(store: ConsentStore | null): void {
  nodeStore = store;
}

/** What the page gets of one app: never who gave the yes (a mission or agent id). */
const rowOf = (a: AllowedApp): Pick<AllowedApp, "app_id" | "name" | "kind" | "since"> => ({ app_id: a.app_id, name: a.name, kind: a.kind, since: a.since });

/** Answers the two routes; false for any other path (the chain goes on). */
export async function handleDesktopAppsHttp(store: ConsentStore | null | undefined, req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
  const m = ROUTE.exec(new URL(req.url || "/", "http://mission.local").pathname);
  if (!m) return false;
  if (!store) return fail(res, 404, "E_NOT_FOUND", "This machine has no Windows desktop for Kheira, so there is no list of apps.");
  if (!m[1]) {
    if (req.method !== "GET" && req.method !== "HEAD") return fail(res, 405, "E_BAD_REQUEST", "This list can only be read. An app is allowed when Kheira asks in the mission chat.", { Allow: "GET" });
    sendJson(res, 200, { apps: store.list().map(rowOf) });
    return true;
  }
  if (req.method !== "POST") return fail(res, 405, "E_BAD_REQUEST", "method not allowed", { Allow: "POST" });
  let body: Record<string, unknown>;
  try {
    body = await readJsonObject(req, { maxBytes: BODY_MAX });
  } catch {
    return fail(res, 400, "E_BAD_REQUEST", "The request was not a small JSON object.");
  }
  const id = body["app_id"];
  if (typeof id !== "string" || !id || id.length > APP_ID_MAX) return fail(res, 400, "E_BAD_REQUEST", "Say which app (its app_id).");
  if (!store.forget(id)) return fail(res, 404, "E_NOT_FOUND", "That app is not on the list any more.");
  sendJson(res, 200, { apps: store.list().map(rowOf) });
  return true;
}

/** This node's routes, for the overlord's missions http() chain and the minion page. */
export function nodeDesktopAppsHttp(): { handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> } {
  return { handle: (req, res) => handleDesktopAppsHttp(nodeStore, req, res) };
}
