// v1.1.0 C15b (docs/78-v110-design.md 5.3, 6.2, 6.9 'C15'; CHANGELOG R186): the background agent's bus methods skill.health_facts,
// skill.health_review and memory.agents over the real agent socket, and one skill_health job run end to end.
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";

import { CoreClient, type LedgerEvent } from "@trellis/aux-sdk";

import { BackgroundRuntime } from "../../agent-runtime/src/background/runtime.ts";
import { makeSkillHealthJob } from "../../agent-runtime/src/background/jobs/skill_health.ts";
import { bgJob } from "../../memory/src/projection.ts";
import { skillHealth } from "../../memory/src/skill_runs.ts";
import { AgentManager, BUS_EXTENSION_METHODS } from "./agents.ts";
import { BackgroundService, resetNodeBackground } from "./background.ts";
import { BackgroundGate } from "./background_gate.ts";
import { coreAppendFn, coreReadFn, MEMORY_BACKGROUND_METHODS, MEMORY_BUS_METHODS, MemoryService } from "./memory.ts";
import { helloAgent, startFakeCore, tempDir, waitFor, writeConfig, type FakeAgentCtx, type FakeCore } from "./testutil.ts";

const AGENT = `persona = "P"\nrole = "r"\nmodel = "m"\n`;
const forbidden = (e: { code?: unknown; message?: string }): boolean => /background|E_FORBIDDEN/.test(`${e.code} ${e.message}`);

interface Rig {
  dir: string;
  core: FakeCore;
  client: CoreClient;
  mem: MemoryService;
  mgr: AgentManager;
  call<R = unknown>(agent: string, method: string, params?: unknown): Promise<R>;
  peer(agent: string): FakeAgentCtx["peer"];
  close(): Promise<void>;
}

async function rig(
  t: Parameters<typeof tempDir>[0],
  extensions?: (mem: MemoryService, client: CoreClient, dir: string) => { handlers: Record<string, (agent: string, params: unknown) => Promise<unknown>>; close?: () => void },
): Promise<Rig> {
  const dir = tempDir(t, "trellis-c15b-");
  const configDir = writeConfig(dir, { "agents/overlord.toml": AGENT, "agents/background.toml": AGENT });
  const peers = new Map<string, FakeAgentCtx>();
  const core = await startFakeCore(dir, { onAgent: helloAgent((ctx) => void peers.set(ctx.agent, ctx)) });
  const client = new CoreClient({ endpoint: core.endpoint });
  const mem = await MemoryService.open({
    stateDir: path.join(dir, "state"),
    embedder: "off",
    read: coreReadFn(client),
    append: coreAppendFn(client),
    agentHome: (a) => path.join(dir, "homes", a),
  });
  const ext = extensions?.(mem, client, dir);
  const mgr = new AgentManager({ core: client, configDir, busAttachTimeoutMs: 2000, memory: mem, ...(ext ? { busExtensions: { handlers: ext.handlers } } : {}) });
  const close = async (): Promise<void> => {
    mgr.closeAll();
    ext?.close?.();
    await mem.close();
    await client.close();
    await core.close();
    resetNodeBackground();
  };
  try {
    await mgr.startAgent("overlord");
    await mgr.startAgent("background");
    await waitFor(() => peers.has("overlord") && peers.has("background"), 2000, "agent hellos");
  } catch (e) {
    await close();
    throw e;
  }
  return {
    dir,
    core,
    client,
    mem,
    mgr,
    call: <R>(agent: string, method: string, params: unknown = {}) => peers.get(agent)!.peer.call<R>(method, params as Record<string, unknown>),
    peer: (agent) => peers.get(agent)!.peer,
    close,
  };
}

function run(core: FakeCore, result: "worked" | "failed", run_id: string, via = "agent"): LedgerEvent {
  return core.push({
    kind: "skill_run",
    agent_id: "overlord",
    session_id: "s1",
    principal: "agent:overlord",
    payload: {
      skill: "deploy",
      run_id,
      result,
      via,
      skill_hash: "h1",
      steps_version: 1,
      app_version: "1.0",
      machine: "pc1",
      agent_id: "overlord",
      ...(result === "failed"
        ? { failed_step: { index: 2, text: "Click Publish" }, error_code: "target_missing", error_text: 'Step 2 "Click Publish" not found on the page', missing_target: true }
        : {}),
    },
  });
}

