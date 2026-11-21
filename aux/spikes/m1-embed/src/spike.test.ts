// Spike M1 tests: corpus shape, RRF, int8 quantise, Matryoshka truncate + renormalise and the sqlite-vec / FTS5
// retrieval path always; one live embedding check (all-MiniLM-L6-v2, onnxruntime-node, int8 weights) on a 20-item
// slice only when its model files are present in models/ (CI has no model: the test skips with a message).
// Spec: docs/spec/research/13-memory-context-selfmod.md section 1.4; docs/spikes/M1-embedding.md.

import assert from "node:assert/strict";
import { test } from "node:test";
import { CORPUS_SIZE, EXACT_QUERY_COUNT, QUERY_COUNT, buildCorpus, prng, sliceCorpus } from "./corpus.ts";
import { CANDIDATES, missingFiles } from "./models.ts";
import { FUSIONS, RetrievalDb, evaluate, ftsQuery, score } from "./retrieval.ts";
import { runCandidate, variantsFor } from "./run.ts";
import {
  RRF_K, calibrateInt8Scale, cosine, dequantizeInt8, l2norm, looksLikeIdentifier, normalize, quantizeInt8, recallAt,
  rrf, truncateRenorm,
} from "./vecmath.ts";

test("corpus: 400 items, 60 queries, 15 exact, unique ids, every relevant id exists", () => {
  const c = buildCorpus();
  assert.equal(c.items.length, CORPUS_SIZE);
  assert.equal(CORPUS_SIZE, 400);
  assert.equal(c.queries.length, QUERY_COUNT);
  assert.equal(QUERY_COUNT, 60);
  assert.equal(c.queries.filter((q) => q.exact).length, EXACT_QUERY_COUNT);
  assert.equal(EXACT_QUERY_COUNT, 15);
  const ids = new Set(c.items.map((it) => it.id));
  assert.equal(ids.size, c.items.length, "item ids are unique");
  assert.equal(new Set(c.items.map((it) => it.text)).size, c.items.length, "item texts are unique");
  assert.equal(new Set(c.queries.map((q) => q.id)).size, c.queries.length, "query ids are unique");
  for (const q of c.queries) {
    assert.ok(q.relevant.length > 0, `${q.id} has relevant ids`);
    for (const r of q.relevant) assert.ok(ids.has(r), `${q.id}: relevant ${r} is in the corpus`);
  }
  assert.ok(c.items.some((it) => it.kind === "ledger") && c.items.some((it) => it.kind === "memory"));
  assert.ok(c.items.some((it) => /[^\x00-\x7f]/.test(it.text)), "has non-English lines");
});

test("corpus: deterministic across builds, exact queries quote their target", () => {
  assert.deepEqual(buildCorpus(), buildCorpus());
  const c = buildCorpus();
  const byId = new Map(c.items.map((it) => [it.id, it.text]));
  for (const q of c.queries.filter((x) => x.exact)) {
    assert.ok(q.relevant.some((r) => byId.get(r)!.includes(q.text)), `${q.id} '${q.text}' appears in a target`);
  }
  const a = prng(7);
  const b = prng(7);
  for (let i = 0; i < 5; i++) assert.equal(a(), b());
});

test("corpus: slice keeps every relevant item for its queries", () => {
  const s = sliceCorpus(buildCorpus(), 20, 6);
  assert.equal(s.items.length, 20);
  const ids = new Set(s.items.map((it) => it.id));
  for (const q of s.queries) for (const r of q.relevant) assert.ok(ids.has(r));
  assert.ok(s.queries.some((q) => q.exact), "slice has an exact-identifier query");
});

test("rrf: k = 60, scores are 1/(k+rank) summed, order and ties are deterministic", () => {
  assert.equal(RRF_K, 60);
  const f = rrf([["a", "b", "c"], ["b", "d"]]);
  assert.deepEqual(f.map((x) => x.id), ["b", "a", "d", "c"]);
  const b = f.find((x) => x.id === "b")!;
  assert.ok(Math.abs(b.score - (1 / 62 + 1 / 61)) < 1e-12);
  assert.deepEqual(b.ranks, [2, 1]);
  assert.deepEqual(f.find((x) => x.id === "c")!.ranks, [3, null]);
  // a tie between lists keeps first-seen order
  assert.deepEqual(rrf([["x"], ["y"]]).map((x) => x.id), ["x", "y"]);
  // a duplicate inside one list counts once, at its best rank
  assert.ok(Math.abs(rrf([["a", "a"]])[0].score - 1 / 61) < 1e-12);
  assert.deepEqual(rrf([]), []);
  assert.ok(Math.abs(rrf([["a"]], 1)[0].score - 0.5) < 1e-12);
});

