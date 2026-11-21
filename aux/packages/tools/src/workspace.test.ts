import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { resolveInWorkspace, forbiddenMessage, isInside } from "./workspace.ts";
import { harness, tempDir, rmrf, text } from "./testutil.ts";

const isWin = process.platform === "win32";
let root: string;
let ws: string;
let outside: string;
let home: string;
let canSymlink = true;

before(() => {
  root = tempDir("trellis-contain-");
  ws = path.join(root, "ws");
  outside = path.join(root, "outside");
  home = path.join(root, "home");
  for (const d of [ws, outside, home, path.join(ws, "sub", "deep")]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(ws, "a.txt"), "a");
  fs.writeFileSync(path.join(outside, "secret.txt"), "s");
  fs.mkdirSync(path.join(root, "ws-evil"));
  try {
    fs.symlinkSync(outside, path.join(ws, "escape"), isWin ? "junction" : "dir");
    fs.symlinkSync(path.join(outside, "secret.txt"), path.join(ws, "secret-link"), "file");
    fs.symlinkSync(path.join(outside, "not-yet.txt"), path.join(ws, "dangling"), "file");
    fs.symlinkSync(path.join(ws, "sub"), path.join(ws, "inner-link"), isWin ? "junction" : "dir");
    fs.symlinkSync("../outside/new-dir/x", path.join(ws, "rel-dangling"), "file");
  } catch {
    canSymlink = false; // Windows without symlink privilege: link cases are skipped
  }
});
after(() => rmrf(root));

type Case = { name: string; p: () => string; inside: boolean; expect?: () => string; links?: boolean; win?: boolean; posix?: boolean };
const cases: Case[] = [
  { name: "relative file", p: () => "a.txt", inside: true, expect: () => path.join(ws, "a.txt") },
  { name: "dot", p: () => ".", inside: true, expect: () => ws },
  { name: "nested new file", p: () => "sub/deep/new.txt", inside: true, expect: () => path.join(ws, "sub", "deep", "new.txt") },
  { name: "missing nested dirs", p: () => "x/y/z.txt", inside: true, expect: () => path.join(ws, "x", "y", "z.txt") },
  { name: "dotdot that stays inside", p: () => "sub/../a.txt", inside: true, expect: () => path.join(ws, "a.txt") },
  { name: "absolute inside", p: () => path.join(ws, "sub"), inside: true, expect: () => path.join(ws, "sub") },
  { name: "file named like ..x", p: () => "..x", inside: true, expect: () => path.join(ws, "..x") },
  { name: "dotdot escape", p: () => "../outside/secret.txt", inside: false },
  { name: "deep dotdot escape", p: () => "sub/deep/../../../outside", inside: false },
  { name: "dotdot to workspace parent", p: () => "..", inside: false },
  { name: "absolute outside", p: () => path.join(outside, "secret.txt"), inside: false },
  { name: "filesystem root", p: () => (isWin ? "C:\\" : "/"), inside: false },
  { name: "system file", p: () => (isWin ? "C:\\Windows\\System32\\drivers\\etc\\hosts" : "/etc/passwd"), inside: false },
  { name: "sibling with workspace prefix", p: () => path.join(root, "ws-evil", "f"), inside: false },
  { name: "tilde home", p: () => "~", inside: false },
  { name: "tilde path", p: () => "~/notes.txt", inside: false },
  { name: "tilde other user", p: () => "~root/x", inside: false },
  { name: "NUL byte", p: () => "a.txt\u0000.png", inside: false },
  { name: "symlinked dir escape", p: () => "escape/secret.txt", inside: false, links: true },
  { name: "symlinked dir itself", p: () => "escape", inside: false, links: true },
  { name: "new file under symlinked dir", p: () => "escape/new.txt", inside: false, links: true },
  { name: "symlinked file escape", p: () => "secret-link", inside: false, links: true },
  { name: "dangling symlink to outside", p: () => "dangling", inside: false, links: true },
  { name: "relative dangling symlink chain", p: () => "rel-dangling", inside: false, links: true },
  { name: "symlink that stays inside", p: () => "inner-link/deep", inside: true, links: true, expect: () => path.join(ws, "sub", "deep") },
  // POSIX: backslashes are ordinary name characters
  { name: "posix backslash name", p: () => "..\\outside", inside: true, posix: true, expect: () => path.join(ws, "..\\outside") },
  // Windows forms on a real Windows host
  { name: "win other drive", p: () => "D:\\data\\x", inside: false, win: true },
  { name: "win UNC", p: () => "\\\\server\\share\\x", inside: false, win: true },
  { name: "win forward-slash UNC", p: () => "//server/share/x", inside: false, win: true },
  { name: "win long-path prefix", p: () => `\\\\?\\${path.join(ws, "a.txt")}`, inside: false, win: true },
  { name: "win device prefix", p: () => "\\\\.\\PhysicalDrive0", inside: false, win: true },
  { name: "win drive-relative", p: () => `${ws.slice(0, 2)}a.txt`, inside: false, win: true },
  { name: "win case-insensitive inside", p: () => path.join(ws.toUpperCase(), "a.txt"), inside: true, win: true },
  { name: "win backslash dotdot escape", p: () => "..\\outside\\secret.txt", inside: false, win: true },
  { name: "win reserved device name", p: () => "NUL", inside: false, win: true },
  { name: "win alternate data stream", p: () => "a.txt:hidden", inside: false, win: true },
];

