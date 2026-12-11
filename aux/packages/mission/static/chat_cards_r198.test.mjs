// R198-A1 (card t_0111f6f1): the confirm card of destructive chat words in chat-cards.mjs. It names the target and its run count,
// acts only on a click of its red button (POST <base>/assist/action), and works with the chat model down, as Approve / Deny do.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createChatCards } from "./chat-cards.mjs";

/** A tiny DOM: enough for createChatCards (elements, classes, attributes, children, click listeners). */
function fakeDoc() {
  const make = (tag) => {
    const el = {
      tagName: tag.toUpperCase(),
      className: "",
      textContent: "",
      children: [],
      dataset: {},
      attrs: {},
      listeners: {},
      hidden: false,
      disabled: false,
      type: "",
      get classList() {
        const self = this;
        return {
          add: (...c) => { self.className = [...new Set([...self.className.split(" ").filter(Boolean), ...c])].join(" "); },
          contains: (c) => self.className.split(" ").includes(c),
        };
      },
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return this.attrs[k] ?? null; },
      append(...kids) { for (const k of kids) this.children.push(typeof k === "string" ? { textContent: k, children: [] } : k); },
      addEventListener(ev, fn) { (this.listeners[ev] ??= []).push(fn); },
      click() { for (const fn of this.listeners.click ?? []) fn({ preventDefault() {} }); },
      focus() {},
    };
    return el;
  };
  return { createElement: make };
}

function all(el, out = []) {
  out.push(el);
  for (const k of el.children ?? []) all(k, out);
  return out;
}
const byClass = (root, c) => all(root).filter((e) => typeof e.className === "string" && e.className.split(" ").includes(c));
const text = (root) => all(root).map((e) => (e.children?.length ? "" : e.textContent)).join(" ");

const NOW = Date.parse("2026-12-11T10:00:00Z");

function setup(answer) {
  const doc = fakeDoc();
  const calls = [];
  let redraws = 0;
  let polls = 0;
  const errorLine = { textContent: "" };
  const doFetch = async (url, init = {}) => {
    calls.push({ url, method: init.method ?? "GET", body: init.body ? JSON.parse(init.body) : undefined });
    return answer(url, init);
  };
  const talk = { whoAnswered: () => ({ name: "Kheira", raw: "" }), targetForReply: () => null, friendlyText: (t) => t };
  const cards = createChatCards({
    doc, talk, doFetch, base: "/mission/api", nowMs: () => NOW, errorLine, isVerbose: () => true, isSending: () => false,
    redraw: () => { redraws++; }, redo: () => {}, applyPatch: () => {}, holdLive: () => {}, pollApprovals: async () => { polls++; },
  });
  return { cards, calls, errorLine, get redraws() { return redraws; }, get polls() { return polls; } };
}

const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

function deleteCard(state = "pending", extra = {}) {
  return {
    msg_id: "act-a1",
    role: "agent",
    text: 'Delete "Changi" and its 3 runs? This cannot be undone.',
    at: "2026-12-11T09:59:00Z",
    confirm: {
      action_id: "a1", verb: "delete", target: { kind: "mission", id: "m-changi", name: "Changi" }, runs: 3,
      confirm_label: "Delete", danger: true, state, expires_at: "2026-12-11T10:14:00Z", ...extra,
    },
  };
}

test("R198-A1: the card names the target and run count and shows a red Delete button and Keep; drawing it calls nothing", () => {
  const s = setup(() => json(500, {}));
  const [item] = s.cards.render([deleteCard()]);
  assert.ok(item.className.includes("assist-msg-confirm"));
  assert.equal(item.dataset.confirm, "pending");
  assert.match(text(item), /Delete "Changi" and its 3 runs\?/);
  assert.match(text(byClass(item, "assist-confirm-target")[0]), /Changi · 3 runs/);
  const go = byClass(item, "assist-confirm-go")[0];
  assert.ok(go, "red button");
  assert.ok(go.className.split(" ").includes("danger"), "drawn red (ember .btn.danger)");
  assert.equal(go.textContent, "Delete");
  assert.equal(go.getAttribute("aria-label"), "Delete Changi");
  const keep = byClass(item, "assist-confirm-keep")[0];
  assert.equal(keep.textContent, "Keep");
  assert.deepEqual(s.calls, [], "nothing is sent until a click");
});

