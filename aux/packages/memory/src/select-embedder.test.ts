// B2 (card t_e2ac88e6): embedder choice and the minilm -> hash fallback.
import { test } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { selectEmbedder } from "./select-embedder.ts";
import { HashEmbedder } from "./embed.ts";

test("off gives none, hash gives the hash embedder", async () => {
  assert.equal((await selectEmbedder("off")).embedder, null);
  const h = await selectEmbedder("hash");
  assert.ok(h.embedder instanceof HashEmbedder);
  assert.equal(h.fellBack, false);
});

test("minilm loads through the loader and keeps its mode", async () => {
  const fake = new HashEmbedder();
  let seen: unknown;
  const r = await selectEmbedder("minilm", { stateDir: "/s", load: async (o) => ((seen = o), fake) });
  assert.equal(r.embedder, fake);
  assert.equal(r.mode, "minilm");
  assert.deepEqual(seen, { stateDir: "/s" });
});

test("minilm with no model file falls back to hash and logs a warning", async () => {
  const logs: Array<{ level: string; msg: string; fields?: Record<string, unknown> }> = [];
  const missing = path.join(os.tmpdir(), "trellis-no-such-model-dir");
  const r = await selectEmbedder("minilm", { modelDir: missing, log: (level, msg, fields) => logs.push({ level, msg, fields }) });
  assert.equal(r.mode, "hash");
  assert.equal(r.fellBack, true);
  assert.ok(r.embedder instanceof HashEmbedder);
  assert.equal(logs.length, 1);
  assert.equal(logs[0]!.level, "warn");
  assert.match(logs[0]!.msg, /falling back/);
  assert.ok(typeof logs[0]!.fields?.error === "string");
});
