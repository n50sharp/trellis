// The fixed grammar of destructive chat words and the confirm card that acts only on the red button.
// docs/ux/v112/r198-spec.md section 3 card A; docs/design/2026-12-11-r198-chat-words.md.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { chatActionOf, createChatActions, pageActionOf, pageActionReply, replyIdPayload, type ChatActionHost, type ChatActionMission } from "./chat_actions.ts";
import { handleAssist } from "./api.ts";
import type { Assist } from "./assist.ts";

const MISSIONS: ChatActionMission[] = [
  { id: "m-changi", name: "Changi", runs: 3, state: "done" },
  { id: "m-port", name: "Port watch", runs: 1, state: "running", nodes: ["n-eff"] },
  { id: "m-old1", name: "Old inbox", runs: 2, state: "failed", archived: true },
  { id: "m-old2", name: "Old flights", runs: 4, state: "done", archived: true },
  { id: "m-draft", name: "Draft one", runs: 0, state: "draft", created_at: "2026-11-01T00:00:00Z" },
];

function fakeHost(missions: ChatActionMission[] = MISSIONS) {
  const calls: string[] = [];
  const host: ChatActionHost = {
    missions: () => missions,
    machines: () => [{ node: "n-eff", name: "effibit01" }, { node: "n-local", name: "Ryzen" }],
    archive: async (id, by) => void calls.push(`archive ${id} by ${by}`),
    restore: async (id, by) => void calls.push(`restore ${id} by ${by}`),
    delete: async (id, by) => void calls.push(`delete ${id} by ${by}`),
    cleanup: async (keep, by) => void calls.push(`cleanup keep=${keep.join(",")} by ${by}`),
    deleteArchived: async (by) => void calls.push(`delete-archived by ${by}`),
    restartAgents: async (node, by) => void calls.push(`restart ${node ?? "here"} by ${by}`),
  };
  return { host, calls };
}

function actions(host: ChatActionHost | null, now = { t: Date.parse("2026-12-11T10:00:00Z") }) {
  let n = 0;
  return createChatActions({ host: () => host, now: () => now.t, newId: () => `a${++n}` });
}

// ---- the grammar: one case per destructive sentence ----

test("grammar: archive", () => {
  assert.deepEqual(chatActionOf("archive this mission"), { verb: "archive", target: "this", sure: true });
  assert.deepEqual(chatActionOf("Please archive the Changi mission."), { verb: "archive", target: "Changi", sure: true });
  assert.deepEqual(chatActionOf("archive Changi"), { verb: "archive", target: "Changi", sure: false });
});

test("grammar: clean up", () => {
  assert.deepEqual(chatActionOf("clean up old missions"), { verb: "cleanup", sure: true });
  assert.deepEqual(chatActionOf("Clean up the missions"), { verb: "cleanup", sure: true });
  assert.deepEqual(chatActionOf("archive missions older than a week"), { verb: "cleanup", older_than_days: 7, sure: true });
  assert.deepEqual(chatActionOf("archive missions older than 3 days"), { verb: "cleanup", older_than_days: 3, sure: true });
  // a plan's own clean-up step ("clean up", "close the apps") is not these words
  assert.equal(chatActionOf("clean up"), undefined);
  assert.equal(chatActionOf("clean up the desktop"), undefined);
});

test("grammar: delete", () => {
  assert.deepEqual(chatActionOf("delete this mission"), { verb: "delete", target: "this", sure: true });
  assert.deepEqual(chatActionOf("delete changi"), { verb: "delete", target: "changi", sure: false });
  assert.deepEqual(chatActionOf("delete mission Changi"), { verb: "delete", target: "Changi", sure: true });
  assert.deepEqual(chatActionOf("can you delete the changi mission?"), { verb: "delete", target: "changi", sure: true });
});

test("grammar: delete archived", () => {
  for (const s of ["delete all archived missions", "delete the archived missions", "delete archived", "Delete all the archived missions please"]) {
    assert.deepEqual(chatActionOf(s), { verb: "delete_archived", sure: true }, s);
  }
});

test("grammar: restore mission", () => {
  assert.deepEqual(chatActionOf("restore the Changi mission"), { verb: "restore", target: "Changi", sure: true });
  assert.deepEqual(chatActionOf("unarchive Changi"), { verb: "restore", target: "Changi", sure: false });
  assert.deepEqual(chatActionOf("restore this mission"), { verb: "restore", target: "this", sure: true });
});

