// GET /mission/api/approvals?state=pending|all (specs/010-ops-setup/tasks.md "HTTP shapes"). T121 stub; T126 lists them.

import type http from "node:http";

import { sendJSON, type OpsDeps } from "./index.ts";

export async function handleApprovals(_deps: OpsDeps, _req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  sendJSON(res, 501, { error: "E_UNAVAILABLE" });
}
