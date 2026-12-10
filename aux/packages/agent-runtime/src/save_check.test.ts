// v1.1.1 D2 M7 save check (research/v1.1-memory-skills/05-v1.1.1-design.md D2, decisions 1-2): the background agent's side,
// against a fake aux-node bus at the process edge and a stub model. Rules first (exact duplicate, nothing similar: 0 model
// calls), else one call whose JSON answer is validated (Mnemosyne validate_conflict_pair): a junk answer changes nothing.
// update / delete (only on a plain retraction) supersede the target, conflict flags both sides, none closes the new copy;
// subject + kind go into D1's fields. The job kind is registered in JOB_RUNNERS; the review job's remember uses the same check.
import assert from "node:assert/strict";
import { test } from "node:test";

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { JOB_RUNNERS, checkReviewSave, reviewTools, type JobCtx, type JobEnv } from "./background/jobs.ts";
import {
  decisionPrompt,
  makeSaveCheckJob,
  parseDecision,
  runSaveCheckJob,
  saveCheck,
  SAVE_CHECK_TOP,
  wordOverlap,
  type SaveCheckFacts,
  type SaveCheckIO,
  type SaveCheckItem,
} from "./background/save_check.ts";

type Call = { method: string; params: Record<string, unknown> };

const NEW: SaveCheckItem = { item_id: "n1", text: "The owner's timezone is now Asia/Bangkok.", open: true, sensitivity: "internal" };
const OLD: SaveCheckItem = { item_id: "o1", text: "The owner's timezone is Europe/Paris.", open: true, sensitivity: "internal", subject: "owner", kind: "timezone" };

function fakeIO(facts: SaveCheckFacts | ((p: Record<string, unknown>) => unknown), answers: string[] = [], extra: Record<string, (p: Record<string, unknown>) => unknown> = {}) {
  const calls: Call[] = [];
  const asks: string[] = [];
  const warnings: string[] = [];
  const io: SaveCheckIO = {
    request: async <R>(method: string, params: Record<string, unknown>) => {
      calls.push({ method, params });
      if (method === "memory.save_check_facts") return (typeof facts === "function" ? facts(params) : facts) as R;
      const h = extra[method];
      if (h) return h(params) as R;
      return { ok: true } as R;
    },
    ask: async ({ prompt }) => {
      asks.push(prompt);
      return answers.shift() ?? "";
    },
    signal: new AbortController().signal,
    warn: (l) => void warnings.push(l),
  };
  const writes = () => calls.filter((c) => c.method !== "memory.save_check_facts");
  return { io, calls, asks, warnings, writes };
}

test("D2 registration: save_check is a default job kind (JOB_RUNNERS), the same runner as runSaveCheckJob", () => {
  assert.equal(JOB_RUNNERS.save_check, runSaveCheckJob);
});

test("D2 rule 1: an exact duplicate closes the new copy with 0 model calls; the line says no change", async () => {
  const f = fakeIO({ item: NEW, duplicate_of: { ...OLD, item_id: "o9", text: NEW.text } });
  const r = await saveCheck(f.io, "overlord", "n1");
  assert.equal(r.action, "none");
  assert.equal(r.model_calls, 0);
  assert.equal(f.asks.length, 0, "0 model calls for an exact duplicate");
  assert.deepEqual(f.writes(), [{ method: "memory.forget", params: { agent: "overlord", item_id: "n1", reason: "same as item:o9 (save check)" } }]);
  assert.match(r.lines[0]!, /^no change: ".*" is already remembered as item:o9$/);
  assert.deepEqual(f.calls[0], { method: "memory.save_check_facts", params: { agent: "overlord", item_id: "n1" } });
});

test("D2 rule 2: nothing similar above the floor keeps the item with 0 model calls and no write", async () => {
  const f = fakeIO({ item: NEW, similar: [{ item_id: "x1", text: "The deploy key lives in the vault.", open: true, score: 0.9 }] });
  const r = await saveCheck(f.io, "overlord", "n1");
  assert.equal(r.action, "add");
  assert.equal(r.by, "rules");
  assert.equal(f.asks.length, 0);
  assert.deepEqual(f.writes(), []);
  assert.match(r.lines[0]!, /^kept new memory ".*": nothing similar is stored$/);
  assert.ok(wordOverlap(NEW.text, OLD.text) >= 0.2 && wordOverlap(NEW.text, "The deploy key lives in the vault.") === 0);
});

