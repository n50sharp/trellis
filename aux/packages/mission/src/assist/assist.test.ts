// T197: assist service with a scripted runTurn.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { PLAIN_REPLY, withPlainRule } from "../chat/plain_reply.ts";
import { assistPrompt, createAssist as createAssistReal, findMachine, missionAgentPrompt, namedMachines, postMissionChatLine, workPreamble, MAX_PANE_STEPS, NO_MODEL } from "./assist.ts";
// the older tests are about other things: no name prefix there (R31 has its own test at the end)
const createAssist = (d: Parameters<typeof createAssistReal>[0]) => createAssistReal({ agentName: () => "", ...d });

function scripted(replies: string[]) {
  const prompts: string[] = [];
  const opts: Array<{ session_id: string; profile: string }> = [];
  return { prompts, opts, runTurn: async (p: string, o: { session_id: string; profile: string }) => (prompts.push(p), opts.push(o), replies.shift() ?? "") };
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
  assert.match(s.prompts[0]!, /pane_act field of your JSON answer/);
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
  assert.match(s.prompts[0]!, /"kind": "snapshot\|screenshot\|click/);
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
  assert.match(prompts[0]!, /first answer with kind snapshot/);
  assert.match(prompts[0]!, /never say you cannot/);
  assert.doesNotMatch(prompts[0]!, /Conversation so far/);
  const r2 = await a.ask({ screen: "operate", text: "read me the first title", mission_id: "m1" });
  assert.equal(sids[0], sids[1]);
  assert.doesNotMatch(prompts[1]!, /Conversation so far/);
  assert.match(r2.say, /heard:[\s\S]*Owner: search for Trellis/);
});

test("sessionFallback keeps the short 6-turn paste when runtime session is unavailable, and explicit session_id starts a fresh session", async () => {
  const s = scripted([JSON.stringify({ say: "ok", patch: null }), JSON.stringify({ say: "ok2", patch: null }), JSON.stringify({ say: "ok3", patch: null })]);
  const a = createAssist({ runTurn: s.runTurn, now, sessionFallback: true });
  await a.ask({ screen: "operate", text: "how are the agents", mission_id: "m1" });
  await a.ask({ screen: "operate", text: "read me the first title", mission_id: "m1" });
  assert.match(s.prompts[1]!, /Conversation so far[\s\S]*Owner: how are the agents\nYou: ok\n[\s\S]*Owner: read me the first title/);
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

test("D12 #5: the retry keeps pane_act allowed and never quotes the garbage back", async () => {
  const s = scripted(["{broken GARBAGE-TEXT-123", JSON.stringify({ say: "Clicking.", patch: null, pane_act: act("click", { ref: "e1" }) }), JSON.stringify({ say: "Clicked.", patch: null })]);
  const ops: string[] = [];
  const a = createAssist({ runTurn: s.runTurn, paneAct: async (op) => (ops.push(op.kind), ok(op)) });
  await a.ask({ screen: "operate", text: "click it", mission_id: "m1" });
  assert.match(s.prompts[1]!, /pane_act/);
  assert.doesNotMatch(s.prompts[1]!, /GARBAGE-TEXT-123/);
  assert.ok(ops.includes("click"), "the pane_act of the retried answer ran");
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
  assert.match(assistPrompt("operate", "x", {}), /Never say an action is done unless a step in this turn ran and the fresh screen shows the result/);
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
  const rule = /Plain-reply rule: start with the outcome in one short plain line\. Use everyday words/;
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
