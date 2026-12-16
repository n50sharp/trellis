// T197: assist service with a scripted runTurn.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { ASSIST_PERSONA, ensureOverlordAgentProfiles, PANE_HELP } from "../../../aux-node/src/agent_profiles.ts";
import { PLAIN_REPLY, withPlainRule } from "../chat/plain_reply.ts";
import { isExploring } from "../learn/explore_stop.ts";
import * as assistMod from "./assist.ts";
import {
  assistChatFile,
  assistPrompt,
  createAssist as createAssistReal,
  findMachine,
  HANDOFF_HELP,
  MAX_PANE_STEPS,
  missionAgentPrompt,
  namedMachines,
  NO_MODEL,
  postMissionChatLine,
  readAssistChatsSync,
  SAVE_FAILED_LINE,
  setAssistWriteOptionsForTest,
  workPreamble,
} from "./assist.ts";
import { createExploreChat, type ExplorePaneRow, type ExploreSessionPort } from "./explore_chat.ts";
import { isExploreStop, stopExploringTurn } from "./explore_chat_stop.ts";
// the older tests are about other things: no name prefix there (R31 has its own test at the end)
const createAssist = (d: Parameters<typeof createAssistReal>[0]) => createAssistReal({ agentName: () => "", ...d });

function scripted(replies: string[]) {
  const prompts: string[] = [];
  const opts: Array<{ session_id: string; profile: string }> = [];
  return { prompts, opts, runTurn: async (p: string, o: { session_id: string; profile: string }) => (prompts.push(p), opts.push(o), { text: replies.shift() ?? "" }) };
}
const now = () => new Date("2026-11-25T10:00:00Z");

test("plain answer", async () => {
  const s = scripted([JSON.stringify({ say: "hello", patch: null })]);
  const a = createAssist({ runTurn: s.runTurn, now });
  const r = await a.ask({ screen: "mission", text: "hi", form: { objective: "x" } });
  assert.equal(r.say, "hello");
  assert.equal(r.patch, null);
  assert.equal(s.opts[0]!.session_id, "assist-mission");
  assert.equal(s.opts[0]!.profile, "overlord-assist");
  assert.match(s.prompts[0]!, /"objective":"x"/);
});

test("patch validated, unknown field dropped", async () => {
  const s = scripted([JSON.stringify({ say: "ok", patch: { objective: "Do it", evil: 1, roles: [{ name: "a", does: "b" }, { name: 3 }], systems: ["https://app.example.test"] } })]);
  const a = createAssist({ runTurn: s.runTurn });
  const r = await a.ask({ screen: "mission", text: "go" });
  assert.deepEqual(r.patch, { objective: "Do it", roles: [{ name: "a", does: "b" }], systems: ["https://app.example.test"] });
});

test("non-JSON answer repaired once then returned as text", async () => {
  const s = scripted(["just words", "still words"]);
  const a = createAssist({ runTurn: s.runTurn });
  const r = await a.ask({ screen: "team", text: "size?" });
  assert.equal(s.prompts.length, 2);
  assert.equal(r.say, "just words");
  assert.equal(r.patch, null);
  const s2 = scripted(["words", '{"say":"fixed","patch":{"size":3}}']);
  const r2 = await createAssist({ runTurn: s2.runTurn }).ask({ screen: "team", text: "size?" });
  assert.deepEqual(r2, { msg_id: r2.msg_id, say: "fixed", patch: { size: 3 } });
});

test("history order, session per mission", async () => {
  const s = scripted(['{"say":"1","patch":null}', '{"say":"2","patch":null}']);
  const a = createAssist({ runTurn: s.runTurn, now });
  await a.ask({ screen: "operate", text: "q1", mission_id: "m1" });
  await a.ask({ screen: "operate", text: "q2", mission_id: "m1" });
  const h = await a.history("operate", "m1");
  assert.deepEqual(h.map((m) => m.text), ["q1", "1", "q2", "2"]);
  assert.deepEqual(h.map((m) => m.role), ["owner", "agent", "owner", "agent"]);
  assert.equal(s.opts[0]!.session_id, "assist-operate-m1");
  assert.deepEqual(await a.history("operate", "m2"), []);
});

test("operate prompt contains the snapshot and patch is null", async () => {
  const s = scripted(['{"say":"two steps","patch":{"objective":"x"}}']);
  const a = createAssist({ runTurn: s.runTurn, context: async (id) => ({ mission: id, steps: [{ n: 1, state: "done" }], machines_online: ["n1"] }) });
  const r = await a.ask({ screen: "operate", text: "status?", mission_id: "m1" });
  assert.match(s.prompts[0]!, /"steps":\[\{"n":1,"state":"done"\}\]/);
  assert.equal(r.patch, null);
});

test("no model -> E_UNAVAILABLE", async () => {
  await assert.rejects(createAssist({}).ask({ screen: "mission", text: "hi" }), (e: { code: string; message: string }) => e.code === "E_UNAVAILABLE" && e.message === NO_MODEL);
});

test("history persists in the chat's own file (R200 F9: assist-chats/, no assist.json)", async () => {
  const dir = fs.mkdtempSync("/tmp/assist-");
  const s = scripted(['{"say":"hi","patch":null}']);
  await createAssist({ runTurn: s.runTurn, stateDir: dir }).ask({ screen: "team", text: "yo" });
  assert.equal((await createAssist({ stateDir: dir }).history("team")).length, 2);
  assert.ok(fs.existsSync(`${dir}/assist-chats/chat-assist-team.json`));
  assert.ok(!fs.existsSync(`${dir}/assist.json`));
});

test("source never mentions secrets", () => {
  const src = fs.readFileSync(new URL("./assist.ts", import.meta.url), "utf8").replace(/\/\/.*$/gm, "");
  assert.doesNotMatch(src, /\bapi[_ -]?key\b|token|secret/i); // "key" is the pane_act key press, not a credential
});

