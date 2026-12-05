// R123: Agent Chat /stop, /steer and /btw on the overlord page reach the real agent runtime through the wired chain:
// wireUiOverlord({ runTurn: overlordRunTurn(turns), control: assistControlFromTurns(agentControlOf(turns), "overlord-assist") }) -> POST /mission/api/assist/command.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { FleetDelivery } from "./fleet.ts";
import { assistControlFromTurns } from "../../mission/src/assist/control.ts";
import { agentControlOf, overlordRunTurn } from "./wire_turns.ts";
import { wireUiOverlord } from "./wire_ui_overlord.ts";

class Core {
  async call<T>(method: string, _params?: unknown): Promise<T> {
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

async function setup(opts: { steerResult?: { queued?: string } | undefined } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r123-ov-"));
  const turnCalls: Array<{ agent: string; prompt: string; session_id?: string }> = [];
  const cancels: Array<[string, string]> = [];
  const steers: Array<[string, string, string, string]> = [];
  const btws: Array<[string, string, string]> = [];
  let release!: (text: string) => void;
  let gate = new Promise<string>((r) => { release = r; });
  const fakeTurns = {
    listAgents: async () => ["overlord-assist"],
    async turn(agent: string, prompt: string, o?: { session_id?: string }) {
      turnCalls.push({ agent, prompt, ...(o?.session_id ? { session_id: o.session_id } : {}) });
      const text = await gate;
      return { text, stop_reason: "end" };
    },
    async cancel(agent: string, sid: string) { cancels.push([agent, sid]); },
    async steer(agent: string, sid: string, text: string, by: string) { steers.push([agent, sid, text, by]); return opts.steerResult as never; },
    async btw(agent: string, sid: string, q: string) { btws.push([agent, sid, q]); return `side answer to ${q}`; },
  };
  const port = new Core();
  const ui = wireUiOverlord({
    port: port as never, append: async () => [], router: {}, ledger: port as never, fleetStatus: async () => ({ nodes: [], health: [] }),
    config: {}, onError: (e: unknown) => { throw e; }, configDir: dir, stateDir: dir,
    runTurn: overlordRunTurn(fakeTurns as never), control: assistControlFromTurns(agentControlOf(fakeTurns as never), "overlord-assist"),
  } as never);
  const server = http.createServer((req, res) => void ui.http(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api`;
  const H = { "content-type": "application/json", "Trellis-Login": "alice" };
  const history = async () => ((await (await fetch(`${base}/assist?screen=operate&mission_id=m1`, { headers: H })).json()) as { messages: Array<{ role: string; text: string; side?: boolean }> }).messages;
  const ask = (text: string) => fetch(`${base}/assist`, { method: "POST", headers: H, body: JSON.stringify({ screen: "operate", text, mission_id: "m1" }) }).then(async (r) => ({ status: r.status, body: (await r.json()) as any }));
  const command = (body: Record<string, unknown>, headers: Record<string, string> = H) =>
    fetch(`${base}/assist/command`, { method: "POST", headers, body: JSON.stringify({ screen: "operate", mission_id: "m1", ...body }) }).then(async (r) => ({ status: r.status, body: (await r.json()) as any }));
  const blocked = async () => {
    for (let i = 0; i < 300 && turnCalls.length === 0; i++) await sleep(10);
    assert.ok(turnCalls.length > 0, "the ask never reached turns.turn");
    return turnCalls[0]!;
  };
  const close = async () => { release(JSON.stringify({ say: "cleanup", patch: null })); server.close(); await sleep(20); fs.rmSync(dir, { recursive: true, force: true }); };
  void gate;
  return { turnCalls, cancels, steers, btws, release: (t: string) => release(t), history, ask, command, blocked, close };
}

test("R123 overlord: /steer while an ask runs reaches turns.steer in the SAME session as the blocked turn", async () => {
  const t = await setup();
  try {
    const pending = t.ask("do the long thing");
    const turn = await t.blocked();
    assert.equal(turn.agent, "overlord-assist");
    assert.ok(turn.session_id, "the turn runs in a session");
    const r = await t.command({ command: "steer", text: "use the blue one" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.say, "steering: use the blue one");
    assert.deepEqual(t.steers, [["overlord-assist", turn.session_id!, "use the blue one", "alice"]]);
    t.release(JSON.stringify({ say: "done", patch: null }));
    await pending;
  } finally { await t.close(); }
});

test("R123 overlord: /steer answered with queued follow_up says it is kept for the next turn", async () => {
  const t = await setup({ steerResult: { queued: "follow_up" } });
  try {
    const pending = t.ask("do the long thing");
    const turn = await t.blocked();
    const r = await t.command({ command: "steer", text: "later please" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.match(r.body.say, /steering: later please \(kept for the next turn\)/);
    assert.equal(t.steers[0]![1], turn.session_id);
    t.release(JSON.stringify({ say: "done", patch: null }));
    await pending;
  } finally { await t.close(); }
});

test("R123 overlord: /btw while the turn is blocked calls turns.btw, answer is a side note in history, never in the blocked turn", async () => {
  const t = await setup();
  try {
    const pending = t.ask("do the long thing");
    const turn = await t.blocked();
    const r = await t.command({ command: "btw", text: "what colour is it?" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.say, "side answer to what colour is it?");
    assert.equal(r.body.side, true);
    assert.deepEqual(t.btws, [["overlord-assist", turn.session_id!, "what colour is it?"]]);
    const h = await t.history();
    const owner = h.find((m) => m.role === "owner" && m.text === "/btw what colour is it?");
    const ans = h.find((m) => m.role === "agent" && m.text === "side answer to what colour is it?");
    assert.ok(owner && owner.side === true, JSON.stringify(h));
    assert.ok(ans && ans.side === true, JSON.stringify(h));
    assert.ok(!t.turnCalls[0]!.prompt.includes("what colour is it?"), "the blocked turn's prompt never has the question");
    assert.equal(t.turnCalls.length, 1, "no extra agent turn for the side question");
    t.release(JSON.stringify({ say: "done", patch: null }));
    await pending;
  } finally { await t.close(); }
});

test("R123 overlord: /stop cancels the live turn; the late answer of the cancelled turn never lands in the chat", async () => {
  const t = await setup();
  try {
    const pending = t.ask("do the long thing");
    const turn = await t.blocked();
    const r = await t.command({ command: "stop", text: "" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(t.cancels, [["overlord-assist", turn.session_id!]]);
    assert.equal(r.body.kind, "stop");
    t.release(JSON.stringify({ say: "LATE ANSWER FROM CANCELLED TURN", patch: null }));
    const a = await pending;
    assert.equal(a.status, 200, JSON.stringify(a.body));
    assert.equal(a.body.say, "Stopped.");
    const h = await t.history();
    assert.ok(h.some((m) => m.role === "owner" && m.text === "/stop"), "history is read for the right chat: " + JSON.stringify(h));
    assert.ok(!h.some((m) => m.text.includes("LATE ANSWER")), JSON.stringify(h));
  } finally { await t.close(); }
});

test("R123 overlord: a bad command is 400 and no login is 401", async () => {
  const t = await setup();
  try {
    const bad = await t.command({ command: "explode", text: "x" });
    assert.equal(bad.status, 400, JSON.stringify(bad.body));
    const none = await t.command({ command: "stop" }, { "content-type": "application/json" });
    assert.equal(none.status, 401, JSON.stringify(none.body));
    assert.equal(t.cancels.length, 0);
  } finally { await t.close(); }
});
