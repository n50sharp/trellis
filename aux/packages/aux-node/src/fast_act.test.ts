// R76 (card jevact): fast path mode ON. A confident pick runs the skill through the real run_skill tool with this turn's agent id; a fake pane
// controller stands in for the pane (and for the Apprentice approval), the rest is real: skills folder, router, fast-shadow.json, turn events.
// No network, no JEV call (a fake decider).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { buildSkillText } from "../../mission/src/learn/skillfile.ts";
import type { LearnedSkillData, LearnStep } from "../../mission/src/learn/types.ts";
import { FAST_SETTINGS_FILE, FAST_TODAY_FILE } from "../../agent-runtime/src/fast.ts";
import { createCandidateSource, createFastRoute, createRouteFast, FAST_SHADOW_FILE, readShadowCounts } from "./fast_route.ts";
import { FakeMissionsCore, waitFor } from "./testutil.ts";
import { observeSessionEvents } from "./wire_turns.ts";

const APP = { name: "Maps", origin: "https://maps.example.test" };
const click = (name: string): LearnStep => ({ kind: "click", target: { role: "button", name, point: { x: 1, y: 1 }, vw: 100, vh: 100 } });

function stateWith(skills: Array<{ dir: string; name: string; steps: LearnStep[] }>, shadow?: object): { state: string; skills: string } {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "fastact-"));
  const dir = path.join(state, "skills");
  for (const s of skills) {
    fs.mkdirSync(path.join(dir, s.dir), { recursive: true });
    const data: LearnedSkillData = { v: 1, app: APP, name: s.name, start_url: `${APP.origin}/`, steps: s.steps };
    fs.writeFileSync(path.join(dir, s.dir, "SKILL.md"), buildSkillText(data));
  }
  if (shadow) fs.writeFileSync(path.join(state, FAST_SHADOW_FILE), JSON.stringify(shadow));
  return { state, skills: dir };
}
const SKILLS = [
  { dir: "learned-maps-cloud", name: "show cloud layer", steps: [click("Layers"), click("Cloud")] },
  { dir: "learned-maps-orders", name: "open order list", steps: [click("Orders")] },
];

/** The pane controller's act, as the run_skill tool calls it. `approve` models Apprentice: the run waits for the owner. */
function fakeHost(o: { fail?: { step: number; code: string; message: string }; approve?: Promise<boolean> } = {}) {
  const calls: Array<{ pane: string; agent: string; request: Record<string, unknown>; intent?: string }> = [];
  let asked = false;
  return {
    calls,
    asked: () => asked,
    act: async (pane: string, agent: string, request: Record<string, unknown>, opts?: { intent?: string }) => {
      calls.push({ pane, agent, request, ...(opts?.intent ? { intent: opts.intent } : {}) });
      if (o.approve) {
        asked = true;
        if (!(await o.approve)) return { ok: false, step: 1, kind: "run_skill", summary: opts?.intent ?? "", steps: [], error: { code: "approval_denied", message: "the owner did not approve" } };
      }
      if (o.fail) {
        const steps = [{ step: 1, kind: "click", summary: "click Layers", result: "ok" }, { step: 2, kind: "click", summary: "click Cloud", error: { code: o.fail.code, message: o.fail.message } }];
        return { ok: false, step: o.fail.step, kind: "run_skill", summary: "stopped", steps, error: { code: o.fail.code, message: o.fail.message } };
      }
      return { ok: true, step: 2, kind: "run_skill", summary: "ran show cloud layer", steps: [{ step: 1, kind: "click", summary: "click Layers", result: "ok" }, { step: 2, kind: "click", summary: "click Cloud", result: "ok" }] };
    },
  };
}

