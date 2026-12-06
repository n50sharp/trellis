// card D109d: a mission step that runs on the main machine (overlord) reads and works the tab the owner attached with the
// browser add-on, whatever mission the Operation page has picked (or none). The step runs as fleet.ts runs it: the mission
// hook, then runner.agents(inner).runTurn. Real missions handle, panes, pane socket and add-on pairing; fakes only for the
// core, the add-on and the agent turn.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";

import { CoreClient } from "@trellis/aux-sdk";
import { startMissions, type MissionsHandle } from "./missions.ts";
import { startPanes, type PanesHandle } from "./panes.ts";
import { bindBrowserTabMission, paneAppHost } from "./wire_services.ts";

const APP_ORIGIN = "http://127.0.0.1:42003";
const APP_URL = `${APP_ORIGIN}/`;
const TITLE = "God's Eye View";
const PAGE_TEXT = "[e1] button Refresh the globe";

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** The node's core socket for startPanes: no pane.cdp (a node without CDP), ledger.append accepted. */
async function fakeCoreSocket(): Promise<string> {
  const socketPath = path.join(tempDir("d109d-core-"), "core.sock");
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
        // live.publish (a frame of the tab) is an HTTP POST on the core socket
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
  for (let i = 0; i < 100 && !fn(); i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(fn(), `condition not met in time: ${what}`);
}

/** What the main machine's agent saw of the panes at one moment of its turn. */
type Seen = { listed: string[]; snapshot: RpcReply; act: RpcReply };

async function setup() {
  const stateDir = tempDir("d109d-state-");
  const client = new CoreClient({ endpoint: await fakeCoreSocket() });
  cleanups.push(() => client.close());
  const paneSocketPath = path.join(tempDir("d109d-pane-"), "pane.sock");
  const panes = (await startPanes({ core: client, paneSocketPath, stateDir, desktop: null })) as PanesHandle;
  cleanups.push(() => panes.close());

  const ledger: Array<{ seq: number; event_id: string; kind: string; ts: string; payload: Record<string, unknown> }> = [];
  const mcore = {
    async hello() { return { role: "overlord", node_id: "n-1" }; },
    async call(method: string) {
      if (method === "fleet.status") return { nodes: [] };
      if (method === "blob.put") return { sha256: "sha256:00" };
      throw new Error(`unexpected ${method}`);
    },
    subscribe() { return () => {}; },
    async ledgerAppend(events: Array<{ kind: string; payload?: unknown }>) {
      return events.map((e) => {
        const seq = ledger.length + 1;
        ledger.push({ seq, event_id: `ev-${seq}`, kind: e.kind, ts: new Date().toISOString(), payload: (e.payload ?? {}) as Record<string, unknown> });
        return { event_id: `ev-${seq}`, seq, hash: "h" };
      });
    },
    async ledgerRead(from: number, limit: number) { return ledger.filter((e) => e.seq >= from).slice(0, limit); },
    async reply() {},
  };

  // the fake agent turn: each test sets what the agent does while the step runs
  const turn: { during: () => Promise<void> } = { during: async () => {} };
  const base = panes.controller ?? panes.browserExt.panes(null);
  const missions = (await startMissions({
    core: null,
    missionsCore: mcore as never,
    appHost: paneAppHost(base as never, { attachedTabs: () => panes.browserExt.service.list() }),
    missionAgent: {
      runTurn: async () => {
        await turn.during();
        return { stop_reason: "end", text: "done" };
      },
    },
    stateDir,
    configDir: tempDir("d109d-config-"),
    pollMs: 60_000,
  })) as MissionsHandle;
  cleanups.push(() => missions.close());
  cleanups.push(bindBrowserTabMission(panes.browserExt.service, missions));

  const newMission = async (text: string): Promise<string> => {
    const r = (await missions.web!.createMission({ text } as never, "human:ana")) as unknown as { mission: { mission_id: string } };
    return r.mission.mission_id;
  };
  const select = (id: string | null): Promise<void> =>
    (missions.web as unknown as { selection: { select(id: string | null): Promise<void> } }).selection.select(id);

  /** Pairs a fake add-on over HTTP + WebSocket and attaches the owner's tab. */
  const attachTab = async (): Promise<string> => {
    const srv = http.createServer((req, res) => void panes.browserExt.http.handle(req, res).then((d) => d || (res.writeHead(404), res.end())));
    srv.on("upgrade", (req, sock, head) => void (panes.browserExt.http.upgrade(req, sock, head) || sock.destroy()));
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    cleanups.push(async () => {
      srv.closeAllConnections();
      await new Promise<void>((r) => srv.close(() => r()));
    });
    const host = `127.0.0.1:${(srv.address() as net.AddressInfo).port}`;
    const post = async (p: string, body: unknown) => (await fetch(`http://${host}${p}`, { method: "POST", body: JSON.stringify(body) })).json() as Promise<Record<string, any>>;
    const ticket = await post("/mission/api/browser/ticket", {});
    const paired = await post("/mission/api/browser/pair", { ticket: ticket.ticket });
    const ws = new WebSocket(`ws://${host}/mission/api/browser/session`, [`trellis-ext.${paired.session_token}`]);
    cleanups.push(() => ws.close());
    await new Promise<void>((r) => (ws.onopen = () => r()));
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data)) as Record<string, any>;
      if (m.type === "snapshot") ws.send(JSON.stringify({ type: "snapshot_result", req_id: m.req_id, ok: true, result: { text: PAGE_TEXT, url: APP_URL, title: TITLE } }));
      if (m.type === "act") ws.send(JSON.stringify({ type: "act_result", req_id: m.req_id, ok: true, result: { summary: "clicked", url: APP_URL, title: TITLE } }));
    };
    ws.send(JSON.stringify({ type: "tab_attached", tab: { tab_id: 11, title: TITLE, url: APP_URL } }));
    await until(() => panes.browserExt.service.list().length === 1, "tab attached");
    return panes.browserExt.service.list()[0]!.pane_id;
  };

  const look = async (paneId: string): Promise<Seen> => {
    const list = await paneCall(paneSocketPath, "pane.list", { agent_id: "overlord" });
    return {
      listed: ((list.result?.panes ?? []) as Array<{ pane_id: string }>).map((p) => p.pane_id).filter((id) => id === paneId),
      snapshot: await paneCall(paneSocketPath, "pane.snapshot", { agent_id: "overlord", pane_id: paneId }),
      act: await paneCall(paneSocketPath, "pane.act", { agent_id: "overlord", pane_id: paneId, request: { kind: "click", ref: "e1" } }),
    };
  };

  /** One step on the main machine, as fleet.ts runs it: the mission hook, then the runner's agents port. */
  const runStep = async (missionId: string, during: () => Promise<void>): Promise<void> => {
    const task = {
      task_id: `t-${missionId}`,
      run_id: `r-${missionId}`,
      mission_id: missionId,
      title: "look at the globe",
      body: JSON.stringify({ instruction: "look at the globe and press Refresh", app: { app_id: "gods-eye", source: "web", origin: APP_ORIGIN, name: TITLE } }),
    };
    const signal = new AbortController();
    cleanups.push(() => signal.abort());
    const hooked = await missions.hook!(task as never, { agent: "overlord", session_id: "s1", report: {} as never, signal: signal.signal });
    assert.ok(hooked && "text" in hooked, `the hook did not prepare the turn: ${JSON.stringify(hooked)}`);
    let ran = false;
    let failed: unknown;
    turn.during = async () => {
      ran = true;
      try {
        await during();
      } catch (err) {
        failed = err; // the runner would turn it into a stop reason: keep it for the test
      }
    };
    const agents = missions.runner!.agents({
      listAgents: async () => [{ agent: "overlord" }],
      runTurn: async () => {
        throw new Error("a mission step must not run as a plain turn");
      },
      cancelTurn: async () => {},
    });
    const out = await agents.runTurn({ agent: "overlord", session_id: "s1", turn_id: "u1", text: (hooked as { text: string }).text, trigger: "fleet" });
    if (failed) throw failed;
    assert.ok(ran, "the mission agent turn ran");
    assert.equal(out.stop_reason, "end");
  };

  const tabMission = (): string | undefined => panes.browserExt.service.list()[0]!.mission_id;
  return { newMission, select, attachTab, look, runStep, tabMission };
}

