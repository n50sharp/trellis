// T197: assist service with a scripted runTurn.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createAssist, NO_MODEL } from "./assist.ts";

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
  assert.match(s.prompts[0]!, /pane_list, pane_snapshot, pane_act, pane_open/);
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
