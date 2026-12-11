// v1.1.2 M12 fleet sharing (research/v1.1-memory-skills/06-v1.1.2-design.md decision 5): the background agent's side of the
// daily `share` job against a fake aux-node bus at the process edge and a real skills folder in a temp dir. bg.next hands the
// job {lessons, private} (memory/src/projection.ts shareInput); the job counts the lessons that pass the privacy check
// (memory/src/propose.ts shareCheck) and marks kept workflow skills that pass with `fleet_share: <hash>` (only when the skill
// is not in use). A candidate skill or a skill that is not a workflow skill is never touched.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { SkillStore, recordCreated, setState, usageFile, usageSettled } from "@trellis/skills";

import { JOB_RUNNERS, type BgJob, type JobCtx, type JobEnv } from "./background/jobs.ts";
import { runShare, runShareJob, type ShareCount } from "./background/jobs/share.ts";
import { SHARE_JOB, shareHash, shareMarkOf, sharedSkillOk } from "../../memory/src/propose.ts";

function setup(t: { after(fn: () => void): void }, inUse = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "share-job-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const shared = path.join(dir, "shared-skills");
  const now = new Date();
  const skills = new SkillStore({ home: path.join(dir, "home"), sharedDir: shared, now: () => now, append: async () => [] });
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const state = { inUse };
  const bus = {
    request: async <R>(method: string, params: unknown): Promise<R> => {
      const p = (params ?? {}) as Record<string, unknown>;
      calls.push({ method, params: p });
      if (method === "skill.in_use") return { in_use: state.inUse } as R;
      return { ok: true } as R;
    },
  };
  const env = { bus, skills, home: path.join(dir, "home"), workspace: dir, now: () => now } as unknown as JobEnv;
  return { env, calls, shared, skills, state };
}

function ctxFor(input: unknown, ac = new AbortController()): JobCtx {
  const job: BgJob = { job_id: "share:r1", kind: SHARE_JOB, ref: "r1", attempt: 1, ...(input !== undefined ? { input } : {}) };
  return { job, signal: ac.signal, usage: async () => undefined, touch: () => undefined };
}

function skillMd(name: string, body: string[], extraMeta: string[] = []): string {
  return ["---", `name: ${name}`, `description: "Check the build before a release"`, "metadata:", "  created_by: workflow", ...extraMeta, "---", ...body, ""].join("\n");
}

async function addSkill(s: ReturnType<typeof setup>, name: string, md: string, state: "active" | "candidate" | null): Promise<string> {
  await s.skills.manage({ action: "create", name, content: md });
  await usageSettled();
  if (state !== null) {
    await recordCreated(usageFile(s.shared), name, "workflow", new Date());
    if (state === "active") await setState(usageFile(s.shared), name, "active", new Date());
  }
  return path.join(s.shared, name, "SKILL.md");
}

const read = (p: string): string => fs.readFileSync(p, "utf8");

test("M12 registration: share is a default job kind", () => {
  assert.equal(SHARE_JOB, "share");
  assert.equal(JOB_RUNNERS.share, runShareJob);
});

test("M12: runShare counts the lessons that pass the privacy check from job.input; private ones stay", async (t) => {
  const s = setup(t);
  const counts: ShareCount[] = [];
  const input = {
    lessons: [
      { item_id: "l-1", text: "Lesson: run the tests before a deploy", sensitivity: "internal", revision: 1 },
      { item_id: "l-2", text: "Lesson: ask Cheng before a deploy", sensitivity: "internal", revision: 1 },
      { item_id: "l-3", text: "Lesson: use token sk-abc123def456ghi789jkl0 for the release", sensitivity: "internal", revision: 1 },
      { item_id: "l-4", text: "Lesson: the build output lives in /home/ngom/projects/x", sensitivity: "internal", revision: 2 },
      { item_id: "l-5", text: "Lesson: keep the release notes short", sensitivity: "secret", revision: 1 },
    ],
    private: ["cheng", "ngom"],
  };
  const r = await runShare(s.env, ctxFor(input), { onCount: (c) => void counts.push(c) });
  assert.equal(r.status, "done", r.error);
  assert.equal(counts.length, 1);
  assert.equal(counts[0]!.lessons, 5);
  assert.equal(counts[0]!.lessons_ok, 1);
  assert.equal(counts[0]!.lessons_kept, 4);
  assert.ok(r.changes.some((c) => /1 lesson passed/.test(c)), JSON.stringify(r.changes));
  assert.ok(r.changes.some((c) => /4 lessons stay on this machine/.test(c)), JSON.stringify(r.changes));
  for (const c of r.changes) assert.ok(!/cheng|ngom|sk-abc/i.test(c), `no private term in the changes: ${c}`);
  // no skills: nothing asked, nothing written
  assert.equal(s.calls.length, 0);
});

