// R76 (card jevroute): the fast skill router in WATCH-ONLY mode. Real files in temp dirs, the real turn plumbing of wire_turns.ts
// (minionAgentsPort / observeSessionEvents), a fake JEV decider. No network.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { buildSkillText } from "../../mission/src/learn/skillfile.ts";
import type { LearnedSkillData, LearnStep } from "../../mission/src/learn/types.ts";
import { createCandidateSource, createFastRoute, createRouteFast, FAST_SHADOW_FILE, irreversibleLabel, ranByBigModel, readShadowCounts } from "./fast_route.ts";
import { minionAgentsPort, observeSessionEvents, type AuxTurns, type TurnEvent } from "./wire_turns.ts";

const APP = { name: "Maps", origin: "https://maps.example.test" };
const click = (name: string): LearnStep => ({ kind: "click", target: { role: "button", name, point: { x: 1, y: 1 }, vw: 100, vh: 100 } });

function skillText(name: string, steps: LearnStep[]): string {
  const data: LearnedSkillData = { v: 1, app: APP, name, start_url: `${APP.origin}/`, steps };
  return buildSkillText(data);
}

function tmp(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "fastroute-"));
}

function skillsFolder(skills: Array<{ dir: string; name: string; steps: LearnStep[] }>): { state: string; skills: string } {
  const state = tmp();
  const dir = path.join(state, "skills");
  for (const s of skills) {
    fs.mkdirSync(path.join(dir, s.dir), { recursive: true });
    fs.writeFileSync(path.join(dir, s.dir, "SKILL.md"), skillText(s.name, s.steps));
  }
  return { state, skills: dir };
}

const ev = (type: string, data: Record<string, unknown>): TurnEvent => ({ type, data });
const runSkillEvents = (name: string): TurnEvent[] => [ev("tool_execution_start", { tool_call_id: "c1", tool: "run_skill", args: { pane_id: "p1", name } }), ev("tool_execution_end", { tool_call_id: "c1", ok: true })];

/** A fake JEV decider that counts its calls. */
function jev(o: { pick?: string; confidence?: number; margin?: number; p?: number; fallback?: string; model?: string }) {
  const calls = { choose: [] as any[], yesno: [] as any[] };
  return {
    calls,
    choose: async (q: any) => (calls.choose.push(q), o.fallback ? { fallback: o.fallback } : { pick: o.pick ?? "", confidence: o.confidence ?? 0.95, margin: o.margin ?? 0.8, model: o.model ?? "jev-1.14", ms: 1, mode: "shadow" as const }),
    yesno: async (q: any) => (calls.yesno.push(q), { p: o.p ?? 0.95, model: o.model ?? "jev-1.14", ms: 1, mode: "shadow" as const }),
  };
}

/** The turn plumbing of this machine: a fake aux.v1 client under the real minionAgentsPort; `script` is what the big model does. */
function machine(script: (text: string) => { events: TurnEvent[]; text: string }) {
  const ranSkills: string[] = [];
  const turns = {
    turn: async (_agent: string, text: string, opts?: { onEvent?: (e: TurnEvent) => void }) => {
      const out = script(text);
      for (const e of out.events) {
        opts?.onEvent?.(e);
        if (e.type === "tool_execution_start" && e.data?.["tool"] === "run_skill") ranSkills.push(String((e.data["args"] as any).name));
      }
      return { stop_reason: "end", text: out.text };
    },
    cancel: async () => {},
    steer: async () => {},
    listAgents: async () => ["a"],
  } as unknown as AuxTurns;
  const port = minionAgentsPort(turns);
  const run = async (req: { prompt: string; session_id: string }): Promise<string> => (await port.runTurn({ agent: "a", text: req.prompt, session_id: req.session_id } as never)).text ?? "";
  return { run, ranSkills };
}

function build(o: { mode?: "off" | "shadow" | "on"; decider: ReturnType<typeof jev>; skills: ReturnType<typeof skillsFolder>; appended?: Array<{ kind: string; payload: any }>; now?: () => number }) {
  const appended = o.appended ?? [];
  const r = createRouteFast({ decider: o.decider as never, candidates: createCandidateSource({ skillsDir: o.skills.skills, ttlMs: 0 }) });
  const route = createFastRoute({
    settings: () => ({ mode: o.mode ?? "shadow" }),
    router: r.router,
    observe: observeSessionEvents,
    append: (kind, payload) => void appended.push({ kind, payload: payload as any }),
    model: r.model,
    stateDir: o.skills.state,
    ...(o.now ? { now: o.now } : {}),
  });
  return { route, appended, state: o.skills.state };
}

