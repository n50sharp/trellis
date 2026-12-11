// Hybrid recall and history tools over node.db.
// Specification references:
// - docs/spec/research/13-memory-context-selfmod.md 1.4 (hybrid recall pipeline: BM25 top 50 + vector top 50,
//   RRF k=60, rescore by relevance, recency, importance and scope, top k with provenance)
// - docs/spec/01-prd.md E03-S01 (keyword-only works with embeddings off), E03-S03 (closed items, secret items),
//   E08-S04 (history search/expand/grep without a model call, grouped by capsule, automation below human)
// - schema/v1/aux-api.json bus memory.recall, history.search, history.grep, history.expand; methods memory.list
// - docs/spikes/X2-sqlite.md (bm25 is negative: ORDER BY ASC)
// - docs/78-v110-design.md section 1 M3 points 1-3 (C6): several queries fused by RRF (the raw query is never lost),
//   past episodes (capsules) capped in the top k and boosted by a date window, confidence and importance on hits.
// - research/v1.1-memory-skills/05-v1.1.1-design.md D1 (M8): as_of, "what was true on <date>": items with
//   valid_from <= t AND (valid_to IS NULL OR valid_to > t), closed items included for that query.
// - research/v1.1-memory-skills/05-v1.1.1-design.md D4: relevance floor min_rel on r / maxRrf and IDF-weighted
//   matched-term coverage (min_idf_cov) unless vector score >= 0.35 or date window matched.
// - research/v1.1-memory-skills/06-v1.1.2-design.md decision 2 (v1.1.2 M10): recall orders lessons by helped - hurt;
//   hurt >= 2 with helped 0 falls under the D4 floor (kept, not deleted).
// Reuse: mnemosyne core/triples.py TripleStore.query(as_of) validity test (valid_from <= t, valid_until null or > t)
//   -> recallFilter; shape only, over memory_items.

import { CoreError, type LedgerEvent } from "@trellis/aux-sdk";
import type { NodeDb } from "./db.ts";
import { LESSON_ITEM_SQL, type ChunkSource, type Origin, type ReadFn } from "./projection.ts";
import { estimateTokens, ftsQuote, identifierTokens, normAgent, snippet, wordTokens } from "./text.ts";

export type Scope = "node" | "project" | "fleet";
export type Sensitivity = "public" | "internal" | "secret";

/** Every recall weight and constant in one place. */
export const RECALL_WEIGHTS = {
  /** Weight of the normalised RRF relevance. */
  rel: 0.7,
  /** Weight of recency decay (half-life below). */
  rec: 0.1,
  /** Weight of item importance (0..1, default 0.5). */
  imp: 0.1,
  /** Weight of the scope boost. */
  scope: 0.1,
  rrf_k: 60,
  /**
   * Per-list RRF weight (contribution = weight / (rrf_k + rank)). Equal for now; spike M1 found BM25 + vectors
   * below vectors alone on paraphrases and better only on exact identifiers, so T035 tunes these with the model.
   */
  list_weight: { porter: 1, trigram: 1, vector: 1 } as Record<"porter" | "trigram" | "vector", number>,
  half_life_days: 30,
  /** Candidates per list (BM25 porter, BM25 trigram, vector). */
  top_n: 50,
  /** Vector hits below this cosine similarity are not candidates. */
  min_vec_score: 0.2,
  scope_boost: { node: 1, project: 0.7, fleet: 0.4 } as Record<Scope, number>,
  /** Importance of event and capsule chunks (items carry their own). */
  default_importance: 0.5,
  /** C6: added to a capsule whose day falls in the query's date_hint window. */
  date_boost: 0.3,
  /** C6: with max_capsules set, a capsule outside the date window needs this many distinct query words. */
  capsule_min_terms: 2,
  /** C6: at most this many queries per recall (raw + expansions). */
  max_queries: 4,
  /** D4: minimum normalised fused RRF score (r / maxRrf) for a single-list, weak-vector, non-date hit. */
  min_rel: 0.30,
  /** D4: minimum IDF-weighted share of query content terms matched by a hit (0..1); below this, abstain unless strong vector or date window. */
  min_idf_cov: 0.30,
  /** D4: a vector hit with cosine similarity at least this strong is kept even below min_rel / min_idf_cov. */
  min_vec_strong: 0.35,
  /** M10: a lesson with hurt >= this and helped === 0 falls under the D4 floor (kept in memory_items, not recalled). */
  lesson_hurt_floor: 2,
} as const;

export interface RecallQuery {
  text: string;
  agent_id: string;
  scopes?: Scope[];
  k?: number;
  since?: string;
  until?: string;
  include_closed?: boolean;
  /**
   * D1: what was true at this time (ISO date YYYY-MM-DD = the end of that UTC day, or a full ISO time). Items valid then,
   * closed ones included; include_closed is ignored.
   */
  as_of?: string;
  max_tokens?: number;
  /** Project of the caller: project-scope items of another project are left out, the same project is boosted. */
  project?: string;
  /** Chunk sources to search (default items only). */
  sources?: ChunkSource[];
  /** Clock for recency and validity (ms since epoch); tests pin it. */
  now?: number;
  /**
   * C6: more queries fused with `text` by RRF (for example [raw, previous user text + raw] on a follow-up).
   * `text` always counts; duplicates are dropped.
   */
  queries?: string[];
  /** C6: at most this many capsules in the top k; a capsule then needs the date window or enough query words. */
  max_capsules?: number;
  /** C6: day window (YYYY-MM-DD, inclusive) the prompt points at: capsules of those days are found and boosted. */
  date_hint?: { from: string; to: string };
  /**
   * D4 abstain floor (min_rel / min_idf_cov), on by default. false keeps weak hits too: only for candidate searches that
   * judge every hit themselves (D2 save check: memory.save_check_facts), never for an answer.
   */
  abstain?: boolean;
}

