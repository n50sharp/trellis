// R198-A2 (card t_07b9f6d7, a1 handoff W1): the destructive chat words act through the REAL wiring. wireUiOverlord sets the chat
// action host (setChatActionHost) from the mission service and the core's node.restart; a delete word in the chat answers a red
// confirm card naming the mission and its runs, and only POST /mission/api/assist/action deletes, through the service.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { FleetDelivery } from "./fleet.ts";
import { wireUiOverlord } from "./wire_ui_overlord.ts";

class Core {
  calls: Array<{ method: string; params: unknown }> = [];
  async call<T>(method: string, params?: unknown): Promise<T> {
    this.calls.push({ method, params });
    if (method === "core.hello") return { node_id: "ov.example.test" } as T;
    if (method === "fleet.status") return { node_id: "ov.example.test", host: "ryzen", nodes: [{ node_id: "n-eff", host: "effibit01", role: "minion", state: "active" }], health: [] } as T;
    if (method === "node.restart") return { ok: true, target: "aux", message: "Restarting." } as T;
    return {} as T;
  }
  subscribe(_kinds: string[], _cb: (d: FleetDelivery) => void) { return () => {}; }
  async ledgerAppend(events: Array<{ kind: string }>) { return events.map((_, i) => ({ event_id: `e${i}`, seq: i + 1, hash: "h" })); }
  async ledgerRead() { return []; }
  async ledgerReadImported() { return []; }
  async reply() {}
}

type Rec = { mission_id: string; name?: string; objective: string; state: string; archived?: boolean; created_at: string };

function missionService() {
  const missions: Rec[] = [
    { mission_id: "m-changi", name: "Changi", objective: "check Changi", state: "done", created_at: "2026-12-01T00:00:00Z" },
    { mission_id: "m-live", name: "Live one", objective: "run", state: "running", created_at: "2026-12-10T00:00:00Z" },
    { mission_id: "m-old", name: "Old", objective: "old", state: "failed", archived: true, created_at: "2026-11-01T00:00:00Z" },
  ];
  const deleted: Array<[string, string | undefined]> = [];
  const archived: Array<[string, string | undefined]> = [];
  return {
    missions, deleted, archived,
    svc: {
      listMissions: (o?: { includeArchived?: boolean }) => missions.filter((m) => o?.includeArchived || !m.archived),
      deleteMission: (id: string, actor?: string) => { deleted.push([id, actor]); const i = missions.findIndex((m) => m.mission_id === id); missions.splice(i, 1); return { deleted: true, mission_id: id }; },
      archiveMission: (id: string, actor?: string) => { archived.push([id, actor]); return { mission: missions.find((m) => m.mission_id === id)! }; },
      unarchiveMission: (id: string) => ({ mission: missions.find((m) => m.mission_id === id)! }),
      cleanupMissions: () => ({ archived: [] }),
      deleteArchivedMissions: () => ({ deleted: 0, mission_ids: [] }),
      // missions.ts missionLineNames: Changi is on its run 3
      missionLineNames: (id: string) => ({ machine: () => undefined, run: () => (id === "m-changi" ? 3 : 1) }),
      missionMachine: async (id: string) => (id === "m-live" ? { node: "n-eff", name: "effibit01" } : null),
    },
  };
}

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r198a2-ov-"));
  const port = new Core();
  const ms = missionService();
  const ui = wireUiOverlord({
    port: port as never, append: async () => [], router: ms.svc, ledger: port as never, fleetStatus: () => port.call("fleet.status", {}),
    config: {}, onError: (e: unknown) => { throw e; }, configDir: dir, stateDir: dir,
  } as never);
  const server = http.createServer((req, res) => void ui.http(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api`;
  const H = { "content-type": "application/json", "Trellis-Login": "alice" };
  const post = (p: string, body: Record<string, unknown>) => fetch(`${base}${p}`, { method: "POST", headers: H, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: (await r.json()) as any }));
  const close = async () => { server.close(); await ui(); fs.rmSync(dir, { recursive: true, force: true }); };
  return { port, ms, post, close };
}

test("R198-A2 W1: 'delete Changi' -> red confirm card with its 3 runs -> the red button deletes through the mission service", async () => {
  const t = await setup();
  try {
    const said = await t.post("/assist", { screen: "operate", text: "delete Changi" });
    assert.equal(said.status, 200, JSON.stringify(said.body));
    assert.equal(said.body.say, 'Delete "Changi" and its 3 runs? This cannot be undone.');
    const card = said.body.confirm;
    assert.ok(card, "a confirm card, not the menu line");
    assert.equal(card.danger, true);
    assert.equal(card.runs, 3);
    assert.deepEqual(card.target, { kind: "mission", id: "m-changi", name: "Changi" });
    assert.deepEqual(t.ms.deleted, [], "the words alone never act");
    const done = await t.post("/assist/action", { action_id: card.action_id, decision: "confirm" });
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.equal(done.body.state, "done");
    assert.deepEqual(t.ms.deleted, [["m-changi", "human:alice"]]);
    // a second click finds it closed and never deletes twice
    const again = await t.post("/assist/action", { action_id: card.action_id, decision: "confirm" });
    assert.equal(again.status, 409);
    assert.equal(t.ms.deleted.length, 1);
  } finally { await t.close(); }
});

test("R198-A2 W1: a running mission is refused in words; restart agents on a machine names its running mission and restarts through node.restart", async () => {
  const t = await setup();
  try {
    const live = await t.post("/assist", { screen: "operate", text: "delete the Live one mission" });
    assert.match(live.body.say, /"Live one" is running\. Stop it first/);
    assert.equal(live.body.confirm, undefined);
    const r = await t.post("/assist", { screen: "operate", text: "restart the agents on effibit01" });
    assert.equal(r.body.say, "Restart the agents on effibit01? 1 running mission stops.");
    const ok = await t.post("/assist/action", { action_id: r.body.confirm.action_id, decision: "confirm" });
    assert.equal(ok.body.state, "done", JSON.stringify(ok.body));
    const restart = t.port.calls.find((c) => c.method === "node.restart");
    assert.deepEqual(restart?.params, { target: "aux", node: "n-eff", reason: "owner asked in the chat (by alice)" });
  } finally { await t.close(); }
});
