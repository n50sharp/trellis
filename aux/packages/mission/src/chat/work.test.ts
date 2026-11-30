// Card t_05039a98 (R50): ChatWork with a fake clock: one check at a time, post only when met (and not repeated), until, parseUntil.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ChatWork, parseUntil, type WorkJob } from "./work.ts";

function rig(answers: string[]) {
  let t = 1_000_000;
  let timers: Array<{ at: number; fn: () => void }> = [];
  let saved: WorkJob[] = [];
  const posts: string[] = [];
  const checks: string[] = [];
  let running = 0;
  let maxRunning = 0;
  const w = new ChatWork({
    store: { read: async () => saved, write: async (j) => { saved = JSON.parse(JSON.stringify(j)); } },
    now: () => t,
    setTimer: (fn, ms) => { const x = { at: t + ms, fn }; timers.push(x); return x; },
    clearTimer: (x) => { timers = timers.filter((y) => y !== x); },
    check: async (job) => { running++; maxRunning = Math.max(maxRunning, running); await new Promise((r) => setImmediate(r)); running--; checks.push(job.id); return answers.shift() ?? '{"met":false,"status":"ok"}'; },
    post: async (_j, text) => { posts.push(text); },
    finding: async () => {},
    missionActive: async () => true,
  });
  const advance = async (ms: number) => { t += ms; for (const x of timers.filter((y) => y.at <= t)) { timers = timers.filter((y) => y !== x); x.fn(); } for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };
  return { w, posts, checks, advance, maxRunning: () => maxRunning, saved: () => saved };
}

test("parseUntil reads spans and times", () => {
  assert.equal(parseUntil("2h", 0), 7_200_000);
  assert.equal(parseUntil("30 min", 0), 1_800_000);
  assert.equal(parseUntil("2026-11-29T12:00:00Z", 0), Date.parse("2026-11-29T12:00:00Z"));
  assert.equal(parseUntil("whenever", 0), undefined);
  assert.equal(parseUntil(undefined, 0), undefined);
});

test("two jobs due together are checked one after the other, an unreadable answer posts nothing, and until stops a job with one line", async () => {
  const r = rig(["not json at all", '{"met":false,"status":"fine"}']);
  const base = { mission_id: "M", task_id: "T", session_id: "s", node: "n", machine_name: "box", instruction: "watch", report_when: "bad" };
  await r.w.add({ ...base, every_minutes: 1 });
  await r.w.add({ ...base, task_id: "T2", every_minutes: 1, until: "1.5 min" });
  await r.advance(60_000);
  assert.equal(r.checks.length, 2);
  assert.equal(r.maxRunning(), 1);
  assert.deepEqual(r.posts, []);
  await r.advance(60_000); // the second job's until (90 s) has passed: it stops and says so once
  assert.equal(r.posts.length, 1);
  assert.match(r.posts[0]!, /^box agent: I stopped watching/);
  assert.equal(r.saved().filter((j) => j.state === "stopped").length, 1);
});

// D39: a long status line from the machine agent reaches the chat whole
test("a watch alert with a long answer (over 2,000 characters) is posted whole", async () => {
  const long = `above 8 on nous:deepseek/deepseek-v4-pro ${"and so on ".repeat(300)}END`;
  const r = rig([JSON.stringify({ met: true, status: long })]);
  await r.w.add({ mission_id: "M", task_id: "T", session_id: "s", node: "n", machine_name: "box", instruction: "watch", report_when: "bad", every_minutes: 1 });
  await r.advance(60_000);
  assert.equal(r.posts.length, 1);
  assert.ok(r.posts[0]!.endsWith("END"));
  assert.ok(r.posts[0]!.length > 2000);
});