export interface RecallHit {
  ref: string;
  text: string;
  source: ChunkSource;
  provider: string;
  score: number;
  scope: Scope;
  sensitivity: Sensitivity;
  valid_from: string;
  valid_to: string | null;
  source_event_ids: string[];
  capsule_id?: string;
  /** "fleet" for items curated by the overlord (scope fleet). */
  from?: "fleet";
  tokens: number;
  /** C6: the item's importance (0..1); events and capsules carry the default. */
  importance?: number;
  /** C6: the item's confidence (0..1), only when the item has one. */
  confidence?: number;
}

/** One formatted recall line; fleet items are marked. */
export function formatRecallLine(h: RecallHit): string {
  return `${h.from === "fleet" ? "[fleet] " : ""}${h.text}`;
}

interface ItemMeta {
  item_id: string;
  agent_id: string | null;
  scope: Scope;
  project: string | null;
  sensitivity: Sensitivity;
  text: string;
  importance: number;
  confidence?: number | null;
  valid_from: string;
  valid_to: string | null;
  supersedes: string | null;
  source_event_ids: string;
}

interface ChunkRow {
  chunk_id: string;
  source: ChunkSource;
  source_id: string;
  text: string;
  agent_id: string | null;
  session_id: string | null;
  seq: number | null;
  ts: string | null;
  kind: string | null;
  sensitivity: Sensitivity;
  event_id: string | null;
}

/** Keep only hits that fit max_tokens (in rank order; stops at the first that does not fit). */
export function cutToTokens<T extends { tokens: number }>(hits: T[], maxTokens: number | undefined): T[] {
  if (maxTokens === undefined || maxTokens <= 0) return hits;
  const out: T[] = [];
  let used = 0;
  for (const h of hits) {
    if (used + h.tokens > maxTokens) break;
    out.push(h);
    used += h.tokens;
  }
  return out;
}

function badRequest(message: string): CoreError {
  return new CoreError({ code: "E_BAD_REQUEST", message });
}

function intIn(v: number | undefined, dflt: number, min: number, max: number): number {
  if (v === undefined || !Number.isFinite(v)) return dflt;
  return Math.max(min, Math.min(max, Math.floor(v)));
}

interface Filter {
  sql: string;
  params: (string | number | null)[];
}

const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** D1: the instant an as_of value points at: a day means the end of that UTC day. E_BAD_REQUEST when it is no date. */
export function asOfInstant(v: string): string {
  const day = typeof v === "string" && ISO_DAY_RE.test(v);
  const t = typeof v === "string" ? Date.parse(day ? `${v}T23:59:59.999Z` : v) : NaN;
  if (!Number.isFinite(t) || (!day && !/^\d{4}-\d{2}-\d{2}T/.test(v))) {
    throw badRequest("recall: as_of must be a date (YYYY-MM-DD) or an ISO time");
  }
  return new Date(t).toISOString();
}

/** WHERE fragment over `chunks c LEFT JOIN memory_items m` for recall visibility and the query's filters. */
function recallFilter(q: RecallQuery, agent: string, nowIso: string): Filter {
  const sources = q.sources !== undefined && q.sources.length > 0 ? q.sources : (["item"] as ChunkSource[]);
  const parts: string[] = [];
  const params: (string | number | null)[] = [];
  parts.push(`c.source IN (${sources.map(() => "?").join(", ")})`);
  params.push(...sources);
  // Items: secret only to the owning agent; other items are node knowledge. Events and capsules: own only.
  parts.push("((c.source = 'item' AND (m.agent_id = ? OR m.sensitivity <> 'secret')) OR (c.source <> 'item' AND c.agent_id = ?))");
  params.push(agent, agent);
  if (q.scopes !== undefined && q.scopes.length > 0) {
    parts.push(`(c.source <> 'item' OR m.scope IN (${q.scopes.map(() => "?").join(", ")}))`);
    params.push(...q.scopes);
  }
  if (q.project !== undefined) {
    parts.push("(c.source <> 'item' OR m.scope <> 'project' OR m.project = ?)");
    params.push(q.project);
  }
  if (q.as_of !== undefined) {
    const t = asOfInstant(q.as_of);
    parts.push("(c.source <> 'item' OR (m.valid_from <= ? AND (m.valid_to IS NULL OR m.valid_to > ?)))");
    params.push(t, t);
  } else if (q.include_closed !== true) {
    parts.push("(c.source <> 'item' OR m.valid_to IS NULL OR m.valid_to > ?)");
    params.push(nowIso);
  }
  if (q.since !== undefined) {
    parts.push("COALESCE(m.valid_from, c.ts) >= ?");
    params.push(q.since);
  }
  if (q.until !== undefined) {
    parts.push("COALESCE(m.valid_from, c.ts) <= ?");
    params.push(q.until);
  }
  return { sql: parts.join(" AND "), params };
}


