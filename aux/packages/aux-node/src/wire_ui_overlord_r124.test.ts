// R124 (Kheira v1.0.7): the overlord page's Agent Chat shows what the agent does, step by step, on the chat's existing poll,
// through the wired chain wireUiOverlord({ runTurn: overlordRunTurn(turns), control, approvals }) -> GET/POST /mission/api/assist.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { FleetDelivery } from "./fleet.ts";
import { assistControlFromTurns } from "../../mission/src/assist/control.ts";
import { createChatApprovals } from "../../mission/src/assist/approvals.ts";
import { agentControlOf, overlordRunTurn } from "./wire_turns.ts";
import { wireUiOverlord } from "./wire_ui_overlord.ts";

class Core {
  async call<T>(method: string): Promise<T> {
    if (method === "core.hello") return { node_id: "ov.example.test" } as T;
    if (method === "fleet.status") return { nodes: [], health: [] } as T;
    return {} as T;
  }
  subscribe(_kinds: string[], _cb: (d: FleetDelivery) => void) { return () => {}; }
  async ledgerAppend(events: Array<{ kind: string }>) { return events.map((_, i) => ({ event_id: `e${i}`, seq: i + 1, hash: "h" })); }
  async ledgerRead() { return []; }
  async ledgerReadImported() { return []; }
  async reply() {}
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Ev = { type?: string; data?: Record<string, unknown> };

test("R124 overlord: live lines on the poll in order, steer and approval too, folded onto the reply, password never shown", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r124-ov-"));
  const approvals = createChatApprovals({ decide: async () => undefined });
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let reached = false;
  const fakeTurns = {
    listAgents: async () => ["overlord-assist"],
    async turn(_agent: string, _prompt: string, o?: { session_id?: string; onEvent?: (e: Ev) => void }) {
      const ev = o?.onEvent ?? (() => undefined);
      const call = (id: string, tool: string, args: unknown, ok: boolean, summary = ""): void => {
        ev({ type: "tool_execution_start", data: { tool_call_id: id, tool, args } });
        ev({ type: "tool_execution_end", data: { tool_call_id: id, ok, summary, duration_ms: 2 } });
      };
      call("1", "skill_view", { name: "Turn on live flight" }, true);
      call("2", "pane_act", { pane_id: "p", kind: "click", text: "Live Flights" }, true);
      approvals.notice({ request_id: "ap1", state: "pending", pane_id: "p", step: 3, kind: "click", label: "Book the flight", summary: "", wait_ms: 60_000, deadline: Date.now() + 60_000 });
      reached = true;
      await gate;
      call("3", "pane_act", { pane_id: "p", kind: "type", ref: "e7", text: "hunter2-Secret!" }, false, "E_NOT_FOUND: no field e7");
      return { text: JSON.stringify({ say: "All set.", patch: null }), stop_reason: "end" };
    },
    async cancel() {},
    async steer() { return { ok: true, queued: "steer" } as never; },
    async btw() { return ""; },
  };
  const port = new Core();
  const ui = wireUiOverlord({
    port: port as never, append: async () => [], router: {}, ledger: port as never, fleetStatus: async () => ({ nodes: [], health: [] }),
    config: {}, onError: (e: unknown) => { throw e; }, configDir: dir, stateDir: dir,
    runTurn: overlordRunTurn(fakeTurns as never), control: assistControlFromTurns(agentControlOf(fakeTurns as never), "overlord-assist"), approvals,
  } as never);
  const server = http.createServer((req, res) => void ui.http(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api`;
  const H = { "content-type": "application/json", "Trellis-Login": "alice" };
  const poll = async () => (await (await fetch(`${base}/assist?screen=operate&mission_id=m1`, { headers: H })).json()) as { working?: boolean; steps?: Array<{ text: string }>; messages: Array<{ role: string; steps?: unknown[] }> };
  try {
    const asking = fetch(`${base}/assist`, { method: "POST", headers: H, body: JSON.stringify({ screen: "operate", text: "turn on live flights", mission_id: "m1" }) }).then((r) => r.json() as Promise<{ say: string; steps?: Array<{ text: string }> }>);
    for (let i = 0; i < 300 && !reached; i++) await sleep(10);
    assert.ok(reached, "the turn never started");
    const live = await poll();
    assert.equal(live.working, true);
    assert.deepEqual(live.steps!.map((s) => s.text), ["opened skill: Turn on live flight", "done", "clicked Live Flights", "done", "waiting for your approval: Book the flight"]);
    const steer = await fetch(`${base}/assist/command`, { method: "POST", headers: H, body: JSON.stringify({ screen: "operate", mission_id: "m1", command: "steer", text: "use the cheaper one" }) });
    assert.equal(steer.status, 200);
    assert.equal((await poll()).steps!.at(-1)!.text, "got your guidance: use the cheaper one");
    release();
    const done = await asking;
    assert.match(done.say, /All set\./);
    assert.deepEqual(done.steps!.slice(-2).map((s) => s.text), ["typed into item e7", "failed: no field e7"]);
    assert.ok(!JSON.stringify(done).includes("hunter2"));
    const after = await poll();
    assert.equal(after.steps, undefined, "no live lines once the turn ended");
    assert.equal(after.messages.find((m) => m.role === "agent" && m.steps)?.steps?.length, 8, "the reply keeps its steps for folding");
  } finally {
    release();
    server.close();
    await sleep(20);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
