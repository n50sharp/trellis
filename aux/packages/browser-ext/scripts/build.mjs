#!/usr/bin/env node
// Builds dist/trellis-browser-ext/ (load unpacked) and dist/trellis-browser-ext.zip.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { stripTypeScriptTypes } from "node:module";
import { fileURLToPath } from "node:url";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcDir = path.join(pkgRoot, "src");
const staticDir = path.join(pkgRoot, "static");
const distDir = path.join(pkgRoot, "dist");
const unpackedDir = path.join(distDir, "trellis-browser-ext");
const zipPath = path.join(distDir, "trellis-browser-ext.zip");

function parseVersionArg(argv) {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--version" && i + 1 < argv.length) return argv[i + 1];
    if (argv[i].startsWith("--version=")) return argv[i].slice("--version=".length);
  }
  return process.env.TRELLIS_VERSION || "";
}

function toChromeVersion(raw) {
  const m = String(raw || "").trim().replace(/^v/i, "").match(/^(\d+(?:\.\d+){0,3})/);
  return m ? m[1] : "";
}

fs.rmSync(unpackedDir, { recursive: true, force: true });
fs.rmSync(zipPath, { force: true });
fs.mkdirSync(unpackedDir, { recursive: true });

// 1. Copy static assets (manifest.json, sidepanel.html, css, icons).
fs.cpSync(staticDir, unpackedDir, { recursive: true });

const releaseVersion = toChromeVersion(parseVersionArg(process.argv.slice(2)));
if (releaseVersion) {
  const manifestPath = path.join(unpackedDir, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  manifest.version = releaseVersion;
  if (manifest.action && typeof manifest.action === "object") {
    manifest.action.default_title = `Kheira Browser Extension Beta v${releaseVersion}`;
  }
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
}

// 2. The pages' own files the side panel draws with (K21: the review card, mission/static/chat-cards.mjs; K22: the status line's words, assist-status.mjs).
const sharedDir = path.resolve(pkgRoot, "../mission/static");
for (const f of ["chat-cards.mjs", "chat-render.mjs", "chat-render-purify.mjs", "page-kit.mjs", "assist-status.mjs"]) fs.copyFileSync(path.join(sharedDir, f), path.join(unpackedDir, f));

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
