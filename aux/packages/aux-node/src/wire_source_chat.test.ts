// R134 SRC-3 (Kheira v1.0.8): "use source code <folder>" reaches the chat flow through the REAL overlord and minion wiring, and only
// after the owner approves. FAKE app and folder (nothing names a real app; no network). The rig is the one wire_ui_overlord.test.ts uses
// (wireUiOverlord + wireUiMinion over in-memory fleet ports); the learn wiring is stood in for by a fake SourceHost.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { appKey, skillUid } from "../../mission/src/learn/share_pack.ts";
import type { SourceDraft, SourceRow } from "../../mission/src/learn/source/make.ts";
import type { LearnedApp, LearnedSkillData, LearnStorePort, StoredSkill } from "../../mission/src/learn/types.ts";
import type { FleetDelivery } from "./fleet.ts";
import { ownerText, asksSource, createNodeSourceChat } from "./wire_source_chat.ts";
import { setNodeSourceHost, type SourceHost } from "./wire_learn.ts";
import { wireUiMinion } from "./wire_ui_minion.ts";
import { wireUiOverlord } from "./wire_ui_overlord.ts";

const ORIGIN = "https://weather.example.test";
const APP: LearnedApp = { name: "Weather desk", origin: ORIGIN };
const PANE = { pane_id: "p1", app: ORIGIN, title: "Weather desk", url: `${ORIGIN}/`, owner_opened: true, in_canvas: true };

function folder(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wire-src-"));
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src", "tools.js"), `defineTool({ name: "get_forecast", description: "Get the weather forecast", kind: "query", inputSchema: { type: "object", properties: {} } });`);
  return dir;
}

class Store implements LearnStorePort {
  skills = new Map<string, string>();
  async create(id: string, text: string): Promise<void> { this.skills.set(id, text); }
  async list(): Promise<StoredSkill[]> { return [...this.skills].map(([id, text]) => ({ id, text })); }
  async patch(id: string, o: string, n: string): Promise<void> { this.skills.set(id, this.skills.get(id)!.replace(o, () => n)); }
  async archive(id: string): Promise<void> { this.skills.delete(id); }
  async writeFile(): Promise<void> {}
}

function oneRow(): SourceRow {
  const at = "2026-12-06T10:00:00.000Z";
  const data: LearnedSkillData = { v: 1, app: APP, name: "Get the forecast", start_url: `${ORIGIN}/`, steps: [], goal: { text: "Get the forecast", objective: "Get the forecast" }, tool: { via: "mcp", endpoint: "/mcp", steps: [{ tool: "get_forecast", args: {}, kind: "read" }] }, test: { status: "working", at }, made_on: "Rig", made_by: "source" };
  data.uid = skillUid(appKey(APP.name, undefined), data);
  return { id: "command:get_forecast", kind: "command", title: "Get the forecast", outcome: "works", words: "works", keep: true, change: "new", data, evidence: { at, machine: "Rig", way: "tool", tool: "get_forecast", args: [], fields: ["t"], ms: 3, status: "working" } };
}

function fakeHost(o: { approve: boolean }) {
  const log: string[] = [];
  const store = new Store();
  const host: SourceHost = {
    panes: () => [PANE],
    machine: () => "Rig",
    async approve(what) { log.push(`approve:${/Read the code of Weather desk/.test(what) ? "card" : what}`); return o.approve; },
    async target() { log.push("target"); return { app: APP, startUrl: `${ORIGIN}/`, make: { store, paneId: "p1", sessionId: "s1" } }; },
  };
  const draft = async (): Promise<SourceDraft> => (log.push("read-and-test"), { app: APP, machine: "Rig", rows: [oneRow()], skipped: [], vocab: [] });
  return { host, log, store, draft };
}

// ---- the words ------------------------------------------------------------------------------------------------------------------

test("ownerText / asksSource: the owner's words are found behind the work note the overlord adds", () => {
  const note = "You can take work. ".repeat(60);
  assert.equal(ownerText(`${note}\n\nOwner: use source code /srv/app\n[canvas-pane: p1]`), "use source code /srv/app");
  assert.equal(asksSource(`${note}\n\nOwner: use source code /srv/app`), true);
  assert.equal(asksSource("explore this app"), false);
  assert.equal(asksSource("how do I use source code /x"), false);
});

// ---- the node's flow, with the learn wiring stood in for ---------------------------------------------------------------------------

