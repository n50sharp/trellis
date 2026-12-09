// B2 (card t_e2ac88e6): skill usage counts and the curator (stale flag, exact-duplicate merge, front matter repair).
// v1.1.0 C5: the life cycle active -> stale -> archived in the sidecar, and who made each skill (created_by).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { SkillStore, skillTools } from "./skills.ts";
import { runCurator, runCuratorIfDue } from "./curator.ts";
import { recordCreated, recordUse, setState, usageSettled } from "./usage.ts";
import { creatorsFromLedger } from "./provenance.ts";
import { runReview } from "../../agent-runtime/src/review.ts";
import { rmrf, tempHome } from "./testutil.ts";

const md = (name: string, d: string, body = `body of ${name}`) => `---\nname: ${name}\ndescription: ${d}\nversion: 1.0.0\n---\n${body}\n`;
function put(root: string, name: string, text: string): void {
  fs.mkdirSync(path.join(root, name), { recursive: true });
  fs.writeFileSync(path.join(root, name, "SKILL.md"), text);
}
function mk(now: Date) {
  const home = tempHome();
  const shared = tempHome("trellis-shared-");
  const events: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const store = new SkillStore({ home, sharedDir: shared, now: () => now, append: async (e) => { events.push(...(e as never)); return []; } });
  return { home, shared, events, store, done: () => { rmrf(home); rmrf(shared); } };
}

test("skill_view counts uses and skills_list shows them", async () => {
  const t = mk(new Date("2026-11-27T10:00:00Z"));
  try {
    put(t.shared, "alpha", md("alpha", "first"));
    put(t.shared, "beta", md("beta", "second"));
    await t.store.view("alpha");
    await t.store.view("alpha");
    await t.store.view("alpha", "SKILL.md");
    await t.store.recordUse("beta"); // a /beta slash use
    const u = await t.store.usage();
    assert.equal(u["alpha"]!.count, 3);
    assert.equal(u["beta"]!.count, 1);
    assert.equal(u["alpha"]!.last_used, "2026-11-27T10:00:00.000Z");
    assert.ok(fs.existsSync(`${t.shared}.usage.json`), "json beside the skills folder");
    const list = skillTools(t.store).find((x) => x.name === "skills_list")!;
    const r = await list.run({} as never, {} as never);
    assert.match(r.text, /^alpha v1\.0\.0: first \[used 3x\]$/m);
    assert.match(r.text, /^beta v1\.0\.0: second \[used 1x\]$/m);
    await t.store.recordUse("nope"); // unknown: ignored, no throw
  } finally {
    t.done();
  }
});