function ftsList(db: NodeDb, table: "fts_chunks" | "fts_chunks_tri", match: string, filter: Filter, n: number): string[] {
  // Fast path: BM25 top 4n from the FTS table alone (materialised, X2), then the visibility filter. Only when
  // the filter leaves fewer than n of a full window does the slow path score and filter every match.
  const window = n * 4;
  const fast =
    `WITH top AS MATERIALIZED (SELECT rowid AS rid, bm25(${table}) AS s FROM ${table} WHERE ${table} MATCH ? ` +
    "ORDER BY s ASC, rowid ASC LIMIT ?) " +
    "SELECT c.chunk_id AS chunk_id, top.s AS s FROM top JOIN chunks c ON c.rid = top.rid " +
    "LEFT JOIN memory_items m ON c.source = 'item' AND m.item_id = c.source_id " +
    `WHERE ${filter.sql} ORDER BY top.s ASC, c.chunk_id ASC LIMIT ?`;
  const rows = db.stmt(fast).all(match, BigInt(window), ...filter.params, BigInt(n)) as { chunk_id: string }[];
  if (rows.length >= n) return rows.map((r) => r.chunk_id);
  const matched = (db.stmt(`SELECT COUNT(*) AS c FROM (SELECT rowid FROM ${table} WHERE ${table} MATCH ? LIMIT ?)`).get(
    match,
    BigInt(window),
  ) as { c: number }).c;
  if (matched < window) return rows.map((r) => r.chunk_id);
  const slow =
    `SELECT c.chunk_id AS chunk_id, bm25(${table}) AS s FROM ${table} JOIN chunks c ON c.rid = ${table}.rowid ` +
    "LEFT JOIN memory_items m ON c.source = 'item' AND m.item_id = c.source_id " +
    `WHERE ${table} MATCH ? AND ${filter.sql} ORDER BY s ASC, c.chunk_id ASC LIMIT ?`;
  return (db.stmt(slow).all(match, ...filter.params, BigInt(n)) as { chunk_id: string }[]).map((r) => r.chunk_id);
}

/** Function words left out of the porter query (they match nearly every chunk and only cost time). */
export const STOPWORDS = new Set(
  ("a an and are as at be but by can do does did for from had has have how i if in into is it its me my no not of on or " +
    "our so than that the their them then there these they this to us was we were what when where which who why will " +
    "with you your").split(" "),
);

function porterMatch(text: string): string | null {
  const all = [...new Set(wordTokens(text))];
  const content = all.filter((w) => !STOPWORDS.has(w));
  const toks = (content.length > 0 ? content : all).slice(0, 32);
  return toks.length === 0 ? null : toks.map(ftsQuote).join(" OR ");
}

function trigramMatch(text: string): string | null {
  const toks = identifierTokens(text).slice(0, 32);
  return toks.length === 0 ? null : toks.map(ftsQuote).join(" OR ");
}

function filterIds(db: NodeDb, ids: string[], filter: Filter): Set<string> {
  if (ids.length === 0) return new Set();
  const sql =
    "SELECT c.chunk_id AS chunk_id FROM chunks c LEFT JOIN memory_items m ON c.source = 'item' AND m.item_id = c.source_id " +
    `WHERE c.chunk_id IN (${ids.map(() => "?").join(", ")}) AND ${filter.sql}`;
  const rows = db.stmt(sql).all(...ids, ...filter.params) as { chunk_id: string }[];
  return new Set(rows.map((r) => r.chunk_id));
}

/** The narrowest capsule of this agent that covers seq (same session when the capsule has one). */
function capsuleFor(db: NodeDb, agent: string | null, sessionId: string | null, seq: number | null): string | undefined {
  if (seq === null) return undefined;
  const row = db
    .stmt(
      "SELECT capsule_id FROM capsules WHERE agent_id IS ? AND covers_first_seq <= ? AND covers_last_seq >= ? " +
        "AND (session_id IS NULL OR session_id IS ?) ORDER BY (covers_last_seq - covers_first_seq) ASC, capsule_id ASC LIMIT 1",
    )
    .get(agent, seq, seq, sessionId) as { capsule_id: string } | undefined;
  return row?.capsule_id;
}

function rrfAdd(acc: Map<string, number>, list: string[], k: number, weight = 1): void {
  list.forEach((id, i) => acc.set(id, (acc.get(id) ?? 0) + weight / (k + i + 1)));
}

function recency(fromIso: string | null, now: number): number {
  const t = fromIso === null ? NaN : Date.parse(fromIso);
  if (!Number.isFinite(t)) return 0;
  const ageDays = Math.max(0, now - t) / 86_400_000;
  return Math.pow(0.5, ageDays / RECALL_WEIGHTS.half_life_days);
}

/**
 * Hybrid recall: BM25 (porter, and trigram for identifiers and numbers) plus vector search when a complete
 * generation exists, fused by RRF (k=60) and rescored by relevance, recency, importance and scope.
 */
