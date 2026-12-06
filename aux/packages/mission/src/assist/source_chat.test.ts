// R134 SRC-3 (Kheira v1.0.8): "use source code <folder>" in Agent Chat. FAKE app, store and folder (nothing names a real app; no network).
// Tests first: chat words start it only after approval; review card rows; saved skills are shared.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { SourceDraft, SourceMakeDeps, SourceRow } from "../learn/source/make.ts";
import { appKey, skillUid } from "../learn/share_pack.ts";
import { parseSkillText } from "../learn/skillfile.ts";
import type { LearnedApp, LearnedSkillData, LearnStorePort, StoredSkill } from "../learn/types.ts";
import { matchExplore, type ExplorePaneRow } from "./explore_chat.ts";
import { createSourceChat, createSourceReviews, matchSource, type SourceChatDeps, type SourceTarget } from "./source_chat.ts";

const ORIGIN = "https://weather.example.test";
const START = `${ORIGIN}/`;
const APP: LearnedApp = { name: "Weather desk", origin: ORIGIN, mcp_server: "weather" };
const PANE: ExplorePaneRow = { pane_id: "p1", app: ORIGIN, title: "Weather desk", url: START, owner_opened: true, in_canvas: true };
const OTHER: ExplorePaneRow = { pane_id: "p2", app: "https://tides.example.test", title: "Tide tables", owner_opened: true, in_canvas: false };
const CANARY = "KHEIRA-CANARY-7731";

// ---- a small fake repo on disk -------------------------------------------------------------------------------------------------

function repo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "src-chat-"));
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "src", "tools.js"),
    `defineTool({ name: "get_forecast", description: "Get the weather forecast", kind: "query", inputSchema: { type: "object", properties: { days: { type: "integer", example: "3" } } } });
     defineTool({ name: "clear_cache", description: "Throw away cached answers", kind: "action", inputSchema: { type: "object", properties: {} } });`,
  );
  fs.writeFileSync(path.join(dir, ".env"), `RADAR_API_KEY=${CANARY}\n`);
  fs.writeFileSync(path.join(dir, ".env.example"), "RADAR_API_KEY=\n");
  return dir;
}

// ---- rows and drafts -------------------------------------------------------------------------------------------------------------

function row(name: string, outcome: SourceRow["outcome"], o: { keep?: boolean; words?: string; kind?: "command" | "address" } = {}): SourceRow {
  const at = "2026-12-06T10:00:00.000Z";
  const status = outcome === "works" ? "working" : outcome === "failed" || outcome === "needs_key" ? "not_working" : "untested";
  const data: LearnedSkillData = {
    v: 1,
    app: APP,
    name,
    start_url: START,
    steps: [],
    goal: { text: name, objective: name },
    tool: { via: "mcp", endpoint: "/mcp", steps: [{ tool: name.toLowerCase().replace(/\W+/g, "_"), args: {}, kind: outcome === "asks" ? "change" : "read" }] },
    test: { status, at },
    made_on: "Test Rig",
    made_by: "source",
  };
  data.uid = skillUid(appKey(APP.name, APP.mcp_server), data);
  return {
    id: `command:${name}`,
    kind: o.kind ?? "command",
    title: name,
    outcome,
    words: o.words ?? (outcome === "works" ? "works" : outcome === "asks" ? "changes something: it asks you before every run" : outcome === "needs_key" ? "needs the app's radar key" : "failed: the command reported an error"),
    keep: o.keep ?? (outcome === "works" || outcome === "asks"),
    change: "new",
    data,
    evidence: { at, machine: "Test Rig", way: "tool", tool: data.tool!.steps[0]!.tool, args: [], fields: ["temperature"], ms: 12, status },
  };
}

