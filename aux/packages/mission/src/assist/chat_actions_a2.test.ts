// R198-A2 (card t_07b9f6d7; docs/ux/v112/r198-spec.md section 3 card A, second half): the chat words for everything else the
// buttons did. One case per sentence of the audit's MOVE INTO CHAT rows (r198-button-audit.md, inventory in
// docs/design/2026-12-11-r198-chat-words.md): each is read by the fixed grammar (no model) into a page action, run by the one
// dispatcher in static/chat-cards.mjs. An unknown sentence still goes to the model.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { chatActionOf, createChatActions, pageActionOf, pageActionReply, replyIdPayload, type ChatActionHost } from "./chat_actions.ts";
import { handleAssist } from "./api.ts";
import type { Assist } from "./assist.ts";

const cases: Array<[row: string, said: string, action: string, args: Record<string, unknown>]> = [
  // O37 / N15 Open app
  ["O37", "open notepad on effibit01", "open_app", { app: "notepad", machine: "effibit01" }],
  ["O37", "open http://host:3000", "open_app", { app: "http://host:3000" }],
  ["N15", "open notepad", "open_app", { app: "notepad" }],
  ["O37", 'open "Visual Studio Code" on effibit01', "open_app", { app: "Visual Studio Code", machine: "effibit01" }],
  ["O37", "close the app", "close_app", {}],
  // O36 / N13 Watch/Learn
  ["O36", "watch me do 'show cloud layer'", "learn_start", { name: "show cloud layer" }],
  ["O36", "watch me", "learn_start", {}],
  ["N13", "start learning", "learn_start", {}],
  ["O36", "stop learning", "learn_stop", {}],
  ["O36", "stop watching me", "learn_stop", {}],
  // O34 / N14 Memory
  ["O34", "what do you remember about Changi?", "memory_search", { query: "Changi" }],
  ["N14", "search memory for the cloud layer", "memory_search", { query: "the cloud layer" }],
  ["O34", "show my memory", "memory_search", { query: "" }],
  // O45 New chat
  ["O45", "new chat", "new_chat", {}],
  ["O45", "start over", "new_chat", {}],
  // O44 Steps on / off
  ["O44", "hide the steps", "steps", { on: false }],
  ["O44", "show the steps", "steps", { on: true }],
  ["O44", "steps off", "steps", { on: false }],
  // drawer: show plan / audit / findings / rules
  ["plan", "show the plan", "show", { what: "plan" }],
  ["audit", "show the audit", "show", { what: "audit" }],
  ["findings", "show findings", "show", { what: "findings" }],
  ["rules", "open the rules", "show", { what: "rules" }],
  ["plan", "close the plan", "hide_drawer", {}],
  // O25 per-minion mode
  ["O25", "effibit01 only: Operator", "minion_mode", { machine: "effibit01", mode: "operator" }],
  ["O25", "set effibit01 to supervisor", "minion_mode", { machine: "effibit01", mode: "supervisor" }],
  ["O25", "effibit01 only: Apprentice", "minion_mode", { machine: "effibit01", mode: "advisor" }],
  ["O25", "effibit01 back to the mission mode", "minion_mode", { machine: "effibit01", mode: null }],
  // O39 / O43 Terminal
  ["O39", "show commands only", "terminal_filter", { filter: "commands" }],
  ["O39", "show all tool calls", "terminal_filter", { filter: "all" }],
  ["O39", "show the terminal of ryzen", "terminal_machine", { machine: "ryzen" }],
  ["O43", "run `df -h` on ryzen", "terminal_run", { command: "df -h", machine: "ryzen" }],
  ["O43", "run `uptime`", "terminal_run", { command: "uptime" }],
  ["O39", "clear the terminal", "terminal_clear", {}],
  // minion Assigned tasks
  ["N20", "show older tasks", "tasks_older", {}],
  ["tasks", "clear finished tasks", "tasks_clear", {}],
  // R199 full screen
  ["R199", "full screen", "full_screen", { on: true }],
  ["R199", "full screen off", "full_screen", { on: false }],
  ["R199", "exit full screen", "full_screen", { on: false }],
  ["R199", "more see-through", "see_through", { more: true }],
  ["R199", "less see-through", "see_through", { more: false }],
  ["R199", "make it more solid", "see_through", { more: false }],
];

for (const [row, said, action, args] of cases) {
  test(`R198-A2 ${row}: "${said}" -> ${action}`, () => {
    const got = pageActionOf(said);
    assert.ok(got, `"${said}" was not read`);
    assert.equal(got.page_action, action);
    assert.deepEqual(got.args, args);
    assert.ok(got.say.length > 0 && !/[{}<>]/.test(got.say), `plain words: ${got.say}`);
    // never a destructive word: it needs no confirm card and never reaches the a1 grammar
    assert.equal(chatActionOf(said), undefined);
  });
}

