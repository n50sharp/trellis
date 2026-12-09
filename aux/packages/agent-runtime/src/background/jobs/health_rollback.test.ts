// C14 (docs/78-v110-design.md 6.2, 6.4, 6.9 'C14'): the health_rollback background job asks aux-node (bus), never opens a pane
// or a skill file itself; a skill in use or a rollback that must wait fails softly (tried again at the next idle time); nothing
// reaches the chat. Only node builtins and the job itself are imported, so mission/src/learn/rollback.test.ts can run it too.
import assert from "node:assert/strict";
import { test } from "node:test";
import { HEALTH_ROLLBACK_METHOD, HEALTH_ROLLBACK_RUNNERS, runHealthRollbackJob, type HealthRollbackAnswer } from "./health_rollback.ts";

function fakeEnv(o: { inUse?: boolean; answer?: HealthRollbackAnswer; throwInUse?: boolean }) {
  const calls: Array<{ method: string; params: unknown }> = [];
  const bus = {
    async request<R>(method: string, params: unknown): Promise<R> {
      calls.push({ method, params });
      if (method === "skill.in_use") {
        if (o.throwInUse) throw new Error("no answer");
        return { in_use: o.inUse ?? false } as R;
      }
      if (method === HEALTH_ROLLBACK_METHOD) return (o.answer ?? { status: "skipped", reason: "nothing" }) as R;
      throw new Error(`unexpected ${method}`);
    },
  };
  return { env: { bus } as never, calls };
}

function ctx(ref: string, aborted = false) {
  const ac = new AbortController();
  if (aborted) ac.abort();
  let touched = 0;
  return { c: { job: { job_id: "j1", kind: "health_rollback", ref, attempt: 0 }, signal: ac.signal, usage: async () => {}, touch: () => void touched++ } as never, touched: () => touched };
}

test("C14 job: a passing rollback is done with the owner line; needs attention is done with its line", async () => {
  {
    const { env, calls } = fakeEnv({ answer: { status: "rolled_back", line: "I rolled Maps: show cloud back to the version that worked on 2026-12-08.", from_version: 1, version: 3 } });
    const k = ctx("learned-x");
    const r = await runHealthRollbackJob(env, k.c);
    assert.deepEqual(r, { status: "done", changes: ["I rolled Maps: show cloud back to the version that worked on 2026-12-08."] });
    assert.deepEqual(calls.map((x) => x.method), ["skill.in_use", HEALTH_ROLLBACK_METHOD]);
    assert.deepEqual(calls[1]!.params, { skill: "learned-x", job_id: "j1" });
    assert.ok(k.touched() >= 2, "the watchdog sees progress");
  }
  {
    const { env } = fakeEnv({ answer: { status: "needs_attention", reason: "the older version fails too", line: "Maps: show cloud needs you: the older version fails too." } });
    const r = await runHealthRollbackJob(env, ctx("learned-x").c);
    assert.deepEqual(r, { status: "done", changes: ["Maps: show cloud needs you: the older version fails too."] });
  }
});

test("C14 job: in use (or no answer about it) fails softly before aux-node is asked; waiting fails softly; skipped is skipped", async () => {
  for (const o of [{ inUse: true }, { throwInUse: true }]) {
    const { env, calls } = fakeEnv(o);
    const r = await runHealthRollbackJob(env, ctx("learned-x").c);
    assert.equal(r.status, "failed");
    assert.match(r.error ?? "", /in use: tried again later/);
    assert.deepEqual(calls.map((x) => x.method), ["skill.in_use"], "no rollback asked while in use");
  }
  const w = await runHealthRollbackJob(fakeEnv({ answer: { status: "waiting", reason: "the skill came into use while it was tested" } }).env, ctx("learned-x").c);
  assert.equal(w.status, "failed");
  assert.match(w.error ?? "", /came into use .*tried again later/);
  const s = await runHealthRollbackJob(fakeEnv({ answer: { status: "skipped", reason: "a text skill is never rolled back automatically" } }).env, ctx("learned-x").c);
  assert.deepEqual(s, { status: "skipped", changes: [], error: "a text skill is never rolled back automatically" });
});

test("C14 job: stopped before it starts asks nothing; no skill named is skipped; the runner is listed under its kind", async () => {
  const { env, calls } = fakeEnv({});
  assert.equal((await runHealthRollbackJob(env, ctx("learned-x", true).c)).status, "failed");
  assert.equal(calls.length, 0);
  assert.equal((await runHealthRollbackJob(env, ctx("").c)).status, "skipped");
  assert.equal(HEALTH_ROLLBACK_RUNNERS.health_rollback, runHealthRollbackJob);
});