for (const c of cases) {
  test(`containment: ${c.name}`, (t) => {
    if (c.win && !isWin) return t.skip("Windows only");
    if (c.posix && isWin) return t.skip("POSIX only");
    if (c.links && !canSymlink) return t.skip("no symlink privilege");
    const p = c.p();
    const r = resolveInWorkspace(ws, p, { home });
    if (c.inside) {
      assert.equal(r.ok, true, `${p}: ${!r.ok ? r.error : ""}`);
      if (r.ok && c.expect) assert.equal(r.path.toLowerCase(), c.expect().toLowerCase());
    } else {
      assert.equal(r.ok, false, `${p} resolved inside: ${r.ok ? r.path : ""}`);
      if (!r.ok) assert.equal(r.error, forbiddenMessage(p));
    }
  });
}

// Lexical Windows rules, checked on every platform (no file system access for a foreign platform).
const winLexical: [string, boolean][] = [
  ["a.txt", true],
  ["C:\\ws\\sub\\x", true],
  ["c:/WS/Sub/x", true],
  ["C:\\WS", true],
  ["D:\\ws\\x", false],
  ["C:\\wsx\\y", false],
  ["..\\x", false],
  ["sub\\..\\..\\x", false],
  ["\\\\server\\share", false],
  ["//server/share", false],
  ["\\\\?\\C:\\ws\\a", false],
  ["\\\\.\\COM1", false],
  ["C:a.txt", false],
  ["a.txt:stream", false],
  ["sub\\CON", false],
  ["aux.txt", false],
  ["~\\x", false],
];
for (const [p, inside] of winLexical) {
  test(`containment (win32 lexical): ${JSON.stringify(p)} -> ${inside ? "inside" : "refused"}`, (t) => {
    // On a real Windows host the check is native (realpath), and C:\ws does not exist; the native table covers it.
    if (isWin && inside) return t.skip("lexical-only case; native table covers Windows");
    const r = resolveInWorkspace("C:\\ws", p, { platform: "win32", home: "C:\\Users\\agent" });
    assert.equal(r.ok, inside, r.ok ? r.path : r.error);
  });
}

test("isInside is case-insensitive on win32 only", () => {
  assert.equal(isInside("C:\\Ws", "c:\\wS\\x", "win32"), true);
  assert.equal(isInside("/ws", "/WS/x", "posix"), false);
  assert.equal(isInside("/ws", "/ws", "posix"), true);
  assert.equal(isInside("/ws", "/wsx", "posix"), false);
});

test("file tools refuse outside paths without touching the file", async () => {
  const h = harness();
  const target = path.join(path.dirname(h.ws), `trellis-outside-${process.pid}.txt`);
  try {
    const w = await h.call("write_file", { path: target, content: "nope" });
    assert.equal(w.isError, true);
    assert.equal(text(w), forbiddenMessage(target));
    assert.equal(fs.existsSync(target), false);
    const rel = `../${path.basename(target)}`;
    for (const [tool, args] of [
      ["read_file", { path: rel }],
      ["edit_file", { path: rel, old_string: "a", new_string: "b" }],
      ["list_dir", { path: ".." }],
      ["search_files", { pattern: "x", path: ".." }],
    ] as const) {
      const r = await h.call(tool, args);
      assert.equal(r.isError, true, tool);
      assert.match(text(r), /^E_FORBIDDEN outside workspace: .* \(needs approval, coming in sprint 5\)$/, tool);
    }
    assert.equal(fs.existsSync(target), false);
  } finally {
    await h.done();
  }
});
