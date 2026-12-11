import { test } from "node:test";
import assert from "node:assert/strict";
import type { LedgerEvent } from "@trellis/aux-sdk";
import {
  FLEET_BY,
  SHARE_CHECKED_KIND,
  SHARE_JOB,
  fleetLessonEvent,
  fleetProposer,
  keepHereEvent,
  privateTerms,
  proposeFleetMemory,
  setFleetProposer,
  shareCheck,
  shareHash,
  shareMarkOf,
  sharedSkillOk,
  withShareMark,
} from "./propose.ts";
import { Projector, fleetShareOf, shareInput } from "./projection.ts";
import { redactForFleet } from "./redact.ts";
import { remember } from "./remember.ts";
import { fixture, NOW, type Fixture } from "./testdata/helpers.ts";

test("append before send; item is scope fleet; text redacted", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  const src = ledger.userMsg("lesson", { agent_id: "a1" });
  const order: string[] = [];
  const sent: any[] = [];
  const appended: any[] = [];
  const deps = {
    remember: (i: any) => remember(db, i, { append: ledger.append, now: () => NOW }),
    send: (m: any) => { order.push("send"); sent.push(m); },
    redact: (x: string) => redactForFleet(x),
    append: async (evs: any[]) => { order.push("append"); appended.push(...evs); return evs.map((_e, i) => ({ seq: 900 + i, event_id: `e${i}`, hash: "h", ts: new Date(NOW).toISOString() })) as any; },
  };
  const { proposal_id } = await proposeFleetMemory(deps, {
    text: "deploy needs password=hunter2hunter2 never", agent_id: "a1", source_event_ids: [src.event_id],
  });
  assert.deepEqual(order, ["append", "send"]);
  assert.equal(appended[0].kind, "memory_proposed");
  assert.equal(sent[0].kind, "memory.propose");
  assert.equal(sent[0].payload.proposal_id, proposal_id);
  assert.ok(!sent[0].payload.text.includes("hunter2"));
  const row = db.stmt("SELECT scope FROM memory_items WHERE item_id = ?").get(sent[0].payload.item_id) as { scope: string };
  assert.equal(row.scope, "fleet");
});

test("secret items are not proposed", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  let calls = 0;
  const deps = {
    remember: async () => { calls++; return { item_id: "x", event_id: "y" }; },
    send: () => { calls++; }, redact: (x: string) => redactForFleet(x), append: async () => { calls++; return []; },
  };
  await assert.rejects(proposeFleetMemory(deps, { text: "x", agent_id: "a1", sensitivity: "secret", source_event_ids: ["e"] }));
  assert.equal(calls, 0);
  void db; void ledger;
});

// ---- v1.1.2 M12 fleet sharing (research/v1.1-memory-skills/06-v1.1.2-design.md decision 5) ----------------------------

const OWNER_FACT = "The owner's name is Cheng Ngom";
const CLEAN = "Lesson: run the tests before a deploy";
const NAMES_OWNER = "Lesson: ask Cheng before a deploy on Friday";
const HAS_KEY = "Lesson: use token sk-abc123def456ghi789jkl0 for the release";
const HAS_GHP = "Lesson: the CI token is ghp_abcdefghijklmnopqrstuvwxyz0123456789";
const HAS_PATH = "Lesson: the build output lives in /home/ngom/projects/x";

async function plant(f: Fixture, text: string, extra: { subject?: string; kind?: string; scope?: "node" | "fleet"; sensitivity?: "internal" | "secret" } = {}): Promise<string> {
  const src = f.ledger.userMsg("remember this", { agent_id: "a1" });
  const r = await remember(
    f.db,
    { text, agent_id: "a1", scope: extra.scope ?? "node", source_event_ids: [src.event_id], ...(extra.subject ? { subject: extra.subject, kind: extra.kind } : {}), ...(extra.sensitivity ? { sensitivity: extra.sensitivity } : {}) },
    { append: f.ledger.append, now: () => NOW },
  );
  return r.item_id;
}

