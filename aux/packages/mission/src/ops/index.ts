// Operations pages API (specs/010-ops-setup/tasks.md "HTTP shapes", wave 0 item 6): GET /mission/api/machines (T125)
// and GET /mission/api/approvals (T126) behind the /mission/ proxy (owner-only by the core). T121: routing + 501 stubs.

import type http from "node:http";

import type { MissionChat } from "../chat/api.ts";
import type { KanbanProjection } from "../kanban/project.ts";
import { handleApprovals } from "./approvals.ts";
import { handleMachines } from "./machines.ts";

/** What the ops handlers read: the core's fleet.status, the kanban projection and the mission chat. */
export interface OpsDeps {
  fleetStatus: () => Promise<unknown>;
  kanban: KanbanProjection;
  chat: MissionChat;
  now?: () => number;
}

export interface Ops {
  /** Answers the request and returns true when it is an ops route; false leaves it to the next handler. */
  http(req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean>;
}

export function sendJSON(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

export function createOps(deps: OpsDeps): Ops {
  return {
    async http(req, res) {
      if (req.method !== "GET") return false;
      const path = new URL(req.url ?? "/", "http://ops").pathname;
      if (path === "/mission/api/machines") {
        await handleMachines(deps, req, res);
        return true;
      }
      if (path === "/mission/api/approvals") {
        await handleApprovals(deps, req, res);
        return true;
      }
      return false;
    },
  };
}
