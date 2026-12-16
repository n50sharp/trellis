// Card t_72e96490 (R76): the REAL overlord UI wiring with a fake core, a fake clock, a fake op runner on the main machine's
// pane controller and the fast.json settings: a watch job on the main machine learns a plan once, then its ticks cost no
// model call; with the fast path off every tick is an agent turn as before.
import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import type { FleetDelivery } from "./fleet.ts";
import { wireUiOverlord } from "./wire_ui_overlord.ts";

const TAKE = JSON.stringify({ say: "Watching.", take_work: { machine: "main machine", instruction: "watch the load of this machine", watch: { every_minutes: 1 }, report_when: "the load stays above 8" } });
const PLAN = JSON.stringify({
  read: { app: "https://vaos.example.test", op: "machine_load", args: {} },
  extract: "load.one",
  rule: { kind: "threshold", field: "load.one", cmp: ">", value: 8, for_checks: 2 },
});
const SAY = '{"say":"Done.","patch":null}';
const QUIET = '{"met":false,"status":"quiet"}';

async function build(o: { mode: "off" | "shadow" | "on"; plan: string; checks: string[]; loads: number[] }) {
  const calls: Array<{ method: string; params: any }> = [];
  const subs: Array<{ kinds: string[]; cb: (d: FleetDelivery) => void }> = [];
  const core = {
    calls, subs,
    async hello() { return { role: "overlord" }; },
    async call<T>(method: string, params?: any): Promise<T> {
      calls.push({ method, params });
      if (method === "fleet.status") return { nodes: [], health: [] } as T;
      if (method === "core.hello") return { node_id: "ov.example.test" } as T;
      return {} as T;
    },
    subscribe(kinds: string[], cb: (d: FleetDelivery) => void) { subs.push({ kinds, cb }); return () => {}; },
    async ledgerAppend() { return []; }, async ledgerRead() { return []; }, async ledgerReadImported() { return []; }, async reply() {},
  };
  let t = Date.parse("2026-12-01T10:00:00Z");
  let timers: Array<{ at: number; fn: () => void }> = [];
  const advance = async (ms: number) => {
    const end = t + ms;
    for (;;) {
      const next = timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      timers = timers.filter((x) => x !== next);
      t = Math.max(t, next.at);
      next.fn();
      for (let i = 0; i < 60; i++) await new Promise((r) => setImmediate(r));
    }
    t = end;
  };
  const findings: string[] = [];
  const router = {
    selection: { get: () => ({ id: "M1", name: "Watch" }) },
    missionStatus: () => ({ task_states: [], findings: [] }),
    getPlan: async () => ({ mission: { mission_id: "M1", name: "Watch", state: "running", objective: "watch", sub_objectives: [], apps: [], success_criteria: [] }, plan: { steps: [] } }),
    async takeWork() { return { task_id: "T1", created: true, was: "running", state: "running" }; },
    async recordFinding(i: any) { findings.push(i.text); return {}; },
    async cancelWorkTask() {},
  };
  const prompts: string[] = [];
  const opCalls: Array<Record<string, unknown>> = [];
  const loads = [...o.loads];
  const panes = {
    async appOp(req: Record<string, unknown>) {
      opCalls.push(req);
      if (req.action === "list") return [{ name: "machine_load", kind: "read" }];
      const n = loads.shift();
      return n === undefined ? { ok: false, code: "op_http_error", message: "x" } : { ok: true, tagged: { trust: "untrusted", source: "app-op", op: "machine_load", kind: "read", data: { load: { one: n } } } };
    },
  };
  const audits: Array<Record<string, unknown>> = [];
  const checks = [...o.checks];
  let chatTurns = 0;
  // the chat turns, the plan turn and the check turns run side by side: answer by what is asked
  const reply = (prompt: string): string => /You took this watch job/.test(prompt) ? o.plan : /Watch check for the mission job/.test(prompt) ? (checks.shift() ?? QUIET) : ++chatTurns === 1 ? TAKE : SAY;
  const ui = wireUiOverlord({
    port: core as never, append: async () => [], router, ledger: core, fleetStatus: () => core.call("fleet.status"), config: {}, onError: (e) => { throw e; },
    runTurn: (async (a: { prompt: string }) => (prompts.push(a.prompt), { text: reply(a.prompt) })) as never,
    localPanes: panes as never,
    work: { now: () => t, setTimer: (fn, ms) => { const x = { at: t + ms, fn }; timers.push(x); return x; }, clearTimer: (x) => { timers = timers.filter((y) => y !== x); }, selfPollMs: 10 },
    fast: { settings: () => ({ mode: o.mode, readings: "off" }), audit: (p) => { audits.push(p); } },
  });
  const server = http.createServer((req, res) => void ui.http(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api`;
  const H = { "content-type": "application/json", "Trellis-Login": "alice" };
  const ask = async (body: object) => (await (await fetch(`${base}/assist`, { method: "POST", headers: H, body: JSON.stringify({ screen: "operate", ...body }) })).json()) as any;
  const history = async () => ((await (await fetch(`${base}/assist?screen=operate&mission_id=M1`, { headers: H })).json()) as any).messages as Array<{ role: string; text: string }>;
  const close = async () => { server.close(); await ui.close?.(); };
  return { ask, history, advance, close, prompts, opCalls, audits, findings };
}

test("R76: a watch job on the main machine learns its plan once, then a met threshold reaches the chat with no model call", async () => {
  const r = await build({ mode: "on", plan: PLAN, checks: [], loads: [1, 3, 9, 9] });
  try {
    await r.ask({ text: "watch the load of this machine and tell me when it stays above 8", to: "mission", mission_id: "M1" });
    for (let i = 0; i < 80; i++) await new Promise((res) => setImmediate(res)); // the plan turn runs in the background
    const turns = (re: RegExp) => r.prompts.filter((p) => re.test(p)).length;
    assert.equal(turns(/You took this watch job/), 1); // the one plan turn
    assert.match(r.prompts.find((p) => /You took this watch job/.test(p))!, /read ops/);
    assert.equal(r.opCalls.filter((c) => c.action === "list").length, 1); // the op was checked against the learned ops
    assert.equal(r.opCalls.filter((c) => c.action === "call").length, 1); // and read once for real
    await r.advance(60_000);
    await r.advance(60_000);
    assert.equal((await r.history()).filter((m) => /load one is 9/.test(m.text)).length, 0); // the first 9 is not 2 in a row yet
    await r.advance(60_000);
    const msg = (await r.history()).find((m) => m.role === "agent" && /load one is 9, above 8 for 2 checks in a row/.test(m.text));
    assert.ok(msg, JSON.stringify(await r.history()));
    assert.equal(turns(/You took this watch job/), 1); // no plan turn again
    assert.equal(turns(/Watch check for the mission job/), 0); // and no model call for the four checks
    assert.deepEqual(r.opCalls.filter((c) => c.action === "call").map((c) => [c.agentId, c.app, c.op]), Array.from({ length: 4 }, () => ["overlord", "https://vaos.example.test", "machine_load"]));
    assert.equal(r.findings.length, 1);
    assert.ok(r.audits.some((a) => a["use"] === "monitor" && a["outcome"] === "acted"));
  } finally { await r.close(); }
});

test("R76: with the fast path off there is no plan turn, no read, and every tick is an agent turn", async () => {
  const r = await build({ mode: "off", plan: "none", checks: [QUIET, QUIET], loads: [9, 9] });
  try {
    await r.ask({ text: "watch the load of this machine and tell me when it stays above 8", to: "mission", mission_id: "M1" });
    for (let i = 0; i < 40; i++) await new Promise((res) => setImmediate(res));
    const chat = r.prompts.length;
    await r.advance(60_000);
    await r.advance(60_000);
    assert.equal(r.prompts.length, chat + 2);
    assert.match(r.prompts[chat]!, /Watch check for the mission job/);
    assert.equal(r.opCalls.length, 0);
  } finally { await r.close(); }
});