const SKILLS = [
  { dir: "learned-maps-cloud", name: "show cloud layer", steps: [click("Layers"), click("Cloud")] },
  { dir: "learned-maps-orders", name: "open order list", steps: [click("Orders")] },
  { dir: "learned-maps-pay", name: "pay the invoice", steps: [click("Open invoice"), click("Pay now")] },
];

test("shadow never calls run_skill or any tool: only the big model's own calls happen, whatever the router would pick", async () => {
  const d = jev({ pick: "learned-maps-orders" });
  const f = build({ decider: d, skills: skillsFolder(SKILLS) });
  const m = machine(() => ({ events: [], text: "I looked at it myself." }));
  const reply = await f.route.wrap(m.run)({ prompt: "could you list my orders", session_id: "s1" });
  await f.route.idle();
  assert.equal(reply, "I looked at it myself.");
  assert.deepEqual(m.ranSkills, []); // the router picked a skill and nothing ran it
  assert.equal(f.appended.length, 1);
  assert.equal(f.appended[0]!.payload.decided, "learned-maps-orders");
  assert.equal(f.appended[0]!.payload.agree, false); // the big model ran no skill
  assert.equal(f.appended[0]!.payload.outcome, "shadow");
  assert.equal(f.appended[0]!.payload.use, "route");
});

test("an exact name picks without a JEV call; the big model running that skill is agreement", async () => {
  const d = jev({});
  const f = build({ decider: d, skills: skillsFolder(SKILLS) });
  const m = machine(() => ({ events: runSkillEvents("Maps: Show Cloud Layer"), text: "Done." }));
  await f.route.wrap(m.run)({ prompt: "please run SHOW CLOUD LAYER", session_id: "s2" });
  await f.route.idle();
  assert.equal(d.calls.choose.length + d.calls.yesno.length, 0);
  assert.equal(f.appended[0]!.payload.decided, "learned-maps-cloud");
  assert.equal(f.appended[0]!.payload.agree, true);
  const c = readShadowCounts(path.join(f.state, FAST_SHADOW_FILE))!;
  assert.deepEqual(c.exact, { cases: 1, agrees: 1 });
});

test("low confidence, none and a timeout all mean none; the count follows what the big model did", async () => {
  for (const reason of ["low_confidence", "none"]) {
    const f = build({ decider: jev({ fallback: reason }), skills: skillsFolder(SKILLS) });
    const m = machine(() => ({ events: [], text: "ok" }));
    await f.route.wrap(m.run)({ prompt: "what about my orders list", session_id: "s3" });
    await f.route.idle();
    assert.equal(f.appended[0]!.payload.decided, "none");
    assert.equal(f.appended[0]!.payload.agree, true, reason); // none and the big model ran no skill
    assert.equal(f.appended[0]!.payload.fallback_reason, reason);
  }
  // none, but the big model did run a skill: a miss
  const g = build({ decider: jev({ fallback: "none" }), skills: skillsFolder(SKILLS) });
  const m2 = machine(() => ({ events: runSkillEvents("open order list"), text: "ok" }));
  await g.route.wrap(m2.run)({ prompt: "what about my orders list", session_id: "s3b" });
  await g.route.idle();
  assert.equal(g.appended[0]!.payload.agree, false);
  // a timeout of the router is not a decision: nothing is recorded or counted
  const h = build({ decider: { calls: { choose: [], yesno: [] }, choose: () => new Promise(() => {}), yesno: async () => ({ p: 1 }) } as never, skills: skillsFolder(SKILLS) });
  const r2 = createRouteFast({ decider: { choose: () => new Promise(() => {}), yesno: async () => ({ p: 1 }) } as never, candidates: createCandidateSource({ skillsDir: h.state + "/skills", ttlMs: 0 }), limitMs: 40 });
  const slow = createFastRoute({ settings: () => ({ mode: "shadow" }), router: r2.router, observe: observeSessionEvents, append: (k, p) => void h.appended.push({ kind: k, payload: p as any }), stateDir: h.state });
  await slow.wrap(machine(() => ({ events: [], text: "ok" })).run)({ prompt: "what about my orders list", session_id: "s3c" });
  await slow.idle();
  assert.deepEqual(h.appended, []);
  assert.equal(readShadowCounts(path.join(h.state, FAST_SHADOW_FILE)), null);
});