/** A good test run, a good run, then two identical failures at step 2 (its target gone). */
function seedBroken(core: FakeCore): { good: LedgerEvent; firstBad: string } {
  run(core, "worked", "r1", "test");
  const good = run(core, "worked", "r2");
  run(core, "failed", "r3");
  run(core, "failed", "r4");
  return { good, firstBad: "r3" };
}

const reviews = (core: FakeCore): LedgerEvent[] => core.ledger.filter((e) => e.kind === "skill_health_review");

test("C15b end to end: a worked-then-failed skill gets one skill_health job, the background agent runs it and one review is written", async (t) => {
  const r = await rig(t, (mem, client, dir) => {
    const gate = new BackgroundGate({ settleMs: 0, claimFile: path.join(dir, "job.claim") });
    const svc = new BackgroundService({
      gate,
      db: () => mem.db,
      sync: () => mem.sync(),
      append: coreAppendFn(client),
      agents: null,
      configDir: path.join(dir, "config"),
      stateDir: path.join(dir, "state"),
      machine: () => "pc1",
    });
    return {
      handlers: svc.busHandlers(),
      close: () => {
        svc.close();
        gate.close();
      },
    };
  });
  try {
    const { firstBad } = seedBroken(r.core);
    await r.mem.sync();
    const jobId = `skill_health:deploy:${firstBad}`;
    const waiting = r.mem.db.stmt("SELECT job_id, kind, ref, state FROM bg_jobs WHERE kind = 'skill_health'").all() as Array<Record<string, unknown>>;
    assert.deepEqual(
      waiting.map((j) => ({ ...j })),
      [{ job_id: jobId, kind: "skill_health", ref: "skill:deploy", state: "waiting" }],
    );

    const peer = r.peer("background");
    const bus = { request: <R = unknown>(m: string, p: unknown): Promise<R> => peer.call<R>(m, p as Record<string, unknown>), onNotification: () => {} };
    let asked = 0;
    let modelCalls = -1;
    const rt = new BackgroundRuntime({
      bus,
      env: { bus, now: () => new Date("2026-11-20T12:00:00.000Z") } as never,
      appendUsage: async () => undefined,
      runners: {
        skill_health: makeSkillHealthJob({
          ask: () => async () => {
            asked++;
            return '{"cause":"x","action":"repair","why":"y"}';
          },
          onModelCalls: (n) => {
            modelCalls = n;
          },
        }),
      },
      waitMs: 0,
    });
    assert.equal(await rt.once(), true, "bg.next handed the skill_health job out");
    await r.mem.sync();

    const revs = reviews(r.core);
    assert.equal(revs.length, 1, "exactly one skill_health_review event");
    const ev = revs[0]!;
    assert.equal(ev.agent_id, "background");
    const p = ev.payload as Record<string, unknown>;
    assert.equal(p.skill, "deploy");
    assert.equal(p.first_bad_run, firstBad);
    // rules decide (no model call): the page changed and only the failed step's target is gone -> repair
    assert.equal(p.action, "repair");
    assert.equal(p.by, "rules");
    assert.match(String(p.cause), /step 2 "Click Publish"/);
    assert.equal(asked, 0, "the model was not asked");
    assert.equal(modelCalls, 0);

    const h = skillHealth(r.mem.db, "deploy")!;
    assert.equal(h.review_for, firstBad);
    assert.equal(h.action, "repair");
    assert.equal(h.cause, p.cause);
    assert.equal(h.review_by, "rules");

    assert.equal(bgJob(r.mem.db, jobId)?.state, "done");
    const done = r.core.ledger.filter((e) => e.kind === "bg_job_run" && (e.payload as Record<string, unknown>).job_id === jobId).map((e) => (e.payload as Record<string, unknown>).status);
    assert.deepEqual(done, ["started", "done"]);
  } finally {
    await r.close();
  }
});

test("C15b registration: the three background methods are bus extensions, served by the memory service, not plain memory bus methods", () => {
  for (const m of ["skill.health_facts", "skill.health_review", "memory.agents"]) {
    assert.ok((BUS_EXTENSION_METHODS as readonly string[]).includes(m), `${m} in BUS_EXTENSION_METHODS`);
    assert.ok((MEMORY_BACKGROUND_METHODS as readonly string[]).includes(m), `${m} in MEMORY_BACKGROUND_METHODS`);
    assert.equal((MEMORY_BUS_METHODS as readonly string[]).includes(m), false, `${m} not in MEMORY_BUS_METHODS`);
  }
});

