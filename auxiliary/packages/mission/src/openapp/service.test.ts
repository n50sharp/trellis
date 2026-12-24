// Policy (mission-scoped permit only when ticked), audit row, 409 offline, error bodies, over a real http server.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { handleOpenApp } from "./api.ts";
import { createOpenApp, createPermitStore, type MinionAnswer } from "./service.ts";
import { createOpenAppMinion } from "./minion.ts";

function rig(opts: { online?: boolean; answer?: MinionAnswer | Error; apps?: string[] | null; file?: string; local?: boolean; proto?: boolean } = {}) {
  const asked: Array<{ node: string; msg: any }> = [];
  const local: any[] = [];
  const events: any[] = [];
  const permits = createPermitStore(opts.file);
  const openApp = createOpenApp({
    machine: async (id) => (id === "m1.test" ? { node_id: id, name: "build-box", online: opts.online ?? true } : id === "ov.test" ? { node_id: id, name: "main-box", online: true, overlord: true } : null),
    ask: async (node, _rid, msg) => {
      asked.push({ node, msg });
      const a = opts.answer ?? { pane_id: "p-1" };
      if (a instanceof Error) throw a;
      return a;
    },
    ...(opts.local === false ? {} : { askLocal: async (_rid: string, msg: any) => { local.push(msg); const a = opts.answer ?? { pane_id: "p-local" }; if (a instanceof Error) throw a; return a; } }),
    append: async (e) => { events.push(...e); },
    permits,
    missionApps: async (id) => (id === "mis1" ? (opts.apps === undefined ? ["http://wiki.lan:3000"] : opts.apps) : null),
    now: () => new Date("2026-11-26T10:00:00Z"),
    ...(opts.proto ? { prototypeOpen: true } : {}),
  });
  return { openApp, asked, local, events, permits };
}
async function serve(r: ReturnType<typeof rig>) {
  const server = http.createServer((req, res) => void handleOpenApp({ openApp: r.openApp }, req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api/missions/mis1`;
  const post = async (p: string, body: unknown, login = "alice") => {
    const res = await fetch(base + p, { method: "POST", headers: { "content-type": "application/json", ...(login ? { "Trellis-Login": login } : {}) }, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as any };
  };
  return { post, base, close: () => new Promise<void>((ok) => server.close(() => ok())) };
}

test("a host named in the mission setup opens with no allow; answers {pane_id,node_id,url}; one audit row", async () => {
  const r = rig();
  const s = await serve(r);
  try {
    const out = await s.post("/open-app", { node_id: "m1.test", url: "http://wiki.lan:3000/home", canvas: "second" });
    assert.equal(out.status, 200, JSON.stringify(out.body));
    assert.deepEqual(out.body, { pane_id: "p-1", node_id: "m1.test", url: "http://wiki.lan:3000/home", title: "http://wiki.lan:3000/home", source: "owner_open_app", opened_by: "alice" });
    assert.equal(r.asked[0]!.msg.open_app.url, "http://wiki.lan:3000/home");
    assert.equal(r.asked[0]!.msg.open_app.canvas, "second", "the canvas slot rides to the minion so the stamp can say which pane is on screen");
    assert.equal(r.events.length, 1);
    const p = r.events[0].payload;
    assert.equal(r.events[0].kind, "pane_opened");
    assert.deepEqual([p.mission_id, p.node_id, p.machine, p.url, p.by, p.source], ["mis1", "m1.test", "build-box", "http://wiki.lan:3000/home", "alice", "owner_open_app"]);
    assert.match(p.note, /alice opened http:\/\/wiki.lan:3000\/home on build-box/);
    assert.equal(r.permits.list("mis1").length, 0, "no permit when nothing new was allowed");
  } finally { await s.close(); }
});

test("a new host needs the allow box; unticked is refused and nothing is sent or recorded", async () => {
  const r = rig();
  const s = await serve(r);
  try {
    for (const allow of [undefined, false, "yes", 1]) {
      const out = await s.post("/open-app", { node_id: "m1.test", url: "http://other.lan:8080/", ...(allow === undefined ? {} : { allow }) });
      assert.equal(out.status, 403);
      assert.equal(out.body.error.code, "E_APPROVAL_REQUIRED");
    }
    assert.equal(r.asked.length, 0);
    assert.equal(r.events.length, 0);
    assert.equal(r.permits.list("mis1").length, 0);
  } finally { await s.close(); }
});

test("ticked allow adds a mission+machine+host permit, only that one, persisted, and the next open needs no tick", async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "openapp-")), "permits.json");
  const r = rig({ file });
  const s = await serve(r);
  try {
    const out = await s.post("/open-app", { node_id: "m1.test", url: "http://other.lan:8080/a", allow: true });
    assert.equal(out.status, 200, JSON.stringify(out.body));
    assert.deepEqual(r.permits.list("mis1"), [{ mission_id: "mis1", node_id: "m1.test", host: "other.lan:8080", by: "alice", at: "2026-11-26T10:00:00.000Z" }]);
    assert.ok(r.permits.has("mis1", "m1.test", "other.lan:8080"));
    // scoped: another mission, another machine, another port are not allowed
    assert.equal(r.permits.has("mis2", "m1.test", "other.lan:8080"), false);
    assert.equal(r.permits.has("mis1", "m2.test", "other.lan:8080"), false);
    assert.equal(r.permits.has("mis1", "m1.test", "other.lan:9090"), false);
    assert.match(r.events[0].payload.note, /allowed other.lan:8080 for this mission/);
    assert.equal(r.events[0].payload.allowed_host, "other.lan:8080");
    assert.equal((await s.post("/open-app", { node_id: "m1.test", url: "http://other.lan:8080/b" })).status, 200);
    assert.equal((await s.post("/open-app", { node_id: "m1.test", url: "http://other.lan:9090/b" })).status, 403);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).map((p: any) => p.host), ["other.lan:8080"]);
    assert.ok(createPermitStore(file).has("mis1", "m1.test", "other.lan:8080"), "reloads from disk");
    const known = await (await fetch(`${s.base}/open-app?node_id=m1.test`, { headers: { "Trellis-Login": "alice" } })).json() as any;
    assert.deepEqual(known.apps.map((a: any) => [a.host, a.source]), [["wiki.lan:3000", "mission"], ["other.lan:8080", "permit"]]);
  } finally { await s.close(); }
});

test("an allow does not get recorded when the machine fails to open the app", async () => {
  const r = rig({ answer: { error: { code: "E_PANE_LAUNCH", message: "chrome failed to start: access denied" } } });
  const s = await serve(r);
  try {
    const out = await s.post("/open-app", { node_id: "m1.test", url: "http://x.lan:81/", allow: true });
    assert.equal(out.status, 502);
    assert.equal(out.body.error.code, "E_PANE_LAUNCH");
    assert.equal(out.body.error.message, "chrome failed to start: access denied", "the machine's text unchanged");
    assert.equal(r.permits.list("mis1").length, 0);
    assert.equal(r.events.length, 0);
  } finally { await s.close(); }
});

test("the main machine (overlord) opens on the local pane opener, not over the fleet; allow + audit as for a minion", async () => {
  const r = rig();
  const s = await serve(r);
  try {
    const refused = await s.post("/open-app", { node_id: "ov.test", url: "http://new.lan:5000/" });
    assert.equal(refused.status, 403);
    assert.equal(refused.body.error.code, "E_APPROVAL_REQUIRED");
    assert.equal(r.local.length, 0);
    const out = await s.post("/open-app", { node_id: "ov.test", url: "http://new.lan:5000/", allow: true });
    assert.equal(out.status, 200, JSON.stringify(out.body));
    assert.deepEqual(out.body, { pane_id: "p-local", node_id: "ov.test", url: "http://new.lan:5000/", title: "http://new.lan:5000/", source: "owner_open_app", opened_by: "alice" });
    assert.equal(r.asked.length, 0, "never fleet.send");
    assert.deepEqual([r.local[0].open_app.url, r.local[0].open_app.mission_id, r.local[0].open_app.by], ["http://new.lan:5000/", "mis1", "alice"]);
    assert.deepEqual(r.permits.list("mis1", "ov.test").map((p) => p.host), ["new.lan:5000"]);
    assert.equal(r.events.length, 1);
    assert.equal(r.events[0].kind, "pane_opened");
    assert.equal(r.events[0].payload.node_id, "ov.test");
    assert.equal(r.events[0].payload.machine, "main-box");
    assert.equal(r.events[0].payload.allowed_host, "new.lan:5000");
    // close goes the same way
    const closed = await s.post("/close-app", { node_id: "ov.test", pane_id: "p-local" });
    assert.equal(closed.status, 200);
    assert.equal(r.local[1].close_app.pane_id, "p-local");
    assert.equal(r.asked.length, 0);
  } finally { await s.close(); }
});

test("the main machine with no pane capability is a plain 409 {error:{code,message}} naming what is missing", async () => {
  const r = rig({ local: false });
  const s = await serve(r);
  try {
    const out = await s.post("/open-app", { node_id: "ov.test", url: "http://wiki.lan:3000/" });
    assert.equal(out.status, 409);
    assert.equal(out.body.error.code, "E_PANE_UNAVAILABLE");
    assert.match(out.body.error.message, /no browser pane configured.*\[pane\]/);
    assert.equal(r.asked.length, 0);
    assert.equal(r.events.length, 0);
  } finally { await s.close(); }
});

test("offline machine is 409 and nothing is asked; unknown machine 404; unknown mission 404", async () => {
  const off = rig({ online: false });
  const s = await serve(off);
  try {
    const out = await s.post("/open-app", { node_id: "m1.test", url: "http://wiki.lan:3000/" });
    assert.equal(out.status, 409);
    assert.equal(out.body.error.code, "E_CONFLICT");
    assert.match(out.body.error.message, /build-box is offline/);
    assert.equal(off.asked.length, 0);
    assert.equal((await s.post("/open-app", { node_id: "nope", url: "http://wiki.lan:3000/" })).status, 404);
  } finally { await s.close(); }
  const r = rig({ apps: null });
  const s2 = await serve(r);
  try { assert.equal((await s2.post("/open-app", { node_id: "m1.test", url: "http://wiki.lan:3000/" })).status, 404); } finally { await s2.close(); }
});

test("bad addresses are 400 E_BAD_REQUEST before anything else; no login is 401; a silent machine is 504", async () => {
  const r = rig({ answer: new Error("timed out after 30s") });
  const s = await serve(r);
  try {
    for (const url of ["file:///etc/passwd", "javascript:alert(1)", "data:text/html,x", "http://u:p@h:1/", "http://", undefined]) {
      const out = await s.post("/open-app", { node_id: "m1.test", url, allow: true });
      assert.equal(out.status, 400, String(url));
      assert.equal(out.body.error.code, "E_BAD_REQUEST");
    }
    assert.equal(r.asked.length, 0);
    assert.equal((await s.post("/open-app", { node_id: "m1.test", url: "http://wiki.lan:3000/" }, "")).status, 401);
    const t = await s.post("/open-app", { node_id: "m1.test", url: "http://wiki.lan:3000/" });
    assert.equal(t.status, 504);
    assert.match(t.body.error.message, /did not answer/);
  } finally { await s.close(); }
});

test("close-app asks the machine to close the pane", async () => {
  const r = rig({ answer: { pane_id: "p-1" } });
  const s = await serve(r);
  try {
    const out = await s.post("/close-app", { node_id: "m1.test", pane_id: "p-1" });
    assert.equal(out.status, 200);
    assert.deepEqual(r.asked[0]!.msg.close_app, { mission_id: "mis1", pane_id: "p-1", by: "alice" });
    assert.equal((await s.post("/close-app", { node_id: "m1.test" })).status, 400);
  } finally { await s.close(); }
});

test("the audit row shows in the mission Audit (observations): who, machine, url, time", async () => {
  const { handleAudit } = await import("../trust/audit.ts");
  const r = rig();
  await r.openApp.open({ mission_id: "mis1", node_id: "m1.test", url: "http://other.lan:8080/a", allow: true, by: "alice" });
  const ev = { seq: 1, ts: "2026-11-26T10:00:00.000Z", node_id: "ov", hash: "h1", ...r.events[0] };
  const server = http.createServer((req, res) => void handleAudit({ query: async () => ({ events: [ev] }), verify: async () => ({ ok: true, head_seq: 1 }) }, req, res));
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  try {
    const body = await (await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api/mis1/audit`)).json() as any;
    assert.equal(body.rows.length, 1, JSON.stringify(body));
    const row = body.rows[0];
    assert.equal(row.category, "observations");
    assert.equal(row.ts, "2026-11-26T10:00:00.000Z");
    assert.match(row.summary, /alice opened http:\/\/other.lan:8080\/a on build-box; allowed other.lan:8080 for this mission/);
  } finally { server.close(); }
});

