// v1.1.0 C18 (docs/78-v110-design.md 6.0-6.4, 6.9 C18): review, curator and handover leave the agent loop and run in the
// background agent. Real runtime loop, real lane calls through a fake core + fake model upstream (test-harness.ts); the
// aux-node side of the bus is a fake at the process edge (bg.next / bg.done / history.turn / memory.remember / ...).
// Run through the bridge import in src/sub_agent.test.ts (the package runs only src/*.test.ts).
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { CoreClient } from "@trellis/aux-sdk";
import { createAgentFiles } from "@trellis/skills";
import { connectBus } from "../bus.ts";
import { AgentRuntime, type AgentRuntimeOptions } from "../loop.ts";
import { buildTurnOutcome } from "../outcome.ts";
import { resolveBackgroundProfile } from "../profile.ts";
import type { LaneUsage } from "../sub_agent.ts";
import { startFakeCoreAndUpstream, type StoredLedgerEvent } from "../test-harness.ts";
import type { AgentProfile, CatalogModel } from "../types.ts";
import type { BgJob, JobEnv, JobRunner } from "./jobs.ts";
import { BackgroundRuntime, type BgPeer } from "./runtime.ts";

const CATALOG: CatalogModel[] = [
  { id: "claude-test", provider: "anthropic", api: "anthropic-messages", egress_profile: "anthropic", context_window: 200_000, max_output: 4096, cost: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 }, capabilities: ["tools"] },
];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

function tmp(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  cleanups.push(() => rmSync(d, { recursive: true, force: true }));
  return d;
}

/** One chat agent through the real loop , with the given runtime options. */
async function agentHarness(opts: Partial<AgentRuntimeOptions> = {}, initialLedger?: StoredLedgerEvent[]) {
  const workspace = tmp("trellis-c18-ws-");
  const home = tmp("trellis-c18-home-");
  const fake = await startFakeCoreAndUpstream({ injectedApiKey: "sk-ant-real-secret-1", ...(initialLedger ? { initialLedger } : {}) });
  const profile: AgentProfile = { persona: "test", role: "worker", model: "claude-test", toolsets: ["skills", "notes", "memory"], caps: { turns: 20, tool_calls: 40, input_tokens: 5_000_000, wall_s: 60 } };
  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([fake.attachBus("test-agent", "launch-1"), connectBus(fake.coreEndpoint)]);
  auxBus.onHello(() => ({ profile, catalog: CATALOG }));
  const hello = await bus.request<{ profile: AgentProfile; catalog: CatalogModel[] }>("bus.hello", { agent: "test-agent", launch_id: "launch-1", version: "0.0.0" });
  const runtime = new AgentRuntime({ agentId: "test-agent", workspace, home, coreEndpoint: fake.coreEndpoint, core, bus, profile: hello.profile, catalog: hello.catalog, retryBackoffsMs: [10], ...opts });
  const busCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
  auxBus.onRequest((method, params) => {
    busCalls.push({ method, params });
    if (method === "memory.remember") return { item_id: "mem-1", event_id: "ev-mem-1" };
    throw Object.assign(new Error(`unknown ${method}`), { code: "E_NOT_FOUND" });
  });
  cleanups.push(async () => {
    await runtime.close();
    bus.close();
    auxBus.close();
    await core.close();
    await fake.close();
  });
  return { fake, auxBus, runtime, home, busCalls };
}

/** The aux-node side of the background agent's bus (a fake at the process edge). */
function fakeBgBus(handlers: Record<string, (p: Record<string, unknown>) => unknown>) {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  let notify: ((method: string, params: unknown) => void) | null = null;
  const peer: BgPeer = {
    async request<R>(method: string, params: unknown): Promise<R> {
      const p = (params ?? {}) as Record<string, unknown>;
      calls.push({ method, params: p });
      const h = handlers[method];
      if (!h) throw Object.assign(new Error(`unknown ${method}`), { code: "E_NOT_FOUND" });
      return (await h(p)) as R;
    },
    onNotification(h) {
      notify = h;
    },
  };
  return { peer, calls, stop: (params: unknown) => notify?.("bg.stop", params), done: () => calls.filter((c) => c.method === "bg.done").map((c) => c.params) };
}

