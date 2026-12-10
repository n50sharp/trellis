// D11 (v1.1.1): an update waits until the machine is idle (no chat turn, no mission step, no background job), at most
// 30 minutes, then says plainly what still runs; an offer with now skips the wait.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createUpdater, IDLE_CAP_MS, notIdleLine, waitForIdle } from "./update.ts";

const offer = { offer_id: "o1", version: "1.1.2", targets: [{ name: "aux-linux-amd64", kind: "aux", ref: "r", sig_ref: "s" }] };

function setup(busy: () => string[]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "upd-idle-"));
  const events: Array<{ kind: string; payload: any; at: number }> = [];
  const calls: Array<{ method: string; at: number }> = [];
  let clock = 0;
  let sleeps = 0;
  let paused = 0;
  let resumed = 0;
  const u = createUpdater({
    call: async (method) => {
      calls.push({ method, at: clock });
      return { ok: true };
    },
    append: async (kind, payload) => {
      events.push({ kind, payload, at: clock });
    },
    intake: { pause: () => void paused++, resume: () => void resumed++, running: () => 0 },
    drainS: 60,
    stateFile: path.join(dir, "pending-update.json"),
    now: () => new Date(clock),
    pollMs: 1000,
    sleep: async (ms) => {
      sleeps++;
      clock += ms;
    },
    busy,
  });
  return { u, events, calls, phases: () => events.map((e) => e.payload.phase), t: () => clock, sleeps: () => sleeps, paused: () => paused, resumed: () => resumed };
}

test("an update offered during a chat turn waits until the turn ends, then applies", async () => {
  const turnEndsAt = 5_000;
  let s!: ReturnType<typeof setup>;
  s = setup(() => (s.t() < turnEndsAt ? ["a chat turn"] : []));
  await s.u.onOffer(offer);
  assert.deepEqual(s.phases(), ["draining", "applying", "done"]);
  const apply = s.calls.find((c) => c.method === "release.apply");
  assert.ok(apply, "release.apply was called");
  assert.ok(apply.at >= turnEndsAt, `applied at ${apply.at}, before the turn ended at ${turnEndsAt}`);
  assert.ok(s.events[1]!.at >= turnEndsAt, "applying is reported only after the turn ended");
  assert.equal(s.paused(), 1);
  assert.equal(s.resumed(), 1);
});

test("the 30 minute cap gives a plain line and does not apply", async () => {
  const s = setup(() => ["a chat turn", "a mission step"]);
  await s.u.onOffer(offer);
  assert.deepEqual(s.phases(), ["draining", "failed"]);
  assert.equal(s.calls.filter((c) => c.method === "release.apply").length, 0, "nothing applied while busy");
  const err = String(s.events[1]!.payload.error);
  assert.equal(err, "not updated: a chat turn and a mission step are running; say update now to do it anyway");
  assert.ok(s.t() >= IDLE_CAP_MS && s.t() < IDLE_CAP_MS + 5_000, `gave up at ${s.t()} ms`);
  assert.equal(s.resumed(), 1, "the intake runs again after giving up");
});

test("an offer with now skips the wait (the owner said update now)", async () => {
  const s = setup(() => ["a chat turn"]);
  await s.u.onOffer({ ...offer, now: true });
  assert.deepEqual(s.phases(), ["draining", "applying", "done"]);
  assert.equal(s.sleeps(), 0);
});

test("an idle machine applies at once; no busy source keeps the old behaviour", async () => {
  const s = setup(() => []);
  await s.u.onOffer(offer);
  assert.deepEqual(s.phases(), ["draining", "applying", "done"]);
  assert.equal(s.sleeps(), 0);
});

test("waitForIdle: a busy source that throws counts as busy; plain lines", async () => {
  let t = 0;
  const left = await waitForIdle(() => { throw new Error("x"); }, { capMs: 3_000, pollMs: 1_000, now: () => t, sleep: async (ms) => { t += ms; } });
  assert.deepEqual(left, ["work this machine cannot name"]);
  assert.equal(notIdleLine("restarted", ["a background job"]), "not restarted: a background job is running; say restart now to do it anyway");
  assert.equal(notIdleLine("restarted", ["a", "b", "c"]), "not restarted: a, b and c are running; say restart now to do it anyway");
});
