// R81 (v0.11.2, card t_99a31a42): Open app starts a Windows desktop app by name, on three paths: the overlord's own machine
// (in-process), a fleet minion (terminal.run -> terminal.out) and the minion page's own route. Each calls the node's
// NodeDesktop.launch once with the name (cu25: and NodeDesktop.closeWindow to close a window Kheira opened). No desktop -> the plain "Windows only" words. Web Open app is unchanged.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import type { FleetDelivery } from "./fleet.ts";
import { startMinionPages } from "./minion_pages.ts";
import { createMinionPaneHost, wireUiMinion } from "./wire_ui_minion.ts";
import { wireUiOverlord } from "./wire_ui_overlord.ts";

const dirs: string[] = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const tmp = (p: string): string => { const d = fs.mkdtempSync(path.join(os.tmpdir(), p)); dirs.push(d); return d; };

/** A fake NodeDesktop: launch is counted, the window is what Windows would show. */
function fakeDesktop(over: { fail?: Error; close?: "closed" | "already_closed" | "asks_to_save" | Error } = {}) {
  const launched: string[] = [];
  const closed: string[] = [];
  return {
    launched,
    closed,
    desktop: {
      // cu25: the node desktop's close of a window Kheira opened (NodeDesktop.closeWindow)
      async closeWindow(paneId: string) {
        closed.push(paneId);
        if (over.close instanceof Error) throw over.close;
        return { state: over.close ?? "closed" };
      },
      async launch(name: string) {
        launched.push(name);
        if (over.fail) throw over.fail;
        return { app: "Notepad", window: { handle: "131586", title: "Untitled - Notepad", className: "Notepad", pid: 9001, process: "notepad" } };
      },
    },
  };
}

class Port {
  calls: Array<{ method: string; params: any }> = [];
  subs: Array<{ kinds: string[]; cb: (d: FleetDelivery) => void }> = [];
  async call<T>(method: string, params?: any): Promise<T> {
    this.calls.push({ method, params });
    if (method === "core.hello") return { node_id: "ov.example.test" } as T;
    return {} as T;
  }
  subscribe(kinds: string[], cb: (d: FleetDelivery) => void) { this.subs.push({ kinds, cb }); return () => {}; }
  emit(kind: string, from: string, payload: unknown) { for (const s of this.subs.filter((x) => x.kinds.includes(kind))) s.cb({ from, envelope: { kind, sender: from, payload } } as never); }
}

async function until(cond: () => boolean, what: string, ms = 4000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) { if (Date.now() - t0 > ms) throw new Error(`timeout waiting for ${what}`); await new Promise((r) => setTimeout(r, 10)); }
}

// --- the overlord's own machine ------------------------------------------------------------------------------------------

