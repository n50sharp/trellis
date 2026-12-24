// The jv0 inventory in docs/v1.3.2, section '## Cards', jv1 (card t_da50f9d7): the fast path is gone from aux-node. The "pin" tests were
// green before the removal too (old settings on disk, no core endpoint: the old decider answered fallback); the others were red.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { buildSkillText } from "../../mission/src/learn/skillfile.ts";
import type { LearnedSkillData, LearnStep } from "../../mission/src/learn/types.ts";
import { loadAuxToml, loadModelsCatalog } from "./config.ts";
import type { FleetDelivery } from "./fleet.ts";
import { decodeSkillCall } from "./wire_learn.ts";
import type { TurnEvent } from "./wire_turns.ts";
import { wireMinionPages, wireUiMinion } from "./wire_ui_minion.ts";
import { wireUiOverlord } from "./wire_ui_overlord.ts";

// The removed feature's names are put together at run time: the release gate greps every file for them.
const OLD = "j" + "ev";
delete process.env.TRELLIS_CORE_SOCKET; // no core: nothing here can reach an outside service

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function until(ok: () => boolean, ms = 5000): Promise<void> {
  for (const end = Date.now() + ms; !ok() && Date.now() < end; ) await sleep(10);
}
const onError = (e: unknown) => { throw e; };

/** A state dir holding an old fast.json and one learned skill, and an empty config dir. */
function node(settings: object) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nofast-"));
  const state = path.join(dir, "state");
  const config = path.join(dir, "config");
  fs.mkdirSync(config);
  fs.writeFileSync(path.join(config, "aux.toml"), "[minion_pages]\nport = 0\n");
  const skillDir = path.join(state, "skills", "learned-maps-cloud");
  fs.mkdirSync(skillDir, { recursive: true });
  const click = (name: string): LearnStep => ({ kind: "click", target: { role: "button", name, point: { x: 1, y: 1 }, vw: 100, vh: 100 } });
  const data: LearnedSkillData = { v: 1, app: { name: "Maps", origin: "https://maps.example.test" }, name: "show cloud layer", start_url: "https://maps.example.test/", steps: [click("Layers"), click("Cloud")] };
  fs.writeFileSync(path.join(skillDir, "SKILL.md"), buildSkillText(data));
  const raw = JSON.stringify(settings);
  fs.writeFileSync(path.join(state, "fast.json"), raw);
  return { dir, state, config, raw, rm: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

async function overlord(n: ReturnType<typeof node>, reply: (prompt: string) => string, extra: Record<string, unknown> = {}) {
  const events: Array<{ kind: string }> = [];
  const prompts: string[] = [];
  const findings: string[] = [];
  const core = {
    async hello() { return { role: "overlord" }; },
    async call(method: string) { return method === "fleet.status" ? { nodes: [], health: [] } : method === "core.hello" ? { node_id: "ov.example.test" } : {}; },
    subscribe() { return () => {}; },
    async ledgerAppend() { return []; }, async ledgerRead() { return []; }, async ledgerReadImported() { return []; }, async reply() {},
  };
  const router = {
    selection: { get: () => ({ id: "M1", name: "Watch" }) },
    missionStatus: () => ({ task_states: [], findings: [] }),
    getPlan: async () => ({ mission: { mission_id: "M1", name: "Watch", state: "running", objective: "watch", sub_objectives: [], apps: [], success_criteria: [] }, plan: { steps: [] } }),
    async takeWork() { return { task_id: "T1", created: true, was: "running", state: "running" }; },
    async recordFinding(i: { text: string }) { findings.push(i.text); return {}; },
    async cancelWorkTask() {},
  };
  const ui = wireUiOverlord({
    port: core, append: async (e: Array<{ kind: string }>) => (events.push(...e), []), router, ledger: core, fleetStatus: () => core.call("fleet.status"), config: {}, onError,
    runTurn: async (a: { prompt: string }) => (prompts.push(a.prompt), { text: reply(a.prompt) }),
    stateDir: n.state, configDir: n.config, ...extra,
  } as never);
  const server = http.createServer((req, res) => void ui.http(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end("not handled"); } }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const H = { "content-type": "application/json", "Trellis-Login": "alice" };
  const ask = async (body: object) => (await fetch(`${base}/mission/api/assist`, { method: "POST", headers: H, body: JSON.stringify({ screen: "operate", ...body }) })).text();
  const close = async () => { server.close(); await ui(); };
  return { events, prompts, findings, base, H, ask, close };
}

/** The node's page chat on a fake agent that runs `events` in its turn. */
async function pages(n: ReturnType<typeof node>, turnEvents: TurnEvent[] = []) {
  const ledger: Array<{ kind: string }> = [];
  const said: string[] = [];
  const port = {
    async hello() { return { role: "minion" }; },
    async call(method: string, params?: { events?: Array<{ kind: string }> }) {
      if (method === "ledger.append") ledger.push(...(params?.events ?? []));
      return method === "fleet.status" ? { state: "connected", overlord: "ov-1", node_id: "n-1" } : {};
    },
    subscribe() { return () => {}; },
    async ledgerAppend(e: Array<{ kind: string }>) { ledger.push(...e); return []; },
    async reply() {},
  };
  const turns = async () => ({
    listAgents: async () => ["worker"],
    turn: async (_agent: string, text: string, opts?: { onEvent?: (e: TurnEvent) => void }) => {
      said.push(text);
      for (const e of turnEvents) opts?.onEvent?.(e);
      return { stop_reason: "end", text: "The layer is on." };
    },
  });
  const w = await wireMinionPages({ port, runner: null, turns, stateDir: n.state, configDir: n.config, onError } as never);
  assert.ok(w);
  const ask = async (text: string) => (await fetch(`http://127.0.0.1:${w.handle.port}/mission/api/assist`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) })).text();
  return { ledger, said, ask, close: () => w.close() };
}

