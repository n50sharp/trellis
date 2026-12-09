// C13 (Kheira v1.1.0 M13b, docs/78-v110-design.md 5.1 'Hooks', 5.7 C13, 6.9 'C13'): every place a learned skill runs writes exactly
// one `skill_run` record through skill_run.ts recordRun: owner run, agent run_skill, fast path, test run, check-up run, the R122
// mission proof and the share arrival test. Input values never appear in a record; app_version only when an MCP server said it.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { SkillRunPayload } from "../../../aux-sdk/src/types.ts";
import { createSkillArrival, decodeSkillCall } from "../../../aux-node/src/wire_learn.ts";
import { MemStore } from "./fixture.test-util.ts";
import { deriveGoal } from "./goal.ts";
import { LearnService } from "./service.ts";
import { buildSkillText } from "./skillfile.ts";
import { appOf, mcpServerVersion, recordRun, skillRunOf } from "./skill_run.ts";
import type { ExecAction, ExecResult, LearnPanePort, LearnStep, LearnTarget, PaneRef, PaneView, ReplayResult, SkillTest } from "./types.ts";

const tgt = (name: string, role = "button"): LearnTarget => ({ role, name, point: { x: 10, y: 10 }, vw: 1000, vh: 800 });
const click = (name: string, role = "button"): LearnStep => ({ kind: "click", target: tgt(name, role) });

/** The page changed since the skill was recorded: the switch is now "All flights: OFF" (it was "Live Flights: OFF"). */
class Page implements LearnPanePort {
  open = false;
  flights = false;
  async view(): Promise<PaneView> {
    const refs: PaneRef[] = [
      { ref: "e1", role: "button", name: "DATA LAYERS", box: { x: 0, y: 0, w: 100, h: 30 } },
      { ref: "e9", role: "button", name: "Help", box: { x: 0, y: 40, w: 100, h: 30 } },
    ];
    if (this.open) refs.push({ ref: "e2", role: "button", name: `All flights: ${this.flights ? "ON" : "OFF"}`, box: { x: 0, y: 120, w: 100, h: 30 } });
    return { url: "http://x.test/", title: "t", viewport: { w: 1000, h: 800 }, refs };
  }
  app(paneId: string) {
    return paneId === "p1" ? { name: "x", origin: "http://x.test" } : null;
  }
  async exec(_p: string, a: ExecAction): Promise<ExecResult> {
    if (a.kind !== "click") return { ok: true };
    const v = await this.view();
    const el = v.refs.find((r) => (a.ref ? r.ref === a.ref : r.name === a.text));
    if (!el) return { ok: false, error: "not found" };
    if (el.ref === "e1") this.open = !this.open;
    if (el.ref === "e2") this.flights = !this.flights;
    return { ok: true };
  }
}

const NAME = "turn on live flight";
/** Step 2 asks for a switch the page no longer has: every run hands over (needs_agent) at step index 1. */
const BROKEN: LearnStep[] = [click("DATA LAYERS"), click("Live Flights: OFF"), click("DATA LAYERS")];
const ID = "learned-x";

async function setup(o: { test?: SkillTest; steps?: LearnStep[] } = {}) {
  const store = new MemStore();
  const page = new Page();
  const steps = o.steps ?? BROKEN;
  const data = { v: 1 as const, app: { name: "Flights app", origin: "http://x.test" }, name: NAME, start_url: "http://x.test/", steps, goal: deriveGoal(NAME, steps), ...(o.test ? { test: o.test } : {}) };
  await store.create(ID, buildSkillText(data));
  const runs: SkillRunPayload[] = [];
  const svc = new LearnService({ panes: page, store, settleMs: 0, sleep: async () => {}, run: (p) => void runs.push(p), machine: () => "node-a" });
  return { store, page, svc, runs };
}

