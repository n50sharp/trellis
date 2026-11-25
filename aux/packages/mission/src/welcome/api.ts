// Routes GET /mission/api/flow, GET and PUT /mission/api/welcome (spec 015).
// STUB(T196): answers false (not handled) until T196 builds the routes.
import type http from "node:http";
import type { Welcome } from "./welcome.ts";
import type { FlowState } from "./flow.ts";

export interface WelcomeApiDeps {
  welcome: Welcome;
  flow: { get(login: string): Promise<FlowState> };
  owner: (req: http.IncomingMessage) => string | null;
}

export async function handleWelcome(_req: http.IncomingMessage, _res: http.ServerResponse, _deps: WelcomeApiDeps): Promise<boolean> {
  return false;
}
