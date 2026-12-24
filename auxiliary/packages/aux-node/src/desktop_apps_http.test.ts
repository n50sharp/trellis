// v1.4.0 cu8e (design 6.2; 11b Q4, Q8): the apps the owner chose Always allow for, listed with Ask again. Real consent store
// (cu8's fileConsentStore) in a temp dir, a real HTTP server, no network beyond loopback.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";

import { fileConsentStore, type AllowedApp } from "../../pane/src/desktop/consent.ts";
import { nodeDesktopAppsHttp, setNodeDesktopApps } from "./desktop_apps_http.ts";

const dirs: string[] = [];
const servers: http.Server[] = [];
afterEach(async () => {
  setNodeDesktopApps(null);
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const NOTEPAD: AllowedApp = { app_id: "aumid:microsoft.windowsnotepad_8wekyb3d8bbwe!app", name: "Notepad", kind: "aumid", since: "2026-12-20T09:00:00.000Z", by: "mission:m1" };
const PAINT: AllowedApp = { app_id: "exe:c:\\tools\\paint.exe", name: "Paint", kind: "exe", since: "2026-12-21T10:00:00.000Z", by: "agent:a1" };

async function up(apps: AllowedApp[] = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "desktopapps-"));
  dirs.push(dir);
  const file = path.join(dir, "desktop-apps.json");
  const store = fileConsentStore(file);
  for (const a of apps) store.allow(a);
  const server = http.createServer((req, res) => {
    void nodeDesktopAppsHttp()
      .handle(req, res)
      .then((done) => {
        if (!done) {
          res.statusCode = 418; // "not this module's path"
          res.end();
        }
      });
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const call = (method: string, p: string, body?: unknown) => fetch(`${base}${p}`, { method, ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
  const send = (method: string, p: string, raw: string) => fetch(`${base}${p}`, { method, headers: { "Content-Type": "application/json" }, body: raw });
  return { store, file, call, send };
}

test("GET lists only the Always apps, as {app_id, name, kind, since} and nothing else", async () => {
  const { store, call } = await up([NOTEPAD, PAINT]);
  setNodeDesktopApps(store);
  const r = await call("GET", "/mission/api/desktop/apps");
  assert.equal(r.status, 200);
  const body = (await r.json()) as { apps: Record<string, unknown>[] };
  assert.deepEqual(body.apps, [
    { app_id: NOTEPAD.app_id, name: "Notepad", kind: "aumid", since: NOTEPAD.since },
    { app_id: PAINT.app_id, name: "Paint", kind: "exe", since: PAINT.since },
  ]);
  assert.ok(body.apps.every((a) => !("by" in a)), "who gave the yes (a mission or agent id) is not sent to the page");
});

test("GET with no Always app answers an empty list", async () => {
  const { store, call } = await up();
  setNodeDesktopApps(store);
  const r = await call("GET", "/mission/api/desktop/apps");
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { apps: [] });
});

test("GET reads the file each time: an app added by the chat's Always shows without a restart", async () => {
  const { store, call } = await up();
  setNodeDesktopApps(store);
  assert.deepEqual(((await (await call("GET", "/mission/api/desktop/apps")).json()) as { apps: unknown[] }).apps, []);
  store.allow(NOTEPAD);
  assert.equal(((await (await call("GET", "/mission/api/desktop/apps")).json()) as { apps: unknown[] }).apps.length, 1);
});

test("POST forget removes one app, returns the new list, and the file no longer holds it", async () => {
  const { store, file, call } = await up([NOTEPAD, PAINT]);
  setNodeDesktopApps(store);
  const r = await call("POST", "/mission/api/desktop/apps/forget", { app_id: NOTEPAD.app_id });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { apps: [{ app_id: PAINT.app_id, name: "Paint", kind: "exe", since: PAINT.since }] });
  assert.equal(store.has(NOTEPAD.app_id), false);
  assert.equal(store.has(PAINT.app_id), true);
  assert.doesNotMatch(fs.readFileSync(file, "utf8"), /notepad/i);
});

test("POST forget of an app that is not listed is 404 and changes nothing", async () => {
  const { store, call } = await up([NOTEPAD]);
  setNodeDesktopApps(store);
  const r = await call("POST", "/mission/api/desktop/apps/forget", { app_id: "exe:c:\\nope.exe" });
  assert.equal(r.status, 404);
  assert.equal(((await r.json()) as { error: { code: string } }).error.code, "E_NOT_FOUND");
  assert.equal(store.list().length, 1);
});

test("POST forget without an app_id, or with a body that is not a small JSON object, is 400", async () => {
  const { store, call, send } = await up([NOTEPAD]);
  setNodeDesktopApps(store);
  assert.equal((await call("POST", "/mission/api/desktop/apps/forget", {})).status, 400);
  assert.equal((await call("POST", "/mission/api/desktop/apps/forget", { app_id: 7 })).status, 400);
  assert.equal((await send("POST", "/mission/api/desktop/apps/forget", "not json")).status, 400);
  assert.equal((await send("POST", "/mission/api/desktop/apps/forget", JSON.stringify({ app_id: "x".repeat(20_000) }))).status, 400, "a body over the small limit");
  assert.equal(store.list().length, 1);
});

test("no store registered (a node with no desktop): GET and POST answer 404 E_NOT_FOUND", async () => {
  const { call } = await up();
  setNodeDesktopApps(null);
  for (const [m, p, b] of [["GET", "/mission/api/desktop/apps", undefined], ["POST", "/mission/api/desktop/apps/forget", { app_id: "x" }]] as const) {
    const r = await call(m, p, b);
    assert.equal(r.status, 404, `${m} ${p}`);
    assert.equal(((await r.json()) as { error: { code: string } }).error.code, "E_NOT_FOUND");
  }
});

test("there is NO route that adds an app: other methods and paths change nothing", async () => {
  const { store, call } = await up([NOTEPAD]);
  setNodeDesktopApps(store);
  const add = { app_id: PAINT.app_id, name: "Paint", kind: "exe", since: PAINT.since, by: "agent:a1" };
  // wrong method on the two paths: 405 (the list is GET, forget is POST)
  assert.equal((await call("POST", "/mission/api/desktop/apps", add)).status, 405);
  assert.equal((await call("PUT", "/mission/api/desktop/apps", add)).status, 405);
  assert.equal((await call("DELETE", "/mission/api/desktop/apps", add)).status, 405);
  assert.equal((await call("GET", "/mission/api/desktop/apps/forget")).status, 405);
  // a path that would add: this module does not answer it (the chain goes on and ends in the server's 404)
  for (const verb of ["allow", "add", "always", "approve"]) {
    for (const m of ["POST", "PUT"]) assert.equal((await call(m, `/mission/api/desktop/apps/${verb}`, add)).status, 418, `${m} ${verb}`);
  }
  assert.deepEqual(store.list().map((a) => a.app_id), [NOTEPAD.app_id]);
});

test("other paths are not this module's (false, the chain goes on)", async () => {
  const { store, call } = await up([NOTEPAD]);
  setNodeDesktopApps(store);
  assert.equal((await call("GET", "/mission/api/memory/items")).status, 418);
  assert.equal((await call("GET", "/mission/api/desktop")).status, 418);
});
