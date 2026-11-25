// /mission/api/updates routes (spec 013 HTTP shapes): GET status, POST rollout (one click).
import type http from "node:http";
import type { UpdateRollout } from "./rollout.ts";

export interface UpdatesDeps {
  /** core call port (fleet-wide, injected by the wire file) */
  call?: (method: string, params?: unknown) => Promise<unknown>;
  rollout?: UpdateRollout;
  /** who clicked (owner login), default "owner" */
  by?: (req: http.IncomingMessage) => string;
  [port: string]: unknown;
}

function send(res: http.ServerResponse, code: number, body: unknown): void {
  const s = JSON.stringify(body);
  res.writeHead(code, { "content-type": "application/json" });
  res.end(s);
}

async function readJson(req: http.IncomingMessage): Promise<Record<string, any>> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const t = Buffer.concat(chunks).toString("utf8");
  return t ? JSON.parse(t) : {};
}

/** Answers its routes and returns true, false for any other path. */
export async function handleUpdates(deps: UpdatesDeps, req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
  const url = new URL(req.url ?? "/", "http://x");
  const p = url.pathname;
  if (p !== "/mission/api/updates" && p !== "/mission/api/updates/rollout") return false;
  const ro = deps.rollout;
  if (!ro) { send(res, 503, { ok: false, error: "E_UNAVAILABLE" }); return true; }
  try {
    if (p === "/mission/api/updates" && req.method === "GET") {
      send(res, 200, await ro.status());
    } else if (p === "/mission/api/updates/rollout" && req.method === "POST") {
      const b = await readJson(req);
      if (typeof b["version"] !== "string") { send(res, 400, { ok: false, error: "version required" }); return true; }
      const r = await ro.rollout({
        version: b["version"],
        ...(Array.isArray(b["nodes"]) ? { nodes: b["nodes"] as string[] } : {}),
        by: deps.by?.(req) ?? "owner",
      });
      send(res, r.ok ? 200 : 409, r);
    } else {
      send(res, 405, { ok: false, error: "method not allowed" });
    }
  } catch (e) {
    send(res, 500, { ok: false, error: String((e as Error).message ?? e) });
  }
  return true;
}
