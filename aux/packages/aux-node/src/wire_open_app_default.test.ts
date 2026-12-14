// K7: Open app's browser default, end to end: the real browser-extension service paired over a real websocket, the node's
// wrapped pane controller (wireUiMinion) and the minion page's own open-app route. Fakes only at the edges (core port, CDP).
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createBrowserExt, setNodeBrowserExt } from "./browser_ext.ts";
import type { FleetDelivery } from "./fleet.ts";
import { startMinionPages, type MinionPagesOptions } from "./minion_pages.ts";
import { wireUiMinion } from "./wire_ui_minion.ts";

async function until(cond: () => boolean, what: string, ms = 8000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error(`timeout waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** A paired add-on on a real websocket in front of the node's wrapped pane controller (see extRig in wire_ui_minion.test.ts). */
async function extRig() {
  const sent: Array<{ kind: string; payload: any }> = [];
  const subs: Array<(d: FleetDelivery) => void> = [];
  const own: string[] = [];
  const asked: string[] = [];
  const port = {
    async call(method: string, params?: any) { if (method === "fleet.send") sent.push(params); return {} as never; },
    subscribe(_k: string[], cb: (d: FleetDelivery) => void) { subs.push(cb); return () => {}; },
  };
  const cdp = { list: () => [], open: async (p: Record<string, any>) => { own.push(p.url); return { pane: { pane_id: "p-77", title: "Example" } }; }, close: async () => ({}) };
  const ext = createBrowserExt({ nodeId: () => "n_eff", core: { async call() { return [] as never; } }, publisher: { async publish() {} } as never });
  setNodeBrowserExt(ext);
  const dispose = wireUiMinion({ port: port as never, agent: async () => "worker", onError: (e) => { throw e; }, panes: ext.panes(cdp as never) as never });
  const srv = http.createServer((req, res) => void ext.http.handle(req, res).then((d) => d || (res.writeHead(404), res.end())));
  srv.on("upgrade", (req, sock, head) => void (ext.http.upgrade(req, sock, head) || sock.destroy()));
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `127.0.0.1:${(srv.address() as net.AddressInfo).port}`;
  const post = async (p: string, body: unknown) => (await fetch(`http://${base}${p}`, { method: "POST", body: JSON.stringify(body) })).json() as Promise<Record<string, any>>;
  const paired = await post("/mission/api/browser/pair", { ticket: (await post("/mission/api/browser/ticket", {})).ticket });
  const ws = new WebSocket(`ws://${base}/mission/api/browser/session`, [`trellis-ext.${paired.session_token}`]);
  await new Promise<void>((r) => (ws.onopen = () => r()));
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    if (m.type !== "open_tab") return;
    asked.push(m.url);
    const tab = { tab_id: 91, title: "Example", url: m.url };
    ws.send(JSON.stringify({ type: "tab_attached", tab }));
    ws.send(JSON.stringify({ type: "open_tab_result", req_id: m.req_id, ok: true, tab }));
  };
  ws.send(JSON.stringify({ type: "hello", ext_version: "0.11.4", browser: "Edge", caps: ["open_tab"] }));
  await until(() => ext.paired(), "paired");
  await new Promise((r) => setTimeout(r, 100)); // the hello with open_tab arrives
  let n = 0;
  const askOpenApp = async (open_app: Record<string, unknown>): Promise<any> => {
    const id = `oa${++n}`;
    for (const s of subs) s({ from: "ov", envelope: { kind: "terminal.run", sender: "ov", payload: { request_id: id, open_app } } } as never);
    await until(() => sent.some((m) => m.payload.request_id === id), `answer to ${id}`);
    return sent.find((m) => m.payload.request_id === id)!.payload.open_app_result;
  };
  return {
    own, asked, askOpenApp,
    close: async () => { ws.close(); dispose(); setNodeBrowserExt(null); srv.closeAllConnections(); await new Promise<void>((r) => srv.close(() => r())); ext.service.close(); },
  };
}

test("K7: open_app with no real_browser through the node's wrapped pane controller opens the real tab; false opens Kheira's own pane", async () => {
  const x = await extRig();
  try {
    const real = await x.askOpenApp({ url: "https://example.org/", by: "alice" });
    assert.equal(real.error, undefined);
    assert.equal(real.opened_in, "real_browser", JSON.stringify(real));
    assert.match(real.pane_id, /^x-91-/);
    assert.deepEqual(x.asked, ["https://example.org/"]);
    assert.deepEqual(x.own, []);
    const own = await x.askOpenApp({ url: "https://example.org/", by: "alice", real_browser: false });
    assert.equal(own.opened_in, "trellis_browser", JSON.stringify(own));
    assert.equal(own.pane_id, "p-77");
    assert.deepEqual(x.asked, ["https://example.org/"], "no second real tab");
    assert.deepEqual(x.own, ["https://example.org/"]);
  } finally { await x.close(); }
});

