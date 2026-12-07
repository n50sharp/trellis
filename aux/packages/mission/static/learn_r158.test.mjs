// R158: the Watch/Learn panel's "Planner lessons" section. Shown when GET /mission/api/planner/lessons answers (the machine that plans),
// hidden when it fails (404 elsewhere). Each lesson in plain words with Delete (asks "Really delete?" first) and, for a words lesson not
// yet accepted, "This was done". FakeDocument, fake fetch; the lessons are the Changi runs'.
import assert from "node:assert/strict";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { mountLearn } from "./learn.mjs";

const flush = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => {
  for (let i = 0; i < 8; i++) await flush();
};
const json = (status, body) => ({ ok: status < 400, status, json: async () => body });
const APP = "http://127.0.0.1:42003";

const lessons = () => [
  {
    id: "way1",
    kind: "way",
    text: 'for "Singapore Changi Airport and its runways are in view on the map" use the app command "Show in gods eye view": it worked 1 time',
  },
  {
    id: "words1",
    kind: "words",
    text: 'the app did not show "ON" for "Live flights show over the map view" (refused 1 time); it showed: switch "Live Flights: FALLBACK"; text "76 aircraft"',
  },
];

function fixture({ planner = { apps: [{ app: APP, app_name: "God's Eye View", lessons: lessons(), dropped: [] }] } } = {}) {
  const doc = new FakeDocument();
  const slot = doc.createElement("span");
  doc.body.append(slot);
  const calls = [];
  const server = { planner };
  const fetch = async (url, init = {}) => {
    const method = init.method || "GET";
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, url, body });
    if (url.endsWith("/mode")) return json(200, { mode: "advisor" });
    if (url.endsWith("/learn/skills") && method === "GET") return json(200, { skills: [], ops: [] });
    if (url.endsWith("/assist/learn-reviews")) return json(200, { messages: [] });
    if (url.includes("/learn/api/status")) return json(200, { learning: false, sessions: [] });
    if (url === "/mission/api/planner/lessons" && method === "GET") {
      if (!server.planner) return json(404, { error: { code: "E_NOT_FOUND", message: "This machine does not plan missions." } });
      return json(200, server.planner);
    }
    if (url === "/mission/api/planner/lessons/delete" && method === "POST") {
      for (const a of server.planner.apps) a.lessons = a.lessons.filter((l) => l.id !== body.id);
      return json(200, { deleted: body.id, message: "Lesson deleted. The planner will not use it again." });
    }
    if (url === "/mission/api/planner/lessons/accept" && method === "POST") {
      for (const a of server.planner.apps) for (const l of a.lessons) if (l.id === body.id) l.accepted = "owner";
      return json(200, { accepted: body.id, message: "Noted: the next check of a step like this accepts what the app showed." });
    }
    return json(404, { error: { message: "nope" } });
  };
  const handle = mountLearn(doc, slot, { fetch, missionId: () => "m1", getPane: () => ({ pane_id: "p1", label: "God's Eye View" }), pollMs: 0, win: { location: { origin: "http://ui" } } });
  return { doc, slot, calls, server, handle };
}

const q = (root, sel) => root.querySelector(sel);
const qa = (root, sel) => root.querySelectorAll(sel);
const item = (slot, id) => qa(slot, ".learn-plan-item").find((li) => li.dataset.lesson === id);

test("R158: the Planner lessons section is hidden on a machine that does not plan (the lessons route answers 404)", async () => {
  const f = fixture({ planner: null });
  await settle();
  assert.ok(f.calls.some((c) => c.url === "/mission/api/planner/lessons"), "it asked after the skills list");
  assert.equal(q(f.slot, ".learn-plan-head").hidden, true);
  assert.equal(q(f.slot, ".learn-plan-note").hidden, true);
  assert.equal(q(f.slot, ".learn-plan-list").hidden, true);
  assert.equal(qa(f.slot, ".learn-plan-item").length, 0);
  f.handle.destroy();
});

test("R158: the planner's lessons show per app, in plain words, with Delete and 'This was done' only on a words lesson", async () => {
  const f = fixture();
  await settle();
  const head = q(f.slot, ".learn-plan-head");
  assert.equal(head.hidden, false);
  assert.equal(head.textContent, "Planner lessons");
  assert.equal(q(f.slot, ".learn-plan-list").hidden, false);
  const app = q(f.slot, ".learn-plan-app");
  assert.equal(app.dataset.app, APP);
  assert.equal(q(app, ".learn-plan-app-name").textContent, "God's Eye View");
  const items = qa(f.slot, ".learn-plan-item");
  assert.deepEqual(items.map((li) => li.dataset.lesson), ["way1", "words1"]);
  assert.equal(q(items[0], ".learn-plan-text").textContent, lessons()[0].text);
  assert.equal(q(items[1], ".learn-plan-text").textContent, lessons()[1].text);
  assert.equal(q(items[0], ".learn-plan-accept"), null, "a way lesson cannot be accepted");
  assert.equal(q(items[1], ".learn-plan-accept").textContent, "This was done");
  for (const li of items) assert.equal(q(li, ".learn-plan-delete").textContent, "Delete");
  f.handle.destroy();
});

test("R158: Delete asks once more ('Really delete?'), then posts the lesson's app and id and the list is read again", async () => {
  const f = fixture();
  await settle();
  q(item(f.slot, "way1"), ".learn-plan-delete").click();
  await settle();
  assert.ok(!f.calls.some((c) => c.url.endsWith("/planner/lessons/delete")), "nothing posted on the first click");
  const sure = q(item(f.slot, "way1"), ".learn-plan-delete");
  assert.equal(sure.textContent, "Really delete?");
  assert.ok(sure.classList.contains("btn-danger"));
  assert.equal(q(item(f.slot, "words1"), ".learn-plan-delete").textContent, "Delete", "only the clicked lesson asks");
  sure.click();
  await settle();
  const post = f.calls.find((c) => c.url === "/mission/api/planner/lessons/delete");
  assert.ok(post, JSON.stringify(f.calls.map((c) => c.url)));
  assert.equal(post.method, "POST");
  assert.deepEqual(post.body, { app: APP, id: "way1" });
  assert.equal(item(f.slot, "way1"), undefined, "gone after the list is read again");
  assert.ok(item(f.slot, "words1"));
  assert.equal(q(f.slot, ".learn-msg").textContent, "Lesson deleted. The planner will not use it again.");
  f.handle.destroy();
});

test("R158: 'This was done' posts accept for the words lesson; then it has no such button", async () => {
  const f = fixture();
  await settle();
  q(item(f.slot, "words1"), ".learn-plan-accept").click();
  await settle();
  const post = f.calls.find((c) => c.url === "/mission/api/planner/lessons/accept");
  assert.ok(post);
  assert.equal(post.method, "POST");
  assert.deepEqual(post.body, { app: APP, id: "words1" });
  assert.equal(q(item(f.slot, "words1"), ".learn-plan-accept"), null);
  assert.match(q(f.slot, ".learn-msg").textContent, /^Noted/);
  f.handle.destroy();
});

test("R158: a planning machine with nothing learned yet says so", async () => {
  const f = fixture({ planner: { apps: [] } });
  await settle();
  assert.equal(q(f.slot, ".learn-plan-head").hidden, false);
  assert.match(q(f.slot, ".learn-plan-list").textContent, /^Nothing learned yet/);
  f.handle.destroy();
});