const draftOf = (rows: SourceRow[], skipped: SourceDraft["skipped"] = []): SourceDraft => ({ app: APP, machine: "Test Rig", rows, skipped, vocab: [] });
const sample = (): SourceDraft =>
  draftOf(
    [row("Get the forecast", "works"), row("List the cities", "works"), row("Clear the cache", "asks"), row("Look at the radar", "needs_key"), row("Old look-up", "failed")],
    [{ name: "get_satellite", why: "the running app does not offer it on its command list, so I cannot run or test it" }],
  );

// ---- fakes -----------------------------------------------------------------------------------------------------------------------

class Store implements LearnStorePort {
  skills = new Map<string, string>();
  files = new Map<string, string>();
  async create(id: string, text: string): Promise<void> {
    this.skills.set(id, text);
  }
  async list(): Promise<StoredSkill[]> {
    return [...this.skills].map(([id, text]) => ({ id, text }));
  }
  async patch(id: string, oldText: string, newText: string): Promise<void> {
    this.skills.set(id, this.skills.get(id)!.replace(oldText, () => newText));
  }
  async archive(id: string): Promise<void> {
    this.skills.delete(id);
  }
  async writeFile(id: string, relPath: string, content: string): Promise<void> {
    this.files.set(`${id}/${relPath}`, content);
  }
}

interface World {
  deps: SourceChatDeps;
  log: string[];
  store: Store;
  said: string[];
  shared: number;
  asked: Array<{ text: string }>;
  facts: Array<{ tools: string[]; envKeys: string[]; text: string }>;
}

function world(o: { panes?: ExplorePaneRow[]; approve?: boolean | "throw"; draft?: SourceDraft | (() => Promise<SourceDraft>); share?: boolean | { machines: number } } = {}): World {
  const store = new Store();
  const w = { log: [] as string[], store, said: [] as string[], shared: 0, asked: [] as Array<{ text: string }>, facts: [] as World["facts"] } as World;
  const make: SourceMakeDeps = { store, paneId: "p1", sessionId: "chat-1" };
  const target = async (pane: ExplorePaneRow): Promise<SourceTarget> => {
    w.log.push(`target:${pane.pane_id}`);
    return { app: APP, startUrl: START, make, liveTools: ["get_forecast"] };
  };
  const reviews = createSourceReviews({
    now: () => 1_700_000_000_000,
    newId: () => "sr1",
    ...(o.share === false ? {} : { share: async () => ((w.shared++, typeof o.share === "object" ? o.share : { machines: 2 })) }),
  });
  w.deps = {
    machine: "Test Rig",
    panes: () => o.panes ?? [PANE],
    target,
    approve: async (card) => {
      w.log.push("approve");
      w.asked.push(card);
      if (o.approve === "throw") throw Object.assign(new Error("no"), { code: "E_DENIED" });
      return o.approve !== false;
    },
    reviews,
    say: (_session, line) => void w.said.push(line),
    draft: async (input, make) => {
      w.log.push("draft");
      make.progress?.("Found 2 app commands, 0 address settings, 0 read routes");
      w.facts.push({ tools: input.facts.tools.map((t) => t.name), envKeys: input.facts.envKeys, text: JSON.stringify(input.facts) });
      return typeof o.draft === "function" ? o.draft() : (o.draft ?? sample());
    },
  };
  return w;
}

const run = (w: World, text: string, extra: { signal?: AbortSignal; canvasPane?: string } = {}): Promise<string | null> => createSourceChat(w.deps)({ text, session_id: "chat-1", ...extra });

// ---- the matcher -----------------------------------------------------------------------------------------------------------------

test("matchSource: the owner's words, in code", () => {
  assert.deepEqual(matchSource("use source code /home/me/apps/weather"), { path: "/home/me/apps/weather", rest: "" });
  assert.equal(matchSource("Use the source code at D:\\apps\\weather-desk please")?.path, "D:\\apps\\weather-desk");
  assert.equal(matchSource('use source code "/home/me/my apps/weather"')?.path, "/home/me/my apps/weather");
  assert.equal(matchSource("use source code ~/apps/weather.")?.path, "~/apps/weather");
  assert.equal(matchSource("please use source-code /srv/app for Weather desk")?.rest, "please for Weather desk");
  assert.deepEqual(matchSource("use source code"), { rest: "" });
  assert.equal(matchSource("use source code [canvas-pane: p1]")?.path, undefined);
});

