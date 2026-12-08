// R136 (gap left by 35f7cc6d, R127): the owner's attached tab joined the running mission only on bindBrowserTabMission's next 3 s sync,
// so in the first seconds of a new mission's step (right after another mission ended) its agent met the tab still stamped with the old
// mission: pane_list hid it and a pane action was E_FORBIDDEN. The step now moves the tab to its mission before its first turn
// (MissionRunnerOptions.onStepStart -> stepStarted). A machine with no Operation page pick (a minion): real panes, add-on pairing and
// mission runner; fakes only for the core socket, the add-on and the agent turn.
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
import { bindBrowserTabMission } from "./wire_services.ts";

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
  const socketPath = path.join(tempDir("r136-core-"), "core.sock");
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


async function rig(withHook: boolean, page?: { missions: string[] }) {
  const client = new CoreClient({ endpoint: await fakeCoreSocket() });
  cleanups.push(() => client.close());
  const paneSocketPath = path.join(tempDir("r136-pane-"), "pane.sock");
  const panes = (await startPanes({ core: client, paneSocketPath, stateDir: tempDir("r136-state-"), desktop: null })) as PanesHandle;
  cleanups.push(() => panes.close());

  const hook: { started?: (m: { id: string; name: string }) => Promise<void> } = {};
  const turn: { during: () => Promise<void> } = { during: async () => {} };
  const mr = createMissionRunner({
    stepPauseMs: 0, // R183: no 3 s pause between steps in tests
    host: { open: async () => ({ pane_id: panes.browserExt.service.list()[0]!.pane_id, attached: true }), close: async () => {} },
    agent: { runTurn: async () => (await turn.during(), { stop_reason: "end", text: "done" }) },
    allowOrigin: () => true,
    storeBlob: async () => "sha256:x",
    sender: { send: async () => {} } as never,
    ...(withHook ? { onStepStart: (m: { id: string; name: string }) => hook.started?.(m) } : {}),
  });
  // a minion's binding: no Operation page, the tabs follow the mission running here (R139: or a page whose owner picked a mission)
  const web: { selection?: { get(): { id: string } | null; select(id: string | null): Promise<void> }; listMissions: () => Array<{ mission_id: string; name: string }> } = {
    listMissions: () => (page?.missions ?? []).map((id) => ({ mission_id: id, name: `Mission ${id}` })),
  };
  const binding = bindBrowserTabMission(panes.browserExt.service, (page ? { runner: mr, web } : { runner: mr }) as never);
  cleanups.push(() => binding());
  hook.started = (m) => binding.stepStarted(m);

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
  const paneId = panes.browserExt.service.list()[0]!.pane_id;

  const agents = mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => { throw new Error("a mission step must not run as a plain turn"); }, cancelTurn: async () => {} });
  /** One step of `mission_id` as the minion's TaskRunner runs it: the runner's hook, then its agents port. */
  const runStep = async (mission_id: string, during: () => Promise<void>): Promise<void> => {
    const task = { task_id: `t-${mission_id}`, run_id: `r-${mission_id}`, mission_id, title: "look", body: JSON.stringify({ mission_id, mission_name: `Mission ${mission_id}`, instruction: "look at the globe", app: { app_id: "gev", source: "web", origin: APP_ORIGIN, name: TITLE } }) } as never;
    const signal = new AbortController();
    const hooked = await mr.hook(task, { agent: "m1", session_id: `s-${mission_id}`, report: {} as never, signal: signal.signal } as never);
    assert.ok(hooked && "text" in hooked, JSON.stringify(hooked));
    let failed: unknown;
    turn.during = async () => { try { await during(); } catch (err) { failed = err; } };
    await agents.runTurn({ agent: "m1", session_id: `s-${mission_id}`, turn_id: "u1", text: (hooked as { text: string }).text, trigger: "fleet" } as never);
    if (failed) throw failed;
  };
  const look = async () => {
    const list = await paneCall(paneSocketPath, "pane.list", { agent_id: "m1" });
    return {
      listed: ((list.result?.panes ?? []) as Array<{ pane_id: string }>).map((p) => p.pane_id).filter((id) => id === paneId),
      act: await paneCall(paneSocketPath, "pane.act", { agent_id: "m1", pane_id: paneId, request: { kind: "click", ref: "e1" } }),
    };
  };
  return { mr, paneId, runStep, look, web, tabMission: () => panes.browserExt.service.list()[0]!.mission_id };
}