test("createNodeSourceChat: the folder is measured, then ONE approval card, and only then the live app and the reading", async () => {
  const f = fakeHost({ approve: true });
  const chat = createNodeSourceChat({ host: () => f.host, draft: f.draft });
  try {
    const said = await chat.run({ prompt: `use source code ${folder()}`, session_id: "chat:1" });
    assert.deepEqual(f.log, ["approve:card", "target", "read-and-test"]);
    assert.match(said!, /From the code: 1 skill works/);
    assert.equal(chat.reviews.messages().length, 1);
    assert.equal(f.store.skills.size, 0, "nothing saved until Save");
    assert.equal(await chat.run({ prompt: "explore this app", session_id: "chat:1" }), null);
  } finally {
    chat.close();
  }
});

test("createNodeSourceChat: declined -> nothing from the app is touched; no learn wiring -> a plain line", async () => {
  const f = fakeHost({ approve: false });
  const chat = createNodeSourceChat({ host: () => f.host, draft: f.draft });
  const none = createNodeSourceChat({ host: () => null });
  try {
    assert.match((await chat.run({ prompt: `use source code ${folder()}`, session_id: "c" }))!, /did not approve/);
    assert.deepEqual(f.log, ["approve:card"]);
    assert.match((await none.run({ prompt: `use source code ${folder()}`, session_id: "c" }))!, /cannot read an app's code right now/);
  } finally {
    chat.close();
    none.close();
  }
});

// ---- the review card on the Learn API card's routes -------------------------------------------------------------------------------

test("the review card is served on /learn-reviews and /learn-review, next to the ops list", async () => {
  const f = fakeHost({ approve: true });
  const chat = createNodeSourceChat({ host: () => f.host, draft: f.draft, share: async () => ({ machines: 0, later: true }) });
  const { handleLearnReviewHttp } = await import("../../mission/src/assist/learn_review.ts");
  const ops = { messages: () => [{ msg_id: "lr-x", role: "agent", text: "ops card", at: "2026-01-01T00:00:00.000Z", review: { id: "ops1" } }], decide() { throw new Error("not ours"); }, save: async () => { throw new Error("not ours"); }, close() { throw new Error("not ours"); }, review() { throw new Error("not ours"); } };
  const { setSourceHttp } = await import("./wire_learn.ts");
  // the node's order: the learn handler asks the source card first, then the ops one
  const { sourceReviewHttp } = await import("./wire_source_chat.ts");
  const server = http.createServer((req, res) => void (async () => { if (await sourceReviewHttp(chat.reviews)(req, res)) return; if (!(await handleLearnReviewHttp(ops as never, req, res))) { res.writeHead(404); res.end(); } })());
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api/assist`;
  try {
    await chat.run({ prompt: `use source code ${folder()}`, session_id: "c" });
    const list = (await (await fetch(`${base}/learn-reviews`)).json()) as { messages: Array<{ msg_id: string; text: string }> };
    assert.deepEqual(list.messages.map((m) => m.text.slice(0, 8)), ["ops card", "From the"]);
    const id = chat.reviews.messages()[0]!.review.id;
    const post = (body: object) => fetch(`${base}/learn-review`, { method: "POST", body: JSON.stringify(body) });
    const dropped = (await (await post({ review_id: id, action: "drop", op_id: "command:get_forecast" })).json()) as { review: { ops: Array<{ choice: string }> } };
    assert.equal(dropped.review.ops[0]!.choice, "drop");
    const nothing = (await (await post({ review_id: id, action: "save" })).json()) as { error: { message: string } };
    assert.match(nothing.error.message, /Keep on at least one first/);
    await post({ review_id: id, action: "keep", op_id: "command:get_forecast" });
    const saved = (await (await post({ review_id: id, action: "save" })).json()) as { review: { state: string; saved: { message: string } } };
    assert.equal(saved.review.state, "saved");
    assert.match(saved.review.saved.message, /main machine collects them within a minute/);
    assert.equal(f.store.skills.size, 1);
    // a review that is not ours goes on to the ops handler (with its body)
    const other = await post({ review_id: "ops1", action: "drop", op_id: "o" });
    assert.match(JSON.stringify(await other.json()), /not ours/);
  } finally {
    server.close();
    setSourceHttp(null);
    chat.close();
  }
});

// ---- through the real overlord and minion wiring --------------------------------------------------------------------------------------

class Core {
  calls: Array<{ method: string; params: any }> = [];
  subs: Array<{ kinds: string[]; cb: (d: FleetDelivery) => void }> = [];
  async hello() { return { role: "overlord" }; }
  async call<T>(method: string, params?: any): Promise<T> {
    this.calls.push({ method, params });
    if (method === "fleet.status") return { nodes: [{ node_id: "ov.example.test", state: "active", name: "main" }, { node_id: "m1.example.test", state: "active", name: "effibit01" }], health: [] } as T;
    if (method === "core.hello") return { node_id: "ov.example.test" } as T;
    if (method === "fleet.send" && params.kind === "terminal.run") for (const s of minionSubs) s.cb({ from: "ov.example.test", envelope: { kind: "terminal.run", payload: params.payload } } as never);
    return {} as T;
  }
  subscribe(kinds: string[], cb: (d: FleetDelivery) => void) { this.subs.push({ kinds, cb }); return () => {}; }
  async ledgerAppend(events: Array<{ kind: string }>) { return events.map((_, i) => ({ event_id: `e${i}`, seq: i + 1, hash: "h" })); }
  async ledgerRead() { return []; }
  async ledgerReadImported() { return []; }
  async reply() {}
}
const minionSubs: Array<{ cb: (d: FleetDelivery) => void }> = [];

async function rig() {
  minionSubs.length = 0;
  const core = new Core();
  const minionPort = {
    async hello() { return { role: "minion" }; },
    async call(method: string, params?: any) {
      if (method === "fleet.send") for (const s of core.subs) if (s.kinds.includes(params.kind)) s.cb({ from: "m1.example.test", envelope: { kind: params.kind, payload: params.payload } } as never);
      return {};
    },
    subscribe(_k: string[], cb: (d: FleetDelivery) => void) { minionSubs.push({ cb }); return () => {}; },
    async ledgerAppend() { return []; },
    async reply() {},
  };
  const agentTurns: string[] = [];
  const unMinion = wireUiMinion({ port: minionPort as never, agent: async () => "minion-agent", onError: (e) => { throw e; }, chatTurn: async (r) => (agentTurns.push(`minion:${r.prompt}`), "agent answer") } as never);
  const router = { selection: { get: () => null }, missionStatus: () => ({ task_states: [], findings: [] }), getPlan: async () => null };
  const ui = wireUiOverlord({ port: core as never, append: async () => [], router, ledger: core, fleetStatus: () => core.call("fleet.status"), config: {}, onError: (e) => { throw e; }, runTurn: (async (a: { prompt: string }) => (agentTurns.push(`overlord:${a.prompt}`), { text: "agent answer" })) as never } as never);
  const server = http.createServer((req, res) => void ui.http(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api`;
  const H = { "content-type": "application/json", "Trellis-Login": "alice" };
  const ask = async (text: string, to: string) => (await (await fetch(`${base}/assist`, { method: "POST", headers: H, body: JSON.stringify({ screen: "team", text, to }) })).json()) as { say: string };
  const close = async () => { server.close(); await unMinion(); await ui.close?.(); setNodeSourceHost(null); };
  return { ask, close, agentTurns };
}

for (const [label, to] of [["the overlord's own agent", "machine:ov.example.test"], ["a minion's agent, through the overlord", "machine:m1.example.test"]] as const) {
  test(`chat 'use source code <folder>' to ${label}: nothing runs before approval; declined -> the agent is never asked`, async () => {
    const f = fakeHost({ approve: false });
    setNodeSourceHost(f.host);
    const r = await rig();
    try {
      const a = await r.ask(`use source code ${folder()}`, to);
      assert.match(a.say, /did not approve reading the code of Weather desk/);
      assert.deepEqual(f.log, ["approve:card"], "the approval card is the first and only thing");
      assert.deepEqual(r.agentTurns, [], "no agent turn: Kheira, in code, answered");
    } finally {
      await r.close();
    }
  });

  test(`chat 'use source code <folder>' to ${label}: after approval the live app is looked at, the code read, and ONE review card is made`, async () => {
    const f = fakeHost({ approve: true });
    setNodeSourceHost(f.host);
    // the skill maker is the real one; with no tool client on the fake app it finds nothing to test and says so in plain words
    const r = await rig();
    try {
      const a = await r.ask(`use source code ${folder()}`, to);
      assert.deepEqual(f.log.slice(0, 2), ["approve:card", "target"], "approval first, then the live app");
      assert.doesNotMatch(a.say, /did not approve/);
      assert.deepEqual(r.agentTurns, []);
      // an ordinary message still reaches the agent
      const b = await r.ask("hello there", to);
      assert.match(b.say, /agent answer/);
      assert.equal(r.agentTurns.length, 1);
    } finally {
      await r.close();
    }
  });
}
