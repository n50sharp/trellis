// R44 + D17: two simulated screens share one canvas state on the main machine; an agent's pane_open with canvas lands in
// the slot and shows in both pickers; canvas_show swaps a slot. Real sockets, real HTTP, a fake pane controller.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import type { FleetDelivery } from "./fleet.ts";
import type { MissionsCorePort } from "./missions.ts";
import { startPaneSocket, type PaneRpcController } from "./panes.ts";
import { minionCanvas } from "../../mission/src/canvasstate/index.ts";
import { wireUiOverlord } from "./wire_ui_overlord.ts";

class Core implements MissionsCorePort {
  async hello() { return { role: "overlord" }; }
  async call<T>(method: string): Promise<T> {
    if (method === "core.hello") return { node_id: "ov.example.test" } as T;
    if (method === "fleet.status") return { node_id: "ov.example.test", nodes: [] } as T;
    return {} as T;
  }
  subscribe(_k: string[], _cb: (d: FleetDelivery) => void) { return () => {}; }
  async ledgerAppend(events: Array<{ kind: string }>) { return events.map((_, i) => ({ event_id: `e${i}`, seq: i + 1, hash: "h" })); }
  async ledgerRead() { return []; }
  async ledgerReadImported() { return []; }
  async reply() {}
}

function fakeController() {
  const panes: Array<{ pane_id: string; agent_id: string; app: string; url: string; title: string; in_canvas: string }> = [];
  const canvas: { main: string | null; second: string | null } = { main: null, second: null };
  const opens: any[] = [];
  const ctl = {
    async open(p: any) {
      opens.push(p);
      const pane = { pane_id: `p${panes.length + 1}`, agent_id: p.agentId, app: new URL(p.url).origin, url: p.url, title: new URL(p.url).host, in_canvas: "none" };
      panes.push(pane);
      if (p.stamp?.in_canvas) canvas[p.stamp.in_canvas as "main" | "second"] = pane.pane_id;
      return { pane: { ...pane, lease: { state: "agent", holder: p.agentId } } };
    },
    list(agentId?: string) {
      return panes.filter((p) => !agentId || p.agent_id === agentId).map((p) => ({ ...p, in_canvas: canvas.main === p.pane_id ? "main" : canvas.second === p.pane_id ? "second" : "none" }));
    },
    setCanvas(s: { main?: string | null; second?: string | null }) { canvas.main = s.main ?? null; canvas.second = s.second ?? null; },
  };
  return { ctl: ctl as unknown as PaneRpcController, opens, canvas };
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

test("two screens share the slots; pane_open with canvas lands in the slot and shows in both pickers; canvas_show swaps it", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "canvas-state-"));
  const { ctl, opens } = fakeController();
  const sock = path.join(dir, "pane.sock");
  const pane = await startPaneSocket(ctl, sock);
  const ui = wireUiOverlord({
    port: new Core(), append: async () => [], router: { selection: { get: () => ({ id: "mis1", name: "m" }) } } as never, ledger: new Core() as never,
    fleetStatus: async () => ({ node_id: "ov.example.test", nodes: [] }), config: {}, onError: (e) => { throw e; }, configDir: dir, stateDir: dir, localPanes: ctl as never,
  });
  const server = http.createServer((req, res) => void ui.http(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api/missions/mis1/canvas-state`;
  const screen = (login: string) => ({
    get: async (rev = "") => (await fetch(rev ? `${url}?rev=${rev}` : url, { headers: { "Trellis-Login": login } })).json() as Promise<any>,
    post: async (body: unknown) => (await fetch(url, { method: "POST", headers: { "content-type": "application/json", "Trellis-Login": login }, body: JSON.stringify(body) })).json() as Promise<any>,
  });
  const a = screen("alice");
  const b = screen("alice");
  const settle = () => new Promise((r) => setTimeout(r, 30));
  try {
    // the owner picks on screen A: screen B reads the same slot and the same owner app
    await a.post({ op: "add_pane", pane: { pane_id: "px", node_id: "ov.example.test", url: "https://own.test/", title: "own.test", source: "owner_open_app" }, slot: "main" });
    const key = "ov.example.test\0px";
    assert.equal((await b.get()).slots.main, key);
    assert.deepEqual((await b.get()).owner_panes.map((p: any) => p.pane_id), ["px"]);

    // an agent opens an app naming the old Canvas 2 (pane_open canvas): there is one canvas now, so it lands in Main
    const opened = await rpc(sock, "pane.open", { agent_id: "helper", url: "https://ngom-virtualbox.example.ts.net:51763/#/", canvas: "canvas2" });
    assert.equal(opened.result.pane.pane_id, "p1");
    assert.deepEqual(opens[0].stamp, { in_canvas: "second" });
    await settle();
    const [va, vb] = [await a.get(), await b.get()];
    assert.equal(va.slots.main, key, "R180 part A: the owner's pick (Open app) holds; the agent's new app does not take the canvas");
    assert.equal(va.owner_pick, true);
    assert.equal(va.agent_pane, "ov.example.test\0p1", "the view names where the agent is");
    assert.equal(va.slots.second, undefined, "R180 item 6: no second slot in any view");
    assert.deepEqual(va, vb, "both screens see the same state");
    assert.deepEqual(vb.agent_panes.map((p: any) => [p.node_id, p.pane_id, p.agent_id]), [["ov.example.test", "p1", "helper"]], "the agent's app is in the pickers");
    assert.equal((await a.get(va.rev)).unchanged, true, "an unchanged rev answers short");

    // canvas_show swaps Main canvas to the agent's pane; another agent cannot show it
    const shown = await rpc(sock, "pane.canvas_show", { agent_id: "helper", pane_id: "p1", canvas: "main" });
    assert.deepEqual(shown.result, { pane_id: "p1", canvas: "main" });
    await settle();
    assert.equal((await b.get()).slots.main, key, "canvas_show is an agent move: the owner's pick holds");
    // the owner picks the agent's own pane on screen A: both screens show it and the canvas follows the agent again
    await a.post({ op: "slot", slot: "main", key: "ov.example.test\0p1" });
    assert.equal((await b.get()).slots.main, "ov.example.test\0p1");
    assert.equal((await b.get()).owner_pick, undefined);
    assert.equal(minionCanvas.get().main?.endsWith("\0p1"), true, "the minion page's one canvas follows an agent's main slot too");
    assert.equal((await rpc(sock, "pane.canvas_show", { agent_id: "other", pane_id: "p1", canvas: "main" })).error.data.code, "E_NOT_FOUND");
    assert.equal((await rpc(sock, "pane.canvas_show", { agent_id: "helper", pane_id: "p1", canvas: "third" })).error.data.code, "E_BAD_REQUEST");
    assert.equal((await rpc(sock, "pane.open", { agent_id: "helper", url: "https://x.test/", canvas: "third" })).error.data.code, "E_BAD_REQUEST");

    // closing the owner's app on one screen empties its slot on the other, and the state survives a restart (file on the main machine)
    await a.post({ op: "remove_pane", key });
    assert.equal((await b.get()).owner_panes.length, 0);
    const saved = JSON.parse(fs.readFileSync(path.join(dir, "canvas-state.json"), "utf8"));
    assert.equal(saved.mis1.slots.main, "ov.example.test\0p1");
    assert.equal(saved.mis1.slots.second, undefined);
    assert.equal((await fetch(url, { headers: {} })).status, 401);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    await pane.close();
    await ui();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