test("R198-A1: only the red button click acts: one POST /assist/action confirm, then the card shows the outcome", async () => {
  const s = setup((url) => (url === "/mission/api/assist/action" ? json(200, { action_id: "a1", state: "done", said: 'Deleted "Changi" and its 3 runs.' }) : json(404, {})));
  const msg = deleteCard();
  const [item] = s.cards.render([msg]);
  byClass(item, "assist-confirm-go")[0].click();
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(s.calls, [{ url: "/mission/api/assist/action", method: "POST", body: { action_id: "a1", decision: "confirm" } }]);
  assert.equal(msg.confirm.state, "done");
  assert.ok(s.redraws >= 1);
  assert.equal(s.polls, 1, "the chat reads the server's wording after the decision");
  const [after] = s.cards.render([msg]);
  assert.equal(byClass(after, "assist-confirm-go").length, 0, "a decided card has no buttons");
  assert.match(text(after), /Deleted "Changi" and its 3 runs\./);
});

test("R198-A1: Keep sends keep and nothing else", async () => {
  const s = setup(() => json(200, { action_id: "a1", state: "kept", said: "Kept. Nothing was changed." }));
  const msg = deleteCard();
  const [item] = s.cards.render([msg]);
  byClass(item, "assist-confirm-keep")[0].click();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(s.calls.map((c) => c.body), [{ action_id: "a1", decision: "keep" }]);
  assert.equal(msg.confirm.state, "kept");
});

test("R198-A1: a card past its time, or one the server closed, has no buttons", () => {
  const s = setup(() => json(500, {}));
  const late = deleteCard("pending", { expires_at: "2026-12-11T09:00:00Z" });
  assert.equal(byClass(s.cards.render([late])[0], "assist-confirm-go").length, 0);
  for (const st of ["done", "kept", "failed", "expired", "replaced"]) {
    assert.equal(byClass(s.cards.render([deleteCard(st, { said: "x" })])[0], "assist-confirm-go").length, 0, st);
  }
});

test("R198-A1: a page with no action route says so in plain words", async () => {
  const s = setup(() => json(404, {}));
  const msg = deleteCard();
  byClass(s.cards.render([msg])[0], "assist-confirm-go")[0].click();
  await new Promise((r) => setTimeout(r, 0));
  assert.match(s.errorLine.textContent, /Overlord chat/);
  assert.equal(msg.confirm.state, "pending");
});

test("R198-A1 model down: Approve on an approval and the card's red button both work while POST /assist answers 503", async () => {
  const s = setup((url) => {
    if (url === "/mission/api/assist") return json(503, { error: { code: "E_UNAVAILABLE", message: "set up a model on the Welcome page first" } });
    if (url.startsWith("/canvas/approvals/")) return json(404, {});
    if (url === "/mission/api/assist/approval") return json(200, { state: "approved", decided_at: "2026-12-11T10:00:00Z", decided_by: "alice" });
    if (url === "/mission/api/assist/action") return json(200, { action_id: "a1", state: "done", said: 'Deleted "Changi" and its 3 runs.' });
    return json(404, {});
  });
  const approval = { msg_id: "ap-r1", role: "agent", text: "I need your approval to do this: click Send.", at: "2026-12-11T09:58:00Z", approval: { request_id: "r1", state: "pending", label: "Click Send", summary: "click Send", kind: "click" } };
  const card = deleteCard();
  const [a, c] = s.cards.render([approval, card]);
  byClass(a, "assist-approve")[0].click();
  byClass(c, "assist-confirm-go")[0].click();
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  assert.equal(approval.approval.state, "approved");
  assert.equal(card.confirm.state, "done");
  assert.ok(!s.calls.some((x) => x.url === "/mission/api/assist"), "neither needed the model's route");
});