test("matchSource: questions, stops and other talk are not a request", () => {
  for (const t of ["what does use source code do", "how do I use source code /x", "stop using source code", "do not use source code /x", "don't use source code", "explore this app", "use the code review skill", "hello", "", "use source code ".repeat(80)]) {
    assert.equal(matchSource(t), null, t);
  }
  assert.equal(matchSource(undefined), null);
  assert.equal(matchSource(42), null);
});

test("matchExplore does not claim a 'use source code' message", () => {
  assert.equal(matchExplore("use source code /home/me/apps/weather to explore the app"), null);
  assert.deepEqual(matchExplore("explore this app for 5 minutes"), { minutes: 5 });
});

// ---- chat words start it only after approval ---------------------------------------------------------------------------------------

test("not a source request: null, nothing touched", async () => {
  const w = world();
  assert.equal(await run(w, "explore this app"), null);
  assert.deepEqual(w.log, []);
});

test("no folder in the words: asks which folder, starts nothing", async () => {
  const w = world();
  const said = await run(w, "use source code");
  assert.match(said!, /which folder/i);
  assert.deepEqual(w.log, []);
});

test("no open app: says to open it first; several apps: asks which; nothing is asked or read", async () => {
  const dir = repo();
  const none = world({ panes: [] });
  assert.match((await run(none, `use source code ${dir}`))!, /Open the app first, then ask again/);
  assert.deepEqual(none.log, []);
  const many = world({ panes: [{ ...PANE, in_canvas: false }, OTHER] });
  const said = (await run(many, `use source code ${dir}`, {}))!;
  assert.match(said, /Which open app is this code for\?.*Weather desk.*Tide tables/);
  assert.deepEqual(many.log, []);
});

test("which app: the one the words name, else the pane in the canvas, else the only one", async () => {
  const dir = repo();
  const named = world({ panes: [{ ...PANE, in_canvas: false }, { ...OTHER, in_canvas: true }] });
  await run(named, `use source code ${dir} for the weather desk app`);
  assert.deepEqual(named.log.slice(0, 2), ["approve", "target:p1"]);
  const canvas = world({ panes: [{ ...PANE, in_canvas: false }, { ...OTHER }] });
  await run(canvas, `use source code ${dir}`, { canvasPane: "p2" });
  assert.deepEqual(canvas.log.slice(0, 2), ["approve", "target:p2"]);
  const only = world();
  await run(only, `use source code ${dir}`);
  assert.deepEqual(only.log.slice(0, 2), ["approve", "target:p1"]);
});

test("a missing path, a file and a folder with no code: a plain line, no approval card, nothing saved", async () => {
  const w = world();
  assert.match((await run(w, "use source code /no/such/folder-ab12"))!, /could not open|cannot read|not find/i);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "src-chat-f-")), "a.txt");
  fs.writeFileSync(file, "x");
  assert.match((await run(w, `use source code ${file}`))!, /not a folder/i);
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "src-chat-e-"));
  assert.match((await run(w, `use source code ${empty}`))!, /no code files|nothing to read/i);
  assert.deepEqual(w.log, []);
  assert.equal(w.store.skills.size, 0);
});

test("a folder over the caps: 'too big', no approval card, nothing saved", async () => {
  const w = world();
  w.deps.intake = async (root) => ({ ok: true, root, files: [], envKeys: [], stats: { totalFiles: 20_000, totalBytes: 9, skippedDeny: 0, skippedOther: 0, ms: 1 }, stoppedReason: { cap: "max_files", message: "more than 20000 files" } });
  assert.match((await run(w, `use source code ${repo()}`))!, /too big.*20000 files|too big/i);
  assert.deepEqual(w.log, []);
});