export async function recall(db: NodeDb, q: RecallQuery): Promise<RecallHit[]> {
  if (typeof q.text !== "string") throw badRequest("recall: text must be a string");
  const agent = normAgent(q.agent_id);
  if (agent === null) throw badRequest("recall: agent_id is required");
  const now = q.now ?? Date.now();
  const nowIso = new Date(now).toISOString();
  const k = intIn(q.k, 5, 1, 200);
  const W = RECALL_WEIGHTS;
  const filter = recallFilter(q, agent, nowIso);
  // D1: "what was true on <date>" ranks by age at that date, not today.
  const recencyNow = q.as_of !== undefined ? Date.parse(asOfInstant(q.as_of)) : now;
  const texts = queryTexts(q);
  const dateWin = dateWindow(q.date_hint);
  const capped = q.max_capsules !== undefined;
  const maxCapsules = capped ? intIn(q.max_capsules, 1, 0, 200) : Infinity;

  // One set of lists per query text (BM25 porter, BM25 trigram, vectors); all fused by RRF. The relevance is
  // normalised by the best one query can reach, so a hit found by both the raw and the expanded query ranks higher
  // and a single query scores exactly as before.
  const lists: { ids: string[]; weight: number }[] = [];
  const listCount = new Map<string, number>();
  const vecScore = new Map<string, number>();
  let maxPerQuery = 0;
  for (const text of texts) {
    let sum = 0;
    const pm = porterMatch(text);
    if (pm !== null) {
      const ids = ftsList(db, "fts_chunks", pm, filter, W.top_n);
      lists.push({ ids, weight: W.list_weight.porter });
      for (const id of ids) listCount.set(id, (listCount.get(id) ?? 0) + 1);
      sum += W.list_weight.porter;
    }
    const tm = trigramMatch(text);
    if (tm !== null) {
      const ids = ftsList(db, "fts_chunks_tri", tm, filter, W.top_n);
      lists.push({ ids, weight: W.list_weight.trigram });
      for (const id of ids) listCount.set(id, (listCount.get(id) ?? 0) + 1);
      sum += W.list_weight.trigram;
    }
    const vec = text.trim().length > 0 ? await db.embeddings.search(text, W.top_n * 4) : null;
    if (vec !== null) {
      const near = vec.hits.filter((h) => h.score >= W.min_vec_score);
      const ok = filterIds(db, near.map((h) => h.id), filter);
      const kept = near.filter((h) => ok.has(h.id)).slice(0, W.top_n);
      lists.push({ ids: kept.map((h) => h.id), weight: W.list_weight.vector });
      for (const h of kept) {
        listCount.set(h.id, (listCount.get(h.id) ?? 0) + 1);
        vecScore.set(h.id, Math.max(vecScore.get(h.id) ?? 0, h.score));
      }
      sum += W.list_weight.vector;
    }
    maxPerQuery = Math.max(maxPerQuery, sum);
  }
  // Past episodes of the date window, found by date even when no word matches ("what happened on Tuesday?").
  const dateIds = dateWin !== null && sourcesOf(q).includes("capsule") ? capsulesInWindow(db, dateWin, filter, W.top_n) : [];
  if (lists.length === 0 && dateIds.length === 0) return [];

  const rrf = new Map<string, number>();
  for (const l of lists) rrfAdd(rrf, l.ids, W.rrf_k, l.weight);
  rrfAdd(rrf, dateIds, W.rrf_k, 1);
  const maxRrf = (maxPerQuery || 1) / (W.rrf_k + 1);
  const queryTerms = capped ? termSet(texts.join(" ")) : null;
  const idfScorer = makeIdfCoverage(db, texts);

  // Collapse chunks to their source (an item, event or capsule), keeping the best chunk.
  const chunkStmt = db.stmt(
    "SELECT chunk_id, source, source_id, text, agent_id, session_id, seq, ts, kind, sensitivity, event_id FROM chunks WHERE chunk_id = ?",
  );
  const best = new Map<string, { row: ChunkRow; rrf: number; listCount: number; vecScore: number }>();
  for (const [chunkId, r] of rrf) {
    const row = chunkStmt.get(chunkId) as ChunkRow | undefined;
    if (row === undefined) continue;
    const key = `${row.source}:${row.source_id}`;
    const lc = listCount.get(chunkId) ?? 0;
    const vs = vecScore.get(chunkId) ?? 0;
    const cur = best.get(key);
    if (cur === undefined) {
      best.set(key, { row, rrf: r, listCount: lc, vecScore: vs });
    } else {
      const better = r > cur.rrf || (r === cur.rrf && row.chunk_id < cur.row.chunk_id);
      best.set(key, {
        row: better ? row : cur.row,
        rrf: better ? r : cur.rrf,
        listCount: Math.max(cur.listCount, lc),
        vecScore: Math.max(cur.vecScore, vs),
      });
    }
  }

  const itemStmt = db.stmt(
    "SELECT item_id, agent_id, scope, project, sensitivity, text, importance, confidence, valid_from, valid_to, supersedes, " +
      "source_event_ids FROM memory_items WHERE item_id = ?",
  );
  const lessonStmt = db.stmt(
    `SELECT ${LESSON_ITEM_SQL} AS is_lesson, COALESCE(u.helped, 0) AS helped, COALESCE(u.hurt, 0) AS hurt ` +
      "FROM memory_items m LEFT JOIN lesson_use u ON u.item_id = m.item_id WHERE m.item_id = ?",
  );
  const capStmt = db.stmt("SELECT capsule_id, text, event_id, ts, sensitivity FROM capsules WHERE capsule_id = ?");
  const hits: Array<{ hit: RecallHit; lessonNet: number | null }> = [];
  for (const { row, rrf: r, listCount: lc, vecScore: vs } of best.values()) {
    let hit: RecallHit;
    let importance: number = W.default_importance;
    let boost = 0;
    let dateMatched = false;
    let lessonNet: number | null = null;
    let lessonDropped = false;
    if (row.source === "item") {
      const m = itemStmt.get(row.source_id) as ItemMeta | undefined;
      if (m === undefined) continue;
      const lu = lessonStmt.get(m.item_id) as { is_lesson: number; helped: number | bigint; hurt: number | bigint } | undefined;
      if (lu !== undefined && Number(lu.is_lesson) === 1) {
        const helped = Number(lu.helped);
        const hurt = Number(lu.hurt);
        lessonNet = helped - hurt;
        lessonDropped = hurt >= W.lesson_hurt_floor && helped === 0;
        if (lessonNet !== 0) boost += Math.max(-0.15, Math.min(0.15, lessonNet * 0.05));
      }
      importance = m.importance;
      hit = {
        ref: m.item_id,
        text: m.text,
        source: "item",
        provider: "builtin",
        score: 0,
        scope: m.scope,
        sensitivity: m.sensitivity,
        valid_from: m.valid_from,
        valid_to: m.valid_to,
        source_event_ids: JSON.parse(m.source_event_ids) as string[],
        tokens: estimateTokens(m.text),
      };
      if (m.scope === "fleet") hit.from = "fleet";
      if (typeof m.confidence === "number") hit.confidence = m.confidence;
    } else if (row.source === "capsule") {
      const c = capStmt.get(row.source_id) as { capsule_id: string; text: string; event_id: string; ts: string; sensitivity: Sensitivity } | undefined;
      if (c === undefined) continue;
      const inWindow = dateWin !== null && capsuleInWindow(c.text, c.ts, dateWin);
      // With a capsule cap (automatic recall), a past episode needs its day asked for or enough of the query's words.
      if (queryTerms !== null && !inWindow && sharedTerms(queryTerms, c.text) < W.capsule_min_terms) continue;
      if (inWindow) {
        boost = W.date_boost;
        dateMatched = true;
      }
      hit = {
        ref: c.capsule_id,
        text: c.text,
        source: "capsule",
        provider: "builtin",
        score: 0,
        scope: "node",
        sensitivity: c.sensitivity,
        valid_from: c.ts,
        valid_to: null,
        source_event_ids: [c.event_id],
        capsule_id: c.capsule_id,
        tokens: estimateTokens(c.text),
      };
    } else {
      const cap = capsuleFor(db, row.agent_id, row.session_id, row.seq);
      hit = {
        ref: row.source_id,
        text: row.text,
        source: row.source,
        provider: "builtin",
        score: 0,
        scope: "node",
        sensitivity: row.sensitivity,
        valid_from: row.ts ?? "",
        valid_to: null,
        source_event_ids: row.event_id === null ? [] : [row.event_id],
        tokens: estimateTokens(row.text),
      };
      if (cap !== undefined) hit.capsule_id = cap;
    }
    const scopeBoost =
      hit.scope === "project" && q.project !== undefined ? 1 : (W.scope_boost[hit.scope] ?? 0);
    hit.importance = importance;
    hit.score =
      W.rel * (r / maxRrf) + W.rec * recency(hit.valid_from, recencyNow) + W.imp * importance + W.scope * scopeBoost + boost;
    if (q.abstain !== false) {
      if (lessonDropped) continue;
      const rel = r / maxRrf;
      if (rel < W.min_rel && lc < 2 && vs < W.min_vec_strong && !dateMatched) continue;
      const cov = idfScorer(hit.text);
      if (cov < W.min_idf_cov && vs < W.min_vec_strong && !dateMatched) continue;
    }
    hits.push({ hit, lessonNet });
  }
  const byScoreRef = (a: { hit: RecallHit }, b: { hit: RecallHit }) =>
    b.hit.score - a.hit.score || (a.hit.ref < b.hit.ref ? -1 : a.hit.ref > b.hit.ref ? 1 : 0);
  hits.sort(byScoreRef);
  // M10: order lessons strictly by helped - hurt (slot-preserving so non-lesson ranking is unchanged and sort stays transitive).
  const lessonSlots: number[] = [];
  const lessonEntries: typeof hits = [];
  hits.forEach((entry, i) => {
    if (entry.lessonNet !== null) {
      lessonSlots.push(i);
      lessonEntries.push(entry);
    }
  });
  if (lessonEntries.length > 1) {
    lessonEntries.sort((a, b) => b.lessonNet! - a.lessonNet! || byScoreRef(a, b));
    lessonSlots.forEach((slot, j) => {
      hits[slot] = lessonEntries[j]!;
    });
  }
  const top: RecallHit[] = [];
  let capsules = 0;
  for (const { hit: h } of hits) {
    if (top.length >= k) break;
    if (h.source === "capsule") {
      if (capsules >= maxCapsules) continue;
      capsules += 1;
    }
    top.push(h);
  }
  return cutToTokens(top, q.max_tokens);
}