it("a new mission's first turn, right after another mission ended, already lists and clicks the owner's attached tab", async () => {
  const r = await rig(true);
  await r.runStep("mis-old", async () => {});
  assert.equal(r.tabMission(), "mis-old", "the old step had the tab");
  await r.mr.endMission("mis-old");
  let seen: Awaited<ReturnType<typeof r.look>> | undefined;
  await r.runStep("mis-new", async () => {
    seen = await r.look(); // the first thing the new step's agent does
  });
  assert.deepEqual(seen!.listed, [r.paneId], "pane_list shows the attached tab in the new mission's first turn");
  assert.equal(seen!.act.error, undefined, `the first pane action is allowed: ${JSON.stringify(seen!.act.error)}`);
  assert.equal(seen!.act.result?.ok, true);
  assert.equal(r.tabMission(), "mis-new");
});

it("without the step-start hook (before R136) the same first turn did not meet the tab (it waited for the 3 s sync)", async () => {
  const r = await rig(false);
  await r.runStep("mis-old", async () => {});
  await r.mr.endMission("mis-old");
  let seen: Awaited<ReturnType<typeof r.look>> | undefined;
  await r.runStep("mis-new", async () => {
    seen = await r.look();
  });
  assert.deepEqual(seen!.listed, [], "hidden from the new mission's agent");
  assert.equal(seen!.act.error?.data?.code, "E_FORBIDDEN");
});

// R139 (open point of R136): stepStarted deferred to the Operation page's pick, so with an older mission picked there the tab stayed with
// that mission and the running step's agent did not meet it. The running step now wins while it runs; the page pick only decides what
// the owner views (selection.get()) and takes the tab back once the step is over.
it("R139: with an older mission picked on the page, the running step still meets the tab; the pick comes back after the step", async () => {
  const r = await rig(true, { missions: ["mis-page", "mis-run"] });
  await r.web.selection!.select("mis-page");
  await until(() => r.tabMission() === "mis-page", "the page pick has the tab before the step");
  let seen: Awaited<ReturnType<typeof r.look>> | undefined;
  let during: { tab?: string; selected?: string } = {};
  let afterRepick: Awaited<ReturnType<typeof r.look>> | undefined;
  await r.runStep("mis-run", async () => {
    seen = await r.look(); // the step's first turn
    during = { tab: r.tabMission(), selected: r.web.selection!.get()?.id };
    await r.web.selection!.select("mis-page"); // the owner picks on the page mid-step: what he views, not the step's tab
    afterRepick = await r.look();
  });
  assert.deepEqual(seen!.listed, [r.paneId], "pane_list shows the attached tab in the running step's first turn");
  assert.equal(seen!.act.error, undefined, `the first pane action is allowed: ${JSON.stringify(seen!.act.error)}`);
  assert.equal(during.tab, "mis-run", "the tab carries the running mission");
  assert.equal(during.selected, "mis-page", "the page still shows the owner's pick");
  assert.deepEqual(afterRepick!.listed, [r.paneId], "a pick on the page mid-step does not take the tab from the step");
  assert.equal(afterRepick!.act.error, undefined);
  await r.mr.endMission("mis-run");
  // after the step, the next sync (every 3 s) brings the tab back to the page's pick
  for (let i = 0; i < 250 && r.tabMission() !== "mis-page"; i++) await new Promise((res) => setTimeout(res, 20));
  assert.equal(r.tabMission(), "mis-page", "the tab goes back to the page's pick once the step is over");
});