test("ONE approval card with the plain numbers; nothing from the app is touched before the owner says yes", async () => {
  const dir = repo();
  const w = world({ approve: false });
  const said = (await run(w, `use source code ${dir}`))!;
  assert.deepEqual(w.log, ["approve"]);
  assert.equal(w.asked.length, 1);
  const card = w.asked[0]!.text;
  assert.match(card, /Read the code of Weather desk in /);
  assert.ok(card.includes(dir), "names the folder");
  assert.match(card, /\b[12] files\b|\b[12] file\b/);
  assert.match(card, /after skipping build and library folders/);
  assert.match(card, /only reads files; it runs nothing from the code, never opens \.env or key files/);
  assert.match(card, /tests each skill against the running app/);
  assert.match(said, /did not approve/i);
  assert.match(said, /nothing was (read|saved)/i);
  assert.equal(w.store.skills.size, 0);
});

test("a decline that arrives as E_DENIED is the same plain line", async () => {
  const w = world({ approve: "throw" });
  assert.match((await run(w, `use source code ${repo()}`))!, /did not approve/i);
  assert.deepEqual(w.log, ["approve"]);
});

test("after yes: the live app is looked at, the facts come from the folder, .env is never read, progress lines appear", async () => {
  const w = world();
  const said = (await run(w, `use source code ${repo()}`))!;
  assert.deepEqual(w.log, ["approve", "target:p1", "draft"]);
  assert.deepEqual(w.facts[0]!.tools.sort(), ["clear_cache", "get_forecast"]);
  assert.deepEqual(w.facts[0]!.envKeys, ["RADAR_API_KEY"], "names only");
  assert.ok(!w.facts[0]!.text.includes(CANARY), "the .env value is nowhere");
  assert.ok(w.said.some((l) => /Reading the code/.test(l)));
  assert.match(w.said.join("\n"), /Found 2 app commands/);
  assert.match(said, /From the code: 2 skills work, 2 failed, 1 changes something/);
  assert.equal(w.store.skills.size, 0, "nothing is saved until Save");
});

test("/stop while it works: a plain line, no review card, nothing saved", async () => {
  const ac = new AbortController();
  const w = world({ draft: async () => (ac.abort(), sample()) });
  const said = (await run(w, `use source code ${repo()}`, { signal: ac.signal }))!;
  assert.match(said, /stopped/i);
  assert.equal(w.deps.reviews.messages().length, 0);
  assert.equal(w.store.skills.size, 0);
});

test("a repo with nothing for this app, and a draft that throws: plain lines, no card", async () => {
  const none = world({ draft: draftOf([]) });
  assert.match((await run(none, `use source code ${repo()}`))!, /did not find anything|nothing in that code/i);
  assert.equal(none.deps.reviews.messages().length, 0);
  const bad = world({ draft: async () => Promise.reject(new Error("the app went away")) });
  const said = (await run(bad, `use source code ${repo()}`))!;
  assert.match(said, /could not finish reading.*the app went away.*Nothing was saved/s);
  assert.equal(bad.deps.reviews.messages().length, 0);
});

// ---- review card rows ------------------------------------------------------------------------------------------------------------