test("prototype open mode: an unlisted host opens with no allow, no permit is added, javascript:/file:/data: still refused", async () => {
  const r = rig({ proto: true });
  const s = await serve(r);
  try {
    const out = await s.post("/open-app", { node_id: "m1.test", url: "http://127.0.0.1:8092/x" });
    assert.equal(out.status, 200, JSON.stringify(out.body));
    assert.equal(r.asked[0]!.msg.open_app.url, "http://127.0.0.1:8092/x");
    assert.equal(r.permits.list("mis1").length, 0, "open mode adds no permit");
    assert.doesNotMatch(r.events[0].payload.note, /allowed/);
    for (const bad of ["javascript:alert(1)", "file:///etc/passwd", "data:text/html,x"]) {
      assert.equal((await s.post("/open-app", { node_id: "m1.test", url: bad })).status, 400, bad);
    }
    const known = await (await fetch(`${s.base}/open-app?node_id=m1.test`, { headers: { "Trellis-Login": "alice" } })).json() as any;
    assert.equal(known.open, true);
  } finally { await s.close(); }
  const closed = rig();
  const c = await serve(closed);
  try {
    const known = await (await fetch(`${c.base}/open-app?node_id=m1.test`, { headers: { "Trellis-Login": "alice" } })).json() as any;
    assert.equal(known.open, undefined, "closed by default");
    assert.equal((await c.post("/open-app", { node_id: "m1.test", url: "http://127.0.0.1:8092/x" })).status, 403);
  } finally { await c.close(); }
});

