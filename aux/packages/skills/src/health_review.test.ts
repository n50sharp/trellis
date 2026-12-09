// v1.1.0 C15 (docs/78-v110-design.md 5.3, 5.4 point 5): the skill health review rules, the one model call and the failure-note
// clean-up plan, all pure. The two background-job tests of agent-runtime (skill_health, failure_notes) are imported below: the
// agent-runtime package runs only the flat `src/*.test.ts`, so a test in src/background/jobs/ is not found by itself. This is
// the same pattern as mission's rollback.test.ts importing health_rollback.test.ts. (Bare imports inside those files resolve
// from agent-runtime's own node_modules.)
import "../../agent-runtime/src/background/jobs/skill_health.test.ts";
import "../../agent-runtime/src/background/jobs/failure_notes.test.ts";

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CAUSE_UNCLEAR,
  MAX_REVIEWS_PER_PASS,
  NEVER_WORKED_RETIRE_MS,
  buildHealthReviewPrompt,
  groupFailureNotes,
  namesSkill,
  parseHealthReviewAnswer,
  planFailureNoteCleanup,
  pointerText,
  ruleReview,
  reviewSkillHealth,
  skillAliases,
  type MemoryEntry,
  type SkillReviewFacts,
} from "./health_review.ts";

const NOW = Date.parse("2026-12-10T00:00:00Z");
const DAY = 24 * 3_600_000;

function counter(answer: string | (() => never) = "") {
  const prompts: string[] = [];
  let calls = 0;
  const ask = async (req: { system: string; prompt: string; signal: AbortSignal }): Promise<string> => {
    calls++;
    prompts.push(req.prompt);
    return typeof answer === "function" ? answer() : answer;
  };
  return { ask, prompts, calls: () => calls };
}

const base = (o: Partial<SkillReviewFacts> = {}): SkillReviewFacts => ({ skill: "learned-maps-show-cloud", state: "broken_after_working", first_bad_run: "run-9", first_bad_at: "2026-12-09T08:00:00Z", ...o });
const review = (f: SkillReviewFacts, c = counter(), notes?: string[]) => reviewSkillHealth(f, { ask: c.ask, nowMs: NOW, signal: new AbortController().signal, ...(notes ? { notes } : {}) });

test("C15 rule: a skill edited after its last good run, with an older version kept, is rolled back (0 model calls)", async () => {
  const c = counter();
  const d = await review(base({ changes: [{ kind: "skill_edit", text: "The skill was edited on 2026-12-08" }], older_version: true, edit: { at: "2026-12-08T09:00:00Z", by: "overlord" } }), c);
  assert.equal(d.action, "rollback");
  assert.equal(d.cause, "It broke after it was changed on 2026-12-08 by overlord.");
  assert.match(d.cause, /^It broke after it was changed on /);
  assert.deepEqual([d.by, d.model_calls, c.calls()], ["rules", 0, 0]);
  const noWho = await review(base({ changes: [{ kind: "skill_edit", text: "edited" }], older_version: true, edit: { at: "2026-12-08T09:00:00Z" } }), c);
  assert.equal(noWho.cause, "It broke after it was changed on 2026-12-08.");
  // no older version kept: the rollback row does not decide
  assert.equal(ruleReview(base({ changes: [{ kind: "skill_edit", text: "edited" }], older_version: false }), NOW), null);
});

test("C15 rule: the page changed and one step of six is gone gives repair, naming the step (0 model calls)", async () => {
  const c = counter();
  const d = await review(base({ changes: [{ kind: "page", text: "The page changed" }], steps_total: 6, steps_missing: 1, failures: [{ count: 3, failed_step: 3, failed_step_text: "Cloud layer" }] }), c);
  assert.equal(d.action, "repair");
  assert.equal(d.cause, `The app's page changed: step 3 "Cloud layer" is no longer there.`);
  assert.deepEqual([d.by, d.model_calls, c.calls()], ["rules", 0, 0]);
});

test("C15 rule: the page changed and four steps of six are gone gives relearn (0 model calls)", async () => {
  const c = counter();
  const d = await review(base({ changes: [{ kind: "page", text: "The page changed" }], steps_total: 6, steps_missing: 4 }), c);
  assert.equal(d.action, "relearn");
  assert.equal(d.cause, "The app changed a lot.");
  assert.deepEqual([d.by, d.model_calls, c.calls()], ["rules", 0, 0]);
});

test("C15 rule: it fails on one machine only gives wait (0 model calls)", async () => {
  const c = counter();
  const d = await review(base({ machines_failing: ["ryzen"], machines_working: ["effi"] }), c);
  assert.equal(d.action, "wait");
  assert.equal(d.cause, "It fails on ryzen only.");
  assert.deepEqual([d.by, d.model_calls, c.calls()], ["rules", 0, 0]);
});

