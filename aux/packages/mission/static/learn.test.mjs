// R72 "Watch me" control: only in Apprentice mode; start -> canvas told -> stop saves; list, replay, rename, delete.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { learnVisible, mountLearn, stepsText } from "./learn.mjs";

const flush = () => new Promise((r) => setTimeout(r, 0));
const json = (status, body) => ({ ok: status < 400, status, json: async () => body });

function fixture({ mode = "advisor", pane = { pane_id: "p1", label: "World map" } } = {}) {
  const doc = new FakeDocument();
  const slot = doc.createElement("span");
  doc.body.append(slot);
  const calls = [];
  const told = [];
  const frame = { contentWindow: { postMessage: (m, origin) => told.push({ m, origin }) } };
  const server = { mode, skills: [], nextSteps: 3 };
  const fetch = async (url, init = {}) => {
    const method = init.method || "GET";
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, url, body });
    if (url.endsWith("/mode")) return json(200, { mode: server.mode });
    if (url.endsWith("/learn/skills") && method === "GET") return json(200, { skills: server.skills });
    if (url.endsWith("/learn/start")) {
      if (body.name === "clash") return json(409, { error: { code: "E_CONFLICT", message: "already watching you in this app" } });
      return json(200, { session: { id: "lr-1", name: body.name, steps: 0, secrets: 0 } });
    }
    if (url.endsWith("/learn/lr-1") && method === "GET") return json(200, { session: { id: "lr-1", steps: server.nextSteps, secrets: 1 } });
    if (url.endsWith("/learn/lr-1/stop")) {
      if (body.save === false) return json(200, { session: { state: "discarded" } });
      const skill = { id: "learned-world-map-show-cloud-layer", title: "World map: show cloud layer", name: "show cloud layer", app: { name: "World map", origin: "http://m" }, steps: 3 };
      server.skills = [skill];
      return json(200, { skill });
    }
    if (url.endsWith("/replay")) return json(200, { status: "done", message: "Ran 3 steps of World map: show cloud layer.", steps: [{ note: "" }, { note: '"Layers" was not found, used where it was' }] });
    if (url.endsWith("/rename")) {
      server.skills = server.skills.map((s) => ({ ...s, name: body.name, title: `World map: ${body.name}` }));
      return json(200, { skill: server.skills[0] });
    }
    if (method === "DELETE") {
      server.skills = [];
      return json(200, { ok: true });
    }
    return json(404, { error: { message: "nope" } });
  };
  const handle = mountLearn(doc, slot, { fetch, missionId: () => "m1", getPane: () => (pane ? { ...pane, frame } : null), pollMs: 0, win: { location: { origin: "http://ui" } } });
  return { doc, slot, calls, told, server, handle };
}

const q = (root, sel) => root.querySelector(sel);

