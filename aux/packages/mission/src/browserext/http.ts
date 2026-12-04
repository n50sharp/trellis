// HTTP and WebSocket routes of the browser extension (card t_67ea0d28; contract in the card brief):
//   POST /mission/api/browser/ticket  -> {ticket, expires_at, ttl_s, node_id, address, download}  (Operation page, Menu -> Connect my browser)
//   POST /mission/api/browser/pair    {ticket} -> {session_token, node_id, expires_at}            (the extension; never a URL query)
//   GET  /mission/api/browser/status  -> {connected, tabs}                                        (the Operation page)
//   WS   /mission/api/browser/session  token in Sec-WebSocket-Protocol "trellis-ext.<token>"       (the extension)
import type http from "node:http";
import type { Duplex } from "node:stream";

import { BrowserExtError, type BrowserExtService, type ExtPaneView, type ExtStatusSummary } from "./service.ts";
import { acceptWebSocket } from "./ws.ts";

const PREFIX = "/mission/api/browser/";
export const EXT_DOWNLOAD_PATH = "/get/trellis-browser-ext.zip";
export const WS_PROTOCOL_PREFIX = "trellis-ext.";

const STATUS: Record<string, number> = {
  E_BAD_REQUEST: 400,
  E_UNAUTHENTICATED: 401,
  E_FORBIDDEN: 403,
  E_NEEDS_APPRENTICE: 403,
  E_DENIED: 403,
  E_NOT_FOUND: 404,
  E_CONFLICT: 409,
  E_UNAVAILABLE: 429,
};

function send(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  res.end(JSON.stringify(body));
}
function fail(res: http.ServerResponse, status: number, code: string, message: string): void {
  send(res, status, { error: { code, message } });
}

async function readJson(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of req) {
    n += (c as Buffer).length;
    if (n > 8 * 1024) throw new BrowserExtError("E_BAD_REQUEST", "request body too large");
    chunks.push(c as Buffer);
  }
  if (n === 0) return {};
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
    if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    // falls through
  }
  throw new BrowserExtError("E_BAD_REQUEST", "body must be a JSON object");
}

/** The address the extension should dial: the Host the owner's browser used (scheme from the front door's header). */
export function nodeAddress(req: http.IncomingMessage): string {
  // The page's own Origin is what the owner's browser reached; the core front door rewrites Host to "canvas".
  const origin = String(req.headers.origin ?? "").trim();
  if (/^https?:\/\/[^/\s]+$/i.test(origin)) return origin;
  const host = String(req.headers["x-forwarded-host"] ?? req.headers.host ?? "").split(",")[0]!.trim();
  const proto = String(req.headers["x-forwarded-proto"] ?? "").split(",")[0]!.trim() || ((req.socket as { encrypted?: boolean }).encrypted ? "https" : "http");
  return host ? `${proto}://${host}` : "";
}

export interface BrowserExtHttp {
  handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean>;
  /** Handles the WebSocket upgrade of /mission/api/browser/session; false when the path is not ours. */
  upgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): boolean;
  /** Attached browser-extension panes on this node. */
  list?(): ExtPaneView[];
  /** D100: live browser add-on connection and version status. */
  status?(): ExtStatusSummary;
}

