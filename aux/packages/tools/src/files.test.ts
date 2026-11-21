import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { harness, text } from "./testutil.ts";
import { smallDiff } from "./files.ts";

test("write_file creates parents atomically and read_file reads it back with line numbers", async () => {
  const h = harness();
  try {
    const w = await h.call("write_file", { path: "src/deep/hello.txt", content: "one\ntwo\nthree\n" });
    assert.equal(w.isError, undefined, text(w));
    assert.equal(text(w), "wrote 14 bytes to src/deep/hello.txt");
    assert.equal(fs.readFileSync(path.join(h.ws, "src", "deep", "hello.txt"), "utf8"), "one\ntwo\nthree\n");
    assert.deepEqual(fs.readdirSync(path.join(h.ws, "src", "deep")), ["hello.txt"]); // no temp file left
    const r = await h.call("read_file", { path: "src/deep/hello.txt" });
    assert.equal(text(r), "1\tone\n2\ttwo\n3\tthree");
    // overwrite
    await h.call("write_file", { path: "src/deep/hello.txt", content: "new" });
    assert.equal(fs.readFileSync(path.join(h.ws, "src", "deep", "hello.txt"), "utf8"), "new");
  } finally {
    await h.done();
  }
});

test("read_file offset/limit, empty file, binary detection, missing file, directory", async () => {
  const h = harness();
  try {
    fs.writeFileSync(path.join(h.ws, "lines.txt"), Array.from({ length: 12 }, (_, i) => `L${i + 1}`).join("\n"));
    const r = await h.call("read_file", { path: "lines.txt", offset: 10, limit: 2 });
    assert.equal(text(r), "10\tL10\n11\tL11\n[lines 10-11 of 12; use offset=12 for more]");
    const past = await h.call("read_file", { path: "lines.txt", offset: 50 });
    assert.equal(past.isError, true);
    fs.writeFileSync(path.join(h.ws, "empty.txt"), "");
    assert.equal(text(await h.call("read_file", { path: "empty.txt" })), "(empty file)");
    fs.writeFileSync(path.join(h.ws, "blob.bin"), Buffer.from([0x89, 0x50, 0x00, 0x01, 0x02]));
    const b = await h.call("read_file", { path: "blob.bin" });
    assert.equal(text(b), "binary file blob.bin, 5 bytes; not shown");
    const m = await h.call("read_file", { path: "nope.txt" });
    assert.equal(m.isError, true);
    assert.match(text(m), /^E_NOT_FOUND no such file: nope.txt/);
    fs.mkdirSync(path.join(h.ws, "d"));
    assert.match(text(await h.call("read_file", { path: "d" })), /is a directory/);
  } finally {
    await h.done();
  }
});

test("edit_file: unique replace with diff, not found, ambiguous unless replace_all", async () => {
  const h = harness();
  try {
    const f = path.join(h.ws, "code.ts");
    fs.writeFileSync(f, "const a = 1;\nconst b = 2;\nconst c = 1;\n");
    const ok = await h.call("edit_file", { path: "code.ts", old_string: "const b = 2;", new_string: "const b = 3;" });
    assert.equal(ok.isError, undefined, text(ok));
    assert.equal(fs.readFileSync(f, "utf8"), "const a = 1;\nconst b = 3;\nconst c = 1;\n");
    assert.match(text(ok), /edited code.ts \(1 replacement\)/);
    assert.match(text(ok), /-const b = 2;\n\+const b = 3;/);

    const amb = await h.call("edit_file", { path: "code.ts", old_string: "= 1;", new_string: "= 9;" });
    assert.equal(amb.isError, true);
    assert.match(text(amb), /^E_CONFLICT old_string occurs 2 times/);
    assert.equal(fs.readFileSync(f, "utf8"), "const a = 1;\nconst b = 3;\nconst c = 1;\n"); // untouched

    const all = await h.call("edit_file", { path: "code.ts", old_string: "= 1;", new_string: "= 9;", replace_all: true });
    assert.match(text(all), /2 replacements/);
    assert.equal(fs.readFileSync(f, "utf8"), "const a = 9;\nconst b = 3;\nconst c = 9;\n");

    const nf = await h.call("edit_file", { path: "code.ts", old_string: "zzz", new_string: "y" });
    assert.match(text(nf), /^E_NOT_FOUND old_string not found/);
    const same = await h.call("edit_file", { path: "code.ts", old_string: "b", new_string: "b" });
    assert.match(text(same), /identical/);
    // `$&` in the replacement is literal, not a regex back-reference
    await h.call("edit_file", { path: "code.ts", old_string: "const b = 3;", new_string: "const b = '$&';" });
    assert.match(fs.readFileSync(f, "utf8"), /const b = '\$&';/);
  } finally {
    await h.done();
  }
});