test("learn.mjs and learn.css use no HTML sinks and ember tokens, no page background", () => {
  const src = readFileSync(new URL("./learn.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  const css = readFileSync(new URL("./learn.css", import.meta.url), "utf8");
  assert.match(css, /var\(--/);
  assert.equal(/\b(?:html|body)[^{]*\{[^}]*\bbackground/i.test(css), false);
});

test("learnVisible: Apprentice mode (advisor) only", () => {
  assert.equal(learnVisible("advisor"), true);
  assert.equal(learnVisible("operator"), false);
  assert.equal(learnVisible("supervisor"), false);
  assert.equal(learnVisible(""), false);
  assert.equal(stepsText(1), "1 step");
  assert.equal(stepsText(3), "3 steps");
});

test("the control shows in Apprentice mode and is hidden in Operator and Supervisor", async () => {
  for (const [mode, hidden] of [["advisor", false], ["operator", true], ["supervisor", true]]) {
    const f = fixture({ mode });
    await flush();
    assert.equal(f.slot.hidden, hidden, mode);
    f.handle.destroy();
  }
  const f = fixture({ mode: "advisor" });
  await flush();
  assert.equal(f.slot.hidden, false);
  f.server.mode = "operator";
  await f.handle.refresh();
  assert.equal(f.slot.hidden, true, "switching mode hides it");
});

test("Start needs a name; then the canvas is told the session; Stop and save names the skill tied to the app", async () => {
  const f = fixture();
  await flush();
  q(f.slot, ".learn-toggle").click();
  const panel = q(f.slot, ".learn-panel");
  assert.equal(panel.hidden, false);
  assert.equal(q(f.slot, ".learn-app").textContent, "App: World map");

  q(f.slot, ".learn-start-btn").click();
  await flush();
  assert.equal(f.calls.some((c) => c.url.endsWith("/learn/start")), false, "no name, no start");
  assert.match(q(f.slot, ".learn-msg").textContent, /Give the skill a name/);

  q(f.slot, ".learn-name").value = "  show cloud layer ";
  q(f.slot, ".learn-start-btn").click();
  await flush();
  const start = f.calls.find((c) => c.url.endsWith("/learn/start"));
  assert.deepEqual(start.body, { name: "show cloud layer", pane_id: "p1" });
  assert.deepEqual(f.told[0], { m: { type: "trellis-learn", session: "lr-1", on: true }, origin: "http://ui" });
  assert.equal(q(f.slot, ".learn-rec").hidden, false);
  assert.equal(q(f.slot, ".learn-start").hidden, true);
  assert.equal(q(f.slot, ".learn-toggle").textContent, "Watching…");
  assert.match(q(f.slot, ".learn-toggle").className, /learn-live/);
  assert.match(q(f.slot, ".learn-rec-status").textContent, /^Watching: show cloud layer · 0 steps/);

  q(f.slot, ".learn-stop").click();
  await flush();
  await flush();
  assert.deepEqual(f.told.at(-1), { m: { type: "trellis-learn", session: "lr-1", on: false }, origin: "http://ui" });
  assert.match(q(f.slot, ".learn-msg").textContent, /Saved: World map: show cloud layer \(3 steps\)/);
  assert.equal(q(f.slot, ".learn-rec").hidden, true);
  assert.equal(q(f.slot, ".learn-title").textContent, "World map: show cloud layer");
  assert.equal(q(f.slot, ".learn-toggle").textContent, "Watch me");
  // found in the real browser: the new row was drawn while the save was still busy, so Replay stayed disabled
  assert.equal(q(f.slot, ".learn-replay").disabled, false, "Replay is usable right after saving");
});

test("a refused start says why and records nothing; Cancel discards", async () => {
  const f = fixture();
  await flush();
  q(f.slot, ".learn-toggle").click();
  q(f.slot, ".learn-name").value = "clash";
  q(f.slot, ".learn-start-btn").click();
  await flush();
  assert.match(q(f.slot, ".learn-msg").textContent, /Could not start: already watching you/);
  assert.equal(f.told.length, 0);

  q(f.slot, ".learn-name").value = "try";
  q(f.slot, ".learn-start-btn").click();
  await flush();
  q(f.slot, ".learn-cancel").click();
  await flush();
  assert.deepEqual(f.calls.filter((c) => c.url.endsWith("/stop")).map((c) => c.body), [{ save: false }]);
  assert.equal(f.told.at(-1).m.on, false);
  assert.equal(q(f.slot, ".learn-rec").hidden, true);
  assert.match(q(f.slot, ".learn-msg").textContent, /Nothing was saved/);
});

test("leaving Apprentice mode while recording ends the recording without saving", async () => {
  const f = fixture();
  await flush();
  q(f.slot, ".learn-toggle").click();
  q(f.slot, ".learn-name").value = "try";
  q(f.slot, ".learn-start-btn").click();
  await flush();
  f.server.mode = "operator";
  await f.handle.refresh();
  assert.deepEqual(f.calls.filter((c) => c.url.endsWith("/stop")).map((c) => c.body), [{ save: false }]);
  assert.equal(f.slot.hidden, true);
});

test("list rows: Replay runs it in this pane, Rename sends the new name, Delete asks twice", async () => {
  const f = fixture();
  f.server.skills = [{ id: "learned-world-map-show-cloud-layer", title: "World map: show cloud layer", name: "show cloud layer", app: { name: "World map", origin: "http://m" }, steps: 3 }];
  await flush();
  q(f.slot, ".learn-toggle").click();
  await flush();
  assert.equal(q(f.slot, ".learn-title").textContent, "World map: show cloud layer");
  assert.equal(q(f.slot, ".learn-meta").textContent, "3 steps");

  q(f.slot, ".learn-replay").click();
  await flush();
  await flush();
  const replay = f.calls.find((c) => c.url.endsWith("/replay"));
  assert.deepEqual(replay.body, { pane_id: "p1" });
  assert.match(q(f.slot, ".learn-msg").textContent, /Ran 3 steps.*"Layers" was not found, used where it was/);

  q(f.slot, ".learn-rename").click();
  const input = q(f.slot, ".learn-rename-input");
  assert.equal(input.value, "show cloud layer");
  input.value = "clouds on";
  q(f.slot, ".learn-rename-save").click();
  await flush();
  await flush();
  assert.deepEqual(f.calls.find((c) => c.url.endsWith("/rename")).body, { name: "clouds on" });
  assert.equal(q(f.slot, ".learn-title").textContent, "World map: clouds on");

  q(f.slot, ".learn-delete").click();
  assert.equal(q(f.slot, ".learn-delete").textContent, "Really delete?");
  assert.equal(f.calls.some((c) => c.method === "DELETE"), false);
  q(f.slot, ".learn-delete").click();
  await flush();
  await flush();
  assert.equal(f.calls.filter((c) => c.method === "DELETE").length, 1);
  assert.equal(q(f.slot, ".learn-empty").textContent, "Nothing learned yet.");
});

test("no pane in the canvas: Start is disabled and says to open an app", async () => {
  const f = fixture({ pane: null });
  await flush();
  q(f.slot, ".learn-toggle").click();
  assert.equal(q(f.slot, ".learn-start-btn").disabled, true);
  assert.match(q(f.slot, ".learn-app").textContent, /Open an app/);
});
