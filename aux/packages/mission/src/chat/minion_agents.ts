// R45 (minion page): the "Talk to" picker on a minion. The page lists this machine's own task agents and sends an
// instruction to one running here through the runner's steer (the same path as the overlord's task.steer).
//   GET  /mission/api/minion/agents  -> { agents: [{to, name, machine, node, task_id, title, state, running, mission_id, block_detail}] }
//   POST /mission/api/minion/steer   {task_id, text} -> {ok:true} | 409 {error:{message}} when the task is not running
import type http from "node:http";

export interface MinionAgentTask {
  task_id: string;
  title: string;
  state: string;
  mission_id?: string;
  /** R86: the plain line for why the task stopped ("Ran out of time on step 2 of 5 (...) after 50 minutes"), when it is blocked. */
  block_detail?: string;
}

export interface MinionAgentsOptions {
  tasks: () => Promise<MinionAgentTask[]>;
  steer: (p: { task_id: string; text: string; by: string }) => Promise<unknown>;
  login?: () => string;
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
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
      json(res, 200, { agents: [...agents.filter((a) => a.running), ...agents.filter((a) => !a.running)] });
      return true;
    }
    if (path === "/mission/api/minion/steer" && req.method === "POST") {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
      let b: { task_id?: unknown; text?: unknown } = {};
      try {
        b = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as typeof b;
      } catch {
        return json(res, 400, { error: { code: "E_BAD_REQUEST", message: "invalid JSON body" } }), true;
      }
      const text = typeof b.text === "string" ? b.text.trim() : "";
      const task = (await o.tasks()).find((t) => t.task_id === b.task_id);
      if (!text || !task) return json(res, 400, { error: { code: "E_BAD_REQUEST", message: "task_id of a task on this machine and a text are needed" } }), true;
      if (task.state !== "running") {
        return json(res, 409, { error: { code: "E_CONFLICT", message: `This agent has no running task ("${task.title}" is ${task.state}). Start it again from the Operation page.` } }), true;
      }
      await o.steer({ task_id: task.task_id, text, by: `human:${o.login?.() ?? "owner"}` });
      json(res, 200, { ok: true });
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
