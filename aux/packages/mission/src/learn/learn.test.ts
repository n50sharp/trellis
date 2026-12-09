// R72 learn by watching: record -> skill file for the app origin; replay clicks the same targets on a changed page;
// secrets are never stored; list / rename / delete / run by name.
import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { handleLearnHttp, LearnService, parseSkillText, secretText, skillId, type RecInputEvent } from "./index.ts";
import { FixturePane, LAYOUT_A, LAYOUT_B, MemStore } from "./fixture.test-util.ts";

const settle = { settleMs: 0, sleep: async () => {} };
const click = (x: number, y: number): RecInputEvent => ({ type: "down", x, y, button: "left", clicks: 1 });
const type = (s: string): RecInputEvent[] => Array.from(s).map((c) => ({ type: "key_down", key: c, code: `Key${c}`, text: c }) as RecInputEvent);

/** The owner does it by hand: each batch is looked at first (recorder), then the pane receives it. */
async function ownerDoes(svc: LearnService, pane: FixturePane, sid: string, ev: RecInputEvent[]): Promise<void> {
  await svc.events(sid, ev);
  for (const e of ev) if (e.type === "down") pane.clickAt(e.x, e.y);
}

async function recordCloudLayer(store = new MemStore()) {
  const pane = new FixturePane(LAYOUT_A);
  const svc = new LearnService({ panes: pane, store, ...settle, newId: () => "lr-1" });
  const s = await svc.start({ name: "show cloud layer", pane_id: "p1" });
  await ownerDoes(svc, pane, s.id, [click(50, 35)]); // Layers
  await ownerDoes(svc, pane, s.id, [click(60, 70)]); // Cloud layer
  const out = await svc.stop(s.id);
  return { svc, store, pane, out };
}

test("record -> a skill file tied to the app origin with the steps (role, name, fallback point)", async () => {
  const { store, out } = await recordCloudLayer();
  assert.equal(out.skill?.title, "World map: show cloud layer");
  assert.equal(out.skill?.steps, 2);
  const id = skillId({ name: "World map", origin: "http://maps.test:8080" }, "show cloud layer");
  assert.equal(id, "learned-world-map-show-cloud-layer");
  const text = store.files.get(id)!;
  assert.match(text, /^name: learned-world-map-show-cloud-layer$/m);
  // v1.1.0 C3b: the Agent Skills form (the default) has these under metadata, one level in
  assert.match(text, /^( *)app_origins:\n\1 {2}- "http:\/\/maps\.test:8080"$/m);
  assert.match(text, /^ *learned: true$/m);
  assert.match(text, /^ *app_kind: web$/m);
  const parsed = parseSkillText({ id, text })!;
  assert.deepEqual(parsed.data.steps.map((s) => s.kind), ["click", "select"]);
  const [a, b] = parsed.data.steps as Array<{ target: { role: string; name: string; point: { x: number; y: number }; vw: number; vh: number } }>;
  assert.deepEqual([a!.target.role, a!.target.name, a!.target.point.x, a!.target.point.y, a!.target.vw], ["button", "Layers", 50, 35, 1280]);
  assert.deepEqual([b!.target.role, b!.target.name], ["option", "Cloud layer"]);
  assert.equal(parsed.data.start_url, "http://maps.test:8080/world");
  assert.match(text, /1\. Click button "Layers"/);
});

test("replay clicks the same targets on a page whose layout changed (found by role and name, not by position)", async () => {
  const { svc } = await recordCloudLayer();
  const moved = new FixturePane(LAYOUT_B);
  // the service finds panes by id; reuse the same service with the redesigned page
  const svc2 = new LearnService({ panes: moved, store: (svc as unknown as { deps: { store: MemStore } }).deps.store, ...settle });
  const r = await svc2.replay("show cloud layer", "p1", "owner");
  assert.equal(r.status, "done", r.message);
  assert.deepEqual(moved.clicked, ["Layers", "Cloud layer"]);
  assert.equal(moved.cloud, true);
  assert.deepEqual(r.steps.map((s) => s.via), ["role+name", "role+name"]);
  assert.deepEqual(moved.execAs, ["owner", "owner"]);
});