test("D2 junk model answers change nothing and warn (Mnemosyne validate_conflict_pair: anything not valid is no change)", async () => {
  const junk = [
    "sure, update it!",
    '{"action": "merge", "target": "o1", "why": "x"}',
    '{"action": "update", "target": "o404", "why": "not a stored memory"}',
    '{"action": "update", "why": "no target"}',
    '{"action": "conflict", "target": "o1", "why": 5}',
    "[1, 2]",
    "",
  ];
  for (const answer of junk) {
    const f = fakeIO({ item: NEW, similar: [{ ...OLD, score: 0.5 }] }, [answer]);
    const r = await saveCheck(f.io, "overlord", "n1");
    assert.equal(r.action, "none", answer);
    assert.equal(f.asks.length, 1, "exactly one model call");
    assert.deepEqual(f.writes(), [], `no write for ${JSON.stringify(answer)}`);
    assert.equal(f.warnings.length, 1);
    assert.match(r.lines[0]!, /no usable answer/);
  }
});

test("D2 update supersedes the target and the new item takes the target's fact (subject + kind) unless the model names one", async () => {
  const f = fakeIO({ item: NEW, similar: [{ ...OLD, score: 0.5 }] }, ['```json\n{"action": "update", "target": "item:o1", "why": "the owner moved"}\n```']);
  const r = await saveCheck(f.io, "overlord", "n1");
  assert.equal(r.action, "update");
  assert.deepEqual(f.writes(), [
    { method: "memory.forget", params: { agent: "overlord", item_id: "o1", reason: "superseded by item:n1 (save check): the owner moved" } },
    { method: "memory.set_fact", params: { agent: "overlord", item_id: "n1", subject: "owner", kind: "timezone" } },
  ]);
  assert.match(r.lines[0]!, /^updated: ".*" replaces item:o1 ".*"$/);
  // the prompt: the new item, the stored one with its id, the five actions
  const prompt = f.asks[0]!;
  assert.ok(prompt.includes("[o1] The owner's timezone is Europe/Paris.") && prompt.includes("New memory: The owner's timezone is now Asia/Bangkok."));
  for (const a of ["add:", "update:", "delete:", "none:", "conflict:"]) assert.ok(prompt.includes(`- ${a}`), a);
});

test("D2 delete only on a plain retraction; otherwise the disagreement is flagged on both sides (never a silent delete)", async () => {
  const coffee: SaveCheckItem = { item_id: "o2", text: "The owner drinks coffee every morning.", open: true, sensitivity: "internal" };
  const retract: SaveCheckItem = { item_id: "n2", text: "The owner no longer drinks coffee in the morning.", open: true, sensitivity: "internal" };
  const f = fakeIO({ item: retract, similar: [{ ...coffee, score: 0.5 }] }, ['{"action": "delete", "target": "o2", "why": "taken back"}']);
  const r = await saveCheck(f.io, "overlord", "n2");
  assert.equal(r.action, "delete");
  assert.deepEqual(f.writes(), [{ method: "memory.forget", params: { agent: "overlord", item_id: "o2", reason: "taken back by item:n2 (save check): taken back" } }]);

  const tea: SaveCheckItem = { item_id: "n3", text: "The owner drinks tea every morning.", open: true, sensitivity: "internal" };
  const g = fakeIO({ item: tea, similar: [{ ...coffee, score: 0.5 }] }, ['{"action": "delete", "target": "o2", "why": "tea not coffee"}']);
  const r2 = await saveCheck(g.io, "overlord", "n3");
  assert.equal(r2.action, "conflict", "a delete without a plain retraction becomes a flagged conflict");
  assert.deepEqual(g.writes(), [{ method: "memory.flag_conflict", params: { agent: "overlord", a: "o2", b: "n3", why: "tea not coffee" } }]);
  assert.match(r2.lines[0]!, /^conflict flagged: item:o2 ".*" vs item:n3 ".*"; both kept, say "keep <ref>" to settle it$/);
});