test("R198-A2: words no rule reads go to the model as today", () => {
  for (const said of [
    "what is the status of the Changi mission?",
    "open the pull request and review it",
    "don't show the plan",
    "show me how the cloud layer works",
    "watch the inbox every 5 minutes",
    "stop watching", // R50: stops a chat watch job (STOP_WORD), not Watch/Learn
    "run df -h", // a command needs backticks: never a guess at where it ends
    "open Changi", // one bare word that is not a known program: a mission or an app? the model asks
    "the plan is fine",
    "",
  ]) assert.equal(pageActionOf(said), undefined, said);
});

test("R198-A2: handle() answers page words before the model, in the chat they were typed in, with the action in the reply id", async () => {
  const actions = createChatActions({ host: () => null, now: () => Date.parse("2026-12-11T10:00:00Z"), newId: () => "p1" });
  const out = await actions.handle({ text: "hide the steps", chat: "operate|m1", by: "alice" });
  assert.ok(out);
  assert.equal(out.reply.page_action, "steps");
  assert.deepEqual(out.reply.args, { on: false });
  assert.equal(out.reply.confirm, undefined);
  // the panel keeps only msg_id and say of the POST answer: the action rides in the id
  assert.deepEqual(replyIdPayload(out.reply.msg_id), { page_action: "steps", args: { on: false } });
  assert.deepEqual(actions.messages("operate|m1").map((m) => m.role), ["owner", "agent"]);
  assert.deepEqual(actions.messages("operate|"), [], "R194: never another chat's lines");
  // an unknown sentence: undefined, so api.ts asks the model
  assert.equal(await actions.handle({ text: "how is it going?", chat: "operate|m1", by: "alice" }), undefined);
});

test("R198-A2: a confirm card also rides in its reply id (the panel drops the POST answer's confirm field)", async () => {
  const host: ChatActionHost = { missions: () => [{ id: "m-changi", name: "Changi", runs: 3, state: "done" }], delete: () => undefined };
  const actions = createChatActions({ host: () => host, newId: () => "c1" });
  const out = await actions.handle({ text: "delete Changi", chat: "operate|", by: "alice" });
  assert.ok(out?.reply.confirm);
  const p = replyIdPayload(out.reply.msg_id) as { confirm?: { action_id: string; verb: string; runs: number; target: { name: string } } };
  assert.equal(p.confirm?.action_id, "c1");
  assert.equal(p.confirm?.verb, "delete");
  assert.equal(p.confirm?.runs, 3);
  assert.equal(p.confirm?.target.name, "Changi");
});

test("R198-A2: pageActionReply is the store-less answer another chat route (the minion page) can give", () => {
  const r = pageActionReply("show older tasks", () => "x1");
  assert.ok(r);
  assert.equal(r.page_action, "tasks_older");
  assert.deepEqual(replyIdPayload(r.msg_id), { page_action: "tasks_older", args: {} });
  assert.equal(pageActionReply("hello there"), undefined);
  assert.equal(replyIdPayload("act-123"), undefined);
  assert.equal(replyIdPayload("act-1~p~%%%"), undefined, "a broken id is no action");
});

test("R198-A2: through the real POST /mission/api/assist the model is never asked for page words; an unknown sentence still is", async () => {
  const asked: string[] = [];
  const assist = {
    ask: async (i: { text: string }) => { asked.push(i.text); return { msg_id: "m-1", say: "model answer", patch: null }; },
    history: async () => [],
    newChat: async () => "s1",
  } as unknown as Assist;
  const server = http.createServer((req, res) => void handleAssist({ assist, owner: () => "human:alice" }, req, res));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api/assist`;
  const post = async (text: string) => (await fetch(base, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ screen: "operate", mission_id: "m1", text }) })).json() as Promise<{ msg_id: string; say: string }>;
  try {
    const a = await post("full screen");
    assert.deepEqual(replyIdPayload(a.msg_id), { page_action: "full_screen", args: { on: true } });
    assert.equal(a.say, "Full screen on.");
    const b = await post("show commands only");
    assert.deepEqual(replyIdPayload(b.msg_id), { page_action: "terminal_filter", args: { filter: "commands" } });
    assert.deepEqual(asked, [], "page words never reach the model");
    const c = await post("what is going on?");
    assert.equal(c.say, "model answer");
    assert.deepEqual(asked, ["what is going on?"]);
    // the poll brings the page action as plain fields too
    const h = (await (await fetch(`${base}?screen=operate&mission_id=m1`)).json()) as { messages: Array<{ page_action?: string }> };
    assert.deepEqual(h.messages.filter((m) => m.page_action).map((m) => m.page_action), ["full_screen", "terminal_filter"]);
  } finally {
    server.close();
  }
});