test("grammar: restart agents", () => {
  assert.deepEqual(chatActionOf("restart agents"), { verb: "restart_agents", sure: true });
  assert.deepEqual(chatActionOf("restart the agents on effibit01"), { verb: "restart_agents", machine: "effibit01", sure: true });
  assert.deepEqual(chatActionOf("Restart all agents."), { verb: "restart_agents", sure: true });
});

test("grammar: remove machine", () => {
  assert.deepEqual(chatActionOf("remove machine effibit01"), { verb: "remove_machine", machine: "effibit01", sure: true });
  assert.deepEqual(chatActionOf("remove effibit01 from the team"), { verb: "remove_machine", machine: "effibit01", sure: true });
});

test("grammar: yes, stop, questions and negations are never destructive words", () => {
  for (const s of ["yes", "Yes!", "ok", "do it", "confirm", "yes delete it", "stop", "stop the mission", "cancel everything",
    "don't delete changi", "do not archive this mission", "why did you delete changi?", "how do I delete a mission?",
    "what happens if I delete changi", "should I archive this mission?", "never restart agents", "", "   "]) {
    assert.equal(chatActionOf(s), undefined, s);
  }
  assert.equal(chatActionOf(42), undefined);
  // a long sentence is a message, not a command
  assert.equal(chatActionOf("delete changi and then open notepad on effibit01 and tell me what the weather is"), undefined);
});

// ---- the confirm card ----

test("'delete changi' shows a red card naming the target and run count; nothing acts until the red button", async () => {
  const { host, calls } = fakeHost();
  const a = actions(host);
  const out = await a.handle({ text: "delete changi", chat: "operate|", by: "ana" });
  assert.ok(out);
  assert.equal(out.owner.role, "owner");
  assert.equal(out.owner.text, "delete changi");
  const card = out.reply.confirm!;
  assert.equal(card.verb, "delete");
  assert.deepEqual(card.target, { kind: "mission", id: "m-changi", name: "Changi" });
  assert.equal(card.runs, 3);
  assert.equal(card.danger, true);
  assert.equal(card.confirm_label, "Delete");
  assert.equal(card.state, "pending");
  assert.match(out.reply.text, /Delete "Changi" and its 3 runs\?/);
  assert.deepEqual(calls, [], "nothing ran before the click");
  // the chat shows both lines, in order
  assert.deepEqual(a.messages("operate|").map((m) => m.role), ["owner", "agent"]);

  // typed "yes" is not a decision: it is not even destructive words
  assert.equal(await a.handle({ text: "yes", chat: "operate|", by: "ana" }), undefined);
  assert.deepEqual(calls, []);

  const d = await a.decide(card.action_id, "confirm", "ana");
  assert.equal(d.state, "done");
  assert.match(d.said, /Deleted "Changi" and its 3 runs/);
  assert.deepEqual(calls, ["delete m-changi by ana"]);
  // a second click (double click) never acts twice
  const again = await a.decide(card.action_id, "confirm", "ana");
  assert.equal(again.state, "done");
  assert.equal(again.closed, true);
  assert.deepEqual(calls, ["delete m-changi by ana"]);
  assert.equal(a.messages("operate|").at(-1)!.confirm!.state, "done");
});

test("Keep closes the card and nothing is changed", async () => {
  const { host, calls } = fakeHost();
  const a = actions(host);
  const out = await a.handle({ text: "archive this mission", chat: "operate|m-changi", by: "ana" });
  const card = out!.reply.confirm!;
  assert.deepEqual(card.target, { kind: "mission", id: "m-changi", name: "Changi" });
  assert.match(out!.reply.text, /Archive "Changi" \(3 runs\)\?/);
  const d = await a.decide(card.action_id, "keep", "ana");
  assert.equal(d.state, "kept");
  assert.match(d.said, /Nothing was changed/);
  assert.deepEqual(calls, []);
  assert.equal((await a.decide(card.action_id, "confirm", "ana")).closed, true);
  assert.deepEqual(calls, []);
});