test("replay with a missing label stops with 'Step N: <label> not found' and never clicks the old spot (D86)", async () => {
  const { svc } = await recordCloudLayer();
  const page = new FixturePane(LAYOUT_A.map((e) => (e.name === "Layers" ? { ...e, name: "Menu" } : e)));
  page.viewport = { w: 2560, h: 1440 };
  const svc2 = new LearnService({ panes: page, store: (svc as unknown as { deps: { store: MemStore } }).deps.store, ...settle });
  const r = await svc2.replay("show cloud layer", "p1");
  assert.equal(r.status, "needs_agent"); // D94: the agent finishes the goal; nothing was clicked
  assert.match(r.message, /^Step 1: Layers not found/);
  assert.equal(r.steps.length, 1);
  assert.equal(r.steps[0]!.ok, false);
  assert.equal(r.steps[0]!.via, "none");
  assert.deepEqual(page.actions, [], "no click on the old coordinates");
});

test("replay still uses the recorded spot for a step that never had a name", async () => {
  const store = new MemStore();
  const pane = new FixturePane(LAYOUT_A.map((e) => (e.name === "Layers" ? { ...e, name: "" } : e)));
  const svc = new LearnService({ panes: pane, store, ...settle, newId: () => "lr-2" });
  const s = await svc.start({ name: "blind click", pane_id: "p1" });
  await ownerDoes(svc, pane, s.id, [click(50, 35)]);
  await svc.stop(s.id);
  const page = new FixturePane(LAYOUT_A.map((e) => (e.name === "Layers" ? { ...e, name: "" } : e)));
  const r = await new LearnService({ panes: page, store, ...settle }).replay("blind click", "p1");
  assert.equal(r.steps[0]!.via, "coords");
});

test("replay stops at a step that fails and says which", async () => {
  const { svc } = await recordCloudLayer();
  const page = new FixturePane(LAYOUT_A);
  page.exec = async () => ({ ok: false, error: "approval denied" });
  const svc2 = new LearnService({ panes: page, store: (svc as unknown as { deps: { store: MemStore } }).deps.store, ...settle });
  const r = await svc2.replay("show cloud layer", "p1", "agent");
  assert.equal(r.status, "failed");
  assert.equal(r.steps.length, 1);
  assert.match(r.message, /Step 1 .*approval denied/);
});

test("secrets are never stored: a password field and a token-looking text are kept as length only", async () => {
  const store = new MemStore();
  const pane = new FixturePane(LAYOUT_A);
  const svc = new LearnService({ panes: pane, store, ...settle });
  const s = await svc.start({ name: "sign in", pane_id: "p1" });
  await ownerDoes(svc, pane, s.id, [click(150, 35), ...type("berlin")]); // ordinary text is kept
  await ownerDoes(svc, pane, s.id, [click(150, 75), ...type("hunter2-Passw0rd!")]); // password field
  const token = "sk-live4f9a8c7b6d5e4f3a2b1c0d9e8f7a6b5c";
  await ownerDoes(svc, pane, s.id, [click(150, 35), ...type(token)]); // token into an ordinary field
  const out = await svc.stop(s.id);
  const text = [...store.files.values()][0]!;
  assert.doesNotMatch(text, /hunter2/);
  assert.doesNotMatch(text, /Passw0rd/);
  assert.doesNotMatch(text, /sk-live/);
  assert.match(text, /berlin/);
  const steps = parseSkillText({ id: out.skill!.id, text })!.data.steps;
  const typed = steps.filter((x) => x.kind === "type");
  assert.deepEqual(typed.map((x) => (x as { secret?: boolean }).secret === true), [false, true, true]);
  assert.equal((typed[1] as { chars: number }).chars, "hunter2-Passw0rd!".length);
  assert.equal(JSON.stringify(steps).includes("hunter2"), false);
  // a replay does not guess: it stops at the secret and asks for the owner's hand
  const r = await svc.replay("sign in", "p1");
  assert.equal(r.status, "needs_input");
  assert.deepEqual(pane.typed.map((t) => t.text), ["berlin"]);
});

test("secretText: tokens, JWTs, card numbers yes; words, sentences, short ids no", () => {
  assert.equal(secretText("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.abc123def456"), true);
  assert.equal(secretText("4242 4242 4242 4242"), true);
  assert.equal(secretText("ghp_abcdefghijklmnopqrstuvwxyz0123456789"), true);
  assert.equal(secretText("show me the cloud layer please"), false);
  assert.equal(secretText("berlin"), false);
  assert.equal(secretText("1234"), false);
});

