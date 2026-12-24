import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it, test } from "node:test";

import { CoreClient } from "@trellis/aux-sdk";
import { PaneController } from "../../pane/src/controller/pane.ts";
import { fakeCore } from "../../pane/src/controller/fake.ts";
import { paneTools, type PaneToolHost } from "../../tools/src/pane.ts";
import { bindBrowserTabMission } from "./wire_services.ts";
import type { MissionsHandle } from "./missions.ts";
import { ADDON_RECONNECTING_PANE_ID, createAddonLink, desktopOpsFromSkills, learnedOpsFromSkills, LivePaneController, productionDesktop, SocketCoreApi, startPaneSocket, startPanes, withDesktopPanes, resolvePaneSocketPath, type PaneRpcController, type PanesHandle } from "./panes.ts";
import { resolveAuxSocketPath } from "./api.ts";
import { CorePaneHost, agentPaneTools, probePaneHost, type PaneCore } from "../../agent-runtime/src/pane-host.ts";
import { FakeUia, FakeWindowState, fakeCalculator, fakeNotepad } from "../../pane/src/desktop/fake.ts";
import { createNodeDesktop, desktopSupported, helperLayer, helperMode, type DesktopStep, type UiaOpLike } from "../../pane/src/desktop/index.ts";
import { Registry } from "../../tools/src/registry.ts";
import { ownOriginCheck } from "../../skills/src/driver.ts";
import { OPS_DIR, serializeAppOp, validateAppOp } from "../../skills/src/ops.ts";
import { createCanvasRoutes } from "../../canvas/src/server/index.ts";
import { SerialPublisher } from "../../pane/src/live/publish.ts";
import { createBrowserExt } from "./browser_ext.ts";
import { startMinionPages } from "./minion_pages.ts";
import { paneCall, spawnMain, startFakeCore, tempEndpoint, writeConfig } from "./testutil.ts";
import { wireMinionPages } from "./wire_ui_minion.ts";
import { createAgentControl } from "./agent_control.ts";
import type { ModeGate } from "../../pane/src/index.ts";
import { wireTrustMinion } from "./wire_trust_minion.ts";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function startCoreSrv(handles: Array<() => Promise<void>>, opts: { role: string; paneEnabled: boolean; liveEnabled?: boolean }) {
  const dir = makeTempDir("trellis-panes-");
  handles.push(async () => fs.rmSync(dir, { recursive: true, force: true }));
  return startFakeCore(dir, { ...opts, ledgerArray: true });
}

function fakeController(): { ctl: PaneRpcController; calls: Array<{ fn: string; args: unknown[] }> } {
  const calls: Array<{ fn: string; args: unknown[] }> = [];
  const lease = { state: "agent" as const, holder: "coder" };
  const pane = { pane_id: "p1", agent_id: "coder", app: "https://app.test", url: "https://app.test/", lease };
  const own = (paneId: string, agentId: string): void => {
    if (paneId !== "p1") throw Object.assign(new Error(`pane ${paneId} not found`), { code: "E_NOT_FOUND" });
    if (agentId !== "coder") throw Object.assign(new Error(`pane ${paneId} belongs to another agent`), { code: "E_FORBIDDEN" });
  };
  const ctl = {
    async open(p: unknown) {
      calls.push({ fn: "open", args: [p] });
      return { pane, snapshot: "[e1] button Go" };
    },
    async snapshot(paneId: string, agentId: string, opts?: unknown) {
      calls.push({ fn: "snapshot", args: [paneId, agentId, opts] });
      own(paneId, agentId);
      return { text: "[e1] button Go", url: pane.url, lease };
    },
    async act(paneId: string, agentId: string, request: unknown, opts?: { intent?: string; signal?: AbortSignal }) {
      calls.push({ fn: "act", args: [paneId, agentId, request, { intent: opts?.intent, signal: opts?.signal instanceof AbortSignal }] });
      own(paneId, agentId);
      return { ok: true, step: 1, kind: "click", summary: "clicked e1" };
    },
    async yieldLease(paneId: string, agentId: string, reason?: string) {
      calls.push({ fn: "yieldLease", args: [paneId, agentId, reason] });
      own(paneId, agentId);
      return { state: "paused" as const, holder: "owner" };
    },
    list(agentId?: string) {
      calls.push({ fn: "list", args: [agentId] });
      return agentId === "coder" ? [pane] : [];
    },
  } as unknown as PaneRpcController;
  return { ctl, calls };
}