test("an unreachable address: the machine's message and the kept pane_id reach the owner as a 502", async () => {
  const msg = "trellis-m-demo could not reach x.lan:81 (the connection was refused; nothing is listening there)";
  const r = rig({ answer: { error: { code: "E_UNREACHABLE", message: msg, pane_id: "p-kept" } } });
  const s = await serve(r);
  try {
    const out = await s.post("/open-app", { node_id: "m1.test", url: "http://x.lan:81/", allow: true });
    assert.equal(out.status, 502);
    assert.deepEqual([out.body.error.code, out.body.error.message, out.body.error.pane_id], ["E_UNREACHABLE", msg, "p-kept"]);
  } finally { await s.close(); }
});

test("the minion's title, source and opened_by come back in the open-app answer", async () => {
  const r = rig({ answer: { pane_id: "p-2", title: "Wiki", source: "owner_open_app", opened_by: "alice" } });
  const s = await serve(r);
  try {
    const out = await s.post("/open-app", { node_id: "m1.test", url: "http://wiki.lan:3000/home" });
    assert.deepEqual(out.body, { pane_id: "p-2", node_id: "m1.test", url: "http://wiki.lan:3000/home", title: "Wiki", source: "owner_open_app", opened_by: "alice" });
    assert.equal(r.events[0].payload.title, "Wiki");
  } finally { await s.close(); }
});

