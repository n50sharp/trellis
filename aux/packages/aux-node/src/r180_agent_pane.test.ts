// R180 items 1, 2, 4 (Kheira v1.0.20; CHANGELOG R180, Cheng 8 Dec: "There should only be one canvas and you are making a mess out of
// it." / "it should be nothing is hidden, all should be able to display in the canvas by slection"). In the v1.0.19 Changi run the
// agent acted 81 times in the owner's Ryzen Chrome tab while the canvas beside the chat showed effibit01's old tab (a saved choice).
// Now an agent acting on a pane (pane_act / pane_snapshot / pane_open, whoever opened the pane) puts it on its mission's Main canvas
// (the runner names the mission), and on the minion page's one canvas; the owner's own pick then stays until the owner changes it (R180
// part A, Cheng 8 Dec: "Never; your pick stays until you change it"), the agent moving to another pane does not take it back. A step on another machine says its pane on its chat lines (acting_pane), which the main machine turns into the same move.
// Every pane the machine knows is listed, hidden headless ones too, with the add-on version of an attached tab.
// Real pane socket, real HTTP, a fake pane controller.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import type { FleetDelivery } from "./fleet.ts";
import { listPaneRows } from "./fleet_panes.ts";
import type { MissionsCorePort } from "./missions.ts";
import { agentPaneHere, emitPaneUse, paneUseOfProgress, setPaneUseMission } from "./pane_canvas.ts";
import { startPaneSocket, type PaneRpcController } from "./panes.ts";
import { minionCanvas } from "../../mission/src/canvasstate/index.ts";
import { wireUiOverlord } from "./wire_ui_overlord.ts";

class Core implements MissionsCorePort {
  async hello() { return { role: "overlord" }; }
  async call<T>(method: string): Promise<T> {
    if (method === "core.hello") return { node_id: "n-ryzen" } as T;
    if (method === "fleet.status") return { node_id: "n-ryzen", nodes: [] } as T;
    return {} as T;
  }
  subscribe(_k: string[], _cb: (d: FleetDelivery) => void) { return () => {}; }
  async ledgerAppend(events: Array<{ kind: string }>) { return events.map((_, i) => ({ event_id: `e${i}`, seq: i + 1, hash: "h" })); }
  async ledgerRead() { return []; }
  async ledgerReadImported() { return []; }
  async reply() {}
}

// the owner's attached Chrome tab (add-on 1.0.14), a hidden headless pane an agent opened that nobody watches, and another pane
const rows = [
  { pane_id: "x-225253689-cc5072", agent_id: "", app: "http://127.0.0.1:42003", url: "http://127.0.0.1:42003/", title: "God's Eye View", source: "browser_ext", opened_by: "owner", mission_id: "mis-run", mission_name: "Changi", ext_version: "1.0.14", ext_browser: "chrome", in_canvas: "none" },
  { pane_id: "p-hidden", agent_id: "m1", app: "http://127.0.0.1:42003", url: "http://127.0.0.1:42003/", title: "God's Eye View", source: "mission_task", mission_id: "mis-run", in_canvas: "none" },
  { pane_id: "p-other", agent_id: "m1", app: "https://example.test", url: "https://example.test/", title: "example.test", source: "agent", in_canvas: "none" },
];

function fakeController() {
  const ctl = {
    async open(p: any) { return { pane: { pane_id: "p-new", agent_id: p.agentId, app: new URL(p.url).origin, url: p.url, title: "new", lease: { state: "agent", holder: p.agentId } } }; },
    list(_agentId?: string) { return rows.map((r) => ({ ...r })); },
    async snapshot(id: string) { if (!rows.some((r) => r.pane_id === id)) throw Object.assign(new Error("no pane"), { code: "E_NOT_FOUND" }); return { text: "God's Eye View" }; },
    async act(id: string) { return { ok: rows.some((r) => r.pane_id === id), step: 1 }; },
    setCanvas() {},
  };
  return ctl as unknown as PaneRpcController;
}