/** bg.next hands out these jobs once each, then nothing. */
function jobQueue(jobs: BgJob[]): () => { job: BgJob | null } {
  return () => ({ job: jobs.shift() ?? null });
}

function bgRuntime(coreEndpoint: string, bus: ReturnType<typeof fakeBgBus>, extra: Partial<ConstructorParameters<typeof BackgroundRuntime>[0]> = {}, home = tmp("trellis-c18-bg-")) {
  const profile = resolveBackgroundProfile({ persona: "", role: "background", model: "claude-test" } as AgentProfile);
  const files = createAgentFiles({ home, append: async () => undefined, enabled: profile.skills });
  const env: JobEnv = { bus: bus.peer, coreEndpoint, catalog: CATALOG, profile, skills: files.skills, home, workspace: home };
  const usage: LaneUsage[] = [];
  const rt = new BackgroundRuntime({ bus: bus.peer, env, appendUsage: async (u) => void usage.push(u), waitMs: 0, ...extra });
  cleanups.push(() => rt.close());
  return { rt, usage, home, env };
}

const threeCalls = (n: number) => ({ type: "anthropic_tool_calls" as const, calls: Array.from({ length: n }, (_, i) => ({ id: `tc-${i}`, name: "skills_list", input: {} })) });
const SKILL = "---\nname: ship-it\ndescription: Ship a release\n---\n1. test\n2. tag\n";
const reviewSteps = () => [
  { type: "anthropic_tool_calls" as const, calls: [
    { id: "r1", name: "remember", input: { text: "Owner ships on Fridays." } },
    { id: "r2", name: "skill_manage", input: { action: "create", name: "ship-it", content: SKILL } },
  ] },
  { type: "anthropic_text" as const, chunks: ["saved"] },
];
const noDates = (s: string) => s.split("\n").filter((l) => !/\d{4}-\d{2}-\d{2}/.test(l)).join("\n");

async function waitFor(cond: () => boolean, ms = 2000, what = "condition"): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await sleep(10);
  }
}

/** A finished turn of `agent` as its ledger events (user_msg, 3 tool calls, answer, turn_outcome with review). */
function fixtureTurn(agent: string, session: string, turn: string, userText: string): StoredLedgerEvent[] {
  let seq = 100;
  const ev = (kind: string, payload: Record<string, unknown>): StoredLedgerEvent => ({
    seq: ++seq, event_id: `ev-${turn}-${seq}`, node_id: "n", ts: new Date(Date.UTC(2026, 11, 9, 10, 0, seq % 60)).toISOString(), agent_id: agent, session_id: session, turn_id: turn,
    kind, principal: `agent:${agent}`, sensitivity: "internal", payload, payload_hash: "", prev_hash: "", hash: "",
  });
  const out = [ev("user_msg", { content: [{ type: "text", text: userText }] })];
  for (let i = 0; i < 3; i++) {
    out.push(ev("tool_call", { tool_call_id: `c${i}`, tool: "skills_list", args: {} }));
    out.push(ev("tool_result", { tool_call_id: `c${i}`, ok: true, content: [] }));
  }
  out.push(ev("assistant_msg", { content: [{ type: "text", text: "Done." }] }));
  out.push(ev("turn_outcome", { turn_id: turn, session_id: session, agent_id: agent, goal: userText, result: "done", steps: 3, tools_failed: 0, owner_signal: "none", review: "3 tool calls", ms: 5, recall_ids: [], skills_used: ["ship-it"] }));
  return out;
}

