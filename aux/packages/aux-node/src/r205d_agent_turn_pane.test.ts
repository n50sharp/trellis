// R205-D one session per tab (v1.1.2; research/v1.1-memory-skills/07-r205-one-agent-per-minion.md), the wiring: while mission m1's turn
// runs on the machine's agent, the overlord chat's agent_turn runs on the SAME agent. The node attributes every act of that agent to
// its running mission (scope.ts missionOfAgent), so the chat's pane_act went into m1's tab. The agent's pane host now checks the
// tab's holder against the session that asks. Real mission runner and app host, real tab holds, pane scope, pane socket and agent
// pane host, real agent_turn handler; a fake pane controller (the browser), sender and agent turns at the edge.
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { probePaneHost, type PaneCore } from "../../agent-runtime/src/pane-host.ts";
import * as minion from "../../fleet/src/minion/index.ts";
import { scopePanesToMission, TabHolds } from "../../mission/src/browserext/index.ts";
import { createMissionRunner } from "../../mission/src/runner/run.ts";
import { createAgentTurnMinion } from "./minion_chat.ts";
import { startPaneSocket, type PaneRpcController } from "./panes.ts";
import { paneAppHost } from "./wire_services.ts";

const ORIGIN = "http://127.0.0.1:42009";
const PANE = "p-m1";
const REFUSAL = "That tab belongs to mission Arrivals count. Say it in that mission's chat.";

async function until(f: () => boolean, what: string, ms = 2000): Promise<void> {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** The browser: the panes the mission opens, and every act that reaches it. */
function fakeBrowser() {
  const rows: Array<Record<string, unknown> & { pane_id: string }> = [];
  const acts: Array<{ pane_id: string; kind: unknown; sessionId?: string }> = [];
  const ctl = {
    async open(p: { agentId: string; url: string }) {
      const pane = { pane_id: PANE, agent_id: p.agentId, app: new URL(p.url).origin, url: p.url, title: "Flight map", source: "mission_task" };
      rows.push(pane);
      return { pane };
    },
    list: () => rows.map((r) => ({ ...r })),
    isOpen: (id: string) => rows.some((r) => r.pane_id === id),
    async close() {},
    async snapshot() {
      return { text: "Flight map", url: `${ORIGIN}/` };
    },
    async act(pane_id: string, _agentId: string, request: { kind?: unknown }, opts: { sessionId?: string } = {}) {
      acts.push({ pane_id, kind: request.kind, ...(opts.sessionId ? { sessionId: opts.sessionId } : {}) });
      return { ok: true, step: 1, kind: "click", summary: "clicked e1" };
    },
    setCanvas() {},
  };
  return { ctl, acts };
}

/** The agent process's way to the node: its core proxies pane.* to the pane socket. */
function socketCore(socketPath: string): PaneCore {
  return {
    call<R>(method: string, params: Record<string, unknown>): Promise<R> {
      return new Promise<R>((resolve, reject) => {
        const sock = net.connect(socketPath);
        let buf = "";
        const timer = setTimeout(() => {
          sock.destroy();
          reject(new Error(`timed out calling ${method}`));
        }, 2000);
        sock.setEncoding("utf8");
        sock.on("error", reject);
        sock.on("data", (d: string) => {
          buf += d;
          const nl = buf.indexOf("\n");
          if (nl === -1) return;
          clearTimeout(timer);
          sock.destroy();
          const r = JSON.parse(buf.slice(0, nl)) as { result?: R; error?: { message: string; data?: { code: string } } };
          if (r.error) reject(Object.assign(new Error(r.error.message), { code: r.error.data?.code }));
          else resolve(r.result as R);
        });
        sock.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })}\n`);
      });
    },
  };
}

test("R205-D: agent_turn from the overlord chat cannot act on m1's pane", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r205d-"));
  const browser = fakeBrowser();
  const holds = new TabHolds();
  const sender: minion.FleetSender = { send: async () => undefined };
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  let turnRuns = false;
  const mr = createMissionRunner({
    stepPauseMs: 0,
    host: paneAppHost(browser.ctl as never, { holds }),
    agent: {
      runTurn: async () => {
        turnRuns = true;
        await held; // m1's turn stays open while the chat's turn runs
        return { stop_reason: "end", text: "Done." };
      },
    },
    allowOrigin: () => true,
    storeBlob: async () => "sha256:x",
    sender,
  });
  const runner = new minion.TaskRunner({
    sender: mr.sender(sender),
    agents: mr.agents({ listAgents: async () => [{ agent: "minion" }], runTurn: async () => ({ stop_reason: "end", text: "plain" }), cancelTurn: async () => release() }),
    defaultAgent: "minion",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => undefined,
  });
  mr.install(runner);
  const scoped = scopePanesToMission(browser.ctl, { missionOfAgent: (a) => mr.missionOfAgent(a), isExtId: (id) => id.startsWith("x-"), holds });
  const sock = path.join(dir, "pane.sock");
  const pane = await startPaneSocket(scoped as unknown as PaneRpcController, sock);
  try {
    await runner.assign({
      task_id: "t1",
      run_id: "run-t1",
      mission_id: "m1",
      app_id: "app-1",
      app: { app_id: "app-1", source: "web", origin: ORIGIN, name: "Flight map" },
      body: JSON.stringify({ mission_id: "m1", mission_name: "Arrivals count", app_origin: ORIGIN, instruction: "Count the arrivals", mode: "supervisor" }),
    } as never);
    await until(() => turnRuns, "m1's agent turn to start");
    assert.equal(mr.missionOfAgent("minion"), "m1");
    holds.setLabel({ kind: "mission", id: "m1" }, "Arrivals count"); // the node names the hold when the step starts

    const host = await probePaneHost(socketCore(sock), "minion", { attempts: 1 });
    assert.ok(host, "the node has panes");
    const sent: Array<{ kind: string; payload: Record<string, unknown> }> = [];
    const chat = createAgentTurnMinion({
      runTurn: async (req) => {
        try {
          await host.act(PANE, "minion", { kind: "click", ref: "e1" }, { sessionId: req.session_id });
          return "Clicked it.";
        } catch (e) {
          return (e as Error).message;
        }
      },
      send: async (kind, payload) => void sent.push({ kind, payload }),
      onError: (e) => {
        throw e;
      },
    });
    await chat.handle({ request_id: "r1", agent_turn: { prompt: "click the arrivals tab", session_id: "agent-chat-1" } });
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.kind, "terminal.out");
    const reply = sent[0]!.payload["agent_turn_result"] as { text?: string };
    assert.equal(reply.text, REFUSAL);
    assert.deepEqual(browser.acts, [], "nothing was done in m1's tab");

    // the mission's own session still works in its tab
    await host.act(PANE, "minion", { kind: "click", ref: "e1" }, { sessionId: "mission:m1" });
    assert.deepEqual(browser.acts, [{ pane_id: PANE, kind: "click", sessionId: "mission:m1" }]);
  } finally {
    release();
    await Promise.race([runner.idle(), new Promise((r) => setTimeout(r, 1500))]);
    await mr.endMission("m1");
    await pane.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
