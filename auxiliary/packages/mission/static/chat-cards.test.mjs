// K15: the chat's page words run on the page's own controls (createPageActions). The other dispatcher cases are in
// chat_cards_r198.test.mjs; the minion page's side of this one is in minion-operate.test.mjs.
import assert from "node:assert/strict";
import { test } from "node:test";
import http from "node:http";
import { FakeDocument } from "../src/kanban/fakedom.ts";
import { pageActionReply } from "../src/assist/chat_actions.ts";
import { handleLearnReviewHttp } from "../src/assist/learn_review.ts";
import { createSourceReviews } from "../src/assist/source_chat.ts";
import { mountAssist } from "./assist-panel.mjs";
import { createChatCards, createPageActions, replyPayload } from "./chat-cards.mjs";
import { mountLearn } from "./learn.mjs";
import { mountMinionOperate } from "./minion-operate.mjs";
import { mountOperate } from "./operate.mjs";
import { jsonResponse as json, makeDoc, makeFakeFetch, makeMemoryStorage, makeOperateDom, tick as flush, waitFor } from "./test-kit.mjs";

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

// ---- K21: the Keep / Drop / Save review card in the chat ------------------------------------------------------------------------
// The card of "use source code" is drawn ONCE here (createChatCards), under the answer that names it, on every chat that uses
// assist-panel.mjs (the overlord page and the minion page). The routes are the real ones: createSourceReviews (the card's data and
// rules) behind handleLearnReviewHttp, on a real socket.

const T_OWNER = "2026-12-15T10:00:00.000Z";
const T_REVIEW = "2026-12-15T10:00:05.000Z";
const T_ANSWER = "2026-12-15T10:00:06.000Z";
// the answer source_chat.ts gives after reviews.begin
const ANSWER =
  "I read the code of God's Eye View and tested each skill on the running app. From the code: 1 skill works, 1 could not be tried. The list is on the card below: Keep or Drop each one, rename if you like, then press Save. Saved skills go to this machine first, then to your other machines.";
const CHAT = [
  { msg_id: "c0", role: "owner", text: "use source code ./geo", at: T_OWNER },
  { msg_id: "c1", role: "agent", text: ANSWER, at: T_ANSWER },
];
const DRAFT = {
  app: { name: "God's Eye View", origin: "https://geo.test" },
  machine: "Test Rig",
  rows: [
    { id: "s-clouds", kind: "command", title: "Show clouds", outcome: "works", words: "the cloud layer came on", keep: true, change: "new", data: {}, evidence: { fields: [] } },
    { id: "s-ships", kind: "command", title: "Track ships", outcome: "unchecked", words: "it needs a ship id", keep: true, change: "new", data: {}, evidence: { fields: [] } },
  ],
  skipped: [],
  vocab: [],
  review: { id: "ops-1", ops: [{ id: "flights", title: "Flights list", takes: [], calls: 1, verify: { state: "failed", detail: "the app answered 500" }, choice: null }] },
};

