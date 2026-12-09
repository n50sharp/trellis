// v1.1.0 C15 (docs/78-v110-design.md 5.4 point 5, 6.4, 6.9 'C15'): the failure_notes background job against a small in-memory fake of
// aux-node's memory bus methods (items, MEMORY.md / USER.md notes, skills). It is run by skills/src/health_review.test.ts, which
// imports it (agent-runtime runs only the flat src/*.test.ts).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { groupFailureNotes } from "../../../../skills/src/health_review.ts";
import { SKILL_FAILURES_LINE } from "../../review.ts";
import { DO_NOT_SAVE, runOwnerChangeJob, withPromptTail } from "../jobs.ts";
import { FAILURE_NOTES_UNDO_RE, MEMORY_AGENTS_METHOD, cleanFailureNotes, memoryOf, runFailureNotesJob, undoPath } from "./failure_notes.ts";

const AGENT = "overlord";
const MAPS = "learned-maps-show-cloud";
const MAIL = "learned-mail-send";
const fp = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 12);
const methodNotFound = (m: string) => Object.assign(new Error(`method not found: ${m}`), { code: "-32601" });

interface FakeItem {
  id: string;
  text: string;
  state: "open" | "closed";
  since: string;
}

/**
 * An in-memory aux-node for one agent: memory.agents, memory.manage (list / forget / edit / restore), memory.forget, memory.edit,
 * notes.write, owner.profile, skill.health. `profile` models C8's one owner profile: "merged" (default) = notes.user is the
 * machine profile; owner.profile edits it and a notes.write file=user only lands in the agent's home mirror, which the next
 * mirror pass writes over (so it is lost); "local" = owner.profile answers {local: true} (not merged yet) and notes.write
 * file=user is the real copy; "none" = an older aux-node without owner.profile.
 */
function fakeAux(o: { noAgents?: boolean; health?: Record<string, { state: string; wobbly: number }>; profile?: "merged" | "local" | "none" } = {}) {
  const profile = o.profile ?? "merged";
  const items: FakeItem[] = [];
  const notes: { memory: string[]; user: string[] } = { memory: [], user: [] };
  const skills = [
    { name: MAPS, description: "Maps: show cloud" },
    { name: MAIL, description: "Mail: send" },
  ];
  const health = o.health ?? {};
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const addItem = (text: string): string => {
    const n = items.length + 1;
    const id = `i${n}`;
    items.push({ id, text, state: "open", since: new Date(Date.UTC(2026, 11, 1) + n * 60_000).toISOString() });
    return id;
  };
  const closeItem = (id: string): void => {
    const it = items.find((x) => x.id === id && x.state === "open");
    if (!it) throw Object.assign(new Error(`no open item ${id}`), { code: "E_NOT_FOUND" });
    it.state = "closed";
  };
  const findNote = (ref: string): { file: "memory" | "user"; i: number } => {
    const m = /^note:([^:]+):(memory|user):(\d+):([0-9a-f]{12})$/.exec(ref);
    if (!m) throw Object.assign(new Error("bad note ref"), { code: "E_BAD_REF" });
    const file = m[2] as "memory" | "user";
    const i = notes[file].findIndex((t) => fp(t) === m[4]);
    if (i < 0) throw Object.assign(new Error("note not found"), { code: "E_NOT_FOUND" });
    return { file, i };
  };
  const one = (file: "memory" | "user", old: string): number => {
    const hits = notes[file].map((t, i) => (t.includes(old) ? i : -1)).filter((i) => i >= 0);
    if (hits.length !== 1) throw Object.assign(new Error(`${hits.length} notes contain that text`), { code: "E_NOT_FOUND" });
    return hits[0]!;
  };
  const rows = (): unknown[] => [
    ...skills.map((s) => ({ ref: `skill:${s.name}`, name: s.name, text: s.description, state: "active" })),
    ...items.filter((x) => x.state === "open").map((x) => ({ ref: `item:${x.id}`, text: x.text, agent: AGENT, state: "open", since: x.since })),
    ...(["memory", "user"] as const).flatMap((file) => notes[file].map((text, i) => ({ ref: `note:${AGENT}:${file}:${i}:${fp(text)}`, text, agent: AGENT, file, state: "open" }))),
  ];
  const write = (file: "memory" | "user", p: Record<string, unknown>): void => {
    if (p.action === "add") notes[file].push(String(p.text));
    else if (p.action === "replace") notes[file][one(file, String(p.old_text))] = String(p.text);
    else if (p.action === "remove") notes[file].splice(one(file, String(p.old_text)), 1);
    else throw Object.assign(new Error("unknown action"), { code: "E_BAD_ARGS" });
  };
  const handlers: Record<string, (p: Record<string, unknown>) => unknown> = {
    [MEMORY_AGENTS_METHOD]: () => {
      if (o.noAgents) throw methodNotFound(MEMORY_AGENTS_METHOD);
      return { agents: [AGENT] };
    },
    "memory.manage": (p) => {
      const ref = String(p.ref ?? "");
      if (p.action === "list") return { rows: rows() };
      if (p.action === "restore") {
        const old = items.find((x) => `item:${x.id}` === ref);
        if (!old || old.state !== "closed") throw Object.assign(new Error("not a closed item"), { code: "E_NOT_FOUND" });
        return { item_id: addItem(old.text) };
      }
      const { file, i } = findNote(ref);
      if (file !== "memory") throw Object.assign(new Error("the shared profile is for the notes tool"), { code: "E_BAD_REF" });
      if (p.action === "forget") notes.memory.splice(i, 1);
      else if (p.action === "edit") notes.memory[i] = String(p.text);
      else throw Object.assign(new Error("unknown action"), { code: "E_BAD_ARGS" });
      return {};
    },
    "memory.forget": (p) => (closeItem(String(p.item_id)), {}),
    "memory.edit": (p) => (closeItem(String(p.item_id)), { item_id: addItem(String(p.text)) }),
    "notes.write": (p) => {
      const file = p.file as "memory" | "user";
      if (file === "user" && profile === "merged") return {}; // the home mirror only: the next mirror pass writes the profile back over it
      write(file, p);
      return {};
    },
    "owner.profile": (p) => {
      if (profile === "none") throw methodNotFound("owner.profile");
      if (profile === "local") return { local: true };
      write("user", p);
      return { text: "changed the owner profile", changed: true, chars: 0, limit: 4125 };
    },
    "skill.health": (p) => ({ health: health[String(p.skill)] ?? { state: "broken_after_working", wobbly: 0 } }),
  };
  const bus = {
    async request<R>(method: string, params: unknown): Promise<R> {
      const p = (params ?? {}) as Record<string, unknown>;
      calls.push({ method, params: p });
      const h = handlers[method];
      if (!h) throw methodNotFound(method);
      return h(p) as R;
    },
  };
  const openTexts = (): string[] => [...items.filter((x) => x.state === "open").map((x) => x.text), ...notes.memory, ...notes.user];
  return { bus, items, notes, calls, openTexts };
}