function sourcesOf(q: RecallQuery): ChunkSource[] {
  return q.sources !== undefined && q.sources.length > 0 ? q.sources : ["item"];
}

/** The query texts: `text` first, then `queries`, trimmed, without duplicates, at most max_queries. */
function queryTexts(q: RecallQuery): string[] {
  if (q.queries !== undefined && (!Array.isArray(q.queries) || q.queries.some((s) => typeof s !== "string"))) {
    throw badRequest("recall: queries must be an array of strings");
  }
  const out: string[] = [];
  for (const t of [q.text, ...(q.queries ?? [])]) {
    const s = t.trim();
    if (!out.includes(s)) out.push(s);
  }
  // keep the raw text even when it is empty (the old single-query behaviour), then the non-empty extra queries
  return out.filter((s, i) => i === 0 || s.length > 0).slice(0, RECALL_WEIGHTS.max_queries);
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

/** date_hint as [from 00:00, to + 1 day 00:00) in ms; null when absent. Bad dates are refused. */
function dateWindow(h: RecallQuery["date_hint"]): { from: number; to: number } | null {
  if (h === undefined) return null;
  const from = typeof h?.from === "string" && ISO_DAY.test(h.from) ? Date.parse(`${h.from}T00:00:00.000Z`) : NaN;
  const to = typeof h?.to === "string" && ISO_DAY.test(h.to) ? Date.parse(`${h.to}T00:00:00.000Z`) : NaN;
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) {
    throw badRequest("recall: date_hint must be {from, to} as YYYY-MM-DD with from <= to");
  }
  return { from, to: to + DAY_MS };
}

/**
 * The days a capsule covers: the ISO dates in its text when it names any ("Day summary 2026-11-17: ..."), else the
 * day it was written and the day before (a capsule is written when its period ends).
 */
function capsuleInWindow(text: string, ts: string, w: { from: number; to: number }): boolean {
  const named = text.match(/\b\d{4}-\d{2}-\d{2}\b/g);
  if (named !== null) {
    return named.some((d) => {
      const t = Date.parse(`${d}T00:00:00.000Z`);
      return Number.isFinite(t) && t >= w.from && t < w.to;
    });
  }
  const t = Date.parse(ts);
  if (!Number.isFinite(t)) return false;
  const day = Math.floor(t / DAY_MS) * DAY_MS;
  return (day >= w.from && day < w.to) || (day - DAY_MS >= w.from && day - DAY_MS < w.to);
}