test("an irreversible skill is never offered to JEV and never picked, even by its exact name", async () => {
  const d = jev({ pick: "learned-maps-orders" });
  const skills = skillsFolder(SKILLS);
  const cands = await createCandidateSource({ skillsDir: skills.skills, ttlMs: 0 })();
  assert.deepEqual(cands.map((c) => c.id).sort(), ["learned-maps-cloud", "learned-maps-orders", "learned-maps-pay"]); // read from the folder
  const f = build({ decider: d, skills });
  const m = machine(() => ({ events: [], text: "ok" }));
  await f.route.wrap(m.run)({ prompt: "pay the invoice and show my orders list", session_id: "s4" });
  await f.route.idle();
  assert.ok(d.calls.choose.length === 1);
  const offered: string[] = d.calls.choose[0].options.map((o: any) => o.id);
  assert.ok(!offered.includes("learned-maps-pay"));
  assert.ok(offered.includes("learned-maps-orders"));
  assert.equal(irreversibleLabel("Pay now"), true);
  assert.equal(irreversibleLabel("Delete account"), true);
  assert.equal(irreversibleLabel("Layers"), false);
  // exact name of the irreversible one: not picked
  const f2 = build({ decider: jev({}), skills });
  await f2.route.wrap(m.run)({ prompt: "run pay the invoice", session_id: "s4b" });
  await f2.route.idle();
  assert.ok(f2.appended.every((a) => a.payload.decided !== "learned-maps-pay"));
});

test("agreement is counted from the turn's tool events (run_skill names, either spelling), per skill", async () => {
  assert.deepEqual(ranByBigModel([...runSkillEvents("Show Cloud Layer"), ev("tool_execution_start", { tool: "pane_act", args: { name: "x" } }), ev("tool_execution_start", { tool: "app_op", args: { op: "List_Orders" } })]), ["show cloud layer", "list_orders"]);
  const f = build({ decider: jev({ pick: "learned-maps-orders" }), skills: skillsFolder(SKILLS) });
  const turns = [{ events: runSkillEvents("Maps: open order list") }, { events: runSkillEvents("show cloud layer") }, { events: [] as TurnEvent[] }];
  let n = 0;
  const m = machine(() => ({ ...turns[n++]!, text: "ok" }));
  const wrapped = f.route.wrap(m.run);
  for (const i of [1, 2, 3]) {
    await wrapped({ prompt: "what about my orders list", session_id: `agree${i}` });
    await f.route.idle();
  }
  assert.deepEqual(f.appended.map((a) => a.payload.agree), [true, false, false]);
  const c = readShadowCounts(path.join(f.state, FAST_SHADOW_FILE))!;
  assert.equal(c.cases, 3);
  assert.equal(c.agrees, 1);
  assert.deepEqual(c.skills["open order list"], { cases: 3, agrees: 1 });
});

test("a new jev model version starts a new count", async () => {
  const skills = skillsFolder(SKILLS);
  const a = build({ decider: jev({ pick: "learned-maps-orders", model: "jev-1.13" }), skills });
  const m = machine(() => ({ events: runSkillEvents("open order list"), text: "ok" }));
  for (const i of [1, 2]) {
    await a.route.wrap(m.run)({ prompt: "what about my orders list", session_id: `v${i}` });
    await a.route.idle();
  }
  const file = path.join(skills.state, FAST_SHADOW_FILE);
  assert.deepEqual({ v: readShadowCounts(file)!.version, c: readShadowCounts(file)!.cases, a: readShadowCounts(file)!.agrees }, { v: "jev-1.13", c: 2, a: 2 });
  const b = build({ decider: jev({ pick: "learned-maps-orders", model: "jev-1.14" }), skills });
  await b.route.wrap(m.run)({ prompt: "what about my orders list", session_id: "v3" });
  await b.route.idle();
  const after = readShadowCounts(file)!;
  assert.deepEqual({ v: after.version, c: after.cases, a: after.agrees }, { v: "jev-1.14", c: 1, a: 1 });
  assert.deepEqual(after.skills["open order list"], { cases: 1, agrees: 1 });
});