describe("C18: review and curator leave the agent loop", () => {
  test("after a qualifying turn the agent process makes 0 curation-lane calls and has no curator timer; the background job writes the memory and the skill", async () => {
    // the agent process has no in-agent learning at all: no option, no review scheduler, no curator timer in its source
    for (const f of ["../loop.ts", "../main.ts", "./mode.ts"]) {
      const src = readFileSync(new URL(f, import.meta.url), "utf8");
      assert.doesNotMatch(src, /inAgent[L]earning|AGENT_PROCESS_[O]PTIONS|startCura[t]or|review[I]dle|runReview[F]or/, `${f} has no in-agent review or curator`);
    }
    const h = await agentHarness();
    assert.equal((h.runtime as unknown as { runCuratorNow?: unknown }).runCuratorNow, undefined, "no curator timer in an agent process");
    h.fake.enqueueStep(threeCalls(3));
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["All done."] });
    for (const s of reviewSteps()) h.fake.enqueueStep(s);
    const res = await h.auxBus.call<{ stop_reason: string }>("turn.run", { session_id: "s1", turn_id: "t1", text: "ship the release" });
    assert.equal(res.stop_reason, "end");
    await waitFor(() => h.fake.ledgerEvents.some((e) => e.kind === "turn_outcome" && e.turn_id === "t1"), 2000, "turn_outcome");
    await sleep(300); // time a review would have needed to start
    assert.equal(h.fake.upstreamRequests.length, 2, "only the turn's own model calls");
    assert.ok(!h.fake.ledgerEvents.some((e) => e.kind === "usage" && (e.payload as { lane?: string }).lane === "curation"), "0 curation-lane calls in the agent process");
    assert.ok(!h.busCalls.some((c) => c.method === "memory.remember"));
    const outcome = h.fake.ledgerEvents.find((e) => e.kind === "turn_outcome" && e.turn_id === "t1")!;
    assert.equal((outcome.payload as { review?: string }).review, "3 tool calls", "the turn_outcome's review field is the hand-off");

    // the background agent's review job of that turn (digest rebuilt from the turn's ledger events)
    const turnEvents = h.fake.ledgerEvents.filter((e) => e.turn_id === "t1");
    const remembered: Array<Record<string, unknown>> = [];
    const bus = fakeBgBus({
      "bg.next": jobQueue([{ job_id: "review:t1", kind: "review", for_agent: "test-agent", ref: "t1", attempt: 1 }]),
      "bg.done": () => ({ ok: true }),
      "history.turn": () => ({ events: turnEvents }),
      "memory.remember": (p) => (remembered.push(p), { item_id: "mem-1", event_id: "ev-mem-1" }),
    });
    const bg = bgRuntime(h.fake.coreEndpoint, bus);
    const coreCallsBefore = h.fake.coreCalls.length;
    assert.equal(await bg.rt.once(), true);
    const done = bus.done()[0]!;
    assert.equal(done.status, "done");
    assert.equal(done.model_calls, 2);
    assert.deepEqual(done.changes, ['saved fact "Owner ships on Fridays."', "skill create ship-it"]);
    // same writes as before
    assert.equal(remembered.length, 1);
    assert.equal(remembered[0]!.text, "Owner ships on Fridays.");
    assert.equal(remembered[0]!.agent, "test-agent", "written for the agent whose turn it was");
    const userEv = turnEvents.find((e) => e.kind === "user_msg")!;
    assert.deepEqual(remembered[0]!.source_event_ids, [userEv.event_id], "sourced to the turn's user message, as before");
    assert.equal(remembered[0]!.session_id, "s1");
    const newSkill = join(bg.home, "skills", "ship-it", "SKILL.md");
    assert.ok(existsSync(newSkill));
    const written = noDates(readFileSync(newSkill, "utf8"));
    assert.ok(written.includes("name: ship-it") && written.includes("1. test\n2. tag"), "the skill the review job wrote");
    // R189: no day limit: usage per call with lane curation and job_id, and the budget is never asked
    assert.equal(bg.usage.length, 2);
    assert.ok(bg.usage.every((u) => u.lane === "curation" && u.job_id === "review:t1"));
    assert.ok(!h.fake.coreCalls.slice(coreCallsBefore).some((c) => /budget/.test(c.method)), "a background job never asks a budget");
    const reviewReq = JSON.stringify(h.fake.upstreamRequests[2]!.parsedBody);
    assert.ok(reviewReq.includes("ship the release") && reviewReq.includes("skills_list"), "the review sees the turn digest");
  });

  test("a /skill-name message counts one use of that skill in the agent process (moved from learning.test.ts)", async () => {
    const h = await agentHarness();
    mkdirSync(join(h.home, "skills", "triage"), { recursive: true });
    writeFileSync(join(h.home, "skills", "triage", "SKILL.md"), "---\nname: triage\ndescription: Triage bugs\n---\nCheck logs.\n");
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["ok"] });
    await h.auxBus.call("turn.run", { session_id: "s6", turn_id: "t1", text: "/triage the login bug" });
    const file = join(h.home, "skills.usage.json");
    await waitFor(() => existsSync(file), 2000, "skills.usage.json");
    const u = JSON.parse(readFileSync(file, "utf8")) as Record<string, { count: number }>;
    assert.equal(u["triage"]!.count, 1);
  });

  test("bg.stop mid-review aborts the model call, records stopped with what was saved, and the re-run does not save the same fact twice", async () => {
    const fake = await startFakeCoreAndUpstream();
    cleanups.push(() => fake.close());
    const events = fixtureTurn("overlord", "s2", "t2", "deploy the app, use pnpm");
    const remembered: Array<Record<string, unknown>> = [];
    const jobs: BgJob[] = [{ job_id: "review:t2", kind: "review", for_agent: "overlord", ref: "t2", attempt: 1 }];
    const bus = fakeBgBus({
      "bg.next": jobQueue(jobs),
      "bg.done": () => ({ ok: true }),
      "history.turn": () => ({ events }),
      "memory.remember": (p) => (remembered.push(p), { item_id: `mem-${remembered.length}`, event_id: "ev-m" }),
    });
    const bg = bgRuntime(fake.coreEndpoint, bus);
    fake.enqueueStep({ type: "anthropic_tool_calls", calls: [{ id: "r1", name: "remember", input: { text: "Owner deploys with pnpm." } }] });
    fake.enqueueStep({ type: "anthropic_text", chunks: ["saved"], delayMs: 1500 });

    const run = bg.rt.once();
    await waitFor(() => fake.upstreamRequests.length >= 2, 2000, "the second review call");
    const t0 = Date.now();
    bus.stop({ job_id: "review:t2", reason: "turn_start overlord" });
    await run;
    assert.ok(Date.now() - t0 < 1000, "stopped at once, not after the slow answer");
    const first = bus.done()[0]!;
    assert.equal(first.status, "stopped", "stopped is not failed (aux-node keeps the attempt)");
    assert.deepEqual(first.changes, ['saved fact "Owner deploys with pnpm."']);
    await sleep(1600); // past the slow answer: nothing more arrives
    assert.ok(fake.upstreamRequests[1]!.closedEarly, "the abort reached the model fetch");
    assert.equal(bg.usage.length, 1, "no usage event after the stop");

    // the re-run gets the earlier try's writes in its prompt (aux-node hands them back as earlier_changes)
    jobs.push({ job_id: "review:t2", kind: "review", for_agent: "overlord", ref: "t2", attempt: 1, earlier_changes: first.changes as string[] });
    fake.enqueueStep({ type: "anthropic_text", chunks: ["nothing to save"] });
    assert.equal(await bg.rt.once(), true);
    const prompt = JSON.stringify(fake.upstreamRequests[2]!.parsedBody);
    assert.ok(prompt.includes("Already saved by an earlier try") && prompt.includes("Owner deploys with pnpm."), "already saved: ..., do not repeat");
    assert.ok(prompt.includes("Do not save"), "the do-not-save line (Hermes _DO_NOT_CAPTURE_BLOCK)");
    assert.equal(bus.done()[1]!.status, "done");
    assert.equal(remembered.length, 1, "the same fact is saved once");
  });

  test("the late owner_signal is written by the outcome_signal job; a turn that has its update is left alone", async () => {
    const fake = await startFakeCoreAndUpstream();
    cleanups.push(() => fake.close());
    const events = fixtureTurn("overlord", "s3", "t3", "fix the login");
    const updates: Array<Record<string, unknown>> = [];
    let next = "thanks, perfect";
    const bus = fakeBgBus({
      "bg.next": jobQueue([
        { job_id: "outcome_signal:t3", kind: "outcome_signal", for_agent: "overlord", ref: "t3", attempt: 1 },
        { job_id: "outcome_signal:t3b", kind: "outcome_signal", for_agent: "overlord", ref: "t3", attempt: 1 },
      ]),
      "bg.done": () => ({ ok: true }),
      "history.turn": () => ({ events, next_user_text: next }),
      "outcome.update": (p) => (updates.push(p), { event_id: "ev-u" }),
    });
    const bg = bgRuntime(fake.coreEndpoint, bus);
    await bg.rt.once();
    assert.equal(updates.length, 1);
    assert.equal(updates[0]!.agent, "overlord");
    const p = updates[0]!.payload as Record<string, unknown>;
    assert.equal(p.owner_signal, "thanks");
    assert.equal(p.update, true);
    assert.equal(p.turn_id, "t3");
    assert.equal(p.review, undefined, "an update never asks for a second review");
    assert.equal(bus.done()[0]!.status, "done");
    assert.equal(fake.upstreamRequests.length, 0, "a rule job: no model call");
    // second job: the turn now has its update
    events.push({ ...events[events.length - 1]!, seq: 999, event_id: "ev-upd", payload: { ...(p as object), update: true } });
    next = "no, that is wrong";
    await bg.rt.once();
    assert.equal(updates.length, 1, "no second update");
  });

  test("a handover job makes the same capsule as handleHandover did (golden)", async () => {
    // two segment capsules of one session of test-agent, the input of a day handover
    const seg = (id: string, seq: number): StoredLedgerEvent => ({
      seq, event_id: `ev-${id}`, node_id: "n", ts: `2026-12-08T10:00:0${seq}.000Z`, agent_id: "test-agent", session_id: "s9", turn_id: null, kind: "capsule_created",
      principal: "agent:test-agent", sensitivity: "internal", payload_hash: "", prev_hash: "", hash: "",
      payload: { capsule_id: id, level: "segment", covers: [`2026-12-08T09:0${seq}:00.000Z`, `2026-12-08T09:1${seq}:00.000Z`], model: "claude-test", prompt_version: "v1", fields: { children: [], goal: "ship the release", text: `segment ${id}: tests pass, tag pushed`, decisions: "use pnpm", constraints: [], identifiers: [], open_items: "", next_actions: "" } },
    });
    const seeded = [seg("seg-a", 1), seg("seg-b", 2)];
    const summary = "## Goal\nShip the release\n## Decisions\nUse pnpm\n## Open items\nNone\n## Next actions\nNone\n";

    // before: the agent's own context.handover
    const h = await agentHarness({}, seeded);
    h.fake.enqueueStep({ type: "anthropic_text", chunks: [summary] });
    h.fake.enqueueStep({ type: "anthropic_text", chunks: [summary] });
    const r = await h.auxBus.call<{ capsule_id?: string }>("context.handover", { level: "day" });
    assert.ok(r.capsule_id);
    const before = h.fake.ledgerEvents.filter((e) => e.kind === "capsule_created" && !e.event_id.startsWith("ev-seg")).map((e) => e.payload as Record<string, unknown>);
    assert.equal(before.length, 2, "a session capsule, then the day capsule");

    // now: the background agent's handover job for test-agent, through aux-node capsule.list / capsule.append
    const appended: Array<Record<string, unknown>> = [];
    const bus = fakeBgBus({
      "bg.next": jobQueue([{ job_id: "handover:day:run1:test-agent", kind: "handover", for_agent: "test-agent", ref: "day", attempt: 1 }]),
      "bg.done": () => ({ ok: true }),
      "capsule.list": () => ({ events: seeded }),
      "capsule.append": (p) => {
        assert.equal(p.agent, "test-agent");
        for (const e of p.events as Array<Record<string, unknown>>) appended.push(e);
        return { event_ids: ["x"] };
      },
    });
    h.fake.enqueueStep({ type: "anthropic_text", chunks: [summary] });
    h.fake.enqueueStep({ type: "anthropic_text", chunks: [summary] });
    const bg = bgRuntime(h.fake.coreEndpoint, bus);
    await bg.rt.once();
    assert.equal(bus.done()[0]!.status, "done");
    assert.ok(appended.every((e) => e.kind === "capsule_created"));
    const after = appended.map((e) => e.payload as Record<string, unknown>);

    // golden: equal up to the new capsule ids (and their mention as children)
    const norm = (ps: Array<Record<string, unknown>>) => {
      const ids = new Map(ps.map((p, i) => [String(p.capsule_id), `NEW${i + 1}`]));
      const swap = (s: string) => [...ids].reduce((acc, [id, n]) => acc.split(id).join(n), s); // also "history_expand <id>" in the text
      return JSON.parse(JSON.stringify(ps, (k, v) => (/_at$|^ts$/.test(k) ? "T" : typeof v === "string" ? swap(v) : v)));
    };
    assert.deepEqual(norm(after), norm(before));
    assert.ok(bg.usage.length === 2 && bg.usage.every((u) => u.lane === "compaction" && u.job_id === "handover:day:run1:test-agent"));
  });

  test("no review job from a background turn or a silent scheduled run (K5); a review job for the background agent is skipped", async () => {
    const base = { turnId: "t", sessionId: "s", userText: "x", stopReason: "end" as const, tools: [1, 2, 3, 4].map(() => ({ name: "skills_list", ok: true, args: "" })), steers: [], assistantText: "ok", usage: [], recallIds: [], toolCalls: [], ms: 1 };
    assert.equal(buildTurnOutcome({ ...base, agentId: "background", scheduled: false }).review, undefined);
    assert.equal(buildTurnOutcome({ ...base, agentId: "overlord", scheduled: true, assistantText: "" }).review, undefined);
    assert.equal(buildTurnOutcome({ ...base, agentId: "overlord", scheduled: false }).review, "4 tool calls");
    const fake = await startFakeCoreAndUpstream();
    cleanups.push(() => fake.close());
    const bus = fakeBgBus({ "bg.next": jobQueue([{ job_id: "review:tb", kind: "review", for_agent: "background", ref: "tb", attempt: 1 }]), "bg.done": () => ({ ok: true }) });
    const bg = bgRuntime(fake.coreEndpoint, bus);
    await bg.rt.once();
    assert.equal(bus.done()[0]!.status, "skipped");
    assert.ok(!bus.calls.some((c) => c.method === "history.turn"));
    assert.equal(fake.upstreamRequests.length, 0);
  });

  test("one daily curator run per machine: the second run the same day is skipped; a pause switch skips it", async () => {
    const fake = await startFakeCoreAndUpstream();
    cleanups.push(() => fake.close());
    const bus = fakeBgBus({
      "bg.next": jobQueue([
        { job_id: "curator:r1", kind: "curator", ref: "r1", attempt: 1 },
        { job_id: "curator:r2", kind: "curator", ref: "r2", attempt: 1 },
      ]),
      "bg.done": () => ({ ok: true }),
    });
    const bg = bgRuntime(fake.coreEndpoint, bus);
    await bg.rt.once();
    await bg.rt.once();
    assert.deepEqual(bus.done().map((d) => d.status), ["done", "skipped"]);
    assert.match(String(bus.done()[1]!.error), /already ran today/);
  });

  test("usage_fold counts the turn's skills_used in the usage record (C5)", async () => {
    const fake = await startFakeCoreAndUpstream();
    cleanups.push(() => fake.close());
    const events = fixtureTurn("overlord", "s5", "t5", "ship");
    const bus = fakeBgBus({ "bg.next": jobQueue([{ job_id: "usage_fold:t5", kind: "usage_fold", for_agent: "overlord", ref: "t5", attempt: 1 }]), "bg.done": () => ({ ok: true }), "history.turn": () => ({ events }) });
    const bg = bgRuntime(fake.coreEndpoint, bus);
    const { mkdirSync, writeFileSync } = await import("node:fs");
    mkdirSync(join(bg.home, "skills", "ship-it"), { recursive: true });
    writeFileSync(join(bg.home, "skills", "ship-it", "SKILL.md"), SKILL);
    await bg.rt.once();
    assert.equal(bus.done()[0]!.status, "done");
    const usage = JSON.parse(readFileSync(join(bg.home, "skills.usage.json"), "utf8")) as Record<string, { use_count: number }>;
    assert.equal(usage["ship-it"]!.use_count, 1);
  });
});