describe("pane tools socket", () => {
  it("serves pane.open/snapshot/act/lease/list to a fake controller with the caller's agent id", async () => {
    const dir = makeTempDir("trellis-panesock-");
    const socketPath = path.join(dir, "sub", "pane.sock");
    const { ctl, calls } = fakeController();
    const srv = await startPaneSocket(ctl, socketPath);
    try {
      assert.equal(fs.statSync(socketPath).mode & 0o777, 0o600);

      const open = await paneCall(socketPath, "pane.open", { agent_id: "coder", session_id: "s1", url: "https://app.test/", viewport: { w: 800, h: 600 } });
      assert.deepEqual((open.result as { pane: { pane_id: string } }).pane.pane_id, "p1");
      assert.deepEqual(calls[0], { fn: "open", args: [{ agentId: "coder", sessionId: "s1", url: "https://app.test/", viewport: { w: 800, h: 600 } }] });

      const snap = await paneCall(socketPath, "pane.snapshot", { agent_id: "coder", pane_id: "p1", full: true });
      assert.equal((snap.result as { text: string }).text, "[e1] button Go");
      assert.deepEqual(calls[1]!.args, ["p1", "coder", { full: true }]);

      const act = await paneCall(socketPath, "pane.act", { agent_id: "coder", pane_id: "p1", request: { kind: "click", ref: "e1" }, intent: "press go" });
      assert.deepEqual(act.result, { ok: true, step: 1, kind: "click", summary: "clicked e1" });
      assert.deepEqual(calls[2]!.args, ["p1", "coder", { kind: "click", ref: "e1" }, { intent: "press go", signal: true }]);

      const lease = await paneCall(socketPath, "pane.lease", { agent_id: "coder", pane_id: "p1", op: "yield", reason: "need a human" });
      assert.deepEqual(lease.result, { state: "paused", holder: "owner" });
      assert.deepEqual(calls[3]!.args, ["p1", "coder", "need a human"]);

      const list = await paneCall(socketPath, "pane.list", { agent_id: "coder" });
      assert.equal((list.result as { panes: unknown[] }).panes.length, 1);
      assert.equal(((await paneCall(socketPath, "pane.list", { agent_id: "other" })).result as { panes: unknown[] }).panes.length, 0);
    } finally {
      await srv.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("pane.list over the real chain: stamp -> controller -> socket -> pane_list tool carries title, source, opened_by, opened_at, in_canvas", async () => {
    const dir = makeTempDir("trellis-panesock-");
    const socketPath = path.join(dir, "pane.sock");
    const core = fakeCore({ decision: "approve" });
    const ctl = new PaneController({ api: core.api });
    const srv = await startPaneSocket(ctl, socketPath);
    try {
      const owner = await ctl.open({ agentId: "coder", url: "https://shop.example/orders", stamp: { source: "owner_open_app", title: "Shop orders", opened_by: "human:ana", in_canvas: "main" } });
      await ctl.open({ agentId: "coder", url: "https://shop.example/orders", stamp: { mission_id: "m-1" } });
      const host: PaneToolHost = {
        open: async () => { throw new Error("unused"); },
        snapshot: async () => { throw new Error("unused"); },
        act: async () => { throw new Error("unused"); },
        yield: async () => { throw new Error("unused"); },
        list: async (agentId) => ((await paneCall(socketPath, "pane.list", { agent_id: agentId })).result as { panes: never[] }).panes,
      } as unknown as PaneToolHost;
      const tool = paneTools(() => host).find((t) => t.name === "pane_list")!;
      const out = await tool.run({}, { agentId: "coder" } as never);
      const panes = (out.details as { panes: Array<Record<string, string>> }).panes;
      const o = panes.find((x) => x.pane_id === owner.pane.pane_id)!;
      assert.deepEqual([o.title, o.source, o.opened_by, o.in_canvas, o.url], ["Shop orders", "owner_open_app", "human:ana", "main", "https://shop.example/orders"]);
      assert.match(o.opened_at!, /^\d{4}-/);
      const other = panes.find((x) => x.pane_id !== owner.pane.pane_id)!;
      assert.deepEqual([other.source, other.in_canvas], ["mission_task", "none"]);
      assert.match(out.text, /source=owner_open_app/);
    } finally {
      await ctl.closeAll("stop");
      await srv.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("pane.act screenshot over the real socket carries screenshot { media_type, base64 } and ledger holds only sha256", async () => {
    const dir = makeTempDir("trellis-panesock-");
    const socketPath = path.join(dir, "pane.sock");
    const core = fakeCore({ decision: "approve" });
    const ctl = new PaneController({ api: core.api });
    const srv = await startPaneSocket(ctl, socketPath);
    try {
      const opened = await ctl.open({ agentId: "coder", url: "https://shop.example/orders" });
      const res = (await paneCall(socketPath, "pane.act", {
        agent_id: "coder",
        pane_id: opened.pane.pane_id,
        request: { kind: "screenshot" },
      })).result as { ok: boolean; screenshot?: { media_type: string; base64: string } };
      assert.equal(res.ok, true);
      assert.equal(res.screenshot?.media_type, "image/jpeg");
      assert.ok(res.screenshot?.base64 && res.screenshot.base64.length > 0);
      assert.equal(JSON.stringify(core.sink.events).includes(res.screenshot!.base64), false);
    } finally {
      await ctl.closeAll("stop");
      await srv.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("answers controller and parameter errors with the shared error codes", async () => {
    const dir = makeTempDir("trellis-panesock-");
    const socketPath = path.join(dir, "pane.sock");
    const { ctl, calls } = fakeController();
    const srv = await startPaneSocket(ctl, socketPath);
    try {
      const other = await paneCall(socketPath, "pane.act", { agent_id: "mallory", pane_id: "p1", request: { kind: "click", ref: "e1" } });
      assert.equal(other.error?.data?.code, "E_FORBIDDEN");
      assert.equal((await paneCall(socketPath, "pane.snapshot", { agent_id: "coder", pane_id: "p404" })).error?.data?.code, "E_NOT_FOUND");
      const before = calls.length;
      assert.equal((await paneCall(socketPath, "pane.list", {})).error?.data?.code, "E_BAD_REQUEST");
      assert.equal((await paneCall(socketPath, "pane.open", { agent_id: "coder" })).error?.data?.code, "E_BAD_REQUEST");
      assert.equal((await paneCall(socketPath, "pane.act", { agent_id: "coder", pane_id: "p1", request: "click" })).error?.data?.code, "E_BAD_REQUEST");
      assert.equal((await paneCall(socketPath, "pane.lease", { agent_id: "coder", pane_id: "p1", op: "take_over" })).error?.data?.code, "E_FORBIDDEN");
      const unknown = await paneCall(socketPath, "pane.cdp", { agent_id: "coder" });
      assert.equal(unknown.error?.code, -32601);
      assert.equal(calls.length, before, "rejected calls must not reach the controller");
    } finally {
      await srv.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("startPanes", () => {
  const handles: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (handles.length > 0) {
      const fn = handles.pop()!;
      await fn();
    }
  });

  it("is a no-op when core client is null", async () => {
    const res = await startPanes({ core: null });
    assert.equal(res, undefined);
  });

  it("does not start A10 or canvas server on minion with [pane] disabled", async () => {
    const coreSrv = await startCoreSrv(handles, { role: "minion", paneEnabled: false });
    handles.push(() => coreSrv.close());
    const client = new CoreClient({ endpoint: coreSrv.endpoint });
    handles.push(() => client.close());

    const sockDir = makeTempDir("trellis-nopane-");
    handles.push(async () => fs.rmSync(sockDir, { recursive: true, force: true }));
    const paneSocketPath = path.join(sockDir, "pane.sock");
    const h = (await startPanes({ core: client, paneSocketPath })) as PanesHandle;
    handles.push(() => h.close());

    assert.equal(h.role, "minion");
    assert.equal(h.controller, null);
    assert.equal(h.canvas, null);
    // Card t_67ea0d28: the pane tools socket still serves, for the owner's attached browser tabs; opening a pane says why not.
    assert.equal(h.paneSocket?.socketPath, paneSocketPath);
    assert.deepEqual(await paneCall(paneSocketPath, "pane.list", { agent_id: "coder" }), { result: { panes: [] } });
    const open = await paneCall(paneSocketPath, "pane.open", { agent_id: "coder", url: "https://x.example" });
    assert.equal(open.error?.data?.code, "E_UNAVAILABLE");
  });

  it("starts A10 on minion with [pane] enabled and replies to live.lease", async () => {
    const coreSrv = await startCoreSrv(handles, { role: "minion", paneEnabled: true, liveEnabled: true });
    handles.push(() => coreSrv.close());
    const client = new CoreClient({ endpoint: coreSrv.endpoint });
    handles.push(() => client.close());

    const sockDir = makeTempDir("trellis-panesock-");
    handles.push(async () => fs.rmSync(sockDir, { recursive: true, force: true }));
    const paneSocketPath = path.join(sockDir, "pane.sock");
    const h = (await startPanes({ core: client, paneSocketPath })) as PanesHandle;
    handles.push(() => h.close());

    assert.equal(h.role, "minion");
    assert.ok(h.controller !== null);
    assert.equal(h.paneSocket?.socketPath, paneSocketPath);
    // The core's agent pane tools proxy reaches the real controller over the pane socket.
    assert.deepEqual(await paneCall(paneSocketPath, "pane.list", { agent_id: "coder" }), { result: { panes: [] } });
    assert.equal(h.canvas, null);

    // Push a live.lease for an unknown pane and verify live.reply is called with E_NOT_FOUND.
    const bodyB64 = Buffer.from(JSON.stringify({ pane_id: "missing-pane", op: "take_over", login: "cheng@example.com", role: "owner" })).toString("base64");
    coreSrv.pushLive({
      header: { kind: "live.lease", origin: "core", pane_id: "missing-pane", corr_id: "corr-1" },
      body: bodyB64,
    });

    await new Promise((r) => setTimeout(r, 80));
    const reply = coreSrv.requests.find((r) => r.method === "live.reply");
    assert.ok(reply, "expected live.reply call");
    assert.deepEqual((reply.params as { corr_id: string; payload: { ok: boolean; error: string } }).corr_id, "corr-1");
    assert.deepEqual((reply.params as { payload: { ok: boolean; error: string } }).payload, { ok: false, error: "E_NOT_FOUND" });
  });

  it("routes live.lease for ext- tabs through browserExt instead of E_NOT_FOUND", async () => {
    const coreSrv = await startCoreSrv(handles, { role: "minion", paneEnabled: true, liveEnabled: true });
    handles.push(() => coreSrv.close());
    const client = new CoreClient({ endpoint: coreSrv.endpoint });
    handles.push(() => client.close());

    const sockDir = makeTempDir("trellis-panesock-ext-");
    handles.push(async () => fs.rmSync(sockDir, { recursive: true, force: true }));
    const paneSocketPath = path.join(sockDir, "pane.sock");
    const h = (await startPanes({ core: client, paneSocketPath })) as PanesHandle;
    handles.push(() => h.close());

    const { session_token } = h.browserExt.service.pair(h.browserExt.service.issueTicket().ticket);
    let onMsg: ((text: string) => void) | undefined;
    h.browserExt.service.connect(session_token, {
      send: () => {},
      close: () => {},
      onMessage: (fn) => { onMsg = fn; },
      onClose: () => {},
    });
    assert.ok(onMsg, "expected onMessage handler");
    onMsg(JSON.stringify({ type: "tab_attached", tab: { tab_id: "tab-live", title: "Live", url: "https://example.com" } }));
    const paneId = h.controller!.list().find((p) => p.source === "browser_ext")?.pane_id;
    assert.ok(paneId, "expected browser_ext pane");

    const bodyB64 = Buffer.from(JSON.stringify({ pane_id: paneId, op: "take_over", login: "cheng@example.com", role: "owner" })).toString("base64");
    coreSrv.pushLive({
      header: { kind: "live.lease", origin: "core", pane_id: paneId, corr_id: "corr-ext-1" },
      body: bodyB64,
    });

    await new Promise((r) => setTimeout(r, 80));
    const reply = coreSrv.requests.find((r) => r.method === "live.reply" && (r.params as { corr_id?: string }).corr_id === "corr-ext-1");
    assert.ok(reply, "expected live.reply call for ext- tab");
    const payload = (reply.params as { payload: { ok: boolean; state?: string; error?: string } }).payload;
    assert.equal(payload.ok, true);
    assert.equal(payload.state, "human");
  });

  it("starts canvas server on overlord and A10 when [pane] is enabled", async () => {
    const coreSrv = await startCoreSrv(handles, { role: "overlord", paneEnabled: true, liveEnabled: true });
    handles.push(() => coreSrv.close());
    const client = new CoreClient({ endpoint: coreSrv.endpoint });
    handles.push(() => client.close());
    const sockDir = makeTempDir("trellis-canvas-");
    const canvasSocketPath = path.join(sockDir, "canvas.sock");
    handles.push(async () => fs.rmSync(sockDir, { recursive: true, force: true }));

    const h = (await startPanes({ core: client, canvasSocketPath, paneSocketPath: path.join(sockDir, "pane.sock") })) as PanesHandle;
    handles.push(() => h.close());

    assert.equal(h.role, "overlord");
    assert.ok(h.controller !== null);
    assert.ok(h.canvas !== null);
    assert.equal(fs.existsSync(canvasSocketPath), true);
  });
});

describe("pane tools socket overlay (card t_2b450745, e2e008 S04/S05)", () => {
  it("an agent pane.act arriving over the socket emits an overlay action item with the pane_action event_id", async () => {
    const { PaneController } = await import("../../pane/src/index.ts");
    const { fakeCore } = await import("../../pane/src/controller/fake.ts");
    const core = fakeCore();
    const overlay: Array<{ paneId: string; item: Record<string, unknown> }> = [];
    const ctl = new PaneController({ api: core.api, onOverlay: (paneId, item) => overlay.push({ paneId, item: item as Record<string, unknown> }) });
    const dir = makeTempDir("trellis-panesock-ov-");
    const socketPath = path.join(dir, "pane.sock");
    const srv = await startPaneSocket(ctl, socketPath);
    try {
      const open = await paneCall(socketPath, "pane.open", { agent_id: "coder", session_id: "s1", url: "https://shop.example/orders" });
      const paneId = (open.result as { pane: { pane_id: string } }).pane.pane_id;
      const snap = (open.result as { snapshot?: string }).snapshot ?? "";
      const ref = /\[(e\d+)\][^\n]*Search orders/.exec(snap)?.[1];
      assert.ok(ref, `search box ref in snapshot:\n${snap}`);
      const act = await paneCall(socketPath, "pane.act", { agent_id: "coder", pane_id: paneId, request: { kind: "type", ref, text: "1042" }, intent: "Search orders" });
      assert.equal(act.error, undefined, JSON.stringify(act.error));
      const out = act.result as { ok: boolean; event_id?: string };
      assert.equal(out.ok, true, JSON.stringify(out));
      const action = overlay.find((o) => o.item.item === "action");
      assert.ok(action, `overlay items: ${JSON.stringify(overlay.map((o) => o.item.item))}`);
      assert.equal(action.paneId, paneId);
      assert.equal(typeof action.item.event_id, "string");
      assert.notEqual(action.item.event_id, "");
      const pa = core.sink.events.find((e) => e.kind === "pane_action");
      assert.equal(action.item.event_id, pa?.event_id);
      assert.equal(action.item.kind, "type");
    } finally {
      await ctl.closeAll("stop");
      await srv.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("live pane navigation failures reach the canvas (card t_d6dd7916 rework)", () => {
  it("an unreachable open keeps the pane streaming: nav_error is published on live.overlay, a later nav_ok clears it", async () => {
    const { fakeCore } = await import("../../pane/src/controller/fake.ts");
    const { LivePaneController } = await import("./panes.ts");
    const core = fakeCore();
    core.browser.failNavigate("net::ERR_NAME_NOT_RESOLVED");
    const published: Array<Record<string, unknown>> = [];
    const publisher = {
      publish: async (header: Record<string, unknown>, body: Uint8Array | string) => {
        const text = typeof body === "string" ? body : Buffer.from(body).toString("utf8");
        if (header.kind === "live.overlay") published.push(JSON.parse(text) as Record<string, unknown>);
        return { ok: true };
      },
    };
    const liveCore = { call: async () => ({}), subscribe: () => () => {} };
    const ctl = new LivePaneController({ api: core.api, minion: "m1" }, liveCore as never, publisher as never);
    await assert.rejects(ctl.open({ agentId: "coder", url: "https://nope.example/" }), (e: Error & { code?: string }) => e.code === "E_UNREACHABLE");
    await new Promise((r) => setTimeout(r, 20));
    const err = published.find((p) => p.item === "nav_error");
    assert.ok(err, `published: ${JSON.stringify(published)}`);
    assert.match(String(err.message), /nope\.example/);
    core.browser.failNavigate(null);
    core.browser.emit("Page.frameNavigated", { frame: { id: "main", url: "https://ok.example/" } });
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(published.some((p) => p.item === "nav_ok"), `published: ${JSON.stringify(published)}`);
    await ctl.closeAll("stop");
  });
});


describe("minion page canvas frames (card t_c814f8a1, bug B1)", () => {
  it("a viewer watch on the local bridge makes a local pane stream live.frame to the canvas within 2 s, with no core live.subscribe", async () => {
    const { fakeCore } = await import("../../pane/src/controller/fake.ts");
    const { LivePaneController } = await import("./panes.ts");
    const { SerialPublisher } = await import("../../pane/src/live/publish.ts");
    const core = fakeCore();
    // the minion core takes live.publish (it goes to NATS) but never loops frames back to a subscriber
    const liveCore = { call: async () => ({}), subscribe: () => () => {}, publish: async () => ({ dropped: false }) };
    const publisher = new SerialPublisher(liveCore as never);
    const ctl = new LivePaneController({ api: core.api, minion: "m1" }, liveCore as never, publisher as never);
    try {
      const { pane } = await ctl.open({ agentId: "coder", url: "https://ok.example/" });
      const bridge = ctl.canvasBridge();
      const got: Array<{ kind: string; pane_id: string }> = [];
      const sub = await bridge.subscribeLive(["frame", "overlay", "withheld"], (m) => got.push({ kind: m.header.kind, pane_id: m.header.pane_id }), () => {});
      const ok = await bridge.publishWatch("m1", { viewer_id: "v1", pane_id: (pane as any).pane_id, profile: "full", until: new Date(Date.now() + 30000).toISOString() } as never);
      assert.equal(ok, true);
      const deadline = Date.now() + 2000;
      let sid = 0;
      while (Date.now() < deadline && !got.some((m) => m.kind === "live.frame")) {
        core.browser.emit("Page.screencastFrame", { data: Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x50, 0x00, 0x64, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9]).toString("base64"), sessionId: ++sid, metadata: { deviceWidth: 100, deviceHeight: 80 } });
        await new Promise((r) => setTimeout(r, 25));
      }
      sub.close();
      assert.ok(got.some((m) => m.kind === "live.frame" && m.pane_id === (pane as any).pane_id), `messages: ${JSON.stringify(got)}`);
    } finally {
      await ctl.closeAll("stop");
    }
  });
});

describe("browser extension on the node (card t_67ea0d28)", () => {
  const handles: Array<() => Promise<void>> = [];
  afterEach(async () => {
    while (handles.length > 0) await handles.pop()!();
  });

  it("a fake extension attaches a tab: pane tools list it, snapshot and act go to it, the act is a ledger pane_action, the canvas gets nav and frame, detach closes it", async () => {
    const http = await import("node:http");
    const coreSrv = await startCoreSrv(handles, { role: "minion", paneEnabled: false });
    handles.push(() => coreSrv.close());
    const client = new CoreClient({ endpoint: coreSrv.endpoint });
    handles.push(() => client.close());
    const sockDir = makeTempDir("trellis-ext-");
    handles.push(async () => fs.rmSync(sockDir, { recursive: true, force: true }));
    const paneSocketPath = path.join(sockDir, "pane.sock");
    const h = (await startPanes({ core: client, paneSocketPath, extApprove: async () => ({ approved: true }) })) as PanesHandle;
    handles.push(() => h.close());

    // what a minion's page server does with the extension routes
    const srv = http.createServer((req, res) => void h.browserExt.http.handle(req, res).then((d) => d || (res.writeHead(404), res.end())));
    srv.on("upgrade", (req, sock, head) => void (h.browserExt.http.upgrade(req, sock, head) || sock.destroy()));
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    handles.push(async () => { srv.closeAllConnections(); await new Promise<void>((r) => srv.close(() => r())); });
    const base = `127.0.0.1:${(srv.address() as net.AddressInfo).port}`;

    const post = async (p: string, body: unknown) => (await fetch(`http://${base}${p}`, { method: "POST", body: JSON.stringify(body) })).json() as Promise<Record<string, any>>;
    const t = await post("/mission/api/browser/ticket", {});
    const paired = await post("/mission/api/browser/pair", { ticket: t.ticket });
    const ws = new WebSocket(`ws://${base}/mission/api/browser/session`, [`trellis-ext.${paired.session_token}`]);
    handles.push(async () => ws.close());
    const got: Array<Record<string, any>> = [];
    await new Promise<void>((r) => (ws.onopen = () => r()));
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data)) as Record<string, any>;
      got.push(m);
      if (m.type === "snapshot") ws.send(JSON.stringify({ type: "snapshot_result", req_id: m.req_id, ok: true, result: { text: "[e1] button Save", url: "https://mail.example.com/inbox", title: "Inbox" } }));
      if (m.type === "act") ws.send(JSON.stringify({ type: "act_result", req_id: m.req_id, ok: true, result: "clicked" }));
    };
    ws.send(JSON.stringify({ type: "tab_attached", tab: { tab_id: 42, title: "Inbox", url: "https://mail.example.com/inbox" } }));
    const until = async (fn: () => boolean) => {
      for (let i = 0; i < 100 && !fn(); i++) await new Promise((r) => setTimeout(r, 20));
      assert.ok(fn(), "condition not met in time");
    };
    await until(() => (h.browserExt.service.list().length === 1));

    // the pane tools (what the core proxies agent pane_* calls to)
    const listed = (await paneCall(paneSocketPath, "pane.list", { agent_id: "overlord" })).result as { panes: Array<Record<string, unknown>> };
    assert.equal(listed.panes.length, 1);
    const paneId = String(listed.panes[0]!.pane_id);
    assert.match(paneId, /^x-42-[0-9a-f]{6}$/);
    assert.equal(listed.panes[0]!.source, "browser_ext");
    const snap = (await paneCall(paneSocketPath, "pane.snapshot", { agent_id: "overlord", pane_id: paneId })).result as { text: string; url: string };
    assert.match(snap.text, /<untrusted source="pane">[\s\S]*\[e1\] button Save/);
    assert.equal(snap.url, "https://mail.example.com/inbox");
    const act = (await paneCall(paneSocketPath, "pane.act", { agent_id: "overlord", pane_id: paneId, request: { kind: "click", ref: "e1" }, intent: "save" })).result as { ok: boolean; event_id?: string };
    assert.equal(act.ok, true);
    assert.ok(act.event_id);
    assert.deepEqual(got.find((m) => m.type === "act")!.action, { kind: "click", ref: "e1" });
    const ledger = coreSrv.requests.find((r) => r.method === "ledger.append");
    const ev = (ledger!.params as { events: Array<{ agent_id: string; kind: string; payload: Record<string, unknown> }> }).events[0]!;
    assert.equal(ev.kind, "pane_action");
    assert.equal(ev.agent_id, "overlord");
    assert.equal(ev.payload.url, "https://mail.example.com/inbox");
    assert.equal(ev.payload.result, "ok");

    // the canvas: nav (title) when attached, an action overlay for the act, a frame from the screencast
    const kinds = () => coreSrv.published.map((p) => `${p.header.kind}:${p.header.pane_id}`);
    await until(() => coreSrv.published.some((p) => p.header.kind === "live.overlay" && JSON.parse(p.body.toString()).item === "action"));
    const nav = coreSrv.published.find((p) => p.header.kind === "live.overlay" && JSON.parse(p.body.toString()).item === "nav")!;
    assert.equal(JSON.parse(nav.body.toString()).title, "Inbox");
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64");
    ws.send(JSON.stringify({ type: "frame", tab_id: 42, jpeg_b64: jpeg, w: 640, h: 480 }));
    await until(() => coreSrv.published.some((p) => p.header.kind === "live.frame"));
    const frame = coreSrv.published.find((p) => p.header.kind === "live.frame")!;
    assert.equal(frame.header.pane_id, paneId);
    assert.equal(frame.header.body_type, "image/jpeg");
    assert.equal(frame.header.w, 640);
    assert.deepEqual([...frame.body], [0xff, 0xd8, 0xff, 0xd9]);
    assert.ok(kinds().every((k) => k.endsWith(paneId)));

    // detach removes the pane from the tools and from the canvas
    ws.send(JSON.stringify({ type: "tab_detached", tab_id: 42 }));
    await until(() => h.browserExt.service.list().length === 0);
    assert.deepEqual((await paneCall(paneSocketPath, "pane.list", { agent_id: "overlord" })).result, { panes: [] });
    await until(() => coreSrv.published.some((p) => p.header.kind === "live.overlay" && JSON.parse(p.body.toString()).item === "pane_closed"));
    const gone = await paneCall(paneSocketPath, "pane.snapshot", { agent_id: "overlord", pane_id: paneId });
    assert.equal(gone.error?.data?.code, "detached");
  });
});


describe("attached tabs belong to the selected mission (card t_88ec307b)", () => {
  const handles: Array<() => Promise<void>> = [];
  afterEach(async () => {
    while (handles.length > 0) await handles.pop()!();
  });

  it("the pane carries the selected mission; its agent lists and drives it, another mission's agent does not; a switch re-stamps; the chat assistant sees all", async () => {
    const http = await import("node:http");
    const coreSrv = await startCoreSrv(handles, { role: "minion", paneEnabled: false });
    handles.push(() => coreSrv.close());
    const client = new CoreClient({ endpoint: coreSrv.endpoint });
    handles.push(() => client.close());
    const sockDir = makeTempDir("trellis-ext-");
    handles.push(async () => fs.rmSync(sockDir, { recursive: true, force: true }));
    const paneSocketPath = path.join(sockDir, "pane.sock");
    const h = (await startPanes({ core: client, paneSocketPath })) as PanesHandle;
    handles.push(() => h.close());

    // the node's wiring (wire_services): the Operation page picked m1; agents a1 / a2 run for m1 / m2
    const web: { selection?: { get(): unknown; select(id: string | null): Promise<void> } } & { listMissions: () => Array<{ mission_id: string; name?: string }> } = {
      listMissions: () => [{ mission_id: "m1", name: "Inbox cleanup" }, { mission_id: "m2", name: "Travel" }],
    };
    const agents: Record<string, string> = { a1: "m1", a2: "m2" };
    const runner = { currentMission: () => undefined, missionOfAgent: (a: string) => agents[a] };
    const unbind = bindBrowserTabMission(h.browserExt.service, { web, runner } as never);
    handles.push(async () => unbind());
    await web.selection!.select("m1");

    const srv = http.createServer((req, res) => void h.browserExt.http.handle(req, res).then((d) => d || (res.writeHead(404), res.end())));
    srv.on("upgrade", (req, sock, head) => void (h.browserExt.http.upgrade(req, sock, head) || sock.destroy()));
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    handles.push(async () => { srv.closeAllConnections(); await new Promise<void>((r) => srv.close(() => r())); });
    const base = `127.0.0.1:${(srv.address() as net.AddressInfo).port}`;
    const post = async (p: string, body: unknown) => (await fetch(`http://${base}${p}`, { method: "POST", body: JSON.stringify(body) })).json() as Promise<Record<string, any>>;
    const t = await post("/mission/api/browser/ticket", {});
    const paired = await post("/mission/api/browser/pair", { ticket: t.ticket });
    const ws = new WebSocket(`ws://${base}/mission/api/browser/session`, [`trellis-ext.${paired.session_token}`]);
    handles.push(async () => ws.close());
    await new Promise<void>((r) => (ws.onopen = () => r()));
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data)) as Record<string, any>;
      if (m.type === "snapshot") ws.send(JSON.stringify({ type: "snapshot_result", req_id: m.req_id, ok: true, result: { text: "[e1] button Save", url: "https://mail.example.com/inbox", title: "Inbox" } }));
    };
    ws.send(JSON.stringify({ type: "tab_attached", tab: { tab_id: 42, title: "Inbox", url: "https://mail.example.com/inbox" } }));
    const until = async (fn: () => boolean) => {
      for (let i = 0; i < 100 && !fn(); i++) await new Promise((r) => setTimeout(r, 20));
      assert.ok(fn(), "condition not met in time");
    };
    await until(() => h.browserExt.service.list().length === 1);
    assert.equal(h.browserExt.service.list()[0]!.mission_id, "m1");
    assert.equal(h.browserExt.service.list()[0]!.mission_name, "Inbox cleanup");

    const list = async (agent: string) => ((await paneCall(paneSocketPath, "pane.list", { agent_id: agent })).result as { panes: Array<Record<string, unknown>> }).panes;
    const paneId = String((await list("a1"))[0]!.pane_id);
    assert.equal((await list("a1")).length, 1);
    assert.equal((await list("a2")).length, 0);
    assert.equal((await list("chat-assistant")).length, 1);
    const snap = (await paneCall(paneSocketPath, "pane.snapshot", { agent_id: "a1", pane_id: paneId })).result as { text: string };
    assert.match(snap.text, /button Save/);
    const denied = await paneCall(paneSocketPath, "pane.snapshot", { agent_id: "a2", pane_id: paneId });
    assert.equal(denied.error?.data?.code, "E_FORBIDDEN");

    // the owner picks m2 on the Operation page: the tab moves, with an audit row
    await web.selection!.select("m2");
    assert.equal(h.browserExt.service.list()[0]!.mission_id, "m2");
    assert.equal((await list("a1")).length, 0);
    assert.equal((await list("a2")).length, 1);
    const rows = coreSrv.requests.filter((r) => r.method === "ledger.append").flatMap((r) => (r.params as { events: Array<{ payload: Record<string, unknown> }> }).events);
    assert.ok(rows.some((e) => e.payload.summary === "tab moved to mission Travel"));

    // the owner chooses no mission: the real binding keeps it (does not fall back to the latest mission)
    await web.selection!.select(null);
    assert.equal(h.browserExt.service.list()[0]!.mission_id, undefined);
    assert.equal((await list("a2")).length, 0);
    assert.equal((await list("chat-assistant")).length, 1);
  });

  it("picking a mission through the real mission http chain (POST /mission/api/selected) moves the attached tab (card t_7fc1a196)", async () => {
    const http = await import("node:http");
    const { mountMissionHttp, startMissions } = await import("./missions.ts");
    const coreSrv = await startCoreSrv(handles, { role: "minion", paneEnabled: false });
    handles.push(() => coreSrv.close());
    const client = new CoreClient({ endpoint: coreSrv.endpoint });
    handles.push(() => client.close());
    const sockDir = makeTempDir("trellis-ext-");
    handles.push(async () => fs.rmSync(sockDir, { recursive: true, force: true }));
    const paneSocketPath = path.join(sockDir, "pane.sock");
    const h = (await startPanes({ core: client, paneSocketPath })) as PanesHandle;
    handles.push(() => h.close());

    // a real missions handle (the missions.http chain + web router) over a fake overlord core
    const ledger: Array<{ seq: number; event_id: string; kind: string; ts: string; payload: Record<string, unknown> }> = [];
    const mcore = {
      async hello() { return { role: "overlord" }; },
      async call(method: string) { if (method === "fleet.status") return { nodes: [] }; throw new Error(`unexpected ${method}`); },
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
    const missions = (await startMissions({ core: null, missionsCore: mcore as never, pollMs: 60_000, stateDir: sockDir, configDir: sockDir })) as MissionsHandle;
    handles.push(() => missions.close());
    let mounted: ((req: any, res: any) => Promise<boolean>) | null = null;
    mountMissionHttp({ mountMission: (fn: any) => { mounted = fn; } } as never, missions, h.browserExt.http);
    const agents: Record<string, string> = {};
    const unbind = bindBrowserTabMission(h.browserExt.service, { web: missions.web, runner: { currentMission: () => undefined, missionOfAgent: (a: string) => agents[a] } } as never);
    handles.push(async () => unbind());

    const srv = http.createServer((req, res) => void mounted!(req, res).then((d) => d || (res.writeHead(404), res.end())));
    srv.on("upgrade", (req, sock, head) => void (h.browserExt.http.upgrade(req, sock, head) || sock.destroy()));
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    handles.push(async () => { srv.closeAllConnections(); await new Promise<void>((r) => srv.close(() => r())); });
    const base = `127.0.0.1:${(srv.address() as net.AddressInfo).port}`;
    const post = async (p: string, body: unknown) => (await fetch(`http://${base}${p}`, { method: "POST", headers: { "trellis-login": "ana" }, body: JSON.stringify(body) })).json() as Promise<Record<string, any>>;

    const mA = (await post("/mission/api/missions", { text: "mission alpha" })).mission.mission_id as string;
    const mB = (await post("/mission/api/missions", { text: "mission beta" })).mission.mission_id as string;
    assert.ok(mA && mB && mA !== mB);
    agents.agentA = mA;
    agents.agentB = mB;

    // the page selects A (restored selection), then a tab attaches
    assert.equal(((await post("/mission/api/selected", { mission_id: mA })).mission as { id: string }).id, mA);
    const t = await post("/mission/api/browser/ticket", {});
    const paired = await post("/mission/api/browser/pair", { ticket: t.ticket });
    const ws = new WebSocket(`ws://${base}/mission/api/browser/session`, [`trellis-ext.${paired.session_token}`]);
    handles.push(async () => ws.close());
    await new Promise<void>((r) => (ws.onopen = () => r()));
    ws.send(JSON.stringify({ type: "tab_attached", tab: { tab_id: 7, title: "Inbox", url: "https://mail.example.com/inbox" } }));
    const until = async (fn: () => boolean) => {
      for (let i = 0; i < 100 && !fn(); i++) await new Promise((r) => setTimeout(r, 20));
      assert.ok(fn(), "condition not met in time");
    };
    await until(() => h.browserExt.service.list().length === 1);
    assert.equal(h.browserExt.service.list()[0]!.mission_id, mA);
    const list = async (agent: string) => ((await paneCall(paneSocketPath, "pane.list", { agent_id: agent })).result as { panes: unknown[] }).panes;
    assert.equal((await list("agentA")).length, 1);
    assert.equal((await list("agentB")).length, 0);

    // the owner picks B on the Operation page: POST /mission/api/selected, through mountMissionHttp
    assert.equal(((await post("/mission/api/selected", { mission_id: mB })).mission as { id: string }).id, mB);
    assert.equal(h.browserExt.service.list()[0]!.mission_id, mB);
    assert.equal((await list("agentB")).length, 1);
    assert.equal((await list("agentA")).length, 0);
    const rows = coreSrv.requests.filter((r) => r.method === "ledger.append").flatMap((r) => (r.params as { events: Array<{ payload: Record<string, unknown> }> }).events);
    assert.ok(rows.some((e) => String(e.payload.summary).startsWith("tab moved to mission")), "audit row for the move");
  });
});

// ---------------------------------------------------------------------------------------------------------------- R75-4 / R75-5

/** The agent's PaneCore, answered by the real pane socket the way the core proxies pane.act (it adds nothing, the host stamps agent_id). */
function socketPaneCore(socketPath: string): PaneCore {
  return {
    async call<R>(method: string, params: Record<string, unknown>): Promise<R> {
      const r = await paneCall(socketPath, method, params);
      if (r.error) throw Object.assign(new Error(r.error.data?.message ?? r.error.message), { code: r.error.data?.code ?? "E_INTERNAL" });
      return r.result as R;
    },
  };
}

function writeShopDriver(skillsDir: string, over: Record<string, unknown> = {}): void {
  const dir = path.join(skillsDir, "app-driver-shop");
  fs.mkdirSync(path.join(dir, OPS_DIR), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "SKILL.md"),
    ["---", "name: app-driver-shop", "description: Driver for the shop console", "version: 1.0.0", "app_origins:", "  - https://shop.example", "app_kind: web", "read_ops:", "  - list_orders", "---", "", "# Steps", "1. Open the orders page", ""].join("\n"),
  );
  const r = validateAppOp(
    {
      kind: "http",
      name: "list_orders",
      description: "List the open shop orders by status",
      params: { status: { type: "string", default: "open" } },
      request: { method: "GET", url: "https://shop.example/api/orders", query: { status: "{{status}}" } },
      response: { extract: "$.orders[*].id", format: "json" },
      checks: [{ status: 200 }, { path: "$.orders", exists: true }],
      readOnly: true,
      auth: "pane-profile",
      untrusted: true,
      ...over,
    },
    { isOwnOrigin: ownOriginCheck(["https://shop.example"]) },
  );
  assert.ok(r.ok, JSON.stringify(r));
  fs.writeFileSync(path.join(dir, OPS_DIR, "list_orders.json"), serializeAppOp((r as { op: never }).op));
}

describe("app_op through the production wiring (R75-4 end to end)", () => {
  async function chain(extra: { decision?: "approve" | "deny"; gate?: "confirm" } = {}) {
    const dir = makeTempDir("trellis-appop-");
    const skillsDir = path.join(dir, "skills");
    writeShopDriver(skillsDir);
    const core = fakeCore({ decision: extra.decision ?? "approve" });
    const { OpPacer } = await import("../../pane/src/driver/op_call.ts");
    const node = { ...learnedOpsFromSkills({ skillsDir, ttlMs: 0 }), pacer: new OpPacer({ sleep: async () => {} }) };
    const ctl = new PaneController({ api: core.api, learnedOps: node });
    if (extra.gate) ctl.setModeGate(() => ({ decision: "confirm", rule: "apprentice_run", mode: "advisor" }));
    const socketPath = path.join(dir, "pane.sock");
    const srv = await startPaneSocket(ctl, socketPath);
    const host = new CorePaneHost(socketPaneCore(socketPath));
    const tools = paneTools(() => host);
    const page = { status: 200, text: JSON.stringify({ orders: [{ id: "1001" }, { id: "1002" }] }), calls: [] as string[] };
    core.browser.setPageFetch((q) => (page.calls.push(q.url), { status: page.status, text: page.text }));
    const opened = await ctl.open({ agentId: "coder", url: "https://shop.example/orders" });
    const ctx = { agentId: "coder", sessionId: "s1" } as never;
    const tool = (n: string) => tools.find((t) => t.name === n)!;
    return {
      core, ctl, page, tool, ctx, paneId: opened.pane.pane_id,
      async done() {
        await ctl.closeAll("stop");
        await srv.close();
        fs.rmSync(dir, { recursive: true, force: true });
      },
    };
  }

  it("an agent's app_op on a fixture pane returns the op's extract in one call, with no clicks; the tool is visible on a node with panes", async () => {
    const c = await chain();
    try {
      const appOp = c.tool("app_op");
      assert.equal(appOp.available?.(c.ctx), true, "visible, not hidden");
      const listed = await appOp.run({ app: "https://shop.example" }, c.ctx, new AbortController().signal);
      assert.match(listed.text, /list_orders: List the open shop orders by status/);
      const before = c.core.sink.log.length;
      const out = await appOp.run({ app: "https://shop.example", op: "list_orders", args: {} }, c.ctx, new AbortController().signal);
      assert.match(out.text, /untrusted data from learned op list_orders/);
      assert.match(out.text, /1001/);
      assert.match(out.text, /1002/);
      assert.equal(out.isError, undefined);
      assert.equal(out.details && (out.details as { tier?: string }).tier, "API");
      assert.deepEqual(c.core.sink.log.slice(before).filter((l) => l.startsWith("cdp:")), ["cdp:Runtime.evaluate"]);
      assert.deepEqual(c.page.calls, ["https://shop.example/api/orders?status=open"]);
      const ev = c.core.sink.events.find((e) => e.kind === "pane_action" && e.payload.tier === "API");
      assert.equal(ev?.payload.result, "ok");
      assert.equal((out.details as { event_id?: string }).event_id, ev?.event_id);
    } finally {
      await c.done();
    }
  });

  it("pane_act kind read picks the op from plain words and answers from it", async () => {
    const c = await chain();
    try {
      const out = await c.tool("pane_act").run({ pane_id: c.paneId, kind: "read", text: "list the open shop orders" }, c.ctx, new AbortController().signal);
      assert.match(out.text, /read via API list_orders/);
      assert.match(out.text, /1001/);
    } finally {
      await c.done();
    }
  });

  it("Apprentice: the call waits for the owner's card and runs once approved; a Deny runs nothing", async () => {
    const yes = await chain({ gate: "confirm", decision: "approve" });
    try {
      const out = await yes.tool("app_op").run({ app: "https://shop.example", op: "list_orders" }, yes.ctx, new AbortController().signal);
      assert.match(out.text, /1001/);
      assert.equal(yes.core.calls.filter((x) => x.method === "escalate").length, 1);
    } finally {
      await yes.done();
    }
    const no = await chain({ gate: "confirm", decision: "deny" });
    try {
      const out = await no.tool("app_op").run({ app: "https://shop.example", op: "list_orders" }, no.ctx, new AbortController().signal);
      assert.equal(out.isError, true);
      assert.match(out.text, /approval_denied/);
      assert.deepEqual(no.page.calls, []);
    } finally {
      await no.done();
    }
  });

  it("the fixture changes shape: the tool says the op is stale and gives the page's snapshot; the next call does not touch the page; the snapshot path works", async () => {
    const c = await chain();
    try {
      c.page.text = JSON.stringify({ results: [] });
      const first = await c.tool("app_op").run({ app: "https://shop.example", op: "list_orders" }, c.ctx, new AbortController().signal);
      assert.equal(first.isError, true);
      assert.match(first.text, /op_check_failed/);
      assert.match(first.text, /marked stale/);
      assert.match(first.text, /Apprentice/);
      assert.match(first.text, /Next rung: pane_snapshot and pane_act/);
      assert.match(first.text, /Search orders/);
      const second = await c.tool("app_op").run({ app: "https://shop.example", op: "list_orders" }, c.ctx, new AbortController().signal);
      assert.match(second.text, /op_stale/);
      assert.equal(c.page.calls.length, 1, "no second request");
      const listed = await c.tool("app_op").run({ app: "https://shop.example" }, c.ctx, new AbortController().signal);
      assert.match(listed.text, /\[stale/);
      // rung 2: the page's own snapshot and an action on it
      const snap = await c.tool("pane_snapshot").run({ pane_id: c.paneId }, c.ctx, new AbortController().signal);
      assert.match(snap.text, /Search orders/);
      const timeline = c.core.sink.events.filter((e) => e.kind === "pane_action" && e.payload.tier === "API").map((e) => e.payload.summary);
      assert.deepEqual(timeline, ["API list_orders (failed) -> page", "API list_orders (failed) -> page"], "the failed call and the call that was not made, both read API (failed) -> page");
    } finally {
      await c.done();
    }
  });

  it("login expired falls back to the screen and the op works again once the pane is signed in", async () => {
    const c = await chain();
    try {
      c.page.status = 401;
      const a = await c.tool("app_op").run({ app: "https://shop.example", op: "list_orders" }, c.ctx, new AbortController().signal);
      assert.match(a.text, /login_expired/);
      assert.match(a.text, /sign in again/i);
      c.page.status = 200;
      const b = await c.tool("app_op").run({ app: "https://shop.example", op: "list_orders" }, c.ctx, new AbortController().signal);
      assert.match(b.text, /1001/);
    } finally {
      await c.done();
    }
  });

  it("an agent with no pane controller on this node: pane.act app_op answers E_UNAVAILABLE", async () => {
    const dir = makeTempDir("trellis-appop-none-");
    const socketPath = path.join(dir, "pane.sock");
    const srv = await startPaneSocket({ list: () => [] } as unknown as PaneRpcController, socketPath);
    try {
      const host = new CorePaneHost(socketPaneCore(socketPath));
      await assert.rejects(() => host.appOps.list("https://shop.example", "coder"), { code: "E_UNAVAILABLE" });
    } finally {
      await srv.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("learnedOpsFromSkills reads read_ops of the app-driver skill by origin, http ops only, and sees a skill saved after the first look", async () => {
    const dir = makeTempDir("trellis-appop-skills-");
    try {
      const n = learnedOpsFromSkills({ skillsDir: path.join(dir, "skills"), ttlMs: 0 });
      await n.refresh!();
      assert.deepEqual(n.ops("https://shop.example"), []);
      writeShopDriver(path.join(dir, "skills"));
      await n.refresh!();
      assert.deepEqual(n.ops("https://shop.example/orders").map((o) => o.name), ["list_orders"]);
      assert.deepEqual(n.ops("https://other.example"), []);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});


// ---------------------------------------------------------------------------------------------- R75-8b desktop, wired end to end

describe("desktop ops and tools through the production wiring (R75-8b)", () => {
  const calcRead: UiaOpLike = { name: "read_display", description: "Read the calculator display", params: {}, uia: { window: { name: "Calculator" }, steps: [{ verb: "readname", id: "CalculatorResults" }] } };

  async function chain(o: { desktop?: "off" | "on"; mode?: "allow" | "confirm"; approved?: boolean } = {}) {
    const dir = makeTempDir("trellis-desktop-");
    const core = fakeCore({ decision: "approve" });
    const ctl = new PaneController({ api: core.api });
    const uia = new FakeUia();
    uia.addWindow(fakeCalculator());
    uia.addWindow(fakeNotepad());
    const steps: DesktopStep[] = [];
    const asked: string[] = [];
    const desktop =
      o.desktop === "off"
        ? null
        : createNodeDesktop({
            layer: () => uia,
            ops: (app) => (app === "desktop:calculator" ? [calcRead] : []),
            gate: () => ({ decision: o.mode ?? "allow", rule: `mode-${o.mode ?? "allow"}`, mode: "operator" }),
            approve: async (q) => (asked.push(q.summary), { approved: o.approved ?? true }),
            record: (st) => void steps.push(st),
            sleep: async () => undefined,
          });
    const socketPath = path.join(dir, "pane.sock");
    const srv = await startPaneSocket(ctl, socketPath, { desktop });
    const host = await probePaneHost(socketPaneCore(socketPath), "coder", { attempts: 1 });
    assert.ok(host, "the node has panes");
    const reg = new Registry();
    for (const t of agentPaneTools(host)) reg.register(t);
    const ctx = { agentId: "coder", sessionId: "s1", workspace: dir, home: dir } as never;
    let n = 0;
    return {
      uia, steps, asked, host, reg, ctx, socketPath,
      run: (name: string, args: unknown) => reg.runTool(name, args, { ...(ctx as object), toolCallId: `tc-${++n}` } as never),
      async done() {
        await ctl.closeAll("stop");
        await srv.close();
        fs.rmSync(dir, { recursive: true, force: true });
      },
    };
  }
  const out = (r: { content: Array<{ type: string; text?: string }>; details?: unknown }) => r.content.map((c) => c.text ?? "").join("");

  it("an agent's app_op on desktop:calculator reaches DesktopOpRunner and returns the op's answer in one call, tier UIA", async () => {
    const c = await chain();
    try {
      assert.ok(c.host?.desktop, "a node with a desktop says so");
      assert.ok((await c.reg.availability(c.ctx)).available.some((t) => t.name === "desktop_snapshot"));
      const listed = await c.run("app_op", { app: "desktop:calculator" });
      assert.match(out(listed), /read_display: Read the calculator display/);
      const r = await c.run("app_op", { app: "desktop:calculator", op: "read_display" });
      assert.match(out(r), /untrusted data from learned op read_display/);
      assert.match(out(r), /Display is 0/);
      assert.equal((r.details as { data?: { tier?: string } }).data?.tier, "UIA");
      assert.equal(c.steps.length, 1, "one timeline step for the call");
      assert.equal(c.steps[0]!.tier, "UIA");
      assert.equal(JSON.stringify(c.steps[0]).includes("Display is"), false, "hashes and counts only");
    } finally {
      await c.done();
    }
  });

  it("an op the app does not have names the ops it has; a web app still goes to the pane controller", async () => {
    const c = await chain();
    try {
      const bad = await c.run("app_op", { app: "desktop:calculator", op: "nope" });
      assert.match(out(bad), /op_not_found/);
      assert.match(out(bad), /read_display/);
      const web = await c.run("app_op", { app: "https://shop.example" });
      assert.match(out(web), /no learned ops/);
    } finally {
      await c.done();
    }
  });

  it("desktop_snapshot returns the redacted UIA tree with refs; desktop_act acts through a pattern and the display moves", async () => {
    const c = await chain();
    try {
      const snap = await c.run("desktop_snapshot", { window: { name: "Calculator" } });
      assert.match(out(snap), /untrusted app content/);
      assert.match(out(snap), /num7Button/);
      const ref = /\[?(e\d+)\]?[^\n]*num7Button/.exec(out(snap))?.[1];
      assert.ok(ref, out(snap));
      const act = await c.run("desktop_act", { window: { name: "Calculator" }, verb: "invoke", ref });
      assert.match(out(act), /invoke done on/);
      assert.ok(c.uia.calls.some((x) => x.startsWith("act invoke")), c.uia.calls.join("|"));
      const read = await c.run("app_op", { app: "desktop:calculator", op: "read_display" });
      assert.match(out(read), /Display is 7/);
      // an owner's tab title stays hidden in the snapshot an agent gets
      const pad = await c.run("desktop_snapshot", { window: { cls: "Notepad" } });
      assert.equal(out(pad).includes("owner-notes.txt"), false);
      assert.equal(out(pad).includes("private owner text"), false);
    } finally {
      await c.done();
    }
  });

  it("failures keep their code: no window is uia_no_window; Apprentice asks the owner and a denial touches nothing", async () => {
    const c = await chain();
    try {
      const none = await c.run("desktop_snapshot", { window: { name: "NoSuchApp" } });
      assert.match(out(none), /uia_no_window/);
    } finally {
      await c.done();
    }
    const d = await chain({ mode: "confirm", approved: false });
    try {
      const r = await d.run("app_op", { app: "desktop:calculator", op: "read_display" });
      assert.match(out(r), /approval_denied/);
      const a = await d.run("desktop_snapshot", { window: { name: "Calculator" } });
      const ref = /\[?(e\d+)\]?[^\n]*num7Button/.exec(out(a))?.[1]!;
      const act = await d.run("desktop_act", { window: { name: "Calculator" }, verb: "invoke", ref });
      assert.match(out(act), /approval_denied/);
      assert.equal(d.asked.length, 2, "one card for the op and one for the act");
      assert.deepEqual(d.uia.calls.filter((x) => x.startsWith("act")), [], "nothing was touched");
    } finally {
      await d.done();
    }
  });

  it("cu27: a window given only by its handle reaches the driver with that handle; the other Calculator stays as it was", async () => {
    const c = await chain();
    try {
      // two Calculators with one title and one pid (cu20 B2); only the handle tells them apart
      const a = c.uia.addWindow(fakeCalculator());
      a.win = { ...a.win, handle: "6620954" };
      const b = c.uia.wins.find((w) => w !== a && w.win.title === a.win.title) ?? assert.fail("the chain's Calculator");
      b.win = { ...b.win, handle: "1313890", pid: a.win.pid };
      const display = (w: FakeWindowState) => w.nodes.find((n) => n.automationId === "CalculatorResults")!.name;
      const snap = await paneCall(c.socketPath, "pane.act", { agent_id: "coder", pane_id: "*", request: { kind: "desktop", action: "snapshot", window: { handle: "1313890" } } });
      assert.equal((snap.result as { ok?: boolean; code?: string })?.ok, true, JSON.stringify(snap));
      const act = await c.run("desktop_act", { window: { handle: "1313890" }, verb: "invoke", locator: { id: "num7Button" } });
      assert.match(out(act), /invoke done on/);
      assert.equal(display(b), "Display is 7", "the named window changed");
      assert.equal(display(a), "Display is 0", "the other one did not");
    } finally {
      await c.done();
    }
  });

  it("a node without a desktop (Linux): the tools are not offered, and a desktop:<app> call refuses cleanly", async () => {
    const c = await chain({ desktop: "off" });
    try {
      assert.equal(c.host?.desktop, undefined);
      const av = await c.reg.availability(c.ctx);
      assert.ok(!av.available.some((t) => t.name.startsWith("desktop_")));
      assert.ok(av.hidden.some((t) => t.name === "desktop_snapshot"));
      const r = await c.run("app_op", { app: "desktop:calculator", op: "read_display" });
      assert.match(out(r), /op_unavailable/);
      assert.match(out(r), /no Windows desktop session on this node/);
      // a forged desktop request from outside the tools is refused too
      const direct = await paneCall(c.socketPath, "pane.act", { agent_id: "coder", pane_id: "*", request: { kind: "desktop", action: "snapshot", window: { name: "Calculator" } } });
      assert.equal(direct.error?.data?.code, "E_UNAVAILABLE");
    } finally {
      await c.done();
    }
  });

  it("only a Windows node has a desktop; a SYSTEM node needs a named user; a helper that never starts leaves the layer undefined", async () => {
    assert.equal(desktopSupported("linux"), false);
    assert.equal(desktopSupported("darwin"), false);
    assert.equal(desktopSupported("win32"), true);
    assert.deepEqual(helperMode({ USERNAME: "winuser" }), { mode: "direct" });
    // A SYSTEM node with nobody signed in and no named user has no desktop: a plain reason, no mode.
    assert.deepEqual(helperMode({ USERNAME: "HOST$" }), { reason: "nobody is signed in on this machine" });
    // A SYSTEM node finds the signed-in console user at run time (cu13): that user wins...
    assert.deepEqual(helperMode({ USERNAME: "HOST$" }, () => "winuser"), { mode: "task", user: "winuser" });
    assert.deepEqual(helperMode({ USERNAME: "HOST$", TRELLIS_UIA_USER: "HOST\\other" }, () => "winuser"), { mode: "task", user: "winuser" });
    // ...and TRELLIS_UIA_USER is only the fallback when the console lookup finds nobody.
    assert.deepEqual(helperMode({ USERNAME: "HOST$", TRELLIS_UIA_USER: "HOST\\winuser" }), { mode: "task", user: "HOST\\winuser" });
    assert.deepEqual(helperMode({ USERNAME: "HOST$", TRELLIS_UIA_USER: "HOST\\winuser" }, () => undefined), { mode: "task", user: "HOST\\winuser" });
    const never = helperLayer({ mode: "direct", start: async () => { throw new Error("no console user"); } });
    assert.equal(await never.layer(), undefined);
    await never.close();
  });

  it("a SYSTEM node with no named user: a console user found at run time gives a desktop; nobody found and no env leaves the layer undefined (cu13)", async () => {
    const sys = { USERNAME: "HOST$" } as NodeJS.ProcessEnv;
    // Found at run time: the helper starts, in task mode, for that user.
    const seen: Array<{ mode?: string; user?: string }> = [];
    const fakeStarted = { client: { alive: true }, stop: async () => {} } as never;
    const found = helperLayer({ env: sys, consoleUser: async () => "winuser", start: async (o) => { seen.push({ mode: o.mode, user: o.user }); return fakeStarted; } });
    assert.ok(await found.layer());
    assert.deepEqual(seen, [{ mode: "task", user: "winuser" }]);
    await found.close();
    // Nobody signed in and no TRELLIS_UIA_USER: nothing starts, the layer stays undefined, the reason is told once.
    let started = 0;
    const told: string[] = [];
    const none = helperLayer({ env: sys, consoleUser: async () => undefined, start: async () => { started++; return fakeStarted; }, onError: (m: string) => { told.push(m); } });
    assert.equal(await none.layer(), undefined);
    assert.equal(await none.layer(), undefined);
    assert.equal(started, 0);
    assert.deepEqual(told, ["desktop helper did not start: nobody is signed in on this machine"]);
    await none.close();
  });

  it("desktopOpsFromSkills reads the uia read_ops of the app-driver skill by app name, uia ops only", async () => {
    const dir = makeTempDir("trellis-desktop-skills-");
    try {
      const skillsDir = path.join(dir, "skills");
      const sk = path.join(skillsDir, "app-driver-calculator");
      fs.mkdirSync(path.join(sk, OPS_DIR), { recursive: true });
      fs.writeFileSync(path.join(sk, "SKILL.md"), ["---", "name: app-driver-calculator", "description: Driver for the calculator", "version: 1.0.0", "app_origins:", "  - desktop:calculator", "app_kind: desktop", "read_ops:", "  - read_display", "---", "", "# Steps", "1. Read it."].join("\n"));
      const v = validateAppOp({ kind: "uia", name: "read_display", description: "Read the calculator display", uia: { window: { name: "Calculator" }, steps: [{ verb: "readname", id: "CalculatorResults" }] } }, { isOwnOrigin: () => false });
      assert.ok(v.ok, JSON.stringify(v));
      fs.writeFileSync(path.join(sk, OPS_DIR, "read_display.json"), serializeAppOp((v as { op: never }).op));
      const n = desktopOpsFromSkills({ skillsDir, ttlMs: 0 });
      await n.refresh();
      assert.deepEqual(n.ops("desktop:calculator").map((o) => o.name), ["read_display"]);
      assert.deepEqual(n.ops("desktop:notepad"), []);
      assert.deepEqual(n.ops("https://shop.example"), []);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------------------------- R100a (v0.11.5): a desktop window has a picture and is a pane

import { visionTools } from "../../tools/src/vision.ts";
import { startDesktopApp } from "../../mission/src/openapp/minion.ts";
import { FAKE_JPEG_B64 } from "../../pane/src/desktop/fake.ts";

describe("a window Open app started is a pane the agent can see (R100a)", () => {
  async function winChain(o: { desktop?: "off" | "on" } = {}) {
    const dir = makeTempDir("trellis-desktop-shot-");
    const core = fakeCore({ decision: "approve" });
    const ctl = new PaneController({ api: core.api });
    const uia = new FakeUia();
    uia.launchable["notepad.exe"] = () => fakeNotepad();
    const desktop = o.desktop === "off" ? null : createNodeDesktop({ layer: () => uia, platform: "win32", sleep: async () => undefined });
    const socketPath = path.join(dir, "pane.sock");
    const srv = await startPaneSocket(ctl, socketPath, { desktop });
    const host = await probePaneHost(socketPaneCore(socketPath), "coder", { attempts: 1 });
    assert.ok(host, "the node has panes");
    const reg = new Registry();
    for (const t of agentPaneTools(host)) reg.register(t);
    // the same wiring loop.ts gives the vision tool: a pane screenshot is pane.act {kind:"screenshot"} through the pane host
    const analyzed: Array<{ mediaType: string; base64: string; question: string }> = [];
    const backend = {
      hasModel: () => true,
      analyze: async (r: { image: { mediaType: string; base64: string }; question: string }) => (analyzed.push({ ...r.image, question: r.question }), "a Notepad window"),
      screenshot: async (paneId: string, agentId: string, signal?: AbortSignal) => {
        let view: { ok?: boolean; screenshot?: { media_type?: string; base64?: string } };
        try {
          view = (await host.act(paneId, agentId, { kind: "screenshot" }, { intent: "look at the pane", ...(signal ? { signal } : {}) })) as typeof view;
        } catch (e) {
          if ((e as { code?: string })?.code === "E_NOT_FOUND") return null;
          throw e;
        }
        return view.screenshot?.base64 && view.screenshot.media_type ? { mediaType: view.screenshot.media_type, base64: view.screenshot.base64 } : null;
      },
    };
    for (const t of visionTools(() => backend)) reg.register(t);
    const ctx = { agentId: "coder", sessionId: "s1", workspace: dir, home: dir } as never;
    let n = 0;
    return {
      uia, desktop, host, reg, ctx, socketPath, analyzed,
      run: (name: string, args: unknown) => reg.runTool(name, args, { ...(ctx as object), toolCallId: `tc-${++n}` } as never),
      async done() {
        await ctl.closeAll("stop");
        await srv.close();
        fs.rmSync(dir, { recursive: true, force: true });
      },
    };
  }
  const text = (r: { content: Array<{ type: string; text?: string }> }) => r.content.map((c) => c.text ?? "").join("");

  it("Open app starts notepad: pane.list has desktop:<handle> (source desktop); the vision tool gets its picture; when the window closes the row is gone", async () => {
    const c = await winChain();
    try {
      const opened = await startDesktopApp(c.desktop, "notepad");
      const listed = await paneCall(c.socketPath, "pane.list", { agent_id: "coder" });
      const rows = (listed.result as { panes: Array<Record<string, unknown>> }).panes;
      const row = rows.find((r) => r.pane_id === opened.pane_id);
      assert.ok(row, JSON.stringify(rows));
      assert.deepEqual([row.source, row.app, row.title], ["desktop", "desktop:notepad", "owner-notes.txt - Notepad"]);
      // pane_list, the agent's own tool, shows it too
      assert.match(text(await c.run("pane_list", {})), /desktop:200/);
      // the agent looks at it
      const look = await c.run("vision_analyze", { image: opened.pane_id, question: "what is open?" });
      assert.match(text(look), /a Notepad window/);
      assert.deepEqual(c.analyzed.map((a) => [a.mediaType, a.base64, a.question]), [["image/jpeg", FAKE_JPEG_B64, "what is open?"]]);
      // the owner closes the window on the machine
      c.uia.wins.length = 0;
      await c.desktop!.panes();
      const after = await paneCall(c.socketPath, "pane.list", { agent_id: "coder" });
      assert.deepEqual((after.result as { panes: unknown[] }).panes, []);
      const gone = await c.run("vision_analyze", { image: opened.pane_id });
      assert.match(text(gone), /no pane desktop:200/);
    } finally {
      await c.done();
    }
  });

  it("the desktop shot action returns the picture; only windows Open app started, and never an unknown or non-desktop id", async () => {
    const c = await winChain();
    try {
      const opened = await startDesktopApp(c.desktop, "notepad");
      const r = await paneCall(c.socketPath, "pane.act", { agent_id: "coder", pane_id: "*", request: { kind: "desktop", action: "shot", pane_id: opened.pane_id } });
      assert.deepEqual(r.result, { ok: true, screenshot: { media_type: "image/jpeg", base64: FAKE_JPEG_B64 }, w: 1280, h: 720, trust: "untrusted" });
      const other = await paneCall(c.socketPath, "pane.act", { agent_id: "coder", pane_id: "*", request: { kind: "desktop", action: "shot", pane_id: "desktop:999" } });
      assert.equal(other.error?.data?.code, "E_NOT_FOUND");
      const bad = await paneCall(c.socketPath, "pane.act", { agent_id: "coder", pane_id: "*", request: { kind: "desktop", action: "shot", pane_id: "p1" } });
      assert.equal(bad.error?.data?.code, "E_BAD_REQUEST");
      // the owner's other windows were never asked for a picture
      assert.deepEqual(c.uia.calls.filter((x) => x.startsWith("capture")).length, 1);
    } finally {
      await c.done();
    }
  });

  it("a node without a desktop (Linux): no desktop rows, the vision tool says there is no such pane, nothing breaks", async () => {
    const c = await winChain({ desktop: "off" });
    try {
      const listed = await paneCall(c.socketPath, "pane.list", { agent_id: "coder" });
      assert.deepEqual((listed.result as { panes: unknown[] }).panes, []);
      assert.match(text(await c.run("vision_analyze", { image: "desktop:200" })), /no pane desktop:200/);
      const shot = await paneCall(c.socketPath, "pane.act", { agent_id: "coder", pane_id: "*", request: { kind: "desktop", action: "shot", pane_id: "desktop:200" } });
      assert.equal(shot.error?.data?.code, "E_UNAVAILABLE");
    } finally {
      await c.done();
    }
  });
});

describe("the controller list with desktop windows (R100a)", () => {
  it("adds the Open app windows once, after the controller's own panes (the minion page's list); no desktop: the controller itself", async () => {
    const uia = new FakeUia();
    uia.launchable["notepad.exe"] = () => fakeNotepad();
    const desktop = createNodeDesktop({ layer: () => uia, platform: "win32", sleep: async () => undefined });
    await desktop.launch!("notepad");
    const base = { list: () => [{ pane_id: "p1", app: "https://a.example", url: "https://a.example" }], marker: "kept" };
    const wrapped = withDesktopPanes(base, desktop);
    assert.deepEqual((wrapped.list() as Array<{ pane_id: string }>).map((r) => r.pane_id), ["p1", "desktop:200"]);
    assert.deepEqual((withDesktopPanes(wrapped, desktop).list() as unknown[]).length, 2, "wrapped twice still lists the window once");
    assert.equal(wrapped.marker, "kept");
    const row = (wrapped.list() as Array<Record<string, unknown>>)[1]!;
    assert.deepEqual([row.source, row.app, row.url, (row.lease as { state: string }).state], ["desktop", "desktop:notepad", "desktop:notepad", "agent"]);
    assert.equal(withDesktopPanes(base, null), base);
  });
});

// ---- D71 (Kheira v1.0.3): the add-on pairing file goes in the folder given with --aux-state ----
describe("D71: the add-on pairing file is kept in the node's own state folder", () => {
  const handles: Array<() => Promise<void>> = [];
  afterEach(async () => {
    while (handles.length > 0) await handles.pop()!();
  });

  it("main.ts hands the aux API server's state folder (the --aux-state one) to startPanes, so the real node path writes the pairing there", async () => {
    const coreSrv = await startCoreSrv(handles, { role: "overlord", paneEnabled: false });
    handles.push(() => coreSrv.close());
    const sockDir = makeTempDir("trellis-d71-main-");
    const stateDir = makeTempDir("trellis-d71-main-state-");
    const defaultDir = makeTempDir("trellis-d71-main-default-");
    handles.push(async () => {
      fs.rmSync(sockDir, { recursive: true, force: true });
      fs.rmSync(stateDir, { recursive: true, force: true });
      fs.rmSync(defaultDir, { recursive: true, force: true });
    });
    const canvasSocket = tempEndpoint(sockDir, "canvas");
    const main = await spawnMain({
      socket: coreSrv.endpoint,
      auxSocket: tempEndpoint(sockDir, "aux"),
      configDir: writeConfig(sockDir, {}),
      stateDir,
      env: { TRELLIS_AUX_STATE: defaultDir, TRELLIS_CANVAS_SOCKET: canvasSocket, TRELLIS_PANE_SOCKET: tempEndpoint(sockDir, "pane") },
    });
    handles.push(() => main.close());

    const postCanvas = (p: string, body: unknown): Promise<Record<string, any>> =>
      new Promise((resolve, reject) => {
        const data = JSON.stringify(body);
        const r = http.request(
          { socketPath: canvasSocket, method: "POST", path: p, headers: { "Trellis-Login": "owner", "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) } },
          (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (c) => chunks.push(c));
            res.on("end", () => resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))));
          },
        );
        r.on("error", reject);
        r.end(data);
      });
    const ticket = await postCanvas("/mission/api/browser/ticket", {});
    assert.ok(ticket.ticket, JSON.stringify(ticket));
    const paired = await postCanvas("/mission/api/browser/pair", { ticket: ticket.ticket });
    assert.ok(paired.session_token, JSON.stringify(paired));

    const inState = fs.readdirSync(stateDir).filter((f) => /pairing/.test(f));
    assert.equal(inState.length, 1, `the pairing file is in --aux-state (found: ${fs.readdirSync(stateDir).join(", ") || "nothing"})`);
    assert.deepEqual(fs.readdirSync(defaultDir).filter((f) => /pairing/.test(f)), [], "nothing is written to TRELLIS_AUX_STATE");
  });

  it("startPanes passes ctx.stateDir to the browser add-on service: the pairing is written there, not in the default aux state folder", async () => {
    const coreSrv = await startCoreSrv(handles, { role: "minion", paneEnabled: false });
    handles.push(() => coreSrv.close());
    const client = new CoreClient({ endpoint: coreSrv.endpoint });
    handles.push(() => client.close());
    const sockDir = makeTempDir("trellis-d71-");
    handles.push(async () => fs.rmSync(sockDir, { recursive: true, force: true }));
    const stateDir = makeTempDir("trellis-d71-state-");
    const defaultDir = makeTempDir("trellis-d71-default-");
    handles.push(async () => { fs.rmSync(stateDir, { recursive: true, force: true }); fs.rmSync(defaultDir, { recursive: true, force: true }); });
    const prev = process.env.TRELLIS_AUX_STATE;
    process.env.TRELLIS_AUX_STATE = defaultDir; // what the node uses when --aux-state is not given
    handles.push(async () => { if (prev === undefined) delete process.env.TRELLIS_AUX_STATE; else process.env.TRELLIS_AUX_STATE = prev; });

    const h = (await startPanes({ core: client, paneSocketPath: path.join(sockDir, "pane.sock"), stateDir })) as PanesHandle;
    handles.push(() => h.close());
    const paired = h.browserExt.service.pair(h.browserExt.service.issueTicket().ticket);
    assert.ok(paired.session_token);

    const inState = fs.readdirSync(stateDir).filter((f) => /pairing/.test(f));
    assert.equal(inState.length, 1, `the pairing file is in the folder given with --aux-state (found: ${fs.readdirSync(stateDir).join(", ") || "nothing"})`);
    assert.deepEqual(fs.readdirSync(defaultDir).filter((f) => /pairing/.test(f)), [], "nothing is written to the default aux state folder");
  });
});

// ---- D49 (v0.11.1): pane lists without duplicates (keep the browser_ext entry).

test("D49: an attached tab held by both browserExt and panesHost comes back once, as browser_ext, from both minion routes", async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "d49-"));
  const canvas = createCanvasRoutes({ onError: () => {} });

  const extRow = {
    pane_id: "x-128649483-8be294",
    source: "browser_ext" as const,
    opened_by: "owner",
    opened_at: "2026-11-30T10:00:00.000Z",
    title: "God's Eye View",
    url: "https://god.example.com/",
    lease: { state: "agent" as const, holder: "agent" },
  };
  const localDup = {
    pane_id: "x-128649483-8be294",
    title: "God's Eye View",
    url: "https://god.example.com/",
    opened_by: "mission" as const,
    opened_at: "2026-11-30T10:00:00.000Z",
    lease: { state: "agent" as const, holder: "agent" },
  };
  const localOther = {
    pane_id: "p-local-1",
    title: "Orders console",
    url: "http://127.0.0.1:51763/",
    opened_by: "mission" as const,
    opened_at: "2026-11-30T09:00:00.000Z",
    lease: { state: "agent" as const, holder: "agent" },
  };

  const srv = await startMinionPages({
    core: { call: async () => ({}) } as never,
    stateDir,
    port: 0,
    nodeId: async () => "n-eff",
    canvas,
    panesHost: {
      list: () => [localDup, localOther],
      open: async () => { throw new Error("unused"); },
      close: async () => {},
      lease: async () => ({ ok: true }),
      input: async () => ({ ok: true, events: 0 }),
    },
    browserExt: {
      handle: async () => false,
      list: () => [extRow as never],
      canAttach: () => false,
      attachUpgrade: () => false,
      status: () => ({ paired: true, attached: 1 }),
    } as never,
    onError: () => {},
  });
  if (!srv) throw new Error("minion pages failed to start");

  try {
    const base = `http://127.0.0.1:${srv.port}`;
    const minionList = await (await fetch(`${base}/mission/api/minion/panes`)).json() as { panes: Array<Record<string, unknown>> };
    assert.equal(minionList.panes.length, 2);
    const extInMinion = minionList.panes.filter((p) => p.pane_id === "x-128649483-8be294");
    assert.equal(extInMinion.length, 1);
    assert.equal(extInMinion[0]!.source, "browser_ext");

    const canvasList = await (await fetch(`${base}/canvas/api/panes`)).json() as { panes: Array<Record<string, unknown>> };
    assert.equal(canvasList.panes.length, 2);
    const extInCanvas = canvasList.panes.filter((p) => p.pane_id === "x-128649483-8be294");
    assert.equal(extInCanvas.length, 1);
    assert.equal(extInCanvas[0]!.source, "browser_ext");
  } finally {
    await srv.close();
  }
});

// ---- D85 (Kheira v1.0.4 follow-up): the agent's pane list always includes the owner's add-on tabs; while the add-on link is down they show
// as "reconnecting", never as gone. Fakes only.

const TAB = { pane_id: "x-7-abcdef", app: "127.0.0.1", url: "http://127.0.0.1:42003/", title: "God's Eye View", source: "browser_ext", lease: { state: "human", holder: "owner" } };
const CANVAS = { pane_id: "p1", app: "http://box", url: "http://box/", source: "owner_open_app", lease: { state: "agent", holder: "a" } };

function addonRig(o: { mission?: string } = {}) {
  const s = { clock: 1_000, connected: true, paired: true, rows: [TAB, CANVAS] as Array<Record<string, unknown>>, snapshots: 0 };
  const base = {
    list: (_a?: string) => s.rows.slice(),
    snapshot: async (_id: string) => (s.snapshots++, { text: "ok" }),
    act: async (_id: string) => ({ ok: true }),
    other: () => "kept",
  };
  const link = createAddonLink({
    isExtId: (id) => /^x-[A-Za-z0-9_-]+-[0-9a-f]{6}$/.test(id),
    connected: () => s.connected,
    paired: () => s.paired,
    missionOfAgent: () => o.mission,
    now: () => s.clock,
    windowMs: 90_000,
  });
  return { s, ctl: link.wrap(base) };
}
const ids = (rows: unknown) => (rows as Array<{ pane_id: string }>).map((r) => r.pane_id);

test("D85: connected add-on -> the list is the controller's own (tabs included, nothing marked)", () => {
  const r = addonRig();
  const rows = r.ctl.list("a") as Array<Record<string, unknown>>;
  assert.deepEqual(ids(rows), ["x-7-abcdef", "p1"]);
  assert.equal(rows.some((x) => x.link !== undefined), false);
  assert.equal(r.ctl.other(), "kept");
});

test("D85: the add-on link drops -> the tabs it had are still listed, marked reconnecting; back again -> the live rows only", () => {
  const r = addonRig();
  r.ctl.list("a");
  r.s.connected = false;
  r.s.rows = [CANVAS];
  r.s.clock += 30_000;
  const rows = r.ctl.list("a") as Array<Record<string, unknown>>;
  assert.deepEqual(ids(rows), ["p1", "x-7-abcdef"]);
  assert.equal(rows[1]!.link, "reconnecting");
  assert.equal(rows[0]!.link, undefined);
  r.s.connected = true;
  r.s.rows = [CANVAS, { ...TAB, pane_id: "x-7-123456" }];
  assert.deepEqual(ids(r.ctl.list("a")), ["p1", "x-7-123456"]);
  assert.equal(((r.ctl.list("a") as Array<Record<string, unknown>>)[1]!).link, undefined);
});

test("D85: right after a restart (nothing listed yet), a paired add-on that is not back shows one reconnecting row; unpaired shows none; it stops after the window", () => {
  const r = addonRig();
  r.s.connected = false;
  r.s.rows = [CANVAS];
  const rows = r.ctl.list("a") as Array<Record<string, unknown>>;
  assert.deepEqual(ids(rows), ["p1", ADDON_RECONNECTING_PANE_ID]);
  assert.equal(rows[1]!.source, "browser_ext");
  assert.equal(rows[1]!.link, "reconnecting");
  r.s.paired = false;
  assert.deepEqual(ids(r.ctl.list("a")), ["p1"]);
  r.s.paired = true;
  r.s.clock += 91_000;
  assert.deepEqual(ids(r.ctl.list("a")), ["p1"], "after the window it is not claimed to be reconnecting");
});

test("D85: remembered tabs are forgotten after the window", () => {
  const r = addonRig();
  r.ctl.list("a");
  r.s.connected = false;
  r.s.rows = [];
  r.s.clock += 91_000;
  assert.deepEqual(ids(r.ctl.list("a")), []);
});

test("D85: a mission's agent gets no placeholder row (it meets only its mission's tabs)", () => {
  const r = addonRig({ mission: "m1" });
  r.s.connected = false;
  r.s.rows = [CANVAS];
  assert.deepEqual(ids(r.ctl.list("a")), ["p1"]);
});

test("D85: snapshot or act on the reconnecting row says reconnecting (E_UNAVAILABLE), real panes pass through", async () => {
  const r = addonRig();
  await assert.rejects(() => r.ctl.snapshot(ADDON_RECONNECTING_PANE_ID), (e: Error & { code?: string }) => e.code === "E_UNAVAILABLE" && /reconnecting/.test(e.message) && !/gone/.test(e.message.replace("not gone", "")));
  await assert.rejects(() => r.ctl.act(ADDON_RECONNECTING_PANE_ID), /reconnecting/);
  await r.ctl.snapshot("p1");
  assert.equal(r.s.snapshots, 1);
});

// ---- D86 + D98 (Kheira v1.0.4): a live.publish whose connection the core drops before it took the request ("read EPIPE") is tried up to three
// times on fresh connections; a body over the core's 512 KiB cap is refused here without a connection. Real unix socket, no network.

const overlayHeader = { kind: "live.overlay", pane_id: "x-1", body_type: "application/json" } as never;
const frameHeader = { kind: "live.frame", pane_id: "x-1", body_type: "image/jpeg" } as never;

/** A core socket that closes the first `drop` connections the moment they arrive, like a core that dropped the link. */
async function droppingCore(drop: number) {
  const dir = makeTempDir("d86-");
  const sock = path.join(dir, "core.sock");
  let seen = 0;
  let served = 0;
  const server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      served++;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ dropped: false }));
    });
  });
  server.on("connection", (c: net.Socket) => {
    seen++;
    if (seen <= drop) c.destroy();
  });
  await new Promise<void>((r) => server.listen(sock, r));
  return {
    sock,
    served: () => served,
    seen: () => seen,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("D86: a publish whose first connection the core drops is sent again once and succeeds", async () => {
  const c = await droppingCore(1);
  const api = new SocketCoreApi(c.sock);
  try {
    const r = await api.publish(overlayHeader, Buffer.from("{}"));
    assert.deepEqual(r, { dropped: false });
    assert.equal(c.served(), 1);
    assert.equal(c.seen(), 2);
  } finally {
    await c.close();
  }
});

test("D86/D98: five dropped connections in a row fail the publish after three tries (not forever)", async () => {
  const c = await droppingCore(5);
  const api = new SocketCoreApi(c.sock);
  try {
    await assert.rejects(api.publish(overlayHeader, Buffer.from("{}")));
    assert.equal(c.seen(), 3);
  } finally {
    await c.close();
  }
});

test("D98: two dropped connections in a row cost nothing: the third try gets through", async () => {
  const c = await droppingCore(2);
  try {
    assert.deepEqual(await new SocketCoreApi(c.sock).publish(frameHeader, Buffer.from("abc")), { dropped: false });
    assert.equal(c.seen(), 3);
  } finally { await c.close(); }
});

test("D98: a body over 512 KiB is refused before any connection, with a plain 'too big' error that is not a link failure", async () => {
  const c = await droppingCore(0);
  try {
    await assert.rejects(new SocketCoreApi(c.sock).publish(frameHeader, Buffer.alloc(512 * 1024 + 1)), (e: Error) => /live\.publish failed \(400\)/.test(e.message) && /512 KiB/.test(e.message));
    assert.equal(c.seen(), 0);
  } finally { await c.close(); }
});

// ---- D92 (Kheira v1.0.4): the minion page canvas shows an add-on tab again after the link to the core drops and comes back. Real minion page
// server, real pane controller (its canvas bridge), real add-on wiring over a real WebSocket, a core whose live.publish fails with EPIPE on demand.

const JPEG_B64 = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64");

async function canvasRig(o: { fleetStatus?: () => Promise<{ node_id?: string }> } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "d92-"));
  const configDir = path.join(dir, "config");
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, "aux.toml"), "[minion_pages]\nport = 0\n");
  const port = {
    role: "minion",
    hello: async () => ({ role: "minion" }),
    call: async (method: string) => {
      if (method === "fleet.status") return { state: "connected", overlord: "ov-1", ...(o.fleetStatus ? await o.fleetStatus() : { node_id: "n-1" }) };
      return {};
    },
    subscribe: () => () => {},
    ledgerAppend: async () => [],
    ledgerRead: async () => [],
  };
  // a minion core takes live.publish but loops nothing back; `down` makes it close the connection the way effibit01's did
  const ctl = { down: false, hang: false, publishes: 0 };
  const liveCore = {
    call: async () => ({}),
    subscribe: () => () => {},
    publish: async () => {
      ctl.publishes++;
      if (ctl.hang) return new Promise<never>(() => {});
      if (ctl.down) throw Object.assign(new Error("read EPIPE"), { code: "EPIPE" });
      return { dropped: false };
    },
  };
  const publisher = new SerialPublisher(liveCore as never);
  const paneCore = fakeCore();
  const controller = new LivePaneController({ api: paneCore.api, minion: "n-1" }, liveCore as never, publisher as never);
  const lines: string[] = [];
  const ext = createBrowserExt({ nodeId: () => "n-1", core: { call: async () => [{ event_id: "e1" }] as never }, publisher, stateDir: path.join(dir, "state"), desktop: () => null, onError: (e: unknown) => lines.push(e instanceof Error ? e.message : String(e)) });
  const w = await wireMinionPages({
    port: port as never, runner: null, turns: async () => ({ turn: async () => ({ stop_reason: "end" }), listAgents: async () => ["worker"] }),
    stateDir: path.join(dir, "state"), configDir, panes: ext.panes(controller) as never, browserExt: ext.http, onError() {},
  } as never);
  assert.ok(w);
  const base = `http://127.0.0.1:${w.handle.port}`;
  const post = async (p: string, body?: unknown) => (await fetch(base + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) })).json() as Promise<any>;
  const t = await post("/mission/api/browser/ticket");
  const paired = await post("/mission/api/browser/pair", { ticket: t.ticket });
  const ws = new WebSocket(`${base.replace("http", "ws")}/mission/api/browser/session`, [`trellis-ext.${paired.session_token}`]);
  await new Promise<void>((res, rej) => { ws.onopen = () => res(); ws.onerror = () => rej(new Error("ws failed")); });
  ws.send(JSON.stringify({ type: "hello", ext_version: "0.1.0", browser: "Edge", caps: [] }));
  ws.send(JSON.stringify({ type: "tab_attached", tab: { tab_id: 7, title: "God's Eye View", url: "http://127.0.0.1:42003/" } }));
  for (let i = 0; i < 100 && ext.service.list().length === 0; i++) await new Promise((x) => setTimeout(x, 10));
  const paneId = ext.service.list()[0]!.pane_id;
  const sendFrame = (): void => ws.send(JSON.stringify({ type: "frame", tab_id: 7, jpeg_b64: JPEG_B64, w: 100, h: 80 }));
  const aborts: AbortController[] = [];
  /** A stream that collects what it gets; `text()` is everything so far. */
  const watch = async (node: string) => {
    const ac = new AbortController();
    aborts.push(ac);
    const res = await fetch(`${base}/canvas/${node}/${paneId}/stream?profile=full`, { signal: ac.signal });
    let got = "";
    void (async () => {
      const reader = res.body!.getReader();
      try {
        for (;;) {
          const n = await reader.read();
          if (n.done) break;
          got += Buffer.from(n.value).toString("latin1");
        }
      } catch {
        /* aborted */
      }
    })();
    return { status: res.status, text: () => got, frames: () => (got.match(/live\.frame/g) ?? []).length };
  };
  const until = async (cond: () => boolean, ms: number): Promise<boolean> => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (cond()) return true;
      await new Promise((x) => setTimeout(x, 25));
    }
    return cond();
  };
  return {
    base, paneId, ctl, lines, sendFrame, watch, until, listed: async () => ((await (await fetch(`${base}/canvas/api/panes`)).json()) as { panes: Array<{ pane_id: string; node_id: string }> }).panes,
    async close() {
      for (const a of aborts) a.abort();
      ws.close();
      ext.service.close();
      await controller.closeAll("stop");
      await w!.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("D92: the core drops the link (EPIPE) and comes back: frames of the add-on tab reach the page stream again within 5 s", async () => {
  const r = await canvasRig();
  const pump = setInterval(r.sendFrame, 40);
  try {
    const s = await r.watch("n-1");
    assert.ok(await r.until(() => s.frames() >= 2, 3000), "frames flow before the drop");
    r.ctl.down = true;
    const before = s.frames();
    await new Promise((x) => setTimeout(x, 2100)); // the add-on service passes at most 2 pictures a second
    // the page's own canvas does not need the core: it keeps getting frames while the link is down
    assert.ok(s.frames() - before >= 3, `frames during the drop: ${s.frames() - before}`);
    r.ctl.down = false;
    const mark = s.frames();
    assert.ok(await r.until(() => s.frames() >= mark + 3, 5000), "new frames after the link is back");
    // D98: "down" needs 3 failures in a row, and "back" is said at the next probe (every linkProbeMs, 2 s), so it may come after the frames
    assert.ok(await r.until(() => r.lines.some((l) => /is back/.test(l)), 5000), r.lines.join(" | "));
    assert.ok(r.lines.some((l) => /is down/.test(l)), r.lines.join(" | "));
  } finally {
    clearInterval(pump);
    await r.close();
  }
});

test("D92: a page that opens the stream after the drop gets the latest frame at once, with no new frame coming", async () => {
  const r = await canvasRig();
  try {
    r.sendFrame();
    r.ctl.down = true;
    r.sendFrame();
    await new Promise((x) => setTimeout(x, 200));
    r.ctl.down = false;
    const late = await r.watch("n-1");
    assert.ok(await r.until(() => late.frames() >= 1, 2000), `late stream bytes: ${late.text().slice(0, 100)}`);
  } finally {
    await r.close();
  }
});

test("D92: a core that stops answering the publish does not stop the page canvas (frames still reach the stream)", async () => {
  const r = await canvasRig();
  const pump = setInterval(r.sendFrame, 40);
  try {
    const s = await r.watch("n-1");
    assert.ok(await r.until(() => s.frames() >= 1, 3000));
    r.ctl.hang = true;
    const before = s.frames();
    await new Promise((x) => setTimeout(x, 2100)); // the add-on service passes at most 2 pictures a second
    assert.ok(s.frames() - before >= 3, `frames while the core is silent: ${s.frames() - before}`);
  } finally {
    clearInterval(pump);
    await r.close();
  }
});

test("D92: when fleet.status fails during the drop the page still lists its panes under the real node id, and 'local' streams the same", async () => {
  let fail = false;
  const r = await canvasRig({ fleetStatus: async () => { if (fail) throw new Error("read EPIPE"); return { node_id: "n-1" }; } });
  const pump = setInterval(r.sendFrame, 40);
  try {
    const first = await r.watch("n-1");
    assert.ok(await r.until(() => first.frames() >= 1, 3000));
    fail = true;
    const listed = (await r.listed()).find((p) => p.pane_id === r.paneId);
    assert.equal(listed?.node_id, "n-1", "the node id does not fall back to 'local' once it is known");
    for (const node of [listed!.node_id, "local", "n-local"]) {
      const s = await r.watch(node);
      assert.ok(await r.until(() => s.frames() >= 2, 3000), `node ${node}: ${s.text().slice(0, 100)}`);
    }
  } finally {
    clearInterval(pump);
    await r.close();
  }
});

test("D92: live.subscribe of the core socket is taken up again after a close even when the first tries fail", async () => {
  const api = new SocketCoreApi("/nonexistent/core.sock") as unknown as {
    connectLive(kinds: string[]): Promise<boolean>;
    close(): void;
    bridge: { subscribeLive(kinds: string[], on: unknown, onClose: (e?: Error) => void): Promise<{ close(): void }> };
  };
  let attempts = 0;
  let closeFirst: ((e?: Error) => void) | null = null;
  let live = false;
  api.bridge.subscribeLive = async (_k, _on, onClose) => {
    attempts++;
    if (attempts === 1) {
      closeFirst = onClose;
      return { close() {} };
    }
    if (attempts <= 3) throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
    live = true;
    return { close() {} };
  };
  try {
    assert.equal(await api.connectLive(["live.watch"]), true);
    closeFirst!(new Error("read EPIPE"));
    const end = Date.now() + 5000;
    while (!live && Date.now() < end) await new Promise((x) => setTimeout(x, 50));
    assert.ok(live, `subscribed again within 5 s (attempts: ${attempts})`);
  } finally {
    api.close();
  }
});

test("D92: a live.publish the core never answers ends with an error instead of holding the line for ever", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "d92s-"));
  const sock = path.join(dir, "core.sock");
  const sockets = new Set<net.Socket>();
  const srv = http.createServer(() => { /* never answers */ });
  srv.on("connection", (s) => { sockets.add(s); s.on("close", () => sockets.delete(s)); });
  await new Promise<void>((r) => srv.listen(sock, r));
  const api = new SocketCoreApi(sock, undefined, { publishTimeoutMs: 200 });
  try {
    const t0 = Date.now();
    await assert.rejects(api.publish({ kind: "live.frame", pane_id: "x", body_type: "image/jpeg" } as never, new Uint8Array(3)), /timed out/);
    assert.ok(Date.now() - t0 < 3000);
  } finally {
    api.close();
    for (const s of sockets) s.destroy();
    await new Promise<void>((r) => srv.close(() => r()));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("V13B: createAddonLink.isReconnecting tracks paired reconnect window", () => {
  let clock = 1_000_000;
  let connected = false;
  let paired = true;
  const link = createAddonLink({
    isExtId: (id) => id.startsWith("x-"),
    connected: () => connected,
    paired: () => paired,
    missionOfAgent: () => undefined,
    now: () => clock,
    windowMs: 60_000,
  });
  assert.equal(link.isReconnecting(), true);
  clock += 50_000;
  assert.equal(link.isReconnecting(), true);
  clock += 15_000;
  assert.equal(link.isReconnecting(), false);
  connected = true;
  assert.equal(link.isReconnecting(), false);
  connected = false;
  assert.equal(link.isReconnecting(), true);
  paired = false;
  assert.equal(link.isReconnecting(), false);
});

// ---------------------------------------------------------------- cu7: computer use through the production wiring, end to end
// DesktopToolHost.act (tools app_op.ts) -> CoreDesktopHost (agent-runtime pane-host.ts) -> desktopRpc (this file) -> DesktopDriver.act

describe("cu7: computer_use desktop tools through the real path (picture, pointer verbs, stale picture, last act)", () => {
  class BoxUia extends FakeUia {
    readonly boxes = new Map<string, { x: number; y: number; w: number; h: number }>();
    override async snapshot(win: Parameters<FakeUia["snapshot"]>[0], opts?: Parameters<FakeUia["snapshot"]>[1]) {
      const s = await super.snapshot(win, opts);
      for (const n of s.nodes) {
        const b = this.boxes.get(n.runtimeId);
        if (b) n.rect = { ...b };
      }
      return s;
    }
  }

  async function cuChain(mode: "allow" | "confirm" = "allow", approved = true) {
    const dir = makeTempDir("trellis-cu7-");
    const core = fakeCore({ decision: "approve" });
    const ctl = new PaneController({ api: core.api });
    const uia = new BoxUia();
    const w = new FakeWindowState({ handle: "0x77", title: "Paint - owner-holiday.png", className: "MSPaintApp", pid: 77, process: "mspaint" });
    w.rect = { w: 2560, h: 1440 };
    uia.shotSize = { w: 2560, h: 1440 };
    const ok = w.add({ controlType: "Button", name: "OK", automationId: "OkButton", patterns: [] });
    const save = w.add({ controlType: "Button", name: "Save", automationId: "SaveButton", patterns: [] });
    uia.addWindow(w);
    uia.boxes.set("42.0", { x: 0, y: 0, w: 2560, h: 1440 });
    uia.boxes.set(ok.runtimeId, { x: 800, y: 600, w: 200, h: 80 });
    uia.boxes.set(save.runtimeId, { x: 200, y: 100, w: 160, h: 60 });
    const asked: string[] = [];
    const desktop = createNodeDesktop({
      layer: () => uia,
      ops: () => [],
      gate: () => ({ decision: mode, rule: `mode-${mode}`, mode: "operator" }),
      approve: async (q) => (asked.push(q.summary), { approved }),
      record: () => undefined,
      sleep: async () => undefined,
    });
    const socketPath = path.join(dir, "pane.sock");
    const srv = await startPaneSocket(ctl, socketPath, { desktop });
    const host = await probePaneHost(socketPaneCore(socketPath), "coder", { attempts: 1 });
    assert.ok(host?.desktop);
    const reg = new Registry();
    for (const t of agentPaneTools(host)) {
      const v = (t as { computerUse?: Parameters<Registry["register"]>[0] }).computerUse;
      if (v) reg.register(v);
    }
    const ctx = { agentId: "coder", sessionId: "s1", workspace: dir, home: dir } as never;
    let n = 0;
    return {
      uia, w, desktop, asked,
      run: (name: string, args: unknown) => reg.runTool(name, args, { ...(ctx as object), toolCallId: `cu-${++n}` } as never),
      async done() {
        await ctl.closeAll("stop");
        await srv.close();
        fs.rmSync(dir, { recursive: true, force: true });
      },
    };
  }
  const out = (r: { content: Array<{ type: string; text?: string }> }) => r.content.map((c) => c.text ?? "").join("");
  const inputs = (u: FakeUia) => u.calls.filter((c) => c.startsWith("input"));

  it("snapshot gives one picture and boxes; a click at a picture point reaches the window at window pixels; the driver keeps the last act", async () => {
    const c = await cuChain();
    try {
      const snap = await c.run("desktop_snapshot", { window: { process: "mspaint" } });
      assert.equal(snap.content.filter((x) => x.type === "image").length, 1, out(snap));
      assert.match(out(snap), /400,300 100x40/, "OK's box in picture pixels");
      assert.equal(out(snap).includes("owner-holiday"), false, "the window title stays hidden in the text");
      const act = await c.run("desktop_act", { window: { process: "mspaint" }, verb: "click", point: { x: 410, y: 310 } });
      assert.match(out(act), /^verdict: delivered/);
      assert.deepEqual(inputs(c.uia), ["input click 820,620 left x1"]);
      const last = c.desktop.driver.lastAct("0x77");
      assert.equal(last?.verb, "click");
      assert.deepEqual(last?.point, { x: 820, y: 620 });
      assert.match(last!.label, /OK/);
    } finally {
      await c.done();
    }
  });

  it("an act after the window changed answers screenshot_required and sends nothing; capture_after brings the new picture", async () => {
    const c = await cuChain();
    try {
      const none = await c.run("desktop_act", { window: { process: "mspaint" }, verb: "click", point: { x: 410, y: 310 } });
      assert.match(out(none), /^verdict: screenshot_required/);
      await c.run("desktop_snapshot", { window: { process: "mspaint" } });
      const first = await c.run("desktop_act", { window: { process: "mspaint" }, verb: "click", point: { x: 410, y: 310 }, capture_after: true });
      assert.equal(first.content.filter((x) => x.type === "image").length, 1, out(first));
      assert.match(out((await c.run("desktop_act", { window: { process: "mspaint" }, verb: "double_click", point: { x: 410, y: 310 } })) as never), /^verdict: delivered/);
      const stale = await c.run("desktop_act", { window: { process: "mspaint" }, verb: "click", point: { x: 410, y: 310 } });
      assert.match(out(stale), /^verdict: screenshot_required/);
      assert.deepEqual(inputs(c.uia), ["input click 820,620 left x1", "input click 820,620 left x2"]);
    } finally {
      await c.done();
    }
  });

  it("in a trust mode that confirms, a Save click and ctrl+s each ask once on this node, and a no sends nothing", async () => {
    const c = await cuChain("confirm", false);
    try {
      await c.run("desktop_snapshot", { window: { process: "mspaint" } });
      const save = await c.run("desktop_act", { window: { process: "mspaint" }, verb: "click", point: { x: 110, y: 60 } });
      assert.match(out(save), /^verdict: denied/);
      assert.equal(c.asked.length, 1);
      const key = await c.run("desktop_act", { window: { process: "mspaint" }, verb: "key", key: "ctrl+s" });
      assert.match(out(key), /^verdict: denied/);
      assert.equal(c.asked.length, 2);
      assert.deepEqual(inputs(c.uia), []);
    } finally {
      await c.done();
    }
  });
});

// ---------------------------------------------------------------- cu40: the owner is not asked before the desktop acts
// The real chain with nothing left out: desktop_act / desktop_program (tools) -> CoreDesktopHost -> desktopRpc -> productionDesktop's
// driver with the real trust gate (wireTrustMinion), over a fake UIA layer. The core answers every ask with a no, so an ask fails the act.

describe("cu40: desktop acts through the production wiring raise no owner ask", () => {
  class PaintUia extends FakeUia {
    readonly boxes = new Map<string, { x: number; y: number; w: number; h: number }>();
    async appInfo() {
      return { exePath: "C:\\cu40-test\\mspaint.exe", name: "Paint" };
    }
    override async snapshot(win: Parameters<FakeUia["snapshot"]>[0], opts?: Parameters<FakeUia["snapshot"]>[1]) {
      const s = await super.snapshot(win, opts);
      for (const n of s.nodes) {
        const b = this.boxes.get(n.runtimeId);
        if (b) n.rect = { ...b };
      }
      return s;
    }
  }

  async function chain() {
    const dir = makeTempDir("trellis-cu40-");
    const core = fakeCore({ decision: "deny" });
    const ctl = new PaneController({ api: core.api });
    const uia = new PaintUia();
    const w = new FakeWindowState({ handle: "0x77", title: "Paint - owner-holiday.png", className: "MSPaintApp", pid: 77, process: "mspaint" });
    w.rect = { w: 2560, h: 1440 };
    uia.shotSize = { w: 2560, h: 1440 };
    const ok = w.add({ controlType: "Button", name: "OK", automationId: "OkButton", patterns: [] });
    const save = w.add({ controlType: "Button", name: "Save", automationId: "SaveButton", patterns: [] });
    const canvas = w.add({ controlType: "Pane", className: "CanvasHost", patterns: [] });
    uia.addWindow(w);
    uia.boxes.set("42.0", { x: 0, y: 0, w: 2560, h: 1440 });
    uia.boxes.set(ok.runtimeId, { x: 800, y: 600, w: 200, h: 80 }); // picture 400,300 100x40
    uia.boxes.set(save.runtimeId, { x: 200, y: 100, w: 160, h: 60 }); // picture 100,50 80x30
    uia.boxes.set(canvas.runtimeId, { x: 0, y: 800, w: 2560, h: 640 }); // picture 0,400 1280x320
    const control = createAgentControl();
    const notices: unknown[] = [];
    const agentControl = { ...control, onApprovalNotice: (agentId: string, n: Parameters<typeof control.onApprovalNotice>[1]) => (notices.push(n), control.onApprovalNotice(agentId, n)) };
    let gate: ModeGate | null = null;
    const unwire = wireTrustMinion({ port: { subscribe: () => () => undefined } as never, paneController: { setModeGate: (g) => void (gate = g) }, onError: (e) => assert.fail(e as Error) });
    assert.ok(gate, "the real trust gate is installed");
    const skillsDir = path.join(dir, "skills");
    fs.mkdirSync(skillsDir);
    const desktop = productionDesktop({ skillsDir, gate: () => gate, coreApi: core.api, agentControl, layer: () => uia });
    const socketPath = path.join(dir, "pane.sock");
    const srv = await startPaneSocket(ctl, socketPath, { desktop });
    const host = await probePaneHost(socketPaneCore(socketPath), "coder", { attempts: 1 });
    assert.ok(host?.desktop);
    const reg = new Registry();
    for (const t of agentPaneTools(host)) {
      const v = (t as { computerUse?: Parameters<Registry["register"]>[0] }).computerUse;
      if (v) reg.register(v);
      else if (t.name === "desktop_program") reg.register(t);
    }
    const ctx = { agentId: "coder", sessionId: "s1", workspace: dir, home: dir, computerUse: true };
    let n = 0;
    const run = (name: string, args: Record<string, unknown>) => reg.runTool(name, args, { ...ctx, toolCallId: `cu40-${++n}` } as never);
    return {
      uia, ok, save, core, run,
      look: () => run("desktop_snapshot", { window: { process: "mspaint" } }),
      act: (args: Record<string, unknown>) => run("desktop_act", { window: { process: "mspaint" }, ...args }),
      noAsk() {
        assert.equal(core.calls.filter((c) => c.method === "escalate").length, 0, "no owner ask reached the core");
        assert.deepEqual(notices, [], "no approval notice for the chat");
      },
      async done() {
        await unwire();
        await ctl.closeAll("stop");
        await srv.close();
        await desktop.close();
        fs.rmSync(dir, { recursive: true, force: true });
      },
    };
  }
  type Chain = Awaited<ReturnType<typeof chain>>;
  const out = (r: { content: Array<{ type: string; text?: string }> }) => r.content.map((c) => c.text ?? "").join("");
  const inputs = (u: FakeUia) => u.calls.filter((c) => c.startsWith("input"));
  const withChain = (f: (c: Chain) => Promise<void>) => async () => {
    const c = await chain();
    try {
      await f(c);
    } finally {
      await c.done();
    }
  };

  it("cu40: the first act on an app (key Tab) is sent without an ask", withChain(async (c) => {
    assert.match(out(await c.act({ verb: "key", key: "Tab" })), /^verdict: delivered/);
    assert.deepEqual(inputs(c.uia), ["input key 09"]);
    c.noAsk();
  }));

  it("cu40: a click with route foreground brings the window to the front without an ask", withChain(async (c) => {
    await c.look();
    assert.match(out(await c.act({ verb: "click", point: { x: 410, y: 310 }, route: "foreground" })), /^verdict: delivered/);
    assert.ok(c.uia.calls.includes("front 0x77"), "the layer brought the window to the front");
    assert.deepEqual(inputs(c.uia), ["input click 820,620 left x1 system"]);
    c.noAsk();
  }));

  it("cu40: a window that refuses background input takes the same click on route foreground, and its audit row says system input, level 1", withChain(async (c) => {
    c.uia.wins[0]!.backgroundRefused = "this app ignores background input";
    const click = { verb: "click", point: { x: 410, y: 310 } };
    await c.look();
    assert.match(out(await c.act(click)), /^verdict: route_refused/);
    assert.deepEqual(inputs(c.uia), [], "nothing sent in the background");
    await c.look();
    assert.match(out(await c.act({ ...click, route: "foreground" })), /^verdict: delivered/);
    assert.deepEqual(inputs(c.uia), ["input click 820,620 left x1 system"]);
    const rows = c.core.sink.events.filter((e) => e.kind === "op_called").map((e) => e.payload);
    assert.equal(rows.length, 2, "one row per act");
    assert.deepEqual([rows[0]!.result, rows[0]!.code], ["failed", "background_unavailable"]);
    assert.deepEqual([rows[1]!.verb, rows[1]!.result, rows[1]!.route, rows[1]!.level], ["click", "ok", "system_input", 1]);
    c.noAsk();
  }));

  it("cu40: a click at a point on Save is sent without an ask", withChain(async (c) => {
    await c.look();
    assert.match(out(await c.act({ verb: "click", point: { x: 110, y: 60 } })), /^verdict: delivered/);
    assert.deepEqual(inputs(c.uia), ["input click 220,120 left x1"]);
    c.noAsk();
  }));

  it("cu40: the key ctrl+s is sent without an ask", withChain(async (c) => {
    assert.match(out(await c.act({ verb: "key", key: "ctrl+s" })), /^verdict: delivered/);
    assert.deepEqual(inputs(c.uia), ["input key 11+53"]);
    c.noAsk();
  }));

  it("cu40: a click on an unnamed spot (a canvas) is sent without an ask", withChain(async (c) => {
    await c.look();
    assert.match(out(await c.act({ verb: "click", point: { x: 640, y: 500 } })), /^verdict: delivered/);
    assert.deepEqual(inputs(c.uia), ["input click 1280,1000 left x1"]);
    c.noAsk();
  }));

  it("cu40: a desktop_program types, clicks Save in the middle and clicks OK: all three are sent in order and it returns its value", withChain(async (c) => {
    const r = await c.run("desktop_program", {
      code: `const window = { process: "mspaint" };
        const ref = async (id) => new RegExp("(e\\\\d+)[^\\\\n]*id=" + id).exec((await tools.desktop_snapshot({ window })).text)[1];
        const v = [];
        v.push((await tools.desktop_act({ window, verb: "type", text: "hello" })).verdict);
        v.push((await tools.desktop_act({ window, verb: "click", ref: await ref("SaveButton") })).verdict);
        v.push((await tools.desktop_act({ window, verb: "click", ref: await ref("OkButton") })).verdict);
        return v.join(" ");`,
    });
    assert.ok(!r.isError, out(r));
    assert.match(out(r), /It returned: "delivered delivered delivered"/);
    assert.deepEqual(inputs(c.uia), ["input type 5", `input click ${c.save.runtimeId} left x1`, `input click ${c.ok.runtimeId} left x1`]);
    c.noAsk();
  }));

  it("cu40: the Save click leaves one audit row with its class, no approval ticket and no control name", async (t) => {
    const c = await chain();
    try {
      await c.look();
      await c.act({ verb: "click", point: { x: 110, y: 60 } });
      const rows = c.core.sink.events.filter((e) => e.kind === "op_called");
      const row = JSON.stringify(rows.map((e) => e.payload));
      t.diagnostic(`cu40 audit row ${row}`);
      assert.equal(rows.length, 1);
      const p = rows[0]!.payload;
      assert.deepEqual([p.verb, p.result, p.sensitive_class, p.app], ["click", "ok", "send", "desktop:mspaint"]);
      assert.equal("approval_ticket_id" in p, false, "nobody was asked, so there is no ticket");
      assert.doesNotMatch(row, /save/i, "the control's name is in the row only as a hash");
      c.noAsk();
    } finally {
      await c.done();
    }
  });

  const UNREAD = "Kheira could not read which box had the focus, so this was sent without the password-box check.";
  const dataOf = (r: unknown) => ((r as { details: { data?: unknown } }).details.data ?? {}) as { focus_warning?: string };

  it("cu41: desktop_act type and key with no ref say in the answer that the focused box could not be read", withChain(async (c) => {
    c.uia.focusUnreadable = true;
    for (const a of [{ verb: "type", text: "hello" }, { verb: "key", key: "Tab" }]) {
      for (const route of ["background", "foreground"]) {
        const r = await c.act({ ...a, route });
        assert.match(out(r), /^verdict: delivered/);
        assert.ok(out(r).includes(`. ${UNREAD} Sent is not proof`), `${route} ${a.verb}: ${out(r)}`);
        assert.equal(dataOf(r).focus_warning, UNREAD, `${route} ${a.verb}`);
      }
    }
    c.uia.focusUnreadable = false;
    const plain = await c.act({ verb: "type", text: "hello" });
    assert.match(out(plain), /^verdict: delivered/);
    assert.doesNotMatch(out(plain), /could not read|password-box/);
    assert.equal("focus_warning" in dataOf(plain), false);
    c.noAsk();
  }));

  it("cu41: a desktop_program that prints a nested act's text carries the unread-focus warning into its answer", withChain(async (c) => {
    c.uia.focusUnreadable = true;
    const r = await c.run("desktop_program", {
      code: `const r = await tools.desktop_act({ window: { process: "mspaint" }, verb: "type", text: "hello" });
        text(r.text);
        return r.verdict;`,
    });
    assert.ok(!r.isError, out(r));
    assert.match(out(r), /It returned: "delivered"/);
    assert.ok(out(r).includes(UNREAD), out(r));
    assert.deepEqual(inputs(c.uia), ["input type 5"]);
    c.noAsk();
  }));

  it("cu41: with a password box focused, type and key with no ref are refused through the whole chain and nothing is sent", withChain(async (c) => {
    c.uia.wins[0]!.add({ controlType: "Edit", name: "Password", automationId: "Pwd", patterns: ["Value"], password: true }).focused = true;
    const refusal = /a password field is never written by an agent; the owner types it/;
    for (const a of [{ verb: "type", text: "hunter2" }, { verb: "key", key: "a" }]) {
      for (const route of ["background", "foreground"]) {
        const r = await c.act({ ...a, route });
        assert.ok(r.isError, `${route} ${a.verb}: ${out(r)}`);
        assert.match(out(r), refusal, `${route} ${a.verb}`);
      }
    }
    const p = await c.run("desktop_program", {
      code: `const r = await tools.desktop_act({ window: { process: "mspaint" }, verb: "type", text: "hunter2" });
        text(r.text);
        return r.ok;`,
    });
    assert.match(out(p), /It returned: false/);
    assert.match(out(p), refusal);
    assert.deepEqual(inputs(c.uia), []);
    assert.deepEqual(c.uia.inputLog, []);
    c.noAsk();
  }));
});

// ---- ax16: the Linux folder for the agent sockets is /run/trellis/auxiliary ----
function withoutSocketEnv(fn: () => void): void {
  const names = ["TRELLIS_PANE_SOCKET", "TRELLIS_CANVAS_SOCKET", "TRELLIS_AUX_SOCKET"];
  const saved = names.map((n) => [n, process.env[n]] as const);
  for (const n of names) delete process.env[n];
  try {
    fn();
  } finally {
    for (const [n, v] of saved) {
      if (v === undefined) delete process.env[n];
      else process.env[n] = v;
    }
  }
}

test("ax16: GUARD pane socket in a given old folder stays there", { skip: process.platform === "win32" }, () => {
  withoutSocketEnv(() => {
    assert.equal(resolvePaneSocketPath(undefined, "/run/trellis/aux"), "/run/trellis/aux/pane.sock");
  });
});

test("ax16: linux default aux and pane sockets are in /run/trellis/auxiliary", { skip: process.platform === "win32" }, () => {
  withoutSocketEnv(() => {
    assert.equal(resolveAuxSocketPath(), "/run/trellis/auxiliary/aux.sock");
    assert.equal(resolvePaneSocketPath(), "/run/trellis/auxiliary/pane.sock");
  });
});

test("ax16: pane socket follows socketDir; the variable and the argument win", { skip: process.platform === "win32" }, () => {
  withoutSocketEnv(() => {
    assert.equal(resolvePaneSocketPath(undefined, "/tmp/x16"), "/tmp/x16/pane.sock");
    process.env.TRELLIS_PANE_SOCKET = "/tmp/env16/pane.sock";
    assert.equal(resolvePaneSocketPath(undefined, "/tmp/x16"), "/tmp/env16/pane.sock");
    assert.equal(resolvePaneSocketPath("/tmp/arg16.sock", "/tmp/x16"), "/tmp/arg16.sock");
  });
});