type Fake = ReturnType<typeof fakeAux>;

const MAPS_ITEMS = ["Maps: show cloud failed: layer button gone", "Maps: show cloud failed again, same button", "learned-maps-show-cloud failed on ryzen"];
const MAPS_NOTES = ["Maps show cloud is broken since the update", "The skill Maps: show cloud doesn't work any more"];
const MAIL_ITEM = "Mail: send failed with a timeout";
const MAIL_NOTES = { memory: "Mail: send failed again", user: "mail-send stopped working" };
const UNRELATED = {
  items: ["Maps: show cloud is on the second tab of the app", "The printer failed again"],
  memory: "The owner likes short answers",
  user: "Owner's name is Kheira",
};

/** 8 failure notes about 2 skills (5 about maps: 3 items + 2 MEMORY.md notes; 3 about mail: 1 item + a MEMORY.md and a USER.md note) and 4 unrelated entries. */
function eightNotes(f: Fake): string[] {
  const add = (text: string) => f.items.push({ id: `i${f.items.length + 1}`, text, state: "open", since: new Date(Date.UTC(2026, 11, 1) + (f.items.length + 1) * 60_000).toISOString() });
  for (const t of MAPS_ITEMS) add(t);
  add(MAIL_ITEM);
  for (const t of UNRELATED.items) add(t);
  f.notes.memory.push(UNRELATED.memory, MAPS_NOTES[0]!, MAIL_NOTES.memory, MAPS_NOTES[1]!);
  f.notes.user.push(UNRELATED.user, MAIL_NOTES.user);
  return [...MAPS_ITEMS, ...MAPS_NOTES, MAIL_ITEM, MAIL_NOTES.memory, MAIL_NOTES.user];
}

