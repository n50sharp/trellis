import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("build outputs dist/trellis-browser-ext/ (unpacked) and dist/trellis-browser-ext.zip", () => {
  execFileSync(process.execPath, [path.join(pkgRoot, "scripts/build.mjs")], {
    cwd: pkgRoot,
    stdio: "pipe",
  });

  const unpacked = path.join(pkgRoot, "dist/trellis-browser-ext");
  const zipFile = path.join(pkgRoot, "dist/trellis-browser-ext.zip");

  for (const rel of [
    "manifest.json",
    "background.js",
    "sidepanel.html",
    "sidepanel.css",
    "ember.css",
    "sidepanel.js",
    "protocol.js",
    "debugger_driver.js",
    "session_client.js",
    "assets/icon-16.png",
    "assets/icon-128.png",
  ]) {
    assert.ok(fs.existsSync(path.join(unpacked, rel)), `missing build output: ${rel}`);
  }

  assert.ok(fs.existsSync(zipFile), "missing trellis-browser-ext.zip");
  assert.ok(fs.statSync(zipFile).size > 500, "zip file should be non-empty");
});

test("build --version stamps manifest version and action.default_title while keeping name", () => {
  execFileSync(process.execPath, [path.join(pkgRoot, "scripts/build.mjs"), "--version", "v0.10.1-beta"], {
    cwd: pkgRoot,
    stdio: "pipe",
  });

  const manifest = JSON.parse(fs.readFileSync(path.join(pkgRoot, "dist/trellis-browser-ext/manifest.json"), "utf8"));
  assert.equal(manifest.version, "0.10.1");
  assert.equal(manifest.name, "Trellis Browser Extension Beta");
  assert.equal(manifest.action?.default_title, "Trellis Browser Extension Beta v0.10.1");
});
