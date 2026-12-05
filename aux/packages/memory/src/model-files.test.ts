import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

test("D10: modelManifest lists every pinned file with size, sha256 and url (read by scripts/fetch-model.sh)", async () => {
  const { modelManifest, MINILM_SPEC } = await import("./model-files.ts");
  const rows = modelManifest(MINILM_SPEC, "http://127.0.0.1:1/").map((l) => l.split("\t"));
  assert.equal(rows.length, MINILM_SPEC.files.length);
  for (const [i, f] of MINILM_SPEC.files.entries()) {
    assert.deepEqual(rows[i], [f.relPath, String(f.size), f.sha256, `http://127.0.0.1:1/${MINILM_SPEC.repo}/resolve/main/${f.relPath}`]);
  }
});

function writeNonEmptyModelFiles(dir: string, files: readonly { relPath: string }[]): void {
  for (const f of files) {
    const full = path.join(dir, ...f.relPath.split("/"));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, "x");
  }
}

test("findExistingModelDir returns null when missing and resolves modelDir or stateDir/models/<repo>", async () => {
  const { findExistingModelDir, MINILM_SPEC } = await import("./model-files.ts");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-model-files-"));
  const prevModelDir = process.env.TRELLIS_EMBED_MODEL_DIR;
  const prevStateDir = process.env.TRELLIS_AUX_STATE;
  try {
    delete process.env.TRELLIS_EMBED_MODEL_DIR;
    delete process.env.TRELLIS_AUX_STATE;

    const emptyModelDir = path.join(tmp, "empty-model");
    const emptyStateDir = path.join(tmp, "empty-state");
    fs.mkdirSync(emptyModelDir, { recursive: true });
    fs.mkdirSync(emptyStateDir, { recursive: true });

    assert.equal(findExistingModelDir({ modelDir: emptyModelDir, stateDir: emptyStateDir }), null);
    assert.equal(findExistingModelDir({ stateDir: emptyStateDir }), null);

    const explicitDir = path.join(tmp, "explicit-model");
    writeNonEmptyModelFiles(explicitDir, MINILM_SPEC.files);
    assert.equal(findExistingModelDir({ modelDir: explicitDir, stateDir: emptyStateDir }), explicitDir);

    const stateDir = path.join(tmp, "state-with-model");
    const stateModelDir = path.join(stateDir, "models", ...MINILM_SPEC.repo.split("/"));
    writeNonEmptyModelFiles(stateModelDir, MINILM_SPEC.files);
    assert.equal(findExistingModelDir({ stateDir }), stateModelDir);
  } finally {
    if (prevModelDir === undefined) delete process.env.TRELLIS_EMBED_MODEL_DIR;
    else process.env.TRELLIS_EMBED_MODEL_DIR = prevModelDir;
    if (prevStateDir === undefined) delete process.env.TRELLIS_AUX_STATE;
    else process.env.TRELLIS_AUX_STATE = prevStateDir;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
