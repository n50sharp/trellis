// T197: assist service with a scripted runTurn.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createAssist as createAssistReal, MAX_PANE_STEPS, NO_MODEL } from "./assist.ts";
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

test("history persists in assist.json", async () => {
  const dir = fs.mkdtempSync("/tmp/assist-");
  const s = scripted(['{"say":"hi","patch":null}']);
  await createAssist({ runTurn: s.runTurn, stateDir: dir }).ask({ screen: "team", text: "yo" });
  assert.equal((await createAssist({ stateDir: dir }).history("team")).length, 2);
  assert.ok(fs.existsSync(`${dir}/assist.json`));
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

test("a pane_act in the answer is routed to paneAct with the validated op, and the outcome is told to the owner", async () => {
  const s = scripted([JSON.stringify({ say: "Clicking Missions.", patch: null, pane_act: { node: "n_min", pane_id: "p1", kind: "click", ref: "e12", evil: 1, intent: "open missions" } })]);
  const ops: unknown[] = [];
  const a = createAssist({ runTurn: s.runTurn, paneAct: async (op) => (ops.push(op), "step 1 click: ok") });
  const r = await a.ask({ screen: "operate", text: "open missions", mission_id: "m1" });
  assert.deepEqual(ops, [{ node: "n_min", pane_id: "p1", kind: "click", ref: "e12", intent: "open missions" }]);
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
  assert.deepEqual(ops.map((o) => [o.kind, o.ref]), [["snapshot", undefined], ["click", "e7"]]);
  assert.equal(s.prompts.length, 3);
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
  assert.equal(n, MAX_PANE_STEPS);
  assert.equal(endless.prompts.length, MAX_PANE_STEPS); // first turn + one follow-up per step except the last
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
  assert.equal(k, 1);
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
  await a.ask({ screen: "operate", text: "search for Trellis", mission_id: "m1" });
  await a.ask({ screen: "operate", text: "read me the first title", mission_id: "m1" });
  assert.match(s.prompts[1]!, /Conversation so far[\s\S]*Owner: search for Trellis\nYou: ok\n[\s\S]*Owner: read me the first title/);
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
  assert.equal(r.say, "Searched.\n\nDone: snapshot on n1.\nDone: type on n1. step 1 type: Typed 7 characters (ok)");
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
  assert.deepEqual(ops.map((o) => `${o.pane_id}:${o.kind}`), ["x-2-aaaaaa:snapshot", "x-2-aaaaaa:click"]);
  assert.equal(r.patch, null);
  assert.equal(r.acted?.ok, true);
});

test("newChat persists across reload (stateDir) and isolates per screen + mission", async () => {
  const dir = fs.mkdtempSync("/tmp/assist-sess-");
  const s1 = scripted([JSON.stringify({ say: "first", patch: null }), JSON.stringify({ say: "second", patch: null }), JSON.stringify({ say: "after-reload", patch: null })]);
  const a1 = createAssist({ runTurn: s1.runTurn, stateDir: dir, now });
  await a1.ask({ screen: "operate", text: "q1", mission_id: "m1" });
  assert.equal(s1.opts[0]!.session_id, "assist-operate-m1");

  const nextSid = await a1.newChat("operate", "m1");
  assert.notEqual(nextSid, "assist-operate-m1");
  await a1.ask({ screen: "operate", text: "q2", mission_id: "m1" });
  assert.equal(s1.opts[1]!.session_id, nextSid);

  // Reload from disk: keeps the new session for operate/m1, while m2 and browser keep their own sessions
  const a2 = createAssist({ runTurn: s1.runTurn, stateDir: dir, now });
  assert.equal(await a2.currentSessionId("operate", "m1"), nextSid);
  assert.equal((await a2.history("operate", "m1")).map((m) => m.text).join(","), "q2,second");
  await a2.ask({ screen: "operate", text: "q3", mission_id: "m1" });
  assert.equal(s1.opts[2]!.session_id, nextSid);
  assert.equal(await a2.currentSessionId("operate", "m2"), "assist-operate-m2");
  assert.equal(await a2.currentSessionId("browser", "m1"), "assist-browser-m1");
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

test("R31: reply starts with the Welcome name once; default Trellis; JSON left alone", async () => {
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
  assert.equal((await b.ask({ screen: "team", text: "x" })).say, "Trellis: hi");
});
