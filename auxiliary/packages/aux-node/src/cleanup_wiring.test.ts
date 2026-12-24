// R111 rework: the overlord really binds the clean-up service (routes answer, not 503), clears a done mission card's dead
// window on start, closes a finished mission's live app only on the owner's yes, and serves the agent bus handlers.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { startCanvasServer } from "../../canvas/src/server/index.ts";
import type { CoreBridge } from "../../canvas/src/server/types.ts";
import type { FleetDelivery } from "./fleet.ts";
import { BUS_EXTENSION_METHODS } from "./agents.ts";
import { DEFAULT_AGENT_TOOLSETS } from "./skills_home.ts";
import { mountMissionHttp, startMissions, type MissionsCorePort, type MissionsHandle } from "./missions.ts";

class FakeCore implements MissionsCorePort {
  ledger: Array<{ seq: number; event_id: string; kind: string; ts: string; payload: Record<string, unknown> }> = [];
  async hello() { return { role: "overlord", node_id: "a" }; } // the main machine runs the card's task itself (node a)
  async call<T>(method: string): Promise<T> {
    if (method === "fleet.status") return { nodes: [] } as T;
    throw new Error(`unexpected ${method}`);
  }
  subscribe(_kinds: string[], _cb: (d: FleetDelivery) => void) { return () => {}; }
  async ledgerAppend(events: Array<{ kind: string; payload?: unknown }>) {
    return events.map((e) => {
      const seq = this.ledger.length + 1;
      this.ledger.push({ seq, event_id: `ev-${seq}`, kind: e.kind, ts: new Date().toISOString(), payload: (e.payload ?? {}) as Record<string, unknown> });
      return { event_id: `ev-${seq}`, seq, hash: "h" };
    });
  }
  async ledgerRead(from: number, limit: number) { return this.ledger.filter((e) => e.seq >= from).slice(0, limit); }
  async reply() {}
}

const bridge = {
  async fleetStatus() { return { nodes: [] } as never; },
  async publishWatch() { return true; },
  async subscribeLive() { return { close() {} }; },
} as unknown as CoreBridge;

function req(sock: string, method: string, p: string, body?: unknown): Promise<{ status: number; json: any }> {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const r = http.request(
      { socketPath: sock, method, path: p, headers: { "Trellis-Login": "owner", ...(data ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) } : {}) } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => { const text = Buffer.concat(chunks).toString("utf8"); let json: unknown = null; try { json = JSON.parse(text); } catch { /* not json */ } resolve({ status: res.statusCode ?? 0, json }); });
      },
    );
    r.on("error", reject);
    r.end(data);
  });
}

test("the cleanup toolset is a default toolset of the chat agents", () => {
  assert.ok(DEFAULT_AGENT_TOOLSETS.includes("cleanup"));
});

test("overlord: leftovers routes are bound, a done card's dead window clears on start, a live app closes only after approval, bus handlers answer", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleanup-wire-"));
  const sock = path.join(dir, "canvas.sock");
  const canvas = await startCanvasServer({ core: bridge, socketPath: sock });
  const core = new FakeCore();
  const panes = [{ pane_id: "p-app", source: "mission_task", mission_id: "m-done", app: "https://shop.example", title: "Shop" }];
  const closed: string[] = [];
  const localPanes = {
    list: () => panes,
    open: async () => ({ pane: { pane_id: "x" } }),
    close: async (id: string) => { closed.push(id); const i = panes.findIndex((p) => p.pane_id === id); if (i >= 0) panes.splice(i, 1); },
  };
  await core.ledgerAppend([
    { kind: "task_assigned", payload: { task_id: "t1", mission_id: "m-done", title: "steps", assignee: "minion:a", idempotency_key: "t1" } },
    { kind: "pane_action", payload: { pane_id: "p-gone", task_id: "t1", mission_id: "m-done", summary: "click" } },
  ]);
  const missions = (await startMissions({ core: null, missionsCore: core, pollMs: 60_000, stateDir: dir, localPanes: localPanes as never })) as MissionsHandle;
  mountMissionHttp(canvas, missions);
  try {
    await missions.poll();
    await missions.cleanup!.firstSweep;
    const rep = await req(sock, "GET", "/mission/api/leftovers");
    assert.equal(rep.status, 200, JSON.stringify(rep.json));
    const items = rep.json.machines[0].items as Array<{ id: string; kind: string; dead: boolean }>;
    assert.deepEqual(items.map((i) => i.kind), ["mission_app"], "the dead card window is already cleared; the live app waits for a yes");
    assert.ok(fs.readFileSync(path.join(dir, "cleanup-log.jsonl"), "utf8").includes('"card_pane"'), "the automatic clear is recorded");
    assert.ok(fs.readFileSync(path.join(dir, "cleared-card-panes.json"), "utf8").includes("t1 p-gone"));
    const no = await req(sock, "POST", "/mission/api/leftovers/clean", { ids: [items[0]!.id] });
    assert.equal(no.json.cleared.length, 0);
    assert.deepEqual(closed, []);
    const yes = await req(sock, "POST", "/mission/api/leftovers/clean", { ids: [items[0]!.id], approved: true });
    assert.equal(yes.json.cleared.length, 1);
    assert.deepEqual(closed, ["p-app"]);
    assert.ok(missions.busHandlers?.["cleanup.list"] && missions.busHandlers["cleanup.clean"]);
    // the agent manager only serves bus methods listed in BUS_EXTENSION_METHODS: every handler the missions service offers must be listed
    for (const m of Object.keys(missions.busHandlers ?? {})) assert.ok((BUS_EXTENSION_METHODS as readonly string[]).includes(m), `${m} is served on the agent bus`);
  } finally {
    await missions.close();
    await canvas.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