async function overlordRig(o: { desktop?: ReturnType<typeof fakeDesktop>["desktop"] | null; panes?: any } = {}) {
  const port = new Port();
  const dir = tmp("r81-ov-");
  const events: any[] = [];
  const ui = wireUiOverlord({
    port: port as never, append: async (e) => { events.push(...e); return []; }, router: { listMissions: () => [{ mission_id: "mis1", apps: [] }] }, ledger: port as never,
    fleetStatus: async () => ({ node_id: "ov.example.test", host: "Ngom-RYZEN5800", nodes: [{ node_id: "w1.example.test", role: "minion", state: "active", host: "effibit01" }], health: [] }),
    config: {}, onError: (e) => { throw e; }, configDir: dir, stateDir: dir, openAppTimeoutMs: 600,
    ...(o.panes ? { localPanes: o.panes } : {}),
    ...(o.desktop !== undefined ? { localDesktop: () => o.desktop } : {}),
  });
  const server = http.createServer((req, res) => void ui.http(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api/missions/mis1`;
  const post = async (p: string, body: unknown) => { const r = await fetch(base + p, { method: "POST", headers: { "content-type": "application/json", "Trellis-Login": "alice" }, body: JSON.stringify(body) }); return { status: r.status, body: (await r.json()) as any }; };
  return { port, events, post, close: async () => { await new Promise<void>((r) => server.close(() => r())); await ui(); } };
}

test("overlord, its own machine: launch is called once with the name; one pane_opened row; the answer carries the window", async () => {
  const f = fakeDesktop();
  const sentOverFleet: any[] = [];
  const r = await overlordRig({ desktop: f.desktop });
  const real = r.port.call.bind(r.port);
  r.port.call = (async (m: string, p?: any) => { if (m === "fleet.send") sentOverFleet.push(p); return real(m, p); }) as typeof r.port.call;
  try {
    const out = await r.post("/open-app", { node_id: "ov.example.test", desktop_app: "notepad" });
    assert.equal(out.status, 200, JSON.stringify(out.body));
    assert.deepEqual(f.launched, ["notepad"]);
    assert.equal(sentOverFleet.length, 0, "the main machine answers in-process, not over the fleet");
    assert.equal(out.body.pane_id, "desktop:131586");
    assert.equal(out.body.title, "Untitled - Notepad");
    assert.deepEqual(out.body.window, { title: "Untitled - Notepad", process: "notepad", pid: 9001 });
    assert.deepEqual(out.body.window_query, { name: "Untitled - Notepad", process: "notepad" });
    assert.equal(out.body.node_id, "ov.example.test");
    assert.equal(out.body.source, "owner_open_app");
    assert.equal(r.events.length, 1);
    assert.equal(r.events[0].kind, "pane_opened");
    const p = r.events[0].payload;
    assert.deepEqual([p.app, p.desktop, p.window_title, p.window_process, p.note], ["desktop:notepad", true, "Untitled - Notepad", "notepad", "alice started Notepad on Ngom-RYZEN5800"]);
  } finally { await r.close(); }
});

test("overlord, its own machine with no desktop (Linux/macOS): the plain Windows-only words naming the machine; nothing launched or audited", async () => {
  const r = await overlordRig({ desktop: null });
  try {
    const out = await r.post("/open-app", { node_id: "ov.example.test", desktop_app: "notepad" });
    assert.equal(out.body.error.code, "E_NOT_SUPPORTED");
    assert.equal(out.body.error.message, "Desktop apps are Windows only; Ngom-RYZEN5800 is not a Windows machine.");
    assert.equal(r.events.length, 0);
  } finally { await r.close(); }
});

test("overlord: a Windows machine with no signed-in user gives the helper's own reason", async () => {
  const reason = "this node has no Windows desktop session to start an app in (the UI Automation helper is not running in the owner's session)";
  const f = fakeDesktop({ fail: Object.assign(new Error(reason), { code: "uia_unavailable" }) });
  const r = await overlordRig({ desktop: f.desktop });
  try {
    const out = await r.post("/open-app", { node_id: "ov.example.test", desktop_app: "notepad" });
    assert.equal(out.body.error.message, reason);
    assert.equal(f.launched.length, 1);
    assert.equal(r.events.length, 0);
  } finally { await r.close(); }
});

// v1.4.0 cu25 (replaces the cu20 B6 pin "Close it on the machine; Kheira does not close desktop apps yet"): Close app of a desktop
// window works on all three paths, through the node desktop's closeWindow.
const NOT_OURS = "Kheira did not open that window, so it will not close it. Close it on the machine.";

test("cu25 overlord, its own machine: close-app of a desktop pane calls closeWindow once and answers 200; not over the fleet", async () => {
  const f = fakeDesktop();
  const r = await overlordRig({ desktop: f.desktop });
  const real = r.port.call.bind(r.port);
  const sentOverFleet: any[] = [];
  r.port.call = (async (m: string, p?: any) => { if (m === "fleet.send") sentOverFleet.push(p); return real(m, p); }) as typeof r.port.call;
  try {
    const close = await r.post("/close-app", { node_id: "ov.example.test", pane_id: "desktop:131586" });
    assert.equal(close.status, 200, JSON.stringify(close.body));
    assert.deepEqual(close.body, { pane_id: "desktop:131586", node_id: "ov.example.test" });
    assert.deepEqual(f.closed, ["desktop:131586"]);
    assert.equal(sentOverFleet.length, 0);
  } finally { await r.close(); }
});

test("cu25 overlord: a window Kheira did not open is refused (403) and an app that asks to save is answered as that (409)", async () => {
  const refused = fakeDesktop({ close: Object.assign(new Error(NOT_OURS), { code: "E_NOT_ALLOWED" }) });
  const r1 = await overlordRig({ desktop: refused.desktop });
  try {
    const out = await r1.post("/close-app", { node_id: "ov.example.test", pane_id: "desktop:999" });
    assert.equal(out.status, 403);
    assert.equal(out.body.error.code, "E_NOT_ALLOWED");
    assert.equal(out.body.error.message, NOT_OURS);
  } finally { await r1.close(); }
  const save = fakeDesktop({ close: "asks_to_save" });
  const r2 = await overlordRig({ desktop: save.desktop });
  try {
    const out = await r2.post("/close-app", { node_id: "ov.example.test", pane_id: "desktop:131586" });
    assert.equal(out.status, 409);
    assert.equal(out.body.error.code, "E_ASKS_TO_SAVE");
    assert.match(out.body.error.message, /asks to save first, so Kheira left its window open/);
  } finally { await r2.close(); }
});

test("cu25 overlord with no desktop (Linux/macOS): closing a desktop pane says Windows only, naming the machine", async () => {
  const r = await overlordRig({ desktop: null });
  try {
    const out = await r.post("/close-app", { node_id: "ov.example.test", pane_id: "desktop:131586" });
    assert.equal(out.status, 501);
    assert.equal(out.body.error.code, "E_NOT_SUPPORTED");
    assert.equal(out.body.error.message, "Desktop apps are Windows only; Ngom-RYZEN5800 is not a Windows machine.");
  } finally { await r.close(); }
});

test("overlord: web Open app is unchanged (same answer, same audit, no desktop touched)", async () => {
  const f = fakeDesktop();
  const opened: any[] = [];
  const panes = { open: async (p: any) => { opened.push(p); return { pane: { pane_id: "p-ov-1" } }; }, close: async () => {} };
  const r = await overlordRig({ desktop: f.desktop, panes });
  try {
    const ok = await r.post("/open-app", { node_id: "ov.example.test", url: "http://new.lan:5000/", allow: true });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.deepEqual(ok.body, { pane_id: "p-ov-1", node_id: "ov.example.test", url: "http://new.lan:5000/", title: "new.lan", source: "owner_open_app", opened_by: "alice" });
    assert.equal(f.launched.length, 0);
    assert.equal(r.events.length, 1);
    assert.equal(r.events[0].payload.url, "http://new.lan:5000/");
    assert.equal(r.events[0].payload.desktop, undefined);
    assert.equal(opened.length, 1);
  } finally { await r.close(); }
});

test("overlord asking a fleet minion: the request rides terminal.run, the answer comes back as terminal.out, one row", async () => {
  const r = await overlordRig({ desktop: fakeDesktop().desktop });
  const real = r.port.call.bind(r.port);
  const sent: any[] = [];
  r.port.call = (async (m: string, p?: any) => {
    if (m === "fleet.send") {
      sent.push(p);
      queueMicrotask(() => r.port.emit("terminal.out", p.to, { request_id: p.payload.request_id, exit_code: 0, output: "", truncated: false, decision: "permit", open_app_result: { pane_id: "desktop:55", title: "Untitled - Notepad", desktop_app: "notepad", app: "Notepad", window: { title: "Untitled - Notepad", process: "notepad", pid: 9001 }, window_query: { name: "Untitled - Notepad", process: "notepad" }, source: "owner_open_app" } }));
      return {};
    }
    return real(m, p);
  }) as typeof r.port.call;
  try {
    const out = await r.post("/open-app", { node_id: "w1.example.test", desktop_app: "notepad" });
    assert.equal(out.status, 200, JSON.stringify(out.body));
    assert.equal(sent.length, 1);
    assert.deepEqual([sent[0].kind, sent[0].to, sent[0].payload.open_app.desktop_app, sent[0].payload.open_app.mission_id, sent[0].payload.open_app.by], ["terminal.run", "w1.example.test", "notepad", "mis1", "alice"]);
    assert.equal(sent[0].payload.open_app.url, undefined);
    assert.equal(out.body.pane_id, "desktop:55");
    assert.equal(r.events.length, 1);
    assert.equal(r.events[0].payload.note, "alice started Notepad on effibit01");
  } finally { await r.close(); }
});

// --- a fleet minion ------------------------------------------------------------------------------------------------------

test("fleet minion: terminal.run {open_app:{desktop_app}} calls launch once and answers terminal.out with the window; no desktop -> plain words", async () => {
  const f = fakeDesktop();
  const port = new Port();
  const un = wireUiMinion({ port: port as never, agent: async () => "a1", onError: (e) => { throw e; }, panes: () => null, desktop: () => f.desktop });
  const outs = () => port.calls.filter((c) => c.method === "fleet.send" && c.params.kind === "terminal.out").map((c) => c.params.payload);
  try {
    port.emit("terminal.run", "ov", { request_id: "q1", open_app: { mission_id: "mis1", desktop_app: "notepad", by: "alice" } });
    await until(() => outs().length === 1, "terminal.out");
    assert.deepEqual(f.launched, ["notepad"]);
    const a = outs()[0].open_app_result;
    assert.equal(a.pane_id, "desktop:131586");
    assert.deepEqual(a.window, { title: "Untitled - Notepad", process: "notepad", pid: 9001 });
    assert.equal(outs()[0].request_id, "q1");
    // a redelivered request starts one app
    port.emit("terminal.run", "ov", { request_id: "q1", open_app: { mission_id: "mis1", desktop_app: "notepad", by: "alice" } });
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(f.launched.length, 1);
  } finally { await un(); }

  const port2 = new Port();
  const un2 = wireUiMinion({ port: port2 as never, agent: async () => "a1", onError: (e) => { throw e; }, panes: () => null, desktop: () => null });
  try {
    port2.emit("terminal.run", "ov", { request_id: "q2", open_app: { desktop_app: "notepad" } });
    await until(() => port2.calls.some((c) => c.method === "fleet.send"), "terminal.out");
    const e = port2.calls.find((c) => c.method === "fleet.send")!.params.payload.open_app_result.error;
    assert.equal(e.code, "E_NOT_SUPPORTED");
    assert.match(e.message, /^Desktop apps are Windows only; /);
  } finally { await un2(); }
});

test("cu25 fleet minion: terminal.run {close_app:{pane_id: desktop:..}} calls closeWindow and answers terminal.out; asks to save is an error answer", async () => {
  const f = fakeDesktop();
  const port = new Port();
  const un = wireUiMinion({ port: port as never, agent: async () => "a1", onError: (e) => { throw e; }, panes: () => null, desktop: () => f.desktop });
  const outs = () => port.calls.filter((c) => c.method === "fleet.send" && c.params.kind === "terminal.out").map((c) => c.params.payload);
  try {
    port.emit("terminal.run", "ov", { request_id: "k1", close_app: { mission_id: "mis1", pane_id: "desktop:131586", by: "alice" } });
    await until(() => outs().length === 1, "terminal.out");
    assert.deepEqual(f.closed, ["desktop:131586"]);
    assert.deepEqual(outs()[0].open_app_result, { pane_id: "desktop:131586" });
    assert.equal(outs()[0].exit_code, 0);
  } finally { await un(); }
  const save = fakeDesktop({ close: "asks_to_save" });
  const port2 = new Port();
  const un2 = wireUiMinion({ port: port2 as never, agent: async () => "a1", onError: (e) => { throw e; }, panes: () => null, desktop: () => save.desktop });
  try {
    port2.emit("terminal.run", "ov", { request_id: "k2", close_app: { pane_id: "desktop:131586" } });
    await until(() => port2.calls.some((c) => c.method === "fleet.send"), "terminal.out");
    const e = port2.calls.find((c) => c.method === "fleet.send")!.params.payload.open_app_result.error;
    assert.equal(e.code, "E_ASKS_TO_SAVE");
  } finally { await un2(); }
});

// --- the minion page's own route -----------------------------------------------------------------------------------------

async function pageRig(desktop: ReturnType<typeof fakeDesktop>["desktop"] | null) {
  const stateDir = tmp("r81-page-");
  fs.writeFileSync(path.join(stateDir, "welcome.json"), JSON.stringify({ name: "Ada", provider: "p", model: "m", by: "human:sam", at: "2026-12-01T10:00:00Z", setup_complete: true, completed_at: "2026-12-01T10:00:00Z", role: "minion" }));
  const appended: any[] = [];
  const web: any[] = [];
  const panes = {
    list: () => [] as any[],
    open: async (p: any) => { web.push(p); return { pane: { pane_id: "p-web-1", title: "wiki" } }; },
    close: async () => { web.push("closed"); },
    applyLease: async () => ({ ok: true }),
    get: () => undefined,
  };
  const core = { call: async (m: string, p?: any) => { if (m === "ledger.append") appended.push(...p.events); return [{ event_id: "e1" }] as never; } };
  const host = createMinionPaneHost({ panes: panes as never, core: core as never, agent: async () => "agent-1", desktop: () => desktop, machine: () => "effibit01" });
  const h = await startMinionPages({ stateDir, join: async () => ({ state: "joined", overlord: "o1" }), login: () => "sam", tasks: async () => [], port: 0, panesHost: host, canvas: {} as never, nodeId: async () => "w1.example.test" });
  const base = h.url.replace(/mission\/$/, "");
  const post = async (p: string, body: unknown) => { const r = await fetch(`${base}mission/api/minion/${p}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); return { status: r.status, body: (await r.json()) as any }; };
  return { post, appended, web, close: () => h.close() };
}

