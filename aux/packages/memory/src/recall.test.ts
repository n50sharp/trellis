import { test } from "node:test";
import assert from "node:assert/strict";
import { CoreError } from "@trellis/aux-sdk";
import { HashEmbedder } from "./embed.ts";
import { Projector } from "./projection.ts";
import { cutToTokens, historyExpand, historyGrep, historySearch, listItems, recall, RECALL_WEIGHTS } from "./recall.ts";
import { remember } from "./remember.ts";
import { fixture, NOW, type FakeLedger } from "./testdata/helpers.ts";
import type { NodeDb } from "./db.ts";
import { estimateTokens } from "./text.ts";

const FACTS = [
  "Our organisation colour scheme is teal",
  "Deploys run from the main branch only",
  "The NAS is in rack two",
  "Use pnpm for the aux workspace",
  "Weekly report goes out on Mondays",
  "Build failed with error E_ZX4471 on the arm64 runner",
];

async function seedFacts(db: NodeDb, ledger: FakeLedger, agent = "a1"): Promise<Map<string, string>> {
  const src = ledger.userMsg("remember these", { agent_id: agent });
  const ids = new Map<string, string>();
  for (const text of FACTS) {
    const r = await remember(db, { text, agent_id: agent, source_event_ids: [src.event_id] }, { append: ledger.append, now: () => NOW - 3_600_000 });
    ids.set(text, r.item_id);
  }
  return ids;
}

test("recall ranks a paraphrase first via HashEmbedder vectors (keyword search alone finds nothing)", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: true });
  db.embeddings.setEmbedder(new HashEmbedder());
  await db.embeddings.whenIdle();
  const ids = await seedFacts(db, ledger);
  const q = { text: "organization color", agent_id: "a1", k: 3, now: NOW };

  // keyword path alone: porter stems differ (organis/organ, colour/color), no identifiers
  const kw = await fixture(t, { vectors: false });
  await seedFacts(kw.db, kw.ledger);
  assert.deepEqual(await recall(kw.db, q), []);

  const hits = await recall(db, q);
  assert.equal(hits[0]?.ref, ids.get("Our organisation colour scheme is teal"));
  assert.equal(hits[0]?.provider, "builtin");
  assert.equal(hits[0]?.source, "item");
});

test("recall finds an exact identifier fragment via the trigram table", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  const ids = await seedFacts(db, ledger);
  for (const text of ["4471", "ZX4471", "E_ZX4471"]) {
    const hits = await recall(db, { text, agent_id: "a1", k: 3, now: NOW });
    assert.equal(hits[0]?.ref, ids.get(FACTS[5]!), `query ${text}`);
  }
  // porter alone does not match a part of a token: "4471" only matches through trigram
  const porter = db.db
    .prepare("SELECT COUNT(*) AS n FROM fts_chunks WHERE fts_chunks MATCH ?")
    .get('"4471"') as { n: number };
  assert.equal(porter.n, 0);
});

test("keyword-only mode works with vectors off and results carry provenance", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  const ids = await seedFacts(db, ledger);
  const hits = await recall(db, { text: "which rack is the NAS in", agent_id: "a1", k: 2, now: NOW });
  assert.equal(hits[0]?.ref, ids.get("The NAS is in rack two"));
  const h = hits[0]!;
  assert.equal(h.scope, "node");
  assert.equal(h.sensitivity, "internal");
  assert.equal(h.valid_to, null);
  assert.equal(h.source_event_ids.length, 1);
  assert.equal(h.tokens, estimateTokens(h.text));
  assert.ok(h.score > 0 && h.score <= RECALL_WEIGHTS.rel + RECALL_WEIGHTS.rec + RECALL_WEIGHTS.imp + RECALL_WEIGHTS.scope);
});

