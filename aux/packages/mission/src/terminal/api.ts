// Routes POST /mission/api/terminal, POST /mission/api/terminal/<id>/decide, GET /mission/api/terminal?after= (spec 015
// tasks.md 'HTTP shapes'). The owner is the proxied login (Trellis-Login), as trust/api.ts. T200.
import type http from "node:http";
import type { TerminalService } from "./service.ts";

export interface TerminalApiDeps {
  terminal: TerminalService;
  /** the signed-in owner login of the proxied request, or null */
  owner?: (req: http.IncomingMessage) => string | null;
}

const STATUS: Record<string, number> = { E_BAD_REQUEST: 400, E_UNAUTHENTICATED: 401, E_NOT_FOUND: 404, E_CONFLICT: 409 };
const BASE = "/mission/api/terminal";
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
  const dm = DECIDE_RE.exec(url.pathname);
  if (url.pathname !== BASE && !dm) return false;
  try {
    const hdr = req.headers["trellis-login"];
    const login = deps.owner ? deps.owner(req) : typeof hdr === "string" && hdr.trim() ? hdr.trim() : null;
    if (!login) throw fail("E_UNAUTHENTICATED", "no owner login");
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
