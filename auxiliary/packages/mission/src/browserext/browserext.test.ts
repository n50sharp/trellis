// Browser extension node side: ticket single use + 30 s expiry, pair -> session, a fake extension
// attaches a tab -> the pane is listed -> act reaches the fake extension -> result + audit row, detach removes the pane,
// a frame reaches the canvas hook. Real http server, real WebSocket (the global client), no network beyond loopback.
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { createBrowserExtHttp } from "./http.ts";
import { createFilePairingStore, createMemoryPairingStore, hashToken } from "./pairing_store.ts";
import { BrowserExtService, sensitiveRefs, OPEN_TAB_ADDRESS_NOT_CONNECTED, type ExtActionItem, type ExtPaneEvent } from "./service.ts";
import type { WsConn } from "./ws.ts";

interface Rig {
  svc: BrowserExtService;
  base: string;
  audits: Array<{ agent: string; payload: Record<string, unknown> }>;
  frames: Array<{ paneId: string; bytes: number; w: number }>;
  events: ExtPaneEvent[];
  items: ExtActionItem[];
  clock: { t: number };
  close(): Promise<void>;
}

async function rig(extra: { requestTimeoutMs?: number; mission?: () => { id: string; name: string } | null } = {}): Promise<Rig> {
  const clock = { t: 1_000_000 };
  const audits: Rig["audits"] = [];
  const frames: Rig["frames"] = [];
  const events: ExtPaneEvent[] = [];
  const items: ExtActionItem[] = [];
  const svc = new BrowserExtService({
    nodeId: "ryzen",
    ...(extra.mission ? { mission: extra.mission } : {}),
    now: () => clock.t,
    requestTimeoutMs: extra.requestTimeoutMs ?? 2000,
    audit: async (agent, payload) => {
      audits.push({ agent, payload });
      return `ev${audits.length}`;
    },
    onFrame: (paneId, f) => frames.push({ paneId, bytes: f.jpeg.length, w: f.w }),
    onPane: (e) => events.push(e),
    onAction: (_p, i) => items.push(i),
    approve: async () => ({ approved: true }),
  });
  const h = createBrowserExtHttp(svc);
  const server = http.createServer((req, res) => {
    void h.handle(req, res).then((done) => {
      if (!done) {
        res.writeHead(404);
        res.end();
      }
    });
  });
  server.on("upgrade", (req, socket, head) => {
    if (!h.upgrade(req, socket, head)) socket.destroy();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    svc,
    base,
    audits,
    frames,
    events,
    items,
    clock,
    close: async () => {
      svc.close();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

const post = async (base: string, path: string, body?: unknown): Promise<{ status: number; json: any }> => {
  const r = await fetch(`http://${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
  return { status: r.status, json: await r.json() };
};

/** A fake extension: pairs, opens the session, answers snapshot and act from a script. */
async function fakeExt(r: Rig, answers: { snapshot?: (m: any) => any; act?: (m: any) => any } = {}) {
  const t = await post(r.base, "/mission/api/browser/ticket");
  const paired = await post(r.base, "/mission/api/browser/pair", { ticket: t.json.ticket });
  assert.equal(paired.status, 200);
  const ws = new WebSocket(`ws://${r.base}/mission/api/browser/session`, [`trellis-ext.${paired.json.session_token}`]);
  const got: any[] = [];
  await new Promise<void>((res, rej) => {
    ws.onopen = () => res();
    ws.onerror = () => rej(new Error("ws failed"));
  });
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    got.push(m);
    if (m.type === "snapshot") ws.send(JSON.stringify({ type: "snapshot_result", req_id: m.req_id, ...(answers.snapshot ? answers.snapshot(m) : { ok: true, result: { text: "[e1] button Save\n[e2] textbox Search", url: "https://mail.example.com/inbox", title: "Inbox" } }) }));
    if (m.type === "act") ws.send(JSON.stringify({ type: "act_result", req_id: m.req_id, ...(answers.act ? answers.act(m) : { ok: true, result: "done" }) }));
  };
  ws.send(JSON.stringify({ type: "hello", ext_version: "0.1.0", browser: "Chrome 140" }));
  const attach = (id: number, title = "Inbox", url = "https://mail.example.com/inbox") => ws.send(JSON.stringify({ type: "tab_attached", tab: { tab_id: id, title, url } }));
  const until = async (fn: () => boolean) => {
    for (let i = 0; i < 100 && !fn(); i++) await new Promise((x) => setTimeout(x, 10));
    assert.ok(fn(), "condition not met in time");
  };
  return { ws, got, attach, until, session: paired.json };
}

test("the ticket address is the page Origin, not the front door's rewritten Host", async () => {
  const r = await rig();
  try {
    const res = await fetch(`http://${r.base}/mission/api/browser/ticket`, { method: "POST", headers: { Origin: "https://ryzen.example:8443", Host: "canvas", "Content-Type": "application/json" }, body: "{}" });
    assert.equal(((await res.json()) as { address: string }).address, "https://ryzen.example:8443");
  } finally {
    await r.close();
  }
});

test("a ticket is single use and expires after 30 s", async () => {
  const r = await rig();
  try {
    const a = await post(r.base, "/mission/api/browser/ticket");
    assert.equal(a.status, 200);
    assert.match(a.json.ticket, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    assert.equal(a.json.ttl_s, 30);
    assert.equal(a.json.node_id, "ryzen");
    assert.equal(a.json.address, `http://${r.base}`);
    assert.equal(a.json.download, "/get/trellis-browser-ext.zip");
    const ok = await post(r.base, "/mission/api/browser/pair", { ticket: a.json.ticket });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.node_id, "ryzen");
    assert.ok(ok.json.session_token.length > 20 && ok.json.expires_at);
    const again = await post(r.base, "/mission/api/browser/pair", { ticket: a.json.ticket });
    assert.equal(again.status, 401);
    assert.equal(again.json.error.code, "E_UNAUTHENTICATED");
    const b = await post(r.base, "/mission/api/browser/ticket");
    r.clock.t += 31_000;
    const late = await post(r.base, "/mission/api/browser/pair", { ticket: b.json.ticket });
    assert.equal(late.status, 401);
    const bad = await post(r.base, "/mission/api/browser/pair", {});
    assert.equal(bad.status, 401);
  } finally {
    await r.close();
  }
});

test("the session needs the token in Sec-WebSocket-Protocol; a bad token is refused", async () => {
  const r = await rig();
  try {
    const ws = new WebSocket(`ws://${r.base}/mission/api/browser/session`, ["trellis-ext.nope"]);
    const failed = await new Promise<boolean>((res) => {
      ws.onopen = () => res(false);
      ws.onerror = () => res(true);
    });
    assert.ok(failed);
  } finally {
    await r.close();
  }
});

test("an attached tab is a pane; snapshot and act go over the session and the act is audited", async () => {
  const r = await rig();
  try {
    const x = await fakeExt(r);
    x.attach(42);
    await x.until(() => r.svc.list().length === 1);
    const [pane] = r.svc.list();
    assert.match(pane!.pane_id, /^x-42-[0-9a-f]{6}$/);
    assert.equal(pane!.source, "browser_ext");
    assert.equal(pane!.title, "Inbox");
    assert.equal(pane!.url, "https://mail.example.com/inbox");
    assert.equal(r.events[0]!.type, "attached");

    const snap = await r.svc.snapshot(pane!.pane_id);
    assert.match(snap.text, /\[e1\] button Save/);
    assert.equal(x.got.find((m) => m.type === "snapshot").tab_id, 42);

    const res = await r.svc.act(pane!.pane_id, "overlord", { kind: "click", ref: "e1" }, { intent: "save it" });
    assert.equal(res.ok, true);
    assert.equal(res.event_id, "ev1");
    const sent = x.got.find((m) => m.type === "act");
    assert.deepEqual(sent.action, { kind: "click", ref: "e1" });
    assert.equal(sent.tab_id, 42);
    assert.equal(r.audits.length, 1);
    const row = r.audits[0]!;
    assert.equal(row.agent, "overlord");
    assert.equal(row.payload.actor, "agent");
    assert.equal(row.payload.url, "https://mail.example.com/inbox");
    assert.equal(row.payload.kind, "click");
    assert.equal(row.payload.result, "ok");
    assert.equal(row.payload.source, "browser_ext");
    assert.equal(row.payload.pane_id, pane!.pane_id);
    assert.equal(r.items[0]!.event_id, "ev1");
    x.ws.close();
  } finally {
    await r.close();
  }
});

test("errors keep the contract codes (stale_ref) and are audited as failed", async () => {
  const r = await rig();
  try {
    const x = await fakeExt(r, { act: () => ({ ok: false, error: { code: "stale_ref", message: "ref e9 is gone" } }) });
    x.attach(7);
    await x.until(() => r.svc.list().length === 1);
    const id = r.svc.list()[0]!.pane_id;
    const res = await r.svc.act(id, "overlord", { kind: "click", ref: "e9" });
    assert.equal(res.ok, false);
    assert.equal(res.error!.code, "stale_ref");
    assert.equal(r.audits[0]!.payload.result, "failed");
    x.ws.close();
  } finally {
    await r.close();
  }
});

test("no answer in time is timeout", async () => {
  const r = await rig({ requestTimeoutMs: 80 });
  try {
    const x = await fakeExt(r, { act: () => ({ ok: true }) });
    x.ws.onmessage = null; // a browser that never answers
    x.attach(3);
    await x.until(() => r.svc.list().length === 1);
    const res = await r.svc.act(r.svc.list()[0]!.pane_id, "overlord", { kind: "scroll", direction: "down" });
    assert.equal(res.error!.code, "timeout");
    x.ws.close();
  } finally {
    await r.close();
  }
});

test("typing into a password field is refused and never reaches the extension", async () => {
  const r = await rig();
  try {
    const x = await fakeExt(r, { snapshot: () => ({ ok: true, result: { text: "[e1] textbox Email\n[e2] textbox Password (password)", url: "https://bank.example/login", title: "Login" } }) });
    x.attach(5, "Login", "https://bank.example/login");
    await x.until(() => r.svc.list().length === 1);
    const id = r.svc.list()[0]!.pane_id;
    await r.svc.snapshot(id);
    const bad = await r.svc.act(id, "overlord", { kind: "type", ref: "e2", text: "hunter2" });
    assert.equal(bad.ok, false);
    assert.equal(bad.error!.code, "E_FORBIDDEN");
    assert.equal(x.got.filter((m) => m.type === "act").length, 0);
    assert.equal(r.audits[0]!.payload.result, "denied");
    assert.equal(r.audits[0]!.payload.secret, true);
    assert.equal(r.audits[0]!.payload.text_preview, "••••");
    const fine = await r.svc.act(id, "overlord", { kind: "type", ref: "e1", text: "me@example.com" });
    assert.equal(fine.ok, true);
    x.ws.close();
  } finally {
    await r.close();
  }
});

test("sensitiveRefs reads the refs metadata as well as the text", () => {
  const s = sensitiveRefs("[e3] textbox Name", { e3: { type: "text" }, e4: { type: "password" }, e5: { autocomplete: "one-time-code" }, e6: { name: "Card number" } });
  assert.deepEqual([...s].sort(), ["e4", "e5", "e6"]);
});

test("B2: every ref spelling reaches the extension as e<N>, and the sensitive refusal holds for each", async () => {
  const r = await rig();
  try {
    const x = await fakeExt(r, { snapshot: () => ({ ok: true, result: { text: "[@e1] textbox Email\n[@e2] textbox Password (password)", refs: [{ ref: "@e2", role: "textbox", name: "Password" }], url: "https://bank.example/login", title: "Login" } }) });
    x.attach(5, "Login", "https://bank.example/login");
    await x.until(() => r.svc.list().length === 1);
    const id = r.svc.list()[0]!.pane_id;
    await r.svc.snapshot(id);
    for (const spelling of ["e1", "@e1", "[e1]", "[@e1]"]) {
      const ok = await r.svc.act(id, "overlord", { kind: "click", ref: spelling });
      assert.equal(ok.ok, true, spelling);
    }
    assert.deepEqual(x.got.filter((m) => m.type === "act").map((m) => m.action), Array(4).fill({ kind: "click", ref: "e1" }));
    await r.svc.snapshot(id);
    for (const spelling of ["e2", "@e2", "[e2]"]) {
      const bad = await r.svc.act(id, "overlord", { kind: "type", ref: spelling, text: "hunter2" });
      assert.equal(bad.error?.code, "E_FORBIDDEN", spelling);
    }
    assert.equal(x.got.filter((m) => m.type === "act").length, 4, "no typing reached the extension");
    x.ws.close();
  } finally {
    await r.close();
  }
});

test("R25: click by text and click at x,y are passed on and recorded; a screenshot states the page size", async () => {
  const r = await rig();
  try {
    const x = await fakeExt(r, {
      snapshot: () => ({ ok: true, result: { text: "Page: Map\nViewport: 1280x720 CSS px (x and y clicks use these units)\n[e1] clickable \"Layers\"", url: "https://maps.example/", title: "Map" } }),
      act: () => ({ ok: true, result: { summary: "ref e4 was stale; clicked e9 button \"Layers\"" } }),
    });
    x.attach(8, "Map", "https://maps.example/");
    await x.until(() => r.svc.list().length === 1);
    const id = r.svc.list()[0]!.pane_id;
    const byText = await r.svc.act(id, "overlord", { kind: "click", text: "Layers" });
    assert.equal(byText.ok, true);
    assert.match(byText.summary, /click text "Layers".*was stale/);
    const xy = await r.svc.act(id, "overlord", { kind: "click", x: 612, y: 345 });
    assert.equal(xy.ok, true);
    assert.deepEqual(x.got.filter((m) => m.type === "act").map((m) => m.action), [{ kind: "click", text: "Layers" }, { kind: "click", x: 612, y: 345 }]);
    assert.equal(r.audits.length, 2);
    assert.equal(r.audits[0]!.payload.label, 'text "Layers"');
    assert.match(String(r.audits[1]!.payload.summary), /click at \(612, 345\)/);
    await r.svc.snapshot(id);
    const shot = await r.svc.act(id, "overlord", { kind: "screenshot" });
    assert.match(shot.summary, /1280x720 CSS px/);
    x.ws.close();
  } finally {
    await r.close();
  }
});

test("detach removes the pane; a closed browser removes them all; its saved pairing connects again (R99a)", async () => {
  const r = await rig();
  try {
    const x = await fakeExt(r);
    x.attach(1);
    x.attach(2, "Docs", "https://docs.example.com/d");
    await x.until(() => r.svc.list().length === 2);
    const [a, b] = r.svc.list();
    x.ws.send(JSON.stringify({ type: "tab_detached", tab_id: 1 }));
    await x.until(() => r.svc.list().length === 1);
    assert.ok(r.events.some((e) => e.type === "detached" && e.pane_id === a!.pane_id));
    await assert.rejects(r.svc.snapshot(a!.pane_id), (e: any) => e.code === "detached");
    x.ws.close();
    await x.until(() => r.svc.list().length === 0);
    assert.ok(r.events.some((e) => e.type === "detached" && e.pane_id === b!.pane_id));
    // The pairing outlives the socket: the same saved token opens a new session (no ticket again), with no tabs yet
    const ws2 = new WebSocket(`ws://${r.base}/mission/api/browser/session`, [`trellis-ext.${x.session.session_token}`]);
    assert.ok(await new Promise<boolean>((res) => { ws2.onopen = () => res(true); ws2.onerror = () => res(false); }));
    assert.equal(r.svc.list().length, 0);
    ws2.close();
  } finally {
    await r.close();
  }
});

test("a screencast frame reaches the canvas hook, at most 2 a second", async () => {
  const r = await rig();
  try {
    const x = await fakeExt(r);
    x.attach(9);
    await x.until(() => r.svc.list().length === 1);
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64");
    const frame = () => x.ws.send(JSON.stringify({ type: "frame", tab_id: 9, jpeg_b64: jpeg, w: 800, h: 600 }));
    frame();
    await x.until(() => r.frames.length === 1);
    frame();
    await new Promise((y) => setTimeout(y, 50));
    assert.equal(r.frames.length, 1, "a second frame inside 500 ms is dropped");
    r.clock.t += 510;
    frame();
    await x.until(() => r.frames.length === 2);
    assert.equal(r.frames[0]!.paneId, r.svc.list()[0]!.pane_id);
    assert.equal(r.frames[0]!.w, 800);
    x.ws.close();
  } finally {
    await r.close();
  }
});

test("batch stops at the first failed step; navigate takes http(s) only", async () => {
  const r = await rig();
  try {
    const x = await fakeExt(r);
    x.attach(4);
    await x.until(() => r.svc.list().length === 1);
    const id = r.svc.list()[0]!.pane_id;
    const out = await r.svc.act(id, "overlord", { kind: "batch", actions: [{ kind: "navigate", url: "javascript:alert(1)" }, { kind: "click", ref: "e1" }] });
    assert.equal(out.ok, false);
    assert.equal(out.steps!.length, 1);
    assert.equal(x.got.filter((m) => m.type === "act").length, 0);
    x.ws.close();
  } finally {
    await r.close();
  }
});

test("an attached tab joins the selected mission; switching moves it with an audit row; no mission keeps it unowned", async () => {
  let sel: { id: string; name: string } | null = { id: "m1", name: "Inbox cleanup" };
  const r = await rig({ mission: () => sel });
  try {
    const ext = await fakeExt(r);
    ext.attach(1);
    await ext.until(() => r.svc.list().length === 1);
    assert.equal(r.svc.list()[0]!.mission_id, "m1");
    assert.equal(r.svc.list()[0]!.mission_name, "Inbox cleanup");
    assert.equal(r.svc.listFor("m1").length, 1);
    assert.equal(r.svc.listFor("m2").length, 0);
    assert.equal(r.svc.listFor(undefined).length, 1);

    assert.equal(await r.svc.setMission({ id: "m2", name: "Travel" }), 1);
    assert.equal(r.svc.list()[0]!.mission_id, "m2");
    assert.equal(r.svc.listFor("m1").length, 0);
    const row = r.audits.find((a) => a.payload.kind === "tab_moved");
    assert.equal(row?.payload.summary, "tab moved to mission Travel");
    assert.equal(r.events.filter((e) => e.type === "updated").length, 1);
    assert.equal(await r.svc.setMission({ id: "m2", name: "Travel" }), 0); // same mission: nothing moves

    sel = null;
    assert.equal(await r.svc.setMission(null), 1);
    assert.equal(r.svc.list()[0]!.mission_id, undefined);
    ext.attach(2, "Docs", "https://docs.example.com/");
    await ext.until(() => r.svc.list().length === 2);
    assert.equal(r.svc.list().find((p) => p.title === "Docs")!.mission_id, undefined);
    ext.ws.close();
  } finally {
    await r.close();
  }
});

test("D36: shot asks the extension for one picture at the given quality; an error answer rejects; no ledger row", async () => {
  const r = await rig();
  try {
    const x = await fakeExt(r);
    x.ws.addEventListener("message", (e) => {
      const m = JSON.parse(String(e.data));
      if (m.type !== "shot") return;
      x.ws.send(JSON.stringify(m.quality === 1 ? { type: "shot_result", req_id: m.req_id, ok: false, error: { code: "detached", message: "gone" } } : { type: "shot_result", req_id: m.req_id, ok: true, result: { jpeg_b64: Buffer.from("jpegbytes").toString("base64"), w: 1280, h: 800 } }));
    });
    x.ws.send(JSON.stringify({ type: "hello", ext_version: "0.1.1", browser: "Chrome 140", caps: ["shot"] }));
    x.attach(5);
    await x.until(() => r.svc.list().length === 1);
    const id = r.svc.list()[0]!.pane_id;
    await x.until(() => r.svc.canShot(id));
    const s = await r.svc.shot(id, 25);
    assert.equal(Buffer.from(s.jpeg).toString(), "jpegbytes");
    assert.equal(s.w, 1280);
    assert.ok(x.got.some((m) => m.type === "shot" && m.quality === 25 && m.tab_id === 5));
    await assert.rejects(r.svc.shot(id, 1), /gone/);
    assert.equal(r.audits.length, 0, "a picture is not an act: nothing in the ledger");
  } finally {
    await r.close();
  }
});

test("D59: /mission/api/browser/learn/* accepts page-session requests with pane_id (no add-on token)", async () => {
  const r = await rig();
  const seen: string[] = [];
  r.svc.setLearnHandler({
    status: (paneId) => { seen.push(`status:${paneId}`); return { attached: true, pane_id: paneId, mode: "advisor", api: { learning: false, session: null }, rec: { recording: false, session: null }, approvals: [] }; },
    startApi: async (paneId, appName) => { seen.push(`startApi:${paneId}:${appName ?? ""}`); return { session: { id: "la-1", pane_id: paneId } }; },
    stopApi: async (paneId) => { seen.push(`stopApi:${paneId}`); return { endpoints: [] }; },
    startRec: async (paneId, name, appName) => { seen.push(`startRec:${paneId}:${name}:${appName ?? ""}`); return { session: { id: "lr-1", name, state: "recording" } }; },
    stopRec: async (paneId, save) => { seen.push(`stopRec:${paneId}:${String(save)}`); return { skill: { id: "s-1", title: "Skill" } }; },
    decideApproval: () => true,
  });
  try {
    const x = await fakeExt(r);
    x.attach(77, "Example", "https://example.com/");
    await x.until(() => r.svc.list().length === 1);
    const paneId = r.svc.list()[0]!.pane_id;

    const stRes = await fetch(`http://${r.base}/mission/api/browser/learn/status?pane_id=${encodeURIComponent(paneId)}`);
    assert.equal(stRes.status, 200);
    const watchStart = await post(r.base, "/mission/api/browser/learn/watch/start", { pane_id: paneId, name: "Do thing", app_name: "Example" });
    assert.equal(watchStart.status, 200);
    const recStop = await post(r.base, "/mission/api/browser/learn/rec/stop", { pane_id: paneId, save: true });
    assert.equal(recStop.status, 200);
    const apiStop = await post(r.base, "/mission/api/browser/learn/api/stop", { pane_id: paneId });
    assert.equal(apiStop.status, 200);

    assert.deepEqual(seen, [
      `status:${paneId}`,
      `startRec:${paneId}:Do thing:Example`,
      `startApi:${paneId}:Example`,
      `stopRec:${paneId}:true`,
      `stopApi:${paneId}`,
    ]);
    x.ws.close();
  } finally {
    await r.close();
  }
});

test("R101a: isPaired is false until a ticket is spent, true while the pairing lives (connected or not), false after 7 days with no connection", async () => {
  const r = await rig();
  try {
    assert.equal(r.svc.isPaired(), false, "never paired");
    const t = await post(r.base, "/mission/api/browser/ticket");
    assert.equal(r.svc.isPaired(), false, "a ticket alone is not a pairing");
    const paired = await post(r.base, "/mission/api/browser/pair", { ticket: t.json.ticket });
    assert.equal(paired.status, 200);
    assert.equal(r.svc.isPaired(), true, "paired, the browser has not connected yet");
    r.clock.t += 7 * 24 * 60 * 60 * 1000 + 1000;
    assert.equal(r.svc.isPaired(), false, "the pairing ran out (7 days with no connection)");
  } finally {
    await r.close();
  }
});

// ---- Kheira starts the browser ON the address and attaches that tab (no empty page, no second tab) ----
class SockStub implements WsConn {
  closed = false;
  sent: Array<Record<string, any>> = [];
  private msg: ((t: string) => void) | null = null;
  private cls: (() => void) | null = null;
  onNode: (m: Record<string, any>, ws: SockStub) => void = () => {};
  send(text: string): boolean {
    const m = JSON.parse(text) as Record<string, any>;
    this.sent.push(m);
    queueMicrotask(() => this.onNode(m, this));
    return true;
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.cls?.();
  }
  onMessage(fn: (t: string) => void): void { this.msg = fn; }
  onClose(fn: () => void): void { this.cls = fn; }
  say(o: unknown): void { this.msg?.(JSON.stringify(o)); }
}

/** An add-on that says hello with `caps`; it answers attach_tab from `existing` (tabs already open in the browser) and open_tab with a new tab. */
function addon(svc: BrowserExtService, caps: string[], existing: Array<{ tab_id: number; url: string }> = []): SockStub {
  const paired = svc.pair(svc.issueTicket().ticket);
  const ws = new SockStub();
  svc.connect(paired.session_token, ws);
  ws.say({ type: "hello", ext_version: "0.11.5", browser: "Edge", caps });
  ws.onNode = (m, w) => {
    if (m.type === "attach_tab") {
      const hit = existing.find((t) => t.url === m.url);
      if (!hit) return void w.say({ type: "attach_tab_result", req_id: m.req_id, ok: false, error: { code: "E_NOT_FOUND", message: "no tab with that address" } });
      const tab = { tab_id: hit.tab_id, title: "Page", url: hit.url };
      w.say({ type: "tab_attached", tab });
      w.say({ type: "attach_tab_result", req_id: m.req_id, ok: true, tab });
    } else if (m.type === "open_tab") {
      const tab = { tab_id: 90, title: "Page", url: m.url };
      w.say({ type: "tab_attached", tab });
      w.say({ type: "open_tab_result", req_id: m.req_id, ok: true, tab });
    }
  };
  return ws;
}

test("D67: openTab with no add-on connected starts the browser ON the address, then attaches that tab (attach_tab, no open_tab, no second tab)", async () => {
  const svc = new BrowserExtService({ nodeId: "ryzen", requestTimeoutMs: 2000 });
  const got: string[] = [];
  let ws: SockStub | undefined;
  const pane = await svc.openTab("https://accounts.example.com/signin", {
    launchBrowser: async (url) => {
      got.push(url);
      setTimeout(() => (ws = addon(svc, ["open_tab", "attach_tab"], [{ tab_id: 7, url: "https://accounts.example.com/signin" }])), 50);
      return { started_on_address: true };
    },
    waitMs: 5000,
  });
  assert.deepEqual(got, ["https://accounts.example.com/signin"], "the launcher is handed the address to start on");
  assert.deepEqual(ws!.sent.filter((m) => m.type === "attach_tab").map((m) => m.url), ["https://accounts.example.com/signin"]);
  assert.equal(ws!.sent.filter((m) => m.type === "open_tab").length, 0, "no second tab is opened");
  assert.match(pane.pane_id, /^x-7-[0-9a-f]{6}$/);
  assert.equal(svc.list().length, 1, "one tab is attached, the one the browser started on");
  svc.close();
});

test("D67: openTab when the add-on never connects: the page is already open, the answer says the add-on did not connect (a plain BrowserExtError, no hang)", async () => {
  const svc = new BrowserExtService({ nodeId: "ryzen" });
  let asked = "";
  await assert.rejects(
    svc.openTab("https://accounts.example.com/signin", { launchBrowser: async (url) => { asked = url; return { started_on_address: true }; }, waitMs: 150 }),
    (e: Error & { code?: string }) => e.name === "BrowserExtError" && e.code === "E_UNAVAILABLE" && e.message === OPEN_TAB_ADDRESS_NOT_CONNECTED,
  );
  assert.equal(asked, "https://accounts.example.com/signin");
  assert.match(OPEN_TAB_ADDRESS_NOT_CONNECTED, /page is open/i);
  assert.match(OPEN_TAB_ADDRESS_NOT_CONNECTED, /add-on did not connect/i);
  svc.close();
});

test("D67: when the browser could not start on the address (started_on_address not set) the old way stays: open_tab once the add-on connects", async () => {
  const svc = new BrowserExtService({ nodeId: "ryzen", requestTimeoutMs: 2000 });
  let ws: SockStub | undefined;
  const pane = await svc.openTab("https://a.example.com/", {
    launchBrowser: async () => {
      setTimeout(() => (ws = addon(svc, ["open_tab", "attach_tab"])), 30);
    },
    waitMs: 5000,
  });
  assert.equal(ws!.sent.filter((m) => m.type === "attach_tab").length, 0);
  assert.equal(ws!.sent.filter((m) => m.type === "open_tab").length, 1);
  assert.match(pane.pane_id, /^x-90-/);
  svc.close();
});

test("D67: an add-on without attach_tab (older) gets open_tab even after a start on the address", async () => {
  const svc = new BrowserExtService({ nodeId: "ryzen", requestTimeoutMs: 2000 });
  let ws: SockStub | undefined;
  await svc.openTab("https://a.example.com/", {
    launchBrowser: async () => {
      setTimeout(() => (ws = addon(svc, ["open_tab"])), 30);
      return { started_on_address: true };
    },
    waitMs: 5000,
  });
  assert.equal(ws!.sent.filter((m) => m.type === "attach_tab").length, 0);
  assert.equal(ws!.sent.filter((m) => m.type === "open_tab").length, 1);
  svc.close();
});

test("D67: attach_tab finds no such tab (the owner closed it): it falls back to open_tab instead of failing", async () => {
  const svc = new BrowserExtService({ nodeId: "ryzen", requestTimeoutMs: 2000 });
  let ws: SockStub | undefined;
  const pane = await svc.openTab("https://a.example.com/", {
    launchBrowser: async () => {
      setTimeout(() => (ws = addon(svc, ["open_tab", "attach_tab"], [])), 30);
      return { started_on_address: true };
    },
    waitMs: 5000,
  });
  assert.equal(ws!.sent.filter((m) => m.type === "attach_tab").length, 1);
  assert.equal(ws!.sent.filter((m) => m.type === "open_tab").length, 1);
  assert.match(pane.pane_id, /^x-90-/);
  svc.close();
});

test("D67: with the add-on already connected nothing is launched and the tab is opened as before", async () => {
  const svc = new BrowserExtService({ nodeId: "ryzen", requestTimeoutMs: 2000 });
  const ws = addon(svc, ["open_tab", "attach_tab"]);
  let launched = 0;
  await svc.openTab("https://a.example.com/", { launchBrowser: async () => void launched++ });
  assert.equal(launched, 0);
  assert.equal(ws.sent.filter((m) => m.type === "open_tab").length, 1);
  svc.close();
});

// ---- the pairing survives a Kheira restart or update; it ends only on unpair or after 7 days with no connection ----
const DAY = 24 * 60 * 60 * 1000;
function pairedSvc(file: string, clock: { t: number }, extra: { onError?: (e: unknown) => void } = {}) {
  return new BrowserExtService({ nodeId: "ryzen", now: () => clock.t, requestTimeoutMs: 2000, store: createFilePairingStore(file), ...extra });
}
const tmpFile = (): string => path.join(mkdtempSync(path.join(tmpdir(), "d64-")), "browser-pairing.json");

test("D64: after a restart the add-on's old session token is accepted and its tabs work again (the same pairing, no new ticket)", async () => {
  const file = tmpFile();
  const clock = { t: 5_000_000 };
  const a = pairedSvc(file, clock);
  const paired = a.pair(a.issueTicket().ticket);
  const first = new SockStub();
  a.connect(paired.session_token, first);
  first.say({ type: "hello", ext_version: "0.11.5", browser: "Edge", caps: ["open_tab"] });
  first.say({ type: "tab_attached", tab: { tab_id: 4, title: "Mail", url: "https://mail.example.com/" } });
  const paneBefore = a.list()[0]!.pane_id;
  a.close(); // Kheira stops (restart or update)

  clock.t += 3 * 60 * 1000;
  const b = pairedSvc(file, clock); // Kheira starts again
  assert.equal(b.isPaired(), true, "still paired right after the restart");
  assert.equal(b.canConnect(paired.session_token), true, "the add-on's saved token is accepted");
  const again = new SockStub();
  b.connect(paired.session_token, again);
  again.say({ type: "hello", ext_version: "0.11.5", browser: "Edge", caps: ["open_tab"] });
  again.say({ type: "tab_attached", tab: { tab_id: 4, title: "Mail", url: "https://mail.example.com/" } });
  assert.equal(b.list()[0]!.pane_id, paneBefore, "the same session id: the same pane id for the same tab");
  assert.equal(b.status().connected, true);
  b.close();
});

test("D64: a restart does not accept a token it never issued, and a used token cannot be taken twice at once", () => {
  const file = tmpFile();
  const clock = { t: 5_000_000 };
  const a = pairedSvc(file, clock);
  const paired = a.pair(a.issueTicket().ticket);
  a.close();
  const b = pairedSvc(file, clock);
  assert.equal(b.canConnect("some-other-token"), false);
  assert.equal(b.canConnect(""), false);
  assert.equal(b.canConnect(paired.session_token), true);
  const ws = new SockStub();
  b.connect(paired.session_token, ws);
  assert.equal(b.canConnect(paired.session_token), false, "one socket per pairing");
  b.close();
});

test("D64: the file on disk has the hash of the secret, not the secret, and is readable by the owner only", () => {
  const file = tmpFile();
  const clock = { t: 5_000_000 };
  const a = pairedSvc(file, clock);
  const paired = a.pair(a.issueTicket().ticket);
  const text = readFileSync(file, "utf8");
  assert.ok(!text.includes(paired.session_token));
  assert.ok(text.includes(hashToken(paired.session_token)));
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
  a.close();
});

test("D64: 7 days with no connection ends the pairing (after a restart too); the old token is refused and the file is cleaned", () => {
  const file = tmpFile();
  const clock = { t: 5_000_000 };
  const a = pairedSvc(file, clock);
  const paired = a.pair(a.issueTicket().ticket);
  a.close();

  clock.t += 7 * DAY - 60_000;
  const early = pairedSvc(file, clock);
  assert.equal(early.isPaired(), true, "just under 7 days: still paired");
  assert.equal(early.canConnect(paired.session_token), true);
  early.close();

  clock.t += 2 * 60_000; // now past 7 days since the last time it was seen
  const late = pairedSvc(file, clock);
  assert.equal(late.isPaired(), false);
  assert.equal(late.canConnect(paired.session_token), false, "refused: the owner pairs again");
  late.issueTicket();
  late.pair(late.issueTicket().ticket); // any later write drops the expired row
  late.close();
  assert.ok(!readFileSync(file, "utf8").includes(hashToken(paired.session_token)), "the expired pairing is gone from the file");
});

test("D64: the 7 days count from the last connection, not from the pairing: a browser that connects keeps its pairing alive", () => {
  const file = tmpFile();
  const clock = { t: 5_000_000 };
  const a = pairedSvc(file, clock);
  const paired = a.pair(a.issueTicket().ticket);
  clock.t += 6 * DAY;
  const ws = new SockStub();
  a.connect(paired.session_token, ws);
  ws.say({ type: "hello", ext_version: "0.11.5", browser: "Edge", caps: [] });
  ws.close(); // the browser closed at day 6
  a.close();
  clock.t += 6 * DAY; // day 12: more than 7 days after pairing, 6 after the last connection
  const b = pairedSvc(file, clock);
  assert.equal(b.isPaired(), true);
  assert.equal(b.canConnect(paired.session_token), true);
  b.close();
});

test("D64: a pairing whose browser stays connected for days and then Kheira restarts is still good (activity renews it)", () => {
  const file = tmpFile();
  const clock = { t: 5_000_000 };
  const a = pairedSvc(file, clock);
  const paired = a.pair(a.issueTicket().ticket);
  const ws = new SockStub();
  a.connect(paired.session_token, ws);
  ws.say({ type: "hello", ext_version: "0.11.5", browser: "Edge", caps: [] });
  for (let d = 1; d <= 9; d++) {
    clock.t += DAY;
    ws.say({ type: "tab_attached", tab: { tab_id: 1, title: "x", url: "https://x.example.com/" } }); // traffic on day d
  }
  assert.equal(a.isPaired(), true);
  a.close(); // the node stops with the socket up (never closed by the browser)
  const b = pairedSvc(file, clock);
  assert.equal(b.canConnect(paired.session_token), true, "last seen on day 9, not on day 0");
  b.close();
});

test("D64: unpair ends the pairing, clears the file, and the old token is refused (also after a restart)", () => {
  const file = tmpFile();
  const clock = { t: 5_000_000 };
  const a = pairedSvc(file, clock);
  const one = a.pair(a.issueTicket().ticket);
  const two = a.pair(a.issueTicket().ticket);
  const ws = new SockStub();
  a.connect(one.session_token, ws);
  assert.equal(a.unpair(), 2);
  assert.equal(a.isPaired(), false);
  assert.equal(ws.closed, true, "a connected browser is let go");
  assert.equal(a.canConnect(one.session_token), false);
  assert.equal(a.canConnect(two.session_token), false);
  assert.deepEqual(createFilePairingStore(file).load(), []);
  a.close();
  const b = pairedSvc(file, clock);
  assert.equal(b.isPaired(), false);
  assert.equal(b.canConnect(one.session_token), false);
  b.close();
});

test("D64: the add-on's unpair message (the owner unpaired in the add-on) ends that pairing on the node and in the file", () => {
  const file = tmpFile();
  const clock = { t: 5_000_000 };
  const a = pairedSvc(file, clock);
  const paired = a.pair(a.issueTicket().ticket);
  const ws = new SockStub();
  a.connect(paired.session_token, ws);
  ws.say({ type: "hello", ext_version: "0.11.5", browser: "Edge", caps: [] });
  ws.say({ type: "unpair" });
  assert.equal(a.isPaired(), false);
  assert.equal(a.canConnect(paired.session_token), false);
  assert.deepEqual(createFilePairingStore(file).load(), []);
  a.close();
});

test("D64: a browser closing its socket is not an unpair: the pairing and its file row stay", () => {
  const file = tmpFile();
  const clock = { t: 5_000_000 };
  const a = pairedSvc(file, clock);
  const paired = a.pair(a.issueTicket().ticket);
  const ws = new SockStub();
  a.connect(paired.session_token, ws);
  ws.close();
  assert.equal(a.isPaired(), true);
  assert.equal(a.canConnect(paired.session_token), true);
  assert.equal(createFilePairingStore(file).load().length, 1);
  a.close();
  assert.equal(createFilePairingStore(file).load().length, 1, "Kheira stopping keeps the pairing too");
});

test("D64: a store that cannot be written does not break pairing: the error is reported and the pairing works in memory", () => {
  const errors: unknown[] = [];
  const store = { load: () => [], save: () => { throw new Error("disk full"); } };
  const svc = new BrowserExtService({ nodeId: "ryzen", store, onError: (e) => errors.push(e) });
  const paired = svc.pair(svc.issueTicket().ticket);
  assert.equal(svc.isPaired(), true);
  assert.equal(svc.canConnect(paired.session_token), true);
  assert.ok(errors.length >= 1);
  svc.close();
});

test("D64: with no store (default) nothing is written and a restart forgets the pairing, as before", () => {
  const a = new BrowserExtService({ nodeId: "ryzen" });
  const paired = a.pair(a.issueTicket().ticket);
  a.close();
  const b = new BrowserExtService({ nodeId: "ryzen" });
  assert.equal(b.canConnect(paired.session_token), false);
  const m = createMemoryPairingStore();
  const c = new BrowserExtService({ nodeId: "ryzen", store: m });
  c.pair(c.issueTicket().ticket);
  assert.equal(m.records().length, 1);
  c.close();
});

// ---- an out-of-date add-on that does not answer is told to update, not "did not answer" ----
test("D63: an old add-on (no open_tab, or an older version) that does not answer is told: the add-on is out of date, update it", async () => {
  const r = await rig({ requestTimeoutMs: 60 });
  try {
    const x = await fakeExt(r, { act: () => ({ ok: true }) }); // hello 0.1.0, no caps: out of date
    x.ws.onmessage = null;
    x.attach(3);
    await x.until(() => r.svc.list().length === 1);
    const res = await r.svc.act(r.svc.list()[0]!.pane_id, "overlord", { kind: "scroll", direction: "down" });
    assert.equal(res.error!.code, "timeout");
    assert.equal(res.error!.message, "The browser add-on is out of date: update it");
    assert.doesNotMatch(res.error!.message, /did not answer/);
    x.ws.close();
  } finally {
    await r.close();
  }
});

test("D63: a current add-on that does not answer keeps the plain 'did not answer' text", async () => {
  const r = await rig({ requestTimeoutMs: 60 });
  try {
    const x = await fakeExt(r, { act: () => ({ ok: true }) });
    x.ws.send(JSON.stringify({ type: "hello", ext_version: "1.2.0", browser: "Edge", caps: ["open_tab", "shot", "attach_tab"] }));
    await new Promise((ok) => setTimeout(ok, 30));
    x.ws.onmessage = null;
    x.attach(4);
    await x.until(() => r.svc.list().length === 1);
    const res = await r.svc.act(r.svc.list()[0]!.pane_id, "overlord", { kind: "scroll", direction: "down" });
    assert.equal(res.error!.code, "timeout");
    assert.match(res.error!.message, /did not answer/);
    x.ws.close();
  } finally {
    await r.close();
  }
});

test("D63: the version the node knows as current is the release version, not the add-on's own manifest", () => {
  // the add-on manifest is the add-on's business now; the comparison uses the release version (see ext_update.test.ts)
  const manifest = JSON.parse(readFileSync(new URL("../../../browser-ext/static/manifest.json", import.meta.url), "utf8")) as { version: string };
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
});

test("K29: sensitiveRefs ignores value \"...\" text so non-sensitive fields stay typable while real password fields stay forbidden", async () => {
  const s = sensitiveRefs(
    [
      '[e1] combobox "Search places" (expanded, focused, value "password reset")',
      '[e2] textbox "Filter" (value "credit card fees")',
      '[e3] textbox "Notes" (focused, value "a) password \\"otp\\" ) reset")',
      '[e4] textbox "Password" (focused, value "ok")',
      '[e5] textbox "Enter here" (password)',
      '[e6] textbox "Sensitive field"',
    ].join("\n"),
    {
      e1: { role: "combobox", name: "Search places" },
      e2: { role: "textbox", name: "Filter" },
      e6: { role: "textbox", name: "Sensitive field", sensitive: true },
    },
  );
  assert.deepEqual([...s].sort(), ["e4", "e5", "e6"]);

  const r = await rig();
  try {
    const x = await fakeExt(r, {
      snapshot: () => ({
        ok: true,
        result: {
          text: [
            '[e1] combobox "Search places" (expanded, focused, value "password reset")',
            '[e2] textbox "Filter" (value "credit card fees")',
            '[e3] textbox "Password" (password)',
          ].join("\n"),
          url: "https://shop.example/search",
          title: "Search",
        },
      }),
    });
    x.attach(9, "Search", "https://shop.example/search");
    await x.until(() => r.svc.list().length === 1);
    const id = r.svc.list()[0]!.pane_id;
    await r.svc.snapshot(id);
    const ok1 = await r.svc.act(id, "overlord", { kind: "type", ref: "e1", text: "Tokyo" });
    assert.equal(ok1.ok, true);
    const ok2 = await r.svc.act(id, "overlord", { kind: "type", ref: "e2", text: "shipping" });
    assert.equal(ok2.ok, true);
    const bad = await r.svc.act(id, "overlord", { kind: "type", ref: "e3", text: "hunter2" });
    assert.equal(bad.ok, false);
    assert.equal(bad.error?.code, "E_FORBIDDEN");
    assert.equal(x.got.filter((m) => m.type === "act").length, 2);
    x.ws.close();
  } finally {
    await r.close();
  }
});

async function waitFor(what: string, fn: () => boolean, ms = 1000): Promise<void> {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await new Promise((x) => setTimeout(x, 10));
  }
}

async function pairToken(r: Rig): Promise<string> {
  const t = await post(r.base, "/mission/api/browser/ticket");
  const paired = await post(r.base, "/mission/api/browser/pair", { ticket: t.json.ticket });
  assert.equal(paired.status, 200);
  return paired.json.session_token as string;
}

function openSession(r: Rig, token: string): Promise<WebSocket> {
  const ws = new WebSocket(`ws://${r.base}/mission/api/browser/session`, [`trellis-ext.${token}`]);
  return new Promise((resolve, reject) => {
    ws.onopen = () => resolve(ws);
    ws.onerror = () => reject(new Error("ws failed"));
  });
}

test("a session whose socket ends without a close frame is released and the same token reconnects", async () => {
  const r = await rig();
  let socket: net.Socket | null = null;
  let again: WebSocket | null = null;
  try {
    const token = await pairToken(r);
    socket = net.connect(Number(r.base.split(":")[1]), "127.0.0.1");
    let head = "";
    socket.on("error", () => {});
    socket.on("data", (d: Buffer) => {
      head += d.toString("latin1");
    });
    socket.write(`GET /mission/api/browser/session HTTP/1.1\r\nHost: ${r.base}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: trellis-ext.${token}\r\n\r\n`);
    await waitFor("101", () => head.includes("\r\n\r\n"), 3000);
    assert.match(head, /^HTTP\/1\.1 101 /);
    await waitFor("session connected", () => r.svc.canConnect(token) === false);
    socket.end();
    await waitFor("session released after FIN", () => r.svc.canConnect(token) === true);
    again = await openSession(r, token);
    assert.equal(again.readyState, WebSocket.OPEN);
  } finally {
    again?.close();
    socket?.destroy();
    await r.close();
  }
});

test("a session closed with a close frame gets 1000 back, is released and the same token reconnects", async () => {
  const r = await rig();
  let ws: WebSocket | null = null;
  try {
    const token = await pairToken(r);
    ws = await openSession(r, token);
    assert.equal(r.svc.canConnect(token), false);
    let code: number | null = null;
    ws.onclose = (e) => {
      code = e.code;
    };
    ws.close();
    await waitFor("close event", () => code !== null, 3000);
    assert.equal(code, 1000);
    await waitFor("session released", () => r.svc.canConnect(token) === true);
    ws = await openSession(r, token);
    assert.equal(ws.readyState, WebSocket.OPEN);
  } finally {
    ws?.close();
    await r.close();
  }
});