test("supersede closes the old item (valid_to set, row kept); recall returns only the new one", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: true });
  db.embeddings.setEmbedder(new HashEmbedder());
  const src = ledger.userMsg("the port changed");
  const deps = { append: ledger.append, now: () => NOW - 60_000 };
  const old = await remember(db, { text: "The API listens on port 8080", agent_id: "a1", source_event_ids: [src.event_id] }, deps);
  const neu = await remember(
    db,
    { text: "The API listens on port 9090", agent_id: "a1", source_event_ids: [src.event_id], supersedes: old.item_id },
    { append: ledger.append, now: () => NOW - 30_000 },
  );
  assert.equal(neu.closed, old.item_id);
  const ops = ledger.events.filter((e) => e.kind === "memory_write").map((e) => (e.payload as { op: string; item_id: string }));
  assert.deepEqual(ops.map((o) => [o.op, o.item_id]), [["add", old.item_id], ["add", neu.item_id], ["close", old.item_id]]);

  const hits = await recall(db, { text: "API port", agent_id: "a1", k: 5, now: NOW });
  assert.deepEqual(hits.map((h) => h.ref), [neu.item_id]);
  const withClosed = await recall(db, { text: "API port", agent_id: "a1", k: 5, now: NOW, include_closed: true });
  assert.deepEqual(new Set(withClosed.map((h) => h.ref)), new Set([neu.item_id, old.item_id]));
  const closed = withClosed.find((h) => h.ref === old.item_id)!;
  assert.equal(closed.valid_to, new Date(NOW - 30_000).toISOString());

  const listed = await listItems(db, { agent_id: "a1", include_closed: true, now: NOW });
  assert.equal(listed.length, 2);
  assert.equal(listed.find((i) => i.item_id === neu.item_id)?.supersedes, old.item_id);
  assert.ok(listed.every((i) => i.source_event_ids.length > 0 && i.provider === "builtin"));
  assert.equal((await listItems(db, { agent_id: "a1", now: NOW })).length, 1);
  assert.deepEqual((await listItems(db, { agent_id: "a1", query: "port", now: NOW })).map((i) => i.item_id), [neu.item_id]);
});

test("secret items are returned only to their own agent", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: true });
  db.embeddings.setEmbedder(new HashEmbedder());
  const src = ledger.userMsg("x", { agent_id: "a1" });
  const s = await remember(
    db,
    { text: "Staging unseal phrase is orange-falcon-42", agent_id: "a1", sensitivity: "secret", source_event_ids: [src.event_id] },
    { append: ledger.append },
  );
  const pub = await remember(db, { text: "Staging unseal happens on Mondays", agent_id: "a1", source_event_ids: [src.event_id] }, { append: ledger.append });
  const mine = await recall(db, { text: "staging unseal orange-falcon-42", agent_id: "a1", k: 5 });
  assert.deepEqual(new Set(mine.map((h) => h.ref)), new Set([s.item_id, pub.item_id]));
  const theirs = await recall(db, { text: "staging unseal orange-falcon-42", agent_id: "a2", k: 5 });
  assert.deepEqual(theirs.map((h) => h.ref), [pub.item_id]);
  assert.deepEqual((await listItems(db, { agent_id: "a2" })).map((i) => i.item_id), [pub.item_id]);
  // agent ids written as principals compare equal
  assert.equal((await recall(db, { text: "orange-falcon-42", agent_id: "agent:a1", k: 5 }))[0]?.ref, s.item_id);
});

test("scopes, since/until, k and max_tokens", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  const src = ledger.userMsg("x");
  const mk = (text: string, extra: Record<string, unknown>) =>
    remember(db, { text, agent_id: "a1", source_event_ids: [src.event_id], ...extra } as never, { append: ledger.append });
  const node = await mk("router firmware note for node", { valid_from: "2026-11-10T00:00:00.000Z" });
  const proj = await mk("router firmware note for project alpha", { scope: "project", project: "alpha", valid_from: "2026-11-15T00:00:00.000Z" });
  const other = await mk("router firmware note for project beta", { scope: "project", project: "beta", valid_from: "2026-11-15T00:00:00.000Z" });
  const q = { text: "router firmware", agent_id: "a1", k: 10, now: NOW };
  assert.equal((await recall(db, q)).length, 3);
  assert.deepEqual((await recall(db, { ...q, scopes: ["node"] })).map((h) => h.ref), [node.item_id]);
  const alpha = await recall(db, { ...q, project: "alpha" });
  assert.deepEqual(new Set(alpha.map((h) => h.ref)), new Set([node.item_id, proj.item_id]));
  assert.ok(!alpha.some((h) => h.ref === other.item_id));
  const boosted = alpha.find((h) => h.ref === proj.item_id)!.score;
  const plain = (await recall(db, q)).find((h) => h.ref === proj.item_id)!.score;
  const W = RECALL_WEIGHTS;
  assert.ok(Math.abs(boosted - plain - W.scope * (1 - W.scope_boost.project)) < 1e-9, "same project gets the full scope boost");
  assert.deepEqual((await recall(db, { ...q, since: "2026-11-12T00:00:00.000Z", scopes: ["node"] })).length, 0);
  assert.deepEqual((await recall(db, { ...q, until: "2026-11-12T00:00:00.000Z" })).map((h) => h.ref), [node.item_id]);
  assert.equal((await recall(db, { ...q, k: 1 })).length, 1);
  const one = estimateTokens("router firmware note for project alpha");
  assert.equal((await recall(db, { ...q, max_tokens: one + 2 })).length, 1);
  assert.deepEqual(cutToTokens([{ tokens: 5 }, { tokens: 5 }, { tokens: 1 }], 9), [{ tokens: 5 }]);
});