test("minion page route: {desktop_app} calls launch once, writes one pane_opened row, answers the window", async () => {
  const f = fakeDesktop();
  const r = await pageRig(f.desktop);
  try {
    const out = await r.post("open-app", { desktop_app: "notepad" });
    assert.equal(out.status, 200, JSON.stringify(out.body));
    assert.deepEqual(f.launched, ["notepad"]);
    assert.equal(out.body.pane_id, "desktop:131586");
    assert.equal(out.body.node_id, "w1.example.test");
    assert.equal(out.body.source, "owner_open_app");
    assert.deepEqual(out.body.window, { title: "Untitled - Notepad", process: "notepad", pid: 9001 });
    assert.equal(r.web.length, 0, "no browser pane");
    assert.equal(r.appended.length, 1);
    assert.equal(r.appended[0].kind, "pane_opened");
    const p = r.appended[0].payload;
    assert.deepEqual([p.app, p.desktop, p.window_title, p.window_process, p.note], ["desktop:notepad", true, "Untitled - Notepad", "notepad", "sam started Notepad on effibit01"]);
    for (const k of ["pane_id", "agent_id", "app", "source", "reason", "mission_id", "task_id"]) assert.equal(typeof p[k], "string", `pane_opened lacks ${k}`);
    // cu25: closing it closes the window through the node desktop
    const close = await r.post("close-app", { pane_id: "desktop:131586" });
    assert.equal(close.status, 200, JSON.stringify(close.body));
    assert.deepEqual(close.body, { pane_id: "desktop:131586" });
    assert.deepEqual(f.closed, ["desktop:131586"]);
    assert.equal(r.web.length, 0, "the web pane controller is not asked");
  } finally { await r.close(); }
});