test("review card: one row per skill in plain words, why-dropped rows, ready ticks", async () => {
  const w = world();
  await run(w, `use source code ${repo()}`);
  const [msg] = w.deps.reviews.messages();
  assert.ok(msg);
  assert.equal(msg!.role, "agent");
  assert.match(msg!.text, /From the code: 2 skills work, 2 failed, 1 changes something \(it will ask you every run\)/);
  assert.match(msg!.text, /Keep or Drop each one, then press Save/);
  const r = msg!.review;
  assert.equal(r.state, "open");
  assert.equal(r.app.name, "Weather desk");
  assert.deepEqual(
    r.ops.map((o) => [o.title, o.verify.state, o.choice]),
    [
      ["Get the forecast", "works", "keep"],
      ["List the cities", "works", "keep"],
      // R142: what was not tried, or failed, starts as Drop
      ["Clear the cache", "unchecked", "drop"],
      ["Look at the radar", "failed", "drop"],
      ["Old look-up", "failed", "drop"],
    ],
  );
  assert.equal(r.ops[3]!.verify.detail, "needs the app's radar key");
  assert.equal(r.ops[2]!.verify.detail, "changes something: it asks you before every run");
  // the why-dropped rows, one line each, no file path or id
  assert.deepEqual(r.refused, [{ title: "get_satellite", reason: "the running app does not offer it on its command list, so I cannot run or test it" }]);
  assert.match(msg!.text, /Left out \(1\):\n\s+get_satellite - the running app does not offer it/);
  assert.ok(!/p1|chat-1|sr1|command:/.test(msg!.text), "no pane, session or row ids in the words");
});

test("review card: Keep / Drop / Rename work like the ops review; the owner may still keep a failed command (R142)", async () => {
  const w = world();
  await run(w, `use source code ${repo()}`);
  const R = w.deps.reviews;
  assert.equal(R.decide("sr1", "command:Old look-up", { action: "keep" }).ops[4]!.choice, "keep");
  assert.equal(R.decide("sr1", "command:Old look-up", { action: "drop" }).ops[4]!.choice, "drop");
  assert.equal(R.decide("sr1", "command:List the cities", { action: "drop" }).ops[1]!.choice, "drop");
  assert.equal(R.decide("sr1", "command:List the cities", { action: "keep" }).ops[1]!.choice, "keep");
  const renamed = R.decide("sr1", "command:Get the forecast", { action: "rename", name: "  Weather   for the week " });
  assert.equal(renamed.ops[0]!.title, "Weather for the week");
  assert.throws(() => R.decide("sr1", "command:Get the forecast", { action: "rename", name: "   " }), /Type the new name first/);
  assert.throws(() => R.decide("sr1", "command:Get the forecast", { action: "rename", name: "x".repeat(81) }), /too long/);
  assert.throws(() => R.decide("sr1", "command:nope", { action: "keep" }), /not on the card/);
  assert.throws(() => R.decide("sr1", "command:Get the forecast", { action: "wiggle" }), /keep, drop or rename/);
  assert.throws(() => R.decide("nope", "x", { action: "keep" }), /not here any more/);
});

// ---- saved skills are shared -----------------------------------------------------------------------------------------------------

test("Save: this machine first (made by 'source', with its test evidence), then sharing, and the owner is told", async () => {
  const w = world();
  await run(w, `use source code ${repo()}`);
  const R = w.deps.reviews;
  R.decide("sr1", "command:List the cities", { action: "drop" });
  R.decide("sr1", "command:Clear the cache", { action: "keep" }); // untried: starts as Drop (R142), kept by the owner
  R.decide("sr1", "command:Get the forecast", { action: "rename", name: "Weather for the week" });
  const done = await R.save("sr1");
  assert.equal(done.state, "saved");
  const names = [...w.store.skills].map(([id, text]) => parseSkillText({ id, text })!.data).map((d) => d.name).sort();
  assert.deepEqual(names, ["Clear the cache", "Weather for the week"]);
  for (const [id, text] of w.store.skills) {
    const d = parseSkillText({ id, text })!.data;
    assert.equal(d.made_by, "source");
    assert.equal(d.made_on, "Test Rig");
    assert.ok(d.uid, "has the uid that sharing keys on");
    assert.ok([...w.store.files.keys()].some((k) => k.startsWith(`${id}/references/test-`)), "test evidence is kept with the skill");
  }
  assert.equal(w.shared, 1, "sharing is asked once, after the skills are on this machine");
  assert.equal(done.saved?.kept, 2);
  assert.match(done.saved!.message, /Saved 2 new skills/);
  assert.match(done.saved!.message, /go to every machine|sent to 2 other machines/i);
  // the same card, saved again: nothing new is written and nothing is shared twice
  const writes = w.store.skills.size;
  await R.save("sr1");
  assert.equal(w.store.skills.size, writes);
  assert.equal(w.shared, 1);
  assert.match(R.messages()[0]!.text, /^Saved 2 skills for Weather desk/);
});