test("one card per sentence kind: restore, clean up, delete archived, restart agents", async () => {
  const { host, calls } = fakeHost();
  const a = actions(host);
  const restore = (await a.handle({ text: "restore the Old inbox mission", chat: "operate|", by: "ana" }))!.reply.confirm!;
  assert.deepEqual([restore.verb, restore.target.id, restore.runs, restore.danger], ["restore", "m-old1", 2, false]);

  const clean = (await a.handle({ text: "clean up old missions", chat: "operate|m-draft", by: "ana" }))!.reply;
  // not running, not archived, not the mission this chat is about: Changi only (Port watch runs, Draft one is this chat's)
  assert.deepEqual(clean.confirm!.target, { kind: "missions", ids: ["m-changi"], name: "Changi" });
  assert.equal(clean.confirm!.runs, 3);
  await a.decide(clean.confirm!.action_id, "confirm", "ana");
  assert.equal(calls.at(-1), "cleanup keep=m-port,m-draft by ana");

  const older = (await a.handle({ text: "archive missions older than a week", chat: "operate|", by: "ana" }))!.reply.confirm!;
  assert.deepEqual(older.target.ids, ["m-draft"], "Changi has no date, so it is not known to be older; Draft one is 40 days old");

  const del = (await a.handle({ text: "delete all archived missions", chat: "operate|", by: "ana" }))!.reply;
  assert.deepEqual(del.confirm!.target, { kind: "missions", ids: ["m-old1", "m-old2"], name: "Old inbox, Old flights" });
  assert.equal(del.confirm!.runs, 6);
  assert.equal(del.confirm!.danger, true);
  assert.match(del.text, /Delete the 2 archived missions and their 6 runs/);

  const restart = (await a.handle({ text: "restart the agents on effibit01", chat: "operate|", by: "ana" }))!.reply;
  assert.deepEqual(restart.confirm!.target, { kind: "agents", id: "n-eff", name: "effibit01" });
  assert.equal(restart.confirm!.runs, 1, "Port watch runs on effibit01");
  await a.decide(restart.confirm!.action_id, "confirm", "ana");
  assert.equal(calls.at(-1), "restart n-eff by ana");
});