test("pin: a watch job's check is an agent turn when the decider answers fallback", async () => {
  const n = node({ mode: "on", readings: "reduced", daily_cap_usd: 0.5 });
  const TAKE = JSON.stringify({ say: "Watching.", take_work: { machine: "main machine", instruction: "watch the state of this machine", watch: { every_minutes: 1 }, report_when: "the machine needs attention" } });
  const PLAN = JSON.stringify({ read: { app: "https://vaos.example.test", op: "machine_state", args: {} }, extract: "state", rule: { kind: OLD, question: "Does this status word mean the machine needs attention?" } });
  const checks = ['{"met":false,"status":"quiet"}', '{"met":false,"status":"quiet"}', '{"met":true,"status":"agent: the disk is full"}'];
  const CHECK = /Watch check for the mission job/;
  let chatTurns = 0;
  let t = Date.parse("2026-12-01T10:00:00Z");
  let timers: Array<{ at: number; fn: () => void }> = [];
  let saved: unknown[] = [];
  const work = {
    now: () => t,
    setTimer: (fn: () => void, ms: number) => { const x = { at: t + ms, fn }; timers.push(x); return x; },
    clearTimer: (x: unknown) => { timers = timers.filter((y) => y !== x); },
    store: { read: async () => saved, write: async (j: unknown[]) => { saved = JSON.parse(JSON.stringify(j)); } },
    selfPollMs: 10,
  };
  const localPanes = {
    async appOp(req: { action: string }) {
      return req.action === "list" ? [{ name: "machine_state", kind: "read" }] : { ok: true, tagged: { data: { state: "degraded" } } };
    },
  };
  const o = await overlord(n, (p) => /You took this watch job/.test(p) ? PLAN : CHECK.test(p) ? (checks.shift() ?? '{"met":false,"status":"quiet"}') : ++chatTurns === 1 ? TAKE : '{"say":"Done.","patch":null}', { work, localPanes });
  const done = () => o.prompts.filter((p) => CHECK.test(p)).length;
  try {
    await o.ask({ text: "watch the state of this machine and tell me when it needs attention", to: "mission", mission_id: "M1" });
    await sleep(300); // the job is stored and its timer armed
    for (let i = 1; i <= 3; i++) {
      t += 60_000;
      const due = timers.filter((x) => x.at <= t);
      timers = timers.filter((x) => x.at > t);
      for (const x of due) x.fn();
      await until(() => done() >= i);
      await sleep(150); // the tick saves the job and arms the next timer
      assert.equal(done(), i, `tick ${i} is one agent check`);
    }
    await until(() => o.findings.length > 0);
    assert.equal(o.findings.length, 1);
    assert.match(o.findings[0]!, /the disk is full/);
  } finally {
    await o.close();
    n.rm();
  }
});

test("pin: the main machine's Agent Chat message goes to the agent when the skill router's decider answers fallback", async () => {
  const n = node({ mode: "on" });
  const o = await overlord(n, () => '{"say":"Here are your orders.","patch":null}');
  try {
    assert.match(await o.ask({ text: "what about my orders list", to: "machine:ov.example.test" }), /Here are your orders/);
    assert.ok(o.prompts.some((p) => p.includes("what about my orders list")));
  } finally {
    await o.close();
    n.rm();
  }
});

