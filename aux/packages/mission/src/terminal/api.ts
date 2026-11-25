// Routes POST /mission/api/terminal, POST /mission/api/terminal/<id>/decide, GET /mission/api/terminal (spec 015).
// STUB(T200): answers false (not handled) until T200 builds the routes.
import type http from "node:http";
import type { TerminalService } from "./service.ts";

export interface TerminalApiDeps {
  terminal: TerminalService;
  owner: (req: http.IncomingMessage) => string | null;
}

export async function handleTerminal(_req: http.IncomingMessage, _res: http.ServerResponse, _deps: TerminalApiDeps): Promise<boolean> {
  return false;
}