test("C15b over the real agent socket: background-only facts, review and agents; stale and bad reviews write nothing", async (t) => {
  const r = await rig(t);
  try {
    const { good, firstBad } = seedBroken(r.core);
    await r.mem.sync();

    // refused for any agent but background
    await assert.rejects(r.call("overlord", "skill.health_facts", {}), forbidden);
    await assert.rejects(r.call("overlord", "memory.agents", {}), forbidden);
    await assert.rejects(
      r.call("overlord", "skill.health_review", { skill: "deploy", first_bad_run: firstBad, cause: "c", action: "repair", by: "rules" }),
      forbidden,
    );
    assert.equal(reviews(r.core).length, 0);

    // facts
    type Facts = { facts: Array<Record<string, unknown>> };
    const all = await r.call<Facts>("background", "skill.health_facts", {});
    assert.equal(all.facts.length, 1);
    const f = all.facts[0]!;
    assert.equal(f.skill, "deploy");
    assert.equal(f.state, "broken_after_working");
    assert.equal(f.first_bad_run, firstBad);
    assert.equal(f.last_good_at, good.ts);
    const changes = f.changes as Array<{ kind: string; text: string }>;
    assert.ok(Array.isArray(changes) && changes.length > 0, "what changed between G and B");
    for (const c of changes) assert.ok(typeof c.kind === "string" && typeof c.text === "string" && c.text !== "");
    assert.ok(changes.some((c) => c.kind === "page"));
    const failures = f.failures as Array<{ count: number }>;
    assert.equal(failures.length, 1, "two identical failures are one group");
    assert.equal(failures[0]!.count, 2);
    assert.deepEqual(f.machines_failing, ["pc1"]);
    const one = await r.call<Facts>("background", "skill.health_facts", { skill: "skill:deploy", limit: 5 });
    assert.deepEqual(one.facts.map((x) => x.skill), ["deploy"]);
    assert.deepEqual((await r.call<Facts>("background", "skill.health_facts", { skill: "other" })).facts, []);

    // agents
    assert.deepEqual(await r.call("background", "memory.agents", {}), { agents: ["overlord"] });

    // a bad action and a bad `by` are refused; nothing written
    await assert.rejects(
      r.call("background", "skill.health_review", { skill: "deploy", first_bad_run: firstBad, cause: "c", action: "explode", by: "rules" }),
      (e: { code?: unknown; message?: string }) => /E_BAD_REQUEST/.test(`${e.code} ${e.message}`),
    );
    await assert.rejects(
      r.call("background", "skill.health_review", { skill: "deploy", first_bad_run: firstBad, cause: "c", action: "repair", by: "owner" }),
      (e: { code?: unknown; message?: string }) => /E_BAD_REQUEST/.test(`${e.code} ${e.message}`),
    );
    // a review of an old first bad run is stale: nothing appended
    assert.deepEqual(
      await r.call("background", "skill.health_review", { skill: "deploy", first_bad_run: "r1", cause: "c", action: "repair", by: "rules" }),
      { stale: true },
    );
    assert.equal(reviews(r.core).length, 0);

    // the review: one event, agent background, the payload as given
    const res = await r.call<{ event_id?: string }>("background", "skill.health_review", {
      skill: "deploy",
      first_bad_run: firstBad,
      cause: "page changed",
      action: "repair",
      why: "y",
      by: "rules",
    });
    const revs = reviews(r.core);
    assert.equal(revs.length, 1);
    assert.equal(res.event_id, revs[0]!.event_id);
    assert.equal(revs[0]!.agent_id, "background");
    assert.deepEqual(revs[0]!.payload, { skill: "deploy", first_bad_run: firstBad, cause: "page changed", action: "repair", why: "y", by: "rules" });

    await r.mem.sync();
    assert.deepEqual((await r.call<Facts>("background", "skill.health_facts", {})).facts, [], "a reviewed skill waits for no review");
    assert.equal(skillHealth(r.mem.db, "deploy")?.review_for, firstBad);
    // memory.agents never names background, even with its own events in the ledger
    assert.deepEqual(await r.call("background", "memory.agents", {}), { agents: ["overlord"] });
  } finally {
    await r.close();
  }
});