/** Capsule chunks written in or just after the window (indexed read of chunks by source and time), newest first. */
function capsulesInWindow(db: NodeDb, w: { from: number; to: number }, filter: Filter, n: number): string[] {
  const sql =
    "SELECT c.chunk_id AS chunk_id, c.text AS text, c.ts AS ts FROM chunks c " +
    "LEFT JOIN memory_items m ON c.source = 'item' AND m.item_id = c.source_id " +
    `WHERE c.source = 'capsule' AND c.ts >= ? AND c.ts < ? AND ${filter.sql} ORDER BY c.ts DESC, c.chunk_id ASC LIMIT ?`;
  const rows = db
    .stmt(sql)
    .all(new Date(w.from).toISOString(), new Date(w.to + DAY_MS).toISOString(), ...filter.params, BigInt(n * 4)) as {
    chunk_id: string;
    text: string;
    ts: string;
  }[];
  return rows.filter((r) => capsuleInWindow(r.text, r.ts, w)).slice(0, n).map((r) => r.chunk_id);
}

/** A light stem: the first 5 letters of a word (porter-like enough to match "decide"/"decided", "migrate"/"migration"). */
function stem(w: string): string {
  return w.length > 5 ? w.slice(0, 5) : w;
}

/** Distinct content-word stems of a text (words with a letter; bare numbers and date parts do not count). */
function termSet(text: string): Set<string> {
  return new Set(wordTokens(text).filter((w) => !STOPWORDS.has(w) && w.length > 1 && /\p{L}/u.test(w)).map(stem));
}

/** How many distinct query word stems occur in the text. */
function sharedTerms(query: Set<string>, text: string): number {
  const have = termSet(text);
  let n = 0;
  for (const t of query) if (have.has(t)) n += 1;
  return n;
}

/**
 * D4: IDF-weighted share of query content terms (stopwords removed) present in a hit's text.
 * Returns 1 when a query has no content terms; takes the max coverage across query expansions.
 */
function makeIdfCoverage(db: NodeDb, texts: readonly string[]): (hitText: string) => number {
  const totalChunks = Math.max(1, (db.stmt("SELECT COUNT(*) AS n FROM chunks").get() as { n: number }).n);
  const dfStmt = db.stmt("SELECT COUNT(*) AS n FROM fts_chunks WHERE fts_chunks MATCH ?");
  const dfCache = new Map<string, number>();
  const idfOf = (w: string): number => {
    let df = dfCache.get(w);
    if (df === undefined) {
      df = (dfStmt.get(ftsQuote(w)) as { n: number }).n;
      dfCache.set(w, df);
    }
    return Math.log((totalChunks + 1) / (df + 1)) + 1;
  };
  const perQuery = texts.map((text) => {
    const words = [...new Set(wordTokens(text))].filter((w) => !STOPWORDS.has(w) && w.length > 1);
    const terms = words.map((w) => ({
      w,
      s: stem(w),
      hasLetter: /\p{L}/u.test(w),
      idf: idfOf(w),
    }));
    const totalIdf = terms.reduce((acc, t) => acc + t.idf, 0);
    return { terms, totalIdf };
  });
  return (hitText: string): number => {
    const hitLower = hitText.toLowerCase();
    const hitStems = new Set(wordTokens(hitText).map(stem));
    let best = 0;
    for (const q of perQuery) {
      if (q.terms.length === 0 || q.totalIdf <= 0) return 1;
      let matchedIdf = 0;
      for (const t of q.terms) {
        const hit = t.hasLetter ? hitStems.has(t.s) : hitLower.includes(t.w);
        if (hit) matchedIdf += t.idf;
      }
      const cov = matchedIdf / q.totalIdf;
      if (cov > best) best = cov;
    }
    return best;
  };
}

// ---------------------------------------------------------------------------------------------------------------
// memory.list (aux.v1 methods): admin view of the built-in store.

export interface ListQuery {
  agent_id: string;
  query?: string;
  scope?: Scope;
  include_closed?: boolean;
  limit?: number;
  now?: number;
  /** C9 (design 1 M1 "Where it comes from"): add each item's agent, close reason and the head of its first source event. */
  include_source?: boolean;
}

/** C9: the head of an item's first source event (the owner's message or a tool result), from node.db's indexed events. */
export interface ItemSource {
  event_id: string;
  kind?: string;
  ts?: string;
  head: string;
}

export const SOURCE_HEAD_CHARS = 160;

export interface ListedItem {
  item_id: string;
  scope: Scope;
  project?: string;
  sensitivity: Sensitivity;
  text: string;
  importance: number;
  valid_from: string;
  valid_to?: string;
  supersedes?: string;
  source_event_ids: string[];
  provider: string;
  /** include_source only: */
  agent_id?: string;
  close_reason?: string;
  source?: ItemSource;
}

/** C9: the head of the first source event that node.db still indexes (chunks of source 'event'; ledger_events for kind/ts). */
export function sourceHeadOf(db: NodeDb, eventIds: readonly string[]): ItemSource | undefined {
  const chunk = db.stmt("SELECT text, kind, ts FROM chunks WHERE source = 'event' AND source_id = ? ORDER BY part ASC LIMIT 1");
  const ev = db.stmt("SELECT kind, ts FROM ledger_events WHERE event_id = ?");
  for (const id of eventIds) {
    const c = chunk.get(id) as { text: string; kind: string | null; ts: string | null } | undefined;
    const e = ev.get(id) as { kind: string; ts: string } | undefined;
    if (!c && !e) continue;
    const text = (c?.text ?? "").replace(/\s+/g, " ").trim();
    const head = text.length > SOURCE_HEAD_CHARS ? `${text.slice(0, SOURCE_HEAD_CHARS - 1)}…` : text;
    const kind = e?.kind ?? c?.kind ?? undefined;
    const ts = e?.ts ?? c?.ts ?? undefined;
    return { event_id: id, head, ...(kind ? { kind } : {}), ...(ts ? { ts } : {}) };
  }
  return undefined;
}

function withSource(db: NodeDb, m: ItemMeta & { close_reason?: string | null }, out: ListedItem): ListedItem {
  if (m.agent_id !== null) out.agent_id = m.agent_id;
  if (typeof m.close_reason === "string" && m.close_reason) out.close_reason = m.close_reason;
  const src = sourceHeadOf(db, out.source_event_ids);
  if (src) out.source = src;
  return out;
}