const HEX12 = /^[0-9a-f]{12}$/;
const seen = new Set<string>();
const one = (runs: SkillRunPayload[], via: string): SkillRunPayload => {
  assert.equal(runs.length, 1, `exactly one skill_run for via ${via}, got ${runs.length}: ${JSON.stringify(runs)}`);
  const r = runs[0]!;
  assert.equal(r.via, via);
  assert.equal(r.skill, ID);
  assert.equal(r.skill_kind, "learned");
  assert.match(r.run_id, /\S/);
  assert.match(r.skill_hash ?? "", HEX12);
  assert.equal(r.machine, "node-a");
  assert.deepEqual(r.app, { name: "Flights app", origin: "http://x.test" });
  seen.add(via);
  return r;
};

test("C13: an owner run writes one skill_run (via owner); a needs_agent run carries failed_step, missing_target and page_sig; no model", async () => {
  const { svc, runs } = await setup();
  const res = await svc.replay(NAME, "p1", "owner");
  assert.equal(res.status, "needs_agent");
  const r = one(runs, "owner");
  assert.equal(r.result, "needs_agent");
  assert.equal(r.failed_step?.index, 1);
  assert.match(r.failed_step?.text ?? "", /Live Flights/);
  assert.equal(r.missing_target, true);
  assert.match(r.page_sig ?? "", HEX12);
  assert.equal(r.error_code, "needs_agent");
  assert.match(r.error_text ?? "", /Step 2/);
  assert.ok((r.error_text ?? "").length <= 300);
  assert.match(r.fp ?? "", HEX12);
  assert.equal(r.model, undefined);
  assert.equal(r.turn_id, undefined);
  assert.equal(typeof r.ms, "number");
});

test("C13: an agent run_skill writes one skill_run (via agent) with turn_id and model; input values never appear, only inputs_hash", async () => {
  const { svc, runs } = await setup();
  const secret = "Tokyo-Haneda-77";
  await svc.replay(NAME, "p1", "agent", undefined, undefined, { place: secret }, { run: { turn_id: "turn-9", model: "glm-5", agent_id: "coder", mission_id: "m-1", task_id: "t-2" } });
  const r = one(runs, "agent");
  assert.equal(r.turn_id, "turn-9");
  assert.equal(r.model, "glm-5");
  assert.equal(r.agent_id, "coder");
  assert.equal(r.mission_id, "m-1");
  assert.equal(r.task_id, "t-2");
  assert.match(r.inputs_hash ?? "", HEX12);
  assert.ok(!JSON.stringify(r).includes(secret), "the input value is never stored");
});

test("C13: the fast path writes via fast_route; a test run via test; a check-up run via checkup (one record each)", async () => {
  {
    const { svc, runs } = await setup();
    await svc.replay(NAME, "p1", "agent", undefined, undefined, undefined, { run: { via: "fast_route", agent_id: "coder" } });
    assert.equal(one(runs, "fast_route").result, "needs_agent");
  }
  {
    const { svc, runs } = await setup();
    const t = await svc.verify(ID, "p1");
    assert.equal(t.status, "not_working");
    const r = one(runs, "test");
    assert.equal(r.result, "needs_agent", "the test said not working; the run handed over, so needs_agent (counts as failed)");
    assert.equal(r.failed_step?.index, 1);
    assert.equal(r.model, undefined);
  }
  {
    const { svc, runs } = await setup();
    await svc.verify(ID, "p1", { handOver: true });
    assert.equal(one(runs, "checkup").result, "needs_agent");
  }
});

test("C13: a test that runs nothing (app not open, or a skill that may change data) writes no skill_run", async () => {
  const { svc, runs } = await setup();
  const t = await svc.verify(ID, "");
  assert.equal(t.status, "untested");
  assert.equal(runs.length, 0);
});

test("C13: a working run writes result worked with no fp and no error text", async () => {
  const steps = [click("DATA LAYERS"), click("All flights: OFF")];
  const { svc, runs } = await setup({ steps });
  const res = await svc.replay(NAME, "p1", "owner");
  assert.equal(res.status, "done");
  const r = one(runs, "owner");
  assert.equal(r.result, "worked");
  assert.equal(r.fp, "");
  assert.equal(r.error_text, undefined);
  assert.equal(r.failed_step, undefined);
});