test("K7: \"open example.com in the canvas\" ends in Kheira's own browser even though the add-on is paired", async () => {
  const chat: string = "../../mission/src/assist/chat_actions.ts";
  const form: string = "../../mission/static/open-app.mjs";
  const dom: string = "../../mission/src/kanban/fakedom.ts";
  const { pageActionOf } = await import(chat);
  const { mountOpenApp } = await import(form);
  const { FakeDocument } = await import(dom);
  const words = pageActionOf("open example.com in the canvas");
  assert.ok(words, "the chat reads these words");
  const doc = new FakeDocument();
  const slot = doc.createElement("div");
  doc.body.appendChild(slot);
  let posted: any = null;
  const fetch = async (_url: string, init: { method?: string; body?: string } = {}) => {
    if (init.method === "POST") posted = JSON.parse(init.body!);
    return { ok: true, status: 200, json: async () => (init.method === "POST" ? { pane_id: "p-77", node_id: "m1", url: posted.url } : { apps: [], open: true }) };
  };
  const h = mountOpenApp(doc, slot, { canvas: "main", getMissionId: () => "mis1", fetch, machines: async () => [{ node_id: "m1", host: "build-box", online: true, state: "active" }] });
  await h.open();
  slot.querySelector(".open-app-url").value = words.args.app;
  slot.querySelector(".open-app-url").dispatch("input");
  slot.querySelector(".open-app-open").click();
  await until(() => posted !== null, "the form posted");
  const x = await extRig();
  try {
    const out = await x.askOpenApp({ url: posted.url, by: "alice", ...("real_browser" in posted ? { real_browser: posted.real_browser } : {}) });
    assert.equal(out.opened_in, "trellis_browser", JSON.stringify(out));
    assert.deepEqual(x.asked, []);
  } finally { await x.close(); }
});

/** POST /mission/api/minion/open-app with the add-on's answers injected. */
async function pages(o: { paired: boolean; tab?: "fail" | "silent" }) {
  const tabs: string[] = [];
  const own: string[] = [];
  const host = {
    list: () => [],
    open: async (p: { url?: string }) => { own.push(p.url!); return { pane_id: "p-own", url: p.url, title: "Own" }; },
    close: async () => {},
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "k7-pages-"));
  const opts = {
    stateDir: dir, port: 0, join: async () => ({ state: "joined" }), login: () => "sam", nodeId: async () => "minion-9",
    panesHost: host, canvas: { cache: { listPanes: () => [] }, handle: async () => false },
    isPaired: () => o.paired,
    machineName: () => "build-box",
    autoTotalMs: 60,
    openTab: (url: string) => {
      tabs.push(url);
      if (o.tab === "silent") return new Promise<never>(() => {});
      if (o.tab === "fail") return Promise.reject(Object.assign(new Error("The Kheira browser add-on did not connect"), { code: "E_UNAVAILABLE" }));
      return Promise.resolve({ pane_id: "x-1-s1", url, title: "Real", source: "browser_ext" });
    },
  } as unknown as MinionPagesOptions;
  const h = await startMinionPages(opts);
  const post = async (body: unknown) => {
    const res = await fetch(`http://127.0.0.1:${h.port}/mission/api/minion/open-app`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(3000) });
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };
  return { post, tabs, own, close: async () => { await h.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test("K7 minion page: no real_browser + paired -> the real browser; false -> Kheira's own", async () => {
  const p = await pages({ paired: true });
  try {
    const real = await p.post({ url: "https://example.org/" });
    assert.equal(real.body.opened_in, "real_browser", JSON.stringify(real.body));
    assert.equal(real.body.note, undefined);
    assert.deepEqual(p.tabs, ["https://example.org/"]);
    assert.deepEqual(p.own, []);
    const own = await p.post({ url: "https://example.org/", real_browser: false });
    assert.equal(own.body.opened_in, "trellis_browser");
    assert.equal(own.body.note, undefined);
    assert.equal(p.tabs.length, 1);
    assert.equal(p.own.length, 1);
  } finally { await p.close(); }
});

for (const [name, o, note] of [
  ["not paired", { paired: false }, "The Kheira browser add-on is not set up on build-box, so this opened in Kheira's own browser."],
  ["paired but failing", { paired: true, tab: "fail" }, "The Kheira browser add-on did not answer on build-box, so this opened in Kheira's own browser."],
  ["paired but silent", { paired: true, tab: "silent" }, "The Kheira browser add-on did not answer on build-box, so this opened in Kheira's own browser."],
] as const) {
  test(`K7 minion page: no real_browser + ${name} -> Kheira's own browser with the note`, async () => {
    const p = await pages(o);
    try {
      const r = await p.post({ url: "https://example.org/" });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.opened_in, "trellis_browser");
      assert.equal(r.body.note, note);
      assert.deepEqual(p.own, ["https://example.org/"]);
    } finally { await p.close(); }
  });
}

test("K7 minion page: real_browser true with a failing add-on still errors (no fallback)", async () => {
  const p = await pages({ paired: true, tab: "fail" });
  try {
    const r = await p.post({ url: "https://example.org/", real_browser: true });
    assert.notEqual(r.status, 200);
    assert.match(r.body.error.message, /did not connect/);
    assert.deepEqual(p.own, []);
  } finally { await p.close(); }
});