test("typing is one step with backspace applied; keys, scroll and a double click are recorded; a silent page change is a navigate", async () => {
  const store = new MemStore();
  const pane = new FixturePane(LAYOUT_A);
  const svc = new LearnService({ panes: pane, store, ...settle });
  const s = await svc.start({ name: "find rome", pane_id: "p1" });
  await ownerDoes(svc, pane, s.id, [click(150, 35)]);
  await svc.events(s.id, [...type("romx"), { type: "key_down", key: "Backspace", code: "Backspace" }, ...type("e"), { type: "key_down", key: "Enter", code: "Enter" }]);
  await svc.events(s.id, [{ type: "wheel", x: 300, y: 300, dx: 0, dy: 100 }, { type: "wheel", x: 300, y: 300, dx: 0, dy: 140 }]);
  pane.url = "http://maps.test:8080/other"; // the owner moved the page by some other way than a click or Enter
  await svc.events(s.id, [{ type: "down", x: 50, y: 35, button: "left", clicks: 1 }, { type: "down", x: 50, y: 35, button: "left", clicks: 2 }]);
  const out = await svc.stop(s.id);
  const steps = parseSkillText({ id: out.skill!.id, text: [...store.files.values()][0]! })!.data.steps;
  assert.deepEqual(steps.map((x) => x.kind), ["click", "type", "key", "scroll", "navigate", "click"]);
  assert.equal((steps[1] as { text: string }).text, "rome");
  assert.equal((steps[2] as { key: string }).key, "Enter");
  assert.deepEqual([(steps[3] as { dy: number }).dy], [240]);
  assert.equal((steps[4] as { url: string }).url, "http://maps.test:8080/other");
  assert.equal((steps[5] as { clicks?: number }).clicks, 2); // the double click is one step
});

test("list, rename, run by name (with or without the app prefix), delete; one recording per app; empty and duplicate saves are refused", async () => {
  const { svc, store } = await recordCloudLayer();
  const [info] = await svc.list();
  assert.equal(info!.title, "World map: show cloud layer");
  const renamed = await svc.rename(info!.id, "turn on clouds");
  assert.equal(renamed.title, "World map: turn on clouds");
  const list = await svc.list();
  assert.deepEqual(list.map((x) => [x.name, x.steps]), [["turn on clouds", 2]]);
  assert.equal(store.files.get(info!.id)!.includes("show cloud layer"), false);
  const page = new FixturePane(LAYOUT_B);
  const svc2 = new LearnService({ panes: page, store, ...settle });
  assert.equal((await svc2.replay("World map: turn on clouds", "p1")).status, "done");
  assert.equal((await svc2.replay("TURN ON CLOUDS", "p1")).status, "done");
  await assert.rejects(svc2.replay("nope", "p1"), { code: "E_NOT_FOUND" });
  await svc.remove(info!.id);
  assert.deepEqual(await svc.list(), []);

  const pane = new FixturePane(LAYOUT_A);
  const svc3 = new LearnService({ panes: pane, store: new MemStore(), ...settle });
  const s = await svc3.start({ name: "x", pane_id: "p1" });
  await assert.rejects(svc3.start({ name: "y", pane_id: "p1" }), { code: "E_CONFLICT" });
  await assert.rejects(svc3.stop(s.id), { code: "E_BAD_REQUEST" }); // nothing recorded
  await svc3.stop(s.id, false);
  await assert.rejects(svc3.start({ name: "  ", pane_id: "p1" }), { code: "E_BAD_REQUEST" });
  await assert.rejects(svc3.start({ name: "z", pane_id: "nope" }), { code: "E_NOT_FOUND" });
});

test("a skill of another app does not run in this pane", async () => {
  const { store } = await recordCloudLayer();
  const other = new FixturePane(LAYOUT_A, "Other");
  other.url = "http://other.test/";
  const svc = new LearnService({ panes: other, store, ...settle });
  await assert.rejects(svc.replay("show cloud layer", "p1"), { code: "E_BAD_REQUEST" });
});