test("M12 KEY: a node-scope owner fact's name, a key, and a path keep a lesson on this machine; a clean lesson passes", async (t) => {
  const f = await fixture(t, { vectors: false });
  await plant(f, OWNER_FACT, { subject: "owner", kind: "name" });
  const ids = {
    clean: await plant(f, CLEAN),
    owner: await plant(f, NAMES_OWNER),
    key: await plant(f, HAS_KEY),
    path: await plant(f, HAS_PATH),
  };
  const input = shareInput(f.db);
  // the owner's name is a private term; the subject word and common words are not
  assert.ok(input.private.includes("cheng"), JSON.stringify(input.private));
  assert.ok(input.private.includes("ngom"), JSON.stringify(input.private));
  assert.ok(!input.private.includes("owner") && !input.private.includes("the") && !input.private.includes("name"), JSON.stringify(input.private));
  // privateTerms straight from the facts gives the same terms
  assert.deepEqual(privateTerms([{ subject: "owner", kind: "name", text: OWNER_FACT }]), input.private);
  // the four lessons are offered (the owner fact is not a lesson), at revision 1
  assert.deepEqual(input.lessons.map((l) => l.item_id).sort(), Object.values(ids).sort());
  assert.ok(input.lessons.every((l) => l.revision === 1), JSON.stringify(input.lessons));

  const verdict = (text: string) => shareCheck({ kind: "lesson", text }, { privateTerms: input.private });
  assert.deepEqual(verdict(CLEAN), { ok: true });
  const owner = verdict(NAMES_OWNER);
  assert.equal(owner.ok, false);
  assert.ok(!owner.ok && !/cheng/i.test(owner.reason), "the reason never quotes the private term");
  assert.equal(verdict(HAS_KEY).ok, false);
  assert.equal(verdict(HAS_GHP).ok, false);
  const p = verdict(HAS_PATH);
  assert.ok(!p.ok && /path/.test(p.reason), JSON.stringify(p));
  // case does not matter; a word that only contains the term is not the term
  assert.equal(verdict("Lesson: CHENG reviews the deploy").ok, false);
  assert.equal(verdict("Lesson: chengdu servers are slow at night").ok, true);
  // only lessons and skills; never secret; never empty; never an account
  assert.equal(shareCheck({ kind: "fact", text: CLEAN }).ok, false);
  assert.equal(shareCheck({ kind: "lesson", text: CLEAN, sensitivity: "secret" }).ok, false);
  assert.equal(shareCheck({ kind: "lesson", text: "   " }).ok, false);
  assert.equal(shareCheck({ kind: "lesson", text: "Lesson: mail ops@example.com first" }).ok, false);
  assert.equal(shareCheck({ kind: "lesson", text: "Lesson: ping @cheng-bot first" }).ok, false);

  // only the clean lesson is ever proposed (the order aux-node background.ts follows)
  const sent: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  for (const l of input.lessons) {
    if (!shareCheck({ kind: "lesson", text: l.text, sensitivity: l.sensitivity }, { privateTerms: input.private }).ok) continue;
    await proposeFleetMemory(
      { send: (m) => void sent.push(m), redact: (x) => redactForFleet(x), append: f.ledger.append },
      { item_id: l.item_id, text: l.text, agent_id: "a1", source_event_ids: [], from_node: "n-1", revision: l.revision },
    );
  }
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.payload.item_id, ids.clean);
  const wire = JSON.stringify(sent);
  for (const bad of ["Cheng", "Ngom", "sk-abc", "/home/"]) assert.ok(!wire.includes(bad), `${bad} never leaves: ${wire}`);
});

