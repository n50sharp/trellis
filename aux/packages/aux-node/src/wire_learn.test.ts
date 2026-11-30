// R72 wire_learn: the learn service on a real skills store (temp dir) and a fake pane controller.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { SkillStore, driversForApp, parseSkillText } from "@trellis/skills";
import { createLearnWiring, learnPanePort, nodeLearnHttp, type LearnPaneController } from "./wire_learn.ts";
import { PaneController } from "../../pane/src/index.ts";
import { fakeCore } from "../../pane/src/controller/fake.ts";

interface Box { x: number; y: number; w: number; h: number }
interface El { ref: string; role: string; name: string; box: Box; sensitive?: boolean }

function fakeController(els: El[]) {
  const cdp: Array<{ method: string; params: Record<string, unknown> }> = [];
  const acts: unknown[] = [];
  let url = "http://maps.test:8080/world";
  const ctl: LearnPaneController = {
    list: () => [{ pane_id: "p1", title: "World map" }],
    get: (id) =>
      id !== "p1"
        ? undefined
        : {
            app: "http://maps.test:8080",
            actor: {
              driver: { snapshot: async () => ({ url, title: "World map", viewport: { w: 1280, h: 720 }, refs: els }) },
              act: async (req) => {
                acts.push(req);
                return { ok: true, result: "ok", summary: "done" };
              },
            },
            page: { send: async (method, params = {}) => void cdp.push({ method, params }) },
          },
  };
  return { ctl, cdp, acts, setUrl: (u: string) => void (url = u) };
}

const ELS: El[] = [
  { ref: "e1", role: "button", name: "Layers", box: { x: 20, y: 20, w: 80, h: 30 } },
  { ref: "e2", role: "textbox", name: "Search places", box: { x: 120, y: 20, w: 200, h: 30 } },
];

function setup() {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "learn-"));
  const ledger: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const f = fakeController(ELS);
  const w = createLearnWiring({ controller: f.ctl, stateDir: state, append: async (e) => void ledger.push(...e), settleMs: 0 })!;
  return { state, ledger, f, w };
}

test("createLearnWiring is null without a pane controller or a state dir", () => {
  assert.equal(createLearnWiring({ controller: null, stateDir: "/x", append: async () => {} }), null);
  assert.equal(createLearnWiring({ controller: fakeController(ELS).ctl, stateDir: undefined, append: async () => {} }), null);
});

test("record -> the skills store holds an app driver skill for the origin (skill file with steps), the ledger saw it, and agents can list it", async () => {
  const { state, ledger, f, w } = setup();
  const s = await w.service.start({ name: "show cloud layer", pane_id: "p1" });
  await w.service.events(s.id, [{ type: "down", x: 50, y: 35, button: "left", clicks: 1 }]);
  await w.service.events(s.id, [{ type: "key_down", key: "x", code: "KeyX", text: "x" }, { type: "key_down", key: "Enter", code: "Enter" }]);
  void f;
  const out = await w.service.stop(s.id);
  assert.equal(out.skill?.title, "World map: show cloud layer");
  const file = path.join(state, "skills", "learned-world-map-show-cloud-layer", "SKILL.md");
  const text = fs.readFileSync(file, "utf8");
  // the real skills loader accepts it (name = directory = frontmatter name)
  const parsed = parseSkillText(text);
  assert.equal(parsed.name, "learned-world-map-show-cloud-layer");
  assert.equal(parsed.frontmatter["learned"], true);
  assert.equal(parsed.frontmatter["spoken_name"], "show cloud layer");
  assert.deepEqual(parsed.frontmatter["app_origins"], ["http://maps.test:8080"]);
  assert.ok(ledger.some((e) => e.kind === "skill_write" && e.payload["skill"] === "learned-world-map-show-cloud-layer" && e.payload["op"] === "create"));
  // E16-S07: an agent working in this app gets it as a driver skill
  const store = new SkillStore({ home: state, append: async () => {} });
  const drivers = driversForApp(await store.list(), "http://maps.test:8080");
  assert.deepEqual(drivers.map((d) => d.name), ["learned-world-map-show-cloud-layer"]);
  assert.equal(driversForApp(await store.list(), "http://other.test").length, 0);
});

