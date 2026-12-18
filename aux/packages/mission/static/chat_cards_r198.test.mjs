// R198-A1 (card t_0111f6f1): the confirm card of destructive chat words in chat-cards.mjs. It names the target and its run count,
// acts only on a click of its red button (POST <base>/assist/action), and works with the chat model down, as Approve / Deny do.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createChatCards, createPageActions, replyPayload, PAGE_ACTION_FRESH_MS } from "./chat-cards.mjs";
import { jsonResponse as json } from "./test-kit.mjs";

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

// ---------------------------------------------------------------------------------------------------------------------------
// R198-A2 (card t_07b9f6d7): the one dispatcher of page actions. The server's grammar (chat_actions.ts pageActionOf) answers
// {page_action, args}; the page runs it through its own control. The POST answer reaches the panel only as msg_id and say, so the
// action (and a1's confirm card) is read from the msg_id ("act-<id>~p~<b64>", chat_actions.ts replyId).

const b64 = (o) => Buffer.from(JSON.stringify(o), "utf8").toString("base64url");
const pageId = (id, page_action, args = {}) => `act-${id}~p~${b64({ page_action, args })}`;

/** One page control: value, hidden, disabled, clicks, the events it got, and child lookups for a mode row. */
function ctl(props = {}) {
  return {
    hidden: false, disabled: false, value: "", textContent: "", className: "", attrs: {}, listeners: {}, clicks: 0, events: [], q: {},
    ...props,
    getAttribute(k) { return this.attrs[k] ?? null; },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    addEventListener(t, fn) { (this.listeners[t] ??= []).push(fn); },
    click() { this.clicks++; for (const fn of this.listeners.click ?? []) fn({ preventDefault() {} }); },
    dispatchEvent(ev) { this.events.push(ev.type); for (const fn of this.listeners[ev.type] ?? []) fn(ev); return true; },
    querySelector(sel) { return this.q[sel] ?? null; },
  };
}
function actions(map, extra = {}) {
  return createPageActions({ doc: extra.doc ?? {}, find: (sel) => map[sel] ?? null, findAll: (sel) => map[`all:${sel}`] ?? [], sleep: async () => {}, waitMs: 0, ...extra });
}
const machineOptions = () => [
  { value: "", textContent: "Choose a machine" },
  { value: "overlord", textContent: "This main machine (ryzen)" },
  { value: "n-eff", textContent: "effibit01" },
  { value: "n-old", textContent: "oldbox (offline)", disabled: true },
];

test("R198-A2: replyPayload reads a page action or a confirm card from the msg_id, the poll's fields first, nothing from a plain id", () => {
  assert.deepEqual(replyPayload({ msg_id: pageId("p1", "steps", { on: false }) }), { page_action: "steps", args: { on: false } });
  assert.deepEqual(replyPayload({ msg_id: `act-c1~c~${b64({ action_id: "c1", verb: "delete" })}` }), { confirm: { action_id: "c1", verb: "delete" } });
  assert.deepEqual(replyPayload({ msg_id: "x", page_action: "tasks_older", args: {} }), { page_action: "tasks_older", args: {} });
  assert.deepEqual(replyPayload({ msg_id: pageId("é", "memory_search", { query: "café Changi" }) }).args, { query: "café Changi" });
  assert.equal(replyPayload({ msg_id: "act-1" }), null);
  assert.equal(replyPayload({ msg_id: "act-1~p~!!" }), null);
  assert.equal(replyPayload({ msg_id: "agent-1" }), null);
});

test("R198-A2 (a1 live fix): a confirm card carried only in the msg_id of the POST answer draws its red button", () => {
  const { cards } = setup(() => json(200, {}));
  const card = { action_id: "c9", verb: "delete", target: { kind: "mission", id: "m1", name: "Changi" }, runs: 3, confirm_label: "Delete", keep_label: "Keep", danger: true, state: "pending", expires_at: "2026-12-11T10:14:00Z" };
  const [item] = cards.render([{ msg_id: `act-c9~c~${b64(card)}`, role: "agent", text: 'Delete "Changi" and its 3 runs?', at: "2026-12-11T09:59:30Z" }]);
  assert.equal(byClass(item, "assist-confirm-go").length, 1);
  assert.match(text(item), /Changi · 3 runs/);
});