test("M12: proposeFleetMemory with item_id makes no new item: memory_proposed then send, both with from_node and revision", async (t) => {
  const f = await fixture(t, { vectors: false });
  const itemId = await plant(f, CLEAN);
  const order: string[] = [];
  const sent: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const appended: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  let remembered = 0;
  const deps = {
    remember: async () => {
      remembered++;
      return { item_id: "new", event_id: "e" };
    },
    send: (m: { kind: string; payload: Record<string, unknown> }) => {
      order.push("send");
      sent.push(m);
    },
    redact: (x: string) => redactForFleet(x),
    append: async (evs: unknown[]) => {
      order.push("append");
      appended.push(...(evs as typeof appended));
      return f.ledger.append(evs as never);
    },
  };
  const before = (f.db.stmt("SELECT COUNT(*) AS n FROM memory_items").get() as { n: number }).n;
  const r = await proposeFleetMemory(deps, { item_id: itemId, text: CLEAN, agent_id: "a1", source_event_ids: [], from_node: "n-1", revision: 2 });
  assert.equal(r.item_id, itemId);
  assert.equal(remembered, 0, "no remember call");
  assert.deepEqual(order, ["append", "send"]);
  assert.equal(appended.length, 1);
  assert.equal(appended[0]!.kind, "memory_proposed");
  for (const payload of [appended[0]!.payload, sent[0]!.payload]) {
    assert.equal(payload.item_id, itemId);
    assert.equal(payload.from_node, "n-1");
    assert.equal(payload.revision, 2);
    assert.equal(payload.proposal_id, r.proposal_id);
  }
  assert.equal(sent[0]!.kind, "memory.propose");
  assert.equal(sent[0]!.payload.scope, "fleet");
  // no remember and no remember dep: still fine with item_id; a new text without remember is refused
  await proposeFleetMemory({ send: () => undefined, redact: deps.redact, append: async () => [] }, { item_id: itemId, text: CLEAN, agent_id: "a1", source_event_ids: [] });
  await assert.rejects(proposeFleetMemory({ send: () => undefined, redact: deps.redact, append: async () => [] }, { text: CLEAN, agent_id: "a1", source_event_ids: [] }));
  await new Projector({ db: f.db, read: f.ledger.read }).sync();
  assert.equal((f.db.stmt("SELECT COUNT(*) AS n FROM memory_items").get() as { n: number }).n, before, "no new item");
});

test("M12: setFleetProposer / fleetProposer registry", () => {
  const prev = fleetProposer();
  try {
    const fn = () => undefined;
    setFleetProposer(fn);
    assert.equal(fleetProposer(), fn);
    setFleetProposer(null);
    assert.equal(fleetProposer(), null);
  } finally {
    setFleetProposer(prev);
  }
  assert.equal(SHARE_JOB, "share");
  assert.equal(SHARE_CHECKED_KIND, "memory_share_checked");
  assert.equal(FLEET_BY, "fleet");
});

test("M12: fleetLessonEvent shapes one memory_write add (scope fleet, fleet_version, revision, from_node); refuses a key or a non-lesson", () => {
  const ev = fleetLessonEvent({ item_id: "L-1", version: 3, kind: "lesson", text: CLEAN, source_node: "n-2" });
  assert.ok(ev);
  assert.equal(ev.kind, "memory_write");
  const p = ev.payload as Record<string, unknown>;
  assert.equal(p.item_id, "L-1");
  assert.equal(p.op, "add");
  assert.equal(p.scope, "fleet");
  assert.equal(p.text, CLEAN);
  assert.equal(p.fleet_version, 3);
  assert.equal(p.revision, 3, "no revision given: the fleet version");
  assert.equal(p.from_node, "n-2");
  assert.equal(p.by, "fleet");
  assert.equal(p.subject, "lesson");
  assert.match(String(p.kind), /^fleet:l-1$/);
  // from_node wins over source_node; an explicit revision is kept
  const p2 = fleetLessonEvent({ item_id: "L-1", version: 4, kind: "lesson", text: CLEAN, from_node: "n-3", source_node: "n-2", revision: 7 })!.payload as Record<string, unknown>;
  assert.equal(p2.from_node, "n-3");
  assert.equal(p2.revision, 7);
  // refused
  assert.equal(fleetLessonEvent({ item_id: "L-1", version: 3, kind: "lesson", text: HAS_KEY }), null, "a key");
  assert.equal(fleetLessonEvent({ item_id: "L-1", version: 3, kind: "skill", text: CLEAN }), null, "not a lesson");
  assert.equal(fleetLessonEvent({ item_id: "L-1", version: 3, kind: "lesson", text: "  " }), null, "no text");
  assert.equal(fleetLessonEvent({ item_id: "", version: 3, kind: "lesson", text: CLEAN }), null, "no item id");
  assert.equal(fleetLessonEvent({ item_id: "L-1", version: 0, kind: "lesson", text: CLEAN }), null, "no version");
  assert.equal(fleetLessonEvent(null), null);
  // keep here
  const k = keepHereEvent("L-9", "a1");
  assert.equal(k.kind, "memory_write");
  assert.deepEqual(k.payload, { item_id: "L-9", op: "update", scope: "node", keep_here: true, by: "owner" });
});

const SKILL = [
  "---",
  "name: release-check",
  'description: "Check the build before a release"',
  "version: 1.0.0",
  "metadata:",
  "  created_by: workflow",
  "---",
  "1. Run the tests",
  "2. Build the release",
  "",
].join("\n");

