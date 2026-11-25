// Routes POST and GET /mission/api/assist (spec 015).
// STUB(T197): answers false (not handled) until T197 builds the routes.
import type http from "node:http";
import type { Assist } from "./assist.ts";

export interface AssistApiDeps {
  assist: Assist;
  owner: (req: http.IncomingMessage) => string | null;
}

export async function handleAssist(_req: http.IncomingMessage, _res: http.ServerResponse, _deps: AssistApiDeps): Promise<boolean> {
  return false;
}