/** A real route server: the review routes, the chat history, and 404 for the rest. doFetch takes the page's relative URLs. */
async function reviewServer() {
  const saves = [];
  const reviews = createSourceReviews({
    now: () => Date.parse(T_REVIEW),
    newId: () => "sr1",
    save: async (_draft, _make, picked) => (saves.push(picked), { saved: picked.keep, updated: [], unchanged: [], ops: 0, message: "Saved Show clouds." }),
  });
  reviews.begin(DRAFT, { session_id: "minion-page", pane_id: "p1", make: {} });
  const server = http.createServer((req, res) => {
    void handleLearnReviewHttp(reviews, req, res).then((done) => {
      if (done) return;
      res.writeHead(req.url.startsWith("/mission/api/assist?") ? 200 : 404, { "Content-Type": "application/json" });
      res.end(JSON.stringify(req.url.startsWith("/mission/api/assist?") ? { messages: CHAT, session_id: "s1" } : { error: { code: "E_NOT_FOUND", message: "not found" } }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const calls = [];
  const doFetch = (url, init = {}) => {
    calls.push({ method: init.method ?? "GET", url, body: init.body ? JSON.parse(init.body) : undefined });
    return fetch(`http://127.0.0.1:${server.address().port}${url}`, init);
  };
  return { doFetch, calls, saves, posts: () => calls.filter((c) => c.method === "POST").map((c) => c.body), close: () => new Promise((r) => server.close(r)) };
}

function mountCards(doFetch) {
  const doc = new FakeDocument();
  const log = doc.createElement("div");
  doc.body.append(log);
  const errorLine = { textContent: "" };
  const talk = { whoAnswered: () => ({ name: "Kheira", raw: "" }), targetForReply: () => null, friendlyText: (t) => t };
  const draw = () => log.replaceChildren(...cards.render(CHAT));
  const cards = createChatCards({
    doc, talk, doFetch, base: "/mission/api", nowMs: () => Date.parse(T_ANSWER), errorLine, isVerbose: () => false, isSending: () => false,
    redraw: draw, redo() {}, applyPatch() {}, holdLive() {}, pollApprovals: async () => {}, storage: null,
  });
  draw();
  return { log, errorLine, card: () => log.querySelector(".assist-msg-review") };
}

const rowsOf = (card) =>
  card.querySelectorAll(".assist-review-op").map((li) => [li.querySelector(".assist-review-title").textContent, li.querySelector(".assist-review-result").textContent]);

test("K21: the review card is one chat entry right under the answer: app name, a row per op with its result, Keep / Drop / Rename, Save and Close", async () => {
  const s = await reviewServer();
  try {
    const v = mountCards(s.doFetch);
    await waitFor(() => v.card(), "the card is drawn");
    const entries = v.log.querySelectorAll(".assist-msg");
    assert.equal(entries.length, 3, "owner line, answer, card");
    assert.ok(entries[2].classList.contains("assist-msg-review"), "the card sits under the answer");
    const card = v.card();
    assert.equal(card.querySelector(".assist-review-app").textContent, "God's Eye View");
    assert.deepEqual(rowsOf(card), [
      ["Show clouds", "worked"],
      ["Track ships", "not tried"],
      ["Flights list", "did not work: the app answered 500"],
    ]);
    for (const li of card.querySelectorAll(".assist-review-op")) {
      assert.deepEqual(li.querySelectorAll("button").map((b) => b.textContent), ["Keep", "Drop", "Rename"]);
    }
    assert.deepEqual(card.querySelector(".assist-review-footer").querySelectorAll("button").map((b) => b.textContent), ["Save", "Close"]);
    assert.deepEqual(s.calls.map((c) => `${c.method} ${c.url}`), ["GET /mission/api/assist/learn-reviews"], "read once for the answer");
  } finally {
    await s.close();
  }
});

test("K21: Keep, Drop, Rename and Save send the right POST and the card follows; Keep on a failed data read is refused with the sentence", async () => {
  const s = await reviewServer();
  try {
    const v = mountCards(s.doFetch);
    await waitFor(() => v.card(), "the card is drawn");
    const op = (title) => v.card().querySelectorAll(".assist-review-op").find((li) => li.querySelector(".assist-review-title").textContent === title);
    const press = async (li, cls) => {
      const n = s.calls.length;
      li.querySelector(`.${cls}`).click();
      await waitFor(() => s.calls.length >= n + 2 && !v.card().querySelectorAll("button").some((b) => b.disabled), `${cls} answered`);
    };

    await press(op("Track ships"), "assist-review-keep");
    assert.deepEqual(s.posts().at(-1), { review_id: "sr1", action: "keep", op_id: "s-ships" });
    assert.ok(op("Track ships").classList.contains("is-kept"));

    await press(op("Track ships"), "assist-review-drop");
    assert.deepEqual(s.posts().at(-1), { review_id: "sr1", action: "drop", op_id: "s-ships" });
    assert.ok(op("Track ships").classList.contains("is-dropped"));

    await press(op("Flights list"), "assist-review-keep");
    assert.deepEqual(s.posts().at(-1), { review_id: "sr1", action: "keep", op_id: "op:flights" });
    assert.equal(v.errorLine.textContent, "That data read did not work when I tried it, so I will not save it. Drop it instead.");
    assert.ok(op("Flights list").classList.contains("is-dropped"), "still dropped");

    op("Show clouds").querySelector(".assist-review-rename").click();
    const input = op("Show clouds").querySelector(".assist-review-name");
    assert.equal(input.value, "Show clouds", "the box starts with the name");
    input.value = "Cloud layer on";
    input.dispatch("input");
    const n = s.calls.length;
    op("Show clouds").querySelector(".assist-review-rename-form").dispatch("submit");
    await waitFor(() => s.calls.length >= n + 2 && op("Cloud layer on"), "renamed");
    assert.deepEqual(s.posts().at(-1), { review_id: "sr1", action: "rename", op_id: "s-clouds", name: "Cloud layer on" });
    assert.equal(op("Cloud layer on").querySelector(".assist-review-name"), null, "the box closes");

    const m = s.calls.length;
    v.card().querySelector(".assist-review-save").click();
    await waitFor(() => s.calls.length >= m + 2 && v.card().dataset.review === "saved", "saved");
    assert.deepEqual(s.posts().at(-1), { review_id: "sr1", action: "save" });
    assert.deepEqual(s.saves.map((p) => p.keep), [["s-clouds"]]);
    assert.deepEqual(s.saves[0].names, { "s-clouds": "Cloud layer on" });
  } finally {
    await s.close();
  }
});

test("K21: a saved or closed review shows its result line and no buttons", async () => {
  const s = await reviewServer();
  try {
    await s.doFetch("/mission/api/assist/learn-review", { method: "POST", body: JSON.stringify({ review_id: "sr1", action: "save" }) });
    const v = mountCards(s.doFetch);
    await waitFor(() => v.card(), "the card is drawn");
    assert.equal(v.card().querySelectorAll("button").length, 0);
    assert.equal(v.card().querySelectorAll(".assist-review-op").length, 0);
    assert.match(v.card().querySelector(".assist-review-done").textContent, /^Saved 1 skill for God's Eye View\. Saved Show clouds\./);
  } finally {
    await s.close();
  }
});

test("K21: a chat with no review answer reads nothing; a page without the route says the card did not load", async () => {
  const s = await reviewServer();
  try {
    const doc = new FakeDocument();
    const errorLine = { textContent: "" };
    const deps = { doc, talk: { whoAnswered: () => ({ name: "Kheira", raw: "" }), friendlyText: (t) => t }, base: "/mission/api", nowMs: () => 0, errorLine, isVerbose: () => false, isSending: () => false, redraw() {}, storage: null };
    createChatCards({ ...deps, doFetch: s.doFetch }).render([{ msg_id: "a", role: "agent", text: "Hello.", at: T_ANSWER }]);
    await flush();
    assert.deepEqual(s.calls, [], "an ordinary chat sends nothing");
    createChatCards({ ...deps, doFetch: async () => json(404, { error: { code: "E_NOT_FOUND", message: "not found" } }) }).render(CHAT);
    await waitFor(() => errorLine.textContent !== "");
    assert.equal(errorLine.textContent, "The Keep or Drop card did not load: not found.");
  } finally {
    await s.close();
  }
});

test("K21 overlord page: the review card shows in Agent Chat under the answer and Keep works", async () => {
  const s = await reviewServer();
  const { fetch: stub } = makeFakeFetch({
    "GET /ops/stop": () => ({ status: 200, body: { stopped: false } }),
    "GET /mission/api/approvals": () => ({ status: 200, body: { approvals: [] } }),
    "GET /mission/api/missions": () => ({ status: 200, body: { login: "owner@example.test", missions: [{ mission_id: "m-1", objective: "Map work", state: "running" }] } }),
    "GET /mission/api/missions/m-1/kanban": () => ({ status: 200, body: { mission_id: "m-1", columns: {} } }),
  });
  const pageFetch = (url, init) => (/^\/mission\/api\/assist(\?|\/learn-review)/.test(url) ? s.doFetch(url, init) : stub(url, init));
  const doc = makeOperateDom();
  const op = mountOperate(doc, {
    fetch: pageFetch, EventSource: null, sessionStorage: makeMemoryStorage(), location: { search: "", hash: "" }, statePollMs: 0,
    mountKanban: () => ({ close() {} }), mountStop: () => ({ close() {} }), mountStageBar: () => ({ close() {} }), mountTerminal: () => ({ close() {} }), mountFlowNav: () => {},
    mountAssist,
  });
  try {
    await op.ready;
    await waitFor(() => doc.body.querySelector(".assist-msg-review"), "the card is drawn on the overlord page");
    const card = doc.body.querySelector(".assist-msg-review");
    assert.deepEqual(rowsOf(card).map((r) => r[1]), ["worked", "not tried", "did not work: the app answered 500"]);
    card.querySelectorAll(".assist-review-keep")[1].click();
    await waitFor(() => s.posts().length === 1);
    // this page's chat fetch adds the canvas context to every /assist POST (operate-panes.mjs assistFetch); the route ignores it
    assert.deepEqual(s.posts().map(({ review_id, action, op_id }) => ({ review_id, action, op_id })), [{ review_id: "sr1", action: "keep", op_id: "s-ships" }]);
    await waitFor(() => doc.body.querySelectorAll(".is-kept").length === 2, "Track ships is kept");
  } finally {
    op.close?.();
    await s.close();
  }
});

test("K21 minion page: the review card shows in Agent Chat under the answer and Keep works", async () => {
  const s = await reviewServer();
  const doc = makeDoc();
  const slot = doc.createElement("div");
  slot.id = "assist-slot";
  doc.body.append(slot);
  const pageFetch = (url, init) => (/^\/mission\/api\/assist(\?|\/learn-review)/.test(url) ? s.doFetch(url, init) : Promise.resolve(json(404, {})));
  const page = mountMinionOperate({ doc, fetch: pageFetch, navigate: () => {}, pollMs: 0, mountAssist });
  try {
    await page.ready;
    await waitFor(() => slot.querySelector(".assist-msg-review"), "the card is drawn on the minion page");
    const card = slot.querySelector(".assist-msg-review");
    assert.equal(card.querySelector(".assist-review-app").textContent, "God's Eye View");
    card.querySelectorAll(".assist-review-keep")[1].click();
    await waitFor(() => s.posts().length === 1);
    assert.deepEqual(s.posts(), [{ review_id: "sr1", action: "keep", op_id: "s-ships" }]);
  } finally {
    page.close();
    await s.close();
  }
});
