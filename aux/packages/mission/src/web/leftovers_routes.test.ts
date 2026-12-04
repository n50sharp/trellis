// R111 (Kheira v1.0.4): GET /mission/api/leftovers and POST /mission/api/leftovers/clean (the routes the agent tool calls),
// and the owner's rule that there is NO page button for it (new design principle: the agent does the work).

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, test } from "node:test";
import { createLeftoversService, createLocalLeftovers, type LeftoverClearers, type LeftoverSources } from "../cleanup/index.ts";
import { createMissionHandler } from "./routes.ts";
import type { MissionWebService } from "./types.ts";

const servers: http.Server[] = [];
afterEach(async () => {
  while (servers.length) await new Promise<void>((r) => servers.pop()!.close(() => r()));
});

function fixture() {
  const live = new Set<string>(["p-app", "x-tab"]);
  const slots = [{ slot_id: "s1", pane_id: "p-gone" }];
  const closed: string[] = [];
  const sources: LeftoverSources = {
    machine: "ryzen",
    livePanes: () => live,
    canvasSlots: () => slots,
    missionApps: () => [
      { pane_id: "p-app", mission_id: "m-done", finished: true, opened_by: "mission", label: "God's Eye View" },
      { pane_id: "x-tab", mission_id: "", finished: true, opened_by: "attached", label: "Attached tab" },
    ],
  };
  const clearers: LeftoverClearers = {
    canvas_slot: (it) => { slots.splice(slots.findIndex((s) => s.slot_id === it.ref), 1); },
    mission_app: (it) => { closed.push(it.ref); live.delete(it.ref); },
  };
  const cleanup = createLeftoversService({ local: createLocalLeftovers({ sources, clearers }) });
  const svc = { cleanup } as unknown as MissionWebService & { cleanup: typeof cleanup };
  return { svc, closed, slots };
}

async function serve(svc: MissionWebService | null, login?: string): Promise<string> {
  const handler = createMissionHandler({ getService: () => svc });
  const server = http.createServer((req, res) => {
    void handler.handle(req, res).then((done) => { if (!done) { res.writeHead(404); res.end(); } });
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  void login;
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

test("GET /mission/api/leftovers lists every machine's leftovers grouped by machine", async () => {
  const { svc } = fixture();
  const base = await serve(svc);
  const res = await fetch(`${base}/mission/api/leftovers`);
  assert.equal(res.status, 200);
  const body = (await res.json()) as { machines: Array<{ machine: string; items: Array<{ id: string; dead: boolean; opened_by: string }> }> };
  assert.equal(body.machines.length, 1);
  assert.equal(body.machines[0]!.machine, "ryzen");
  assert.deepEqual(body.machines[0]!.items.map((i) => [i.id, i.dead, i.opened_by]).sort(), [
    ["ryzen:canvas_slot:s1", true, "mission"],
    ["ryzen:mission_app:p-app", false, "mission"],
    ["ryzen:mission_app:x-tab", false, "attached"],
  ]);
});

test("POST /mission/api/leftovers/clean: dead refs go, live apps wait for the owner's yes, an attached tab needs its name, and it is recorded with who", async () => {
  const { svc, closed, slots } = fixture();
  const base = await serve(svc);
  const post = async (b: unknown) => {
    const res = await fetch(`${base}/mission/api/leftovers/clean`, { method: "POST", headers: { "content-type": "application/json", "trellis-login": "cheng" }, body: JSON.stringify(b) });
    return { status: res.status, body: (await res.json()) as { cleared: Array<{ id: string }>; skipped: Array<{ id: string; reason: string }> } };
  };
  const all = ["ryzen:canvas_slot:s1", "ryzen:mission_app:p-app", "ryzen:mission_app:x-tab"];

  const a = await post({ ids: all });
  assert.equal(a.status, 200);
  assert.deepEqual(a.body.cleared.map((c) => c.id), ["ryzen:canvas_slot:s1"]);
  assert.equal(a.body.skipped.length, 2);
  assert.deepEqual(closed, []);
  assert.equal(slots.length, 0);

  const b = await post({ ids: all, approved: true });
  assert.deepEqual(b.body.cleared.map((c) => c.id), ["ryzen:mission_app:p-app"]);
  assert.deepEqual(closed, ["p-app"], "the attached tab stays open although approved");

  const c = await post({ ids: all, approved: true, named: ["ryzen:mission_app:x-tab"] });
  assert.deepEqual(c.body.cleared.map((x) => x.id), ["ryzen:mission_app:x-tab"]);
  assert.deepEqual(closed, ["p-app", "x-tab"]);

  const hist = await (await fetch(`${base}/mission/api/leftovers`)).json();
  assert.deepEqual((hist as { machines: Array<{ items: unknown[] }> }).machines[0]!.items, []);
  const rec = svc.cleanup!.history();
  assert.deepEqual(rec.map((r) => r.by), ["human:cheng", "human:cheng", "human:cheng"]);
});

test("the leftovers routes: 400 without ids, 405 on the wrong method, 503 where the node has no clean-up service", async () => {
  const { svc } = fixture();
  const base = await serve(svc);
  const noIds = await fetch(`${base}/mission/api/leftovers/clean`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids: [] }) });
  assert.equal(noIds.status, 400);
  assert.equal((await fetch(`${base}/mission/api/leftovers`, { method: "POST", body: "{}" })).status, 405);
  assert.equal((await fetch(`${base}/mission/api/leftovers/clean`)).status, 405);
  const bare = await serve({} as MissionWebService);
  assert.equal((await fetch(`${bare}/mission/api/leftovers`)).status, 503);
});

test("no page UI: nothing under static/ calls the leftovers routes or carries a clean-up button (the agent does the work)", () => {
  const dir = path.resolve(fileURLToPath(new URL("../../static", import.meta.url)));
  const hits: string[] = [];
  const walk = (d: string): void => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (!/\.(html|mjs|js)$/.test(e.name) || /\.test\.mjs$/.test(e.name)) continue;
      const text = fs.readFileSync(p, "utf8");
      if (/\/mission\/api\/leftovers|data-cleanup-leftovers|id="clean-?up-(btn|button)"/i.test(text)) hits.push(path.relative(dir, p));
    }
  };
  walk(dir);
  assert.deepEqual(hits, []);
});