test("M12: the share mark round trip: marked -> ok; a body edit -> not ok; a version line change -> still ok; candidate -> not ok", () => {
  assert.equal(shareMarkOf(SKILL), null);
  assert.equal(sharedSkillOk(SKILL), false, "no mark: never shared");
  const marked = withShareMark(SKILL, shareHash(SKILL))!;
  assert.ok(marked);
  assert.match(marked, /\nmetadata:\n {2}fleet_share: [0-9a-f]{32}\n {2}created_by: workflow\n---\n/);
  assert.equal(shareMarkOf(marked), shareHash(SKILL));
  assert.equal(shareHash(marked), shareHash(SKILL), "the mark line is not part of the hash");
  assert.equal(sharedSkillOk(marked), true);
  // removing the mark gives the text back
  assert.equal(withShareMark(marked, null), SKILL);
  // a later edit of the body: the mark no longer matches
  assert.equal(sharedSkillOk(marked.replace("2. Build the release", "2. Push the release")), false);
  // a version bump alone (skills patch does it when the mark is written) changes nothing that is shared
  assert.equal(sharedSkillOk(marked.replace("version: 1.0.0", "version: 1.0.1")), true);
  // a candidate is never shared, even with a matching mark
  const cand = SKILL.replace("  created_by: workflow", "  created_by: workflow\n  candidate: true");
  const candMarked = withShareMark(cand, shareHash(cand))!;
  assert.equal(shareMarkOf(candMarked), shareHash(candMarked));
  assert.equal(sharedSkillOk(candMarked), false);
  // not a workflow skill
  const owner = SKILL.replace("created_by: workflow", "created_by: owner");
  assert.equal(sharedSkillOk(withShareMark(owner, shareHash(owner))!), false);
  // no front matter: no place for the mark
  assert.equal(withShareMark("just text\n", "0".repeat(32)), null);
  // no metadata block: one is added
  const bare = ["---", "name: x-skill", "description: d", "---", "body", ""].join("\n");
  const bareMarked = withShareMark(bare, shareHash(bare))!;
  assert.match(bareMarked, /\nmetadata:\n {2}fleet_share: [0-9a-f]{32}\n---\n/);
  assert.equal(shareMarkOf(bareMarked), shareHash(bare));
});

