// D78 (Kheira v1.0.3): the pane proxy refuses an exploring agent's pane_open, wraps an attached tab's pane_act while exploring runs
// on it, and lets the explore guard hear the page text the agent reads. Real http server + WebSocket as the add-on for the tap.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { createBrowserExt, setPaneOpenGuard, wrapExtAct, type ExtActCall } from "./browser_ext.ts";

const plainExt = () => createBrowserExt({ nodeId: () => "minion", core: { call: async () => [] as never }, publisher: { publish: async () => ({}) } as never, desktop: () => null });

test("D78: the pane-open guard refuses an agent's pane_open (also trellisOnly) before base.open; null removes it", async () => {
  const ext = plainExt();
  const opened: unknown[] = [];
  const base = { open: async (p: unknown) => (opened.push(p), { pane: { pane_id: "p-1" } }) };
  const panes = ext.panes(base) as typeof base;
  try {
    setPaneOpenGuard((a) => (a === "a" ? "no" : undefined));
    await assert.rejects(panes.open({ agentId: "a", url: "http://x" }), (e: { code?: string; message?: string }) => e.code === "E_FORBIDDEN" && e.message === "no");
    await assert.rejects(panes.open({ agentId: "a", url: "http://x", trellisOnly: true }), (e: { code?: string }) => e.code === "E_FORBIDDEN");
    assert.equal(opened.length, 0);
    await panes.open({ agentId: "b", url: "http://x" });
    assert.equal(opened.length, 1);
    setPaneOpenGuard(null);
    await panes.open({ agentId: "a", url: "http://x" });
    assert.equal(opened.length, 2);
  } finally {
    setPaneOpenGuard(null);
    ext.service.close();
  }
});

test("D78: wrapExtAct wraps an attached tab's pane_act until disposed", async () => {
  const ext = plainExt();
  const panes = ext.panes(null) as { act(paneId: string, agentId: string, request: Record<string, unknown>, opts?: unknown): Promise<any> };
  const calls: ExtActCall[] = [];
  const off = wrapExtAct("x-1-abcdef", async (c) => {
    calls.push(c);
    return { ok: false, step: 0, kind: "click", summary: "refused by wrap", error: { code: "E_EXPLORE_REFUSED", message: "x" } };
  });
  try {
    const out = await panes.act("x-1-abcdef", "agent", { kind: "click", ref: "e1" });
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.paneId, "x-1-abcdef");
    assert.equal(calls[0]!.agentId, "agent");
    assert.deepEqual(calls[0]!.request, { kind: "click", ref: "e1" });
    assert.equal(typeof calls[0]!.run, "function");
    assert.equal(out.summary, "refused by wrap");
    assert.equal(out.error.code, "E_EXPLORE_REFUSED");
  } finally {
    off();
  }
  // after the disposer: no wrap; the act goes to the (missing) tab and fails as before
  await assert.rejects(panes.act("x-1-abcdef", "agent", { kind: "click", ref: "e1" }));
  assert.equal(calls.length, 1);
  ext.service.close();
});

test("D78: the snapshot tap hears the page text of an attached tab's pane_snapshot", async () => {
  const ext = plainExt();
  const server = http.createServer((req, res) => {
    void ext.http.handle(req, res).then((done) => {
      if (!done) {
        res.writeHead(404);
        res.end();
      }
    });
  });
  server.on("upgrade", (req, socket, head) => {
    if (!ext.http.upgrade(req, socket, head)) socket.destroy();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = async (p: string, body?: unknown) => (await fetch(base + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) })).json() as Promise<any>;
  const t = await post("/mission/api/browser/ticket");
  const paired = await post("/mission/api/browser/pair", { ticket: t.ticket });
  const ws = new WebSocket(`${base.replace("http", "ws")}/mission/api/browser/session`, [`trellis-ext.${paired.session_token}`]);
  await new Promise<void>((res, rej) => {
    ws.onopen = () => res();
    ws.onerror = () => rej(new Error("ws failed"));
  });
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    if (m.type === "snapshot") ws.send(JSON.stringify({ type: "snapshot_result", req_id: m.req_id, ok: true, result: { text: '[e1] link "Machines"', url: "http://127.0.0.1:42003/", title: "God's Eye View" } }));
  };
  let off: (() => void) | undefined;
  try {
    ws.send(JSON.stringify({ type: "hello", ext_version: "0.1.0", browser: "Chrome 140", caps: [] }));
    ws.send(JSON.stringify({ type: "tab_attached", tab: { tab_id: 7, title: "God's Eye View", url: "http://127.0.0.1:42003/" } }));
    for (let i = 0; i < 100 && ext.service.list().length === 0; i++) await new Promise((x) => setTimeout(x, 10));
    const paneId = ext.service.list()[0]!.pane_id;
    const heard: Array<[string, string]> = [];
    off = wrapExtAct(paneId, async (c) => c.run(), (text, url) => heard.push([text, url]));
    const panes = ext.panes(null) as { snapshot(paneId: string, agentId: string, opts?: unknown): Promise<{ text: string; url: string }> };
    const snap = await panes.snapshot(paneId, "agent");
    assert.match(snap.text, /Machines/);
    assert.deepEqual(heard, [['[e1] link "Machines"', "http://127.0.0.1:42003/"]]);
  } finally {
    off?.();
    ws.close();
    ext.service.close();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
});