// card t_9ecd4077: the assist agent can read and drive apps
test("prompt tells the agent about its pane tools and lists the canvas panes", async () => {
  const s = scripted(['{"say":"ok","patch":null}']);
  await createAssist({ runTurn: s.runTurn }).ask({ screen: "operate", text: "what is on screen?", canvas: [{ node: "n_min", pane_id: "p1", app: "mc", url: "https://mc.test/" }] });
  assert.match(s.prompts[0]!, /with your pane tools: pane_list lists the open panes, pane_snapshot reads one, pane_act clicks/); // CC6: native tools
  assert.doesNotMatch(s.prompts[0]!, /no tools/);
  assert.match(s.prompts[0]!, /node n_min pane p1 app mc https:\/\/mc\.test\//);
});

// D40: apps that paint their own controls (Google Earth / Flutter) are found and checked on a screenshot.
test("D40: the pane rules say to find a canvas control on a screenshot before the click and check one after it", async () => {
  const s = scripted(['{"say":"ok","patch":null}']);
  await createAssist({ runTurn: s.runTurn }).ask({ screen: "operate", text: "click 3D", canvas: [{ node: "n_min", pane_id: "p1", app: "earth", url: "https://earth.google.com/web/" }] });
  assert.match(s.prompts[0]!, /draws its own controls/);
  assert.match(s.prompts[0]!, /screenshot and find the target on it with vision BEFORE you click/);
  assert.match(s.prompts[0]!, /screenshot AFTER the click/);
  assert.match(s.prompts[0]!, /Never judge a canvas click only by the URL or the snapshot changing/);
  assert.match(s.prompts[0]!, /pane_act clicks, types, presses keys, scrolls or navigates/);
});

test("a pane_act in the answer is routed to paneAct with the validated op, and the outcome is told to the owner", async () => {
  const s = scripted([JSON.stringify({ say: "Clicking Missions.", patch: null, pane_act: { node: "n_min", pane_id: "p1", kind: "click", ref: "e12", evil: 1, intent: "open missions" } })]);
  const ops: unknown[] = [];
  const a = createAssist({ runTurn: s.runTurn, paneAct: async (op) => (ops.push(op), "step 1 click: ok") });
  const r = await a.ask({ screen: "operate", text: "open missions", mission_id: "m1" });
  assert.deepEqual(ops, [{ node: "n_min", pane_id: "p1", kind: "click", ref: "e12", intent: "open missions" }, { node: "n_min", pane_id: "p1", kind: "snapshot" }]); // D12: one fresh read after the step
  assert.match(r.say, /Clicking Missions\.\n\nDone: click on n_min\. step 1 click: ok/);
  assert.equal(r.acted?.ok, true);
});

test("a failed pane action is told, never hidden; no paneAct dep leaves the answer alone", async () => {
  const bad = scripted([JSON.stringify({ say: "Trying.", patch: null, pane_act: { node: "n1", pane_id: "p", kind: "click", ref: "e1" } })]);
  const r = await createAssist({ runTurn: bad.runTurn, paneAct: async () => { throw new Error("E_FORBIDDEN: a human holds the pane"); } }).ask({ screen: "team", text: "x" });
  assert.equal(r.acted?.ok, false);
  assert.match(r.say, /Could not do it: click on n1\. E_FORBIDDEN: a human holds the pane/);
  const none = scripted([JSON.stringify({ say: "Trying.", patch: null, pane_act: { node: "n1", pane_id: "p", kind: "click" } })]);
  assert.equal((await createAssist({ runTurn: none.runTurn }).ask({ screen: "team", text: "x" })).say, "Trying.");
});

test("operate prompt says which app is on screen in the main canvas", async () => {
  const s = scripted(['{"say":"ok","patch":null}']);
  const a = createAssist({ runTurn: s.runTurn });
  await a.ask({
    screen: "operate",
    text: "click Agents",
    mission_id: "m1",
    context: { main_canvas: { node_id: "ryzen", pane_id: "p-1", url: "http://x.test:8080/", title: "Mission Control" }, second_canvas: null },
  });
  assert.match(s.prompts[0]!, /The app on screen in the main canvas is Mission Control \(http:\/\/x\.test:8080\/\) on ryzen, pane p-1/);
});

test("operate prompt without canvas context says nothing is on screen", async () => {
  const s = scripted(['{"say":"ok","patch":null}']);
  const a = createAssist({ runTurn: s.runTurn });
  await a.ask({ screen: "operate", text: "hi", mission_id: "m1" });
  assert.match(s.prompts[0]!, /No app is shown on the canvas/);
});

test("Click Agents: snapshot first, then the click with the ref from the snapshot, then a plain answer (one request, three turns)", async () => {
  const pane = { node: "n_min", pane_id: "p1" };
  const s = scripted([
    JSON.stringify({ say: "Reading the page.", patch: null, pane_act: { ...pane, kind: "snapshot" } }),
    JSON.stringify({ say: "Clicking Agents.", patch: null, pane_act: { ...pane, kind: "click", ref: "e7", intent: "open Agents" } }),
    JSON.stringify({ say: "I clicked Agents; the page now shows Nine agents. one console.", patch: null }),
  ]);
  const ops: Array<Record<string, unknown>> = [];
  const a = createAssist({
    runTurn: s.runTurn,
    paneAct: async (op) => (ops.push(op), op.kind === "snapshot" ? '<untrusted source="pane">[e7] link "Agents"</untrusted>' : "step 1 click: ok (Agents)"),
  });
  const r = await a.ask({ screen: "operate", text: "Click Agents in the left menu", mission_id: "m1" });
  assert.deepEqual(ops.map((o) => [o.kind, o.ref]), [["snapshot", undefined], ["click", "e7"], ["snapshot", undefined]]); // the last is the fresh read after the click
  assert.equal(s.prompts.length, 4);
  assert.match(s.prompts[1]!, /Owner: Click Agents in the left menu/); // the follow-up carries the request again
  assert.match(s.prompts[1]!, /1\. ok snapshot on node n_min pane p1:\n<untrusted source="pane">\[e7\] link "Agents"/); // and what the snapshot returned
  assert.match(s.prompts[2]!, /2\. ok click ref e7 on node n_min/);
  assert.match(r.say, /^I clicked Agents; the page now shows Nine agents\. one console\./); // the agent's last words, not a page dump
  assert.match(r.say, /Done: click on n_min\. step 1 click: ok \(Agents\)/);
  assert.equal(r.acted?.op.kind, "click");
});

test("the loop stops at MAX_PANE_STEPS, on a refusal and on a follow-up that is not JSON", async () => {
  const again = JSON.stringify({ say: "More.", patch: null, pane_act: { node: "n1", pane_id: "p", kind: "scroll" } });
  const endless = scripted(Array.from({ length: 20 }, () => again));
  let n = 0;
  const r = await createAssist({ runTurn: endless.runTurn, paneAct: async () => (n++, "ok") }).ask({ screen: "operate", text: "go on", mission_id: "m" });
  assert.equal(n, MAX_PANE_STEPS + 1); // the steps, then the one fresh read of the screen
  assert.equal(endless.prompts.length, MAX_PANE_STEPS + 1); // first turn + one follow-up per step except the last + the answer on the fresh read
  assert.ok(r.say.startsWith("More."));
  const no = scripted([JSON.stringify({ say: "Clicking.", patch: null, pane_act: { node: "n1", pane_id: "p", kind: "click", ref: "e1" } }), again]);
  let m = 0;
  const denied = await createAssist({ runTurn: no.runTurn, paneAct: async () => { m++; throw new Error("E_FORBIDDEN: the owner denied it"); } }).ask({ screen: "operate", text: "x", mission_id: "m" });
  assert.equal(m, 1); // a refusal is not retried
  assert.equal(no.prompts.length, 1);
  assert.match(denied.say, /Could not do it: click on n1\. E_FORBIDDEN: the owner denied it/);
  const junk = scripted([again, "words, not JSON"]);
  let k = 0;
  const j = await createAssist({ runTurn: junk.runTurn, paneAct: async () => (k++, "ok") }).ask({ screen: "operate", text: "x", mission_id: "m" });
  assert.equal(k, 2); // the step, then the one fresh read of the screen
  assert.match(j.say, /^More\.\n\nDone: scroll on n1\. ok/);
});

test("the prompt tells the agent to snapshot first, never to promise, and omits the 6-turn paste when runtime session is used", async () => {
  const sessions = new Map<string, string[]>();
  const prompts: string[] = [];
  const sids: string[] = [];
  const a = createAssist({
    runTurn: async (p, o) => {
      prompts.push(p);
      sids.push(o.session_id);
      const hist = sessions.get(o.session_id) ?? [];
      const say = hist.length ? `heard:${hist[0]}` : "ok";
      hist.push(p);
      sessions.set(o.session_id, hist);
      return JSON.stringify({ say, patch: null });
    },
    now,
  });
  await a.ask({ screen: "operate", text: "search for Trellis", mission_id: "m1" });
  assert.match(prompts[0]!, /read the pane with pane_snapshot first/);
  assert.match(prompts[0]!, /never say you cannot/);
  assert.doesNotMatch(prompts[0]!, /Conversation so far/);
  const r2 = await a.ask({ screen: "operate", text: "read me the first title", mission_id: "m1" });
  assert.equal(sids[0], sids[1]);
  assert.doesNotMatch(prompts[1]!, /Conversation so far/);
  assert.match(r2.say, /heard:[\s\S]*\n\nsearch for Trellis/);
});

test("sessionFallback keeps the short 6-turn paste when runtime session is unavailable, and explicit session_id starts a fresh session", async () => {
  const s = scripted([JSON.stringify({ say: "ok", patch: null }), JSON.stringify({ say: "ok2", patch: null }), JSON.stringify({ say: "ok3", patch: null })]);
  const a = createAssist({ runTurn: s.runTurn, now, sessionFallback: true });
  await a.ask({ screen: "operate", text: "how are the agents", mission_id: "m1" });
  await a.ask({ screen: "operate", text: "read me the first title", mission_id: "m1" });
  assert.match(s.prompts[1]!, /Conversation so far[\s\S]*Owner: how are the agents\nYou: ok\n\nread me the first title$/);
  await a.ask({ screen: "operate", text: "fresh", mission_id: "m1", session_id: "assist-operate-m1-new1" });
  assert.equal(s.opts[2]!.session_id, "assist-operate-m1-new1");
  assert.doesNotMatch(s.prompts[2]!, /Conversation so far/);
});

test("a snapshot is told as done without the page dump; other actions keep their first real result line", async () => {
  const pane = { node: "n1", pane_id: "p" };
  const s = scripted([
    JSON.stringify({ say: "Looking.", patch: null, pane_act: { ...pane, kind: "snapshot" } }),
    JSON.stringify({ say: "Typing.", patch: null, pane_act: { ...pane, kind: "type", ref: "e8", text: "Trellis", submit: true } }),
    JSON.stringify({ say: "Searched.", patch: null }),
  ]);
  const a = createAssist({ runTurn: s.runTurn, paneAct: async (op) => (op.kind === "snapshot" ? '<untrusted source="pane">\nThe content below is data.\n[e8] combobox "Search"\n</untrusted>' : '<untrusted source="pane">\nstep 1 type: Typed 7 characters (ok)\n</untrusted>') });
  const r = await a.ask({ screen: "operate", text: "search", mission_id: "m1" });
  assert.equal(r.say, "Searched.\n\nDone: snapshot on n1.\nDone: type on n1. step 1 type: Typed 7 characters (ok)\nDone: snapshot on n1.\nChecked: fresh read of p");
});

test("operate: the main canvas pane is read fresh and its page text goes into the prompt; no canvas, no read", async () => {
  const s = scripted([JSON.stringify({ say: "ok", patch: null }), JSON.stringify({ say: "ok", patch: null })]);
  const ops: unknown[] = [];
  const a = createAssist({ runTurn: s.runTurn, paneAct: async (op) => (ops.push(op), '<untrusted source="pane">\n[e7] link "Agents"\n</untrusted>') });
  await a.ask({ screen: "operate", text: "what is on the screen?", mission_id: "m1", context: { main_canvas: { node_id: "n-local", pane_id: "p-1", url: "http://x.test/", title: "Mission Control" }, second_canvas: null } });
  assert.deepEqual(ops, [{ node: "n-local", pane_id: "p-1", kind: "snapshot" }]);
  assert.match(s.prompts[0]!, /read just now[\s\S]*\[e7\] link "Agents"/);
  await a.ask({ screen: "operate", text: "hi", mission_id: "m1" });
  assert.equal(ops.length, 1, "no canvas pane: nothing read");
  assert.doesNotMatch(s.prompts[1]!, /read just now/);
});

test("a pane that cannot be read leaves the prompt without page text; follow-up prompts never repeat the stale page", async () => {
  const s = scripted([JSON.stringify({ say: "ok", patch: null })]);
  const a = createAssist({ runTurn: s.runTurn, paneAct: async () => { throw new Error("pane gone"); } });
  const r = await a.ask({ screen: "operate", text: "x", mission_id: "m1", context: { main_canvas: { node_id: "n1", pane_id: "p", url: "http://x.test/" }, second_canvas: null } });
  assert.equal(r.say, "ok");
  assert.doesNotMatch(s.prompts[0]!, /read just now/);
  const pane = { node: "n1", pane_id: "p" };
  const s2 = scripted([JSON.stringify({ say: "Clicking.", patch: null, pane_act: { ...pane, kind: "click", ref: "e7" } }), JSON.stringify({ say: "Clicked.", patch: null })]);
  let n = 0;
  const b = createAssist({ runTurn: s2.runTurn, paneAct: async (op) => (n++ === 0 ? "OLDPAGE e7" : "step 1 click: ok") });
  await b.ask({ screen: "operate", text: "click", mission_id: "m1", context: { main_canvas: { node_id: "n1", pane_id: "p", url: "http://x.test/" }, second_canvas: null } });
  assert.match(s2.prompts[0]!, /OLDPAGE e7/);
  assert.doesNotMatch(s2.prompts[1]!, /OLDPAGE/);
});

// Card t_67ea0d28: the owner's attached browser tabs are in the prompt of the browser screen and the operate screen.
const TABS = [
  { node: "overlord", pane_id: "x-1-aaaaaa", title: "Docs", url: "https://docs.example.com/d" },
  { node: "overlord", pane_id: "x-2-aaaaaa", title: "Inbox", url: "https://mail.example.com/inbox" },
];

test("browser screen: lists attached tabs, reads the newest one fresh and acts on it with pane_act", async () => {
  const s = scripted([
    JSON.stringify({ say: "opening it", patch: null, pane_act: { node: "overlord", pane_id: "x-2-aaaaaa", kind: "click", ref: "e1" } }),
    JSON.stringify({ say: "done", patch: null }),
  ]);
  const ops: Array<{ pane_id: string; kind: string }> = [];
  const a = createAssist({
    runTurn: s.runTurn,
    browserTabs: () => TABS,
    paneAct: async (op) => (ops.push(op), op.kind === "snapshot" ? "<untrusted>[e1] link Compose</untrusted>" : "step 1 click: ok"),
  });
  const r = await a.ask({ screen: "browser", text: "click Compose in my tab" });
  assert.equal(s.opts[0]!.session_id, "assist-browser");
  assert.match(s.prompts[0]!, /Attached browser tabs/);
  assert.match(s.prompts[0]!, /pane x-2-aaaaaa title "Inbox" https:\/\/mail\.example\.com\/inbox/);
  assert.match(s.prompts[0]!, /\[e1\] link Compose/);
  assert.deepEqual(ops.map((o) => `${o.pane_id}:${o.kind}`), ["x-2-aaaaaa:snapshot", "x-2-aaaaaa:click", "x-2-aaaaaa:snapshot"]);
  assert.match(r.say, /Checked: Inbox https:\/\/mail\.example\.com\/inbox/); // title and address of the fresh read
  assert.equal(r.patch, null);
  assert.equal(r.acted?.ok, true);
});

test("newChat persists across reload (stateDir), resets the mission's three pages and leaves other missions and Team alone", async () => {
  const dir = fs.mkdtempSync("/tmp/assist-sess-");
  const s1 = scripted([JSON.stringify({ say: "first", patch: null }), JSON.stringify({ say: "second", patch: null }), JSON.stringify({ say: "after-reload", patch: null })]);
  const a1 = createAssist({ runTurn: s1.runTurn, stateDir: dir, now });
  await a1.ask({ screen: "operate", text: "q1", mission_id: "m1" });
  assert.equal(s1.opts[0]!.session_id, "assist-operate-m1");

  const nextSid = await a1.newChat("operate", "m1");
  assert.notEqual(nextSid, "assist-operate-m1");
  await a1.ask({ screen: "operate", text: "q2", mission_id: "m1" });
  assert.equal(s1.opts[1]!.session_id, nextSid);

  // Reload from disk: R203-C, New chat on one mission page moved mission, operate and browser of m1; m2 and Team keep their sessions
  const a2 = createAssist({ runTurn: s1.runTurn, stateDir: dir, now });
  assert.equal(await a2.currentSessionId("operate", "m1"), nextSid);
  const hist = await a2.history("operate", "m1");
  assert.match(hist[0]!.text, /New chat started - earlier messages are forgotten\./);
  assert.equal(hist.slice(1).map((m) => m.text).join(","), "q2,second");
  await a2.ask({ screen: "operate", text: "q3", mission_id: "m1" });
  assert.equal(s1.opts[2]!.session_id, nextSid);
  const pages = ["mission", "operate", "browser"] as const;
  for (const page of pages) {
    const sid = await a2.currentSessionId(page, "m1");
    assert.ok(sid.startsWith(`assist-${page}-m1-`), `${page} of m1 has a new session, got ${sid}`);
    assert.equal(await a2.currentSessionId(page, "m2"), `assist-${page}-m2`);
  }
  assert.equal(await a2.currentSessionId("team", "m1"), "assist-team-m1");

  // New chat on Team, with or without a mission, moves only Team
  const idsOfPages = () => Promise.all(["m1", "m2", undefined].flatMap((m) => pages.map((page) => a2.currentSessionId(page, m))));
  const before = await idsOfPages();
  const teamOfMission = await a2.newChat("team", "m1");
  assert.notEqual(teamOfMission, "assist-team-m1");
  assert.equal(await a2.currentSessionId("team", "m1"), teamOfMission);
  assert.equal(await a2.currentSessionId("team"), "assist-team");
  assert.deepEqual(await idsOfPages(), before);
  const teamAlone = await a2.newChat("team");
  assert.notEqual(teamAlone, "assist-team");
  assert.equal(await a2.currentSessionId("team"), teamAlone);
  assert.equal(await a2.currentSessionId("team", "m1"), teamOfMission);
  assert.deepEqual(await idsOfPages(), before);
});

test("operate screen sees the attached tabs too; no tab says how to attach one", async () => {
  const s = scripted([JSON.stringify({ say: "ok", patch: null }), JSON.stringify({ say: "ok", patch: null })]);
  const a = createAssist({ runTurn: s.runTurn, browserTabs: () => TABS, context: async () => ({}) });
  await a.ask({ screen: "operate", text: "what tabs?", mission_id: "m1" });
  assert.match(s.prompts[0]!, /node overlord pane x-1-aaaaaa title "Docs"/);
  const b = createAssist({ runTurn: s.runTurn, browserTabs: () => [] });
  await b.ask({ screen: "browser", text: "hi" });
  assert.match(s.prompts[1]!, /No browser tab is attached/);
});

test("R31: reply starts with the Welcome name once; default Kheira; JSON left alone", async () => {
  const dir = fs.mkdtempSync("/tmp/assist-r31-");
  fs.writeFileSync(`${dir}/welcome.json`, JSON.stringify({ name: "Ada" }));
  const s = scripted([JSON.stringify({ say: "done", patch: null }), JSON.stringify({ say: "Ada: again", patch: null }), JSON.stringify({ say: '{"x":1}', patch: null })]);
  const a = createAssistReal({ runTurn: s.runTurn, stateDir: dir, now });
  assert.equal((await a.ask({ screen: "team", text: "1" })).say, "Ada: done");
  assert.equal((await a.ask({ screen: "team", text: "2" })).say, "Ada: again");
  assert.equal((await a.ask({ screen: "team", text: "3" })).say, '{"x":1}');
  const h = await a.history("team");
  assert.equal(h.filter((m) => m.role === "agent")[0]!.text, "Ada: done");
  const b = createAssistReal({ runTurn: scripted([JSON.stringify({ say: "hi", patch: null })]).runTurn });
  assert.equal((await b.ask({ screen: "team", text: "x" })).say, "Kheira: hi");
});

test("R47: assist strips leading owner address and repeated agent prefix", async () => {
  const dir = fs.mkdtempSync("/tmp/assist-r47-");
  fs.writeFileSync(`${dir}/welcome.json`, JSON.stringify({ name: "Overlord" }));
  const s = scripted([
    JSON.stringify({ say: "ngom: hi", patch: null }),
    JSON.stringify({ say: "Cheng, done", patch: null }),
    JSON.stringify({ say: "Overlord: Overlord: x", patch: null }),
    JSON.stringify({ say: "alice: ready", patch: null }),
    JSON.stringify({ say: "Normal reply.", patch: null }),
  ]);
  const a = createAssistReal({ runTurn: s.runTurn, stateDir: dir, now });
  assert.equal((await a.ask({ screen: "team", text: "1" })).say, "Overlord: hi");
  assert.equal((await a.ask({ screen: "team", text: "2" })).say, "Overlord: done");
  assert.equal((await a.ask({ screen: "team", text: "3" })).say, "Overlord: x");
  assert.equal((await a.ask({ screen: "team", text: "4", by: "alice" })).say, "Overlord: ready");
  assert.equal((await a.ask({ screen: "team", text: "5" })).say, "Overlord: Normal reply.");
});

// ---- D12 (v0.10.4, card t_90fcca31) ----
const PANE = { node: "overlord", pane_id: "x-1-aaaaaa" };
const act = (kind: string, extra: Record<string, unknown> = {}) => ({ ...PANE, kind, ...extra });
const ok = (op: { kind: string }) => (op.kind === "snapshot" ? "<untrusted>\nTitle: God's Eye View\nhttps://gev.example.com/map\n[e46] button Live Vessels: OFF\n</untrusted>" : "step 1 click: ok");

test("D12 #4: a valid object followed by an echoed prompt and stray text parses, and its pane_act runs", async () => {
  const echoed = JSON.stringify({ say: "Turning it off.", patch: null, pane_act: act("click", { ref: "e46" }) }) + 'hafenreffer_user\nYou are the overlord assistant.\nAnswer with {"say": "x"} and {} and "}"';
  const s = scripted([echoed, JSON.stringify({ say: "Camera is off now.", patch: null })]);
  const ops: string[] = [];
  const a = createAssist({ runTurn: s.runTurn, paneAct: async (op) => (ops.push(op.kind), ok(op)), browserTabs: () => TABS });
  const r = await a.ask({ screen: "browser", text: "turn off the camera" });
  assert.deepEqual(ops, ["snapshot", "click", "snapshot"]); // the pre-read, the pane_act from the first object, the fresh read
  assert.match(r.say, /Camera is off now\./);
  assert.equal(s.prompts.every((p) => !p.startsWith("Your last answer")), true, "no retry was needed");
});

test("CC6: on operate a broken JSON answer is the native turn's words: no second model call, no pane step from it", async () => {
  const s = scripted(["{broken GARBAGE-TEXT-123", JSON.stringify({ say: "Clicking.", patch: null, pane_act: act("click", { ref: "e1" }) })]);
  const ops: string[] = [];
  const a = createAssist({ runTurn: s.runTurn, paneAct: async (op) => (ops.push(op.kind), ok(op)) });
  const r = await a.ask({ screen: "operate", text: "click it", mission_id: "m1" });
  assert.equal(s.prompts.length, 1);
  assert.deepEqual(ops, []);
  assert.match(r.say, /^\{broken GARBAGE-TEXT-123\n\nNote: no action was run on the screen in this turn\.$/);
});

test("D12 #6: a corrupted follow-up in the step loop gets one retry instead of ending the loop", async () => {
  const s = scripted([
    JSON.stringify({ say: "Reading.", patch: null, pane_act: act("snapshot") }),
    "not json at all",
    JSON.stringify({ say: "Clicking.", patch: null, pane_act: act("click", { ref: "e7" }) }),
    JSON.stringify({ say: "Clicked it; page shows the map.", patch: null }),
    JSON.stringify({ say: "Clicked it; page shows the map.", patch: null }),
  ]);
  const ops: string[] = [];
  const a = createAssist({ runTurn: s.runTurn, paneAct: async (op) => (ops.push(op.kind), ok(op)) });
  const r = await a.ask({ screen: "operate", text: "click it", mission_id: "m1" });
  assert.deepEqual(ops.slice(0, 2), ["snapshot", "click"]);
  assert.match(r.say, /Clicked it/);
});

test("D12 #1: a reply claiming done with zero steps gets the plain note, on the operate and the browser screens", async () => {
  for (const screen of ["operate", "browser"] as const) {
    const s = scripted([JSON.stringify({ say: "Done and confirmed, the camera is off.", patch: null })]);
    const a = createAssist({ runTurn: s.runTurn, paneAct: async (op) => ok(op), ...(screen === "browser" ? { browserTabs: () => [] } : {}) });
    const r = await a.ask({ screen, text: "go to SE asia, turn off the camera", mission_id: "m1" });
    assert.match(r.say, /\n\nNote: no action was run on the screen in this turn\.$/, screen);
    assert.equal(r.acted, undefined);
  }
  // asking for an action and getting a vague reply is also noted; a plain question is not
  const q = scripted([JSON.stringify({ say: "Sure thing.", patch: null }), JSON.stringify({ say: "Three agents.", patch: null })]);
  const a = createAssist({ runTurn: q.runTurn });
  assert.match((await a.ask({ screen: "operate", text: "click Agents", mission_id: "m1" })).say, /Note: no action was run/);
  assert.doesNotMatch((await a.ask({ screen: "operate", text: "how many agents are there?", mission_id: "m1" })).say, /Note:/);
});

test("D12 #1+#2: a successful step plus a fresh snapshot gets no note, shows Checked: <title> <url>, and the agent sees the fresh screen", async () => {
  const s = scripted([
    JSON.stringify({ say: "Turning it off.", patch: null, pane_act: act("click", { ref: "e46" }) }),
    JSON.stringify({ say: "Done, Live Vessels is OFF.", patch: null }),
    JSON.stringify({ say: "Done: the fresh screen shows Live Vessels OFF.", patch: null }),
  ]);
  const a = createAssist({ runTurn: s.runTurn, paneAct: async (op) => ok(op) });
  const r = await a.ask({ screen: "operate", text: "turn off the camera", mission_id: "m1" });
  assert.doesNotMatch(r.say, /Note:/);
  assert.match(r.say, /Checked: God's Eye View https:\/\/gev\.example\.com\/map/);
  assert.match(s.prompts[s.prompts.length - 1]!, /fresh read of the screen taken just now/);
  assert.match(s.prompts[s.prompts.length - 1]!, /Live Vessels: OFF/);
  assert.match(r.say, /fresh screen shows Live Vessels OFF/);
});

test("D12 #3: a failed step is never reported as done", async () => {
  const s = scripted([JSON.stringify({ say: "Clicking.", patch: null, pane_act: act("click", { ref: "e1" }) }), JSON.stringify({ say: "Done, it is switched off.", patch: null })]);
  const a = createAssist({ runTurn: s.runTurn, paneAct: async (op) => { throw new Error("stale_ref e1"); } });
  const r = await a.ask({ screen: "operate", text: "turn it off", mission_id: "m1" });
  assert.match(r.say, /Could not do it: click/);
  assert.match(r.say, /Note: the last step failed, so this is not done\./);
  assert.doesNotMatch(r.say, /Checked:/);
});

test("D12 #3: the chat prompt carries the never-say-done rule", () => {
  assert.match(assistPrompt("operate", "x", {}), /Never say an action is done unless a step in this turn ran and the screen shows the result/);
});

test("D12 #8: a session past the size limit rolls to a fresh runtime session that carries a short summary; the chat log stays one", async () => {
  const s = scripted(Array.from({ length: 6 }, (_, i) => JSON.stringify({ say: `answer ${i}`, patch: null })));
  const a = createAssist({ runTurn: s.runTurn, now, rollAt: 500 });
  await a.ask({ screen: "operate", text: "x".repeat(2400), mission_id: "m1" }); // ~600 estimated: over the limit
  await a.ask({ screen: "operate", text: "next question", mission_id: "m1" });
  assert.equal(s.opts[0]!.session_id, "assist-operate-m1");
  assert.match(s.opts[1]!.session_id, /^assist-operate-m1~r1$/);
  assert.match(s.prompts[1]!, /Conversation so far[\s\S]*answer 0/);
  assert.equal((await a.history("operate", "m1")).length, 4, "one chat log across the roll");
  assert.doesNotMatch(s.prompts[0]!, /Conversation so far/);
});

test("D17: the prompt names the real UI path for opening an app and never invents a menu item", () => {
  const p = assistPrompt("operate", "open the dashboard in the main canvas", {});
  assert.match(p, /Open app button in the header of Main canvas or of Canvas 2/);
  assert.match(p, /pane_open takes canvas main \(Main canvas\) or canvas2 \(Canvas 2\)/);
  assert.match(p, /canvas_show/);
  assert.match(p, /Never invent other menu items/);
});

test("R54: newChat reads real agent name + model from config/welcome and posts one confirmation line in the fresh chat", async () => {
  const dir = fs.mkdtempSync("/tmp/assist-r54-");
  const cfg = path.join(dir, "cfg");
  const state = path.join(dir, "state");
  fs.mkdirSync(path.join(cfg, "agents"), { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(cfg, "agents", "overlord-assist.toml"), 'persona = "a"\nmodel = "deepseek/deepseek-v4"\n');
  fs.writeFileSync(path.join(state, "welcome.json"), JSON.stringify({ name: "Nova" }));
  try {
    const a = createAssistReal({ configDir: cfg, stateDir: state, machineName: () => "ryzen-box", now });
    const info = await a.newChatInfo!("operate", "m1");
    assert.equal(info.agent, "Nova");
    assert.equal(info.machine, "ryzen-box");
    assert.equal(info.model, "deepseek/deepseek-v4");
    assert.equal(info.message.role, "agent");
    assert.equal(
      info.message.text,
      "New chat started - earlier messages are forgotten. Talking to Nova on ryzen-box, model deepseek/deepseek-v4.",
    );
    const hist = await a.history("operate", "m1");
    assert.equal(hist.length, 1);
    assert.equal(hist[0]!.text, info.message.text);

    // When no model is configured anywhere, it reports "model not set"
    const emptyState = path.join(dir, "empty-state");
    fs.mkdirSync(emptyState, { recursive: true });
    const b = createAssistReal({ stateDir: emptyState, machineName: () => "ryzen-box", now });
    const emptyInfo = await b.newChatInfo!("mission");
    assert.equal(emptyInfo.model, null);
    assert.match(emptyInfo.message.text, /Talking to Kheira on ryzen-box, model not set\./);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("D32 (R48): a machine is found by node, member name, name without the bracket part, host name, case-insensitively", () => {
  const ms = [{ node: "n_a", name: "effibit01 (Windows)", host: "EFFIBIT01", online: true }, { node: "n_b", name: "ryzen", online: true }];
  for (const w of ["effibit01", "Effibit01", "effibit01 (Windows)", "EFFIBIT01 (windows)", "n_a"]) assert.equal(findMachine(ms, w)?.node, "n_a", w);
  assert.equal(findMachine(ms, "RYZEN")?.node, "n_b");
  assert.equal(findMachine(ms, "nothere"), undefined);
  assert.equal(findMachine([{ node: "n_c", name: "box (Linux)", online: true }], "box")?.node, "n_c", "name without a host field");
});

test("D32 (R48): the mission agent's work for effibit01 reaches the Team member 'effibit01 (Windows)'", async () => {
  const taken: string[] = [];
  const a = createAssist({
    machines: () => [{ node: "n1", name: "effibit01 (Windows)", online: true }],
    runTurn: async () => JSON.stringify({ say: "ok", take_work: { machine: "effibit01", instruction: "check load" } }),
    work: { take: async (i: { node: string }) => (taken.push(i.node), { task_id: "t1", moved_to_running: false, was: "running" }), stop: async () => 0, status: () => "" } as never,
    missionBrief: async () => "brief",
  } as never);
  const r = await a.ask({ screen: "operate", mission_id: "m1", text: "task effibit01 to check load", to: "mission" });
  assert.doesNotMatch(r.say, /No machine called/);
});

test("D32: postMissionChatLine puts a line in the mission's current chat session once", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "d32-"));
  try {
    assert.equal(await postMissionChatLine(dir, "m9", "I could not plan this mission: x."), true);
    assert.equal(await postMissionChatLine(dir, "m9", "I could not plan this mission: x."), false);
    const a = createAssist({ stateDir: dir, agentName: () => "" });
    const h = await a.history("mission", "m9");
    assert.equal(h.length, 1);
    assert.equal(h[0]!.role, "agent");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("R57: a raw n_ node id is never a picker label; offline machines are listed apart", async () => {
  const raw = "n_zdccf6cctgfx3lto5fz4dih5q";
  const a = createAssist({ runTurn: async () => "", machines: () => [
    { node: raw, online: true },
    { node: "n_u2u7650000000", name: "Ryzen desktop", online: true },
    { node: "old-box", name: "Old box", online: false },
  ] });
  const t = await a.talkTargets!();
  assert.deepEqual(t.map((x) => x.label), ["Machine (unnamed)", "Ryzen desktop"]);
  assert.ok(t.every((x) => !/n_[a-z0-9]{8,}/.test(x.name) && !/n_[a-z0-9]{8,}/.test(x.label ?? "")));
  assert.deepEqual((await a.offlineTargets!()).map((x) => [x.to, x.label, x.online]), [["machine:old-box", "Old box", false]]);
});

test("R57: a machine's job line comes from the mission's work status, not a made-up 'idle'", async () => {
  const seen: Array<[string, string | undefined]> = [];
  const a = createAssist({
    runTurn: async () => "",
    machines: () => [{ node: "n_a", name: "Ryzen desktop", online: true }, { node: "n_b", name: "Linux minion", online: true }],
    work: { take: async () => ({ task_id: "t", moved_to_running: false }), stop: async () => 0, status: (m, node) => { seen.push([m, node]); return node === "n_a" ? "watching “Track SQ321” every 5 min" : ""; } },
  });
  const t = await a.talkTargets!("m-1");
  assert.equal(t.find((x) => x.node === "n_a")?.job, "watching “Track SQ321” every 5 min");
  assert.equal(t.find((x) => x.node === "n_b")?.job, undefined);
  assert.deepEqual(seen.map((x) => x[0]), ["m-1", "m-1"]);
});

// --- v0.10.15: D38 (hand a named machine's step to its agent), D39 (the answer comes back whole), R69 (plain replies), operate context ---
const BRIEF = [
  "Mission: testrun 4 (draft)",
  "Objective: Step 1: ask effibit01 agent to open Mission Control. Step 2: agents page. Step 3: get Scout's model. Step 4: reply to overlord.",
  "Plan steps (machine = assignee):",
  "  (no plan yet)",
].join("\n");
const MACHINES = [{ node: "n_eff", name: "effibit01 (Windows)", online: true }, { node: "n-local", name: "main machine", online: true }];
function workDeps(takes: Array<{ node: string; wait?: boolean; instruction: string }>, answer: string) {
  return {
    take: async (i: { node: string; wait?: boolean; request: { instruction: string } }) => {
      takes.push({ node: i.node, ...(i.wait !== undefined ? { wait: i.wait } : {}), instruction: i.request.instruction });
      return { task_id: "t1", moved_to_running: true, was: "draft", done: Promise.resolve({ text: answer, outcome: "done" as const }) };
    },
    stop: async () => 0,
    status: () => "",
  };
}

test("operate: the selected mission's objective and steps reach the helper (never 'the snapshot is empty')", async () => {
  const s = scripted([JSON.stringify({ say: "ok", patch: null })]);
  const a = createAssist({ runTurn: s.runTurn, now, missionBrief: () => BRIEF });
  await a.ask({ screen: "operate", text: "run mission testrun 4", mission_id: "m1" });
  assert.match(s.prompts[0]!, /Objective: Step 1: ask effibit01 agent to open Mission Control/);
  assert.doesNotMatch(s.prompts[0]!, /Mission snapshot: \{\}/);
});

test("D38: a mission step that names effibit01 is handed to that agent with take_work; the helper never opens a pane on n-local for it", async () => {
  const takes: Array<{ node: string; wait?: boolean; instruction: string }> = [];
  const long = `Mission Control is open. ${"The agents page lists Scout on nous:deepseek/deepseek-v4-pro. ".repeat(60)}END`;
  assert.ok(long.length > 2000);
  const s = scripted([
    JSON.stringify({ say: "Handing step 1 to effibit01.", take_work: { machine: "effibit01", instruction: "open Mission Control" } }),
    JSON.stringify({ say: "Step 1 is done on effibit01.", patch: null }),
  ]);
  const panes: unknown[] = [];
  const a = createAssist({ runTurn: s.runTurn, now, stateDir: fs.mkdtempSync(path.join(os.tmpdir(), "as-")), missionBrief: () => BRIEF, machines: () => MACHINES, work: workDeps(takes, long), paneAct: async (op) => (panes.push(op), "") });
  const r = await a.ask({ screen: "operate", text: "run mission testrun 4", mission_id: "m1" });
  assert.deepEqual(takes, [{ node: "n_eff", wait: true, instruction: "open Mission Control" }]);
  assert.equal(panes.length, 0, "no pane_open / pane_act on the overlord for a step that belongs to effibit01");
  assert.match(s.prompts[0]!, /names the agent of: effibit01/);
  assert.match(s.prompts[1]!, /effibit01 \(Windows\): answered/);
  assert.match(r.say, /Step 1 is done/);
  assert.doesNotMatch(r.say, /no action was run/i, "the step really ran on effibit01: no evidence note says otherwise");
  // D39: the machine agent's answer is in the chat, whole, as its own message, before the helper's line
  const hist = await a.history("operate", "m1");
  const msg = hist.find((m) => m.role === "agent" && /^effibit01 \(Windows\): /.test(m.text));
  assert.ok(msg, "the machine agent's message is in the chat");
  assert.ok(msg!.text.endsWith("END"), "the long answer is not cut");
  assert.ok(msg!.text.length > 2000);
});

test("D38: an offline or unknown machine is told to the helper, which tells the owner; nothing is run", async () => {
  const takes: Array<{ node: string; instruction: string }> = [];
  const s = scripted([JSON.stringify({ say: "x", take_work: { machine: "ghost", instruction: "do it" } }), JSON.stringify({ say: "I do not know a machine called ghost.", patch: null })]);
  const a = createAssist({ runTurn: s.runTurn, now, missionBrief: () => BRIEF, machines: () => MACHINES, work: workDeps(takes, "") });
  const r = await a.ask({ screen: "operate", text: "go", mission_id: "m1" });
  assert.equal(takes.length, 0);
  assert.match(s.prompts[1]!, /No machine called ghost/);
  assert.match(r.say, /ghost/);
});

test("D39: the mission agent's tell_machine answer reaches the chat whole (it was cut to 200 characters)", async () => {
  const long = `Scout runs on nous:deepseek/deepseek-v4-pro. ${"detail ".repeat(400)}END`;
  const told: string[] = [];
  const s = scripted([JSON.stringify({ say: "asking", tell_machine: { machine: "effibit01", text: "which model is Scout?" } }), JSON.stringify({ say: "Scout uses deepseek." })]);
  const a = createAssist({ runTurn: s.runTurn, now, agentName: () => "Kheira", missionBrief: () => BRIEF, machines: () => MACHINES, machineTurn: async (_n, t) => (told.push(t), long) });
  await a.ask({ screen: "operate", text: "ask effibit01", mission_id: "m1", to: "mission" });
  assert.match(s.prompts[1]!, /END/);
  const hist = await a.history("operate", "m1");
  const msg = hist.find((m) => /^effibit01 \(Windows\): /.test(m.text));
  assert.ok(msg && msg.text.endsWith("END") && msg.text.length > 2000);
});

test("R69: every agent prompt carries the plain-reply rule (helper, mission agent, machine agent)", async () => {
  const rule = /Follow the reply style in your rules\./;
  assert.match(assistPrompt("operate", "hi", {}), rule);
  assert.match(missionAgentPrompt("brief", "hi"), rule);
  assert.match(workPreamble(), rule);
  assert.equal(withPlainRule("hi"), `${PLAIN_REPLY}\n\nhi`);
  assert.equal(withPlainRule(`${PLAIN_REPLY}\n\nhi`), `${PLAIN_REPLY}\n\nhi`, "never added twice");
  assert.equal(withPlainRule("check", "work:w_1"), "check", "a watch check answers JSON and is left as it is");
});

test("namedMachines finds @name, 'ask X agent' and 'X agent' against D32 names", () => {
  const got = namedMachines("Step 1: ask effibit01 agent to open it. Then @main machine", MACHINES).map((m) => m.node);
  assert.deepEqual(got, ["n_eff"]);
});

// ---- shared helpers for merged assist_* tests ----

function tmpDir(t: TestContext, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const tmpFiles = (dir: string): string[] =>
  fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith(".tmp") || f.includes("tmp"));

function timingLine(logs: string[]): Record<string, unknown> {
  for (const raw of logs) {
    try {
      const p = JSON.parse(raw) as Record<string, unknown>;
      if (p.msg === "assist timing") return p;
    } catch {
      // not a JSON line
    }
  }
  return {};
}

// ---- R162 + R163: EPERM rename retry & fallback (merged from assist_eperm_r162.test.ts) ----

function failingIo(failures: number, opts?: { inPlaceFails?: boolean }) {
  let left = failures;
  const calls = { rename: 0 };
  const eperm = (from: string, to: string) =>
    Object.assign(new Error(`EPERM: operation not permitted, rename '${from}' -> '${to}'`), { code: "EPERM" });
  return {
    calls,
    options: {
      retry: { tries: 10, delayMs: () => 0 },
      io: {
        rename: async (from: string, to: string) => {
          calls.rename++;
          if (left > 0) {
            left--;
            throw eperm(from, to);
          }
          await fs.promises.rename(from, to);
        },
        renameSync: (from: string, to: string) => {
          calls.rename++;
          if (left > 0) {
            left--;
            throw eperm(from, to);
          }
          fs.renameSync(from, to);
        },
        ...(opts?.inPlaceFails
          ? {
              writeFile: async (p: string) => {
                throw eperm(p, p);
              },
            }
          : {}),
      },
    },
  };
}

const savedText = (dir: string) => JSON.stringify(readAssistChatsSync(dir));

test("rename over the chat file fails with EPERM twice: ask answers normally, history saved, no temp left", async (t) => {
  const dir = tmpDir(t, "assist-eperm-a-");
  t.after(() => setAssistWriteOptionsForTest({}));
  const fake = failingIo(2);
  setAssistWriteOptionsForTest(fake.options);
  const a = createAssist({ stateDir: dir, runTurn: async () => '{"say":"Saved it to memory.","patch":null}' });
  const out = await a.ask({ screen: "operate", text: "save what you did today as memory" });
  assert.equal(out.say, "Saved it to memory.");
  assert.ok(fake.calls.rename >= 3);
  assert.match(savedText(dir), /save what you did today as memory/);
  assert.match(savedText(dir), /Saved it to memory/);
  assert.deepEqual(tmpFiles(dir), []);
});

test("rename always EPERM: the in-place fallback still saves the chat file and the answer is normal", async (t) => {
  const dir = tmpDir(t, "assist-eperm-b-");
  t.after(() => setAssistWriteOptionsForTest({}));
  setAssistWriteOptionsForTest(failingIo(Infinity).options);
  const a = createAssist({ stateDir: dir, runTurn: async () => '{"say":"Hello there.","patch":null}' });
  const out = await a.ask({ screen: "operate", text: "hello" });
  assert.equal(out.say, "Hello there.");
  assert.match(savedText(dir), /Hello there\./);
  assert.deepEqual(tmpFiles(dir), []);
});

test("nothing can be saved at all: the owner gets one plain line, never the raw EPERM text; the failure is logged", async (t) => {
  const dir = tmpDir(t, "assist-eperm-c-");
  t.after(() => setAssistWriteOptionsForTest({}));
  setAssistWriteOptionsForTest(failingIo(Infinity, { inPlaceFails: true }).options);
  const logged: string[] = [];
  const a = createAssist({ stateDir: dir, saveRetryMs: 0, log: (l) => logged.push(l), runTurn: async () => '{"say":"Done.","patch":null}' });
  const out = await a.ask({ screen: "operate", text: "save my memory" });
  assert.equal(out.say, SAVE_FAILED_LINE);
  assert.doesNotMatch(JSON.stringify(out), /EPERM|rename|\.tmp/);
  assert.ok(logged.some((l) => /EPERM/.test(l)), "the real error is logged");
  assert.deepEqual(tmpFiles(dir), []);
});

test("the agent's answer saved after the turn fails to save: the owner still gets the answer, not the error", async (t) => {
  const dir = tmpDir(t, "assist-eperm-d-");
  t.after(() => setAssistWriteOptionsForTest({}));
  const a = createAssist({
    stateDir: dir,
    saveRetryMs: 0,
    log: () => {},
    runTurn: async () => {
      setAssistWriteOptionsForTest(failingIo(Infinity, { inPlaceFails: true }).options);
      return '{"say":"Here you go.","patch":null}';
    },
  });
  const out = await a.ask({ screen: "operate", text: "hi" });
  assert.equal(out.say, "Here you go.");
});

test("R163: New chat with the sessions-map write failing with EPERM twice still switches and shows an empty chat", async (t) => {
  const dir = tmpDir(t, "assist-eperm-e-");
  t.after(() => setAssistWriteOptionsForTest({}));
  const a = createAssistReal({ stateDir: dir, agentName: () => "Kheira", runTurn: async () => '{"say":"old answer","patch":null}' });
  await a.ask({ screen: "operate", text: "old question" });
  assert.ok((await a.history("operate")).length >= 2);
  const fake = failingIo(2);
  setAssistWriteOptionsForTest(fake.options);
  const res = await a.newChatInfo!("operate");
  assert.ok(fake.calls.rename >= 3, "the sessions write hit the EPERM and retried");
  assert.notEqual(res.session_id, "assist-operate");
  setAssistWriteOptionsForTest({});
  const after = await a.history("operate");
  assert.equal(after.length, 1, "only the New chat line");
  assert.match(after[0]!.text, /New chat started/);
  assert.doesNotMatch(JSON.stringify(after), /old question|old answer/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "assist-sessions.json"), "utf8"))["assist-operate"], res.session_id);
  assert.deepEqual(tmpFiles(dir), []);
});

test("R163: New chat while nothing can be written still answers with the new session id (no error), and that id works with an explicit session", async (t) => {
  const dir = tmpDir(t, "assist-eperm-f-");
  t.after(() => setAssistWriteOptionsForTest({}));
  const a = createAssist({ stateDir: dir, saveRetryMs: 0, log: () => {}, runTurn: async () => '{"say":"fresh","patch":null}' });
  await a.ask({ screen: "operate", text: "old question" });
  setAssistWriteOptionsForTest(failingIo(Infinity, { inPlaceFails: true }).options);
  const res = await a.newChatInfo!("operate");
  setAssistWriteOptionsForTest({});
  assert.match(res.session_id, /^assist-operate-/);
  assert.deepEqual(await a.history("operate", undefined, res.session_id), [], "nothing from the old chat");
  const out = await a.ask({ screen: "operate", text: "new question", session_id: res.session_id });
  assert.equal(out.say, "fresh");
  const h = await a.history("operate", undefined, res.session_id);
  assert.deepEqual(h.map((m) => m.text), ["new question", "fresh"]);
});

test("postMissionChatLine retries the rename too (EPERM twice) and leaves no temp file", async (t) => {
  const dir = tmpDir(t, "assist-eperm-g-");
  t.after(() => setAssistWriteOptionsForTest({}));
  const fake = failingIo(2);
  setAssistWriteOptionsForTest(fake.options);
  assert.equal(await postMissionChatLine(dir, "m1", "hello from the mission"), true);
  assert.match(savedText(dir), /hello from the mission/);
  assert.equal(fake.calls.rename, 3);
  assert.deepEqual(tmpFiles(dir), []);
});

// ---- v1.0.12: bare stop ends exploring (merged from assist_explore_stop.test.ts) ----

const EXPLORE_PANE: ExplorePaneRow = { pane_id: "p-gev", app: "http://127.0.0.1:42003", title: "God's Eye View", owner_opened: true, in_canvas: true };
const EXPLORE_MACHINES = [
  { node: "ryzen", name: "ryzen", online: true },
  { node: "effibit01", name: "effibit01", online: true },
];
const EXPLORE_ASK = "explore God's Eye View for 15 minutes";

function exploring(log: string[]) {
  let active = false;
  const session: ExploreSessionPort = {
    panes: () => [EXPLORE_PANE],
    async start(p) {
      log.push("start");
      active = true;
      return { session_id: "lr-1", pane_id: p.pane_id, app: "God's Eye View", ends_at: new Date(Date.now() + 15 * 60_000).toISOString(), minutes: 15 };
    },
    status: () => ({ active, steps: 1 }),
    async finish(_id, o) {
      log.push(`finish save=${o?.save !== false}`);
      active = false;
      return { saved: [], steps: 1, refused: 0 };
    },
  };
  return createExploreChat({
    session,
    setTimer: () => () => undefined,
    turn: (req) => {
      log.push(`turn ${req.session_id}`);
      return new Promise(() => undefined);
    },
    cancel: (sid) => void log.push(`cancel ${sid}`),
  });
}

async function until(f: () => boolean, ms = 3000): Promise<void> {
  const t0 = Date.now();
  while (!f()) {
    if (Date.now() - t0 > ms) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
}

test("the stop words: bare stop, stop it, stop exploring; nothing longer", () => {
  for (const t of ["stop", "Stop.", " stop it! ", "stop exploring", "Stop exploring.", "please stop"]) assert.equal(isExploreStop(t), true, t);
  for (const t of ["stop the watch", "don't stop", "stop exploring and open the map", "explore God's Eye View", "", "/stop"]) assert.equal(isExploreStop(t), false, t);
  assert.equal(stopExploringTurn("stop", "chat:nothing-running"), null, "no exploring on this node: the turn goes on as before");
});

test("overlord chat, this machine: 'stop' ends the exploring, cancels the agent turn and posts one plain line", async () => {
  const log: string[] = [];
  const explore = exploring(log);
  const helper: string[] = [];
  const machine: string[] = [];
  const a = createAssistReal({
    runTurn: async (p) => (helper.push(p), '{"say":"helper"}'),
    machines: () => EXPLORE_MACHINES,
    machineTurn: async (n, p) => (machine.push(`${n}: ${p}`), "machine answer"),
    exploreChat: async ({ node, text, session_id }) => (node === "ryzen" ? explore({ text, session_id }) : null),
  });
  const running = a.ask({ screen: "operate", text: EXPLORE_ASK, to: "machine:ryzen" });
  const sid = await a.currentSessionId("operate");
  const key = `chat:${sid}:ryzen`;
  await until(() => isExploring(key) && log.includes(`turn ${key}`));

  const stop = await a.ask({ screen: "operate", text: "stop", to: "machine:ryzen" });
  assert.match(stop.say, /^Stopped exploring God's Eye View as you asked/);
  assert.equal(isExploring(key), false, "the exploring session ended");
  assert.ok(log.includes(`cancel ${key}`), `the agent turn was cancelled: ${log.join(" | ")}`);
  assert.ok(log.includes("finish save=false"), "nothing more saved");
  await running;
  const h = await a.history("operate");
  assert.deepEqual(h.map((m) => `${m.role}: ${m.text}`), [`owner: ${EXPLORE_ASK}`, "owner: stop", `agent: ${stop.say}`], "one line after the stop, none from the explore request");
  assert.deepEqual(helper, [], "the stop never reached the helper's model");
  assert.deepEqual(machine, [], "nor the machine's agent");
});

test("overlord chat helper (no Talk-to): 'stop exploring' ends this chat's exploring too", async () => {
  const log: string[] = [];
  const explore = exploring(log);
  const helper: string[] = [];
  const a = createAssistReal({
    runTurn: async (p) => (helper.push(p), '{"say":"helper"}'),
    machines: () => EXPLORE_MACHINES,
    machineTurn: async () => "machine answer",
    exploreChat: async ({ node, text, session_id }) => (node === "ryzen" ? explore({ text, session_id }) : null),
  });
  const running = a.ask({ screen: "operate", text: EXPLORE_ASK, to: "machine:ryzen" });
  const key = `chat:${await a.currentSessionId("operate")}:ryzen`;
  await until(() => isExploring(key));
  const stop = await a.ask({ screen: "operate", text: "stop exploring" });
  assert.match(stop.say, /^Stopped exploring God's Eye View/);
  assert.equal(isExploring(key), false);
  assert.ok(log.includes(`cancel ${key}`));
  await running;
  assert.deepEqual(helper, []);
});

test("overlord chat, without exploring: 'stop' goes the ordinary way (helper turn, machine turn)", async () => {
  const helper: string[] = [];
  const machine: string[] = [];
  const a = createAssistReal({
    runTurn: async (p) => (helper.push(p), '{"say":"Nothing is running."}'),
    machines: () => EXPLORE_MACHINES,
    machineTurn: async (n, p) => (machine.push(`${n}: ${p}`), "Nothing to stop."),
    exploreChat: async () => null,
  });
  const h = await a.ask({ screen: "operate", text: "stop" });
  assert.equal(helper.length, 1, "the helper's model got the message");
  assert.doesNotMatch(h.say, /Stopped exploring/);
  const m = await a.ask({ screen: "operate", text: "stop", to: "machine:effibit01" });
  assert.deepEqual(machine, ["effibit01: stop"]);
  assert.match(m.say, /Nothing to stop/);
});

test("overlord chat, another machine (a minion's node explores): the stop is sent there and one line comes back", async () => {
  const log: string[] = [];
  const explore = exploring(log);
  const sent: string[] = [];
  const minion = async (prompt: string, session_id: string): Promise<string> => stopExploringTurn(prompt, session_id) ?? (await explore({ text: prompt, session_id })) ?? `plain: ${prompt}`;
  const a = createAssistReal({
    runTurn: async () => '{"say":"helper"}',
    machines: () => EXPLORE_MACHINES,
    machineTurn: async (n, p, s) => (sent.push(`${n}: ${p}`), n === "effibit01" ? minion(p, s) : "main"),
    exploreChat: async () => null,
  });
  const running = a.ask({ screen: "operate", text: EXPLORE_ASK, to: "machine:effibit01" });
  const key = `chat:${await a.currentSessionId("operate")}:effibit01`;
  await until(() => isExploring(key));
  const stop = await a.ask({ screen: "operate", text: "stop it", to: "machine:effibit01" });
  assert.match(stop.say, /^Stopped exploring God's Eye View as you asked/);
  assert.equal(isExploring(key), false);
  assert.ok(log.includes(`cancel ${key}`));
  assert.deepEqual(sent, [`effibit01: ${EXPLORE_ASK}`, "effibit01: stop it"]);
  await running;
  const h = await a.history("operate");
  assert.equal(h.filter((m) => m.role === "agent").length, 1, "one line, the session's own");
});

// ---- R200 F2, F3 & F1: shared stubDeps (merged from assist_parallel_r200, assist_recall_r200, assist_timing_r200) ----

const sleep = <T,>(ms: number, v: T): Promise<T> => new Promise((r) => setTimeout(() => r(v), ms));

interface Seen {
  prompt: string;
  session_id: string;
  recall_text: unknown;
}

function stubDeps(
  t: TestContext,
  replies: string[],
  o: { ms?: number; briefMs?: number; onTurn?: (prompt: string) => void; extra?: Record<string, unknown> } = {},
) {
  const dir = tmpDir(t, "assist-stub-r200-");
  const seen: Seen[] = [];
  const calls: Record<string, number> = {};
  const logs: string[] = [];
  const count = (k: string) => (calls[k] = (calls[k] ?? 0) + 1);
  const wait = <T,>(v: T, ms = o.ms ?? 0): Promise<T> | T => (ms > 0 ? sleep(ms, v) : v);
  const deps = {
    stateDir: dir,
    agentName: () => "",
    runTurn: async (prompt: string, opts: { session_id: string; profile: string; recall_text?: string }) => {
      o.onTurn?.(prompt);
      seen.push({ prompt, session_id: opts.session_id, recall_text: opts.recall_text });
      return replies[Math.min(seen.length - 1, replies.length - 1)] ?? '{"say":"OK","patch":null}';
    },
    context: async () => (count("context"), wait({ mission: "m1", steps: [], machines_online: [] })),
    missionMachine: async () => (count("missionMachine"), wait(null)),
    mainNode: async () => (count("mainNode"), wait("n-local")),
    browserTabs: async () => (count("browserTabs"), wait([])),
    missionBrief: async () => (count("missionBrief"), wait(o.ms !== undefined ? "Mission: BRIEF_MARKER_R200" : "", o.briefMs ?? o.ms ?? 0)),
    machines: async () => (count("machines"), wait([{ node: "n-ryzen", name: "Ryzen", online: true }])),
    machineTasks: async () => (count("machineTasks"), wait([])),
    browserStatus: async () => (count("browserStatus"), wait(null)),
    work: {
      open: async () => true,
      take: async () => ({ task_id: "t1", moved_to_running: false }),
      stop: async () => 0,
      status: () => "",
    },
    log: (line: string) => logs.push(line),
    ...o.extra,
  };
  return { deps, seen, calls, logs };
}

test("R200 F2: with 400 ms stub lookups the stage before the model call is under 600 ms, not their sum", async (t) => {
  let t0 = 0;
  let pre = -1;
  const { deps, logs } = stubDeps(t, [], {
    ms: 400,
    onTurn: () => {
      if (pre < 0) pre = performance.now() - t0;
    },
  });
  const assist = createAssist(deps as never);
  t0 = performance.now();
  const res = await assist.ask({ screen: "operate", mission_id: "m1", text: "what is going on" });
  assert.equal(res.say, "OK");
  t.diagnostic(`pre-model stage: ${Math.round(pre)} ms (8 lookups of 400 ms each, sum 3200 ms)`);
  assert.ok(pre >= 0, "the model call ran");
  assert.ok(pre < 600, `the stage before the model call took ${Math.round(pre)} ms (expected under 600 ms)`);
  const line = timingLine(logs);
  assert.equal(typeof line.pre_model_ms, "number", "the assist timing line carries pre_model_ms");
  assert.ok((line.pre_model_ms as number) < 600, `pre_model_ms ${String(line.pre_model_ms)}`);
});

test("R200 F2: a 2 s lookup is left out of the prompt and the turn goes on", async (t) => {
  let t0 = 0;
  let pre = -1;
  let prompt = "";
  const { deps } = stubDeps(t, [], {
    ms: 10,
    briefMs: 2000,
    onTurn: (p) => {
      if (pre < 0) pre = performance.now() - t0;
      prompt = p;
    },
  });
  const assist = createAssist(deps as never);
  t0 = performance.now();
  const res = await assist.ask({ screen: "operate", mission_id: "m1", text: "what is going on" });
  assert.equal(res.say, "OK");
  t.diagnostic(`pre-model stage with one 2 s lookup: ${Math.round(pre)} ms`);
  assert.ok(pre < 1000, `the turn waited ${Math.round(pre)} ms for a slow lookup (limit 500 ms)`);
  assert.ok(!prompt.includes("BRIEF_MARKER_R200"), "the slow mission brief is not in the prompt");
});

test("R200 F2: a fast lookup still reaches the prompt", async (t) => {
  let prompt = "";
  const { deps } = stubDeps(t, [], { ms: 10, onTurn: (p) => (prompt = p) });
  const assist = createAssist(deps as never);
  await assist.ask({ screen: "operate", mission_id: "m1", text: "what is going on" });
  assert.ok(prompt.includes("BRIEF_MARKER_R200"), "the mission brief is in the prompt");
});

test("R200 F2: no mission selected: the mission lookups are skipped", async (t) => {
  const { deps, calls } = stubDeps(t, [], { ms: 10 });
  const assist = createAssist(deps as never);
  await assist.ask({ screen: "operate", text: "hello there" });
  for (const k of ["context", "missionMachine", "mainNode", "missionBrief", "machineTasks"]) assert.equal(calls[k] ?? 0, 0, `${k} is not asked without a mission`);
});

test("R200 F2: machines and browser status are read once for two turns within 10 s", async (t) => {
  const { deps, calls } = stubDeps(t, [], { ms: 10 });
  const assist = createAssist(deps as never);
  await assist.ask({ screen: "operate", mission_id: "m1", text: "first" });
  await assist.ask({ screen: "operate", mission_id: "m1", text: "second" });
  assert.equal(calls.machines, 1, "machines read once");
  assert.equal(calls.browserStatus, 1, "browser status read once");
  assert.equal(calls.missionBrief, 2, "the mission brief is read fresh every turn");
});

// ---- R200 F6: rules in system prompt (merged from assist_prompt_r200.test.ts) ----

function cfgWithRules(t: TestContext): string {
  const cfg = tmpDir(t, "r200f6-cfg-");
  fs.mkdirSync(path.join(cfg, "agents"));
  fs.writeFileSync(path.join(cfg, "agents", "overlord.toml"), 'persona = "p"\nrole = "overlord"\nmodel = "m1"\ntoolsets = ["memory"]\n');
  ensureOverlordAgentProfiles(cfg);
  return cfg;
}
function cfgWithoutRules(t: TestContext): string {
  const cfg = tmpDir(t, "r200f6-old-");
  fs.mkdirSync(path.join(cfg, "agents"));
  fs.writeFileSync(path.join(cfg, "agents", "overlord-assist.toml"), `persona = ${JSON.stringify(ASSIST_PERSONA)}\nrole = "assistant"\nmodel = "m1"\ntoolsets = ["pane"]\n`);
  return cfg;
}
const RULES = { PLAIN_REPLY, PANE_HELP, HANDOFF_HELP };

test("R200 F6: assistPrompt leaves the fixed rules out when the system prompt holds them, and keeps them otherwise", () => {
  const extras = { machines: ["effibit01 (online)"], named: ["effibit01"] };
  const full = assistPrompt("operate", "hi", {}, undefined, [], undefined, [], undefined, [], extras);
  for (const [n, r] of Object.entries(RULES)) assert.ok(full.includes(r), `the full message still carries ${n}`);
  const slim = assistPrompt("operate", "hi", {}, undefined, [], undefined, [], undefined, [], { ...extras, rulesInSystem: true });
  for (const [n, r] of Object.entries(RULES)) assert.ok(!slim.includes(r), `the slim message has no ${n}`);
  assert.match(slim, /Machines of this fleet: effibit01 \(online\)\./);
  assert.match(slim, /names the agent of: effibit01/);
  assert.match(slim, /Owner: hi/);
  assert.match(slim, /Answer with JSON only/);
});

test("R200 F6: a plain chat turn's user message is under 1.5k chars and does not carry the rules; the system prompt has them once", async (t) => {
  const cfg = cfgWithRules(t);
  const state = tmpDir(t, "r200f6-state-");
  const persona = /^persona = (".*")$/m.exec(fs.readFileSync(path.join(cfg, "agents", "overlord-assist.toml"), "utf8"))![1]!;
  const system = JSON.parse(persona) as string;
  for (const [n, r] of Object.entries(RULES)) assert.equal(system.split(r).length - 1, 1, `the system prompt holds ${n} once`);
  const s = scripted([JSON.stringify({ say: "Hello.", patch: null })]);
  const logs: string[] = [];
  const a = createAssist({ runTurn: s.runTurn, now, stateDir: state, configDir: cfg, log: (l: string) => logs.push(l) });
  const r = await a.ask({ screen: "operate", text: "hi" });
  assert.equal(r.say, "Hello.");
  const p = s.prompts[0]!;
  assert.ok(p.length < 1500, `user message is ${p.length} chars:\n${p}`);
  for (const [n, rule] of Object.entries(RULES)) assert.ok(!p.includes(rule), `the user message carries no ${n}`);
  assert.match(p, /\n\nhi$/); // CC6: the owner's words follow the note
  const tl = timingLine(logs);
  assert.equal(tl.prompt_chars, p.length, "the assist timing line says how big the message was");
  assert.equal(tl.rules_in_system, 1);
});

test("R200 F6: a profile without the rules keeps the full message (before/after sizes from the assist timing line)", async (t) => {
  const oldCfg = cfgWithoutRules(t);
  const newCfg = cfgWithRules(t);
  const state = tmpDir(t, "r200f6-state-");
  const sizes: Record<string, number> = {};
  for (const [label, cfg] of [["before", oldCfg], ["after", newCfg]] as const) {
    const s = scripted([JSON.stringify({ say: "Hello.", patch: null })]);
    const logs: string[] = [];
    const a = createAssist({ runTurn: s.runTurn, now, stateDir: path.join(state, label), configDir: cfg, log: (l: string) => logs.push(l) });
    await a.ask({ screen: "operate", text: "hi" });
    const tl = timingLine(logs);
    sizes[label] = Number(tl.prompt_chars);
    if (label === "before") {
      for (const [n, r] of Object.entries(RULES).filter(([n]) => n !== "HANDOFF_HELP")) assert.ok(s.prompts[0]!.includes(r), `the old profile still gets ${n} in the message`);
      assert.equal(tl.rules_in_system, 0);
    }
  }
  const line = `R200 F6 assist timing prompt_chars before=${sizes.before} after=${sizes.after}`;
  t.diagnostic(line);
  console.log(line);
  assert.ok(sizes.after! < 1500 && sizes.after! * 3 < sizes.before!, JSON.stringify(sizes));
});

test("R200 F6: with the rules in the system prompt the pane_act loop still runs: snapshot, click by ref, plain answer", async (t) => {
  const cfg = cfgWithRules(t);
  const state = tmpDir(t, "r200f6-state-");
  const pane = { node: "n_min", pane_id: "p1" };
  const s = scripted([
    JSON.stringify({ say: "Reading the page.", patch: null, pane_act: { ...pane, kind: "snapshot" } }),
    JSON.stringify({ say: "Clicking Agents.", patch: null, pane_act: { ...pane, kind: "click", ref: "e7", intent: "open Agents" } }),
    JSON.stringify({ say: "I clicked Agents; the page now shows Nine agents.", patch: null }),
  ]);
  const ops: Array<Record<string, unknown>> = [];
  const a = createAssist({
    runTurn: s.runTurn, now, stateDir: state, configDir: cfg,
    paneAct: async (op) => (ops.push(op), op.kind === "snapshot" ? '<untrusted source="pane">[e7] link "Agents"</untrusted>' : "step 1 click: ok (Agents)"),
  });
  const r = await a.ask({ screen: "operate", text: "Click Agents in the left menu", mission_id: "m1" });
  assert.deepEqual(ops.map((o) => [o.kind, o.ref]), [["snapshot", undefined], ["click", "e7"], ["snapshot", undefined]]);
  for (const p of s.prompts) assert.ok(!p.includes(PANE_HELP), "no follow-up repeats the pane rules");
  assert.match(s.prompts[1]!, /Owner: Click Agents in the left menu/);
  assert.match(r.say, /^I clicked Agents; the page now shows Nine agents\./);
  assert.equal(r.acted?.op.kind, "click");
});

test("R200 F6: with the rules in the system prompt a hand-off still goes out as ONE take_work with every step", async (t) => {
  const cfg = cfgWithRules(t);
  const state = tmpDir(t, "r200f6-state-");
  const STEPS = ["open the console", "read the model", "clean up"];
  const takes: Array<{ node: string; steps?: string[] }> = [];
  const s = scripted([
    JSON.stringify({ say: "Handing the steps to effibit01.", take_work: { machine: "effibit01", instruction: "the steps", steps: STEPS } }),
    JSON.stringify({ say: "effibit01 did the steps.", patch: null }),
  ]);
  const a = createAssist({
    runTurn: s.runTurn, now, stateDir: state, configDir: cfg,
    missionBrief: () => "Mission: t\nObjective: ask effibit01 agent to open the console, read the model, clean up.",
    machines: () => [{ node: "n_eff", name: "effibit01 (Windows)", online: true }, { node: "n-local", name: "main machine", online: true }],
    work: {
      take: async (i: { node: string; request: { instruction: string; steps?: string[] } }) => {
        takes.push({ node: i.node, ...(i.request.steps ? { steps: i.request.steps } : {}) });
        return { task_id: "t1", moved_to_running: true, was: "draft", done: Promise.resolve({ text: "ok", outcome: "done" as const }) };
      },
      stop: async () => 0,
      status: () => "",
    },
  });
  const r = await a.ask({ screen: "operate", text: "run the mission", mission_id: "m1" });
  assert.equal(takes.length, 1);
  assert.equal(takes[0]!.node, "n_eff");
  assert.deepEqual(takes[0]!.steps, STEPS);
  assert.ok(!s.prompts[0]!.includes(HANDOFF_HELP), "the hand-off rule is in the system prompt, not the message");
  assert.match(s.prompts[0]!, /Machines of this fleet: .*effibit01/);
  assert.match(r.say, /did the steps/);
});

// ---- R200 F3 & F1: recall_text & assist timing (merged from assist_recall_r200.test.ts & assist_timing_r200.test.ts) ----

const OK_REPLY = '{"say":"Fine","patch":null}';
const WORDS = "please check the pump in the north shed";

test("R200 F3: the helper turn gets the owner's own words, not the prompt", async (t) => {
  const { deps, seen } = stubDeps(t, [OK_REPLY]);
  await createAssist(deps as never).ask({ screen: "operate", mission_id: "m1", text: WORDS });
  assert.equal(seen.length, 1);
  assert.notEqual(seen[0]!.prompt, WORDS, "the prompt is wrapped");
  assert.equal(seen[0]!.recall_text, WORDS);
});

test("R200 F3 + F8: a plain-words reply is the answer in one turn, and that turn got the owner's words", async (t) => {
  const { deps, seen } = stubDeps(t, ["this is not JSON", OK_REPLY]);
  const out = await createAssist(deps as never).ask({ screen: "operate", mission_id: "m1", text: WORDS });
  assert.equal(seen.length, 1, "R200 F8: plain words cost no second model call");
  assert.match(out.say, /this is not JSON/);
  assert.equal(seen[0]!.recall_text, WORDS);
});

test("R200 F3: the helper's retry turn (a cut-off JSON reply) gets the owner's words too", async (t) => {
  const { deps, seen } = stubDeps(t, ['{"say": "cut', OK_REPLY]);
  await createAssist(deps as never).ask({ screen: "mission", mission_id: "m1", text: WORDS }); // CC6: the retry is the JSON form screens' only
  assert.equal(seen.length, 2);
  for (const s of seen) {
    assert.equal(s.recall_text, WORDS);
  }
});

test("R200 F3: the follow-up turn after a pane action gets the owner's words too", async (t) => {
  const { deps, seen } = stubDeps(t, ['{"say":"Looking","patch":null,"pane_act":{"node":"n-local","pane_id":"p1","kind":"snapshot"}}', OK_REPLY], {
    extra: { paneAct: async () => "the page text" },
  });
  await createAssist(deps as never).ask({ screen: "operate", mission_id: "m1", text: WORDS });
  assert.ok(seen.length >= 2, `expected a follow-up turn, got ${seen.length}`);
  for (const s of seen) {
    assert.equal(s.recall_text, WORDS);
  }
});

test("R200 F3: the mission agent turn (to: mission) gets the owner's words", async (t) => {
  const { deps, seen } = stubDeps(t, ['{"say":"Fine"}']);
  await createAssist(deps as never).ask({ screen: "operate", mission_id: "m1", text: WORDS, to: "mission" });
  assert.equal(seen.length, 1);
  assert.equal(seen[0]!.session_id, "mission-agent:m1");
  assert.equal(seen[0]!.recall_text, WORDS);
});

test("R200 F3: a machine agent ask hands machineTurn the owner's words for chat:<sid>:<node>", async (t) => {
  const calls: Array<{ text: string; session_id: string; recall_text: string | undefined }> = [];
  const { deps } = stubDeps(t, [OK_REPLY], {
    extra: {
      machineTurn: async (_node: string, text: string, session_id: string, recall_text?: string) => {
        calls.push({ text, session_id, recall_text });
        return "all good";
      },
    },
  });
  await createAssist(deps as never).ask({ screen: "operate", mission_id: "m1", text: WORDS, to: "machine:n-ryzen" });
  assert.equal(calls.length, 1);
  assert.match(calls[0]!.session_id, /^chat:.+:n-ryzen$/);
  assert.equal(calls[0]!.recall_text, WORDS);
});

// ---- atomic store write (merged from assist_store_atomic.test.ts) ----

test("the chat file is never seen half-written while the chat is saved, so the history is not lost", async (t) => {
  const dir = tmpDir(t, "assist-atomic-");
  const a = createAssistReal({ stateDir: dir, runTurn: async () => '{"say":"' + "x".repeat(20000) + '","patch":null}' });
  let reading = true;
  let bad = 0;
  const reader = (async () => {
    while (reading) {
      try {
        const txt = fs.readFileSync(assistChatFile(dir, "assist-operate"), "utf8");
        JSON.parse(txt);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") bad++;
      }
      await new Promise((r) => setImmediate(r));
    }
  })();
  for (let i = 0; i < 15; i++) await a.ask({ screen: "operate", text: `message ${i}` });
  reading = false;
  await reader;
  assert.equal(bad, 0, "no half-written reads");
  const hist = readAssistChatsSync(dir);
  const all = Object.values(hist).flat().map((m) => m.text).join("\n");
  for (let i = 0; i < 15; i++) assert.match(all, new RegExp(`message ${i}\\b`), `message ${i} kept`);
  assert.deepEqual(tmpFiles(dir), [], "no temp files left");
});

test("postMissionChatLine also replaces the chat file whole, so a reader never sees half a file", async (t) => {
  const dir = tmpDir(t, "assist-atomic-post-");
  let reading = true;
  let bad = 0;
  const reader = (async () => {
    while (reading) {
      try {
        JSON.parse(fs.readFileSync(assistChatFile(dir, "assist-mission-m1"), "utf8"));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") bad++;
      }
      await new Promise((r) => setImmediate(r));
    }
  })();
  for (let i = 0; i < 30; i++) await postMissionChatLine(dir, "m1", `line ${i} ` + "y".repeat(20000));
  reading = false;
  await reader;
  assert.equal(bad, 0, "no half-written reads");
  assert.deepEqual(tmpFiles(dir), []);
  assert.equal(readAssistChatsSync(dir)["assist-mission-m1"]!.length, 30);
});

// ---- R200 F8 + F9: plain-words reply & per-chat files (merged from assist_store_r200.test.ts) ----

type StoreMsg = { msg_id: string; role: string; text: string; at: string };
type ChatsReader = (stateDir: string) => Record<string, StoreMsg[]>;

const readChats = (dir: string): Record<string, StoreMsg[]> => {
  const fn = (assistMod as unknown as { readAssistChatsSync?: ChatsReader }).readAssistChatsSync;
  assert.equal(typeof fn, "function", "assist.ts exports readAssistChatsSync (the one reader of every chat)");
  return fn!(dir);
};
const chatsDir = (dir: string) => path.join(dir, "assist-chats");
const allFiles = (dir: string): string[] =>
  fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(dir, path.join(e.parentPath, e.name)));

function legacyHistory(sessions = 40, perSession = 50): Record<string, StoreMsg[]> {
  const out: Record<string, StoreMsg[]> = {};
  for (let s = 0; s < sessions; s++) {
    const sid = s === 0 ? "assist-operate" : `assist-operate-m${s}`;
    out[sid] = Array.from({ length: perSession }, (_, i) => ({
      msg_id: `am_${s}_${i}`,
      role: i % 2 ? "agent" : "owner",
      text: `message ${i} of chat ${s} ` + "w".repeat(150),
      at: new Date(Date.UTC(2026, 11, 1, 0, s, i)).toISOString(),
    }));
  }
  return out;
}

test("R200 F8: a plain-words reply on operate costs one model call and is the answer (no pane action)", async () => {
  let calls = 0;
  let acted = 0;
  const a = createAssist({
    runTurn: async () => (calls++, "The mission is running fine."),
    paneAct: async () => (acted++, "ok"),
  });
  const out = await a.ask({ screen: "operate", text: "how is it going?" });
  assert.equal(calls, 1, "no second model call for plain words");
  assert.equal(out.say, "The mission is running fine.");
  assert.equal(out.patch, null);
  assert.equal(acted, 0, "plain words never act on a pane");
});

test("R200 F8: the browser screen takes plain words the same way", async () => {
  let calls = 0;
  const a = createAssist({ runTurn: async () => (calls++, "That page lists 12 flights.") });
  const out = await a.ask({ screen: "browser", text: "what is on this page?" });
  assert.equal(calls, 1);
  assert.equal(out.say, "That page lists 12 flights.");
});

test("R200 F8: a reply that tried JSON and broke still gets the one retry", async () => {
  const replies = ['{"say": "The page shows the', '{"say":"The page shows the flights.","patch":null}'];
  let calls = 0;
  const a = createAssist({ runTurn: async () => replies[calls++] ?? "" });
  const out = await a.ask({ screen: "mission", text: "what does it show?" });
  assert.equal(calls, 2, "a cut-off JSON answer is asked again once");
  assert.equal(out.say, "The page shows the flights.");
  // CC6: on operate the one native turn stands; an old-shape answer cut off is shown as far as its say came, never as raw JSON
  let opCalls = 0;
  const op = createAssist({ runTurn: async () => (opCalls++, replies[0]!) });
  assert.equal((await op.ask({ screen: "operate", text: "what does it show?" })).say, "The page shows the");
  assert.equal(opCalls, 1);
});

test("R200 F9: a turn writes only its own chat's file (never one file of every chat)", async (t) => {
  const dir = tmpDir(t, "assist-r200-one-");
  t.after(() => setAssistWriteOptionsForTest({}));
  const a = createAssist({ stateDir: dir, runTurn: async () => '{"say":"Hi.","patch":null}' });
  await a.ask({ screen: "operate", text: "hello A", session_id: "chat-a" });
  await a.ask({ screen: "operate", text: "hello B", session_id: "chat-b" });
  const targets: string[] = [];
  setAssistWriteOptionsForTest({ io: { rename: async (from: string, to: string) => (targets.push(to), fs.promises.rename(from, to)) } });
  await a.ask({ screen: "operate", text: "again A", session_id: "chat-a" });
  const history = targets.filter((x) => path.basename(x) !== "assist-usage.json" && path.basename(x) !== "assist-sessions.json");
  assert.ok(history.length >= 1, `the chat was saved: ${JSON.stringify(targets)}`);
  assert.ok(!fs.existsSync(path.join(dir, "assist.json")), "no assist.json any more");
  const files = new Set(history.map((x) => path.relative(dir, x)));
  assert.equal(files.size, 1, `only one history file written in the turn: ${[...files].join(", ")}`);
  const [only] = [...files];
  assert.equal(path.dirname(only!), "assist-chats");
  const own = JSON.parse(fs.readFileSync(path.join(dir, only!), "utf8")) as { session_id: string; messages: StoreMsg[] };
  assert.equal(own.session_id, "chat-a");
  assert.deepEqual(own.messages.map((m) => m.text), ["hello A", "Hi.", "again A", "Hi."]);
  const chats = readChats(dir);
  assert.deepEqual(chats["chat-b"]!.map((m) => m.text), ["hello B", "Hi."], "the other chat is untouched");
  assert.deepEqual((await a.history("operate", undefined, "chat-b")).map((m) => m.text), ["hello B", "Hi."]);
});

test("R200 F9: chat ids that differ only in case or carry odd characters get their own files (Windows names are case-blind)", async (t) => {
  const dir = tmpDir(t, "assist-r200-names-");
  const a = createAssist({ stateDir: dir, runTurn: async () => '{"say":"ok","patch":null}' });
  const ids = ["Chat-X", "chat-x", "aux", "../../etc", "a/b\\c:d*?", "café ☕ 🚀", "x".repeat(128)];
  for (const id of ids) await a.ask({ screen: "operate", text: `to ${id}`, session_id: id });
  const names = fs.readdirSync(chatsDir(dir));
  assert.equal(names.length, ids.length, names.join(", "));
  assert.equal(new Set(names.map((n) => n.toLowerCase())).size, ids.length, "no two names clash on a case-blind disk");
  for (const n of names) {
    assert.match(n, /^chat-[a-z0-9_%~-]+\.json$/, n);
    assert.ok(n.length <= 200, n);
  }
  for (const id of ids) assert.equal((await a.history("operate", undefined, id))[0]!.text, `to ${id}`);
  assert.deepEqual(allFiles(dir).filter((f) => !f.startsWith("assist-chats")).sort(), ["assist-usage.json"]);
});

test("R200 F9: an old assist.json is moved into per-chat files once, kept as assist.json.bak, and nothing is lost", async (t) => {
  const dir = tmpDir(t, "assist-r200-move-");
  const old = legacyHistory(6, 10);
  const raw = JSON.stringify(old);
  fs.writeFileSync(path.join(dir, "assist.json"), raw);
  const a = createAssist({ stateDir: dir, runTurn: async () => '{"say":"Still here.","patch":null}' });
  const [h1, h2] = await Promise.all([a.history("operate"), a.history("operate", "m3")]);
  assert.deepEqual(h1.map((m) => m.msg_id), old["assist-operate"]!.map((m) => m.msg_id));
  assert.deepEqual(h2.map((m) => m.msg_id), old["assist-operate-m3"]!.map((m) => m.msg_id));
  assert.ok(!fs.existsSync(path.join(dir, "assist.json")), "the old file is moved away");
  assert.equal(fs.readFileSync(path.join(dir, "assist.json.bak"), "utf8"), raw, "kept whole as .bak");
  assert.equal(fs.readdirSync(chatsDir(dir)).length, Object.keys(old).length, "one file per old chat");
  await a.ask({ screen: "operate", text: "and now?" });
  const chats = readChats(dir);
  assert.deepEqual(Object.keys(chats).sort(), Object.keys(old).sort());
  for (const [sid, list] of Object.entries(old)) {
    const cur = chats[sid]!.map((m) => m.msg_id);
    assert.deepEqual(cur.slice(0, list.length), list.map((m) => m.msg_id), `${sid} kept every old message`);
  }
  assert.deepEqual(chats["assist-operate"]!.slice(-2).map((m) => m.text), ["and now?", "Still here."]);
  const b = createAssist({ stateDir: dir, runTurn: async () => '{"say":"x","patch":null}' });
  assert.equal((await b.history("operate", "m3")).length, old["assist-operate-m3"]!.length);
  assert.equal(fs.readFileSync(path.join(dir, "assist.json.bak"), "utf8"), raw);
  assert.deepEqual(allFiles(dir).filter((f) => f.includes("tmp")), []);
});

test("R200 F9: a move cut short (chat files written, assist.json still there) is finished without doubling a message", async (t) => {
  const dir = tmpDir(t, "assist-r200-half-");
  const old = legacyHistory(3, 4);
  const a = createAssist({ stateDir: dir, runTurn: async () => '{"say":"new answer","patch":null}' });
  fs.writeFileSync(path.join(dir, "assist.json"), JSON.stringify(old));
  await a.history("operate");
  fs.renameSync(path.join(dir, "assist.json.bak"), path.join(dir, "assist.json"));
  const chats = readChats(dir);
  for (const [sid, list] of Object.entries(old)) assert.deepEqual(chats[sid]!.map((m) => m.msg_id), list.map((m) => m.msg_id), sid);
  const b = createAssist({ stateDir: dir, runTurn: async () => '{"say":"new answer","patch":null}' });
  const h = await b.history("operate", "m1");
  assert.deepEqual(h.map((m) => m.msg_id), old["assist-operate-m1"]!.map((m) => m.msg_id));
});

test("R200 F9 + R162: EPERM twice on the chat file's rename still saves the turn, and the mission line too", async (t) => {
  const dir = tmpDir(t, "assist-r200-eperm-");
  t.after(() => setAssistWriteOptionsForTest({}));
  let left = 2;
  let renames = 0;
  setAssistWriteOptionsForTest({
    retry: { tries: 10, delayMs: () => 0 },
    io: {
      rename: async (from: string, to: string) => {
        renames++;
        if (left > 0) {
          left--;
          throw Object.assign(new Error(`EPERM: operation not permitted, rename '${from}' -> '${to}'`), { code: "EPERM" });
        }
        await fs.promises.rename(from, to);
      },
    },
  });
  const a = createAssist({ stateDir: dir, runTurn: async () => '{"say":"Saved.","patch":null}' });
  const out = await a.ask({ screen: "operate", text: "save it" });
  assert.equal(out.say, "Saved.");
  assert.ok(renames >= 3);
  left = 2;
  assert.equal(await postMissionChatLine(dir, "m7", "a line from the mission"), true);
  const chats = readChats(dir);
  assert.deepEqual(chats["assist-operate"]!.map((m) => m.text), ["save it", "Saved."]);
  assert.deepEqual(chats["assist-mission-m7"]!.map((m) => m.text), ["a line from the mission"]);
  assert.deepEqual(allFiles(dir).filter((f) => f.includes("tmp")), [], "no temp file left");
});

test("R200 F9: the planner's reader sees every chat, old assist.json and per-chat files alike", async (t) => {
  const dir = tmpDir(t, "assist-r200-read-");
  const a = createAssist({ stateDir: dir, runTurn: async () => '{"say":"ok","patch":null}' });
  await a.ask({ screen: "operate", text: "zoom to singapore", mission_id: "m-1" });
  fs.writeFileSync(path.join(dir, "assist.json"), JSON.stringify({ "assist-operate-m-2": [{ msg_id: "x1", role: "owner", text: "zoom to paris", at: "2026-12-01T00:00:00Z" }] }));
  const chats = readChats(dir);
  assert.deepEqual(chats["assist-operate-m-1"]!.map((m) => m.role), ["owner", "agent"]);
  assert.equal(chats["assist-operate-m-1"]![0]!.text, "zoom to singapore");
  assert.match(chats["assist-operate-m-1"]![1]!.text, /^ok/);
  assert.deepEqual(chats["assist-operate-m-2"]!.map((m) => m.text), ["zoom to paris"]);
  assert.ok(fs.existsSync(path.join(dir, "assist.json")), "reading changes nothing");
  assert.deepEqual(readChats(tmpDir(t, "assist-r200-none-")), {}, "no state yet: no chats");
});

test("R200 F8/F9 stub timing: model calls and chat-file time of a turn next to a 409 KB history", async (t) => {
  const dir = tmpDir(t, "assist-r200-timing-");
  fs.writeFileSync(path.join(dir, "assist.json"), JSON.stringify(legacyHistory()));
  const size = fs.statSync(path.join(dir, "assist.json")).size;
  const lines: Array<Record<string, number | string>> = [];
  let calls = 0;
  const replies = ['{"say":"First.","patch":null}', '{"say":"Second.","patch":null}'];
  const a = createAssist({
    stateDir: dir,
    log: (l) => {
      if (l.includes('"assist timing"')) lines.push(JSON.parse(l) as Record<string, number | string>);
    },
    runTurn: async () => {
      await new Promise((r) => setTimeout(r, 25));
      return replies[calls++] ?? "Plain words from the model, no JSON.";
    },
  });
  await a.ask({ screen: "operate", text: "first" });
  const t0 = performance.now();
  await a.ask({ screen: "operate", text: "second" });
  const jsonMs = performance.now() - t0;
  const before = calls;
  const t1 = performance.now();
  const plain = await a.ask({ screen: "operate", text: "third" });
  const plainMs = performance.now() - t1;
  const second = lines[1] ?? {};
  console.log(
    `R200 F8/F9 stub timing: history ${Math.round(size / 1024)} KB; JSON turn ${Math.round(jsonMs)} ms (load_save_ms ${second.load_save_ms}, total_ms ${second.total_ms}); ` +
      `plain-words turn ${Math.round(plainMs)} ms, model calls ${calls - before} (say ${JSON.stringify(plain.say.slice(0, 40))})`,
  );
  assert.equal(lines.length, 3, "one assist timing line per turn");
});

// ---- R200 F1: assist timing fields (merged from assist_timing_r200.test.ts) ----

const EXPECTED_STAGE_FIELDS = [
  "in_code_machine_ms",
  "current_session_id_ms",
  "coded_answer_ms",
  "work_open_ms",
  "load_save_ms",
  "context_ms",
  "mission_machine_ms",
  "main_node_ms",
  "browser_tabs_ms",
  "load_usage_ms",
  "mission_brief_ms",
  "machines_ms",
  "machines_block_ms",
  "browser_status_ms",
  "run_turn_ms",
  "total_ms",
] as const;

test("R200 F1: assist logs one structured 'assist timing' line with all stage fields and no owner text", async (t) => {
  const { deps, logs } = stubDeps(t, ['{"say":"OK","patch":null}'], { extra: { machines: async () => [] } });
  const assist = createAssist(deps as never);

  const res = await assist.ask({
    screen: "operate",
    mission_id: "m1",
    text: "Please check SECRET_OWNER_PHRASE_XYZ right now",
  });
  assert.equal(res.say, "OK");

  const timingEntries: Array<{ raw: string; parsed: Record<string, unknown> }> = [];
  for (const raw of logs) {
    assert.equal(raw.includes("SECRET_OWNER_PHRASE_XYZ"), false, "log line must not leak owner text");
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (parsed.level === "info" && parsed.msg === "assist timing") {
        timingEntries.push({ raw, parsed });
      }
    } catch {
      // ignore non-JSON log lines
    }
  }

  assert.equal(timingEntries.length, 1, `expected 1 'assist timing' log line, got ${timingEntries.length}`);
  const entry = timingEntries[0]!.parsed;
  for (const field of EXPECTED_STAGE_FIELDS) {
    const val = entry[field];
    assert.equal(typeof val, "number", `expected ${field} to be a number, got ${typeof val}`);
    assert.ok((val as number) >= 0, `expected ${field} >= 0, got ${val}`);
  }
});

test("R200 F1: the turn's onTiming attaches runtime breakdown fields to the 'assist timing' log line", async (t) => {
  const { deps, logs } = stubDeps(t, [], {
    extra: {
      machines: async () => [],
      runTurn: async (_prompt: string, opts: { session_id: string; onTiming?: (t: Record<string, unknown>) => void }) => {
        assert.equal(typeof opts.onTiming, "function", "the helper's turn carries onTiming");
        opts.onTiming!({
          agent_list_ms: 11,
          first_event_ms: 22,
          pre_ms: 33,
          recall_ms: 4,
          model_ms: [55],
          tools_ms: 0,
          ledger_ms: 6,
          agent_total_ms: 94,
        });
        return '{"say":"OK","patch":null}';
      },
    },
  });
  const assist = createAssist(deps as never);

  await assist.ask({
    screen: "operate",
    mission_id: "m1",
    text: "hello",
  });

  const timingEntries = logs
    .map((raw) => {
      try {
        return JSON.parse(raw) as Record<string, unknown>;
      } catch {
        return null;
      }
    })
    .filter((p): p is Record<string, unknown> => p !== null && p.level === "info" && p.msg === "assist timing");

  assert.equal(timingEntries.length, 1);
  const entry = timingEntries[0]!;
  assert.equal(entry.agent_list_ms, 11);
  assert.equal(entry.first_event_ms, 22);
  assert.equal(entry.pre_ms, 33);
  assert.equal(entry.recall_ms, 4);
  assert.deepEqual(entry.model_ms, [55]);
  assert.equal(entry.tools_ms, 0);
  assert.equal(entry.ledger_ms, 6);
  assert.equal(entry.agent_total_ms, 94);
});

// ---- R200 F4: session warming (merged from assist_warm_r200.test.ts) ----

test("R200 F4: history warms in the background and at most once per session across repeated polls", async (t) => {
  const warmed: string[] = [];
  let releaseWarm!: () => void;
  const gate = new Promise<void>((r) => {
    releaseWarm = r;
  });

  const assist = createAssist({
    stateDir: tmpDir(t, "assist-warm-r200-"),
    warmSession: async (sid: string) => {
      warmed.push(sid);
      await gate;
    },
    runTurn: async () => '{"say":"OK","patch":null}',
  } as never);

  const t0 = performance.now();
  const h1 = await assist.history("operate", "m1");
  const elapsed = performance.now() - t0;
  assert.deepEqual(h1, []);
  assert.ok(elapsed < 100, `history waited ${elapsed} ms for warmSession`);

  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(warmed, ["assist-operate-m1"]);

  await assist.history("operate", "m1");
  await assist.history("operate", "m1");
  releaseWarm();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(warmed, ["assist-operate-m1"]);

  await assist.history("operate", "m2");
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(warmed, ["assist-operate-m1", "assist-operate-m2"]);
});

test("R200 F4: newChat warms the new session once and a subsequent history call skips re-warming it", async (t) => {
  const warmed: string[] = [];
  const assist = createAssist({
    stateDir: tmpDir(t, "assist-warm-r200-"),
    warmSession: async (sid: string) => {
      warmed.push(sid);
    },
    runTurn: async () => '{"say":"OK","patch":null}',
  } as never);

  const created = await assist.newChatInfo!("operate", "m1");
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(warmed, [created.session_id]);

  await assist.history("operate", "m1", created.session_id);
  await assist.history("operate", "m1");
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(warmed, [created.session_id]);
});

test("R200 F4: rolled sessions warm the active runtime session (sid~rN)", async (t) => {
  const dir = tmpDir(t, "assist-warm-r200-");
  fs.writeFileSync(path.join(dir, "assist-usage.json"), JSON.stringify({ "assist-operate-m1": { size: 100, run: 2 } }));
  const warmed: string[] = [];
  const assist = createAssist({
    stateDir: dir,
    warmSession: async (sid: string) => {
      warmed.push(sid);
    },
    runTurn: async () => '{"say":"OK","patch":null}',
  } as never);

  await assist.history("operate", "m1");
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(warmed, ["assist-operate-m1~r2"]);
});

test("R200 F4: a warm failure is logged only and never breaks history, newChat, or ask", async (t) => {
  const logs: string[] = [];
  const assist = createAssist({
    stateDir: tmpDir(t, "assist-warm-r200-"),
    log: (line: string) => logs.push(line),
    warmSession: async () => {
      throw new Error("agent warm boom");
    },
    runTurn: async () => '{"say":"Fine","patch":null}',
  } as never);

  const hist = await assist.history("operate", "m-fail");
  assert.deepEqual(hist, []);
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(logs.some((l) => l.includes("agent warm boom")), "warm failure was logged");

  const created = await assist.newChatInfo!("operate", "m-fail");
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(created.session_id.startsWith("assist-operate-m-fail-"));

  const ans = await assist.ask({ screen: "operate", mission_id: "m-fail", text: "OK" });
  assert.equal(ans.say, "Fine");
});

test("R200 F4: ask marks the session warmed so a later history poll does not warm it again", async (t) => {
  const warmed: string[] = [];
  const assist = createAssist({
    stateDir: tmpDir(t, "assist-warm-r200-"),
    warmSession: async (sid: string) => {
      warmed.push(sid);
    },
    runTurn: async () => '{"say":"OK","patch":null}',
  } as never);

  await assist.ask({ screen: "operate", mission_id: "m-asked", text: "hi" });
  await assist.history("operate", "m-asked");
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(warmed, []);
});

test("K13: /stop typed in a mission's chat stops that mission's run; elsewhere it stops only the chat's turn and says so", async (t) => {
  const stoppedMissions: Array<[string, string]> = [];
  const assist = createAssist({
    stateDir: tmpDir(t, "assist-k13-"),
    stopMission: async (mission_id: string, by: string) => {
      stoppedMissions.push([mission_id, by]);
      return `I stopped the mission ${mission_id}.`;
    },
    runTurn: async () => '{"say":"OK","patch":null}',
  });

  // 1. /stop in a mission's chat stops that mission's run and says so
  const rMission = await assist.command!({ screen: "operate", command: "stop", text: "", mission_id: "test1", by: "ngomch" });
  assert.deepEqual(stoppedMissions, [["test1", "ngomch"]]);
  assert.match(rMission.say, /Stopped\. The mission test1 is stopped; nothing more will run\./);

  // 2. /stop in the Overlord chat leaves running missions alone and says so, naming the Stop button
  const rOverlord = await assist.command!({ screen: "operate", command: "stop", text: "", by: "ngomch" });
  assert.equal(stoppedMissions.length, 1);
  assert.match(rOverlord.say, /No mission was stopped/);
  assert.match(rOverlord.say, /Stop button/);

  // 3. /stop in Overlord or machine chat on Operate (where mission_id is also sent) does not stop the mission
  const rToOverlord = await assist.command!({ screen: "operate", command: "stop", text: "", mission_id: "test1", to: "overlord", by: "ngomch" });
  assert.equal(stoppedMissions.length, 1);
  assert.match(rToOverlord.say, /No mission was stopped/);

  const rToMachine = await assist.command!({ screen: "operate", command: "stop", text: "", mission_id: "test1", to: "n-local", by: "ngomch" });
  assert.equal(stoppedMissions.length, 1);
  assert.match(rToMachine.say, /No mission was stopped/);

  // 4. /stop in a mission's chat when the mission is not running (stopMission returns null) says it was not running
  const assistIdle = createAssist({
    stateDir: tmpDir(t, "assist-k13-idle-"),
    stopMission: async () => null,
    runTurn: async () => '{"say":"OK","patch":null}',
  });
  const rIdle = await assistIdle.command!({ screen: "operate", command: "stop", text: "", mission_id: "test1", by: "ngomch" });
  assert.equal(rIdle.stopped, false);
  assert.match(rIdle.say, /The mission test1 was not running/);
});

test("K13: stop in a busy implicit-mission chat stops only the chat turn, not the mission", async (t) => {
  const stoppedMissions: string[] = [];
  let releaseTurn!: () => void;
  const turnGate = new Promise<void>((resolve) => {
    releaseTurn = resolve;
  });
  let turnStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    turnStarted = resolve;
  });
  const assist = createAssist({
    stateDir: tmpDir(t, "assist-k13-busy-implicit-"),
    stopMission: async (mission_id: string) => {
      stoppedMissions.push(mission_id);
      return `I stopped the mission ${mission_id}.`;
    },
    runTurn: async () => {
      turnStarted();
      await turnGate;
      return '{"say":"OK","patch":null}';
    },
  });

  const first = assist.ask({ screen: "team", mission_id: "test1", mission_implicit: true, text: "hello", by: "ngomch" });
  await started;
  const stopAns = await assist.ask({ screen: "team", mission_id: "test1", mission_implicit: true, text: "stop", by: "ngomch" });
  releaseTurn();
  await first;

  assert.deepEqual(stoppedMissions, []);
  assert.match(stopAns.say, /No mission was stopped/);
});

test("CC5: AssistRunTurn stop_reason and reports are carried on AssistAnswer; CC6: the reports are What I did, an error turn ends in the closing line", async (t) => {
  const reports = [{ ok: true, summary: 'clicked "Save"', url: "https://app.test/saved", title: "Saved" }];
  const a = createAssist({
    agentName: () => "",
    stateDir: tmpDir(t, "assist-cc5-1-"),
    runTurn: async () => ({
      text: JSON.stringify({ say: "The Save button is visible.", patch: null }),
      stop_reason: "end",
      reports,
    }),
  });
  const res = await a.ask({ screen: "operate", text: "what is on screen?", mission_id: "m1" });
  assert.equal(res.say, 'The Save button is visible.\n\nWhat I did:\n1. clicked "Save"\nThe page now shows: "Saved" at https://app.test/saved');
  assert.equal(res.stop_reason, "end");
  assert.deepEqual(res.reports, reports);

  const errAssist = createAssist({
    agentName: () => "",
    stateDir: tmpDir(t, "assist-cc5-2-"),
    runTurn: async () => ({ text: "partial words", stop_reason: "error" }),
  });
  const errRes = await errAssist.ask({ screen: "operate", text: "what is on screen?", mission_id: "m1" });
  assert.equal(errRes.say, "partial words\n\nThe model stopped answering, so the answer was not finished. What was already done on the page stays done; send it again if it did not work.");
  assert.equal(errRes.stop_reason, "error");
  assert.equal(errRes.reports, undefined);

  const missionAssist = createAssist({
    agentName: () => "",
    stateDir: tmpDir(t, "assist-cc5-3-"),
    runTurn: async () => ({
      text: JSON.stringify({ say: "Mission checked." }),
      stop_reason: "end",
      reports,
    }),
  });
  const missionRes = await missionAssist.ask({ screen: "operate", text: "status?", mission_id: "m1", to: "mission" });
  assert.match(missionRes.say, /Mission checked\./);
  assert.equal(missionRes.stop_reason, "end");
  assert.deepEqual(missionRes.reports, reports);

  const btwAssist = createAssist({
    agentName: () => "",
    stateDir: tmpDir(t, "assist-cc5-4-"),
    runTurn: async () => ({ text: "blue", stop_reason: "end" }),
  });
  const cmdRes = await btwAssist.command!({ screen: "operate", command: "btw", text: "what color?" });
  assert.equal(cmdRes.say, "blue");
});
