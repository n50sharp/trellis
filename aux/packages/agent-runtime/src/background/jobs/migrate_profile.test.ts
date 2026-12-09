// v1.1.0 C8 (docs/78-v110-design.md 1 M4 "Profile migration", 6.1 table row M4 C8, 6.9 'C8'): the migrate_profile background
// job asks aux-node (bus owner.migrate) to merge the agents' USER.md copies; it never reads another agent's home itself. An agent
// in a turn makes it fail softly (tried again at the next idle time); a merge already done is done with no change.
// Run from agent-runtime/src/prefix_stable.test.ts (agent-runtime runs src/*.test.ts only).
import assert from "node:assert/strict";
import { test } from "node:test";
import { MIGRATE_PROFILE_METHOD, MIGRATE_PROFILE_RUNNERS, runMigrateProfileJob, type MigrateProfileAnswer } from "./migrate_profile.ts";
import { JOB_RUNNERS, type BgJob } from "../jobs.ts";
import { BackgroundRuntime, type BgPeer } from "../runtime.ts";

function fakeEnv(answer: MigrateProfileAnswer | Error) {
  const calls: Array<{ method: string; params: unknown }> = [];
  const bus = {
    async request<R>(method: string, params: unknown): Promise<R> {
      calls.push({ method, params });
      if (method !== MIGRATE_PROFILE_METHOD) throw new Error(`unexpected ${method}`);
      if (answer instanceof Error) throw answer;
      return answer as R;
    },
  };
  return { env: { bus } as never, calls };
}

function ctx(aborted = false) {
  const ac = new AbortController();
  if (aborted) ac.abort();
  let touched = 0;
  return { c: { job: { job_id: "j9", kind: "migrate_profile", ref: "install", attempt: 0 }, signal: ac.signal, usage: async () => {}, touch: () => void touched++ } as never, touched: () => touched };
}

test("C8 job: a merge is done with one plain line per fact (copies, duplicates, backups)", async () => {
  const { env, calls } = fakeEnv({ status: "merged", copies: 3, entries: 5, duplicates: 2, chars: 120, limit: 4125, over_budget: false, agents: ["overlord", "overlord-assist", "mission-a"], backups: ["a", "b", "c"] });
  const k = ctx();
  const r = await runMigrateProfileJob(env, k.c);
  assert.equal(r.status, "done");
  assert.deepEqual(r.changes, ["merged 3 owner profile copies (overlord, overlord-assist, mission-a) into one: 5 entries, 2 exact duplicates removed, 3 backups kept as USER.md.pre-v1.1.bak"]);
  assert.deepEqual(calls, [{ method: MIGRATE_PROFILE_METHOD, params: { job_id: "j9" } }]);
  assert.ok(k.touched() >= 1);
  assert.equal(MIGRATE_PROFILE_RUNNERS.migrate_profile, runMigrateProfileJob);
});

test("C8 job: over budget is done with the trim flag and nothing cut", async () => {
  const { env } = fakeEnv({ status: "merged", copies: 2, entries: 9, duplicates: 0, chars: 5000, limit: 4125, over_budget: true, agents: ["overlord", "w"], backups: ["a", "b"] });
  const r = await runMigrateProfileJob(env, ctx().c);
  assert.equal(r.status, "done");
  assert.equal(r.changes.length, 2);
  assert.equal(r.changes[1], "the owner profile is over budget (5000/4125 chars), please trim; nothing was cut");
});

test("C8 job: already merged is done with no change; an agent in a turn fails softly; stopped before the call", async () => {
  {
    const r = await runMigrateProfileJob(fakeEnv({ status: "already" }).env, ctx().c);
    assert.deepEqual(r, { status: "done", changes: [] });
  }
  {
    const busy = Object.assign(new Error("owner.migrate: overlord is in a turn; try again later"), { code: "E_CONFLICT" });
    const r = await runMigrateProfileJob(fakeEnv(busy).env, ctx().c);
    assert.equal(r.status, "failed");
    assert.match(r.error ?? "", /in a turn; try again later/);
  }
  {
    const { env, calls } = fakeEnv({ status: "already" });
    const r = await runMigrateProfileJob(env, ctx(true).c);
    assert.equal(r.status, "failed");
    assert.equal(r.error, "stopped");
    assert.equal(calls.length, 0);
  }
});

test("C8 job: the background runtime runs a queued migrate_profile with its default job kinds (JOB_RUNNERS)", async () => {
  assert.equal(JOB_RUNNERS.migrate_profile, runMigrateProfileJob);
  const queue: BgJob[] = [{ job_id: "j-install", kind: "migrate_profile", ref: "install", attempt: 0 } as BgJob];
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const bus: BgPeer = {
    async request<R>(method: string, params: unknown): Promise<R> {
      const p = (params ?? {}) as Record<string, unknown>;
      calls.push({ method, params: p });
      if (method === "bg.next") return { job: queue.shift() ?? null } as R;
      if (method === "bg.done") return { ok: true } as R;
      if (method === MIGRATE_PROFILE_METHOD) return { status: "merged", copies: 2, entries: 3, duplicates: 1, agents: ["overlord", "w"], backups: ["a", "b"] } as R;
      throw Object.assign(new Error(`unknown ${method}`), { code: "E_NOT_FOUND" });
    },
    onNotification() {},
  };
  // no `runners` option: the runtime uses JOB_RUNNERS, as background/main.ts does
  const rt = new BackgroundRuntime({ bus, env: { bus } as never, appendUsage: async () => undefined, waitMs: 0 });
  try {
    assert.equal(await rt.once(), true);
    assert.deepEqual(calls.find((c) => c.method === MIGRATE_PROFILE_METHOD)?.params, { job_id: "j-install" });
    const done = calls.find((c) => c.method === "bg.done")!.params;
    assert.equal(done.status, "done", `not skipped: ${String(done.error ?? "")}`);
    assert.match((done.changes as string[])[0] ?? "", /^merged 2 owner profile copies/);
  } finally {
    await rt.close();
  }
});