test("curator marks stale in the sidecar, merges exact duplicates, fixes front matter, never deletes, audits", async () => {
  const now = new Date("2026-11-27T10:00:00Z");
  const t = mk(now);
  try {
    put(t.shared, "old-one", md("old-one", "unused"));
    put(t.shared, "flagged", md("flagged", "flagged by the old curator").replace("---\n", "---\nstale: true\n"));
    put(t.shared, "fresh-one", md("fresh-one", "used lately"));
    put(t.shared, "pinned-old", md("pinned-old", "pinned").replace("version: 1.0.0", "pinned: true\nversion: 1.0.0"));
    put(t.shared, "dup-a", md("dup-a", "same", "the same steps"));
    put(t.shared, "dup-b", md("dup-b", "same too", "the same steps\n"));
    put(t.shared, "no-front", "# Deploy things\nsteps here\n");
    put(t.shared, "half-front", "---\ndescription: has no name\n---\nbody\n");
    // old SKILL.md files, 60 days ago
    const old = new Date("2026-09-20T00:00:00Z");
    for (const n of ["old-one", "flagged", "pinned-old", "dup-a", "dup-b"]) fs.utimesSync(path.join(t.shared, n, "SKILL.md"), old, old);
    fs.writeFileSync(`${t.shared}.usage.json`, JSON.stringify({
      "fresh-one": { count: 4, last_used: "2026-11-20T00:00:00.000Z" },
      "dup-b": { count: 5, last_used: "2026-09-21T00:00:00.000Z" },
    }));
    const oldText = fs.readFileSync(path.join(t.shared, "old-one", "SKILL.md"), "utf8");

    const before = fs.readdirSync(t.shared).length;
    const rep = await runCurator(t.store, { now: () => now });
    const by = (k: string) => rep.actions.filter((a) => a.kind === k).map((a) => a.skill).sort();
    assert.deepEqual(by("merged"), ["dup-a"], "the less used duplicate is archived, the used one kept");
    assert.deepEqual(by("fixed"), ["half-front", "no-front"]);
    assert.ok(by("stale").includes("old-one"));
    assert.ok(!by("stale").includes("fresh-one"));
    assert.ok(!by("stale").includes("pinned-old"), "pinned never flagged");
    assert.ok(by("stale").includes("dup-b"), "the kept duplicate was last used more than 30 days ago");
    assert.deepEqual(by("archived"), [], "nobody here is agent-made: nothing is put away");

    const u = await t.store.usage();
    assert.equal(u["old-one"]!.state, "stale", "the state lives in the sidecar");
    assert.equal(u["dup-b"]!.use_count, 5, "the merged duplicate's uses moved to the keeper (it had none)");
    assert.equal(fs.readFileSync(path.join(t.shared, "old-one", "SKILL.md"), "utf8"), oldText, "SKILL.md is no longer patched for stale");
    assert.doesNotMatch(fs.readFileSync(path.join(t.shared, "flagged", "SKILL.md"), "utf8"), /stale:/, "an old stale: true line leaves the file");
    assert.equal(u["flagged"]!.state, "stale");

    const names = (await t.store.list()).map((s) => s.name);
    assert.ok(names.includes("no-front") && names.includes("half-front"), "repaired skills load now");
    assert.ok(!names.includes("dup-a"));
    assert.ok(fs.readdirSync(path.join(t.shared, ".archive")).some((d) => d.startsWith("dup-a")), "archived, not deleted");
    assert.ok(fs.readdirSync(t.shared).length >= before, "nothing was deleted");
    assert.ok(t.events.filter((e) => e.kind === "skill_write").length >= 4, "every change is a skill_write event");

    // used again -> active
    await t.store.recordUse("old-one");
    await runCurator(t.store, { now: () => new Date(now.getTime() + 1000) });
    assert.equal((await t.store.usage())["old-one"]!.state, "active");
  } finally {
    t.done();
  }
});

const DAY = 86_400_000;

test("life cycle: agent-made unused N days -> stale, M days -> archived; owner, starter, learned, pinned and unknown never archived", async () => {
  const t0 = new Date("2026-08-01T00:00:00Z");
  const t = mk(t0);
  try {
    const file = `${t.shared}.usage.json`;
    const made: Array<[string, "agent" | "review" | "owner" | "starter" | "learn", string]> = [
      ["agent-made", "agent", ""],
      ["review-made", "review", ""],
      ["owner-made", "owner", ""],
      ["starter-made", "starter", ""],
      ["learned-working", "agent", "learned: true\n"],
      ["pinned-agent", "agent", "pinned: true\n"],
    ];
    for (const [n, by, extra] of made) {
      put(t.shared, n, md(n, "x").replace("version: 1.0.0", `${extra}version: 1.0.0`));
      await recordCreated(file, n, by, t0);
    }
    put(t.shared, "no-record", md("no-record", "made before C5"));
    fs.utimesSync(path.join(t.shared, "no-record", "SKILL.md"), t0, t0);

    const at = (d: number) => new Date(t0.getTime() + d * DAY);
    // day 10: never used and younger than 30 days -> untouched
    let rep = await runCurator(t.store, { now: () => at(10) });
    assert.deepEqual(rep.actions.filter((a) => a.kind === "stale" || a.kind === "archived"), []);

    // day 40: unused 30+ days -> stale, nobody archived yet
    rep = await runCurator(t.store, { now: () => at(40) });
    let u = await t.store.usage();
    assert.equal(u["agent-made"]!.state, "stale");
    assert.equal(u["review-made"]!.state, "stale");
    assert.equal(u["pinned-agent"]!.state, "active", "pinned is never touched");
    assert.equal(u["no-record"]!.created_by, "unknown", "the migration fills created_by for an old skill");
    assert.ok(!rep.actions.some((a) => a.kind === "archived"));

    // day 100: unused 90+ days -> only the agent- and review-made ones are put away
    rep = await runCurator(t.store, { now: () => at(100) });
    const archived = rep.actions.filter((a) => a.kind === "archived").map((a) => a.skill).sort();
    assert.deepEqual(archived, ["agent-made", "review-made"]);
    const names = (await t.store.list()).map((s) => s.name);
    for (const n of ["agent-made", "review-made"]) assert.ok(!names.includes(n), `${n} archived`);
    for (const n of ["owner-made", "starter-made", "learned-working", "pinned-agent", "no-record"]) assert.ok(names.includes(n), `${n} never archived`);
    assert.ok(fs.readdirSync(path.join(t.shared, ".archive")).some((d) => d.startsWith("agent-made-")), "archived into .archive, not deleted");
    u = await t.store.usage();
    assert.equal(u["agent-made"]!.state, "archived");
    assert.equal(u["agent-made"]!.state_at, at(100).toISOString());
    assert.equal(u["owner-made"]!.state, "stale");
  } finally {
    t.done();
  }
});

