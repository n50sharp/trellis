// R111 rework 2: the overlord's clean-up judges a card's window on the machine it belongs to, never calls a planned/blocked/judging
// mission finished, and lists and closes a minion's live app of a finished mission over the fleet channel (terminal.run cleanup_op).
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { startCanvasServer } from "../../canvas/src/server/index.ts";
import type { CoreBridge } from "../../canvas/src/server/types.ts";
import { createCleanupMinion, createNodeCleanup } from "../../mission/src/cleanup/index.ts";
import { cleanupOutHook } from "./cleanup_hook.ts";
import type { FleetDelivery } from "./fleet.ts";
import { mountMissionHttp, startMissions, type MissionsCorePort, type MissionsHandle } from "./missions.ts";

type Cb = { kinds: string[]; cb: (d: FleetDelivery) => void };

/** The overlord's core plus one fake minion machine that answers terminal.run cleanup_op like a real node would. */
class FakeCore implements MissionsCorePort {
  ledger: Array<{ seq: number; event_id: string; kind: string; ts: string; payload: Record<string, unknown> }> = [];
  cbs: Cb[] = [];
  minionPanes: Array<{ pane_id: string; source?: string; mission_id?: string; title?: string }> = [];
  minionClosed: string[] = [];
  sends: Array<{ to?: string; payload: Record<string, unknown> }> = [];
  private minion = (() => {
    let unfinished: Set<string> | null = null;
    const cleanup = createNodeCleanup({
      machine: "minion-host",
      panes: () => this.minionPanes,
      closePane: async (id) => { this.minionClosed.push(id); this.minionPanes.splice(this.minionPanes.findIndex((p) => p.pane_id === id), 1); },
      missionRunning: (id) => (unfinished === null ? true : id ? unfinished.has(id) : unfinished.size > 0),
    });
    return createCleanupMinion({
      local: cleanup.local,
      panes: () => cleanup.livePaneIds(),
      setUnfinished: (ids) => { unfinished = ids ? new Set(ids) : null; },
      // wire_ui_overlord.ts hands a terminal.out carrying cleanup_result to the hook; there is no UI wire in this test
      send: async (_kind, payload) => { cleanupOutHook()?.(payload, "n2"); },
      onError: (e) => { throw e; },
    });
  })();
  async hello() { return { role: "overlord", node_id: "ov" }; }
  async call<T>(method: string, params?: unknown): Promise<T> {
    if (method === "fleet.status") return { nodes: [{ node_id: "n2", name: "Laptop", state: "active" }, { node_id: "n3", name: "Silent", state: "active" }] } as T;
    if (method === "fleet.send") {
      const m = params as { kind: string; to?: string; payload: Record<string, unknown> };
      this.sends.push({ to: m.to, payload: m.payload });
      if (m.to === "n2" && this.minion.handles(m.payload)) await this.minion.handle(m.payload);
      return {} as T;
    }
    throw new Error(`unexpected ${method}`);
  }
  subscribe(kinds: string[], cb: (d: FleetDelivery) => void) { const c = { kinds, cb }; this.cbs.push(c); return () => { this.cbs = this.cbs.filter((x) => x !== c); }; }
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

async function boot(core: FakeCore, dir: string, panes: unknown[]) {
  const sock = path.join(dir, "canvas.sock");
  const canvas = await startCanvasServer({ core: bridge, socketPath: sock });
  const localPanes = { list: () => panes, open: async () => ({ pane: { pane_id: "x" } }), close: async () => {} };
  const missions = (await startMissions({ core: null, missionsCore: core, pollMs: 60_000, cleanupTimeoutMs: 200, stateDir: dir, localPanes: localPanes as never })) as MissionsHandle;
  mountMissionHttp(canvas, missions);
  return { sock, missions, stop: async () => { await missions.close(); await canvas.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

const mission = (id: string, state: "draft" | "planned") => [
  { kind: "mission_created", payload: { mission_id: id, text: id, objective: "o", success_criteria: ["c"], scope: "", apps: [], constraints: [], interests: [], state: "draft" } },
  ...(state === "planned" ? [{ kind: "mission_planned", payload: { mission_id: id, revision: 1, planned_by: "overlord", steps: [{ step_no: 1, assignee: "minion:n2", instruction: "look" }] } }] : []),
];

test("a planned (not finished) mission's card keeps its window id even when the main machine has no such window; it is never auto-cleared", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleanup-live-"));
  const core = new FakeCore();
  await core.ledgerAppend([
    ...mission("m-plan", "planned"),
    { kind: "task_assigned", payload: { task_id: "t1", mission_id: "m-plan", title: "steps", assignee: "minion:n2", idempotency_key: "t1" } },
    { kind: "pane_action", payload: { pane_id: "p-minion", task_id: "t1", mission_id: "m-plan", summary: "click" } },
  ]);
  const app = await boot(core, dir, []);
  try {
    await app.missions.poll();
    await app.missions.cleanup!.firstSweep;
    await app.missions.cleanup!.local.sweep();
    assert.equal(fs.existsSync(path.join(dir, "cleared-card-panes.json")), false, "nothing was cleared");
    assert.equal(core.sends.length, 0, "an unfinished mission's card is not even checked on its machine");
  } finally {
    await app.stop();
  }
});

test("a finished mission's card on a minion is judged against that minion's own windows: gone clears, alive stays, a silent minion is never judged", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleanup-remote-"));
  const core = new FakeCore();
  core.minionPanes.push({ pane_id: "p-alive", source: "mission_task", mission_id: "m-old", title: "Shop" });
  await core.ledgerAppend([
    // m-old is not in the store at all: gone / finished
    { kind: "task_assigned", payload: { task_id: "t-gone", mission_id: "m-old", title: "a", assignee: "minion:n2", idempotency_key: "t-gone" } },
    { kind: "pane_action", payload: { pane_id: "p-gone", task_id: "t-gone", mission_id: "m-old", summary: "click" } },
    { kind: "task_assigned", payload: { task_id: "t-alive", mission_id: "m-old", title: "b", assignee: "minion:n2", idempotency_key: "t-alive" } },
    { kind: "pane_action", payload: { pane_id: "p-alive", task_id: "t-alive", mission_id: "m-old", summary: "click" } },
    { kind: "task_assigned", payload: { task_id: "t-silent", mission_id: "m-old", title: "c", assignee: "minion:n3", idempotency_key: "t-silent" } },
    { kind: "pane_action", payload: { pane_id: "p-silent", task_id: "t-silent", mission_id: "m-old", summary: "click" } },
  ]);
  const app = await boot(core, dir, []);
  try {
    await app.missions.poll();
    await app.missions.cleanup!.firstSweep;
    const cleared = fs.readFileSync(path.join(dir, "cleared-card-panes.json"), "utf8");
    assert.ok(cleared.includes("t-gone p-gone"), "the window that is gone on its own machine is cleared");
    assert.ok(!cleared.includes("t-alive"), "a window that still exists on the minion is kept");
    assert.ok(!cleared.includes("t-silent"), "a minion that does not answer is never judged");
  } finally {
    await app.stop();
  }
});

test("GET leftovers lists a minion's app of a finished mission under the machine's name; closing it needs the yes and happens on the minion", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleanup-remote2-"));
  const core = new FakeCore();
  core.minionPanes.push({ pane_id: "p-app", source: "mission_task", mission_id: "m-old", title: "Shop" }, { pane_id: "p-live-mission", source: "mission_task", mission_id: "m-plan", title: "Mail" });
  await core.ledgerAppend(mission("m-plan", "planned"));
  const app = await boot(core, dir, []);
  try {
    await app.missions.poll();
    const rep = await req(app.sock, "GET", "/mission/api/leftovers");
    assert.equal(rep.status, 200, JSON.stringify(rep.json));
    const names = rep.json.machines.map((m: { machine: string }) => m.machine);
    assert.ok(names.includes("Laptop"), `grouped by machine: ${names}`);
    const laptop = rep.json.machines.find((m: { machine: string }) => m.machine === "Laptop");
    assert.deepEqual(laptop.items.map((i: { id: string }) => i.id), ["Laptop:mission_app:p-app"], "the planned mission's app is not listed");
    const silent = rep.json.machines.find((m: { machine: string }) => m.machine === "Silent");
    assert.equal(silent.ok, false, "a minion that does not answer is said so");
    const no = await req(app.sock, "POST", "/mission/api/leftovers/clean", { ids: ["Laptop:mission_app:p-app"] });
    assert.equal(no.json.cleared.length, 0);
    assert.deepEqual(core.minionClosed, []);
    const yes = await req(app.sock, "POST", "/mission/api/leftovers/clean", { ids: ["Laptop:mission_app:p-app"], approved: true });
    assert.equal(yes.json.cleared.length, 1, JSON.stringify(yes.json));
    assert.deepEqual(core.minionClosed, ["p-app"]);
  } finally {
    await app.stop();
  }
});
