// R34 (v0.10.5): aux-node HTTP /ops/restart handler (for minion page) and agent tool restart bridge.
import type { IncomingMessage, ServerResponse } from "node:http";

export type CoreCaller = <T = unknown>(method: string, params?: Record<string, unknown>) => Promise<T>;

export interface RestartHttpDeps {
  coreCall: CoreCaller;
  role?: "overlord" | "minion";
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const raw = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(raw),
  });
  res.end(raw);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > 4096) throw Object.assign(new Error("request body too large"), { code: "E_BAD_REQUEST" });
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return {};
  const parsed = JSON.parse(text);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw Object.assign(new Error("request body must be a JSON object"), { code: "E_BAD_REQUEST" });
  }
  return parsed as Record<string, unknown>;
}

function errorStatus(err: unknown): { status: number; code: string; message: string } {
  const e = err as { code?: string; message?: string } | null | undefined;
  const code = typeof e?.code === "string" ? e.code : "E_INTERNAL";
  const message = typeof e?.message === "string" && e.message ? e.message : String(err);
  if (code === "E_BAD_REQUEST") return { status: 400, code, message };
  if (code === "E_FORBIDDEN") return { status: 403, code, message };
  if (code === "E_NOT_FOUND") return { status: 404, code, message };
  if (code === "E_CONFLICT") return { status: 409, code, message };
  if (code === "E_UNAVAILABLE") return { status: 503, code, message };
  return { status: 500, code, message };
}

/** HTTP handler for GET/POST /ops/restart on aux-node (used by the minion page). */
export function createRestartHttpHandler(deps: RestartHttpDeps) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    const url = (req.url || "").split("?")[0];
    if (url !== "/ops/restart") return false;

    if (req.method === "GET") {
      sendJson(res, 200, { ok: true, role: deps.role ?? "minion" });
      return true;
    }

    if (req.method !== "POST") {
      sendJson(res, 405, { error: "E_BAD_REQUEST", message: "method not allowed" });
      return true;
    }

    try {
      const body = await readJsonBody(req);
      const target = typeof body.target === "string" ? body.target.trim().toLowerCase() : "";
      if (target !== "aux" && target !== "all") {
        sendJson(res, 400, { error: "E_BAD_REQUEST", message: "restart target must be 'aux' or 'all'" });
        return true;
      }
      const node = typeof body.node === "string" ? body.node.trim() : "";
      const reason = typeof body.reason === "string" ? body.reason.trim() : "owner requested via UI";
      const result = await deps.coreCall("node.restart", {
        target,
        ...(node ? { node } : {}),
        reason,
      });
      sendJson(res, 200, result);
      return true;
    } catch (err) {
      const { status, code, message } = errorStatus(err);
      sendJson(res, status, { error: code, message });
      return true;
    }
  };
}

/** Bridge for @trellis/tools `trellis_restart` -> core `node.restart`. */
export function createToolRestartBridge(coreCall: CoreCaller) {
  return async (req: { target: "aux" | "all"; node?: string }) => {
    return await coreCall<{ ok: boolean; target: string; node?: string; message?: string }>("node.restart", {
      target: req.target,
      ...(req.node ? { node: req.node } : {}),
      reason: "agent tool trellis_restart",
    });
  };
}
