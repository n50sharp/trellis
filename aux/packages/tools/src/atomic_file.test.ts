// R113g: one safe save for every state file. Concurrent saves leave valid JSON; a read in the middle of a save
// never sees half a file; a writer that dies leaves the old content and no stray temp file.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { atomicWriteFile, atomicWriteFileSync, atomicWriteJson, atomicWriteJsonSync } from "./atomic_file.ts";

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "atomic-file-"));
}

const big = (n: number) => ({ n, pad: "x".repeat(200_000) });

test("many saves at once leave one complete, valid file and no temp files (async)", async () => {
  const dir = tmpDir();
  const file = path.join(dir, "state.json");
  await Promise.all(Array.from({ length: 40 }, (_, i) => atomicWriteJson(file, big(i))));
  const v = JSON.parse(fs.readFileSync(file, "utf8")) as { n: number; pad: string };
  assert.ok(v.n >= 0 && v.n < 40);
  assert.equal(v.pad.length, 200_000);
  assert.deepEqual(fs.readdirSync(dir), ["state.json"]);
});

test("saves in the same millisecond do not share a temp file (sync)", () => {
  const dir = tmpDir();
  const file = path.join(dir, "a", "b", "state.json");
  for (let i = 0; i < 50; i++) atomicWriteJsonSync(file, big(i));
  assert.equal((JSON.parse(fs.readFileSync(file, "utf8")) as { n: number }).n, 49);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["state.json"]);
});

test("a read during a stream of saves never sees half a file", async () => {
  const dir = tmpDir();
  const file = path.join(dir, "state.json");
  await atomicWriteJson(file, big(0));
  let stop = false;
  let reads = 0;
  const writer = (async () => {
    for (let i = 1; !stop; i++) {
      await Promise.all([atomicWriteJson(file, big(i)), atomicWriteJson(file, big(i + 1000))]);
    }
  })();
  const reader = (async () => {
    for (let i = 0; i < 300; i++) {
      const text = fs.readFileSync(file, "utf8"); // throws ENOENT if the file vanished
      JSON.parse(text); // throws on a torn file
      reads++;
      await new Promise((r) => setImmediate(r));
    }
    stop = true;
  })();
  await Promise.all([reader, writer]);
  assert.equal(reads, 300);
});

test("a save that fails keeps the old content and leaves no temp file", async () => {
  const dir = tmpDir();
  const file = path.join(dir, "state.json");
  await atomicWriteJson(file, { ok: 1 });
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  await assert.rejects(() => atomicWriteJson(file, circular));
  assert.throws(() => atomicWriteJsonSync(file, circular));
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { ok: 1 });
  assert.deepEqual(fs.readdirSync(dir), ["state.json"]);
});

test("a failed rename keeps the old content and removes the temp file", async () => {
  const dir = tmpDir();
  const target = path.join(dir, "isdir");
  fs.mkdirSync(target); // renaming a file over a directory fails
  await assert.rejects(() => atomicWriteFile(target, "x"));
  assert.throws(() => atomicWriteFileSync(target, "x"));
  assert.deepEqual(fs.readdirSync(dir), ["isdir"]);
});

test("mode: explicit mode wins, otherwise the existing file's mode is kept", { skip: process.platform === "win32" }, async () => {
  const dir = tmpDir();
  const a = path.join(dir, "a.json");
  await atomicWriteJson(a, {}, { mode: 0o600 });
  assert.equal(fs.statSync(a).mode & 0o777, 0o600);
  fs.chmodSync(a, 0o640);
  await atomicWriteJson(a, { again: true });
  assert.equal(fs.statSync(a).mode & 0o777, 0o640);
  const b = path.join(dir, "b.json");
  atomicWriteJsonSync(b, {}, { mode: 0o600 });
  assert.equal(fs.statSync(b).mode & 0o777, 0o600);
});

test("pretty-printing and a trailing newline are options; Buffers are written as they are", async () => {
  const dir = tmpDir();
  const f = path.join(dir, "p.json");
  await atomicWriteJson(f, { a: 1 }, { space: 2, newline: true });
  assert.equal(fs.readFileSync(f, "utf8"), '{\n  "a": 1\n}\n');
  await atomicWriteFile(f, Buffer.from([1, 2, 3]));
  assert.deepEqual([...fs.readFileSync(f)], [1, 2, 3]);
});