function toListed(m: ItemMeta): ListedItem {
  const out: ListedItem = {
    item_id: m.item_id,
    scope: m.scope,
    sensitivity: m.sensitivity,
    text: m.text,
    importance: m.importance,
    valid_from: m.valid_from,
    source_event_ids: JSON.parse(m.source_event_ids) as string[],
    provider: "builtin",
  };
  if (m.project !== null) out.project = m.project;
  if (m.valid_to !== null) out.valid_to = m.valid_to;
  if (m.supersedes !== null) out.supersedes = m.supersedes;
  return out;
}

/** memory.list: items visible to the agent, newest first; with query, the same hybrid recall (no retrieval budget). */
export async function listItems(db: NodeDb, q: ListQuery): Promise<ListedItem[]> {
  const agent = normAgent(q.agent_id);
  if (agent === null) throw badRequest("memory.list: agent is required");
  const limit = intIn(q.limit, 50, 1, 1000);
  const now = q.now ?? Date.now();
  const itemStmt = db.stmt("SELECT * FROM memory_items WHERE item_id = ?");
  if (q.query !== undefined && q.query.trim() !== "") {
    const rq: RecallQuery = { text: q.query, agent_id: agent, k: Math.min(limit, 200), sources: ["item"], now };
    if (q.scope !== undefined) rq.scopes = [q.scope];
    if (q.include_closed !== undefined) rq.include_closed = q.include_closed;
    const hits = await recall(db, rq);
    return hits.map((h) => {
      const m = itemStmt.get(h.ref) as unknown as ItemMeta;
      return q.include_source === true ? withSource(db, m, toListed(m)) : toListed(m);
    });
  }
  const parts = ["(agent_id = ? OR sensitivity <> 'secret')"];
  const params: (string | bigint)[] = [agent];
  if (q.scope !== undefined) {
    parts.push("scope = ?");
    params.push(q.scope);
  }
  if (q.include_closed !== true) {
    parts.push("(valid_to IS NULL OR valid_to > ?)");
    params.push(new Date(now).toISOString());
  }
  const rows = db
    .stmt(`SELECT * FROM memory_items WHERE ${parts.join(" AND ")} ORDER BY valid_from DESC, item_id ASC LIMIT ?`)
    .all(...params, BigInt(limit)) as unknown as ItemMeta[];
  return q.include_source === true ? rows.map((m) => withSource(db, m, toListed(m))) : rows.map(toListed);
}

// ---------------------------------------------------------------------------------------------------------------
// history.search / history.grep / history.expand (bus, E08-S04): no model call.

export interface HistorySearchQuery {
  query: string;
  agent_id: string;
  session_id?: string;
  limit?: number;
}

export interface HistoryHit {
  event_id: string;
  seq: number;
  kind: string;
  ts: string;
  snippet: string;
}

export interface HistoryGroup {
  capsule_id?: string;
  session_id: string;
  origin: Origin;
  hits: HistoryHit[];
}