test("weighted rrf and the identifier gate", () => {
  // BM25 rank 1 vs vector rank 1: equal weights tie (first list wins), vector weight 2 puts the vector hit first
  assert.deepEqual(rrf([["b1"], ["v1"]]).map((f) => f.id), ["b1", "v1"]);
  assert.deepEqual(rrf([["b1"], ["v1"]], 60, [1, 2]).map((f) => f.id), ["v1", "b1"]);
  assert.ok(Math.abs(rrf([["a"], ["a"]], 60, [1, 4])[0].score - 5 / 61) < 1e-12);
  assert.throws(() => rrf([["a"]], 60, [1, 2]), RangeError);
  const c = buildCorpus();
  const misses = c.queries.filter((q) => looksLikeIdentifier(q.text) !== q.exact).map((q) => q.text);
  assert.deepEqual(misses, ["frozen-lockfile"], "all-lowercase hyphenated names look like plain words");
  for (const t of ["the end-of-day handoff", "is the API up?", "Windows build broke"]) assert.equal(looksLikeIdentifier(t), false, t);
  for (const t of ["EACCES", "cap-0042", "X-Trellis-Lane", "use --frozen-lockfile", "a.b"]) assert.equal(looksLikeIdentifier(t), true, t);
  assert.deepEqual(FUSIONS.gated("which editor?", ["b"], ["v"]), ["v"]);
  assert.deepEqual(FUSIONS.gated("rrfMerge", ["b"], ["v"]), ["b", "v"]);
});

test("recallAt and score", () => {
  assert.equal(recallAt(["a", "b", "c"], ["c"], 2), 0);
  assert.equal(recallAt(["a", "b", "c"], ["c"], 3), 1);
  assert.equal(recallAt(["a", "b"], ["a", "z"], 10), 0.5);
  assert.equal(recallAt([], [], 5), 1);
  const c = buildCorpus();
  const perfect = score(c, c.queries.map((q) => q.relevant));
  assert.deepEqual(perfect, { r5: 1, r10: 1, r10Paraphrase: 1, r10Exact: 1 });
  const none = score(c, c.queries.map(() => []));
  assert.equal(none.r10, 0);
});

test("normalize and Matryoshka truncate + renormalise", () => {
  const v = normalize([3, 4, 12]);
  assert.ok(Math.abs(l2norm(v) - 1) < 1e-6);
  assert.deepEqual([...normalize([0, 0])], [0, 0]);
  const t = truncateRenorm([0.6, 0.8, 0.0, 5], 2);
  assert.equal(t.length, 2);
  assert.ok(Math.abs(l2norm(t) - 1) < 1e-6);
  assert.ok(Math.abs(t[0] - 0.6) < 1e-6 && Math.abs(t[1] - 0.8) < 1e-6);
  const u = truncateRenorm(normalize([1, 1, 1, 1]), 2);
  assert.ok(Math.abs(u[0] - Math.SQRT1_2) < 1e-6, "renormalised, not just cut");
  assert.throws(() => truncateRenorm([1, 2], 3), RangeError);
  assert.throws(() => truncateRenorm([1, 2], 0), RangeError);
});

test("int8: calibrated scale, clipping, round trip keeps cosine", () => {
  const rand = prng(1);
  const vecs = Array.from({ length: 50 }, () => normalize(Array.from({ length: 384 }, () => rand() - 0.5)));
  const scale = calibrateInt8Scale(vecs);
  assert.ok(scale > 127, "unit-vector components are small, so the scale is above 127");
  for (const v of vecs.slice(0, 10)) {
    const q = quantizeInt8(v, scale);
    assert.ok(q instanceof Int8Array && q.length === 384);
    assert.ok(cosine(v, dequantizeInt8(q, scale)) > 0.999, "int8 round trip keeps direction");
  }
  assert.deepEqual([...quantizeInt8([1, -1, 0.004, 0.006], 200)], [127, -127, 1, 1]);
  assert.deepEqual([...quantizeInt8([2, -2], 127)], [127, -127]);
  assert.equal(calibrateInt8Scale([]), 127);
  assert.equal(calibrateInt8Scale([[0, 0]]), 127);
  assert.ok(Math.abs(cosine([1, 0], [0, 1])) < 1e-12);
  assert.equal(cosine([0, 0], [1, 0]), 0);
});