test("life cycle: a stale skill used again goes back to active; an old agent skill found by the migration is not archived at first sight", async () => {
  const t0 = new Date("2026-08-01T00:00:00Z");
  const t = mk(t0);
  try {
    const at = (d: number) => new Date(t0.getTime() + d * DAY);
    put(t.shared, "agent-made", md("agent-made", "x"));
    await recordCreated(`${t.shared}.usage.json`, "agent-made", "agent", t0);
    await runCurator(t.store, { now: () => at(40) });
    assert.equal((await t.store.usage())["agent-made"]!.state, "stale");
    await recordUse(`${t.shared}.usage.json`, "agent-made", at(41), 1);
    await setState(`${t.shared}.usage.json`, "agent-made", "stale", at(41)); // as if the bump raced the curator
    const rep = await runCurator(t.store, { now: () => at(42) });
    assert.deepEqual(rep.actions.filter((a) => a.kind === "reactivated").map((a) => a.skill), ["agent-made"]);
    assert.equal((await t.store.usage())["agent-made"]!.state, "active");

    // a skill made long ago by an agent turn (ledger hint), no sidecar record: stale, but its archive clock starts now
    put(t.shared, "ancient", md("ancient", "y"));
    fs.utimesSync(path.join(t.shared, "ancient", "SKILL.md"), t0, t0);
    const hints = creatorsFromLedger([{ kind: "skill_write", payload: { skill: "ancient", op: "create" } }]);
    let r = await runCurator(t.store, { now: () => at(120), hints });
    assert.equal((await t.store.usage())["ancient"]!.created_by, "agent");
    assert.ok(!r.actions.some((a) => a.kind === "archived" && a.skill === "ancient"), "not archived at first sight");
    r = await runCurator(t.store, { now: () => at(120 + 91), hints });
    assert.ok(r.actions.some((a) => a.kind === "archived" && a.skill === "ancient"), "archived M days after first sight");
  } finally {
    t.done();
  }
});

test("the review run's create gets created_by review", async () => {
  const t = mk(new Date("2026-11-27T10:00:00Z"));
  try {
    const content = md("from-review", "a workflow the review found");
    let calls = 0;
    const chat = async () => {
      calls++;
      const message = calls === 1
        ? { role: "assistant", content: [{ type: "toolCall", id: "c1", name: "skill_manage", arguments: { action: "create", name: "from-review", content } }] }
        : { role: "assistant", content: [{ type: "text", text: "saved" }] };
      return { message } as never;
    };
    const tools = new Map([["skill_manage", {
      declaration: { name: "skill_manage", description: "", parameters: {} } as never,
      // like loop.ts runReviewFor: the tool runs the store in the same async chain
      run: async (args: Record<string, unknown>) => ({ text: (await t.store.manage(args as never)).text, isError: false }),
    }]]);
    const digest = { userText: "do it", assistantText: "done", tools: [], steers: [], stopReason: "stop" };
    const r = await runReview({ chat: chat as never, tools, digest, reason: "test", signal: new AbortController().signal });
    assert.equal(r.writes.length, 1);
    assert.ok(r.writes[0]!.ok, r.writes[0]!.detail);
    await usageSettled();
    assert.equal((await t.store.usage())["from-review"]!.created_by, "review");
    // outside the review, the default origin is an agent turn again
    await t.store.manage({ action: "create", name: "after-review", content: md("after-review", "z") });
    await usageSettled();
    assert.equal((await t.store.usage())["after-review"]!.created_by, "agent");
  } finally {
    t.done();
  }
});

test("runCuratorIfDue runs once a day", async () => {
  const now = new Date("2026-11-27T10:00:00Z");
  const t = mk(now);
  try {
    put(t.shared, "a", md("a", "x"));
    assert.ok(await runCuratorIfDue(t.store, { now: () => now }));
    assert.equal(await runCuratorIfDue(t.store, { now: () => new Date(now.getTime() + 3_600_000) }), null);
    assert.ok(await runCuratorIfDue(t.store, { now: () => new Date(now.getTime() + 25 * 3_600_000) }));
  } finally {
    t.done();
  }
});