function tmpHome(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "c15-fn-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const envOf = (f: Fake, home: string) => ({ bus: f.bus, home, now: () => new Date("2026-12-10T00:00:00Z") }) as never;
function ctxOf(job: { job_id: string; kind: string; ref: string; attempt: number; for_agent?: string }, aborted = false) {
  const ac = new AbortController();
  if (aborted) ac.abort();
  return { job, signal: ac.signal, usage: async () => {}, touch: () => {} } as never;
}
const CLEAN_JOB = { job_id: "failure_notes:r1", kind: "failure_notes", ref: "r1", attempt: 0 };
const UNDO_JOB = { job_id: "owner_change:1", kind: "owner_change", for_agent: AGENT, ref: "undo failure_notes:r1", attempt: 0 };

/** The failure entries still open (what the clean-up groups), read back through the fake the way the job reads them. */
async function failureEntries(f: Fake, home: string) {
  const { entries, skills } = await memoryOf(envOf(f, home), ctxOf(CLEAN_JOB), AGENT);
  return [...groupFailureNotes(entries, skills).entries()].flatMap(([skill, list]) => list.map((e) => ({ skill, text: e.text })));
}

test("C15 failure notes: 8 failure notes about 2 skills end as one pointer per skill; unrelated entries are untouched", async (t) => {
  const home = tmpHome(t);
  const f = fakeAux();
  const original = eightNotes(f);
  const counts: Array<{ before: number; after: number }> = [];
  const r = await cleanFailureNotes(envOf(f, home), ctxOf(CLEAN_JOB), (c) => counts.push(c));
  assert.equal(r.status, "done");
  assert.deepEqual(counts, [{ before: 8, after: 2 }]);
  const left = await failureEntries(f, home);
  assert.equal(left.length, 2);
  assert.deepEqual(left.map((e) => e.text).sort(), [`skill ${MAIL}: see Skill health`, `skill ${MAPS}: see Skill health`]);
  assert.match(r.changes[0]!, /cleaned 6 duplicate failure notes about 2 skills .*undo background change failure_notes:r1/);
  const open = f.openTexts();
  for (const u of [...UNRELATED.items, UNRELATED.memory, UNRELATED.user]) assert.ok(open.includes(u), `untouched: ${u}`);
  for (const gone of original) assert.ok(!open.includes(gone), `closed or rewritten: ${gone}`);
  assert.ok(fs.existsSync(undoPath({ home }, "failure_notes:r1")), "what was taken away is kept for undo");
  console.log(`MEMEVAL m13_dup_notes=${counts[0]!.before}/${counts[0]!.after}`);
});

test("C15 failure notes: 'undo background change' brings all 8 back as open entries and removes the pointers; a second undo changes nothing", async (t) => {
  const home = tmpHome(t);
  const f = fakeAux();
  const original = eightNotes(f);
  const env = envOf(f, home);
  await cleanFailureNotes(env, ctxOf(CLEAN_JOB));
  assert.ok(FAILURE_NOTES_UNDO_RE.test(UNDO_JOB.ref));

  const u = await runOwnerChangeJob(env, ctxOf(UNDO_JOB));
  assert.equal(u.status, "done");
  assert.ok(u.changes[0]!.startsWith("undid background change failure_notes:r1"), u.changes[0]);
  const open = f.openTexts();
  for (const text of original) assert.equal(open.filter((x) => x === text).length, 1, `back, once: ${text}`);
  assert.ok(!open.some((x) => x.includes("see Skill health")), "the pointers are gone");
  assert.equal((await failureEntries(f, home)).length, 8);

  const snapshot = JSON.stringify({ items: f.items, notes: f.notes });
  const again = await runOwnerChangeJob(env, ctxOf(UNDO_JOB));
  assert.equal(again.status, "done");
  assert.match(again.changes[0]!, /was undone already/);
  assert.equal(JSON.stringify({ items: f.items, notes: f.notes }), snapshot, "nothing changed");
});

test("C15 failure notes: USER.md entries go through the one owner profile (owner.profile), never the agent's home mirror; undo too", async (t) => {
  const home = tmpHome(t);
  const f = fakeAux();
  eightNotes(f);
  const env = envOf(f, home);
  await cleanFailureNotes(env, ctxOf(CLEAN_JOB));
  assert.ok(!f.notes.user.includes(MAIL_NOTES.user), "the USER.md failure note is closed in the profile, not only in a mirror");
  const userOps = f.calls.filter((c) => c.method === "owner.profile");
  assert.ok(userOps.length >= 1 && userOps.every((c) => c.params.agent === AGENT), "the profile op names the note's agent");
  await runOwnerChangeJob(env, ctxOf(UNDO_JOB));
  assert.equal(f.notes.user.filter((x) => x === MAIL_NOTES.user).length, 1, "undo puts it back in the profile, once");
  assert.ok(!f.calls.some((c) => c.method === "notes.write" && c.params.file === "user"), "no notes.write file=user while the profile is merged");

  for (const mode of ["local", "none"] as const) {
    const g = fakeAux({ profile: mode });
    eightNotes(g);
    const h = tmpHome(t);
    await cleanFailureNotes(envOf(g, h), ctxOf(CLEAN_JOB));
    assert.ok(!g.notes.user.includes(MAIL_NOTES.user), `${mode}: the agent's own USER.md copy is written when there is no merged profile`);
    assert.ok(g.calls.some((c) => c.method === "notes.write" && c.params.file === "user"), mode);
  }
});

test("C15 failure notes: a skill that works again has all its failure notes closed and no pointer kept", async (t) => {
  const home = tmpHome(t);
  const f = fakeAux({ health: { [MAIL]: { state: "working", wobbly: 0 } } });
  eightNotes(f);
  const counts: Array<{ before: number; after: number }> = [];
  const r = await cleanFailureNotes(envOf(f, home), ctxOf(CLEAN_JOB), (c) => counts.push(c));
  assert.equal(r.status, "done");
  const left = await failureEntries(f, home);
  assert.deepEqual(left, [{ skill: MAPS, text: `skill ${MAPS}: see Skill health` }]);
  assert.ok(![MAIL_ITEM, MAIL_NOTES.memory, MAIL_NOTES.user].some((x) => f.openTexts().includes(x)));
  assert.deepEqual(counts, [{ before: 8, after: 1 }]);
  assert.ok(r.changes.some((l) => l.includes(`skill ${MAIL} works again: closed its 3 failure notes`)), r.changes.join("\n"));
});

test("C15 failure notes: a job naming its agent needs no memory.agents; without a named agent and without memory.agents it is skipped", async (t) => {
  const home = tmpHome(t);
  const named = fakeAux({ noAgents: true });
  eightNotes(named);
  const r = await runFailureNotesJob(envOf(named, home), ctxOf({ ...CLEAN_JOB, for_agent: AGENT }));
  assert.equal(r.status, "done");
  assert.ok(!named.calls.some((c) => c.method === MEMORY_AGENTS_METHOD));
  assert.equal((await failureEntries(named, home)).length, 2);

  const unnamed = fakeAux({ noAgents: true });
  eightNotes(unnamed);
  const s = await runFailureNotesJob(envOf(unnamed, home), ctxOf(CLEAN_JOB));
  assert.equal(s.status, "skipped");
  assert.equal(unnamed.openTexts().length, 12, "nothing was touched");
});

test("C15 failure notes: nothing duplicated means nothing changed and no change line", async (t) => {
  const home = tmpHome(t);
  const f = fakeAux();
  f.items.push({ id: "i1", text: MAPS_ITEMS[0]!, state: "open", since: "2026-12-01T00:00:00Z" });
  const r = await runFailureNotesJob(envOf(f, home), ctxOf(CLEAN_JOB));
  assert.deepEqual(r, { status: "done", changes: [] });
  assert.equal(f.openTexts().length, 1);
});

test("C15 review: the do-not-capture lines say skill failures are not memories, and the review chat is told so after its first message", async () => {
  assert.equal(SKILL_FAILURES_LINE, "Skill failures are recorded by the skill health watch; do not save them as memories.");
  assert.ok(DO_NOT_SAVE.includes(SKILL_FAILURES_LINE));
  let seen: { role: string; content: Array<{ type: string; text: string }> } | undefined;
  const chat = withPromptTail((async (req: { messages: unknown[] }) => {
    seen = req.messages[0] as typeof seen;
    return { message: { role: "assistant", content: [] } };
  }) as never, DO_NOT_SAVE);
  await chat({ system: "s", messages: [{ role: "user", content: [{ type: "text", text: "the turn digest" }], timestamp: 0 }], tools: [], signal: new AbortController().signal } as never);
  const text = (seen!.content ?? []).map((c) => c.text).join("");
  assert.ok(text.includes("the turn digest"));
  assert.ok(text.includes(SKILL_FAILURES_LINE), text);
});
