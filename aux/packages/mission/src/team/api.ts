// Routes GET and PUT /mission/api/team (spec 015).
// STUB(T199): answers false (not handled) until T199 builds the routes.
import type http from "node:http";
import type { Team } from "./team.ts";

export interface TeamApiDeps {
  team: Team;
  owner: (req: http.IncomingMessage) => string | null;
}

export async function handleTeam(_req: http.IncomingMessage, _res: http.ServerResponse, _deps: TeamApiDeps): Promise<boolean> {
  return false;
}
