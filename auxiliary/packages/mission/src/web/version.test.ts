// Tests for /mission/api/version and release version resolution.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";
import { pathToFileURL } from "node:url";

import { mountMissionRoutes } from "./routes.ts";
import { defaultAuxManifestPath, resolveReleaseVersion } from "./version.ts";

const tmpDirs: string[] = [];
const servers: http.Server[] = [];

function makeTmpDir(prefix = "trellis-ver-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (s) =>
        new Promise<void>((resolve) => {
          s.closeAllConnections?.();
          s.close(() => resolve());
        }),
    ),
  );
  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveReleaseVersion reads aux_version and core_version from core.hello", async () => {
  const info = await resolveReleaseVersion({
    hello: async () => ({ core_version: "0.10.0", aux_version: "0.10.1" }),
  });
  assert.equal(info.version, "0.10.1");
  assert.deepEqual(info.build, {
    core_version: "0.10.0",
    aux_version: "0.10.1",
    source: "core.hello",
  });
});

test("resolveReleaseVersion falls back to core_version when aux_version is empty and not dev", async () => {
  const info = await resolveReleaseVersion({
    hello: async () => ({ core_version: "v0.10.1", aux_version: "" }),
  });
  assert.equal(info.version, "0.10.1");
  assert.equal(info.build.source, "core.hello");
});

test("resolveReleaseVersion reads active slot version from <releaseRoot>/aux/state.json when core.hello is unavailable", async () => {
  const releaseRoot = makeTmpDir();
  const stateDir = path.join(releaseRoot, "state");
  fs.mkdirSync(path.join(releaseRoot, "aux"), { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(
    path.join(releaseRoot, "aux", "state.json"),
    JSON.stringify({
      current: "b",
      slots: {
        a: { version: "0.10.0", status: "active" },
        b: { version: "0.10.1", status: "probation" },
      },
    }),
  );

  const info = await resolveReleaseVersion({
    coreEndpoint: null,
    stateDir,
    manifestPath: path.join(releaseRoot, "missing-manifest.json"),
  });
  assert.equal(info.version, "0.10.1");
  assert.equal(info.build.source, "release.state");
});

/** A release root with these files, each the release state with that version, asked with the state folder at <root>/state. */
async function versionFrom(files: Record<string, string>): Promise<{ version: string; source: string }> {
  const root = makeTmpDir();
  const stateDir = path.join(root, "state");
  fs.mkdirSync(stateDir);
  for (const [rel, version] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), JSON.stringify({ current: "a", slots: { a: { version, status: "active" } } }));
  }
  const info = await resolveReleaseVersion({ coreEndpoint: null, stateDir, manifestPath: path.join(root, "missing-manifest.json") });
  return { version: info.version, source: info.build.source };
}

test("ax6: the release state in auxiliary gives the version", async () => {
  assert.deepEqual(await versionFrom({ "auxiliary/state.json": "1.5.0" }), { version: "1.5.0", source: "release.state" });
});

test("ax6: with auxiliary and aux both there, auxiliary gives the version", async () => {
  assert.deepEqual(await versionFrom({ "aux/state.json": "1.4.7", "auxiliary/state.json": "1.5.0" }), { version: "1.5.0", source: "release.state" });
});

test("ax6: the release state right beside the state folder gives the version", async () => {
  assert.deepEqual(await versionFrom({ "state.json": "1.5.0" }), { version: "1.5.0", source: "release.state" });
});

test("resolveReleaseVersion reads version from aux bundle manifest.json", async () => {
  const bundleDir = makeTmpDir();
  const manifestPath = path.join(bundleDir, "manifest.json");
  fs.writeFileSync(
    manifestPath,
    JSON.stringify({ v: 1, kind: "aux", version: "0.10.1", files: [] }),
  );

  const info = await resolveReleaseVersion({
    coreEndpoint: null,
    manifestPath,
  });
  assert.equal(info.version, "0.10.1");
  assert.equal(info.build.source, "aux.manifest");
});

test("resolveReleaseVersion returns empty version when no release source exists", async () => {
  const dir = makeTmpDir();
  const info = await resolveReleaseVersion({
    coreEndpoint: null,
    stateDir: path.join(dir, "state"),
    manifestPath: path.join(dir, "manifest.json"),
  });
  assert.equal(info.version, "");
  assert.equal(info.build.source, "none");
});

test("GET /mission/api/version serves {version, build} on overlord routes", async () => {
  const server = http.createServer();
  servers.push(server);
  mountMissionRoutes(server, {
    version: {
      hello: async () => ({ core_version: "0.10.1", aux_version: "0.10.1" }),
    },
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as { port: number };

  const res = await fetch(`http://127.0.0.1:${port}/mission/api/version`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /application\/json/);
  const body = (await res.json()) as { version: string; build: { core_version: string; aux_version: string; source: string } };
  assert.equal(body.version, "0.10.1");
  assert.equal(body.build.core_version, "0.10.1");
  assert.equal(body.build.aux_version, "0.10.1");

  const postRes = await fetch(`http://127.0.0.1:${port}/mission/api/version`, { method: "POST" });
  assert.equal(postRes.status, 405);
});

test("defaultAuxManifestPath resolves manifest.json from both packages/ and node_modules/@trellis/mission layouts", () => {
  const repoRoot = makeTmpDir();
  const repoVersionFile = path.join(repoRoot, "packages", "mission", "src", "web", "version.ts");
  fs.mkdirSync(path.dirname(repoVersionFile), { recursive: true });
  fs.writeFileSync(repoVersionFile, "");
  const repoManifest = path.join(repoRoot, "manifest.json");
  fs.writeFileSync(repoManifest, JSON.stringify({ v: 1, kind: "aux", version: "1.2.0" }));
  assert.equal(defaultAuxManifestPath(pathToFileURL(repoVersionFile)), repoManifest);

  const bundleRoot = makeTmpDir();
  const bundleVersionFile = path.join(
    bundleRoot,
    "node_modules",
    "@trellis",
    "mission",
    "src",
    "web",
    "version.js",
  );
  fs.mkdirSync(path.dirname(bundleVersionFile), { recursive: true });
  fs.writeFileSync(bundleVersionFile, "");
  const bundleManifest = path.join(bundleRoot, "manifest.json");
  fs.writeFileSync(bundleManifest, JSON.stringify({ v: 1, kind: "aux", version: "1.2.0" }));
  assert.equal(defaultAuxManifestPath(pathToFileURL(bundleVersionFile)), bundleManifest);
});
