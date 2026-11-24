// GET /mission/api/machines (specs/010-ops-setup/tasks.md "HTTP shapes"). T121 stub; T125 builds the machine list.

import type http from "node:http";

import { sendJSON, type OpsDeps } from "./index.ts";

export async function handleMachines(_deps: OpsDeps, _req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  sendJSON(res, 501, { error: "E_UNAVAILABLE" });
}