test("R99b: real_browser on the overlord calls openLocalTab locally (even with askLocal absent) and for a minion forwards real_browser", async () => {
  const localTabs: string[] = [];
  const asked: Array<{ node: string; msg: any }> = [];
  const events: any[] = [];
  const openApp = createOpenApp({
    machine: async (id) => (id === "m1.test" ? { node_id: id, name: "build-box", online: true } : id === "ov.test" ? { node_id: id, name: "main-box", online: true, overlord: true } : null),
    ask: async (node, _rid, msg) => {
      asked.push({ node, msg });
      return { pane_id: "x-2-s2", url: msg.open_app.url, title: "Minion Tab", source: "browser_ext", opened_by: "alice" };
    },
    openLocalTab: async (url) => {
      localTabs.push(url);
      return { pane_id: "x-1-s1", url, title: "Google", source: "browser_ext", opened_by: "alice" };
    },
    append: async (e) => { events.push(...e); },
    permits: createPermitStore(),
    missionApps: async (id) => (id === "mis1" ? ["https://accounts.google.com"] : null),
    now: () => new Date("2026-12-01T10:00:00Z"),
  });
  const s = await serve({ openApp, asked, local: [], events, permits: createPermitStore() });
  try {
    const ov = await s.post("/open-app", { node_id: "ov.test", url: "https://accounts.google.com/", real_browser: true });
    assert.equal(ov.status, 200, JSON.stringify(ov.body));
    assert.deepEqual(localTabs, ["https://accounts.google.com/"]);
    assert.equal(asked.length, 0);
    assert.deepEqual(ov.body, { pane_id: "x-1-s1", node_id: "ov.test", url: "https://accounts.google.com/", title: "Google", source: "browser_ext", opened_by: "alice", opened_in: "real_browser" });

    const mn = await s.post("/open-app", { node_id: "m1.test", url: "https://accounts.google.com/", real_browser: true });
    assert.equal(mn.status, 200, JSON.stringify(mn.body));
    assert.equal(asked.length, 1);
    assert.equal(asked[0]!.msg.open_app.real_browser, true);
    assert.deepEqual(mn.body, { pane_id: "x-2-s2", node_id: "m1.test", url: "https://accounts.google.com/", title: "Minion Tab", source: "browser_ext", opened_by: "alice", opened_in: "real_browser" });
    assert.equal(events.length, 2);
  } finally { await s.close(); }
});

