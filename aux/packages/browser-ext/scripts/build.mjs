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

fs.rmSync(unpackedDir, { recursive: true, force: true });
fs.rmSync(zipPath, { force: true });
fs.mkdirSync(unpackedDir, { recursive: true });

// 1. Copy static assets (manifest.json, sidepanel.html, css, icons).
fs.cpSync(staticDir, unpackedDir, { recursive: true });

// 2. Strip TypeScript types from src/*.ts -> unpackedDir/*.js and rewrite .ts imports to .js.
const tsImportRe = /((?:from|import)\s*\(?\s*["'])(\.{1,2}\/[^"']+)\.ts(["'])/g;
for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
  if (!entry.isFile() || !entry.name.endsWith(".ts") || entry.name.endsWith(".test.ts")) continue;
  const srcPath = path.join(srcDir, entry.name);
  const raw = fs.readFileSync(srcPath, "utf8");
  const stripped = stripTypeScriptTypes(raw, { mode: "strip" }).replace(tsImportRe, "$1$2.js$3");
  const outName = entry.name.replace(/\.ts$/, ".js");
  fs.writeFileSync(path.join(unpackedDir, outName), stripped);
}

// 3. Package dist/trellis-browser-ext.zip.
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
