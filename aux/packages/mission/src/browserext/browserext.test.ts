// Browser extension node side (card t_67ea0d28): ticket single use + 30 s expiry, pair -> session, a fake extension
// attaches a tab -> the pane is listed -> act reaches the fake extension -> result + audit row, detach removes the pane,
// a frame reaches the canvas hook. Real http server, real WebSocket (the global client), no network beyond loopback.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import { createBrowserExtHttp } from "./http.ts";
import { BrowserExtService, sensitiveRefs, type ExtActionItem, type ExtPaneEvent } from "./service.ts";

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
    // R99a: the pairing outlives the socket: the same saved token opens a new session (no ticket again), with no tabs yet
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
    const recStart = await post(r.base, "/mission/api/browser/learn/rec/start", { pane_id: paneId, name: "Do thing", app_name: "Example" });
    assert.equal(recStart.status, 200);
    const apiStart = await post(r.base, "/mission/api/browser/learn/api/start", { pane_id: paneId, app_name: "Example" });
    assert.equal(apiStart.status, 200);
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

test("R101a: isPaired is false until a ticket is spent, true while the pairing lives (connected or not), false after the 12 h limit", async () => {
  const r = await rig();
  try {
    assert.equal(r.svc.isPaired(), false, "never paired");
    const t = await post(r.base, "/mission/api/browser/ticket");
    assert.equal(r.svc.isPaired(), false, "a ticket alone is not a pairing");
    const paired = await post(r.base, "/mission/api/browser/pair", { ticket: t.json.ticket });
    assert.equal(paired.status, 200);
    assert.equal(r.svc.isPaired(), true, "paired, the browser has not connected yet");
    r.clock.t += 13 * 60 * 60 * 1000;
    assert.equal(r.svc.isPaired(), false, "the pairing ran out");
  } finally {
    await r.close();
  }
});
