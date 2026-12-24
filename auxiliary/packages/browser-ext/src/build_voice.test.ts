// The add-on build bundles the pinned browser voice files (all or nothing), the voice modules and the CSP they need.
// The file list comes from the voice pins' own `manifest` command line, never retyped or imported across packages.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const build = path.join(pkgRoot, "scripts", "build.mjs");
const missionRoot = path.join(path.dirname(pkgRoot), "mission");

/** Every kept file of the `web` pins, as <relPath>/<keptPath>. */
function webFiles(): string[] {
  const tsv = execFileSync(process.execPath, [path.join(missionRoot, "src", "voice", "assets.ts"), "manifest"], { encoding: "utf8" });
  return tsv
    .split("\n")
    .map((line) => line.split("\t"))
    .filter((cols) => cols[0] === "web")
    .flatMap((cols) => (cols[5] === "-" ? [cols[1]!] : cols[6]!.split(",").map((k) => `${cols[1]}/${k}`)));
}

const dirs: string[] = [];
function tmp(tag: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `ext-voice-${tag}-`));
  dirs.push(d);
  return d;
}
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

function voiceDir(files: readonly string[]): string {
  const dir = tmp("pack");
  for (const rel of files) {
    const p = path.join(dir, ...rel.split("/"));
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, `fixture for ${rel}\n`);
  }
  return dir;
}

function runBuild(pack: string | null): { folder: string; zip: string } {
  const out = tmp("out");
  const env = { ...process.env };
  if (pack === null) delete env.TRELLIS_VOICE_DIR;
  else env.TRELLIS_VOICE_DIR = pack;
  execFileSync(process.execPath, [build, "--out", out], { cwd: pkgRoot, env, stdio: "pipe" });
  return { folder: path.join(out, "trellis-browser-ext"), zip: path.join(out, "trellis-browser-ext.zip") };
}

test("with the voice pack, the built add-on carries the web voice files, the voice modules and the wasm CSP", () => {
  const files = webFiles();
  assert.equal(files.length, 6);
  const { folder, zip } = runBuild(voiceDir(files));

  assert.ok(fs.existsSync(folder), "--out <dir> must write <dir>/trellis-browser-ext/");
  assert.ok(fs.existsSync(zip) && fs.statSync(zip).size > 0, "--out <dir> must write a non-empty <dir>/trellis-browser-ext.zip");

  const names = files.map((f) => path.posix.basename(f)).sort();
  assert.deepEqual(fs.readdirSync(path.join(folder, "voice")).sort(), names);
  for (const rel of files) {
    assert.equal(fs.readFileSync(path.join(folder, "voice", path.posix.basename(rel)), "utf8"), `fixture for ${rel}\n`, rel);
  }

  for (const mod of ["voice.mjs", "voice-player.mjs", "voice-echo.mjs"]) {
    const p = path.join(folder, mod);
    assert.ok(fs.existsSync(p), `${mod} must be in the built folder`);
    for (const m of fs.readFileSync(p, "utf8").matchAll(/from\s+["'](\.{1,2}\/[^"']+\.mjs)["']/g)) {
      assert.ok(fs.existsSync(path.join(folder, m[1]!)), `${mod} imports ${m[1]}, which is not in the built folder`);
    }
  }
  assert.equal(fs.existsSync(path.join(folder, "talk-control.mjs")), fs.existsSync(path.join(missionRoot, "static", "talk-control.mjs")));

  const manifest = JSON.parse(fs.readFileSync(path.join(folder, "manifest.json"), "utf8"));
  assert.equal(manifest.content_security_policy?.extension_pages, "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'");
  assert.deepEqual(manifest.permissions, ["debugger", "tabs", "sidePanel", "storage"]);
});

test("without TRELLIS_VOICE_DIR the build succeeds and ships no voice folder", () => {
  const { folder, zip } = runBuild(null);
  assert.ok(fs.existsSync(path.join(folder, "manifest.json")), "--out <dir> must write <dir>/trellis-browser-ext/");
  assert.ok(fs.existsSync(zip));
  assert.ok(!fs.existsSync(path.join(folder, "voice")));
});

test("with one voice file missing the build succeeds and ships no voice folder at all", () => {
  const files = webFiles();
  const { folder, zip } = runBuild(voiceDir(files.slice(0, -1)));
  assert.ok(fs.existsSync(path.join(folder, "manifest.json")), "--out <dir> must write <dir>/trellis-browser-ext/");
  assert.ok(fs.existsSync(zip));
  assert.ok(!fs.existsSync(path.join(folder, "voice")));
});