test("recall weights: recency and importance break ties between equally relevant items", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  const src = ledger.userMsg("x");
  const mk = (text: string, extra: Record<string, unknown>) =>
    remember(db, { text, agent_id: "a1", source_event_ids: [src.event_id], ...extra } as never, { append: ledger.append });
  const oldOne = await mk("quarterly budget figure", { valid_from: "2026-06-01T00:00:00.000Z" });
  const newOne = await mk("quarterly budget figure!", { valid_from: "2026-11-19T00:00:00.000Z" });
  const hits = await recall(db, { text: "quarterly budget", agent_id: "a1", k: 2, now: NOW });
  assert.deepEqual(hits.map((h) => h.ref), [newOne.item_id, oldOne.item_id]);
  const imp = await mk("quarterly budget figure?", { valid_from: "2026-06-01T00:00:00.000Z", importance: 1 });
  const hits2 = await recall(db, { text: "quarterly budget", agent_id: "a1", k: 3, now: NOW });
  assert.ok(hits2.findIndex((h) => h.ref === imp.item_id) < hits2.findIndex((h) => h.ref === oldOne.item_id));
});

async function historyFixture(t: Parameters<typeof fixture>[0]) {
  const f = await fixture(t, { vectors: false });
  const L = f.ledger;
  L.userMsg("we must keep the invoice total at 1234 euros", { session_id: "h1" });
  L.assistantMsg("noted: invoice total stays 1234", { session_id: "h1" });
  L.userMsg("unrelated chat about lunch", { session_id: "h1" });
  L.userMsg("automation run checked invoice totals", { session_id: "auto1", principal: "cron:billing" });
  L.userMsg("other agent invoice", { session_id: "x1", agent_id: "a2", principal: "agent:a2" });
  const cap = L.push({
    kind: "capsule_created",
    session_id: "h1",
    payload: { capsule_id: "cap-h1", level: "segment", covers: [1, 3], text: "Summary: invoice total fixed at 1234 euros; lunch chat", model: "m", prompt_version: 1 },
  });
  L.userMsg("after compaction: invoice was sent", { session_id: "h1" });
  await new Projector({ db: f.db, read: L.read }).sync();
  return { ...f, cap };
}

test("history.search groups hits by capsule with event ids; human sessions rank above automation ones", async (t) => {
  const { db, ledger } = await historyFixture(t);
  const { groups } = historySearch(db, { query: "invoice total", agent_id: "a1" });
  assert.ok(groups.length >= 3);
  const origins = groups.map((g) => g.origin);
  assert.deepEqual(origins, [...origins].sort((a, b) => (a === "human" ? 0 : 1) - (b === "human" ? 0 : 1)));
  assert.equal(origins.at(-1), "automation");
  const capGroup = groups.find((g) => g.capsule_id === "cap-h1")!;
  assert.ok(capGroup !== undefined);
  assert.equal(capGroup.session_id, "h1");
  const capSeqs = capGroup.hits.map((h) => h.seq).sort((a, b) => a - b);
  // events 1 and 2 are inside the covers range [1, 3]; the capsule's own text is a hit too (seq 6)
  assert.deepEqual(capSeqs, [1, 2, 6]);
  for (const h of capGroup.hits) assert.equal(h.event_id, ledger.events[h.seq - 1]!.event_id);
  const after = groups.find((g) => g.capsule_id === undefined && g.session_id === "h1")!;
  assert.deepEqual(after.hits.map((h) => h.seq), [7]);
  // never another agent's events
  assert.ok(!groups.some((g) => g.session_id === "x1"));
  // session filter and limit
  const only = historySearch(db, { query: "invoice", agent_id: "a1", session_id: "auto1" });
  assert.deepEqual(only.groups.map((g) => g.session_id), ["auto1"]);
  const lim = historySearch(db, { query: "invoice", agent_id: "a1", limit: 2 });
  assert.equal(lim.groups.reduce((n, g) => n + g.hits.length, 0), 2);
});