/** history.search: FTS over projected events and capsules, grouped by capsule; human sessions first. */
export function historySearch(db: NodeDb, q: HistorySearchQuery): { groups: HistoryGroup[] } {
  const agent = normAgent(q.agent_id);
  if (agent === null) throw badRequest("history.search: agent_id is required");
  if (typeof q.query !== "string") throw badRequest("history.search: query must be a string");
  const limit = intIn(q.limit, 20, 1, 500);
  const n = Math.min(500, Math.max(RECALL_WEIGHTS.top_n, limit * 5));
  const parts = ["c.source IN ('event', 'capsule')", "c.agent_id = ?"];
  const params: (string | number | null)[] = [agent];
  if (q.session_id !== undefined) {
    parts.push("c.session_id = ?");
    params.push(q.session_id);
  }
  const filter: Filter = { sql: parts.join(" AND "), params };
  const lists: string[][] = [];
  const pm = porterMatch(q.query);
  if (pm !== null) lists.push(ftsList(db, "fts_chunks", pm, filter, n));
  const tm = trigramMatch(q.query);
  if (tm !== null) lists.push(ftsList(db, "fts_chunks_tri", tm, filter, n));
  const rrf = new Map<string, number>();
  for (const l of lists) rrfAdd(rrf, l, RECALL_WEIGHTS.rrf_k);

  const terms = [...wordTokens(q.query), ...identifierTokens(q.query)];
  const chunkStmt = db.stmt(
    "SELECT chunk_id, source, source_id, text, agent_id, session_id, seq, ts, kind, sensitivity, event_id FROM chunks WHERE chunk_id = ?",
  );
  const originStmt = db.stmt("SELECT origin FROM sessions WHERE session_id = ?");
  const ranked = [...rrf.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  const groups = new Map<string, { group: HistoryGroup; score: number; seen: Set<string> }>();
  for (const [chunkId, score] of ranked) {
    const row = chunkStmt.get(chunkId) as ChunkRow | undefined;
    if (row === undefined) continue;
    const capsuleId = row.source === "capsule" ? row.source_id : capsuleFor(db, row.agent_id, row.session_id, row.seq);
    const sessionId = row.session_id ?? "";
    const key = capsuleId !== undefined ? `cap:${capsuleId}` : `ses:${sessionId}`;
    let g = groups.get(key);
    if (g === undefined) {
      const origin = (originStmt.get(sessionId) as { origin: Origin } | undefined)?.origin ?? "human";
      const group: HistoryGroup = { session_id: sessionId, origin, hits: [] };
      if (capsuleId !== undefined) group.capsule_id = capsuleId;
      g = { group, score, seen: new Set() };
      groups.set(key, g);
    }
    const eventId = row.event_id ?? row.source_id;
    if (g.seen.has(eventId)) continue;
    g.seen.add(eventId);
    g.group.hits.push({
      event_id: eventId,
      seq: row.seq ?? 0,
      kind: row.kind ?? row.source,
      ts: row.ts ?? "",
      snippet: snippet(row.text, terms),
    });
  }
  const ordered = [...groups.entries()].sort(
    (a, b) =>
      (a[1].group.origin === "human" ? 0 : 1) - (b[1].group.origin === "human" ? 0 : 1) ||
      b[1].score - a[1].score ||
      (a[0] < b[0] ? -1 : 1),
  );
  const out: HistoryGroup[] = [];
  let left = limit;
  for (const [, g] of ordered) {
    if (left <= 0) break;
    const hits = g.group.hits.slice(0, left);
    left -= hits.length;
    out.push({ ...g.group, hits });
  }
  return { groups: out };
}

export interface HistoryGrepQuery {
  pattern: string;
  agent_id: string;
  session_id?: string;
  kinds?: string[];
  limit?: number;
  ignore_case?: boolean;
}

export interface GrepMatch {
  event_id: string;
  seq: number;
  session_id: string;
  kind: string;
  ts: string;
  line: string;
}

export const GREP_MAX_MATCHES = 1000;
export const GREP_MAX_PATTERN = 512;
export const GREP_MAX_LINE = 400;

/** history.grep: a JS RegExp over projected event and capsule text, in seq order, with a hard match limit. */
export function historyGrep(db: NodeDb, q: HistoryGrepQuery): { matches: GrepMatch[]; truncated: boolean } {
  const agent = normAgent(q.agent_id);
  if (agent === null) throw badRequest("history.grep: agent_id is required");
  if (typeof q.pattern !== "string" || q.pattern.length === 0 || q.pattern.length > GREP_MAX_PATTERN) {
    throw badRequest(`history.grep: pattern must be 1..${GREP_MAX_PATTERN} characters`);
  }
  let re: RegExp;
  try {
    re = new RegExp(q.pattern, q.ignore_case === true ? "iu" : "u");
  } catch (err) {
    throw badRequest(`history.grep: invalid regular expression: ${(err as Error).message}`);
  }
  const limit = intIn(q.limit, 100, 1, GREP_MAX_MATCHES);
  const parts = ["source IN ('event', 'capsule')", "agent_id = ?"];
  const params: string[] = [agent];
  if (q.session_id !== undefined) {
    parts.push("session_id = ?");
    params.push(q.session_id);
  }
  if (q.kinds !== undefined && q.kinds.length > 0) {
    parts.push(`kind IN (${q.kinds.map(() => "?").join(", ")})`);
    params.push(...q.kinds);
  }
  const it = db
    .stmt(
      `SELECT source_id, text, session_id, seq, ts, kind, event_id FROM chunks WHERE ${parts.join(" AND ")} ` +
        "ORDER BY seq ASC, part ASC",
    )
    .iterate(...params) as Iterable<{
    source_id: string;
    text: string;
    session_id: string | null;
    seq: number;
    ts: string;
    kind: string;
    event_id: string | null;
  }>;
  const matches: GrepMatch[] = [];
  let truncated = false;
  outer: for (const row of it) {
    for (const line of row.text.split(/\r?\n/)) {
      if (!re.test(line)) continue;
      if (matches.length >= limit) {
        truncated = true;
        break outer;
      }
      matches.push({
        event_id: row.event_id ?? row.source_id,
        seq: row.seq,
        session_id: row.session_id ?? "",
        kind: row.kind,
        ts: row.ts,
        line: line.length > GREP_MAX_LINE ? `${line.slice(0, GREP_MAX_LINE)}…` : line,
      });
    }
  }
  return { matches, truncated };
}

export interface ExpandOptions {
  /** Only expand capsules of this agent (E_NOT_FOUND otherwise). */
  agent_id?: string;
  limit?: number;
}

/** history.expand: the raw ledger events a capsule covers, in seq order, read back through the ledger. */
export async function historyExpand(
  db: NodeDb,
  capsuleId: string,
  read: ReadFn,
  opts: ExpandOptions = {},
): Promise<{ events: LedgerEvent[]; truncated: boolean }> {
  const cap = db
    .stmt("SELECT capsule_id, agent_id, session_id, covers_first_seq, covers_last_seq FROM capsules WHERE capsule_id = ?")
    .get(capsuleId) as
    | { capsule_id: string; agent_id: string | null; session_id: string | null; covers_first_seq: number | null; covers_last_seq: number | null }
    | undefined;
  const agent = normAgent(opts.agent_id);
  if (cap === undefined || (agent !== null && cap.agent_id !== agent)) {
    throw new CoreError({ code: "E_NOT_FOUND", message: `capsule ${capsuleId} not found` });
  }
  if (cap.covers_first_seq === null || cap.covers_last_seq === null) {
    throw new CoreError({ code: "E_UNAVAILABLE", message: `capsule ${capsuleId} has no resolvable covers range` });
  }
  const limit = intIn(opts.limit, 1000, 1, 100_000);
  const out: LedgerEvent[] = [];
  let from = cap.covers_first_seq;
  let truncated = false;
  while (from <= cap.covers_last_seq) {
    const res = await read(from, Math.min(500, cap.covers_last_seq - from + 1));
    const events = (Array.isArray(res) ? res : (res?.events ?? [])).filter((e) => e.seq >= from).sort((a, b) => a.seq - b.seq);
    if (events.length === 0) break;
    for (const e of events) {
      if (e.seq > cap.covers_last_seq) break;
      if (cap.session_id !== null && e.session_id !== cap.session_id) continue;
      if (cap.agent_id !== null && normAgent(e.agent_id) !== cap.agent_id) continue;
      if (out.length >= limit) {
        truncated = true;
        break;
      }
      out.push(e);
    }
    if (truncated) break;
    from = events[events.length - 1]!.seq + 1;
  }
  return { events: out, truncated };
}