test("D2 conflict flags the pair through memory.flag_conflict; none closes the new copy; add with subject + kind sets the fact", async () => {
  const veg: SaveCheckItem = { item_id: "o4", text: "The owner is vegetarian.", open: true, sensitivity: "internal" };
  const steak: SaveCheckItem = { item_id: "n4", text: "The owner eats steak every week.", open: true, sensitivity: "internal" };
  const f = fakeIO({ item: steak, similar: [{ ...veg, score: 0.4 }] }, ['{"action": "conflict", "target": "o4", "why": "vegetarian vs steak"}']);
  assert.equal((await saveCheck(f.io, "overlord", "n4")).action, "conflict");
  assert.deepEqual(f.writes(), [{ method: "memory.flag_conflict", params: { agent: "overlord", a: "o4", b: "n4", why: "vegetarian vs steak" } }]);

  const g = fakeIO({ item: NEW, similar: [{ ...OLD, score: 0.5 }] }, ['{"action": "none", "target": "o1", "why": "said already"}']);
  assert.equal((await saveCheck(g.io, "overlord", "n1")).action, "none");
  assert.deepEqual(g.writes(), [{ method: "memory.forget", params: { agent: "overlord", item_id: "n1", reason: "same as item:o1 (save check): said already" } }]);

  const h = fakeIO({ item: NEW, similar: [{ ...OLD, score: 0.5 }] }, ['{"action": "add", "target": "", "subject": "Owner", "kind": "home town", "why": "new"}']);
  assert.equal((await saveCheck(h.io, "overlord", "n1")).action, "add");
  assert.deepEqual(h.writes(), [{ method: "memory.set_fact", params: { agent: "overlord", item_id: "n1", subject: "owner", kind: "home town" } }]);
});

test("D2 the model sees at most 5 similar open items; secret items never go to a model; a closed item is not checked", async () => {
  const many = Array.from({ length: 8 }, (_, i) => ({ item_id: `s${i}`, text: `The owner's timezone note ${i}.`, open: true, sensitivity: "internal", score: 1 - i / 10 }));
  const f = fakeIO({ item: NEW, similar: [...many, { ...OLD, item_id: "sec", sensitivity: "secret", score: 2 }] }, ['{"action": "add", "why": "new"}']);
  await saveCheck(f.io, "overlord", "n1");
  const shown = (f.asks[0]!.match(/^\[[^\]]+\]/gm) ?? []).length;
  assert.equal(shown, SAVE_CHECK_TOP);
  assert.ok(!f.asks[0]!.includes("[sec]"), "a secret item is not shown to the model");

  const s = fakeIO({ item: { ...NEW, sensitivity: "secret" }, similar: [{ ...OLD, score: 0.5 }] });
  const rs = await saveCheck(s.io, "overlord", "n1");
  assert.equal(rs.model_calls, 0);
  assert.equal(s.asks.length, 0, "a secret new item is not sent to a model");

  const c = fakeIO({ item: { ...NEW, open: false }, similar: [] });
  assert.equal((await saveCheck(c.io, "overlord", "n1")).action, "skipped");
  assert.deepEqual(c.writes(), []);
});

test("D2 parseDecision: fence stripped, item: prefix accepted, why cut to 200, a bad subject/kind is dropped, not an error", () => {
  const t = new Set(["o1"]);
  assert.deepEqual(parseDecision('```\n{"action":"update","target":"item:o1","why":"' + "w".repeat(300) + '"}\n```', t), { action: "update", target: "o1", why: "w".repeat(200) });
  assert.deepEqual(parseDecision('{"action":"add","why":"x","subject":"Owner!","kind":"tz"}', t), { action: "add", why: "x" });
  assert.equal(parseDecision('{"action":"none","why":"x","target":7}', t), null);
  assert.ok(decisionPrompt(NEW, [OLD]).endsWith('"why": "<at most 200 characters>"}'));
});

function jobCtx(job: { for_agent?: string; ref: string }): JobCtx {
  return { job: { job_id: `save_check:${job.ref}`, kind: "save_check", ref: job.ref, attempt: 1, ...(job.for_agent ? { for_agent: job.for_agent } : {}) }, signal: new AbortController().signal, usage: async () => undefined, touch: () => undefined };
}