// ---- auto choice: anything a browser can open goes to the real browser through the add-on ----
function autoRig(o: { paired?: boolean; tab?: "ok" | "fail"; minionAnswer?: MinionAnswer; local?: boolean } = {}) {
  const tabs: string[] = [];
  const local: any[] = [];
  const desktop: any[] = [];
  const asked: Array<{ node: string; msg: any }> = [];
  const events: any[] = [];
  const tabOpts: Array<{ waitMs?: number } | undefined> = [];
  const openApp = createOpenApp({
    machine: async (id) => (id === "m1.test" ? { node_id: id, name: "build-box", online: true } : id === "ov.test" ? { node_id: id, name: "main-box", online: true, overlord: true } : null),
    ask: async (node, _rid, msg) => { asked.push({ node, msg }); return o.minionAnswer ?? { pane_id: "p-min" } as MinionAnswer; },
    ...(o.local === false ? {} : { askLocal: async (_rid: string, msg: any) => { local.push(msg); return { pane_id: "p-local" }; } }),
    askLocalDesktop: async (_rid: string, msg: any) => { desktop.push(msg); return { pane_id: "desktop:1", window: { title: "Untitled - Notepad", process: "notepad", pid: 4 }, desktop_app: "notepad", app: "Notepad" }; },
    browserPaired: () => o.paired === true,
    openLocalTab: async (url: string, opts?: { waitMs?: number }) => {
      tabs.push(url);
      tabOpts.push(opts);
      if (o.tab === "fail") throw Object.assign(new Error("The Kheira browser add-on did not connect"), { code: "E_UNAVAILABLE" });
      return { pane_id: "x-1-s1", url, title: "Real tab", source: "browser_ext", opened_by: "alice" };
    },
    append: async (e) => { events.push(...e); },
    permits: createPermitStore(),
    missionApps: async (id) => (id === "mis1" ? ["https://example.com"] : null),
    now: () => new Date("2026-12-02T10:00:00Z"),
  });
  return { openApp, tabs, tabOpts, local, desktop, asked, events };
}
const NOT_SET_UP = "The Kheira browser add-on is not set up on main-box, so this opened in Kheira's own browser.";

test("K7: open({url}) with no real_browser and a paired add-on opens in the real browser with the short wait, event says real_browser", async () => {
  const r = autoRig({ paired: true });
  const out = (await r.openApp.open({ mission_id: "mis1", node_id: "ov.test", url: "https://example.com", by: "alice" })) as any;
  assert.deepEqual(r.tabs, ["https://example.com/"]);
  assert.deepEqual(r.tabOpts, [{ waitMs: 15_000 }]);
  assert.equal(r.local.length, 0);
  assert.equal(out.opened_in, "real_browser");
  assert.equal(out.source, "browser_ext");
  assert.equal(out.note, undefined);
  assert.equal(r.events[0].payload.opened_in, "real_browser");
});

test("K7: never paired + absent real_browser -> Kheira's own browser, with the not-set-up note on the answer and the row", async () => {
  const r = autoRig({ paired: false });
  const out = (await r.openApp.open({ mission_id: "mis1", node_id: "ov.test", url: "https://example.com", by: "alice" })) as any;
  assert.equal(r.tabs.length, 0);
  assert.equal(r.local.length, 1);
  assert.equal(r.local[0].open_app.real_browser, false);
  assert.equal(out.opened_in, "trellis_browser");
  assert.equal(out.note, NOT_SET_UP);
  assert.equal(r.events[0].payload.opened_in, "trellis_browser");
  assert.ok(r.events[0].payload.note.includes(NOT_SET_UP), r.events[0].payload.note);
});

test("K7: paired but the add-on fails + absent real_browser -> Kheira's own browser with the no-answer note", async () => {
  const r = autoRig({ paired: true, tab: "fail" });
  const out = (await r.openApp.open({ mission_id: "mis1", node_id: "ov.test", url: "https://example.com", by: "alice" })) as any;
  const note = "The Kheira browser add-on did not answer on main-box, so this opened in Kheira's own browser.";
  assert.equal(r.tabs.length, 1);
  assert.equal(r.local.length, 1);
  assert.equal(r.local[0].open_app.real_browser, false);
  assert.equal(out.opened_in, "trellis_browser");
  assert.equal(out.pane_id, "p-local");
  assert.equal(out.note, note);
  assert.ok(r.events[0].payload.note.includes(note), r.events[0].payload.note);
});

test("K7: a desktop .exe on the main machine still starts as a program, paired or not", async () => {
  const r = autoRig({ paired: true });
  const out = (await r.openApp.open({ mission_id: "mis1", node_id: "ov.test", desktop_app: "C:\\Tools\\thing.exe", by: "alice" })) as any;
  assert.equal(r.desktop.length, 1);
  assert.equal(r.tabs.length, 0);
  assert.equal(out.opened_in, undefined);
});

