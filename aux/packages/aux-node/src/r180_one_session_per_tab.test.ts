// R180 (5) one session per tab (Cheng 8 Dec: "When a single session is attached to the tab, the other session need to open a new tab and
// attach to it. Not more than 1 session should affect a single tab. I just want to make sure there is no hidden session"). Before, every
// session on a machine shared the owner's one attached tab of an app: R136's step start re-stamped it to whichever mission started a step,
// and a chat agent (no mission) could act in a mission's tab. Real panes, add-on pairing, mission runner, app host and tab binding; fakes
// only for the core socket, the add-on (a WebSocket that opens tabs on request) and the agent turns.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, it } from "node:test";

import { CoreClient } from "@trellis/aux-sdk";
import { createMissionRunner } from "../../mission/src/runner/run.ts";
import { startPanes, type PanesHandle } from "./panes.ts";
import { bindBrowserTabMission, paneAppHost } from "./wire_services.ts";

const APP_ORIGIN = "http://127.0.0.1:42003";
const APP_URL = `${APP_ORIGIN}/`;
const TITLE = "God's Eye View";

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function fakeCoreSocket(): Promise<string> {
  const socketPath = path.join(tempDir("r180-core-"), "core.sock");
  const conns = new Set<net.Socket>();
  let n = 0;
  const server = net.createServer((sock) => {
    conns.add(sock);
    sock.on("error", () => {});
    let buf = "";
    sock.setEncoding("utf8");
    sock.on("data", (c: string) => {
      buf += c;
      if (buf.startsWith("POST ")) {
        buf = "";
        sock.end('HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 17\r\nConnection: close\r\n\r\n{"dropped":false}');
        return;
      }
      for (let nl = buf.indexOf("\n"); nl !== -1; nl = buf.indexOf("\n")) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const req = JSON.parse(line) as { id: unknown; method: string; params?: { events?: unknown[] } };
        const reply = (body: Record<string, unknown>) => sock.write(`${JSON.stringify({ jsonrpc: "2.0", id: req.id, ...body })}\n`);
        if (req.method === "core.hello") reply({ result: { api_versions: ["core.v1"], core_version: "test", node_id: "n-1", principal: "aux", role: "minion" } });
        else if (req.method === "ledger.append") reply({ result: (req.params?.events ?? []).map(() => ({ event_id: `ev-${++n}` })) });
        else reply({ error: { code: -32601, message: "Method not found" } });
      }
    });
  });
  await new Promise<void>((r) => server.listen(socketPath, () => r()));
  cleanups.push(async () => {
    for (const s of conns) s.destroy();
    await new Promise<void>((r) => server.close(() => r()));
  });
  return socketPath;
}

type RpcReply = { result?: any; error?: { code: number; message: string; data?: { code: string; message: string } } };