test("a misread sentence never acts: unknown, ambiguous, running, wrong state, no mission in this chat", async () => {
  const twins = [...MISSIONS, { id: "m-changi2", name: "changi", runs: 1, state: "done" }];
  const { host, calls } = fakeHost(twins);
  const a = actions(host);
  const said = async (text: string, chat = "operate|") => {
    const out = await a.handle({ text, chat, by: "ana" });
    assert.ok(out, text);
    assert.equal(out.reply.confirm, undefined, text);
    return out.reply.text;
  };
  assert.match(await said("delete mission Narita"), /no mission called "Narita"\. Nothing was changed/);
  assert.match(await said("delete the changi mission"), /More than one mission is called "changi"/);
  assert.match(await said("delete the Port watch mission"), /"Port watch" is running\. Stop it first/);
  assert.match(await said("restore the Changi mission"), /isn't archived/);
  assert.match(await said("delete this mission"), /Which mission\?/);
  assert.match(await said("restart the agents on narita"), /no machine called "narita"/);
  assert.match(await said("remove machine effibit01"), /cannot remove a machine/);
  // a named target without the word "mission" that names no mission is not about missions: it goes on to the agent
  assert.equal(await a.handle({ text: "delete notes.txt", chat: "operate|", by: "ana" }), undefined);
  assert.deepEqual(calls, []);
});

test("with no host wired the words still never reach the model: one plain line, nothing acts", async () => {
  const a = actions(null);
  const out = await a.handle({ text: "delete changi", chat: "operate|", by: "ana" });
  assert.equal(out, undefined, "an unsure named target passes when there is no list to check it against");
  const sure = await a.handle({ text: "delete all archived missions", chat: "operate|", by: "ana" });
  assert.ok(sure);
  assert.equal(sure.reply.confirm, undefined);
  assert.match(sure.reply.text, /cannot do that from the chat here yet/);
});

test("a card runs out of time after 15 minutes, and a newer card in the same chat replaces the older one", async () => {
  const { host, calls } = fakeHost();
  const now = { t: Date.parse("2026-12-11T10:00:00Z") };
  const a = actions(host, now);
  const first = (await a.handle({ text: "delete changi", chat: "operate|", by: "ana" }))!.reply.confirm!;
  const second = (await a.handle({ text: "archive changi", chat: "operate|", by: "ana" }))!.reply.confirm!;
  assert.equal(a.messages("operate|").find((m) => m.confirm?.action_id === first.action_id)!.confirm!.state, "replaced");
  assert.equal((await a.decide(first.action_id, "confirm", "ana")).closed, true);
  now.t += 15 * 60_000 + 1;
  const late = await a.decide(second.action_id, "confirm", "ana");
  assert.equal(late.state, "expired");
  assert.equal(late.closed, true);
  assert.deepEqual(calls, []);
});

test("R194: a card shows only in the chat it was asked in", async () => {
  const { host } = fakeHost();
  const a = actions(host);
  await a.handle({ text: "archive this mission", chat: "operate|m-changi", by: "ana" });
  assert.equal(a.messages("operate|m-changi").length, 2);
  assert.equal(a.messages("operate|").length, 0);
});

test("K6 rework: bare close, help hints, and openApps in handle()", async () => {
  const { host } = fakeHost();
  const a = actions(host);
  const bare = await a.handle({ text: "close", chat: "operate|", by: "ana" });
  assert.equal(bare?.reply.page_action, "close_app");
  const help = await a.handle({ text: "help", chat: "operate|", by: "ana" });
  assert.ok(help?.reply.text.includes("close the app"));
  const matched = await a.handle({ text: "close calc", chat: "operate|", by: "ana", openApps: ["Calculator", "Notepad"] } as never);
  assert.equal(matched?.reply.page_action, "close_app");
  assert.equal(a.messages("operate|m-port").length, 0);
});

test("a failed action says so and changes nothing else", async () => {
  const { host } = fakeHost();
  host.delete = async () => { throw new Error("mission m-changi is running"); };
  const a = actions(host);
  const card = (await a.handle({ text: "delete changi", chat: "operate|", by: "ana" }))!.reply.confirm!;
  const d = await a.decide(card.action_id, "confirm", "ana");
  assert.equal(d.state, "failed");
  assert.match(d.said, /I could not delete "Changi": mission m-changi is running/);
});

// ---- R198-A2: page words (merged from chat_actions_a2.test.ts) ----

const cases: Array<[row: string, said: string, action: string, args: Record<string, unknown>]> = [
  // O37 / N15 Open app
  ["O37", "open notepad on effibit01", "open_app", { app: "notepad", machine: "effibit01" }],
  ["O37", "open http://host:3000", "open_app", { app: "http://host:3000" }],
  ["N15", "open notepad", "open_app", { app: "notepad" }],
  ["O37", 'open "Visual Studio Code" on effibit01', "open_app", { app: "Visual Studio Code", machine: "effibit01" }],
  ["K7", "open https://example.com in the canvas", "open_app", { app: "https://example.com in the canvas" }],
  ["K7", "open example.com in Kheira", "open_app", { app: "https://example.com in the canvas" }],
  ["K7", "open example.com in the canvas on effibit01", "open_app", { app: "https://example.com in the canvas", machine: "effibit01" }],
  ["K7", "open example.com on effibit01 in the canvas", "open_app", { app: "https://example.com in the canvas", machine: "effibit01" }],
  ["K7", "open http://host:3000 on effibit01 in Kheira", "open_app", { app: "http://host:3000 in the canvas", machine: "effibit01" }],
  ["V13M", "open example.com on effibit01", "open_app", { app: "https://example.com", machine: "effibit01" }],
  ["V13M", "open http://127.0.0.1:3000 on effibit01 machine", "open_app", { app: "http://127.0.0.1:3000", machine: "effibit01 machine" }],
  ["O37", "close the app", "close_app", {}],
  ["K6", "close it", "close_app", {}],
  ["K6", "close this", "close_app", {}],
  ["K6", "close that", "close_app", {}],
  ["K6", "close app", "close_app", {}],
  ["K6", "close the app in the canvas", "close_app", {}],
  ["K6", "close notepad", "close_app", {}],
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
    "open notepad in the canvas", // K7: only web addresses have an own-browser form
    "open report.pdf in the canvas",
    "open Changi", // one bare word that is not a known program: a mission or an app? the model asks
    "the plan is fine",
    "",
  ]) assert.equal(pageActionOf(said), undefined, said);
});

test("R198-A2: handle() answers page words before the model, in the chat they were typed in, with the action in the reply id", async () => {
  const act = createChatActions({ host: () => null, now: () => Date.parse("2026-12-11T10:00:00Z"), newId: () => "p1" });
  const out = await act.handle({ text: "hide the steps", chat: "operate|m1", by: "alice" });
  assert.ok(out);
  assert.equal(out.reply.page_action, "steps");
  assert.deepEqual(out.reply.args, { on: false });
  assert.equal(out.reply.confirm, undefined);
  // the panel keeps only msg_id and say of the POST answer: the action rides in the id
  assert.deepEqual(replyIdPayload(out.reply.msg_id), { page_action: "steps", args: { on: false } });
  assert.deepEqual(act.messages("operate|m1").map((m) => m.role), ["owner", "agent"]);
  assert.deepEqual(act.messages("operate|"), [], "R194: never another chat's lines");
  // an unknown sentence: undefined, so api.ts asks the model
  assert.equal(await act.handle({ text: "how is it going?", chat: "operate|m1", by: "alice" }), undefined);
});