function rpc(socketPath: string, method: string, params: unknown): Promise<any> {
  return new Promise((resolve, reject) => {
    const c = net.connect(socketPath);
    let buf = "";
    c.setEncoding("utf8");
    c.on("data", (d: string) => { buf += d; if (buf.includes("\n")) { c.end(); resolve(JSON.parse(buf)); } });
    c.on("error", reject);
    c.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })}\n`);
  });
}

test("R180: the agent's pane goes on its mission's Main canvas and the minion canvas; the owner's pick holds even when the agent moves", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r180-"));
  const ctl = fakeController();
  const sock = path.join(dir, "pane.sock");
  const pane = await startPaneSocket(ctl, sock);
  // the runner names the mission of an agent's running step (missions.ts wires runner.notePaneUse here)
  const unResolve = setPaneUseMission((agent) => (agent === "m1" ? "mis-run" : undefined));
  const ui = wireUiOverlord({
    port: new Core(), append: async () => [], router: { selection: { get: () => ({ id: "mis-sel", name: "picked" }) } } as never, ledger: new Core() as never,
    fleetStatus: async () => ({ node_id: "n-ryzen", nodes: [] }), config: {}, onError: (e) => { throw e; }, configDir: dir, stateDir: dir, localPanes: ctl as never,
  });
  const server = http.createServer((req, res) => void ui.http(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api/missions`;
  const get = async (m: string) => (await fetch(`${base}/${m}/canvas-state`, { headers: { "Trellis-Login": "alice" } })).json() as Promise<any>;
  const post = async (m: string, body: unknown) => (await fetch(`${base}/${m}/canvas-state`, { method: "POST", headers: { "content-type": "application/json", "Trellis-Login": "alice" }, body: JSON.stringify(body) })).json() as Promise<any>;
  const settle = () => new Promise((r) => setTimeout(r, 30));
  const ryzenTab = "n-ryzen\0x-225253689-cc5072";
  const effOld = "n-eff\0x-128651180-b85548";
  try {
    // every pane the machine knows is in the pickers: the owner's tab (with its add-on version) and the hidden headless pane
    let v = await get("mis-run");
    assert.deepEqual(v.agent_panes.map((p: any) => p.pane_id).sort(), ["p-hidden", "p-other", "x-225253689-cc5072"]);
    const tab = v.agent_panes.find((p: any) => p.pane_id === "x-225253689-cc5072");
    assert.equal(tab.ext_version, "1.0.14", "the tab's add-on version reaches the page (canvas notice)");
    assert.equal(tab.ext_browser, "chrome");

    // no owner pick yet (a fresh machine): the canvases follow the agent
    minionCanvas.clear();
    assert.equal((await get("mis-run")).owner_pick, undefined);
    // the mission's agent works in the owner's attached tab (it did not open it)
    assert.equal((await rpc(sock, "pane.snapshot", { agent_id: "m1", pane_id: "x-225253689-cc5072" })).result.text, "God's Eye View");
    await settle();
    v = await get("mis-run");
    assert.equal(v.slots.main, ryzenTab, "the canvas shows the pane the agent acts in");
    assert.equal(v.agent_pane, ryzenTab);
    assert.equal((await get("mis-sel")).slots.main, undefined, "the step's own mission, not the page's pick, gets it");
    assert.equal(minionCanvas.get().main?.endsWith("\0x-225253689-cc5072"), true, "the minion page's canvas follows the same rule");
    assert.equal(agentPaneHere(), "x-225253689-cc5072");

    // the owner picks the other pane on the page (and on the minion page): acting again in the SAME pane does not take it back
    await post("mis-run", { op: "slot", slot: "main", key: effOld });
    minionCanvas.setMain("n-ryzen\0p-other");
    await rpc(sock, "pane.act", { agent_id: "m1", pane_id: "x-225253689-cc5072", request: { kind: "click", ref: "e1" } });
    await settle();
    assert.equal((await get("mis-run")).slots.main, effOld, "the owner's pick holds");
    assert.equal((await get("mis-run")).owner_pick, true);
    assert.equal(minionCanvas.get().main, "n-ryzen\0p-other", "the owner's pick holds on the minion page too");
    assert.equal(minionCanvas.get().owner_pick, true);

    // the agent acts on a different pane: the owner's pick still holds on both canvases (the view names where the agent is)
    await rpc(sock, "pane.act", { agent_id: "m1", pane_id: "p-hidden", request: { kind: "click", ref: "e2" } });
    await settle();
    v = await get("mis-run");
    assert.equal(v.slots.main, effOld, "never; the pick stays until the owner changes it");
    assert.equal(v.agent_pane, "n-ryzen\0p-hidden");
    assert.equal(minionCanvas.get().main, "n-ryzen\0p-other");

    // a failed call (no such pane) moves nothing
    await rpc(sock, "pane.snapshot", { agent_id: "m1", pane_id: "p-gone" });
    await settle();
    assert.equal((await get("mis-run")).slots.main, effOld);
    assert.equal((await get("mis-run")).agent_pane, "n-ryzen\0p-hidden");

    // Agent Chat's helper (no running step) works on the mission the page shows
    await rpc(sock, "pane.snapshot", { agent_id: "helper", pane_id: "p-other" });
    await settle();
    assert.equal((await get("mis-sel")).slots.main, "n-ryzen\0p-other");

    // a step on another machine: its chat line names its pane; the main machine moves the mission's canvas to that machine's pane
    const use = paneUseOfProgress("n-eff", { task_id: "t9", run_id: "r9", mission_id: "mis-run", text: "Step 2 of 5 · clicked", acting_pane: "x-128651180-b85548" });
    assert.deepEqual(use, { node_id: "n-eff", mission_id: "mis-run", pane_id: "x-128651180-b85548" });
    assert.equal(paneUseOfProgress("n-eff", { task_id: "t9", text: "no pane" }), null);
    const before = minionCanvas.get().main;
    emitPaneUse(use!);
    await settle();
    assert.equal((await get("mis-run")).slots.main, effOld, "the owner's pick holds");
    assert.equal((await get("mis-run")).agent_pane, effOld, "the other machine's pane is where the agent is now");
    assert.equal(minionCanvas.get().main, before, "another machine's pane never moves this machine's own minion canvas");

    // the owner picks the agent's own pane (on both pages): the canvases follow the agent again
    await post("mis-run", { op: "slot", slot: "main", key: effOld });
    assert.equal((await get("mis-run")).owner_pick, undefined);
    minionCanvas.setMain("n-ryzen\0p-other"); // the pane the minion's agent acted in last (Agent Chat's helper above)
    assert.equal(minionCanvas.get().owner_pick, undefined);
    await rpc(sock, "pane.act", { agent_id: "m1", pane_id: "p-hidden", request: { kind: "click", ref: "e3" } });
    await rpc(sock, "pane.act", { agent_id: "m1", pane_id: "x-225253689-cc5072", request: { kind: "click", ref: "e4" } });
    await settle();
    assert.equal((await get("mis-run")).slots.main, ryzenTab, "following again");
    assert.equal(minionCanvas.get().main?.endsWith("\0x-225253689-cc5072"), true, "the minion canvas follows again");
  } finally {
    unResolve();
    await new Promise<void>((r) => server.close(() => r()));
    await pane.close();
    await ui();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("R180 item 2: a minion lists every pane, hidden headless ones too, with mission, session and add-on version", () => {
  const listed = JSON.parse(listPaneRows({ list: () => [...rows, { pane_id: "p-s", app: "http://a.test", source: "agent", session_name: "Agent Chat" }] })) as Array<Record<string, string>>;
  assert.deepEqual(listed.map((r) => r.pane_id), ["x-225253689-cc5072", "p-hidden", "p-other", "p-s"]);
  const tab = listed[0]!;
  assert.equal(tab.mission_id, "mis-run");
  assert.equal(tab.ext_version, "1.0.14");
  assert.equal(tab.ext_browser, "chrome");
  assert.equal(listed[3]!.session_name, "Agent Chat");
});