function paneCall(socketPath: string, method: string, params: Record<string, unknown>): Promise<RpcReply> {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ path: socketPath });
    let buf = "";
    sock.setEncoding("utf8");
    sock.on("error", reject);
    sock.on("connect", () => sock.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })}\n`));
    sock.on("data", (c: string) => {
      buf += c;
      const nl = buf.indexOf("\n");
      if (nl === -1) return;
      sock.destroy();
      resolve(JSON.parse(buf.slice(0, nl)) as RpcReply);
    });
  });
}

async function until(fn: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 150 && !fn(); i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(fn(), `condition not met in time: ${what}`);
}

async function rig() {
  const client = new CoreClient({ endpoint: await fakeCoreSocket() });
  cleanups.push(() => client.close());
  const paneSocketPath = path.join(tempDir("r180-pane-"), "pane.sock");
  const panes = (await startPanes({ core: client, paneSocketPath, stateDir: tempDir("r180-state-"), desktop: null })) as PanesHandle;
  cleanups.push(() => panes.close());
  const service = panes.browserExt.service;

  // the node's mission app host (wire_services paneAppHost) over the real add-on service; Kheira's own panes are a fake opener
  let kheira = 0;
  const host = paneAppHost(
    { open: async () => ({ pane: { pane_id: `p-kheira-${++kheira}` } }), close: async () => {}, isOpen: () => true, list: () => [] },
    { attachedTabs: () => service.list(), holds: service.holds, openTab: (url) => panes.browserExt.openTab(url, { waitMs: 2000 }) },
  );
  const turns: Array<{ mission: string; pane_id: string }> = [];
  const during = new Map<string, () => Promise<void>>();
  const mr = createMissionRunner({
    host,
    agent: {
      runTurn: async (req) => {
        const mission = req.mission_id ?? "";
        turns.push({ mission, pane_id: req.pane_id ?? "" });
        await during.get(mission)?.();
        return { stop_reason: "end", text: "done" };
      },
    },
    allowOrigin: () => true,
    storeBlob: async () => "sha256:x",
    sender: { send: async () => {} } as never,
    onStepStart: (m) => binding.stepStarted(m),
  });
  const binding = bindBrowserTabMission(service, { runner: mr } as never);
  cleanups.push(() => binding());

  const srv = http.createServer((req, res) => void panes.browserExt.http.handle(req, res).then((d) => d || (res.writeHead(404), res.end())));
  srv.on("upgrade", (req, sock, head) => void (panes.browserExt.http.upgrade(req, sock, head) || sock.destroy()));
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  cleanups.push(async () => {
    srv.closeAllConnections();
    await new Promise<void>((r) => srv.close(() => r()));
  });
  const hostPort = `127.0.0.1:${(srv.address() as net.AddressInfo).port}`;
  const post = async (p: string, body: unknown) => (await fetch(`http://${hostPort}${p}`, { method: "POST", body: JSON.stringify(body) })).json() as Promise<Record<string, any>>;
  const ticket = await post("/mission/api/browser/ticket", {});
  const paired = await post("/mission/api/browser/pair", { ticket: ticket.ticket });
  const ws = new WebSocket(`ws://${hostPort}/mission/api/browser/session`, [`trellis-ext.${paired.session_token}`]);
  cleanups.push(() => ws.close());
  await new Promise<void>((r) => (ws.onopen = () => r()));
  let nextTab = 20;
  const opened: string[] = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data)) as Record<string, any>;
    if (m.type === "snapshot") ws.send(JSON.stringify({ type: "snapshot_result", req_id: m.req_id, ok: true, result: { text: "[e1] button Refresh", url: APP_URL, title: TITLE } }));
    if (m.type === "act") ws.send(JSON.stringify({ type: "act_result", req_id: m.req_id, ok: true, result: { summary: "clicked", url: APP_URL, title: TITLE } }));
    if (m.type === "open_tab") {
      // the owner's browser opens a new tab of the address and the add-on attaches it
      opened.push(String(m.url));
      const tab = { tab_id: ++nextTab, title: TITLE, url: String(m.url) };
      ws.send(JSON.stringify({ type: "tab_attached", tab }));
      ws.send(JSON.stringify({ type: "open_tab_result", req_id: m.req_id, ok: true, tab }));
    }
  };
  ws.send(JSON.stringify({ type: "hello", ext_version: "1.0.19", browser: "Chrome 140", caps: ["open_tab", "shot"] }));
  ws.send(JSON.stringify({ type: "tab_attached", tab: { tab_id: 11, title: TITLE, url: APP_URL } }));
  await until(() => service.list().length === 1, "the owner's tab attached");
  const ownerTab = service.list()[0]!.pane_id;

  const agents = mr.agents({ listAgents: async () => [{ agent: "m1" }, { agent: "m2" }], runTurn: async () => { throw new Error("a mission step must not run as a plain turn"); }, cancelTurn: async () => {} });
  let n = 0;
  /** One step of `mission_id` for `agent`, as the minion's TaskRunner runs it: the runner's hook, then its agents port. */
  const runStep = async (mission_id: string, agent: string, work: () => Promise<void> = async () => {}): Promise<string> => {
    const id = `t-${mission_id}-${++n}`;
    const task = { task_id: id, run_id: `r-${id}`, mission_id, title: "look", body: JSON.stringify({ mission_id, mission_name: `Mission ${mission_id}`, instruction: "look at the globe", app: { app_id: "gev", source: "web", origin: APP_ORIGIN, name: TITLE } }) } as never;
    const hooked = await mr.hook(task, { agent, session_id: `s-${id}`, report: {} as never, signal: new AbortController().signal } as never);
    assert.ok(hooked && "text" in hooked, JSON.stringify(hooked));
    let failed: unknown;
    during.set(mission_id, async () => {
      try {
        await work();
      } catch (err) {
        failed = err;
      }
    });
    await agents.runTurn({ agent, session_id: `s-${id}`, turn_id: "u1", text: (hooked as { text: string }).text, trigger: "fleet" } as never);
    if (failed) throw failed;
    return turns.filter((t) => t.mission === mission_id).at(-1)!.pane_id; // its own turn (a step can run inside another)
  };
  const act = (agent: string, pane_id: string) => paneCall(paneSocketPath, "pane.act", { agent_id: agent, pane_id, request: { kind: "click", ref: "e1" } });
  const listed = async (agent: string) => (((await paneCall(paneSocketPath, "pane.list", { agent_id: agent })).result?.panes ?? []) as Array<{ pane_id: string; session?: { kind: string; id: string; label: string } }>);
  const row = (pane_id: string) => service.list().find((p) => p.pane_id === pane_id);
  return { mr, service, ownerTab, runStep, act, listed, row, opened };
}