test("M12: no job.input -> zero lessons, done", async (t) => {
  const s = setup(t);
  const counts: ShareCount[] = [];
  const r = await runShare(s.env, ctxFor(undefined), { onCount: (c) => void counts.push(c) });
  assert.equal(r.status, "done");
  assert.equal(counts[0]!.lessons, 0);
  assert.equal(counts[0]!.lessons_ok, 0);
});

test("M12: a clean kept workflow skill gets the share mark (not in use); a skill with a path gets none; a candidate is untouched", async (t) => {
  const s = setup(t, false);
  const cleanPath = await addSkill(s, "release-check", skillMd("release-check", ["1. Run the tests", "2. Build the release", "3. Tell the owner it is ready"]), "active");
  const pathy = await addSkill(s, "report-convert", skillMd("report-convert", ["1. Read /home/ngom/reports/march.xlsx", "2. Convert it"]), "active");
  const candMd = skillMd("draft-check", ["1. Run the tests", "2. Tell the owner"]);
  const cand = await addSkill(s, "draft-check", candMd, "candidate");
  const plainMd = ["---", "name: plain-skill", 'description: "A skill the owner wrote"', "---", "1. Do a thing", ""].join("\n");
  const plain = await addSkill(s, "plain-skill", plainMd, null);
  const before = { pathy: read(pathy), cand: read(cand), plain: read(plain) };

  const counts: ShareCount[] = [];
  const r = await runShare(s.env, ctxFor({ lessons: [], private: ["cheng", "ngom"] }), { onCount: (c) => void counts.push(c) });
  assert.equal(r.status, "done", r.error);
  const after = read(cleanPath);
  const mark = shareMarkOf(after);
  assert.ok(mark, `the clean skill has the mark:\n${after}`);
  assert.equal(mark, shareHash(after), "the mark is the hash of the checked text");
  assert.equal(sharedSkillOk(after), true);
  assert.match(after, /metadata:\n(?:.*\n)*?\s+fleet_share: [0-9a-f]{32}\n/);
  // the path skill, the candidate and the owner's own skill are as they were
  assert.equal(read(pathy), before.pathy);
  assert.equal(shareMarkOf(read(pathy)), null);
  assert.equal(read(cand), before.cand);
  assert.equal(read(plain), before.plain);
  // skill.in_use was asked only for the skill that changed
  assert.deepEqual(s.calls.filter((c) => c.method === "skill.in_use").map((c) => c.params.skill), ["release-check"]);
  assert.equal(counts[0]!.skills, 2, "two kept workflow skills");
  assert.equal(counts[0]!.skills_offered, 1);
  assert.equal(counts[0]!.skills_waiting, 0);
  assert.ok(r.changes.some((c) => /workflow skill release-check offered/.test(c)), JSON.stringify(r.changes));

  // a second run changes nothing (the mark is already right)
  const callsBefore = s.calls.length;
  const r2 = await runShare(s.env, ctxFor({ lessons: [], private: [] }), { onCount: (c) => void counts.push(c) });
  assert.equal(r2.status, "done");
  assert.equal(read(cleanPath), after);
  assert.equal(s.calls.length, callsBefore, "nothing to write: skill.in_use not asked");
  assert.equal(counts[1]!.skills_offered, 0);
});

test("M12: a marked skill that now names a private term loses its mark", async (t) => {
  const s = setup(t, false);
  const p = await addSkill(s, "release-check", skillMd("release-check", ["1. Run the tests", "2. Tell Cheng it is ready"]), "active");
  await runShare(s.env, ctxFor({ lessons: [], private: [] }));
  assert.ok(shareMarkOf(read(p)), "marked while Cheng is not a private term");
  const counts: ShareCount[] = [];
  const r = await runShare(s.env, ctxFor({ lessons: [], private: ["cheng"] }), { onCount: (c) => void counts.push(c) });
  assert.equal(r.status, "done", r.error);
  assert.equal(shareMarkOf(read(p)), null, "the mark is removed");
  assert.equal(counts[0]!.skills_kept, 1);
  for (const c of r.changes) assert.ok(!/cheng/i.test(c), `the reason never quotes the term: ${c}`);
});

test("M12: a kept workflow skill in use waits (skills_waiting), nothing is written", async (t) => {
  const s = setup(t, true);
  const p = await addSkill(s, "release-check", skillMd("release-check", ["1. Run the tests", "2. Build the release"]), "active");
  const before = read(p);
  const counts: ShareCount[] = [];
  const r = await runShare(s.env, ctxFor({ lessons: [], private: [] }), { onCount: (c) => void counts.push(c) });
  assert.equal(r.status, "done", r.error);
  assert.equal(read(p), before, "no write while in use");
  assert.equal(counts[0]!.skills_waiting, 1);
  assert.equal(counts[0]!.skills_offered, 0);
  assert.ok(s.calls.some((c) => c.method === "skill.in_use" && c.params.skill === "release-check"));

  // not in use any more: the next run writes the mark
  s.state.inUse = false;
  await runShare(s.env, ctxFor({ lessons: [], private: [] }));
  assert.ok(shareMarkOf(read(p)));
});
