import { test } from "node:test";
import assert from "node:assert/strict";

test("D10: modelManifest lists every pinned file with size, sha256 and url (read by scripts/fetch-model.sh)", async () => {
  const { modelManifest, MINILM_SPEC } = await import("./model-files.ts");
  const rows = modelManifest(MINILM_SPEC, "http://127.0.0.1:1/").map((l) => l.split("\t"));
  assert.equal(rows.length, MINILM_SPEC.files.length);
  for (const [i, f] of MINILM_SPEC.files.entries()) {
    assert.deepEqual(rows[i], [f.relPath, String(f.size), f.sha256, `http://127.0.0.1:1/${MINILM_SPEC.repo}/resolve/main/${f.relPath}`]);
  }
});