test("R103: real_browser true with a paired add-on opens in the real browser (openTab), no note, event says real_browser", async () => {
  const r = autoRig({ paired: true });
  const out = (await r.openApp.open({ mission_id: "mis1", node_id: "ov.test", url: "https://example.com", real_browser: true, by: "alice" })) as any;
  assert.deepEqual(r.tabs, ["https://example.com/"]);
  assert.equal(r.local.length, 0);
  assert.equal(out.opened_in, "real_browser");
  assert.equal(out.source, "browser_ext");
  assert.equal(out.note, undefined);
  assert.equal(r.events[0].payload.opened_in, "real_browser");
});

test("R101a: real_browser false (the owner unticked it) is Kheira's own browser even when paired, and says nothing", async () => {
  const r = autoRig({ paired: true });
  const out = (await r.openApp.open({ mission_id: "mis1", node_id: "ov.test", url: "https://example.com", real_browser: false, by: "alice" })) as any;
  assert.equal(r.tabs.length, 0);
  assert.equal(r.local.length, 1);
  assert.equal(out.opened_in, "trellis_browser");
  assert.equal(out.note, undefined);
});

test("R101a: real_browser true still fails plainly when the add-on does not answer (no silent fallback)", async () => {
  const r = autoRig({ paired: true, tab: "fail" });
  await assert.rejects(r.openApp.open({ mission_id: "mis1", node_id: "ov.test", url: "https://example.com", real_browser: true, by: "alice" }), /did not connect/);
  assert.equal(r.local.length, 0);
});

test("K7: an Edge --app=URL line with no real_browser goes to the real browser (false stays own); notepad still starts as a desktop app", async () => {
  const r = autoRig({ paired: true });
  const ownEdge = (await r.openApp.open({ mission_id: "mis1", node_id: "ov.test", desktop_app: "msedge.exe --profile-directory=Default --app=http://127.0.0.1:42003/", real_browser: false, by: "alice" })) as any;
  assert.equal(r.tabs.length, 0);
  assert.equal(r.desktop.length, 0, "the program is not started");
  assert.equal(ownEdge.opened_in, "trellis_browser");
  assert.equal(ownEdge.url, "http://127.0.0.1:42003/");
  const auto = (await r.openApp.open({ mission_id: "mis1", node_id: "ov.test", desktop_app: "msedge.exe --profile-directory=Default --app=http://127.0.0.1:42003/", by: "alice" })) as any;
  assert.equal(auto.opened_in, "real_browser");
  r.tabs.length = 0;
  const edge = (await r.openApp.open({ mission_id: "mis1", node_id: "ov.test", desktop_app: "msedge.exe --profile-directory=Default --app=http://127.0.0.1:42003/", real_browser: true, by: "alice" })) as any;
  assert.deepEqual(r.tabs, ["http://127.0.0.1:42003/"]);
  assert.equal(r.desktop.length, 0, "the program is not started");
  assert.equal(edge.opened_in, "real_browser");
  assert.equal(edge.url, "http://127.0.0.1:42003/");
  const np = (await r.openApp.open({ mission_id: "mis1", node_id: "ov.test", desktop_app: "notepad", by: "alice" })) as any;
  assert.equal(r.desktop.length, 1);
  assert.equal(np.desktop_app, "notepad");
  assert.equal(np.opened_in, undefined);
  // a browser line with no address, and a local file, start as programs as before
  await r.openApp.open({ mission_id: "mis1", node_id: "ov.test", desktop_app: "msedge.exe --profile-directory=Default", by: "alice" });
  await r.openApp.open({ mission_id: "mis1", node_id: "ov.test", desktop_app: "msedge.exe file:///C:/x/index.html", by: "alice" });
  assert.equal(r.desktop.length, 3);
  assert.equal(r.tabs.length, 1);
});

test("K7: an Edge line with real_browser absent and add-on never set up opens in Kheira's own browser with the note", async () => {
  const r = autoRig({ paired: false });
  const out = (await r.openApp.open({ mission_id: "mis1", node_id: "ov.test", desktop_app: "msedge --app=http://127.0.0.1:42003/", by: "alice" })) as any;
  assert.equal(r.desktop.length, 0);
  assert.equal(r.local[0].open_app.url, "http://127.0.0.1:42003/");
  assert.equal(out.opened_in, "trellis_browser");
  assert.equal(out.note, NOT_SET_UP);
});