export function createBrowserExtHttp(svc: BrowserExtService): BrowserExtHttp {
  return {
    list: () => svc.list(),
    status: () => ({ ...svc.status(), download: EXT_DOWNLOAD_PATH }),
    async handle(req, res) {
      const path = new URL(req.url ?? "/", "http://x").pathname;
      if (!path.startsWith(PREFIX)) return false;
      const sub = path.slice(PREFIX.length);
      try {
        if (sub === "ticket" && req.method === "POST") {
          const t = svc.issueTicket();
          send(res, 200, { ...t, node_id: svc.nodeId, address: nodeAddress(req), download: EXT_DOWNLOAD_PATH });
          return true;
        }
        if (sub === "pair" && req.method === "POST") {
          const b = await readJson(req);
          send(res, 200, svc.pair(b.ticket));
          return true;
        }
        if (sub === "status" && req.method === "GET") {
          send(res, 200, { ...svc.status(), download: EXT_DOWNLOAD_PATH });
          return true;
        }
        if (sub.startsWith("learn/")) {
          const handler = svc.learnHandler();
          if (!handler) {
            fail(res, 404, "E_NOT_FOUND", "Learning is not available on this node");
            return true;
          }
          const resolvePane = (tabOrPane: unknown): string | null => {
            const raw = tabOrPane === undefined || tabOrPane === null ? "" : String(tabOrPane).trim();
            if (!raw) return null;
            if (svc.isExtId(raw)) return svc.has(raw) ? raw : null;
            const match = svc.list().find((p) => p.pane_id.startsWith(`x-${raw}-`));
            return match?.pane_id ?? null;
          };
          const url = new URL(req.url ?? "/", "http://x");
          if (sub === "learn/status" && req.method === "GET") {
            const paneId = resolvePane(url.searchParams.get("pane_id") ?? url.searchParams.get("tab_id"));
            if (!paneId) {
              send(res, 200, { attached: false, mode: null, api: { learning: false, session: null }, rec: { recording: false, session: null }, approvals: [] });
              return true;
            }
            send(res, 200, await handler.status(paneId));
            return true;
          }
          if (sub === "learn/approve" && req.method === "POST") {
            const b = await readJson(req);
            const id = typeof b.id === "string" ? b.id.trim() : "";
            const decision = b.decision === "approve" ? "approve" : b.decision === "deny" ? "deny" : null;
            if (!id || !decision) throw new BrowserExtError("E_BAD_REQUEST", "id and decision (approve or deny) are required");
            if (!handler.decideApproval(id, decision)) throw new BrowserExtError("E_NOT_FOUND", "approval request is no longer pending");
            send(res, 200, { ok: true });
            return true;
          }
          const b = req.method === "POST" ? await readJson(req) : {};
          const paneId = resolvePane(b.pane_id ?? b.tab_id);
          if (!paneId) throw new BrowserExtError("E_NOT_FOUND", "that tab is not attached");
          if (sub === "learn/api/start" && req.method === "POST") {
            send(res, 200, await handler.startApi(paneId, typeof b.app_name === "string" ? b.app_name : undefined));
            return true;
          }
          if (sub === "learn/api/stop" && req.method === "POST") {
            send(res, 200, await handler.stopApi(paneId));
            return true;
          }
          if (sub === "learn/rec/start" && req.method === "POST") {
            const name = typeof b.name === "string" ? b.name : "";
            send(res, 200, await handler.startRec(paneId, name, typeof b.app_name === "string" ? b.app_name : undefined));
            return true;
          }
          if (sub === "learn/watch/start" && req.method === "POST") {
            const name = typeof b.name === "string" ? b.name : "";
            const appName = typeof b.app_name === "string" ? b.app_name : undefined;
            let recFailedFast = false;
            const recP = handler.startRec(paneId, name, appName).catch((err) => {
              recFailedFast = true;
              throw err;
            });
            await Promise.resolve();
            const apiP = recFailedFast
              ? Promise.reject(new BrowserExtError("E_DENIED", "watch did not start"))
              : handler.startApi(paneId, appName);
            const [recRes, apiRes] = await Promise.allSettled([recP, apiP]);
            if (recRes.status === "rejected" && apiRes.status === "rejected") {
              throw recRes.reason;
            }
            send(res, 200, {
              rec: recRes.status === "fulfilled" ? recRes.value : null,
              api: apiRes.status === "fulfilled" ? apiRes.value : null,
              ...(recRes.status === "rejected" ? { rec_error: recRes.reason instanceof Error ? recRes.reason.message : String(recRes.reason) } : {}),
              ...(apiRes.status === "rejected" ? { api_error: apiRes.reason instanceof Error ? apiRes.reason.message : String(apiRes.reason) } : {}),
            });
            return true;
          }
          if (sub === "learn/rec/stop" && req.method === "POST") {
            send(res, 200, await handler.stopRec(paneId, b.save !== false));
            return true;
          }
        }
        if (sub === "session") {
          fail(res, 426, "E_BAD_REQUEST", "this address takes a WebSocket upgrade");
          return true;
        }
        fail(res, 404, "E_NOT_FOUND", "not found");
      } catch (e) {
        const rawCode = (e as { code?: unknown })?.code;
        const code = typeof rawCode === "string" && rawCode ? rawCode : "E_INTERNAL";
        fail(res, STATUS[code] ?? 500, code, e instanceof Error ? e.message : "internal error");
      }
      return true;
    },
    upgrade(req, socket, _head) {
      const path = new URL(req.url ?? "/", "http://x").pathname;
      if (path !== `${PREFIX}session`) return false;
      const offered = String(req.headers["sec-websocket-protocol"] ?? "").split(",").map((p) => p.trim());
      const proto = offered.find((p) => p.startsWith(WS_PROTOCOL_PREFIX));
      const token = proto ? proto.slice(WS_PROTOCOL_PREFIX.length) : "";
      if (!proto || !token || !svc.canConnect(token)) {
        socket.end("HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n" + JSON.stringify({ error: { code: "E_UNAUTHENTICATED", message: "no session for this token" } }));
        return true;
      }
      const ws = acceptWebSocket(req, socket, proto);
      if (ws) svc.connect(token, ws);
      return true;
    },
  };
}