test("ftsQuery quotes tokens and drops stopwords", () => {
  assert.equal(ftsQuery("what is the X-Trellis-Lane header?"), '"X" OR "Trellis" OR "Lane" OR "header"');
  assert.equal(ftsQuery("the of a"), "");
  assert.equal(ftsQuery('say "hi"'), '"say" OR "hi"');
});

test("retrieval: FTS5 porter and sqlite-vec float and int8 in node:sqlite, with fake vectors", () => {
  const corpus = sliceCorpus(buildCorpus(), 30, 6);
  // fake embedder: one axis per query's relevant set plus noise, so vector search must find them
  const rand = prng(99);
  const dim = 64;
  const axis = new Map<string, number>();
  corpus.queries.forEach((q, i) => q.relevant.forEach((r) => axis.set(r, i)));
  const vecFor = (a: number | undefined) => {
    const v = Array.from({ length: dim }, () => (rand() - 0.5) * 0.1);
    if (a !== undefined) v[a] += 1;
    return normalize(v);
  };
  const docs = corpus.items.map((it) => vecFor(axis.get(it.id)));
  const queries = corpus.queries.map((_, i) => vecFor(i));
  const ev = evaluate(corpus, docs, queries, [
    { name: "float64", dim, type: "float" },
    { name: "int8-64", dim, type: "int8" },
    { name: "float32", dim: 32, type: "float" },
  ]);
  assert.equal(ev.vector.float64.r10, 1);
  assert.equal(ev.vector["int8-64"].r10, 1);
  assert.equal(ev.vector.float32.r10, 1);
  assert.equal(ev.bm25.r10Exact, 1, "BM25 finds every exact identifier");
  assert.equal(ev.hybrid["int8-64"].r10Exact, 1);
  assert.deepEqual(Object.keys(ev.fusion!["int8-64"]), Object.keys(FUSIONS));
  assert.deepEqual(ev.fusion!["int8-64"]["rrf-1:1"], ev.hybrid["int8-64"]);

  const rdb = new RetrievalDb();
  try {
    rdb.indexText(corpus);
    assert.deepEqual(rdb.bm25("the of"), []);
    const q = corpus.queries.find((x) => x.exact)!;
    assert.ok(rdb.bm25(q.text).includes(q.relevant[0]));
  } finally {
    rdb.close();
  }
});

test("variants: Matryoshka models also get 256 dims", () => {
  const gemma = CANDIDATES.find((c) => c.key === "embeddinggemma-300m/onnx-int8")!;
  assert.deepEqual(variantsFor(gemma).map((v) => v.name), ["float768", "int8-768", "float256", "int8-256"]);
  const mini = CANDIDATES.find((c) => c.key === "minilm-l6/onnx-int8")!;
  assert.deepEqual(variantsFor(mini).map((v) => v.name), ["float384", "int8-384"]);
});

const LIVE = CANDIDATES.find((c) => c.key === "minilm-l6/onnx-int8")!;
const missing = missingFiles(LIVE);
const skip = missing.length > 0
  ? `model files for ${LIVE.key} not present (run 'node bench.ts --quick' to download them): ${missing.join(", ")}`
  : false;

test(`live: ${LIVE.key} on a 20-item slice`, { skip, timeout: 30_000 }, async () => {
  const corpus = sliceCorpus(buildCorpus(), 20, 6);
  const r = await runCandidate(LIVE, corpus);
  assert.equal(r.dim, 384);
  assert.ok(r.msPerEmbedBatch1 > 0 && r.msPerEmbedBatch16 > 0);
  assert.ok(r.eval.vector["int8-384"].r10 >= 0.8, `int8 recall@10 ${r.eval.vector["int8-384"].r10}`);
  assert.ok(r.eval.bm25.r10Exact === 1);
});
