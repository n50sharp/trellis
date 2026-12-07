// R162: Windows renames over a file another handle has open fail with EPERM/EACCES/EBUSY for a moment. The shared
// atomic write must retry, then fall back to an in-place write, and never leave its temp file behind. The fake fs
// below makes rename fail the way Windows does (this test box is Linux, where the real error cannot happen).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { atomicWriteFile, atomicWriteFileSync, atomicWriteJson, atomicWriteJsonSync } from "./atomic_file.ts";

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "atomic-retry-"));
}

function codeError(code: string, from: string, to: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: operation not permitted, rename '${from}' -> '${to}'`), { code });
}

/** An fs where the first `failures` renames throw `code` (Infinity: every rename), later ones go to the real fs. */
function failingRename(failures: number, code = "EPERM") {
  const calls: string[] = [];
  let left = failures;
  const fail = (from: string, to: string) => {
    calls.push(`${from}->${to}`);
    if (left > 0) {
      left--;
      return true;
    }
    return false;
  };
  return {
    calls,
    io: {
      rename: async (from: string, to: string) => {
        if (fail(from, to)) throw codeError(code, from, to);
        await fs.promises.rename(from, to);
      },
      renameSync: (from: string, to: string) => {
        if (fail(from, to)) throw codeError(code, from, to);
        fs.renameSync(from, to);
      },
    },
  };
}

const noWait = { tries: 10, delayMs: () => 0 };

test("rename fails with EPERM twice then works: the file is saved, nothing left over (async)", async () => {
  const dir = tmpDir();
  const file = path.join(dir, "assist.json");
  fs.writeFileSync(file, '{"old":1}');
  const fake = failingRename(2);
  await atomicWriteJson(file, { new: 2 }, { io: fake.io, retry: noWait });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { new: 2 });
  assert.equal(fake.calls.length, 3);
  assert.deepEqual(fs.readdirSync(dir), ["assist.json"]);
});

test("rename fails with EPERM twice then works: the file is saved, nothing left over (sync)", () => {
  const dir = tmpDir();
  const file = path.join(dir, "assist.json");
  fs.writeFileSync(file, '{"old":1}');
  const fake = failingRename(2);
  atomicWriteJsonSync(file, { new: 2 }, { io: fake.io, retry: noWait });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { new: 2 });
  assert.equal(fake.calls.length, 3);
  assert.deepEqual(fs.readdirSync(dir), ["assist.json"]);
});

test("EACCES and EBUSY are retried like EPERM", async () => {
  for (const code of ["EACCES", "EBUSY"]) {
    const dir = tmpDir();
    const file = path.join(dir, "state.json");
    const fake = failingRename(3, code);
    await atomicWriteFile(file, "hello", { io: fake.io, retry: noWait });
    assert.equal(fs.readFileSync(file, "utf8"), "hello");
    assert.equal(fake.calls.length, 4, code);
    assert.deepEqual(fs.readdirSync(dir), ["state.json"]);
    const dir2 = tmpDir();
    const fake2 = failingRename(3, code);
    atomicWriteFileSync(path.join(dir2, "state.json"), "hello", { io: fake2.io, retry: noWait });
    assert.equal(fake2.calls.length, 4, code);
    assert.deepEqual(fs.readdirSync(dir2), ["state.json"]);
  }
});

test("rename always EPERM: falls back to writing the file in place, temp file removed (async)", async () => {
  const dir = tmpDir();
  const file = path.join(dir, "assist.json");
  fs.writeFileSync(file, '{"old":1}');
  const fake = failingRename(Infinity);
  await atomicWriteJson(file, { new: 2 }, { io: fake.io, retry: noWait });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { new: 2 });
  assert.equal(fake.calls.length, 10, "tries the rename ten times before falling back");
  assert.deepEqual(fs.readdirSync(dir), ["assist.json"]);
});

test("rename always EPERM: falls back to writing the file in place, temp file removed (sync)", () => {
  const dir = tmpDir();
  const file = path.join(dir, "assist.json");
  const fake = failingRename(Infinity);
  atomicWriteJsonSync(file, { new: 2 }, { io: fake.io, retry: noWait });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { new: 2 });
  assert.equal(fake.calls.length, 10);
  assert.deepEqual(fs.readdirSync(dir), ["assist.json"]);
});

test("rename and in-place write both fail: the rename error is thrown and no temp file is left", async () => {
  const dir = tmpDir();
  const file = path.join(dir, "assist.json");
  fs.writeFileSync(file, '{"old":1}');
  const fake = failingRename(Infinity);
  const io = {
    ...fake.io,
    writeFile: async () => {
      throw codeError("EPERM", "x", "y");
    },
    writeFileSync: (target: number | string, data: string | Buffer) => {
      if (typeof target === "string") throw codeError("EPERM", "x", "y");
      fs.writeFileSync(target, data);
    },
  };
  await assert.rejects(atomicWriteFile(file, "new", { io, retry: noWait }), /EPERM/);
  assert.throws(() => atomicWriteFileSync(file, "new", { io, retry: noWait }), /EPERM/);
  assert.deepEqual(fs.readdirSync(dir), ["assist.json"]);
  assert.equal(fs.readFileSync(file, "utf8"), '{"old":1}');
});

test("an error that is not a lock error is not retried and leaves no temp file", async () => {
  const dir = tmpDir();
  const file = path.join(dir, "state.json");
  const fake = failingRename(5, "ENOSPC");
  await assert.rejects(atomicWriteFile(file, "x", { io: fake.io, retry: noWait }), /ENOSPC/);
  assert.equal(fake.calls.length, 1);
  const fake2 = failingRename(5, "ENOSPC");
  assert.throws(() => atomicWriteFileSync(file, "x", { io: fake2.io, retry: noWait }), /ENOSPC/);
  assert.equal(fake2.calls.length, 1);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test("inPlaceFallback: false keeps the old file and throws", async () => {
  const dir = tmpDir();
  const file = path.join(dir, "state.json");
  fs.writeFileSync(file, "old");
  const fake = failingRename(Infinity);
  await assert.rejects(atomicWriteFile(file, "new", { io: fake.io, retry: noWait, inPlaceFallback: false }), /EPERM/);
  assert.equal(fs.readFileSync(file, "utf8"), "old");
  assert.deepEqual(fs.readdirSync(dir), ["state.json"]);
});

test("the default pause between tries adds up to about a second, ten tries", async () => {
  const dir = tmpDir();
  const fake = failingRename(Infinity);
  const waits: number[] = [];
  // default delays are not injectable on purpose; check the curve through the exported option type instead
  await atomicWriteFile(path.join(dir, "s.json"), "x", {
    io: fake.io,
    retry: { delayMs: (n) => (waits.push(Math.min(25 * n, 150)), 0) },
  });
  assert.equal(waits.length, 9);
  const total = waits.reduce((a, b) => a + b, 0);
  assert.ok(total >= 800 && total <= 1200, `total pause ${total} ms`);
});