test("C13 R122: the mission replay waits for its proof; the proof writes exactly one skill_run (via mission) with the run's details", async () => {
  const { svc, runs } = await setup();
  const res = await svc.replay(NAME, "p1", "agent", undefined, undefined, undefined, { run: { via: "mission", defer: true } });
  assert.equal(res.status, "needs_agent");
  assert.equal(runs.length, 0, "nothing is written before the step's done-when says how it went");
  await svc.markTest(ID, { status: "not_working", reason: "a mission run could not finish it: x", at: new Date(0).toISOString() }, { via: "mission", pane_id: "p1" });
  const r = one(runs, "mission");
  assert.equal(r.result, "needs_agent");
  assert.equal(r.failed_step?.index, 1);
  // a markTest that is not a proof (a share copy keeping its result) writes nothing
  await svc.markTest(ID, { status: "untested", reason: "untested here: app not open" });
  assert.equal(runs.length, 1);
});

test("C13 R122: a skill saved from a confirmed mission step writes one skill_run worked (via mission)", async () => {
  const { svc, runs } = await setup();
  await svc.markTest(ID, { status: "working", reason: "it worked in a mission run and the step's done-when was confirmed", at: new Date(0).toISOString() }, { via: "mission" });
  assert.equal(one(runs, "mission").result, "worked");
});