function pageSetup(map, isVerbose = () => true) {
  const doc = fakeDoc();
  let redraws = 0;
  const errorLine = { textContent: "" };
  const talk = { whoAnswered: () => ({ name: "Kheira", raw: "" }), targetForReply: () => null, friendlyText: (t) => t };
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  const cards = createChatCards({
    doc, talk, doFetch: async () => json(200, {}), base: "/mission/api", nowMs: () => NOW, errorLine, isVerbose, isSending: () => false,
    redraw: () => { redraws++; }, redo: () => {}, applyPatch: () => {}, holdLive: () => {}, pollApprovals: async () => {},
    find: (sel) => map[sel] ?? null, findAll: (sel) => map[`all:${sel}`] ?? [], sleep: async () => {}, waitMs: 0, storage,
  });
  return { cards, storage, get redraws() { return redraws; } };
}
const settle = () => new Promise((r) => setImmediate(r));

test("R198-A2: 'hide the steps' runs ONCE through the panel's own Steps button, then says what came of it", async () => {
  const toggle = ctl({ className: "btn assist-verbose-toggle" });
  const t = pageSetup({ ".assist-verbose-toggle": toggle });
  const msg = { msg_id: pageId("p1", "steps", { on: false }), role: "agent", text: "Hiding the steps.", at: "2026-12-11T09:59:50Z" };
  t.cards.render([msg]);
  t.cards.render([msg]);
  await settle();
  assert.equal(toggle.clicks, 1, "the Steps button was pressed once");
  assert.ok(t.redraws >= 1);
  const [item] = t.cards.render([msg]);
  assert.match(text(item), /Steps are off/);
  assert.equal(item.dataset.pageState, "done");
  assert.equal(toggle.clicks, 1, "a redraw never runs it again");
});

test("R198-A2: an old line, or one this tab already ran (a reload), never runs again", async () => {
  const b = ctl();
  const t = pageSetup({ "#tasks-older": b });
  t.cards.render([{ msg_id: pageId("old", "tasks_older"), role: "agent", text: "Showing the older tasks.", at: new Date(NOW - PAGE_ACTION_FRESH_MS - 1000).toISOString() }]);
  t.storage.setItem("kheira.chat.pageActionsRan", JSON.stringify(["act-ran"]));
  t.cards.render([{ msg_id: pageId("ran", "tasks_older"), role: "agent", text: "Showing the older tasks.", at: "2026-12-11T09:59:59Z" }]);
  await settle();
  assert.equal(b.clicks, 0);
});

test("R198-A2 O37: 'open notepad on effibit01' fills the Open app form (machine, app) and presses Open", async () => {
  const sel = ctl({ options: machineOptions() });
  const url = ctl();
  const go = ctl();
  const toggle = ctl({ attrs: { "aria-expanded": "false" } });
  const r = await actions({ ".open-app-btn": toggle, ".open-app-machine": sel, ".open-app-url": url, ".open-app-open": go }).run("open_app", { app: "notepad", machine: "effibit01" });
  assert.equal(r.state, "done", r.said);
  assert.equal(toggle.clicks, 1, "the form was opened");
  assert.equal(sel.value, "n-eff");
  assert.deepEqual(sel.events, ["change"]);
  assert.equal(url.value, "notepad");
  assert.deepEqual(url.events, ["input"]);
  assert.equal(go.clicks, 1);
  assert.match(r.said, /Asked effibit01 to open it/);
});

test("R198-A2 O37: the main machine by its name; an unknown or offline machine never opens; a host to allow waits for the owner's tick", async () => {
  const parts = () => ({ ".open-app-btn": ctl({ attrs: { "aria-expanded": "true" } }), ".open-app-machine": ctl({ options: machineOptions() }), ".open-app-url": ctl(), ".open-app-open": ctl() });
  const main = parts();
  assert.equal((await actions(main).run("open_app", { app: "http://host:3000", machine: "ryzen" })).state, "done");
  assert.equal(main[".open-app-machine"].value, "overlord");
  const nope = parts();
  const r1 = await actions(nope).run("open_app", { app: "notepad", machine: "nosuch" });
  assert.equal(r1.state, "failed");
  assert.match(r1.said, /no machine called "nosuch"/);
  assert.equal(nope[".open-app-open"].clicks, 0);
  const off = parts();
  const r2 = await actions(off).run("open_app", { app: "notepad", machine: "oldbox" });
  assert.match(r2.said, /oldbox is offline/);
  const allow = { ...parts(), ".open-app-allow-text": ctl({ textContent: "Allow host:3000 on effibit01 for this mission?" }) };
  allow[".open-app-open"].disabled = true;
  const r3 = await actions(allow).run("open_app", { app: "http://host:3000", machine: "effibit01" });
  assert.equal(r3.state, "waiting");
  assert.match(r3.said, /Allow host:3000 on effibit01/);
  assert.equal(allow[".open-app-open"].clicks, 0, "the allow box is the owner's own tick");
  const none = { ...parts() };
  const r4 = await actions(none).run("open_app", { app: "notepad" });
  assert.match(r4.said, /Which machine should open notepad\?/);
  const close = ctl({ hidden: true });
  assert.equal((await actions({ ".open-app-close": close }).run("close_app", {})).state, "failed");
  close.hidden = false;
  assert.equal((await actions({ ".open-app-close": close }).run("close_app", {})).state, "done");
  assert.equal(close.clicks, 1);
});

