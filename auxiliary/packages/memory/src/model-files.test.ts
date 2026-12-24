import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { resolvePlatformStateDir } from "./model-files.ts";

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

test("ax6: linux default state folder: the new one, or the old one while the new one holds no file", () => {
  const now = "/var/lib/trellis/auxiliary/state";
  const old = "/var/lib/trellis/aux/state";
  const cases: [what: string, there: string[], filled: string[], want: string][] = [
    ["nothing on disk", [], [], now],
    ["only the old one", [old], [old], old],
    ["the new one is empty", [now, old], [old], old],
    ["the new one holds a file", [now, old], [now, old], now],
  ];
  for (const [what, there, filled, want] of cases) {
    const disk = { exists: (p: string) => there.includes(p), holdsFile: (d: string) => filled.includes(d) };
    assert.equal(resolvePlatformStateDir(undefined, { env: {}, platform: "linux", ...disk }), want, what);
  }
  const full = { exists: () => true, holdsFile: () => true };
  const mine = { platform: "linux" as const, env: { TRELLIS_AUX_STATE: "/from/env" }, ...full };
  assert.equal(resolvePlatformStateDir("/from/arg", mine), "/from/arg", "the argument wins");
  assert.equal(resolvePlatformStateDir(undefined, mine), "/from/env", "then the variable");
});

test("ax6: win32 default state folder, on a real disk: the new one, or the old one while the new one holds no file", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ax6-"));
  try {
    const now = path.join(tmp, "Trellis", "auxstate");
    const old = path.join(tmp, "Trellis", "aux", "state");
    const got = () => resolvePlatformStateDir(undefined, { env: { ProgramData: tmp }, platform: "win32" });
    assert.equal(got(), now, "nothing on disk");
    fs.mkdirSync(old, { recursive: true });
    assert.equal(got(), old, "only the old one");
    fs.mkdirSync(path.join(now, "sub"), { recursive: true });
    assert.equal(got(), old, "the new one has only an empty folder in it");
    fs.writeFileSync(path.join(now, "sub", "x"), "x");
    assert.equal(got(), now, "the new one has a file in a folder");
    const none = { exists: () => false, holdsFile: () => false };
    assert.equal(resolvePlatformStateDir(undefined, { env: {}, platform: "win32", ...none }), path.join("C:\\ProgramData", "Trellis", "auxstate"), "no ProgramData variable");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
