#!/usr/bin/env node
// Builds dist/trellis-browser-ext/ (load unpacked) and dist/trellis-browser-ext.zip; --out <dir> builds both there instead.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { stripTypeScriptTypes } from "node:module";
import { fileURLToPath } from "node:url";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcDir = path.join(pkgRoot, "src");
const staticDir = path.join(pkgRoot, "static");

function argValue(name) {
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === name && i + 1 < argv.length) return argv[i + 1];
    if (argv[i].startsWith(`${name}=`)) return argv[i].slice(name.length + 1);
  }
  return "";
}

const distDir = path.resolve(argValue("--out") || path.join(pkgRoot, "dist"));
const unpackedDir = path.join(distDir, "trellis-browser-ext");
const zipPath = path.join(distDir, "trellis-browser-ext.zip");

function toChromeVersion(raw) {
  const m = String(raw || "").trim().replace(/^v/i, "").match(/^(\d+(?:\.\d+){0,3})/);
  return m ? m[1] : "";
}

fs.rmSync(unpackedDir, { recursive: true, force: true });
fs.rmSync(zipPath, { force: true });
fs.mkdirSync(unpackedDir, { recursive: true });

// 1. Copy static assets (manifest.json, sidepanel.html, css, icons).
fs.cpSync(staticDir, unpackedDir, { recursive: true });

const releaseVersion = toChromeVersion(argValue("--version") || process.env.TRELLIS_VERSION);
if (releaseVersion) {
  const manifestPath = path.join(unpackedDir, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  manifest.version = releaseVersion;
  if (manifest.action && typeof manifest.action === "object") {
    manifest.action.default_title = `Kheira Browser Extension Beta v${releaseVersion}`;
  }
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
}

// 2. The pages' own files the side panel uses (K21: the review card, mission/static/chat-cards.mjs; K22: the status line's words, assist-status.mjs; V13R: Talk).
const sharedDir = path.resolve(pkgRoot, "../mission/static");
// Talk's modules are copied when present: talk-control.mjs arrives with card v13q, and the side panel tests build from a
// temp mission/static that holds only the other files. build_voice.test.ts checks that a real build has them.
const talk = ["voice.mjs", "voice-player.mjs", "voice-echo.mjs", "talk-control.mjs"].filter((f) => fs.existsSync(path.join(sharedDir, f)));
for (const f of ["chat-cards.mjs", "chat-render.mjs", "chat-render-purify.mjs", "page-kit.mjs", "assist-status.mjs", ...talk]) fs.copyFileSync(path.join(sharedDir, f), path.join(unpackedDir, f));

// Talk's browser files go into voice/: MV3 loads scripts only from the add-on itself. The list is the `web` rows of the voice
// pins, the same ones fetch-voice.sh filled TRELLIS_VOICE_DIR from. All or none: without every file there is no voice/ folder.
const voiceDir = process.env.TRELLIS_VOICE_DIR;
if (voiceDir) {
  const pins = execFileSync(process.execPath, [path.resolve(pkgRoot, "../mission/src/voice/assets.ts"), "manifest"], { encoding: "utf8" });
  const files = pins.split("\n").map((line) => line.split("\t")).filter(([group]) => group === "web")
    .flatMap(([, relPath, , , , , keep]) => keep.split(",").map((k) => path.join(voiceDir, relPath, k)));
  if (files.every((f) => fs.existsSync(f))) {
    fs.mkdirSync(path.join(unpackedDir, "voice"));
    for (const f of files) fs.copyFileSync(f, path.join(unpackedDir, "voice", path.basename(f)));
  }
}

// 3. Strip TypeScript types from src/*.ts -> unpackedDir/*.js; rewrite .ts imports to .js and ../../mission/static/ ones to ./
const tsImportRe = /((?:from|import)\s*\(?\s*["'])(\.{1,2}\/[^"']+)\.ts(["'])/g;
const sharedImportRe = /((?:from|import)\s*\(?\s*["'])\.\.\/\.\.\/mission\/static\/([^"'/]+\.mjs["'])/g;
for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
  if (!entry.isFile() || !entry.name.endsWith(".ts") || entry.name.endsWith(".test.ts")) continue;
  const srcPath = path.join(srcDir, entry.name);
  const raw = fs.readFileSync(srcPath, "utf8");
  const stripped = stripTypeScriptTypes(raw, { mode: "strip" }).replace(tsImportRe, "$1$2.js$3").replace(sharedImportRe, "$1./$2");
  const outName = entry.name.replace(/\.ts$/, ".js");
  fs.writeFileSync(path.join(unpackedDir, outName), stripped);
}

// 4. Package dist/trellis-browser-ext.zip.
try {
  execFileSync("zip", ["-rq", zipPath, "."], { cwd: unpackedDir, stdio: "inherit" });
} catch {
  execFileSync(
    "python3",
    [
      "-c",
      `import pathlib, zipfile, sys
root = pathlib.Path(sys.argv[1])
with zipfile.ZipFile(sys.argv[2], "w", zipfile.ZIP_DEFLATED) as zf:
    for p in sorted(root.rglob("*")):
        if p.is_file():
            zf.write(p, p.relative_to(root).as_posix())`,
      unpackedDir,
      zipPath,
    ],
    { stdio: "inherit" },
  );
}

console.log(`built ${unpackedDir} and ${zipPath}`);