test("history.grep runs a RegExp over chunk text with a hard limit", async (t) => {
  const { db } = await historyFixture(t);
  const { matches } = historyGrep(db, { pattern: "\\b1234\\b", agent_id: "a1" });
  assert.deepEqual(matches.map((m) => [m.seq, m.kind]), [[1, "user_msg"], [2, "assistant_msg"], [6, "capsule_created"]]);
  assert.equal(matches[0]?.session_id, "h1");
  assert.match(matches[0]!.line, /1234 euros/);
  const kinds = historyGrep(db, { pattern: "invoice", agent_id: "a1", kinds: ["user_msg"], limit: 2 });
  assert.equal(kinds.matches.length, 2);
  assert.equal(kinds.truncated, true);
  assert.ok(kinds.matches.every((m) => m.kind === "user_msg"));
  assert.equal(historyGrep(db, { pattern: "INVOICE", agent_id: "a1", ignore_case: true }).matches.length, 5);
  assert.throws(() => historyGrep(db, { pattern: "(", agent_id: "a1" }), (e: unknown) => e instanceof CoreError && e.code === "E_BAD_REQUEST");
  assert.throws(() => historyGrep(db, { pattern: "x".repeat(600), agent_id: "a1" }), (e: unknown) => e instanceof CoreError && e.code === "E_BAD_REQUEST");
});

test("history.expand returns exactly the raw events the capsule covers, via the read function", async (t) => {
  const { db, ledger } = await historyFixture(t);
  const { events } = await historyExpand(db, "cap-h1", ledger.read, { agent_id: "a1" });
  assert.deepEqual(events, ledger.events.slice(0, 3));
  await assert.rejects(historyExpand(db, "nope", ledger.read), (e: unknown) => e instanceof CoreError && e.code === "E_NOT_FOUND");
  await assert.rejects(historyExpand(db, "cap-h1", ledger.read, { agent_id: "a2" }), (e: unknown) => e instanceof CoreError && e.code === "E_NOT_FOUND");
  const lim = await historyExpand(db, "cap-h1", ledger.read, { limit: 2 });
  assert.equal(lim.events.length, 2);
  assert.equal(lim.truncated, true);
});

test("per-list RRF weights in RECALL_WEIGHTS steer the fusion (tunable by T035)", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  const src = ledger.userMsg("x");
  const vf = "2026-11-19T00:00:00.000Z";
  const deps = { append: ledger.append };
  const a = await remember(db, { text: "budget review notes", agent_id: "a1", source_event_ids: [src.event_id], valid_from: vf }, deps);
  const b = await remember(db, { text: "runner errorX4471 seen", agent_id: "a1", source_event_ids: [src.event_id], valid_from: vf }, deps);
  const lw = RECALL_WEIGHTS.list_weight;
  const saved = { ...lw };
  t.after(() => Object.assign(lw, saved));
  const q = { text: "budget 4471", agent_id: "a1", k: 2, now: NOW };
  lw.trigram = 2;
  assert.deepEqual((await recall(db, q)).map((h) => h.ref), [b.item_id, a.item_id]);
  lw.trigram = 1;
  lw.porter = 2;
  assert.deepEqual((await recall(db, q)).map((h) => h.ref), [a.item_id, b.item_id]);
});

test("node-scope items carry no fleet mark", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  await seedFacts(db, ledger);
  const hits = await recall(db, { text: "pnpm workspace", agent_id: "a1", now: NOW });
  assert.equal(hits[0]!.from, undefined);
});