test("V13M: real option texts (effibit01, This main machine (NGOM-RYZEN5800X)), ambiguous match asks, not-found prefills Open app", async () => {
  const realOpts = () => [
    { value: "trellis-overlord-ryzen", textContent: "This main machine (NGOM-RYZEN5800X)" },
    { value: "trellis-m-effibit01", textContent: "effibit01" },
  ];
  const make = (opts = realOpts()) => {
    const toggle = ctl({ attrs: { "aria-expanded": "false" } });
    const sel = ctl({ options: opts });
    const url = ctl();
    const go = ctl();
    return { toggle, sel, url, go, map: { ".open-app-btn": toggle, ".open-app-machine": sel, ".open-app-url": url, ".open-app-open": go } };
  };

  // 1. effibit01 selects trellis-m-effibit01
  const p1 = make();
  const r1 = await actions(p1.map).run("open_app", { app: "https://example.com", machine: "effibit01" });
  assert.equal(r1.state, "done");
  assert.equal(p1.sel.value, "trellis-m-effibit01");
  assert.equal(p1.url.value, "https://example.com");

  // 2. ryzen selects This main machine (NGOM-RYZEN5800X)
  const p2 = make();
  const r2 = await actions(p2.map).run("open_app", { app: "https://example.com", machine: "ryzen" });
  assert.equal(r2.state, "done");
  assert.equal(p2.sel.value, "trellis-overlord-ryzen");

  // 3. ambiguous 'effibit' with two matches asks and prefills url
  const p3 = make([
    { value: "trellis-m-effibit01", textContent: "effibit01" },
    { value: "trellis-m-effibit02", textContent: "effibit02" },
  ]);
  const r3 = await actions(p3.map).run("open_app", { app: "https://example.com", machine: "effibit" });
  assert.equal(r3.state, "failed");
  assert.match(r3.said, /Which machine/);
  assert.equal(p3.url.value, "https://example.com");

  // 4. not found ('effibit01 machine') opens Open app panel prefilled with address
  const p4 = make();
  const r4 = await actions(p4.map).run("open_app", { app: "http://127.0.0.1:3000", machine: "effibit01 machine" });
  assert.equal(r4.state, "failed");
  assert.equal(p4.toggle.clicks, 1);
  assert.equal(p4.url.value, "http://127.0.0.1:3000");
});

test("R198-A2 O36: watch me names the skill and presses Start; stop learning presses Stop only while it records", async () => {
  const panel = ctl({ hidden: true });
  const map = { ".learn-toggle": ctl(), ".learn-panel": panel, ".learn-name": ctl(), ".learn-start-btn": ctl(), ".learn-start": ctl() };
  const r = await actions(map).run("learn_start", { name: "show cloud layer" });
  assert.equal(r.state, "done", r.said);
  assert.equal(map[".learn-toggle"].clicks, 1);
  assert.equal(map[".learn-name"].value, "show cloud layer");
  assert.equal(map[".learn-start-btn"].clicks, 1);
  const off = { ".learn-toggle": ctl(), ".learn-panel": ctl(), ".learn-start-btn": ctl({ disabled: true }), ".learn-msg": ctl({ textContent: "Open an app in the canvas first." }) };
  assert.match((await actions(off).run("learn_start", {})).said, /could not start watching: Open an app/);
  const stop = ctl();
  assert.equal((await actions({ ".learn-stop": stop, ".learn-rec": ctl({ hidden: true }) }).run("learn_stop", {})).state, "failed");
  assert.equal((await actions({ ".learn-stop": stop, ".learn-rec": ctl() }).run("learn_stop", {})).state, "done");
  assert.equal(stop.clicks, 1);
});

