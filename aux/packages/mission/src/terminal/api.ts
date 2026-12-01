// Routes POST /mission/api/terminal, POST /mission/api/terminal/<id>/decide, GET /mission/api/terminal?after= (spec 015
// tasks.md 'HTTP shapes'). The owner is the proxied login (Trellis-Login), as trust/api.ts. T200.
import type http from "node:http";
import type { TerminalService } from "./service.ts";
import type { ToolFeed } from "./toolfeed.ts";

export interface TerminalApiDeps {
  terminal: TerminalService;
  /** the signed-in owner login of the proxied request, or null */
  owner?: (req: http.IncomingMessage) => string | null;
  /** R38: the agents' tool calls of this machine (GET /mission/api/terminal/calls, POST .../calls/<id>/decide). */
  feed?: ToolFeed;
}

const STATUS: Record<string, number> = { E_BAD_REQUEST: 400, E_UNAUTHENTICATED: 401, E_NOT_FOUND: 404, E_CONFLICT: 409, E_UNAVAILABLE: 503 };
const BASE = "/mission/api/terminal";
const CALLS = "/mission/api/terminal/calls";
const CALL_ONE_RE = /^\/mission\/api\/terminal\/calls\/([^/]+)$/;
const CALL_DECIDE_RE = /^\/mission\/api\/terminal\/calls\/([^/]+)\/decide$/;
const DECIDE_RE = /^\/mission\/api\/terminal\/([^/]+)\/decide$/;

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
  try {
    const v = JSON.parse(raw);
    if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    /* fall through */
  }
  throw fail("E_BAD_REQUEST", "JSON body must be an object");
}

/** Serve the terminal routes; false when the path is not one of them. */
export async function handleTerminal(deps: TerminalApiDeps, req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
  const url = new URL(req.url || "/", "http://mission.local");
  const cm = CALL_DECIDE_RE.exec(url.pathname);
  const c1 = cm ? null : CALL_ONE_RE.exec(url.pathname);
  const isCalls = url.pathname === CALLS || !!cm || !!c1;
  const dm = isCalls ? null : DECIDE_RE.exec(url.pathname);
  if (url.pathname !== BASE && !dm && !isCalls) return false;
  try {
    const hdr = req.headers["trellis-login"];
    const login = deps.owner ? deps.owner(req) : typeof hdr === "string" && hdr.trim() ? hdr.trim() : null;
    if (!login) throw fail("E_UNAUTHENTICATED", "no owner login");
    if (isCalls) {
      const feed = deps.feed;
      if (!feed) throw fail("E_NOT_FOUND", "no tool-call feed on this node");
      if (cm) {
        if (req.method !== "POST") throw fail("E_BAD_REQUEST", "method not allowed");
        const b = await readBody(req);
        json(res, 200, await feed.decide(decodeURIComponent(cm[1]!), b.decision as "approve" | "deny"));
        return true;
      }
      if (c1) {
        if (req.method !== "GET") throw fail("E_BAD_REQUEST", "method not allowed");
        await feed.refresh().catch(() => false);
        const call = feed.get(decodeURIComponent(c1[1]!));
        if (!call) throw fail("E_NOT_FOUND", "no such tool call");
        const lite = url.searchParams.get("lite") === "1" || url.searchParams.get("lite") === "true";
        if (lite) {
          const { result: _result, ...rest } = call;
          json(res, 200, { call: rest });
          return true;
        }
        json(res, 200, { call });
        return true;
      }
      if (req.method !== "GET") throw fail("E_BAD_REQUEST", "method not allowed");
      await feed.refresh().catch(() => false);
      const q = url.searchParams;
      const lite = q.get("lite") === "1" || q.get("lite") === "true";
      json(res, 200, { calls: feed.list({ mission: q.get("mission") || undefined, node: q.get("node") || undefined, after: q.get("after") || undefined, lite }) });
      return true;
    }
    if (dm) {
      if (req.method !== "POST") throw fail("E_BAD_REQUEST", "method not allowed");
      const b = await readBody(req);
      json(res, 200, await deps.terminal.decide({ request_id: decodeURIComponent(dm[1]!), decision: b.decision as "approve" | "deny", by: login }));
      return true;
    }
    if (req.method === "GET") {
      json(res, 200, { rows: deps.terminal.list(url.searchParams.get("after") || undefined) });
      return true;
    }
    if (req.method !== "POST") throw fail("E_BAD_REQUEST", "method not allowed");
    const b = await readBody(req);
    json(res, 200, await deps.terminal.request({ node: b.node as string, command: b.command as string, by: login }));
    return true;
  } catch (err) {
    const code = err && typeof err === "object" && "code" in err && typeof err.code === "string" ? err.code : "E_INTERNAL";
    json(res, STATUS[code] ?? 500, { error: { code, message: err instanceof Error ? err.message : code, retryable: false } });
    return true;
  }
}