function build(o: { skills: ReturnType<typeof stateWith>; mode?: "off" | "shadow" | "on"; host?: ReturnType<typeof fakeHost>; pick?: string; p?: number; panes?: Array<Record<string, unknown>> }) {
  const calls = { choose: 0, yesno: 0 };
  const decider = {
    choose: async () => (calls.choose++, { pick: o.pick ?? "learned-maps-cloud", confidence: 0.95, margin: 0.8, model: "jev-1.14", ms: 1, mode: "on" as const }),
    yesno: async () => (calls.yesno++, { p: o.p ?? 0.95, model: "jev-1.14", ms: 1, mode: "on" as const }),
  };
  const r = createRouteFast({ decider: decider as never, candidates: createCandidateSource({ skillsDir: o.skills.skills, ttlMs: 0 }) });
  const host = o.host ?? fakeHost();
  const audits: Array<{ kind: string; payload: any }> = [];
  const route = createFastRoute({
    settings: () => ({ mode: o.mode ?? "on" }),
    router: r.router,
    observe: observeSessionEvents,
    append: (kind, payload) => void audits.push({ kind, payload: payload as any }),
    model: r.model,
    stateDir: o.skills.state,
    act: {
      agent: () => "overlord",
      panes: () => o.panes ?? [{ pane_id: "p1", app: APP.origin, agent_id: "overlord" }],
      host: () => host as never,
      machine: () => "ryzen",
    },
  });
  const bigModel: string[] = [];
  const turn = route.wrap(async (req: { prompt: string; session_id: string }) => (bigModel.push(req.prompt), "big model reply"));
  return { turn, host, bigModel, audits, calls, route, state: o.skills.state };
}

const shadowFile = (state: string): ReturnType<typeof readShadowCounts> => readShadowCounts(path.join(state, FAST_SHADOW_FILE));