it("two missions on one app: the second gets its own new tab; R136's step start does not take the first mission's tab", async () => {
  const r = await rig();
  let paneB = "";
  let actB: RpcReply | undefined;
  let stolen: RpcReply | undefined;
  let during: { tabs: number; bSession?: string; aStamp?: string } = { tabs: 0 };
  const paneA = await r.runStep("mis-a", "m1", async () => {
    assert.equal((await r.act("m1", r.ownerTab)).result?.ok, true, "mission A works in the owner's tab");
    assert.equal(r.row(r.ownerTab)?.session?.id, "mis-a", "the tab says which session holds it");
    assert.equal(r.row(r.ownerTab)?.session?.label, "Mission mis-a");
    assert.equal(r.row(r.ownerTab)?.session_name, "Mission mis-a", "the name the canvas labels the tab with");
    // a second mission starts on the same machine and app while A still runs
    paneB = await r.runStep("mis-b", "m2", async () => {
      const own = r.service.list().find((p) => p.pane_id !== r.ownerTab);
      assert.ok(own, "mission B got a tab of its own");
      actB = await r.act("m2", own.pane_id);
      stolen = await r.act("m2", r.ownerTab);
      during = { tabs: r.service.list().length, bSession: r.row(own.pane_id)?.session?.id, aStamp: r.row(r.ownerTab)?.mission_id };
    });
    assert.equal(r.row(r.ownerTab)?.session?.id, "mis-a", "A still holds its tab after B's step");
  });
  assert.equal(paneA, r.ownerTab);
  assert.notEqual(paneB, r.ownerTab, "mission B never works in mission A's tab");
  assert.deepEqual(r.opened, [APP_URL], "mission B's own tab was opened in the owner's browser through the add-on");
  assert.equal(during.tabs, 2, "two sessions on one app: two tabs");
  assert.equal(during.bSession, "mis-b");
  assert.equal(during.aStamp, "mis-a", "B's step start left A's tab with A");
  assert.equal(actB?.result?.ok, true, `mission B acts in its own tab: ${JSON.stringify(actB?.error)}`);
  assert.equal(stolen?.error?.data?.code, "E_FORBIDDEN", "mission B may not act in mission A's tab");
});

it("a chat session asking for a mission's tab is refused with a plain note and gets its own new tab; pane_list shows each session its own", async () => {
  const r = await rig();
  let refused: RpcReply | undefined;
  let chatList: string[] = [];
  let missionList: string[] = [];
  await r.runStep("mis-a", "m1", async () => {
    await r.act("m1", r.ownerTab);
    refused = await r.act("chat-assistant", r.ownerTab); // the chat agent works for no mission
    chatList = (await r.listed("chat-assistant")).map((p) => p.pane_id);
    missionList = (await r.listed("m1")).map((p) => p.pane_id);
  });
  assert.equal(refused?.error?.data?.code, "E_FORBIDDEN");
  const msg = refused?.error?.data?.message ?? refused?.error?.message ?? "";
  assert.match(msg, /in use by another session \(Mission mis-a\)/);
  const own = r.service.list().find((p) => p.pane_id !== r.ownerTab)!;
  assert.ok(own, "the chat got its own tab");
  assert.match(msg, new RegExp(`Use pane ${own.pane_id}`));
  assert.equal(own.session?.kind, "chat");
  assert.equal(own.session?.id, "chat-assistant");
  assert.deepEqual(chatList, [own.pane_id], "the chat's pane_list has its own tab, not the mission's");
  assert.deepEqual(missionList, [r.ownerTab], "the mission's pane_list names its one pane");
  assert.equal((await r.act("chat-assistant", own.pane_id)).result?.ok, true);
});

it("a stopped mission frees its tab at once; a mission keeps its tab between its steps until it ends", async () => {
  const r = await rig();
  let held: string | undefined;
  let afterStop: unknown = "not read";
  let chat: RpcReply | undefined;
  let work: Promise<void> | undefined;
  // the stop may end the step's turn before this work is through: the test waits for the work itself
  await r.runStep("mis-a", "m1", () => (work = (async () => {
    await r.act("m1", r.ownerTab);
    held = r.row(r.ownerTab)?.session?.id;
    await r.mr.endMission("mis-a"); // the owner stops the mission mid-step
    afterStop = r.row(r.ownerTab)?.session;
    chat = await r.act("chat-assistant", r.ownerTab);
  })()));
  await work;
  assert.equal(held, "mis-a", "held while the mission works");
  assert.equal(afterStop, undefined, "the stopped mission's tab is free at once");
  assert.equal(chat?.result?.ok, true, `the chat may use the freed tab: ${JSON.stringify(chat?.error)}`);
  assert.equal(r.row(r.ownerTab)?.session?.kind, "chat");
  await r.mr.endMission("mis-x"); // nothing of the chat's is freed by another session's end
  assert.equal(r.row(r.ownerTab)?.session?.kind, "chat");
  // a later mission's step whose work ends: the mission keeps the tab until it ends
  r.service.holds.releaseSession({ kind: "chat", id: "chat-assistant" });
  const paneC = await r.runStep("mis-c", "m1", async () => {
    assert.equal(r.row(r.ownerTab)?.session?.id, "mis-c");
  });
  assert.equal(paneC, r.ownerTab, "the next mission takes the free tab; no new tab");
  assert.equal(r.row(r.ownerTab)?.session?.id, "mis-c", "the mission holds its tab between its steps, until it ends");
  await r.mr.endMission("mis-c");
  assert.equal(r.row(r.ownerTab)?.session, undefined, "the mission ended: the tab is free");
  assert.deepEqual(r.opened, []);
});