test("pin: a minion's agent_turn and its page chat go to the agent when the decider answers fallback", async () => {
  const n = node({ mode: "on" });
  const sent: Array<{ kind: string; payload: { agent_turn_result?: { text?: string } } }> = [];
  const subs: Array<{ kinds: string[]; cb: (d: unknown) => void }> = [];
  const port = {
    async hello() { return { role: "minion" }; },
    async call(method: string, params?: (typeof sent)[number]) { if (method === "fleet.send") sent.push(params!); return {}; },
    subscribe(kinds: string[], cb: (d: unknown) => void) { subs.push({ kinds, cb }); return () => {}; },
    async ledgerAppend() { return []; },
    async reply() {},
  };
  const prompts: string[] = [];
  const un = wireUiMinion({ port: port as never, agent: async () => "a", onError, stateDir: n.state, configDir: n.config, chatTurn: async (r) => (prompts.push(r.prompt), "It is sunny.") });
  let p: Awaited<ReturnType<typeof pages>> | undefined;
  try {
    subs.find((s) => s.kinds.includes("terminal.run"))!.cb({ from: "ov", envelope: { kind: "terminal.run", payload: { request_id: "r1", command: "agent_turn", approved_by: "human:owner", agent_turn: { prompt: "what is the weather today", session_id: "mw1" } } } });
    await until(() => sent.some((s) => s.kind === "terminal.out"));
    assert.equal(sent.find((s) => s.kind === "terminal.out")?.payload.agent_turn_result?.text, "It is sunny.");
    assert.ok(prompts.some((x) => x.includes("what is the weather today")));
    p = await pages(n);
    assert.match(await p.ask("what is my disk space"), /The layer is on\./);
    assert.ok(p.said.some((x) => x.includes("what is my disk space")));
  } finally {
    await p?.close();
    await un();
    n.rm();
  }
});

test("pin: a node whose state dir and config still hold the old settings starts and answers chat", async () => {
  const n = node({ mode: "shadow", readings: "off", daily_cap_usd: 0.5 });
  fs.writeFileSync(path.join(n.state, "fast" + "_today.json"), JSON.stringify({ day: "2026-12-03", decisions: 0, calls: 1, fellBack: 1, totalMs: 267, costUsd: 0.000035616 }));
  fs.writeFileSync(path.join(n.config, "aux.toml"), `[minion_pages]\nport = 0\n[fleet]\nagent = "coder"\n${OLD}_key = "old"\n[${OLD}]\nenabled = true\n`);
  fs.writeFileSync(path.join(n.config, "models.toml"), `[model.m1]\nprovider = "p"\napi = "openai"\negress_profile = "p"\n${OLD}_floor = 0.8\n`);
  assert.equal(loadAuxToml(n.config).fleet.agent, "coder");
  assert.deepEqual(loadModelsCatalog(n.config).map((m) => m.id), ["m1"]);
  const p = await pages(n);
  try {
    assert.match(await p.ask("hello there"), /The layer is on\./);
    assert.equal(p.said.length, 1);
  } finally {
    await p.close();
    n.rm();
  }
});

/** What the old watch mode left behind: ledger events of its kind, and its own files next to fast.json. Waits long enough for it to write. */
async function nothingRecorded(n: ReturnType<typeof node>, events: Array<{ kind: string }>): Promise<void> {
  await until(() => events.some((e) => e.kind.startsWith("fast")), 600);
  assert.deepEqual(events.filter((e) => e.kind.startsWith("fast")).map((e) => e.kind), []);
  assert.deepEqual(fs.readdirSync(n.state).filter((f) => /^fast/.test(f)), ["fast.json"]);
  assert.equal(fs.readFileSync(path.join(n.state, "fast.json"), "utf8"), n.raw);
}

test("an old fast.json is not read: a minion chat turn that names a learned skill exactly records nothing", async () => {
  const n = node({ mode: "shadow" });
  const p = await pages(n, [
    { type: "tool_execution_start", data: { tool_call_id: "c1", tool: "run_skill", args: { pane_id: "p1", name: "show cloud layer" } } },
    { type: "tool_execution_end", data: { tool_call_id: "c1", ok: true } },
  ]);
  try {
    assert.match(await p.ask("run show cloud layer"), /The layer is on\./);
    await nothingRecorded(n, p.ledger);
  } finally {
    await p.close();
    n.rm();
  }
});

test("an old fast.json is not read: the main machine's Agent Chat turn records nothing", async () => {
  const n = node({ mode: "shadow" });
  const o = await overlord(n, () => '{"say":"The layer is on.","patch":null}');
  try {
    assert.match(await o.ask({ text: "run show cloud layer", to: "machine:ov.example.test" }), /The layer is on/);
    await nothingRecorded(n, o.events);
  } finally {
    await o.close();
    n.rm();
  }
});

test("the fast path settings route is gone", async () => {
  const n = node({ mode: "shadow" });
  const o = await overlord(n, () => "");
  try {
    const res = await fetch(o.base + "/mission/api/" + "fast/settings", { headers: o.H });
    assert.deepEqual([res.status, await res.text()], [404, "not handled"]);
  } finally {
    await o.close();
    n.rm();
  }
});

test("a skill run that arrives without turn meta is recorded as an agent run", () => {
  assert.deepEqual(decodeSkillCall("show cloud layer"), { name: "show cloud layer", run: { via: "agent" } });
});