test("C13: the share arrival test writes exactly one skill_run (via share_test)", async () => {
  const { svc, runs } = await setup({ test: { status: "untested", reason: "it arrived from another machine" } });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "c13-arrival-"));
  const share = { list: async () => ({ skills: [], deleted: [] }), install: async () => ({ state: "kept" }), remove: async () => undefined };
  const audits: string[] = [];
  const arrival = createSkillArrival({
    share: () => share as never,
    service: svc,
    stage: () => svc,
    panes: () => [{ pane_id: "p1", origin: "http://x.test" }],
    writeFile: async () => undefined,
    local: async () => undefined,
    stateFile: path.join(dir, "arrival.json"),
    machine: "node-a",
    audit: (kind) => void audits.push(kind),
    limitMs: 5_000,
  });
  try {
    await arrival.tick();
    const r = one(runs, "share_test");
    assert.equal(r.result, "needs_agent");
    assert.deepEqual(audits, ["skill_share_test"], "the old skill_share_test record is still written");
  } finally {
    arrival.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("C13: a run whose writer throws or rejects never breaks the run (best effort, never awaited)", async () => {
  const store = new MemStore();
  const steps = [click("DATA LAYERS"), click("All flights: OFF")];
  await store.create(ID, buildSkillText({ v: 1, app: { name: "Flights app", origin: "http://x.test" }, name: NAME, start_url: "http://x.test/", steps, goal: deriveGoal(NAME, steps) }));
  const boom = new LearnService({ panes: new Page(), store, settleMs: 0, sleep: async () => {}, run: () => { throw new Error("ledger down"); } });
  assert.equal((await boom.replay(NAME, "p1", "owner")).status, "done");
  const rejects = new LearnService({ panes: new Page(), store, settleMs: 0, sleep: async () => {}, run: () => Promise.reject(new Error("ledger down")) });
  assert.equal((await rejects.replay(NAME, "p1", "owner")).status, "done");
  assert.equal(recordRun({ test: { status: "working" } }, { via: "test", skill: ID, write: () => { throw new Error("x"); } })?.result, "worked");
});

test("C13: error text is masked (K2) and input values are taken out of it and of the failed step", () => {
  const replay: ReplayResult = {
    skill: ID,
    title: NAME,
    status: "failed",
    steps: [{ index: 0, kind: "type", ok: false, via: "", error: "x" }],
    message: "Step 1: could not type Tokyo-Haneda-77 with key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGH",
  };
  const r = skillRunOf({ replay }, { via: "agent", skill: ID, inputs: { place: "Tokyo-Haneda-77" } });
  assert.equal(r.result, "failed");
  assert.equal(r.failed_step?.index, 0);
  assert.ok(!(r.error_text ?? "").includes("Tokyo-Haneda-77"));
  assert.ok(!(r.error_text ?? "").includes("abcdefghijklmnopqrstuvwxyz0123456789"));
  assert.match(r.fp ?? "", HEX12);
  assert.ok(!JSON.stringify(r).includes("Tokyo-Haneda-77"));
});

test("C13: app_version comes from an MCP app's server version and is absent otherwise (never guessed)", () => {
  const mcp = { via: "mcp" as const, endpoint: "/mcp", steps: [] };
  const info = { app: { name: "Flights app", origin: "http://x.test" } };
  assert.deepEqual(appOf(info, { tool: mcp }, () => "2.3.1"), { app: { name: "Flights app", origin: "http://x.test", mcp_server: "/mcp" }, app_version: "2.3.1" });
  assert.deepEqual(appOf(info, { tool: mcp }, () => undefined), { app: { name: "Flights app", origin: "http://x.test", mcp_server: "/mcp" } });
  assert.deepEqual(appOf(info, { tool: { ...mcp, via: "api" } }, () => "2.3.1"), { app: { name: "Flights app", origin: "http://x.test" } });
  assert.deepEqual(appOf(info, {}, () => "2.3.1"), { app: { name: "Flights app", origin: "http://x.test" } });
  // the MCP initialize answer, as JSON or as an event stream
  assert.equal(mcpServerVersion(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-03-26", serverInfo: { name: "flights", version: "2.3.1" } } })), "2.3.1");
  assert.equal(mcpServerVersion(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 1, result: { serverInfo: { name: "f", version: "0.9" } } })}\n\n`), "0.9");
  assert.equal(mcpServerVersion(JSON.stringify({ result: { serverInfo: { name: "f" } } })), undefined);
  assert.equal(mcpServerVersion("not json"), undefined);
  const r = skillRunOf({ test: { status: "working" } }, { via: "test", skill: ID, ...appOf(info, { tool: mcp }, () => "2.3.1") });
  assert.equal(r.app_version, "2.3.1");
  assert.equal(skillRunOf({ test: { status: "working" } }, { via: "test", skill: ID, ...appOf(info, {}, () => "2.3.1") }).app_version, undefined);
});

test("C13: an agent's run_skill call carries turn_id and model through the pane act name; a call without them is the fast path", () => {
  const meta = { agent_id: "coder", turn_id: "turn-9", model: "glm-5" };
  const withInputs = decodeSkillCall(`Go to [place]\u001f${JSON.stringify({ place: "Tokyo" })}\u001e${JSON.stringify(meta)}`);
  assert.equal(withInputs.name, "Go to [place]");
  assert.deepEqual(withInputs.inputs, { place: "Tokyo" });
  assert.deepEqual(withInputs.run, { via: "agent", ...meta });
  const plain = decodeSkillCall(`show cloud layer\u001e${JSON.stringify(meta)}`);
  assert.equal(plain.name, "show cloud layer");
  assert.equal(plain.inputs, undefined);
  assert.equal(plain.run.via, "agent");
  assert.deepEqual(decodeSkillCall("show cloud layer"), { name: "show cloud layer", run: { via: "fast_route" } });
  // a bad meta part never breaks the call
  assert.equal(decodeSkillCall("show cloud layer\u001e{oops").name, "show cloud layer");
});

test("C13 MEMEVAL: the 6 ways a learned skill runs each leave a skill_run", () => {
  const ways = ["owner", "agent", "test", "checkup", "mission", "share_test"];
  const covered = ways.filter((w) => seen.has(w)).length;
  console.log(`MEMEVAL m13_run_coverage=${covered}/${ways.length} fast_route=${seen.has("fast_route") ? 1 : 0}`);
  assert.equal(covered, ways.length);
});
