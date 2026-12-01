// Card t_da4bf081: policy (mission-scoped permit only when ticked), audit row, 409 offline, error bodies, over a real http server.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { handleOpenApp } from "./api.ts";
import { createOpenApp, createPermitStore, type MinionAnswer } from "./service.ts";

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
    assert.deepEqual(ov.body, { pane_id: "x-1-s1", node_id: "ov.test", url: "https://accounts.google.com/", title: "Google", source: "browser_ext", opened_by: "alice" });

    const mn = await s.post("/open-app", { node_id: "m1.test", url: "https://accounts.google.com/", real_browser: true });
    assert.equal(mn.status, 200, JSON.stringify(mn.body));
    assert.equal(asked.length, 1);
    assert.equal(asked[0]!.msg.open_app.real_browser, true);
    assert.deepEqual(mn.body, { pane_id: "x-2-s2", node_id: "m1.test", url: "https://accounts.google.com/", title: "Minion Tab", source: "browser_ext", opened_by: "alice" });
    assert.equal(events.length, 2);
  } finally { await s.close(); }
});
