// POST /mission/api/missions/<id>/open-app {node_id, url, allow?}; POST .../close-app {node_id, pane_id};
// GET .../open-app?node_id= -> {apps:[{url, host, source}]}. Owner = proxied Trellis-Login.
import type http from "node:http";
import { OpenAppError, type OpenAppService } from "./service.ts";
import { readJsonObject, sendError, sendJson } from "../http.ts";

export interface OpenAppApiDeps {
  openApp: OpenAppService;
  owner?: (req: http.IncomingMessage) => string | null;
}

const RE = /^\/mission\/api\/missions\/([^/]+)\/(open-app|close-app)$/;

/** Serves the routes; false when the path is not one of them. */
export async function handleOpenApp(deps: OpenAppApiDeps, req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
  const url = new URL(req.url || "/", "http://mission.local");
  const m = RE.exec(url.pathname);
  if (!m) return false;
  try {
    const hdr = req.headers["trellis-login"];
    const login = deps.owner ? deps.owner(req) : typeof hdr === "string" && hdr.trim() ? hdr.trim() : null;
    if (!login) throw new OpenAppError("E_UNAUTHENTICATED", 401, "no owner login");
    let mission_id: string;
    try { mission_id = decodeURIComponent(m[1]!); } catch { throw new OpenAppError("E_BAD_REQUEST", 400, "bad mission id"); }
    if (m[2] === "open-app" && req.method === "GET") {
      sendJson(res, 200, { apps: await deps.openApp.known({ mission_id, node_id: url.searchParams.get("node_id") ?? "" }), ...(deps.openApp.prototypeOpen ? { open: true } : {}) });
      return true;
    }
    if (req.method !== "POST") throw new OpenAppError("E_BAD_REQUEST", 405, "method not allowed");
    const b = await readJsonObject(req);
    if (m[2] === "open-app") {
      sendJson(res, 200, await deps.openApp.open({ mission_id, node_id: b.node_id as string, url: b.url, desktop_app: b.desktop_app, allow: b.allow, canvas: b.canvas, real_browser: b.real_browser, by: login }));
    } else {
      sendJson(res, 200, await deps.openApp.close({ mission_id, node_id: b.node_id as string, pane_id: b.pane_id, by: login }));
    }
    return true;
  } catch (err) {
    sendError(res, err, { retryable: false });
    return true;
  }
}