test("list, rename (patches through the store), delete (archive) go through the real store; a hand-written skill is not listed", async () => {
  const { state, ledger, f, w } = setup();
  fs.mkdirSync(path.join(state, "skills", "plain"), { recursive: true });
  fs.writeFileSync(path.join(state, "skills", "plain", "SKILL.md"), "---\nname: plain\ndescription: x\n---\nbody\n");
  const s = await w.service.start({ name: "show cloud layer", pane_id: "p1" });
  await w.service.events(s.id, [{ type: "down", x: 50, y: 35, button: "left", clicks: 1 }]);
  await w.service.stop(s.id);
  assert.deepEqual((await w.service.list()).map((x) => x.title), ["World map: show cloud layer"]);
  const info = (await w.service.list())[0]!;
  assert.equal((await w.service.rename(info.id, "turn on clouds")).title, "World map: turn on clouds");
  assert.deepEqual((await w.service.list()).map((x) => x.name), ["turn on clouds"]);
  assert.equal(fs.readFileSync(path.join(state, "skills", info.id, "SKILL.md"), "utf8").includes("show cloud layer"), false);
  assert.ok(ledger.filter((e) => e.kind === "skill_write" && e.payload["op"] === "patch").length >= 3);
  await w.service.remove(info.id);
  assert.deepEqual(await w.service.list(), []);
  assert.ok(ledger.some((e) => e.payload["op"] === "archive"));
  assert.ok(fs.existsSync(path.join(state, "skills", "plain", "SKILL.md")));
  void f;
});

test("owner replay is the owner's own hand (CDP input at the found target); agent replay goes through the pane_act path with the ref", async () => {
  const { f, w } = setup();
  const s = await w.service.start({ name: "open layers", pane_id: "p1" });
  await w.service.events(s.id, [{ type: "down", x: 50, y: 35, button: "left", clicks: 1 }]);
  await w.service.events(s.id, [{ type: "key_down", key: "r", code: "KeyR", text: "r" }, { type: "key_down", key: "Enter", code: "Enter" }]);
  await w.service.stop(s.id);

  const owner = await w.service.replay("open layers", "p1", "owner");
  assert.equal(owner.status, "done", owner.message);
  assert.deepEqual(f.acts, [], "the owner's replay does not go through the agent path");
  const presses = f.cdp.filter((c) => c.method === "Input.dispatchMouseEvent" && c.params["type"] === "mousePressed");
  // the click on Layers, and the click that puts the cursor back in the field before the text goes in
  assert.deepEqual(presses.map((c) => [c.params["x"], c.params["y"]]), [[60, 35], [60, 35]]); // centre of the Layers box (20..100, 20..50)
  assert.ok(f.cdp.some((c) => c.method === "Input.insertText" && c.params["text"] === "r"));
  assert.ok(f.cdp.some((c) => c.method === "Input.dispatchKeyEvent" && c.params["key"] === "Enter"));

  const agent = await w.service.replay("open layers", "p1", "agent");
  assert.equal(agent.status, "done", agent.message);
  const click = f.acts[0] as { kind: string; ref?: string };
  assert.deepEqual([click.kind, click.ref], ["click", "e1"]);
});

test("an agent step the trust mode drafts is reported, not hidden", async () => {
  const { w } = setup();
  const s = await w.service.start({ name: "open layers", pane_id: "p1" });
  await w.service.events(s.id, [{ type: "down", x: 50, y: 35, button: "left", clicks: 1 }]);
  await w.service.stop(s.id);
  const port = learnPanePort({
    list: () => [{ pane_id: "p1", title: "World map" }],
    get: () => ({
      app: "http://maps.test:8080",
      actor: { driver: { snapshot: async () => ({ url: "u", title: "t", viewport: { w: 1, h: 1 }, refs: [] }) }, act: async () => ({ ok: false, result: "drafted", summary: "Apprentice mode drafted this step" }) },
      page: { send: async () => {} },
    }),
  });
  const r = await port.exec("p1", { kind: "click", x: 1, y: 1 }, "agent");
  assert.deepEqual(r, { ok: false, error: "Apprentice mode drafted this step", drafted: true });
});