test("the turn's reply and timing are unchanged: a router that never answers does not hold the reply; a failing turn still fails alike", async () => {
  const f = createFastRoute({
    settings: () => ({ mode: "shadow" }),
    router: { route: () => new Promise(() => {}) },
    observe: observeSessionEvents,
    append: () => assert.fail("nothing is recorded for a turn that has not been routed"),
  });
  const t0 = Date.now();
  const reply = await f.wrap(async (r: { prompt: string; session_id: string }) => (await new Promise((res) => setTimeout(res, 20)), `reply to ${r.prompt}`))({ prompt: "hello", session_id: "t1" });
  assert.equal(reply, "reply to hello");
  // a never-answering router would hang the turn forever; any bound far below that proves it (300 ms flaked under load)
  assert.ok(Date.now() - t0 < 1500);
  await assert.rejects(f.wrap(async () => { throw Object.assign(new Error("agent down"), { code: "E_X" }); })({ prompt: "hello", session_id: "t2" }), /agent down/);
  // the observers are released after each turn
  const seen: string[] = [];
  const off = observeSessionEvents("t1", (e) => void seen.push(String(e.type)));
  off();
});

test("mode off: the turn runs as before, the router is never asked and nothing is written", async () => {
  const d = jev({ pick: "learned-maps-orders" });
  const f = build({ mode: "off", decider: d, skills: skillsFolder(SKILLS) });
  const m = machine(() => ({ events: runSkillEvents("open order list"), text: "plain" }));
  assert.equal(await f.route.wrap(m.run)({ prompt: "what about my orders list", session_id: "o1" }), "plain");
  await f.route.idle();
  assert.equal(d.calls.choose.length, 0);
  assert.deepEqual(f.appended, []);
  assert.equal(fs.existsSync(path.join(f.state, FAST_SHADOW_FILE)), false);
});

test("mode on watches exactly like shadow here (card jevact makes it act)", async () => {
  const f = build({ mode: "on", decider: jev({ pick: "learned-maps-orders" }), skills: skillsFolder(SKILLS) });
  const m = machine(() => ({ events: [], text: "ok" }));
  await f.route.wrap(m.run)({ prompt: "what about my orders list", session_id: "on1" });
  await f.route.idle();
  assert.equal(f.appended[0]!.payload.outcome, "shadow");
});

test("a message with a secret is not sent to JEV (the decider's own gate answers sensitive): nothing counted", async () => {
  const f = build({ decider: jev({ fallback: "sensitive" }), skills: skillsFolder(SKILLS) });
  const m = machine(() => ({ events: [], text: "ok" }));
  await f.route.wrap(m.run)({ prompt: "list my orders, password is hunter2hunter2", session_id: "sec1" });
  await f.route.idle();
  assert.deepEqual(f.appended, []);
});

test("with the REAL decider a message holding a key never leaves the machine: no fetch, nothing counted", async () => {
  const { createFastDecider } = await import("../../agent-runtime/src/fast.ts");
  let fetched = 0;
  const audits: Array<Record<string, unknown>> = [];
  const decider = createFastDecider({
    fetch: (async () => (fetched++, new Response("{}", { status: 500 }))) as never,
    settings: () => ({ mode: "shadow", readings: "off", provider: "typesafe", daily_cap_usd: 0.5 }),
    append: (_k, p) => void audits.push(p),
  });
  const skills = skillsFolder(SKILLS);
  const f = build({ decider: decider as never, skills });
  const m = machine(() => ({ events: [], text: "ok" }));
  await f.route.wrap(m.run)({ prompt: "list my orders list with key sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789", session_id: "sec2" });
  await f.route.idle();
  assert.equal(fetched, 0);
  assert.deepEqual(f.appended, []);
});

