import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { spawnSync } from "node:child_process";

import {
  configureEmbedder,
  fetchModelFiles,
  findExistingModelDir,
  HashEmbedder,
  MINILM_SPEC,
  ModelFilesError,
  recall,
  remember,
  resolveModelDir,
  resolvePlatformStateDir,
  verifyModelFiles,
  type ModelSpec,
} from "./index.ts";
import { MiniLmEmbedder } from "./minilm.ts";
import { BertWordPieceTokenizer } from "./tokenizer.ts";
import { fixture, NOW, tempDirOnly } from "./testdata/helpers.ts";

function cosine(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

test("BertWordPieceTokenizer normalises, isolates punctuation, tokenises WordPiece and caps length", () => {
  const tok = new BertWordPieceTokenizer(
    {
      added_tokens: [
        { id: 0, content: "[PAD]", special: true },
        { id: 1, content: "[UNK]", special: true },
        { id: 2, content: "[CLS]", special: true },
        { id: 3, content: "[SEP]", special: true },
      ],
      normalizer: { type: "BertNormalizer", clean_text: true, handle_chinese_chars: true, strip_accents: null, lowercase: true },
      model: {
        type: "WordPiece",
        unk_token: "[UNK]",
        continuing_subword_prefix: "##",
        max_input_chars_per_word: 100,
        vocab: {
          "[PAD]": 0,
          "[UNK]": 1,
          "[CLS]": 2,
          "[SEP]": 3,
          hello: 4,
          world: 5,
          "!": 6,
          cafe: 7,
          un: 8,
          "##known": 9,
          中: 10,
        },
      },
    },
    { cls_token: "[CLS]", sep_token: "[SEP]", pad_token: "[PAD]", unk_token: "[UNK]", model_max_length: 16 },
    16,
  );
  assert.deepEqual(tok.encode("Hello, Café!").inputIds, [2, 4, 1, 7, 6, 3]);
  assert.deepEqual(tok.encode("unknown").inputIds, [2, 8, 9, 3]);
  assert.deepEqual(tok.encode("中hello").inputIds, [2, 10, 4, 3]);
  assert.deepEqual(tok.encode("a".repeat(150)).inputIds, [2, 1, 3]);
  const capped = tok.encode("hello ".repeat(20), 6);
  assert.equal(capped.inputIds.length, 6);
  assert.equal(capped.inputIds[0], 2);
  assert.equal(capped.inputIds[5], 3);
  assert.deepEqual(capped.attentionMask, [1, 1, 1, 1, 1, 1]);
});

test("model-files: resolvePlatformStateDir, resolveModelDir, verifyModelFiles (missing/corrupt) and fetchModelFiles", async (t) => {
  const dir = await tempDirOnly(t);
  const prevState = process.env.TRELLIS_AUX_STATE;
  const prevModel = process.env.TRELLIS_EMBED_MODEL_DIR;
  t.after(() => {
    if (prevState === undefined) delete process.env.TRELLIS_AUX_STATE;
    else process.env.TRELLIS_AUX_STATE = prevState;
    if (prevModel === undefined) delete process.env.TRELLIS_EMBED_MODEL_DIR;
    else process.env.TRELLIS_EMBED_MODEL_DIR = prevModel;
  });

  delete process.env.TRELLIS_EMBED_MODEL_DIR;
  process.env.TRELLIS_AUX_STATE = dir;
  assert.equal(resolvePlatformStateDir(), dir);
  assert.equal(resolveModelDir(), path.join(dir, "models", "Xenova", "all-MiniLM-L6-v2"));

  // Build a tiny deterministic fake ModelSpec + local HTTP server (no network).
  const filesData: Record<string, Buffer> = {
    "onnx/model_quantized.onnx": Buffer.from("fake-onnx-bytes"),
    "tokenizer.json": Buffer.from('{"model":{"vocab":{"[PAD]":0,"[UNK]":100,"[CLS]":101,"[SEP]":102}}}'),
    "tokenizer_config.json": Buffer.from('{"cls_token":"[CLS]","sep_token":"[SEP]"}'),
    "config.json": Buffer.from('{"hidden_size":384}'),
  };
  const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");
  const spec: ModelSpec = {
    ...MINILM_SPEC,
    files: Object.entries(filesData).map(([relPath, buf]) => ({ relPath, size: buf.length, sha256: sha(buf) })),
  };

  // Missing directory -> clear ModelFilesError("missing")
  const missingDir = path.join(dir, "absent");
  assert.throws(
    () => verifyModelFiles(missingDir, spec),
    (err: unknown) => err instanceof ModelFilesError && err.code === "missing" && err.message.includes(missingDir),
  );

  // Local HTTP server serving the fixture files
  let requests = 0;
  let corruptWeights = false;
  const server = http.createServer((req, res) => {
    requests++;
    const prefix = `/${spec.repo}/resolve/main/`;
    if (!req.url?.startsWith(prefix)) {
      res.writeHead(404).end();
      return;
    }
    const rel = req.url.slice(prefix.length);
    const body = rel === "onnx/model_quantized.onnx" && corruptWeights ? Buffer.from("tampered") : filesData[rel];
    if (!body) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "content-length": String(body.length) }).end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  // Corrupt download is rejected before committing
  corruptWeights = true;
  await assert.rejects(
    () => fetchModelFiles({ stateDir: dir, spec, baseUrl }),
    (err: unknown) => err instanceof ModelFilesError && err.code === "corrupt",
  );
  assert.equal(fs.existsSync(path.join(dir, "models", "Xenova", "all-MiniLM-L6-v2", "onnx", "model_quantized.onnx")), false);

  // Valid one-time fetch commits all files, second call is offline-safe (0 HTTP requests)
  corruptWeights = false;
  const verified = await fetchModelFiles({ stateDir: dir, spec, baseUrl });
  assert.equal(requests, 5);
  const requestsAfterFetch = requests;
  await fetchModelFiles({ stateDir: dir, spec, baseUrl });
  assert.equal(requests, requestsAfterFetch, "verified files are reused without fetching");

  // Corrupting a file on disk fails verifyModelFiles with code "corrupt"
  fs.writeFileSync(verified.weightsPath, "bad-data");
  assert.throws(
    () => verifyModelFiles(verified.modelDir, spec),
    (err: unknown) => err instanceof ModelFilesError && err.code === "corrupt" && err.message.includes("mismatch"),
  );
});

test("onnxruntime-node is loaded lazily: HashEmbedder path never loads the native runtime", () => {
  const pkgRoot = path.resolve(import.meta.dirname, "..");
  const script = `
    import { HashEmbedder } from "./src/index.ts";
    const e = new HashEmbedder();
    await e.embed(["hello"]);
    const loaded = Object.keys(process._getActiveHandles ? {} : {});
    console.log("OK");
  `;
  // Check loaded modules via --experimental-print-required or Module._cache in a fresh node process
  const res = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
      import { createRequire } from "node:module";
      import { HashEmbedder } from "./src/index.ts";
      const e = new HashEmbedder();
      await e.embed(["hello"]);
      const req = createRequire(import.meta.url);
      const keys = Object.keys(req.cache ?? {});
      if (keys.some((k) => k.includes("onnxruntime"))) {
        console.error("UNEXPECTED ORT LOADED:", keys);
        process.exit(2);
      }
      console.log("LAZY_OK");
      `,
    ],
    { cwd: pkgRoot, encoding: "utf8" },
  );
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /LAZY_OK/);
});

const realModelDir = findExistingModelDir();
const realSkip = realModelDir === null
  ? "all-MiniLM-L6-v2 model files not present (set TRELLIS_EMBED_MODEL_DIR or place files in stateDir/models/Xenova/all-MiniLM-L6-v2 to run real ONNX inference)"
  : false;

test("MiniLmEmbedder real ONNX inference: 384d, determinism, cosine sanity", { skip: realSkip }, async (t) => {
  const emb = await MiniLmEmbedder.load({ modelDir: realModelDir! });
  t.after(() => emb.dispose());

  assert.equal(emb.id, "all-MiniLM-L6-v2@onnx-int8");
  assert.equal(emb.dim, 384);
  assert.equal(emb.quantizer, "int8");
  assert.equal(emb.licence, "Apache-2.0");

  assert.deepEqual(await emb.embed([]), []);

  const texts = [
    "Our organisation colour scheme is teal",
    "organization color scheme",
    "The NAS is in rack two",
    "Our organisation colour scheme is teal",
  ];
  const vecs = await emb.embed(texts);
  assert.equal(vecs.length, 4);
  for (const v of vecs) {
    assert.equal(v.length, 384);
    let norm2 = 0;
    for (const x of v) norm2 += x * x;
    assert.ok(Math.abs(norm2 - 1) < 1e-4, `expected unit norm, got ${norm2}`);
  }

  // Deterministic output on identical text
  assert.deepEqual(vecs[0], vecs[3]);

  // Semantic similarity sanity: paraphrase > unrelated
  const simParaphrase = cosine(vecs[0]!, vecs[1]!);
  const simUnrelated = cosine(vecs[0]!, vecs[2]!);
  assert.ok(simParaphrase > 0.6, `expected paraphrase cosine > 0.6, got ${simParaphrase}`);
  assert.ok(
    simParaphrase > simUnrelated + 0.25,
    `expected paraphrase (${simParaphrase.toFixed(3)}) >> unrelated (${simUnrelated.toFixed(3)})`,
  );
});

test("MiniLmEmbedder end-to-end generation switch and hybrid recall on real node.db", { skip: realSkip }, async (t) => {
  const { db, ledger } = await fixture(t, { vectors: true });
  const logs: Array<{ level: string; msg: string; fields?: Record<string, unknown> }> = [];

  await configureEmbedder(db, "hash");
  await db.embeddings.whenIdle();

  const src = ledger.userMsg("seed");
  const facts = [
    "Our organisation colour scheme is teal",
    "The NAS is in rack two",
    "Build failed with error E_ZX4471 on the arm64 runner",
    "Weekly report goes out on Mondays",
  ];
  const ids = new Map<string, string>();
  for (const text of facts) {
    const r = await remember(
      db,
      { text, agent_id: "a1", source_event_ids: [src.event_id] },
      { append: ledger.append, now: () => NOW - 1000 },
    );
    ids.set(text, r.item_id);
  }

  db.embeddings.batchSize = 2;
  const res = await configureEmbedder(
    db,
    { embedder: "minilm", model_dir: realModelDir! },
    { log: (level, msg, fields) => logs.push({ level, msg, fields }) },
  );
  assert.equal(res.fallbackUsed, false);
  assert.equal(res.generation?.modelId, "all-MiniLM-L6-v2@onnx-int8");
  assert.equal(res.generation?.dim, 384);
  assert.equal(res.generation?.quantizer, "int8");
  assert.equal(res.generation?.licence, "Apache-2.0");

  await db.embeddings.whenIdle();
  const qGen = db.embeddings.queryGeneration();
  assert.equal(qGen?.generation, res.generation?.generation);
  assert.equal(qGen?.state, "complete");
  assert.ok(logs.some((l) => l.msg === "re-embed complete"));

  const rows = db.db
    .prepare(`SELECT model_id, dim, quantizer FROM vec_chunks_g${qGen!.generation}`)
    .all() as Array<{ model_id: string; dim: number; quantizer: string }>;
  assert.equal(rows.length, facts.length);
  for (const r of rows) {
    assert.deepEqual(
      { model_id: r.model_id, dim: r.dim, quantizer: r.quantizer },
      { model_id: "all-MiniLM-L6-v2@onnx-int8", dim: 384, quantizer: "int8" },
    );
  }

  const paraphraseHits = await recall(db, { text: "organization color", agent_id: "a1", k: 2, now: NOW });
  assert.equal(paraphraseHits[0]?.ref, ids.get("Our organisation colour scheme is teal"));

  const exactHits = await recall(db, { text: "E_ZX4471", agent_id: "a1", k: 2, now: NOW });
  assert.equal(exactHits[0]?.ref, ids.get("Build failed with error E_ZX4471 on the arm64 runner"));
});