test("cu25 minion page route: a refused window and an app that asks to save come back in plain words; no desktop says Windows only", async () => {
  const refused = fakeDesktop({ close: Object.assign(new Error(NOT_OURS), { code: "E_NOT_ALLOWED" }) });
  const r1 = await pageRig(refused.desktop);
  try {
    const out = await r1.post("close-app", { pane_id: "desktop:999" });
    assert.equal(out.body.error.code, "E_NOT_ALLOWED");
    assert.equal(out.body.error.message, NOT_OURS);
  } finally { await r1.close(); }
  const save = fakeDesktop({ close: "asks_to_save" });
  const r2 = await pageRig(save.desktop);
  try {
    const out = await r2.post("close-app", { pane_id: "desktop:131586" });
    assert.equal(out.body.error.code, "E_ASKS_TO_SAVE");
    assert.match(out.body.error.message, /asks to save first, so Kheira left its window open/);
  } finally { await r2.close(); }
  const r3 = await pageRig(null);
  try {
    const out = await r3.post("close-app", { pane_id: "desktop:131586" });
    assert.equal(out.body.error.code, "E_NOT_SUPPORTED");
    assert.equal(out.body.error.message, "Desktop apps are Windows only; effibit01 is not a Windows machine.");
  } finally { await r3.close(); }
});

test("cu25 minion page route: a web pane close still goes to the pane controller", async () => {
  const f = fakeDesktop();
  const r = await pageRig(f.desktop);
  try {
    const out = await r.post("close-app", { pane_id: "p-web-1" });
    assert.equal(out.status, 200, JSON.stringify(out.body));
    assert.deepEqual(r.web, ["closed"]);
    assert.deepEqual(f.closed, []);
  } finally { await r.close(); }
});

test("minion page route: no desktop -> the plain Windows-only words; web open still opens a browser pane", async () => {
  const r = await pageRig(null);
  try {
    const out = await r.post("open-app", { desktop_app: "notepad" });
    assert.equal(out.body.error.code, "E_NOT_SUPPORTED");
    assert.equal(out.body.error.message, "Desktop apps are Windows only; effibit01 is not a Windows machine.");
    assert.equal(r.appended.length, 0);
    const web = await r.post("open-app", { url: "http://wiki.lan:3000/" });
    assert.equal(web.status, 200, JSON.stringify(web.body));
    assert.equal(web.body.pane_id, "p-web-1");
    assert.equal(r.web.length, 1);
  } finally { await r.close(); }
});