test("M12 projection: shareInput, memory_proposed -> shared + scope fleet, share_checked, fleet adoption once per version, keep here", async (t) => {
  const f = await fixture(t, { vectors: false });
  const p = new Projector({ db: f.db, read: f.ledger.read });
  const lesson = await plant(f, CLEAN);
  const other = await plant(f, "Lesson: write the release notes first");
  const viaFact = await plant(f, "Always check the queue before a restart", { subject: "lesson", kind: "queue" });
  await plant(f, "Lesson: a secret one", { sensitivity: "secret" });
  await plant(f, "The owner likes tea"); // not a lesson
  const listed = () => shareInput(f.db).lessons.map((l) => l.item_id).sort();
  assert.deepEqual(listed(), [lesson, other, viaFact].sort());
  const first = shareInput(f.db).lessons.find((l) => l.item_id === lesson)!;
  assert.equal(first.revision, 1);
  assert.equal(first.scope, "node");
  assert.deepEqual(shareInput(f.db).private, [], "the lesson fact's subject is not a private term");

  // shared at revision 1
  f.ledger.push({ kind: "memory_proposed", agent_id: "a1", payload: { proposal_id: "p-1", item_id: lesson, text: CLEAN, sensitivity: "internal", source_event_ids: [], from_node: "n-1", revision: 1 } });
  await p.sync();
  const row = fleetShareOf(f.db, lesson)!;
  assert.equal(row.state, "shared");
  assert.equal(row.revision, 1);
  assert.equal(row.from_node, "n-1");
  assert.equal(row.proposal_id, "p-1");
  assert.equal((f.db.stmt("SELECT scope FROM memory_items WHERE item_id = ?").get(lesson) as { scope: string }).scope, "fleet");
  assert.ok(!listed().includes(lesson), "not offered again at the same revision");
  // a proposal without a revision (spec 011's new fleet copy) changes nothing here
  f.ledger.push({ kind: "memory_proposed", agent_id: "a1", payload: { proposal_id: "p-0", item_id: other, text: "x" } });
  await p.sync();
  assert.equal(fleetShareOf(f.db, other), undefined);

  // a later write of the shared lesson: offered again at its new revision
  f.ledger.push({ kind: "memory_write", agent_id: "a1", payload: { item_id: lesson, op: "update", text: "Lesson: run all the tests before a deploy" } });
  await p.sync();
  const again = shareInput(f.db).lessons.find((l) => l.item_id === lesson);
  assert.equal(again?.revision, 2);

  // the check kept one here (node); a send that failed (retry) drops the shared row
  f.ledger.push({ kind: SHARE_CHECKED_KIND, agent_id: "a1", payload: { item_id: other, revision: 1, verdict: "node", reason: "it names a path on this machine" } });
  f.ledger.push({ kind: SHARE_CHECKED_KIND, agent_id: "a1", payload: { item_id: lesson, revision: 2, verdict: "retry" } });
  await p.sync();
  assert.equal(fleetShareOf(f.db, other)?.state, "node");
  assert.ok(!listed().includes(other));
  assert.equal(fleetShareOf(f.db, lesson), undefined, "retry: offered again next time");
  assert.ok(listed().includes(lesson));

  // a minion adopts a fleet lesson: twice the same version -> one row, fleet_version set, never offered back
  const adopt = fleetLessonEvent({ item_id: "F-1", version: 3, kind: "lesson", text: "Lesson: restart the queue worker after a deploy", source_node: "n-2" })!;
  const push = (e: typeof adopt): LedgerEvent => f.ledger.push({ kind: e.kind, agent_id: null as never, sensitivity: e.sensitivity, payload: e.payload as Record<string, unknown> });
  push(adopt);
  await p.sync();
  push(adopt);
  await p.sync();
  const rows = f.db.stmt("SELECT item_id, scope, fleet_version, text, event_ids FROM memory_items WHERE item_id = 'F-1'").all() as Array<{ scope: string; fleet_version: number; event_ids: string }>;
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.scope, "fleet");
  assert.equal(rows[0]!.fleet_version, 3);
  assert.equal((JSON.parse(rows[0]!.event_ids) as string[]).length, 1, "the second event with the same version changed nothing");
  // an older version changes nothing; a newer one is adopted
  push(fleetLessonEvent({ item_id: "F-1", version: 2, kind: "lesson", text: "Lesson: old text", source_node: "n-2" })!);
  await p.sync();
  assert.equal((f.db.stmt("SELECT text FROM memory_items WHERE item_id = 'F-1'").get() as { text: string }).text, "Lesson: restart the queue worker after a deploy");
  push(fleetLessonEvent({ item_id: "F-1", version: 4, kind: "lesson", text: "Lesson: restart the queue worker after each deploy", source_node: "n-2" })!);
  await p.sync();
  const newer = f.db.stmt("SELECT text, fleet_version FROM memory_items WHERE item_id = 'F-1'").get() as { text: string; fleet_version: number };
  assert.equal(newer.fleet_version, 4);
  assert.equal(newer.text, "Lesson: restart the queue worker after each deploy");
  assert.ok(!listed().includes("F-1"), "an adopted fleet lesson is never offered back");

  // keep here: kept_here, never offered again (even after another write)
  const k = keepHereEvent(viaFact, "a1");
  f.ledger.push({ kind: k.kind, agent_id: "a1", sensitivity: k.sensitivity, payload: k.payload as Record<string, unknown> });
  await p.sync();
  assert.equal(fleetShareOf(f.db, viaFact)?.state, "kept_here");
  assert.equal((f.db.stmt("SELECT scope FROM memory_items WHERE item_id = ?").get(viaFact) as { scope: string }).scope, "node");
  assert.ok(!listed().includes(viaFact));
  f.ledger.push({ kind: "memory_write", agent_id: "a1", payload: { item_id: viaFact, op: "update", text: "Always check the queue twice before a restart" } });
  await p.sync();
  assert.ok(!listed().includes(viaFact));

  // rebuild from the ledger gives the same share rows
  const all = () => f.db.db.prepare("SELECT item_id, state, revision FROM fleet_share ORDER BY item_id").all().map((r) => ({ ...r }));
  const before = all();
  await p.rebuild();
  assert.deepEqual(all(), before);
});
