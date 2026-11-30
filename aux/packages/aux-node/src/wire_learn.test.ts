// R72 wire_learn: the learn service on a real skills store (temp dir) and a fake pane controller.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { SkillStore, driversForApp, parseSkillText } from "@trellis/skills";
import { createLearnWiring, learnPanePort, type LearnPaneController } from "./wire_learn.ts";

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