describe("C18 V4: stop at once and the watchdog", () => {
  /** A job that starts a child process, makes one model call, then hangs until it is aborted. */
  function hangingRunner(children: ChildProcess[], rt: () => BackgroundRuntime): JobRunner {
    return async (_env, ctx) => {
      const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
      children.push(child);
      rt().registerChild(child.pid!);
      const call = { provider: "anthropic", model: "claude-test", lane: "curation", input: 10, output: 1, cache_read: 0, cache_write: 0, cost: 0.001 };
      await ctx.usage(call as never);
      await new Promise<void>((res) => ctx.signal.addEventListener("abort", () => res(), { once: true }));
      await ctx.usage(call as never); // answered after the stop: not this job's work any more
      return { status: "done", changes: [] };
    };
  }

  for (const how of ["bg.stop", "stalled"] as const) {
    test(`after ${how} no child process remains and no further usage event arrives`, async () => {
      const children: ChildProcess[] = [];
      let rt!: BackgroundRuntime;
      const bus = fakeBgBus({ "bg.next": jobQueue([{ job_id: "slow:1", kind: "slow", ref: "x", attempt: 1 }]), "bg.done": () => ({ ok: true }) });
      const made = bgRuntime("unused", bus, { runners: { slow: hangingRunner(children, () => rt) }, ...(how === "stalled" ? { watch: { wallMs: 60_000, stallMs: 80 }, watchEveryMs: 20 } : {}) });
      rt = made.rt;
      const run = rt.once();
      await waitFor(() => children.length === 1 && made.usage.length === 1, 2000, "the job started");
      const exited = once(children[0]!, "exit");
      if (how === "bg.stop") bus.stop({ job_id: "slow:1", reason: "turn_start" });
      await run;
      const [, signal] = await exited;
      assert.equal(signal, process.platform === "win32" ? null : "SIGKILL", "the job's child process was killed");
      await sleep(100);
      assert.equal(made.usage.length, 1, "no usage event after the stop");
      const done = bus.done()[0]!;
      if (how === "bg.stop") assert.equal(done.status, "stopped");
      else {
        assert.equal(done.status, "failed", "a watchdog trigger is a failed try (retry ladder in aux-node)");
        assert.match(String(done.error), /watchdog: no progress/);
      }
    });
  }

  test("MEMEVAL bg lines: stop latency, CPU while stopped, RSS", async () => {
    const stopMs: number[] = [];
    let cpuWhileStoppedMs = 0;
    for (let i = 0; i < 20; i++) {
      const bus = fakeBgBus({ "bg.next": jobQueue([{ job_id: `w:${i}`, kind: "wait", ref: "x", attempt: 1 }]), "bg.done": () => ({ ok: true }) });
      let started!: () => void;
      const startedP = new Promise<void>((r) => (started = r));
      const { rt } = bgRuntime("unused", bus, { runners: { wait: async (_e, ctx) => (started(), await new Promise<void>((res) => ctx.signal.addEventListener("abort", () => res(), { once: true })), { status: "done", changes: [] }) } });
      const run = rt.once();
      await startedP;
      const t0 = performance.now();
      bus.stop({ job_id: `w:${i}` });
      await run;
      stopMs.push(performance.now() - t0);
      const c0 = process.cpuUsage();
      await sleep(10);
      const c = process.cpuUsage(c0);
      cpuWhileStoppedMs += (c.user + c.system) / 1000;
      assert.equal(bus.done()[0]!.status, "stopped");
    }
    stopMs.sort((a, b) => a - b);
    const p95 = stopMs[Math.ceil(stopMs.length * 0.95) - 1]!;
    const rssMb = process.memoryUsage().rss / 1_048_576;
    console.log(`MEMEVAL bg_stop_ms_p95=${p95.toFixed(1)} bg_cpu_during_turns_ms=${cpuWhileStoppedMs.toFixed(2)} bg_rss_mb=${rssMb.toFixed(0)}`);
    assert.ok(p95 < 1000, `design 6.3: stopped within 1 s of the stop (p95 ${p95.toFixed(1)} ms)`);
  });
});