test("K7: on a minion the overlord sends no real_browser when absent, false when false, true when true, and passes opened_in on", async () => {
  const r = autoRig({ minionAnswer: { pane_id: "p-min", url: "https://example.com/", title: "T", source: "owner_open_app", opened_in: "trellis_browser" } as MinionAnswer });
  const def = (await r.openApp.open({ mission_id: "mis1", node_id: "m1.test", url: "https://example.com", by: "alice" })) as any;
  assert.equal("real_browser" in r.asked[0]!.msg.open_app, false, "the minion decides");
  assert.equal(def.opened_in, "trellis_browser");
  assert.equal(r.events[0].payload.opened_in, "trellis_browser");
  await r.openApp.open({ mission_id: "mis1", node_id: "m1.test", url: "https://example.com", real_browser: false, by: "alice" });
  assert.equal(r.asked[1]!.msg.open_app.real_browser, false);
  await r.openApp.open({ mission_id: "mis1", node_id: "m1.test", url: "https://example.com", real_browser: true, by: "alice" });
  assert.equal(r.asked[2]!.msg.open_app.real_browser, true);
  // an Edge line for a minion goes over as the address, not as a program
  await r.openApp.open({ mission_id: "mis1", node_id: "m1.test", desktop_app: "msedge --app=http://127.0.0.1:42003/", by: "alice" });
  assert.equal(r.asked[3]!.msg.open_app.url, "http://127.0.0.1:42003/");
  assert.equal(r.asked[3]!.msg.open_app.desktop_app, undefined);
});

test("R101a: an older minion that answers no opened_in is read from its source", async () => {
  const r = autoRig({ minionAnswer: { pane_id: "x-2", source: "browser_ext" } });
  const out = (await r.openApp.open({ mission_id: "mis1", node_id: "m1.test", url: "https://example.com", by: "alice" })) as any;
  assert.equal(out.opened_in, "real_browser");
});

test("R101a: the main machine with no pane capability and no add-on still says what is missing (409)", async () => {
  const r = autoRig({ paired: false, local: false });
  await assert.rejects(r.openApp.open({ mission_id: "mis1", node_id: "ov.test", url: "https://example.com", by: "alice" }), (e: any) => e.status === 409 && e.code === "E_PANE_UNAVAILABLE");
});

test("R103: a machine with no browser extension service at all answers as before (no opened_in, no note): it has no add-on to talk about", async () => {
  const r = rig();
  const out = (await r.openApp.open({ mission_id: "mis1", node_id: "ov.test", url: "http://wiki.lan:3000/", by: "alice" })) as any;
  assert.equal("opened_in" in out, false);
  assert.equal("note" in out, false);
  assert.equal("opened_in" in r.events[0].payload, false);
});

// ---- on the main machine the local handler is the real createOpenAppMinion, which reads a missing real_browser as auto ----
function realLocalRig(o: { paired: boolean; tab?: "ok" | "fail" }) {
  const tabs: string[] = [];
  const handlerTabs: string[] = [];
  const panesOpened: string[] = [];
  const events: any[] = [];
  const askLocal = async (rid: string, msg: any): Promise<MinionAnswer> => {
    const sent: any[] = [];
    const m = createOpenAppMinion({
      panes: () => ({ open: async (p: any) => { panesOpened.push(p.url); return { pane: { pane_id: "p-own" } }; }, close: async () => {} }) as any,
      isPaired: () => o.paired,
      openTab: async (u: string) => { handlerTabs.push(u); return { pane_id: "x-9", url: u, title: "Handler real tab", source: "browser_ext" }; },
      machine: () => "main-box",
      agent: async () => "ag1",
      send: async (_k, payload) => { sent.push(payload); },
      onError: (e) => { throw e; },
    });
    await m.handle({ request_id: rid, ...msg });
    return sent[0]!.open_app_result ?? { error: sent[0]!.error } as MinionAnswer;
  };
  const openApp = createOpenApp({
    machine: async (id) => (id === "ov.test" ? { node_id: id, name: "main-box", online: true, overlord: true } : null),
    ask: async () => ({ pane_id: "never" } as MinionAnswer),
    askLocal,
    browserPaired: () => o.paired,
    openLocalTab: async (url) => {
      tabs.push(url);
      if (o.tab === "fail") throw Object.assign(new Error("The Kheira browser add-on did not connect"), { code: "E_UNAVAILABLE" });
      return { pane_id: "x-1-s1", url, title: "Real tab", source: "browser_ext", opened_by: "alice" };
    },
    append: async (e) => { events.push(...e); },
    permits: createPermitStore(),
    missionApps: async (id) => (id === "mis1" ? ["https://example.com"] : null),
    now: () => new Date("2026-12-02T10:00:00Z"),
  });
  return { openApp, tabs, handlerTabs, panesOpened, events };
}