test("HTTP: start, events, status, stop, list, rename, run, delete", async () => {
  const pane = new FixturePane(LAYOUT_A);
  const svc = new LearnService({ panes: pane, store: new MemStore(), ...settle });
  const srv = http.createServer((req, res) => void handleLearnHttp(svc, req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}/mission/api/learn`;
  const call = async (method: string, p: string, b?: unknown) => {
    const r = await fetch(base + p, { method, ...(b ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) } : {}) });
    return { status: r.status, body: (await r.json()) as any };
  };
  try {
    const st = await call("POST", "/start", { name: "show cloud layer", pane_id: "p1" });
    assert.equal(st.status, 200);
    const id = st.body.session.id as string;
    assert.equal((await call("POST", `/${id}/events`, { events: [click(50, 35)] })).body.session.steps, 1);
    pane.clickAt(50, 35);
    await call("POST", `/${id}/events`, { events: [click(60, 70)] });
    assert.equal((await call("GET", `/${id}`)).body.session.steps, 2);
    const stop = await call("POST", `/${id}/stop`, {});
    assert.equal(stop.body.skill.title, "World map: show cloud layer");
    const skillId1 = stop.body.skill.id as string;
    // D96: the stop gave the saved skill its one test run (as an agent, in the same pane), and says how it went
    assert.equal(stop.body.skill.test.status, "working", JSON.stringify(stop.body.skill.test));
    assert.equal(stop.body.skill.test_words.startsWith("working"), true);
    assert.equal((await call("GET", "/skills")).body.skills.length, 1);
    assert.equal((await call("GET", "/skills")).body.skills[0].test_words.startsWith("working"), true);
    assert.equal((await call("POST", `/skills/${skillId1}/rename`, { name: "clouds on" })).body.skill.title, "World map: clouds on");
    pane.menuOpen = false;
    pane.clicked = [];
    pane.execAs = [];
    const run = await call("POST", "/run", { name: "clouds on", pane_id: "p1", as: "agent" });
    assert.equal(run.body.status, "done");
    assert.deepEqual(pane.clicked, ["Layers", "Cloud layer"]);
    assert.deepEqual(pane.execAs, ["agent", "agent"]);
    assert.equal((await call("POST", "/run", { name: "missing", pane_id: "p1" })).status, 404);
    assert.equal((await call("POST", "/start", { name: "", pane_id: "p1" })).status, 400);
    assert.equal((await call("DELETE", `/skills/${skillId1}`)).status, 200);
    assert.equal((await call("GET", "/skills")).body.skills.length, 0);
  } finally {
    srv.close();
  }
});

test("D41: every replay step tells the port which skill and step it is (the owner's replay is ledgered from that), and a custom port runs the steps", async () => {
  const { svc } = await recordCloudLayer();
  const pane = new FixturePane(LAYOUT_B);
  const seen: Array<{ kind: string; note: unknown; as: string }> = [];
  // an agent's run_skill goes through the actor that holds the lease: the service lets that port do the steps
  const port = {
    view: (id: string) => pane.view(id),
    app: (id: string) => pane.app(id),
    exec: async (id: string, a: Parameters<FixturePane["exec"]>[1], as: "owner" | "agent", note?: unknown) => {
      seen.push({ kind: a.kind, note, as });
      return pane.exec(id, a, as);
    },
  };
  const own = new FixturePane(LAYOUT_B);
  const r = await svc.replay("show cloud layer", "p1", "agent", undefined, port);
  assert.equal(r.status, "done", r.message);
  assert.equal(pane.cloud, true, "the custom port ran the steps");
  assert.equal(own.cloud, false, "the service's own pane port was not used");
  assert.deepEqual(seen.map((s) => s.as), ["agent", "agent"]);
  assert.deepEqual(seen.map((s) => s.note), [
    { skill: "learned-world-map-show-cloud-layer", title: "World map: show cloud layer", step: 0, steps: 2 },
    { skill: "learned-world-map-show-cloud-layer", title: "World map: show cloud layer", step: 1, steps: 2 },
  ]);
});

test("parseSkillText and GET /mission/api/learn/skills include read_ops from frontmatter", async () => {
  const store = new MemStore();
  const svc = new LearnService({ panes: new FixturePane(LAYOUT_A), store, ...settle });
  const { buildSkillText } = await import("./skillfile.ts");
  const baseText = buildSkillText({
    v: 1,
    app: { name: "World map", origin: "http://maps.test:8080" },
    name: "find layer",
    start_url: "http://maps.test:8080/world",
    steps: [],
  });
  store.files.set("learned-world-map-find-layer", baseText.replace('read_ops: []', 'read_ops: ["search_layers", {"name":"list_layers","method":"GET","path":"/api/layers"}]'));
  const srv = http.createServer((req, res) => void handleLearnHttp(svc, req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}/mission/api/learn`;
  try {
    const r = await fetch(`${base}/skills`);
    assert.equal(r.status, 200);
    const body = (await r.json()) as { skills: Array<{ read_ops?: unknown[] }> };
    assert.equal(body.skills.length, 1);
    assert.deepEqual(body.skills[0]!.read_ops, ["search_layers", { name: "list_layers", method: "GET", path: "/api/layers" }]);
  } finally {
    srv.close();
  }
});