test("C15 rule: never worked for 31 days with no repair is retired; 10 days, or a repair, is not decided by the rules", async () => {
  assert.equal(NEVER_WORKED_RETIRE_MS, 30 * DAY);
  const c = counter();
  const d = await review(base({ state: "never_worked", first_run_at: new Date(NOW - 31 * DAY).toISOString(), repaired: false }), c);
  assert.equal(d.action, "retire");
  assert.equal(d.cause, "It never worked.");
  assert.deepEqual([d.by, d.model_calls, c.calls()], ["rules", 0, 0]);
  assert.equal(ruleReview(base({ state: "never_worked", first_run_at: new Date(NOW - 10 * DAY).toISOString(), repaired: false }), NOW), null);
  assert.equal(ruleReview(base({ state: "never_worked", first_run_at: new Date(NOW - 31 * DAY).toISOString(), repaired: true }), NOW), null);
});

const UNCLEAR = (): SkillReviewFacts => base({ changes: [{ kind: "nothing", text: "Nothing Kheira can see changed" }] });

test("C15 model: an unclear case makes exactly one call and a good JSON answer is taken as it is", async () => {
  const c = counter(JSON.stringify({ cause: "The login page asks for a code now.", action: "wait", why: "x" }));
  const d = await review(UNCLEAR(), c);
  assert.equal(c.calls(), 1);
  assert.deepEqual([d.cause, d.action, d.by, d.model_calls], ["The login page asks for a code now.", "wait", "model", 1]);
  // JSON wrapped in other words is still read
  const wrapped = counter('Here you go: {"cause":"The button moved.","action":"repair","why":"y"} done');
  assert.equal((await review(UNCLEAR(), wrapped)).action, "repair");
});

test("C15 model: a bad answer (not JSON, unknown action, cause over 200 characters, or a failing call) is 'needs attention, cause unclear'", async () => {
  assert.equal(CAUSE_UNCLEAR, "needs attention, cause unclear");
  const long = JSON.stringify({ cause: "x".repeat(201), action: "wait", why: "y" });
  const bad: Array<[string, ReturnType<typeof counter>]> = [
    ["not JSON", counter("I think the app changed.")],
    ["unknown action", counter(JSON.stringify({ cause: "A cause.", action: "delete", why: "y" }))],
    ["needs_attention is not a model action", counter(JSON.stringify({ cause: "A cause.", action: "needs_attention", why: "y" }))],
    ["cause over 200", counter(long)],
    ["ask throws", counter(() => { throw new Error("lane down"); })],
  ];
  for (const [name, c] of bad) {
    const d = await review(UNCLEAR(), c);
    assert.deepEqual([d.cause, d.action, d.by, d.model_calls, c.calls()], [CAUSE_UNCLEAR, "needs_attention", "model", 1, 1], name);
  }
  assert.equal(parseHealthReviewAnswer(JSON.stringify({ cause: "x".repeat(200), action: "wait", why: "y" }))?.cause.length, 200);
  assert.equal(MAX_REVIEWS_PER_PASS, 5);
});

test("C15 model: the review prompt carries the notes naming the skill, the change lines and the top failure groups with counts", async () => {
  const c = counter(JSON.stringify({ cause: "A cause.", action: "wait", why: "y" }));
  const f = base({
    changes: [{ kind: "nothing", text: "Nothing Kheira can see changed" }, { kind: "other", text: "The app was updated to 4.2" }],
    failures: [
      { count: 3, failed_step: 3, failed_step_text: "Cloud layer", error_text: "target not found" },
      { count: 2, error_text: "timeout" },
      { count: 1, error_text: "other" },
      { count: 1, error_text: "fourth group is left out" },
    ],
  });
  await review(f, c, ["Maps: show cloud failed: layer button gone"]);
  const p = c.prompts[0]!;
  assert.match(p, /Maps: show cloud failed: layer button gone/);
  assert.match(p, /- Nothing Kheira can see changed/);
  assert.match(p, /- The app was updated to 4\.2/);
  assert.match(p, /3x at step 3 "Cloud layer": target not found/);
  assert.match(p, /2x: timeout/);
  assert.ok(!p.includes("fourth group is left out"), "only the top 3 groups");
  assert.match(buildHealthReviewPrompt(base()), /no good run to compare with/);
});

// ---- failure notes ----

const A = "learned-maps-show-cloud";
const B = "learned-mail-send";
const SKILLS = [
  { name: A, aliases: skillAliases(A, "Maps: show cloud") },
  { name: B, aliases: skillAliases(B, "Mail: send") },
];
const item = (id: string, text: string, since: string): MemoryEntry => ({ ref: `item:${id}`, agent: "overlord", kind: "item", text, since });
const note = (index: number, text: string, file: "memory" | "user" = "memory"): MemoryEntry => ({ ref: `note:overlord:${file}:${index}:${String(index).padStart(12, "a")}`, agent: "overlord", kind: "note", text, file, index });