test("smallDiff shows context and caps long diffs", () => {
  assert.equal(smallDiff("a\nb\nc", "a\nB\nc"), "@@ line 2 @@\n a\n-b\n+B\n c");
  const long = smallDiff("x", Array.from({ length: 100 }, (_, i) => `n${i}`).join("\n"), 10);
  assert.match(long, /\[diff cut: \d+ more lines\]$/);
});

test("list_dir marks directories and sizes, sorted", async () => {
  const h = harness();
  try {
    fs.mkdirSync(path.join(h.ws, "b-dir"));
    fs.writeFileSync(path.join(h.ws, "a.txt"), "12345");
    fs.writeFileSync(path.join(h.ws, "c.txt"), "");
    const r = await h.call("list_dir", {});
    assert.equal(text(r), ".:\na.txt\t5\nb-dir/\nc.txt\t0");
    assert.equal(text(await h.call("list_dir", { path: "b-dir" })), "b-dir:\n(empty directory)");
    assert.match(text(await h.call("list_dir", { path: "a.txt" })), /not a directory/);
  } finally {
    await h.done();
  }
});

test("search_files: content regex, name glob, skips .git and node_modules, caps matches", async () => {
  const h = harness();
  try {
    const w = (p: string, c: string) => {
      fs.mkdirSync(path.dirname(path.join(h.ws, p)), { recursive: true });
      fs.writeFileSync(path.join(h.ws, p), c);
    };
    w("src/a.ts", "export const needle = 1;\nno\n");
    w("src/b.js", "// Needle here\n");
    w("docs/readme.md", "needle in docs\n");
    w(".git/config", "needle\n");
    w("node_modules/pkg/index.js", "needle\n");
    w("bin/data.bin", "needle\u0000\n");
    for (let i = 0; i < 30; i++) w(`many/f${String(i).padStart(2, "0")}.txt`, "hit\n");

    const c = await h.call("search_files", { pattern: "needle" });
    assert.equal(text(c), "docs/readme.md:1:needle in docs\nsrc/a.ts:1:export const needle = 1;");
    const ci = await h.call("search_files", { pattern: "needle", ignore_case: true, glob: "src/**/*" });
    assert.equal(text(ci), "src/a.ts:1:export const needle = 1;\nsrc/b.js:1:// Needle here");

    const n = await h.call("search_files", { pattern: "**/*.ts", mode: "name" });
    assert.equal(text(n), "src/a.ts");
    const nm = await h.call("search_files", { pattern: "**/index.js", mode: "name" });
    assert.equal(text(nm), "no matches");

    const capped = await h.call("search_files", { pattern: "hit", max_matches: 5 });
    assert.match(text(capped), /\[stopped at 5 matches; narrow the search\]$/);
    assert.equal(text(capped).split("\n").length, 6);

    assert.match(text(await h.call("search_files", { pattern: "(" })), /^E_BAD_REQUEST invalid regex/);
    assert.match(text(await h.call("search_files", { pattern: "../**", mode: "name" })), /may not contain \.\./);
  } finally {
    await h.done();
  }
});

test("search_files does not follow a symlink out of the workspace", async (t) => {
  const h = harness();
  const out = fs.mkdtempSync(path.join(path.dirname(h.ws), "trellis-out-"));
  try {
    fs.writeFileSync(path.join(out, "leak.txt"), "needle\n");
    try {
      fs.symlinkSync(out, path.join(h.ws, "link"), process.platform === "win32" ? "junction" : "dir");
      fs.symlinkSync(path.join(out, "leak.txt"), path.join(h.ws, "leak-link.txt"), "file");
    } catch {
      return t.skip("no symlink privilege");
    }
    assert.equal(text(await h.call("search_files", { pattern: "needle" })), "no matches");
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
    await h.done();
  }
});