function assertWorks(seen: Seen | undefined, paneId: string, when: string): void {
  assert.ok(seen, `${when}: the agent looked`);
  assert.deepEqual(seen.listed, [paneId], `${when}: pane.list contains the owner's tab`);
  assert.equal(seen.snapshot.error, undefined, `${when}: pane.snapshot ${JSON.stringify(seen.snapshot.error)}`);
  assert.match(String(seen.snapshot.result?.text), /button Refresh the globe/, `${when}: pane.snapshot returns the page text`);
  assert.equal(seen.act.error, undefined, `${when}: pane.act ${JSON.stringify(seen.act.error)}`);
  assert.equal(seen.act.result?.ok, true, `${when}: pane.act succeeds ${JSON.stringify(seen.act.result)}`);
}

describe("a main-machine mission step uses the owner's attached tab (D109d)", () => {
  for (const [name, pickOther] of [["the page picked another mission", true], ["the page picked no mission", false]] as const) {
    it(`lists, reads and clicks the tab when ${name} before the step`, async () => {
      const s = await setup();
      const stepMission = await s.newMission("watch the globe");
      const other = await s.newMission("something else");
      await s.select(pickOther ? other : null);
      const paneId = await s.attachTab();
      assert.equal(s.tabMission(), pickOther ? other : undefined);

      let seen: Seen | undefined;
      await s.runStep(stepMission, async () => {
        seen = await s.look(paneId);
      });
      assertWorks(seen, paneId, "during the step");
    });
  }

  it("keeps the tab while the owner picks another mission mid-step, and moves it to the latest pick after the turn", async () => {
    const s = await setup();
    const stepMission = await s.newMission("watch the globe");
    const other = await s.newMission("something else");
    const later = await s.newMission("a third thing");
    await s.select(other);
    const paneId = await s.attachTab();

    let first: Seen | undefined;
    let afterPick: Seen | undefined;
    let afterNone: Seen | undefined;
    await s.runStep(stepMission, async () => {
      first = await s.look(paneId);
      await s.select(later);
      afterPick = await s.look(paneId);
      await s.select(null);
      afterNone = await s.look(paneId);
      await s.select(later);
    });
    assertWorks(first, paneId, "at the start of the step");
    assertWorks(afterPick, paneId, "after the owner picked another mission mid-step");
    assertWorks(afterNone, paneId, "after the owner picked no mission mid-step");
    await until(() => s.tabMission() === later, `the tab moves to the owner's latest pick after the turn (it is on ${s.tabMission()})`);
  });

  it("works on a node where the page never picked anything", async () => {
    const s = await setup();
    const stepMission = await s.newMission("watch the globe");
    await s.newMission("something newer"); // the unpicked page falls back to the newest mission
    const paneId = await s.attachTab();

    let seen: Seen | undefined;
    await s.runStep(stepMission, async () => {
      seen = await s.look(paneId);
    });
    assertWorks(seen, paneId, "during the step");
  });
});
