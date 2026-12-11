// R198-A1 (card t_0111f6f1): the fixed grammar of destructive chat words and the confirm card that acts only on the red button.
// docs/ux/v112/r198-spec.md section 3 card A; docs/design/2026-12-11-r198-chat-words.md.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chatActionOf, createChatActions, type ChatActionHost, type ChatActionMission } from "./chat_actions.ts";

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