test("D41: the owner's replay is ledgered as pane_action per step (human actor, skill and step, never the typed text); the agent's is not (the actor ledgers it)", async () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "learn-"));
  const f = fakeController(ELS);
  const owned: Array<Record<string, unknown>> = [];
  const base = f.ctl.get("p1")!;
  const ctl: LearnPaneController = {
    list: f.ctl.list,
    get: (id) => (id === "p1" ? { ...base, actor: { ...base.actor, recordOwnerStep: async (r) => void owned.push(r as never) } } : undefined),
  };
  const w = createLearnWiring({ controller: ctl, stateDir: state, append: async () => {}, settleMs: 0, login: () => "heng" })!;
  const s = await w.service.start({ name: "open layers", pane_id: "p1" });
  await w.service.events(s.id, [{ type: "down", x: 50, y: 35, button: "left", clicks: 1 }]);
  await w.service.events(s.id, [{ type: "key_down", key: "r", code: "KeyR", text: "r" }, { type: "key_down", key: "Enter", code: "Enter" }]);
  await w.service.stop(s.id);

  const r = await w.service.replay("open layers", "p1", "owner");
  assert.equal(r.status, "done", r.message);
  assert.equal(owned.length, 3, "click, type, Enter");
  assert.deepEqual(owned.map((x) => x.kind), ["click", "type", "key"]);
  assert.ok(owned.every((x) => x.actor === "human:heng" && x.ok === true));
  assert.match(String(owned[0]!.summary), /^Replayed World map: open layers \(step 1 of 3\): click Layers/);
  assert.deepEqual(owned[0]!.point, { x: 60, y: 35 });
  assert.equal(owned[1]!.chars, 1);
  assert.equal(JSON.stringify(owned).includes('"r"'), false, "the typed text is never in the ledger record");
  assert.deepEqual(owned[2]!.extra, { via: "learned_skill", skill: "learned-world-map-open-layers", skill_step: 3, skill_steps: 3 });

  owned.length = 0;
  await w.service.replay("open layers", "p1", "agent");
  assert.equal(owned.length, 0, "an agent's steps are ledgered by the pane actor itself");
});

test("D41: a step that did not run is ledgered as failed", async () => {
  const f = fakeController(ELS);
  const owned: Array<Record<string, unknown>> = [];
  const base = f.ctl.get("p1")!;
  const port = learnPanePort({
    list: f.ctl.list,
    get: () => ({ ...base, page: { send: async () => { throw new Error("target closed"); } }, actor: { ...base.actor, recordOwnerStep: async (r) => void owned.push(r as never) } }),
  });
  const res = await port.exec("p1", { kind: "click", x: 5, y: 6, text: "Layers" }, "owner", { skill: "learned-x", title: "World map: x", step: 0, steps: 1 });
  assert.equal(res.ok, false);
  assert.equal(owned[0]!.ok, false);
  assert.equal(owned[0]!.actor, "human:owner");
  assert.match(String(owned[0]!.summary), /did not run \(target closed\)/);
});

test("D41: run_skill reaches the learn service through the pane actor: an agent runs a learned skill by name in ONE act, every step through the actor's own step path", async () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "learn-"));
  const core = fakeCore({ decision: "approve" });
  const real = new PaneController({ api: core.api } as never);
  const open = await real.open({ agentId: "agent-a", sessionId: "s-1", url: "https://shop.example/orders" });
  const paneId = open.pane.pane_id;
  const actor = real.get(paneId)!.actor;
  // a learned skill for the shop app, recorded by hand: click "View order"
  const w = createLearnWiring({
    controller: { list: () => [{ pane_id: paneId, title: "Shop" }], get: (id) => (id === paneId ? (real.get(id) as never) : undefined) },
    stateDir: state,
    append: async () => {},
    settleMs: 0,
  })!;
  assert.ok(nodeLearnHttp(), "the node's learn routes are available to the minion page");
  const view = await actor.driver.snapshot();
  const el = view.refs.find((r) => r.name === "View order")!;
  const c = el.point ?? { x: el.box!.x + el.box!.w / 2, y: el.box!.y + el.box!.h / 2 };
  const s = await w.service.start({ name: "open order", pane_id: paneId });
  await w.service.events(s.id, [{ type: "down", x: c.x, y: c.y, button: "left", clicks: 1 }]);
  await w.service.stop(s.id);

  const before = core.sink.events.filter((e) => e.kind === "pane_action").length;
  const out = await real.act(paneId, "agent-a", { kind: "run_skill", name: "open order" } as never);
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.kind, "run_skill");
  assert.equal(out.steps?.length, 1);
  assert.match(out.summary, /Ran 1 step of Shop: open order/);
  const actions = core.sink.events.filter((e) => e.kind === "pane_action").slice(before);
  assert.ok(actions.length >= 1 && actions.every((e) => e.payload["actor"] === "agent"), "the agent's pane_action ledger rows, with trust mode and approvals on the same path as pane_act");
  assert.ok(core.sink.log.includes("cdp:Input.dispatchMouseEvent:mousePressed"));

  const unknown = await real.act(paneId, "agent-a", { kind: "run_skill", name: "no such skill" } as never);
  assert.equal(unknown.ok, false);
  assert.equal(unknown.error?.code, "E_NOT_FOUND");
});