function eightNotes(): { entries: MemoryEntry[]; a: MemoryEntry[]; b: MemoryEntry[]; unrelated: MemoryEntry[] } {
  const a = [
    item("a1", "Maps: show cloud failed: layer button gone", "2026-12-01T00:00:00Z"),
    item("a2", "Maps: show cloud failed again, same button", "2026-12-02T00:00:00Z"),
    item("a3", "learned-maps-show-cloud failed on ryzen", "2026-12-03T00:00:00Z"),
    note(4, "Maps show cloud is broken since the update"),
    note(7, "The skill Maps: show cloud doesn't work any more"),
  ];
  const b = [
    item("b1", "Mail: send failed with a timeout", "2026-12-01T00:00:00Z"),
    note(2, "mail-send stopped working"),
    note(5, "Mail: send failed again"),
  ];
  const unrelated = [
    item("u1", "Maps: show cloud is on the second tab of the app", "2026-12-04T00:00:00Z"),
    item("u2", "The printer failed again", "2026-12-04T00:00:00Z"),
  ];
  return { entries: [...a, ...b, ...unrelated], a, b, unrelated };
}

test("C15 notes: 8 failure notes about 2 skills group into 5 and 3; a note naming a skill without a failure, or a failure naming no skill, is not grouped", () => {
  const { entries, a, b } = eightNotes();
  const g = groupFailureNotes(entries, SKILLS);
  assert.equal(g.size, 2);
  assert.deepEqual(g.get(A)!.map((e) => e.ref).sort(), a.map((e) => e.ref).sort());
  assert.deepEqual(g.get(B)!.map((e) => e.ref).sort(), b.map((e) => e.ref).sort());
  assert.deepEqual([g.get(A)!.length, g.get(B)!.length], [5, 3]);
});

test("C15 notes: per skill the newest note is rewritten and the rest are closed (4 + 2 closes); a skill that works again has all its notes closed", () => {
  const { entries, a, b } = eightNotes();
  const g = groupFailureNotes(entries, SKILLS);
  const ops = planFailureNoteCleanup(g, new Set());
  const rewrites = ops.filter((o) => o.op === "rewrite");
  const closes = ops.filter((o) => o.op === "close");
  assert.equal(rewrites.length, 2);
  assert.equal(closes.length, 6);
  assert.equal(rewrites.find((o) => o.skill === A)!.entry.ref, a[4]!.ref, "the note with the highest index is the newest");
  assert.equal(rewrites.find((o) => o.skill === B)!.entry.ref, b[2]!.ref);
  assert.deepEqual([closes.filter((o) => o.skill === A).length, closes.filter((o) => o.skill === B).length], [4, 2]);
  const kept = new Set(rewrites.map((o) => o.entry.ref));
  assert.ok(closes.every((o) => !kept.has(o.entry.ref)), "nothing is both kept and closed");

  const again = planFailureNoteCleanup(g, new Set([B]));
  assert.deepEqual(again.filter((o) => o.skill === B).map((o) => o.op), ["close", "close", "close"]);
  assert.equal(again.filter((o) => o.skill === B && o.op === "rewrite").length, 0);
  assert.equal(again.filter((o) => o.skill === A && o.op === "rewrite").length, 1);
  assert.equal(again.filter((o) => o.skill === A && o.op === "close").length, 4);
});

test("C15 notes: a group of one note produces no operation; a note that already is the pointer is closed around, not rewritten", () => {
  const one = new Map([[A, [item("a1", "Maps: show cloud failed", "2026-12-01T00:00:00Z")]]]);
  assert.deepEqual(planFailureNoteCleanup(one, new Set()), []);
  const two = new Map([[A, [note(9, pointerText(A)), item("a1", "Maps: show cloud failed", "2026-12-01T00:00:00Z")]]]);
  const ops = planFailureNoteCleanup(two, new Set());
  assert.deepEqual(ops.map((o) => o.op), ["close"]);
  assert.equal(pointerText(A), "skill learned-maps-show-cloud: see Skill health");
});

test("C15 notes: namesSkill matches the spoken name and the id, but not a bare 'maps'", () => {
  const al = skillAliases(A, "Maps: show cloud");
  assert.ok(al.includes(A) && al.includes("maps-show-cloud") && al.includes("Maps: show cloud"));
  assert.equal(namesSkill("Maps: show cloud failed again", al), true);
  assert.equal(namesSkill("the learned-maps-show-cloud skill", al), true);
  assert.equal(namesSkill("maps", al), false);
  assert.equal(namesSkill("Maps are slow today", al), false);
});
