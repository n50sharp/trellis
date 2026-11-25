// Routes GET and PUT /mission/api/team (spec 015, tasks.md 'HTTP shapes').
import type http from "node:http";
import type { Team } from "./team.ts";

export interface TeamApiDeps {
  team: Team;
}

const PATH = "/mission/api/team";
const STATUS: Record<string, number> = { E_BAD_REQUEST: 400, E_CONFLICT: 409 };

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

/** Serve GET and PUT /mission/api/team; false when the path is not this route. */
export async function handleTeam(deps: TeamApiDeps, req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
  const url = new URL(req.url || "/", "http://mission.local");
  if (url.pathname !== PATH) return false;
  try {
    if (req.method === "GET") {
      json(res, 200, await deps.team.list());
      return true;
    }
    if (req.method !== "PUT") {
      json(res, 405, { error: { code: "E_BAD_REQUEST", message: "method not allowed", retryable: false } });
      return true;
    }
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    let body: { members?: Array<{ member_id?: string; name: string }> };
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    } catch {
      throw Object.assign(new Error("invalid JSON body"), { code: "E_BAD_REQUEST" });
    }
    json(res, 200, await deps.team.save({ members: body.members as Array<{ member_id?: string; name: string }> }));
    return true;
  } catch (err) {
    const code = err && typeof err === "object" && "code" in err && typeof err.code === "string" ? err.code : "E_INTERNAL";
    json(res, STATUS[code] ?? 500, { error: { code, message: err instanceof Error ? err.message : code, retryable: false } });
    return true;
  }
}