test("D2 job: done with the change line; skipped for the background agent, a gone item, or an aux-node without the method", async () => {
  const calls: Call[] = [];
  const env = (answer: (m: string, p: Record<string, unknown>) => unknown) =>
    ({ bus: { request: async (m: string, p: Record<string, unknown>) => (calls.push({ method: m, params: p }), answer(m, p)) } }) as unknown as JobEnv;
  const job = makeSaveCheckJob({ ask: () => async () => '{"action":"update","target":"o1","why":"moved"}' });
  const done = await job(env((m) => (m === "memory.save_check_facts" ? { item: NEW, similar: [{ ...OLD, score: 0.5 }] } : { ok: true })), jobCtx({ for_agent: "overlord", ref: "n1" }));
  assert.equal(done.status, "done");
  assert.equal(done.changes.length, 1);
  assert.match(done.changes[0]!, /^updated: /);

  assert.equal((await job(env(() => ({})), jobCtx({ for_agent: "background", ref: "n1" }))).status, "skipped");
  assert.equal((await job(env(() => ({ similar: [] })), jobCtx({ for_agent: "overlord", ref: "gone" }))).status, "skipped");
  const old = await job(env(() => { throw Object.assign(new Error("Method not found"), { code: -32601 }); }), jobCtx({ for_agent: "overlord", ref: "n1" }));
  assert.equal(old.status, "skipped");
  assert.match(old.error ?? "", /no save check yet/);
});

test("D2 review path: the review's remember runs the same check; only a change adds a line; a check that cannot run leaves the save", async () => {
  const saved: string[] = ['saved fact "The owner\'s timezone is now Asia/Bangkok."'];
  const env = { bus: { request: async (m: string) => (m === "memory.save_check_facts" ? { item: NEW, similar: [{ ...OLD, score: 0.5 }] } : { ok: true }) } } as unknown as JobEnv;
  await checkReviewSave(env, jobCtx({ for_agent: "overlord", ref: "t1" }), "overlord", "n1", saved, () => async () => '{"action":"update","target":"o1","why":"moved"}');
  assert.equal(saved.length, 2);
  assert.match(saved[1]!, /^updated: /);

  const kept: string[] = [];
  await checkReviewSave(env, jobCtx({ for_agent: "overlord", ref: "t1" }), "overlord", "n1", kept, () => async () => '{"action":"add","why":"new"}');
  assert.deepEqual(kept, [], "an add is already the review's own 'saved fact' line");

  const broken = { bus: { request: async () => { throw Object.assign(new Error("unknown memory.save_check_facts"), { code: "E_NOT_FOUND" }); } } } as unknown as JobEnv;
  const untouched: string[] = [];
  await checkReviewSave(broken, jobCtx({ for_agent: "overlord", ref: "t1" }), "overlord", "n1", untouched);
  assert.deepEqual(untouched, []);
});

test("D2 review path, live wiring: remember through the real tool registry reaches the save check (item id from details.data)", async () => {
  const home = mkdtempSync(join(tmpdir(), "d2-review-"));
  try {
    const calls: Call[] = [];
    const bus = {
      request: async (method: string, params: unknown) => {
        calls.push({ method, params: (params ?? {}) as Record<string, unknown> });
        if (method === "memory.remember") return { item_id: "n1", event_id: "e1" };
        if (method === "memory.save_check_facts") return { item: NEW, similar: [{ ...OLD, score: 0.5 }] };
        return { ok: true };
      },
    };
    const env = { bus, home, workspace: home, skills: {} } as unknown as JobEnv;
    const saved: string[] = [];
    const tools = await reviewTools(env, jobCtx({ for_agent: "overlord", ref: "t1" }), "overlord", "s1", "t1", "u1", saved, () => async () => '{"action":"update","target":"o1","why":"moved"}');
    const remember = tools.get("remember");
    assert.ok(remember, "the review has a remember tool");
    const r = await remember.run({ text: NEW.text }, new AbortController().signal);
    assert.equal(r.isError, false, r.text);
    const facts = calls.find((c) => c.method === "memory.save_check_facts");
    assert.ok(facts, "the review's remember ran the save check");
    assert.equal(facts.params.item_id, "n1");
    assert.equal(facts.params.agent, "overlord");
    assert.ok(saved.some((l) => /^updated: /.test(l)), `an update line is added: ${JSON.stringify(saved)}`);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
