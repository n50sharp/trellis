// The "Talk to" picker on a minion. The page lists this machine's own task agents and sends an
// instruction to one running here through the runner's steer (the same path as the overlord's task.steer).
//   GET  /mission/api/minion/agents  -> { agents: [{to, name, machine, node, task_id, title, state, running, mission_id, block_detail}] }
//   POST /mission/api/minion/steer   {task_id, text} -> {ok:true} | 409 {error:{message}} when the task is not running
import type http from "node:http";
import { fail, readJsonObject, sendError, sendJson } from "../http.ts";

export interface MinionAgentTask {
  task_id: string;
  title: string;
  state: string;
  mission_id?: string;
  /** The plain line for why the task stopped ("Ran out of time on step 2 of 5 (...) after 50 minutes"), when it is blocked. */
  block_detail?: string;
}

export interface MinionAgentsOptions {
  tasks: () => Promise<MinionAgentTask[]>;
  steer: (p: { task_id: string; text: string; by: string }) => Promise<unknown>;
  login?: () => string;
}

/** Serve the two routes; false when the path is not one of them. */
export function createMinionAgentsHttp(o: MinionAgentsOptions): (req: http.IncomingMessage, res: http.ServerResponse) => Promise<boolean> {
  return async (req, res) => {
    const path = new URL(req.url || "/", "http://minion.local").pathname;
    if (path === "/mission/api/minion/agents" && req.method === "GET") {
      const list = await o.tasks();
      const agents = list.map((t) => ({
        to: `task:${t.task_id}`,
        name: "this machine",
        machine: "minion",
        node: null,
        task_id: t.task_id,
        title: t.title || t.task_id,
        state: t.state,
        running: t.state === "running",
        ...(t.mission_id ? { mission_id: t.mission_id } : {}),
        ...(t.block_detail ? { block_detail: t.block_detail } : {}),
      }));
      sendJson(res, 200, { agents: [...agents.filter((a) => a.running), ...agents.filter((a) => !a.running)] });
      return true;
    }
    if (path === "/mission/api/minion/steer" && req.method === "POST") {
      let b: Record<string, unknown>;
      try {
        b = await readJsonObject(req);
      } catch (err) {
        return sendError(res, err), true;
      }
      const text = typeof b.text === "string" ? b.text.trim() : "";
      const task = (await o.tasks()).find((t) => t.task_id === b.task_id);
      if (!text || !task) return sendError(res, fail("E_BAD_REQUEST", "task_id of a task on this machine and a text are needed", 400)), true;
      if (task.state !== "running") {
        return sendError(res, fail("E_CONFLICT", `This agent has no running task ("${task.title}" is ${task.state}). Start it again from the Operation page.`, 409)), true;
      }
      await o.steer({ task_id: task.task_id, text, by: `human:${o.login?.() ?? "owner"}` });
      sendJson(res, 200, { ok: true });
      return true;
    }
    return false;
  };
}

/** The steer of this process's own mission runner (set by missions.ts on a minion, read by the minion page wiring). */
let localSteer: MinionAgentsOptions["steer"] | null = null;
export function setLocalSteer(fn: MinionAgentsOptions["steer"] | null): void {
  localSteer = fn;
}
export function steerLocal(p: { task_id: string; text: string; by: string }): Promise<unknown> {
  if (!localSteer) return Promise.reject(new Error("this machine has no running mission runner to take instructions"));
  return localSteer(p);
}