test("R198-A2: a confirm card also rides in its reply id (the panel drops the POST answer's confirm field)", async () => {
  const host: ChatActionHost = { missions: () => [{ id: "m-changi", name: "Changi", runs: 3, state: "done" }], delete: () => undefined };
  const act = createChatActions({ host: () => host, newId: () => "c1" });
  const out = await act.handle({ text: "delete Changi", chat: "operate|", by: "alice" });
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

test("K6: close do-not-match cases stay undefined; openApps matches only when unique", () => {
  for (const s of ["close the gap", "please close the gap", "close mission Changi", "close notes.txt"]) {
    assert.equal(pageActionOf(s), undefined, s);
  }
  assert.deepEqual(pageActionOf("close calc", ["Calculator", "Notepad"])?.page_action, "close_app");
  assert.equal(pageActionOf("close note", ["Notepad", "OneNote"]), undefined);
});

test("K7: open <address> in the canvas says where it opens", () => {
  assert.equal(pageActionOf("open example.com in the canvas")?.say, "Opening https://example.com in the canvas.");
  assert.equal(pageActionOf("open https://example.com in Kheira on effibit01")?.say, "Opening https://example.com in the canvas on effibit01.");
});

test("K9: natural in canvas / in Kheira wordings", () => {
  const cases: Array<[string, Record<string, string>]> = [
    ["open example.com in canvas", { app: "https://example.com in the canvas" }],
    ["open example.com in the kheira canvas", { app: "https://example.com in the canvas" }],
    ["open example.com in kheira canvas", { app: "https://example.com in the canvas" }],
    ["open example.com inside kheira", { app: "https://example.com in the canvas" }],
    ["open example.com within kheira", { app: "https://example.com in the canvas" }],
    ["open example.com in kheira please", { app: "https://example.com in the canvas" }],
    ["open example.com in the canvas, not a browser", { app: "https://example.com in the canvas" }],
    ["open in the kheira canvas example.com", { app: "https://example.com in the canvas" }],
    ["open example.com in the kheira canvas on effibit01", { app: "https://example.com in the canvas", machine: "effibit01" }],
  ];
  for (const [said, args] of cases) {
    const got = pageActionOf(said);
    assert.equal(got?.page_action, "open_app", said);
    assert.deepEqual(got?.args, args, said);
  }
  assert.equal(pageActionOf("open example.com"), undefined, "open example.com");
  assert.equal(pageActionOf("open canvases.com"), undefined, "open canvases.com");
});

// K15: the owner reads their learned skills from the chat. These words open the list; only "start learning" watches.
test("K15: skill list wordings open the list and never start a watch", () => {
  for (const s of [
    "show my skills", "Show my skills!", "show learned skills", "show my learned skills", "open skills", "list skills",
    "review skills", "review my skills", "show me my skills", "show me the list of my learned skills", "list of skills",
    "open the skills list", "my learned skills", "learned skills", "can you show all my skills please", "show my skills in Kheira",
  ]) {
    assert.equal(pageActionOf(s)?.page_action, "learn_list", s);
  }
  assert.equal(pageActionReply("show my skills", () => "n1")?.say, "Opening your learned skills.");
  assert.equal(pageActionOf("start learning")?.page_action, "learn_start");
  assert.equal(pageActionOf("start watching")?.page_action, "learn_start");
  for (const s of ["don't show my skills", "delete my skills", "skills", "show me how you learned that skill", "what skills does Changi need"]) {
    assert.notEqual(pageActionOf(s)?.page_action, "learn_list", s);
  }
});

// v1.3.2 oa1 (docs/v1.3.2/oa0-open-app-chat.md, Cards: oa1): the words that name the Open app form itself open it, with no app named.
test("oa1: open app words open the Open app form, not a model turn", () => {
  for (const said of ["open app", "Open app", "open an app", "open the app", "please open app", "open the open app panel", "open apps", "open the open app form", "show the open app form", "Open app."]) {
    const got = pageActionOf(said);
    assert.ok(got, `"${said}" was not read`);
    assert.equal(got.page_action, "open_app");
    assert.equal(got.args.app, "", `"${said}": no app named, the form only`);
    assert.equal(got.say, "Opening the Open app form.");
  }
  // unchanged: a named app, an unknown bare word, a negation, a sentence about the app
  assert.equal(pageActionOf("open notepad")?.args.app, "notepad");
  assert.equal(pageActionOf("open Changi"), undefined);
  assert.equal(pageActionOf("open osiris"), undefined);
  assert.equal(pageActionOf("don't open app"), undefined);
  assert.equal(pageActionOf("open the app on effibit01"), undefined);
  assert.equal(pageActionOf("open app store"), undefined);
});