test("R198-A2 O34: memory opens on the search", async () => {
  const toggle = ctl({ className: "btn btn-small memory-toggle" });
  const input = ctl();
  const r = await actions({ ".memory-toggle": toggle, ".memory-search": input }).run("memory_search", { query: "Changi" });
  assert.equal(r.state, "done");
  assert.equal(toggle.clicks, 1);
  assert.equal(input.value, "Changi");
  assert.deepEqual(input.events, ["input"]);
  assert.equal((await actions({}).run("memory_search", { query: "x" })).state, "failed");
});

test("R198-A2 O39/O43: terminal filter, machine and a command that waits for Run", async () => {
  const filter = ctl({ value: "all" });
  const machine = ctl({ options: machineOptions() });
  const input = ctl();
  let submitted = 0;
  const form = ctl({ requestSubmit() { submitted++; } });
  const map = { "#term-filter": filter, "#term-machine": machine, ".term-input": input, ".term-form": form, ".term-clear": ctl() };
  assert.equal((await actions(map).run("terminal_filter", { filter: "commands" })).state, "done");
  assert.equal(filter.value, "commands");
  assert.deepEqual(filter.events, ["change"]);
  const r = await actions(map).run("terminal_run", { command: "df -h", machine: "ryzen" });
  assert.equal(r.state, "done", r.said);
  assert.equal(machine.value, "overlord");
  assert.equal(input.value, "df -h");
  assert.equal(submitted, 1);
  assert.match(r.said, /runs only when you press Run/);
  assert.equal((await actions(map).run("terminal_machine", { machine: "nosuch" })).state, "failed");
  assert.equal((await actions(map).run("terminal_clear", {})).state, "done");
  assert.equal(map[".term-clear"].clicks, 1);
});

