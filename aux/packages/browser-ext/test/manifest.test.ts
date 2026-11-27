import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const manifestPath = path.resolve(__dirname, "../static/manifest.json");

test("manifest.json is MV3 with least-privilege permissions", () => {
  const raw = fs.readFileSync(manifestPath, "utf8");
  const manifest = JSON.parse(raw);

  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.name, "Trellis Browser Extension Beta");
  assert.equal(manifest.short_name, "Trellis beta");
  assert.ok(manifest.short_name.length <= 12, `short_name exceeds Chrome 12-char limit: ${manifest.short_name.length}`);
  assert.equal(manifest.action?.default_title, "Trellis Browser Extension Beta");
  assert.equal(manifest.side_panel?.default_path, "sidepanel.html");
  assert.equal(manifest.background?.service_worker, "background.js");
  assert.equal(manifest.background?.type, "module");

  const perms = new Set(manifest.permissions ?? []);
  for (const required of ["debugger", "tabs", "sidePanel", "storage"]) {
    assert.ok(perms.has(required), `missing required permission: ${required}`);
  }
  for (const forbidden of ["cookies", "history", "bookmarks", "browsingData", "management", "webRequest"]) {
    assert.ok(!perms.has(forbidden), `forbidden permission present: ${forbidden}`);
  }

  // Host access must NOT be granted broadly upfront; only requested for the paired node origin.
  const hostPerms = manifest.host_permissions ?? [];
  assert.deepEqual(hostPerms, [], "host_permissions must be empty by default");

  const optHosts = manifest.optional_host_permissions ?? [];
  assert.ok(optHosts.includes("https://*/*") || optHosts.includes("http://*/*"), "optional_host_permissions must allow requesting the paired node");
});
