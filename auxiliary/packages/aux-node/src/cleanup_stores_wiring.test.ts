// R111b: the five more kinds of leftovers (canvas slot, window row, exploring/watching session, ended approval, stuck chat) through the
// real node wiring: real startMissions (overlord, so wireUiOverlord registers the canvas and chat stores), real chat approvals, real canvas
// server + mountMissionHttp, HTTP GET /mission/api/leftovers and POST .../clean, the agent bus handlers. Only the pane list and the
// sessions store (the learn wiring needs a real browser) are stand-ins.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { mock, test } from "node:test";

import { startCanvasServer } from "../../canvas/src/server/index.ts";
import type { CoreBridge } from "../../canvas/src/server/types.ts";
import { createChatApprovals } from "../../mission/src/assist/approvals.ts";
import type { FleetDelivery } from "./fleet.ts";
import { BUS_EXTENSION_METHODS } from "./agents.ts";
import { setCleanupStore, type SessionRef } from "./cleanup_hook.ts";
import { mountMissionHttp, startMissions, type MissionsCorePort, type MissionsHandle } from "./missions.ts";

class FakeCore implements MissionsCorePort {
  ledger: Array<{ seq: number; event_id: string; kind: string; ts: string; payload: Record<string, unknown> }> = [];
  async hello() { return { role: "overlord", node_id: "a" }; }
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

function reqRaw(sock: string, method: string, p: string, body?: unknown): { done: Promise<{ status: number; json: any }>; abort(): void } {
  const data = body === undefined ? undefined : JSON.stringify(body);
  let r!: http.ClientRequest;
  const done = new Promise<{ status: number; json: any }>((resolve, reject) => {
    r = http.request(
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
  return { done, abort: () => r.destroy() };
}
const req = (sock: string, method: string, p: string, body?: unknown) => reqRaw(sock, method, p, body).done;

interface Item { id: string; kind: string; dead: boolean; text?: string }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function boot(opts: { chatTurnLimitMs?: number; hangTurn?: boolean } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleanup-stores-"));
  fs.mkdirSync(path.join(dir, "agents"));
  fs.writeFileSync(path.join(dir, "agents", "overlord.toml"), 'persona = "p"\nrole = "overlord"\nmodel = "m-old"\ntoolsets = []\n');
  const sock = path.join(dir, "canvas.sock");
  const canvas = await startCanvasServer({ core: bridge, socketPath: sock });
  const core = new FakeCore();
  const panes: Array<Record<string, unknown>> = [{ pane_id: "p-live", source: "agent", title: "Live" }];
  const closed: string[] = [];
  const localPanes = {
    list: () => panes,
    open: async () => ({ pane: { pane_id: "x" } }),
    close: async (id: string) => { closed.push(id); const i = panes.findIndex((p) => p["pane_id"] === id); if (i >= 0) panes.splice(i, 1); },
  };
  const chatApprovals = createChatApprovals({ decide: async () => ({}) });
  const sessions: SessionRef[] = [];
  const ended: string[] = [];
  const pending: Array<() => void> = [];
  const restoreSessions = setCleanupStore("sessions", {
    sessions: () => sessions.slice(),
    end: async (id) => { ended.push(id); const i = sessions.findIndex((s) => s.session_id === id); if (i >= 0) sessions.splice(i, 1); },
  });
  const turn = opts.hangTurn ? () => new Promise<{ text: string }>((r) => pending.push(() => r({ text: '{"say":"late","patch":null}' }))) : async () => ({ text: '{"say":"ok","patch":null}' });
  const missions = (await startMissions({
    core: null, missionsCore: core, pollMs: 60_000, configDir: dir, stateDir: dir, localPanes: localPanes as never,
    chatApprovals, ...(opts.chatTurnLimitMs ? { chatTurnLimitMs: opts.chatTurnLimitMs } : {}), runTurn: turn,
  } as never)) as MissionsHandle;
  mountMissionHttp(canvas, missions);
  await missions.cleanup!.firstSweep;
  const items = async (): Promise<Item[]> => {
    const rep = await req(sock, "GET", "/mission/api/leftovers");
    assert.equal(rep.status, 200, JSON.stringify(rep.json));
    return (rep.json.machines[0].items ?? []) as Item[];
  };
  const logLines = (): Array<Record<string, any>> => {
    const f = path.join(dir, "cleanup-log.jsonl");
    return fs.existsSync(f) ? fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  };
  const slotsOf = async (m: string) => (await req(sock, "GET", `/mission/api/missions/${m}/canvas-state`)).json;
  const stop = async () => {
    for (const f of pending) f();
    restoreSessions();
    await missions.close();
    await canvas.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { dir, sock, missions, panes, closed, chatApprovals, sessions, ended, items, logLines, slotsOf, stop };
}

test("a) the canvas slot on a gone window is found and cleared; a slot of a live window stays; a second slot is refused", async () => {
  const t = await boot();
  try {
    const set = (m: string, slot: string, pane: string) => req(t.sock, "POST", `/mission/api/missions/${m}/canvas-state`, { op: "slot", slot, key: `a\0${pane}` });
    assert.equal((await set("m1", "main", "p-gone")).status, 200);
    assert.equal((await set("m1", "second", "p-live")).status, 400, "R180 item 6: there is one canvas, no second slot");
    const found = (await t.items()).filter((i) => i.kind === "canvas_slot");
    assert.equal(found.length, 1, JSON.stringify(found));
    assert.equal(found[0]!.dead, true);
    assert.match(found[0]!.text ?? "", /p-gone/);
    const cleared = await t.missions.cleanup!.local.sweep();
    assert.equal(cleared.filter((c) => c.kind === "canvas_slot").length, 1);
    assert.deepEqual((await t.slotsOf("m1")).slots, {}, "the dead slot is forgotten");
    assert.deepEqual((await t.items()).filter((i) => i.kind === "canvas_slot"), []);
    assert.equal((await set("m1", "main", "p-live")).status, 200);
    assert.deepEqual((await t.items()).filter((i) => i.kind === "canvas_slot"), [], "a slot of a live window is not a leftover");
    await t.missions.cleanup!.local.sweep();
    assert.deepEqual((await t.slotsOf("m1")).slots, { main: "a\0p-live" }, "the live one stays");
    assert.equal(t.logLines().filter((l) => JSON.stringify(l).includes("canvas_slot")).length, 1, "recorded once");
    await t.missions.cleanup!.local.sweep();
    assert.equal(t.logLines().filter((l) => JSON.stringify(l).includes("canvas_slot")).length, 1, "a second sweep records nothing more");
  } finally { await t.stop(); }
});

test("b) an owner window row of a gone window is found and cleared by POST clean; a row of a live window stays", async () => {
  const t = await boot();
  try {
    const add = (pane: string) => req(t.sock, "POST", "/mission/api/missions/m1/canvas-state", { op: "add_pane", pane: { pane_id: pane, node_id: "a", title: `T-${pane}` } });
    assert.equal((await add("p-gone")).status, 200);
    assert.equal((await add("p-live")).status, 200);
    const found = (await t.items()).filter((i) => i.kind === "minion_pane_row");
    assert.equal(found.length, 1, JSON.stringify(found));
    assert.equal(found[0]!.dead, true);
    const res = await req(t.sock, "POST", "/mission/api/leftovers/clean", { ids: [found[0]!.id] });
    assert.equal(res.json.cleared.length, 1, JSON.stringify(res.json));
    assert.deepEqual((await t.slotsOf("m1")).owner_panes.map((p: any) => p.pane_id), ["p-live"]);
    assert.deepEqual((await t.items()).filter((i) => i.kind === "minion_pane_row"), []);
    assert.equal(t.logLines().filter((l) => JSON.stringify(l).includes("minion_pane_row")).length, 1);
  } finally { await t.stop(); }
});

test("c) a stuck session (its window is gone, or past its limit plus grace) is ended through the store; a healthy one is untouched", async () => {
  const t = await boot();
  try {
    t.sessions.push(
      { session_id: "s-gone", kind: "explore", pane_id: "p-gone", ends_ms: Date.now() + 600_000 },
      { session_id: "s-late", kind: "watch", pane_id: "p-live", ends_ms: Date.now() - 120_000 },
      { session_id: "s-ok", kind: "explore", pane_id: "p-live", ends_ms: Date.now() + 600_000 },
    );
    const found = (await t.items()).filter((i) => i.kind === "explore_session" || i.kind === "watch_session");
    assert.deepEqual(found.map((i) => i.kind).sort(), ["explore_session", "watch_session"], JSON.stringify(found));
    assert.ok(found.every((i) => i.dead));
    await t.missions.cleanup!.local.sweep();
    assert.deepEqual(t.ended.sort(), ["s-gone", "s-late"]);
    assert.deepEqual(t.sessions.map((s) => s.session_id), ["s-ok"]);
    assert.deepEqual((await t.items()).filter((i) => /session/.test(i.kind)), []);
    assert.equal(t.logLines().filter((l) => /_session/.test(JSON.stringify(l))).length, 2);
  } finally { await t.stop(); }
});

test("d) an approval whose window is gone is found and cancelled; one of a live window stays pending", async () => {
  const t = await boot();
  try {
    const n = (id: string, pane: string) => ({ request_id: id, state: "pending" as const, pane_id: pane, step: 1, kind: "click", label: "x", summary: "x", wait_ms: 1000, deadline: Date.now() + 1000 });
    t.chatApprovals.notice(n("r1", "p-gone") as never);
    t.chatApprovals.notice(n("r2", "p-live") as never);
    const found = (await t.items()).filter((i) => i.kind === "approval");
    assert.equal(found.length, 1, JSON.stringify(found));
    assert.equal(found[0]!.dead, true);
    await t.missions.cleanup!.local.sweep();
    const state = (id: string) => (t.chatApprovals.messages().find((m) => m.approval.request_id === id) as any)?.approval.state;
    assert.equal(state("r1"), "cancelled");
    assert.equal(state("r2"), "pending");
    assert.deepEqual((await t.items()).filter((i) => i.kind === "approval"), []);
    assert.equal(t.logLines().filter((l) => JSON.stringify(l).includes('"approval"')).length, 1);
  } finally { await t.stop(); }
});

test("e) a chat marked working past the turn limit is found and its working mark cleared; a chat within the limit is untouched", async () => {
  // The limit is far above any real run time, and the clock jump past it is made with a mocked Date: no real wait decides the outcome
  // (a 400 ms real limit plus sleep(150)/sleep(500) lost the race on a loaded machine: the chat was already past the limit, or not yet marked).
  const LIMIT = 60_000;
  const t = await boot({ chatTurnLimitMs: LIMIT, hangTurn: true });
  const ask = reqRaw(t.sock, "POST", "/mission/api/assist", { screen: "team", text: "hello", session_id: "chat-stuck" });
  ask.done.catch(() => {});
  try {
    const working = async () => (await req(t.sock, "GET", "/mission/api/assist?screen=team&session_id=chat-stuck")).json?.working === true;
    // wait for the real signal (the turn has started and the chat is marked), not for a guessed delay
    const deadline = Date.now() + 15_000;
    while (!(await working()) && Date.now() < deadline) await sleep(20);
    assert.equal(await working(), true, "the turn that never answers keeps the chat marked working");
    assert.deepEqual((await t.items()).filter((i) => i.kind === "chat_working"), [], "within the limit: nothing to clean");
    mock.timers.enable({ apis: ["Date"], now: Date.now() + LIMIT + 1_000 });
    const found = (await t.items()).filter((i) => i.kind === "chat_working");
    assert.equal(found.length, 1, JSON.stringify(found));
    assert.equal(found[0]!.dead, true);
    await t.missions.cleanup!.local.sweep();
    assert.equal(await working(), false, "the working mark is off");
    assert.deepEqual((await t.items()).filter((i) => i.kind === "chat_working"), []);
    assert.equal(t.logLines().filter((l) => JSON.stringify(l).includes("chat_working")).length, 1);
  } finally { mock.timers.reset(); ask.abort(); await t.stop(); }
});

test("f) the sweep never closes a live app; it goes only on POST clean with approved:true", async () => {
  const t = await boot();
  try {
    t.panes.push({ pane_id: "p-app", source: "mission_task", mission_id: "m-done", app: "https://shop.example", title: "Shop" });
    await t.missions.cleanup!.local.sweep();
    await t.missions.cleanup!.local.sweep();
    assert.deepEqual(t.closed, []);
    const apps = (await t.items()).filter((i) => i.kind === "mission_app");
    assert.equal(apps.length, 1);
    assert.equal((await req(t.sock, "POST", "/mission/api/leftovers/clean", { ids: [apps[0]!.id] })).json.cleared.length, 0);
    assert.deepEqual(t.closed, []);
    assert.equal((await req(t.sock, "POST", "/mission/api/leftovers/clean", { ids: [apps[0]!.id], approved: true })).json.cleared.length, 1);
    assert.deepEqual(t.closed, ["p-app"]);
  } finally { await t.stop(); }
});

test("g) every kind cleanup.list returns on the agent bus is served by the bus handlers already in BUS_EXTENSION_METHODS", async () => {
  const t = await boot();
  try {
    await req(t.sock, "POST", "/mission/api/missions/m1/canvas-state", { op: "slot", slot: "main", key: "a\0p-gone" });
    await req(t.sock, "POST", "/mission/api/missions/m1/canvas-state", { op: "add_pane", pane: { pane_id: "p-gone2", node_id: "a" } });
    t.sessions.push({ session_id: "s-gone", kind: "watch", pane_id: "p-gone", ends_ms: Date.now() + 600_000 });
    t.chatApprovals.notice({ request_id: "r1", state: "pending", pane_id: "p-gone", step: 1, kind: "click", label: "x", summary: "x", wait_ms: 1000, deadline: Date.now() + 1000 } as never);
    t.panes.push({ pane_id: "p-app", source: "mission_task", mission_id: "m-done", app: "https://shop.example", title: "Shop" });
    const h = t.missions.busHandlers!;
    for (const m of ["cleanup.list", "cleanup.clean"]) {
      assert.ok(typeof h[m] === "function", `${m} handler exists`);
      assert.ok((BUS_EXTENSION_METHODS as readonly string[]).includes(m), `${m} is listed`);
    }
    const listed = (await h["cleanup.list"]!("agent", {})) as { machines: Array<{ items: Item[] }> };
    const kinds = new Set(listed.machines.flatMap((m) => m.items.map((i) => i.kind)));
    for (const k of ["canvas_slot", "minion_pane_row", "watch_session", "approval", "mission_app"]) assert.ok(kinds.has(k), `${k} is listed: ${[...kinds].join(",")}`);
    const ids = listed.machines.flatMap((m) => m.items.filter((i) => i.dead).map((i) => i.id));
    const done = (await h["cleanup.clean"]!("agent", { ids, approved: true })) as { cleared: unknown[] };
    assert.equal(done.cleared.length, ids.length, "each dead kind clears through the bus handler");
  } finally { await t.stop(); }
});