test("R101a rework: real_browser false on the main machine stays in Kheira's own browser even with a paired add-on (the local handler must not pick the real browser)", async () => {
  const r = realLocalRig({ paired: true });
  const out = (await r.openApp.open({ mission_id: "mis1", node_id: "ov.test", url: "https://example.com", real_browser: false, by: "alice" })) as any;
  assert.deepEqual(r.handlerTabs, [], "the local handler did not open the real browser");
  assert.deepEqual(r.tabs, []);
  assert.deepEqual(r.panesOpened, ["https://example.com/"]);
  assert.equal(out.opened_in, "trellis_browser");
  assert.equal(out.pane_id, "p-own");
  assert.equal(r.events[0].payload.opened_in, "trellis_browser");
});

test("K7: absent real_browser on the main machine with a paired add-on opens in the real browser", async () => {
  const r = realLocalRig({ paired: true });
  const out = (await r.openApp.open({ mission_id: "mis1", node_id: "ov.test", url: "https://example.com", by: "alice" })) as any;
  assert.deepEqual(r.tabs, ["https://example.com/"]);
  assert.deepEqual(r.handlerTabs, []);
  assert.deepEqual(r.panesOpened, []);
  assert.equal(out.opened_in, "real_browser");
  assert.equal(out.note, undefined);
});

test("K7: absent real_browser on the main machine with a failing add-on: the real local handler opens Kheira's own pane and the note stays", async () => {
  const r = realLocalRig({ paired: true, tab: "fail" });
  const out = (await r.openApp.open({ mission_id: "mis1", node_id: "ov.test", url: "https://example.com", by: "alice" })) as any;
  assert.deepEqual(r.handlerTabs, [], "the local handler did not try the add-on again");
  assert.deepEqual(r.panesOpened, ["https://example.com/"]);
  assert.equal(out.opened_in, "trellis_browser");
  assert.equal(out.note, "The Kheira browser add-on did not answer on main-box, so this opened in Kheira's own browser.");
  assert.ok(r.events[0].payload.note.includes(out.note));
});

// ---- on a minion a browser app always opens in the real browser (so Kheira can reach it) ----
test("R107: an Edge --app=URL line for a minion with the box unticked is sent as real_browser true (a plain address still false)", async () => {
  const r = autoRig({ minionAnswer: { pane_id: "x-3-s1", url: "http://127.0.0.1:42003/", title: "T", source: "browser_ext", opened_in: "real_browser" } as MinionAnswer });
  const edge = (await r.openApp.open({ mission_id: "mis1", node_id: "m1.test", desktop_app: "msedge --app=http://127.0.0.1:42003/", real_browser: false, by: "alice" })) as any;
  assert.equal(r.asked[0]!.msg.open_app.real_browser, true);
  assert.equal(edge.opened_in, "real_browser");
  await r.openApp.open({ mission_id: "mis1", node_id: "m1.test", url: "https://example.com", real_browser: false, by: "alice" });
  assert.equal(r.asked[1]!.msg.open_app.real_browser, false, "R103 kept for a plain address");
});

test("R107: an --app-id line for a minion goes to the machine as a program line; the add-on tab it answers is a real-browser pane", async () => {
  const line = "msedge --profile-directory=Default --app-id=abc";
  const r = autoRig({ minionAnswer: { pane_id: "x-5-s1", url: "https://gods-eye.example/", title: "Gods Eye", source: "browser_ext", opened_in: "real_browser", opened_by: "alice" } as MinionAnswer });
  const out = (await r.openApp.open({ mission_id: "mis1", node_id: "m1.test", desktop_app: line, real_browser: false, by: "alice" })) as any;
  assert.equal(r.asked[0]!.msg.open_app.desktop_app, line);
  assert.equal(out.pane_id, "x-5-s1");
  assert.equal(out.opened_in, "real_browser");
  assert.equal(out.source, "browser_ext");
  assert.equal(out.node_id, "m1.test");
  assert.equal(r.events[0].payload.opened_in, "real_browser");
});

test("R107: an --app-id line the minion could not attach: it opened as a window and the answer carries the not-reachable note", async () => {
  const note = "This app opened on build-box, but Kheira cannot reach it until the Kheira browser add-on is set up there.";
  const r = autoRig({ minionAnswer: { pane_id: "desktop:0x1", title: "Gods Eye", desktop_app: "msedge --app-id=abc", app: "Edge", window: { title: "Gods Eye", process: "msedge", pid: 5 }, note } as MinionAnswer });
  const out = (await r.openApp.open({ mission_id: "mis1", node_id: "m1.test", desktop_app: "msedge --app-id=abc", by: "alice" })) as any;
  assert.equal(out.note, note);
  assert.equal(out.pane_id, "desktop:0x1");
  assert.match(r.events[0].payload.note, /Kheira cannot reach it/);
});