test("wireUiMinion: an agent_turn on this machine is watched, answered exactly as before, and the shadow is recorded", async () => {
  const { wireUiMinion } = await import("./wire_ui_minion.ts");
  const skills = skillsFolder(SKILLS);
  const sent: Array<{ kind: string; payload: any }> = [];
  const events: Array<{ kind: string; payload: any }> = [];
  const subs: Array<{ kinds: string[]; cb: (d: any) => void }> = [];
  const port = {
    async hello() { return { role: "minion" }; },
    async call(method: string, params?: any) { if (method === "fleet.send") sent.push(params); return {}; },
    subscribe(kinds: string[], cb: (d: any) => void) { subs.push({ kinds, cb }); return () => {}; },
    async ledgerAppend(e: any[]) { events.push(...e); return []; },
    async reply() {},
  };
  const m = machine(() => ({ events: runSkillEvents("show cloud layer"), text: "Layer is on." }));
  const un = wireUiMinion({
    port: port as never, agent: async () => "a", onError: (e) => { throw e; },
    chatTurn: (r) => m.run({ prompt: r.prompt, session_id: r.session_id }),
    stateDir: skills.state,
    fast: { settings: () => ({ mode: "shadow" }), decider: jev({}) as never },
  });
  try {
    const t = subs.find((s) => s.kinds.includes("terminal.run"))!;
    t.cb({ from: "ov", envelope: { kind: "terminal.run", payload: { request_id: "r1", command: "agent_turn", approved_by: "human:owner", agent_turn: { prompt: "run show cloud layer", session_id: "mw1" } } } });
    for (let i = 0; i < 100 && !sent.some((s) => s.kind === "terminal.out"); i++) await new Promise((r) => setTimeout(r, 5));
    const out = sent.find((s) => s.kind === "terminal.out")!;
    assert.equal(out.payload.agent_turn_result.text, "Layer is on.");
    for (let i = 0; i < 100 && !events.some((e) => e.kind === "fast_decision"); i++) await new Promise((r) => setTimeout(r, 5));
    const fd = events.find((e) => e.kind === "fast_decision")!;
    assert.equal(fd.payload.use, "route");
    assert.equal(fd.payload.agree, true);
    assert.equal(fd.payload.decided, "learned-maps-cloud");
    assert.equal(readShadowCounts(path.join(skills.state, FAST_SHADOW_FILE))!.exact.agrees, 1);
  } finally {
    un();
  }
});

test("wireUiOverlord: the main machine's own Agent Chat turn is watched, its reply is unchanged, and mode off records nothing", async () => {
  const http = (await import("node:http")).default;
  const { wireUiOverlord } = await import("./wire_ui_overlord.ts");
  for (const mode of ["shadow", "off"] as const) {
    const skills = skillsFolder(SKILLS);
    const core = {
      async hello() { return { role: "overlord" }; },
      async call(method: string) { return method === "fleet.status" ? { nodes: [{ node_id: "m1.example.test", state: "active" }], health: [] } : method === "core.hello" ? { node_id: "ov.example.test" } : {}; },
      subscribe() { return () => {}; },
      async ledgerAppend() { return []; }, async ledgerRead() { return []; }, async ledgerReadImported() { return []; }, async reply() {},
    };
    const audits: Array<Record<string, unknown>> = [];
    const d = jev({ pick: "learned-maps-orders" });
    const ui = wireUiOverlord({
      port: core as never, append: async () => [], router: { selection: { get: () => ({ id: "M1", name: "W" }) }, missionStatus: () => ({ task_states: [], findings: [] }), getPlan: async () => null } as never,
      ledger: core as never, fleetStatus: () => core.call("fleet.status") as never, config: {}, onError: (e) => { throw e; },
      runTurn: (async () => ({ text: '{"say":"Here are your orders.","patch":null}' })) as never,
      stateDir: skills.state,
      fast: { settings: () => ({ mode, readings: "off" }), audit: (p) => void audits.push(p), decider: d as never },
    });
    const server = http.createServer((req, res) => void ui.http(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api`;
      const res = await fetch(`${base}/assist`, { method: "POST", headers: { "content-type": "application/json", "Trellis-Login": "alice" }, body: JSON.stringify({ screen: "operate", text: "what about my orders list", to: "machine:ov.example.test" }) });
      const body = (await res.json()) as any;
      assert.match(JSON.stringify(body), /Here are your orders/);
      for (let i = 0; i < 60; i++) await new Promise((r) => setTimeout(r, 5));
      const route = audits.filter((a) => a["use"] === "route");
      if (mode === "off") {
        assert.deepEqual(route, []);
        assert.equal(d.calls.choose.length, 0);
      } else {
        assert.equal(route.length, 1);
        assert.equal(route[0]!["decided"], "learned-maps-orders");
        assert.equal(route[0]!["agree"], false);
      }
    } finally {
      server.close();
      await ui.close?.();
    }
  }
});
