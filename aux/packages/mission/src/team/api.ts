// Routes GET and PUT /mission/api/team (spec 015, tasks.md 'HTTP shapes').
import type http from "node:http";
import type { Team } from "./team.ts";
import { fail, readJsonObject, sendError, sendJson } from "../http.ts";

export interface TeamApiDeps {
  team: Team;
}

const PATH = "/mission/api/team";

/** Serve GET and PUT /mission/api/team; false when the path is not this route. */
export async function handleTeam(deps: TeamApiDeps, req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
  const url = new URL(req.url || "/", "http://mission.local");
  if (url.pathname !== PATH) return false;
  try {
    if (req.method === "GET") {
      sendJson(res, 200, await deps.team.list());
      return true;
    }
    if (req.method !== "PUT") {
      sendError(res, fail("E_BAD_REQUEST", "method not allowed", 405), { retryable: false });
      return true;
    }
    const body = await readJsonObject(req);
    sendJson(res, 200, await deps.team.save({ members: body.members as Array<{ member_id?: string; name: string }> }));
    return true;
  } catch (err) {
    sendError(res, err, { retryable: false });
    return true;
  }
}