test("mode on + a confident pick: run_skill runs once with the agent's id, the Apprentice approval is still asked, the reply is a template line", async () => {
  let ok!: (v: boolean) => void;
  const approve = new Promise<boolean>((r) => (ok = r));
  const host = fakeHost({ approve });
  const f = build({ skills: stateWith(SKILLS), host });
  let reply: string | undefined;
  const pending = f.turn({ prompt: "run show cloud layer", session_id: "s1" }).then((r) => (reply = r));
  for (let i = 0; i < 100 && !host.asked(); i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(host.asked(), true, "the pane controller was asked to run it");
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(reply, undefined, "the run waits for the owner's OK");
  ok(true);
  await pending;
  assert.equal(host.calls.length, 1);
  assert.deepEqual(host.calls[0]!.request, { kind: "run_skill", name: "show cloud layer" });
  assert.equal(host.calls[0]!.agent, "overlord");
  assert.equal(host.calls[0]!.pane, "p1");
  assert.match(host.calls[0]!.intent!, /^skill: show cloud layer \(picked by fast path, \d\.\d s\)$/);
  assert.match(reply!, /^ryzen agent: ran "show cloud layer" \(2 steps, \d\.\d s\)\. ⚡ fast path - say "redo" to have the full agent do it\.$/);
  assert.deepEqual(f.bigModel, [], "no big model call");
  assert.equal(f.audits.find((a) => a.payload.outcome === "acted")?.payload.decided, "learned-maps-cloud");
});

test("the owner says no to the approval: the fast path stops and says so, and does not ask the big model to ask again", async () => {
  const host = fakeHost({ approve: Promise.resolve(false) });
  const f = build({ skills: stateWith(SKILLS), host });
  const reply = await f.turn({ prompt: "run show cloud layer", session_id: "s1" });
  assert.match(reply, /^ryzen agent: stopped "show cloud layer" at step 1: you did not approve it\.$/);
  assert.deepEqual(f.bigModel, []);
});

test("a step that fails part way: the big model takes over and gets one line with the step and the reason", async () => {
  const host = fakeHost({ fail: { step: 2, code: "not_found", message: "no button named Cloud" } });
  const f = build({ skills: stateWith(SKILLS), host });
  const reply = await f.turn({ prompt: "run show cloud layer", session_id: "s1" });
  assert.equal(reply, "big model reply");
  assert.equal(f.bigModel.length, 1);
  assert.equal(f.bigModel[0], 'fast path ran "show cloud layer" and step 2 failed: no button named Cloud\nrun show cloud layer');
  assert.equal(host.calls.length, 1);
});

test('"redo" reruns the original request on the big model and records a miss; 2 misses turn that skill off', async () => {
  const f = build({ skills: stateWith(SKILLS) });
  for (const n of [1, 2]) {
    assert.match(await f.turn({ prompt: "run show cloud layer", session_id: "s1" }), /fast path/);
    assert.equal(await f.turn({ prompt: n === 1 ? "redo" : "重做", session_id: "s1" }), "big model reply");
    assert.equal(f.bigModel.at(-1), "run show cloud layer", "the original words, not 'redo'");
    assert.equal(shadowFile(f.state)!.skills["show cloud layer"]!.misses, n);
  }
  assert.equal(shadowFile(f.state)!.skills["show cloud layer"]!.off, true);
  const before = f.host.calls.length;
  assert.equal(await f.turn({ prompt: "run show cloud layer", session_id: "s1" }), "big model reply");
  assert.equal(f.host.calls.length, before, "the skill is off: the big model does it");
  assert.equal(f.bigModel.at(-1), 'fast path considered "show cloud layer" at 1.00\nrun show cloud layer');
});

test("redo only counts right after a fast reply, and is an ordinary message otherwise", async () => {
  const f = build({ skills: stateWith(SKILLS) });
  await f.turn({ prompt: "run show cloud layer", session_id: "s1" });
  await f.turn({ prompt: "thanks", session_id: "s1" }); // something else came in between
  assert.equal(await f.turn({ prompt: "redo", session_id: "s1" }), "big model reply");
  assert.equal(f.bigModel.at(-1), "redo");
  assert.equal(shadowFile(f.state)?.skills["show cloud layer"]?.misses, undefined);
  // another chat's reply cannot be redone from this one
  await f.turn({ prompt: "run show cloud layer", session_id: "s2" });
  await f.turn({ prompt: "redo", session_id: "s3" });
  assert.equal(shadowFile(f.state)?.skills["show cloud layer"]?.misses, undefined);
});

test("misses and the off switch survive a new jev model version", async () => {
  const f = build({
    skills: stateWith(SKILLS, { version: "jev-1.13", since: "2026-12-01T00:00:00Z", cases: 60, agrees: 60, skills: { "show cloud layer": { cases: 60, agrees: 60, misses: 2, off: true } }, exact: { cases: 0, agrees: 0 } }),
    pick: "learned-maps-orders",
  });
  await f.turn({ prompt: "what is on my orders list", session_id: "s1" }); // jev 1.14 answers, the new version starts a new count
  const c = shadowFile(f.state)!;
  assert.equal(c.version, "jev-1.14");
  assert.equal(c.skills["show cloud layer"]!.off, true);
  assert.equal(c.skills["show cloud layer"]!.misses, 2);
});

test("a JEV pick acts only while the watched numbers show 95% over 50 cases for this jev version", async () => {
  const good = { version: "jev-1.14", since: "2026-12-01T00:00:00Z", cases: 60, agrees: 58, skills: {}, exact: { cases: 0, agrees: 0 } };
  for (const [shadow, acts] of [
    [undefined, false],
    [{ ...good, agrees: 50 }, false],
    [{ ...good, cases: 40, agrees: 40 }, false],
    [{ ...good, version: "jev-1.13" }, false],
    [good, true],
  ] as const) {
    const f = build({ skills: stateWith(SKILLS, shadow), p: 0.95 });
    // the first answer tells the route which jev version is in use now
    const reply = await f.turn({ prompt: "what is the cloud layer thing", session_id: "s1" });
    assert.equal(f.host.calls.length, acts ? 1 : 0, JSON.stringify(shadow));
    assert.equal(reply === "big model reply", !acts);
    assert.equal(f.calls.choose, 1);
  }
});

test("the router only considered a skill (yes/no 0.62): the big model's prompt gets one line, so it does not search again", async () => {
  const f = build({ skills: stateWith(SKILLS), p: 0.62 });
  await f.turn({ prompt: "what is the cloud layer thing", session_id: "s1" });
  assert.equal(f.host.calls.length, 0);
  assert.equal(f.bigModel[0], 'fast path considered "show cloud layer" at 0.62\nwhat is the cloud layer thing');
});

test("no open pane of the skill's app, or another app's pane: nothing runs, the big model does it", async () => {
  for (const panes of [[], [{ pane_id: "p9", app: "https://other.example.test", agent_id: "overlord" }]]) {
    const f = build({ skills: stateWith(SKILLS), panes });
    assert.equal(await f.turn({ prompt: "run show cloud layer", session_id: "s1" }), "big model reply");
    assert.equal(f.host.calls.length, 0);
  }
});

test("shadow and off never run anything, whatever the router picks", async () => {
  for (const mode of ["shadow", "off"] as const) {
    const f = build({ skills: stateWith(SKILLS), mode });
    assert.equal(await f.turn({ prompt: "run show cloud layer", session_id: "s1" }), "big model reply");
    await f.route.idle();
    assert.equal(f.host.calls.length, 0);
    assert.deepEqual(f.bigModel, ["run show cloud layer"], "the prompt is untouched");
  }
});

test("wireUiOverlord mounts the settings routes: no login is 401, an owner's change reaches fast.json and one config_change row", async () => {
  const http = (await import("node:http")).default;
  const { wireUiOverlord } = await import("./wire_ui_overlord.ts");
  const skills = stateWith(SKILLS, { version: "jev-1.14", since: "2026-12-01T00:00:00Z", cases: 10, agrees: 10, skills: {}, exact: { cases: 0, agrees: 0 } });
  const core = new FakeMissionsCore("overlord");
  const rows: Array<{ kind: string; payload: any }> = [];
  const ui = wireUiOverlord({
    port: core as never, append: async (e) => void rows.push(...(e as never[])), router: { selection: { get: () => null }, missionStatus: () => ({ task_states: [], findings: [] }), getPlan: async () => null } as never,
    ledger: core as never, fleetStatus: () => core.call("fleet.status") as never, config: {}, onError: (e) => { throw e; }, stateDir: skills.state,
  });
  const server = http.createServer((req, res) => void ui.http(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api/fast/settings`;
    const get = async (): Promise<any> => (await fetch(url)).json();
    assert.equal((await get()).mode, "off");
    assert.equal((await fetch(url, { method: "POST", body: JSON.stringify({ mode: "shadow" }) })).status, 401);
    assert.equal((await get()).mode, "off");
    const login = { "content-type": "application/json", "Trellis-Login": "alice" };
    const on = (await (await fetch(url, { method: "POST", headers: login, body: JSON.stringify({ mode: "on" }) })).json()) as any;
    assert.equal(on.mode, "shadow", "10 cases are not enough: it stays shadow");
    assert.match(on.refused.why, /Only 10 of the 50/);
    assert.equal((await get()).mode, "shadow");
    assert.equal(JSON.parse(fs.readFileSync(path.join(skills.state, "fast.json"), "utf8")).mode, "shadow");
    assert.deepEqual(await get().then((j) => j.agreement), { cases: 10, agrees: 10, model: "jev-1.14" });
    assert.equal(rows.filter((r) => r.kind === "config_change").length, 1);
    assert.equal(rows.find((r) => r.kind === "config_change")!.payload.by, "human:alice");
  } finally {
    server.close();
    await ui.close?.();
  }
});

test("the daily cap the owner sets reaches the JEV decider: neither wire file hardcodes it any more", async () => {
  const http = (await import("node:http")).default;
  const { wireUiOverlord } = await import("./wire_ui_overlord.ts");
  const { minionFastRoute } = await import("./wire_ui_minion.ts");
  const prevShared = process.env.TRELLIS_SHARED_SKILLS;
  delete process.env.TRELLIS_SHARED_SKILLS;
  const now = new Date();
  const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const seed = (state: string) => {
    fs.writeFileSync(path.join(state, FAST_SETTINGS_FILE), JSON.stringify({ mode: "on", readings: "off", provider: "typesafe", daily_cap_usd: 0.01 }));
    fs.writeFileSync(path.join(state, FAST_TODAY_FILE), JSON.stringify({ day, decisions: 0, calls: 0, fellBack: 0, totalMs: 0, costUsd: 0.02 }));
  };

  const ovSkills = stateWith(SKILLS);
  seed(ovSkills.state);
  const ovCore = new FakeMissionsCore("overlord", "ov-1", {
    nodes: [{ node_id: "ov-1", name: "Main", state: "active", capabilities: ["web"] }],
    health: [{ node_id: "ov-1", state: "online", info: {} }],
  });
  const ovRows: Array<{ kind: string; payload: any }> = [];
  const ui = wireUiOverlord({
    port: ovCore as never,
    coreEndpoint: "unused",
    append: async (e) => void ovRows.push(...(e as never[])),
    router: { selection: { get: () => null }, missionStatus: () => ({ task_states: [], findings: [] }), getPlan: async () => null } as never,
    ledger: ovCore as never,
    fleetStatus: () => ovCore.call("fleet.status") as never,
    runTurn: async () => ({ text: "big model reply" }),
    localPanes: () => ({ list: () => [{ pane_id: "p1", app: APP.origin, agent_id: "overlord" }] }),
    config: {},
    onError: (e) => { throw e; },
    stateDir: ovSkills.state,
  });
  const server = http.createServer((req, res) => void ui.http(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api/assist`;
    const login = { "content-type": "application/json", "Trellis-Login": "alice" };
    const resp = await fetch(url, { method: "POST", headers: login, body: JSON.stringify({ screen: "operate", to: "machine:ov-1", text: "what is the cloud layer thing" }) });
    assert.equal(resp.status, 200, await resp.text());
    await waitFor(() => ovRows.some((r) => r.kind === "fast_decision" && r.payload.fallback_reason === "cap"), 3000, "overlord cap fallback");
    assert.ok(ovRows.some((r) => r.kind === "fast_decision" && r.payload.fallback_reason === "cap"));

    const mnSkills = stateWith(SKILLS);
    seed(mnSkills.state);
    const mnRows: Array<{ kind: string; payload: any }> = [];
    const route = minionFastRoute({
      stateDir: mnSkills.state,
      coreEndpoint: "unused",
      agent: async () => "coder",
      panes: () => ({ list: () => [{ pane_id: "p1", app: APP.origin, agent_id: "coder" }] }),
      append: (kind, payload) => void mnRows.push({ kind, payload }),
      onError: (e) => { throw e; },
    });
    assert.ok(route, "minionFastRoute returned a route");
    await route.wrap(async () => "big model reply")({ prompt: "what is the cloud layer thing", session_id: "s1" });
    await route.idle();
    assert.ok(mnRows.some((r) => r.kind === "fast_decision" && r.payload.fallback_reason === "cap"), JSON.stringify(mnRows));
  } finally {
    if (prevShared === undefined) delete process.env.TRELLIS_SHARED_SKILLS;
    else process.env.TRELLIS_SHARED_SKILLS = prevShared;
    server.close();
    await ui.close?.();
  }
});

test("a cap change through the settings route is stored in fast.json", async () => {
  const http = (await import("node:http")).default;
  const { wireUiOverlord } = await import("./wire_ui_overlord.ts");
  const skills = stateWith(SKILLS);
  const core = new FakeMissionsCore("overlord");
  const ui = wireUiOverlord({
    port: core as never, append: async () => {}, router: { selection: { get: () => null }, missionStatus: () => ({ task_states: [], findings: [] }), getPlan: async () => null } as never,
    ledger: core as never, fleetStatus: () => core.call("fleet.status") as never, config: {}, onError: (e) => { throw e; }, stateDir: skills.state,
  });
  const server = http.createServer((req, res) => void ui.http(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api/fast/settings`;
    const login = { "content-type": "application/json", "Trellis-Login": "alice" };
    await fetch(url, { method: "POST", headers: login, body: JSON.stringify({ daily_cap_usd: 0.01 }) });
    assert.equal(JSON.parse(fs.readFileSync(path.join(skills.state, "fast.json"), "utf8")).daily_cap_usd, 0.01);
    assert.equal(((await (await fetch(url)).json()) as any).daily_cap_usd, 0.01);
  } finally {
    server.close();
    await ui.close?.();
  }
});