test("Save says plainly when this is the only machine, or sharing is not on here", async () => {
  const alone = world({ share: { machines: 0 } });
  await run(alone, `use source code ${repo()}`);
  assert.match((await alone.deps.reviews.save("sr1")).saved!.message, /only machine/i);
  const off = world({ share: false });
  await run(off, `use source code ${repo()}`);
  const msg = (await off.deps.reviews.save("sr1")).saved!.message;
  assert.match(msg, /not switched on here/i);
  assert.ok(!/every machine/.test(msg), "no claim that was not made true");
});

test("a failing share does not undo the save, and is said", async () => {
  const w = world();
  w.deps.reviews = createSourceReviews({ newId: () => "sr1", share: async () => Promise.reject(new Error("overlord away")) });
  await run(w, `use source code ${repo()}`);
  const done = await w.deps.reviews.save("sr1");
  assert.equal(done.state, "saved");
  assert.equal(w.store.skills.size, 2, "the two that worked (R142: the untried and failed ones start as Drop)");
  assert.match(done.saved!.message, /could not tell the other machines yet.*next sharing round/i);
});

test("Save with nothing kept is refused; Close saves nothing and shares nothing", async () => {
  const w = world();
  await run(w, `use source code ${repo()}`);
  const R = w.deps.reviews;
  for (const id of ["Get the forecast", "List the cities", "Clear the cache"]) R.decide("sr1", `command:${id}`, { action: "drop" });
  await assert.rejects(() => R.save("sr1"), /Keep on at least one first/);
  assert.equal(R.close("sr1").state, "closed");
  assert.equal(w.store.skills.size, 0);
  assert.equal(w.shared, 0);
  assert.match(R.messages()[0]!.text, /^Nothing was saved for Weather desk/);
  await assert.rejects(() => R.save("sr1"), /closed/);
});

test("Save words for a machine whose main machine collects, and for sharing switched off", async () => {
  const later = world({ share: { machines: 0, later: true } as never });
  await run(later, `use source code ${repo()}`);
  assert.match((await later.deps.reviews.save("sr1")).saved!.message, /main machine collects them within a minute/);
  const off = world({ share: { machines: 0, off: true } as never });
  await run(off, `use source code ${repo()}`);
  assert.match((await off.deps.reviews.save("sr1")).saved!.message, /not switched on here/);
});

test("R142: the card starts failed and untried commands as Drop even when the draft keeps every command (make.ts SRC-5)", async () => {
  const w = world({ draft: draftOf([row("Get the forecast", "works", { keep: true }), row("Old look-up", "failed", { keep: true }), row("Look at the radar", "needs_key", { keep: true }), row("Clear the cache", "asks", { keep: true }), row("List the cities", "unchecked", { keep: true })]) });
  await run(w, `use source code ${repo()}`);
  const r = w.deps.reviews.messages()[0]!.review;
  assert.deepEqual(
    r.ops.map((o) => [o.title, o.choice]),
    [
      ["Get the forecast", "keep"],
      ["Old look-up", "drop"],
      ["Look at the radar", "drop"],
      ["Clear the cache", "drop"],
      ["List the cities", "drop"],
    ],
  );
  // Save keeps only what worked; the owner's Keep on a failed one saves it too
  const R = w.deps.reviews;
  R.decide(r.id, "command:Old look-up", { action: "keep" });
  await R.save(r.id);
  const names = [...w.store.skills].map(([id, text]) => parseSkillText({ id, text })!.data.name).sort();
  assert.deepEqual(names, ["Get the forecast", "Old look-up"]);
});
