// K15: the chat's page words run on the page's own controls (createPageActions). The other dispatcher cases are in
// chat_cards_r198.test.mjs; the minion page's side of this one is in minion-operate.test.mjs.
import assert from "node:assert/strict";
import { test } from "node:test";
import { FakeDocument } from "../src/kanban/fakedom.ts";
import { pageActionReply } from "../src/assist/chat_actions.ts";
import { createPageActions, replyPayload } from "./chat-cards.mjs";
import { mountLearn } from "./learn.mjs";
import { jsonResponse as json, tick as flush } from "./test-kit.mjs";

test("chat: 'show my skills' opens the learned skills list on both pages without starting a recording", async () => {
  const doc = new FakeDocument();
  const slot = doc.createElement("span");
  doc.body.append(slot);
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push(`${init.method || "GET"} ${url}`);
    if (url.endsWith("/mode")) return json(200, { mode: "operator" });
    if (url.endsWith("/learn/skills")) return json(200, { skills: [{ id: "s1", title: "God's Eye View: clouds", name: "clouds", app: { name: "God's Eye View" }, steps: 2 }] });
    return json(404, { error: { message: "nope" } });
  };
  // an app is on the canvas: a press of the Watch/Learn button would start recording
  const handle = mountLearn(doc, slot, { fetch, missionId: () => "m1", getPane: () => ({ pane_id: "p1" }), pollMs: 0 });
  await flush();
  const msg = replyPayload({ msg_id: pageActionReply("show my skills", () => "n1").msg_id });
  const actions = createPageActions({ doc, find: (sel) => doc.body.querySelector(sel), sleep: async () => {} });
  const r = await actions.run(msg.page_action, msg.args);
  assert.deepEqual(r, { state: "done", said: "1 learned skill to review: 1 in God's Eye View. The list is open." });
  assert.equal(doc.body.querySelector(".learn-panel").hidden, false);
  assert.equal(doc.body.querySelectorAll(".learn-item").length, 1);
  assert.deepEqual(calls.filter((c) => c.startsWith("POST")), [], "nothing started");
  handle.destroy();
});

test("K15: 'start learning' still starts a watch after the list was opened", async () => {
  const doc = new FakeDocument();
  const slot = doc.createElement("span");
  doc.body.append(slot);
  const posts = [];
  const fetch = async (url, init = {}) => {
    if (init.method === "POST") posts.push(url);
    if (url.endsWith("/mode")) return json(200, { mode: "advisor" });
    if (url.endsWith("/learn/skills")) return json(200, { skills: [] });
    if (url.endsWith("/learn/start")) return json(200, { session: { id: "lr-1", name: "", steps: 0, secrets: 0 } });
    return json(404, { error: { message: "nope" } });
  };
  const handle = mountLearn(doc, slot, { fetch, missionId: () => "m1", getPane: () => ({ pane_id: "p1" }), pollMs: 0 });
  await flush();
  const actions = createPageActions({ doc, find: (sel) => doc.body.querySelector(sel), sleep: async () => {} });
  await actions.run("learn_list");
  assert.deepEqual(posts, []);
  assert.equal((await actions.run("learn_start")).state, "done");
  await flush();
  assert.ok(posts.some((u) => u.endsWith("/learn/start")), "the watch started");
  handle.destroy();
});

test("K15: a page with no Watch/Learn panel says so", async () => {
  const r = await createPageActions({ doc: {}, find: () => null }).run("learn_list");
  assert.equal(r.state, "failed");
  assert.match(r.said, /not on this page/);
});