test("R198-A2: Plan & alerts opens on the asked tab; new chat; clear finished and show older on a machine's page", async () => {
  const drawer = ctl({ hidden: true });
  const tab = ctl();
  const map = { "#ops-drawer": drawer, "#drawer-toggle-btn": ctl(), '.tabs-btn[data-tab="audit"]': tab, "#drawer-close-btn": ctl() };
  assert.equal((await actions(map).run("show", { what: "audit" })).state, "done");
  assert.equal(map["#drawer-toggle-btn"].clicks, 1);
  assert.equal(tab.clicks, 1);
  drawer.hidden = false;
  assert.equal((await actions(map).run("hide_drawer", {})).state, "done");
  assert.equal(map["#drawer-close-btn"].clicks, 1);
  assert.match((await actions({}).run("show", { what: "rules" })).said, /overlord's Operation page/);
  const nc = ctl();
  assert.equal((await actions({ ".assist-new-chat": nc }).run("new_chat", {})).state, "done");
  assert.equal(nc.clicks, 1);
  const clear = ctl({ disabled: true });
  assert.match((await actions({ "#tasks-clear": clear }).run("tasks_clear", {})).said, /no finished tasks/);
  clear.disabled = false;
  assert.equal((await actions({ "#tasks-clear": clear }).run("tasks_clear", {})).state, "done");
  assert.equal(clear.clicks, 1);
  assert.equal((await actions({ "#tasks-older": ctl({ hidden: true }) }).run("tasks_older", {})).state, "failed");
  assert.match((await actions({}).run("tasks_clear", {})).said, /machine's own page/);
});

function modeRow(name, eff, value = "") {
  const sel = ctl({ value });
  return { row: ctl({ q: { ".mode-minion-name": ctl({ textContent: name }), ".mode-minion-eff": ctl({ textContent: eff }), ".mode-minion-select": sel } }), sel };
}

test("R198-A2 O25: per-minion mode toward fewer checks asks first (a card in the chat); toward more checks acts at once", async () => {
  const eff = modeRow("effibit01", "Operator (mission)");
  const map = { ".mode-per-minion": ctl(), "all:.mode-minion-row": [eff.row] };
  const ask = await actions(map).run("minion_mode", { machine: "effibit01", mode: "supervisor" });
  assert.equal(ask.state, "ask");
  assert.match(ask.said, /Let effibit01 run with fewer checks as Supervisor\?/);
  assert.equal(eff.sel.events.length, 0, "nothing changed before the click");
  const r = await ask.run();
  assert.equal(r.state, "done");
  assert.equal(eff.sel.value, "supervisor");
  const more = modeRow("effibit01", "Supervisor (override)", "supervisor");
  const r2 = await actions({ ".mode-per-minion": ctl(), "all:.mode-minion-row": [more.row] }).run("minion_mode", { machine: "effibit01", mode: "advisor" });
  assert.equal(r2.state, "done");
  assert.equal(more.sel.value, "advisor");
  assert.match((await actions({ ".mode-per-minion": ctl(), "all:.mode-minion-row": [] }).run("minion_mode", { machine: "nosuch", mode: "operator" })).said, /no task in this mission/);
  assert.match((await actions({}).run("minion_mode", { machine: "effibit01", mode: "operator" })).said, /set on the overlord/);
});

test("R198-A2 O25: the mode question is drawn in the chat with its button and Keep; only the click sets the mode", async () => {
  const eff = modeRow("effibit01", "Operator (mission)");
  const t = pageSetup({ ".mode-per-minion": ctl(), "all:.mode-minion-row": [eff.row] });
  const msg = { msg_id: pageId("m1", "minion_mode", { machine: "effibit01", mode: "supervisor" }), role: "agent", text: "effibit01 only: Supervisor.", at: "2026-12-11T09:59:58Z" };
  t.cards.render([msg]);
  await settle();
  let [item] = t.cards.render([msg]);
  const go = byClass(item, "assist-page-go")[0];
  assert.ok(go, "the question has its button");
  assert.equal(go.textContent, "Use Supervisor");
  assert.equal(byClass(item, "assist-page-keep").length, 1);
  assert.equal(eff.sel.value, "");
  go.click();
  await settle();
  [item] = t.cards.render([msg]);
  assert.equal(eff.sel.value, "supervisor");
  assert.match(text(item), /now runs as Supervisor/);
});

test("R198-A2 R199: full screen through the browser; see-through says plainly it is not here; a page part may take an action first", async () => {
  let asked = 0;
  const doc = { documentElement: { async requestFullscreen() { asked++; } }, fullscreenElement: null };
  assert.equal((await actions({}, { doc }).run("full_screen", { on: true })).state, "done");
  assert.equal(asked, 1);
  const refused = { documentElement: { async requestFullscreen() { throw new Error("no user activation"); } }, fullscreenElement: null };
  assert.match((await actions({}, { doc: refused }).run("full_screen", { on: true })).said, /Press F11/);
  assert.match((await actions({}).run("see_through", { more: true })).said, /not on this page yet/);
  const shell = new EventTarget();
  shell.addEventListener("kheira:page-action", (ev) => { if (ev.detail.page_action === "see_through") { ev.detail.said = "More see-through: 78%."; ev.preventDefault(); } });
  assert.deepEqual(await actions({}, { doc: shell }).run("see_through", { more: true }), { state: "done", said: "More see-through: 78%." });
  assert.equal((await actions({}).run("no_such_action", {})).state, "failed");
});

// v1.3.2 oa1 (docs/v1.3.2/oa0-open-app-chat.md, Cards: oa1): "open app" in the chat shows the form and fills or presses nothing.
test("oa1: open_app with no app shows the form and presses nothing", async () => {
  const parts = (expanded) => ({ ".open-app-btn": ctl({ attrs: { "aria-expanded": expanded } }), ".open-app-machine": ctl({ options: machineOptions() }), ".open-app-url": ctl(), ".open-app-open": ctl() });
  const shut = parts("false");
  const r = await actions(shut).run("open_app", { app: "" });
  assert.equal(r.state, "done", r.said);
  assert.equal(shut[".open-app-btn"].clicks, 1, "the toggle was pressed once");
  assert.equal(shut[".open-app-open"].clicks, 0, "Open was never pressed");
  assert.deepEqual(shut[".open-app-url"].events, [], "the address was not touched");
  assert.deepEqual(shut[".open-app-machine"].events, [], "the machine was not touched");
  assert.equal(r.said, "The Open app form is open. Type an address and press Open.");
  assert.match(r.said, /Open app form is open/);
  // already open: the toggle is not pressed again (it would close the form)
  const open = parts("true");
  const r2 = await actions(open).run("open_app", { app: "" });
  assert.equal(r2.state, "done", r2.said);
  assert.equal(open[".open-app-btn"].clicks, 0);
  assert.equal(open[".open-app-open"].clicks, 0);
});
