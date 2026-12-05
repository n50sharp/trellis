// R123: Agent Chat /stop, /steer and /btw on the minion page (and the add-on side panel) reach the real agent runtime
// through the wired page (wireMinionPages): POST /mission/api/assist/command.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import type { FleetDelivery } from "./fleet.ts";
import type { MissionsCorePort } from "./missions.ts";

class FakeCore implements MissionsCorePort {
  role = "minion";
  async hello() { return { role: this.role }; }
  async call<T>(_method: string, _params?: unknown): Promise<T> { return {} as T; }
  subscribe(_kinds: string[], _cb: (d: FleetDelivery) => void) { return () => {}; }
  async ledgerAppend(events: Array<{ kind: string }>) { return events.map((_e, i) => ({ event_id: `ev-${i}`, seq: i + 1, hash: "h" })); }
  async ledgerRead() { return []; }
  async reply() {}
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function rig(dir: string, opts: { steerResult?: { queued?: string } } = {}) {
  const { wireMinionPages } = await import("./wire_ui_minion.ts");
  const { createChatApprovals } = await import("../../mission/src/assist/approvals.ts");
  const configDir = path.join(dir, "config");
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, "aux.toml"), "[minion_pages]\nport = 0\n");
  const core = new FakeCore();
  core.call = (async (method: string) => (method === "fleet.status" ? { state: "connected", overlord: "ov-1" } : method === "ledger.read" ? { events: [] } : {})) as never;
  const approvals = createChatApprovals({ decide: async () => {}, runApprovals: null });
  const cancels: Array<[string, string]> = [];
  const steers: Array<[string, string, string, string]> = [];
  const btws: Array<[string, string, string]> = [];
  let open!: () => void;
  const gate = new Promise<void>((res) => { open = res; });
  const fake = {
    turn: async (_agent: string, prompt: string) => {
      if (/slow question/.test(prompt)) await gate;
      return { stop_reason: "end", text: "Fine, thanks." };
    },
    listAgents: async () => ["worker"],
    cancel: async (a: string, s: string) => { cancels.push([a, s]); },
    steer: async (a: string, s: string, t: string, by: string) => { steers.push([a, s, t, by]); return opts.steerResult as never; },
    btw: async (a: string, s: string, q: string) => { btws.push([a, s, q]); return `side answer to ${q}`; },
  };
  const w = await wireMinionPages({
    port: core, runner: null, turns: async () => fake,
    stateDir: path.join(dir, "state"), configDir,
    onError: (e: unknown) => { throw e; },
    control: { ownerTurns: { begin: () => ({ end() {}, reports: [] }) }, approvals },
  } as never);
  assert.ok(w);
  const base = `http://127.0.0.1:${w.handle.port}/mission/api/assist`;
  const raw = async (url: string, body: unknown) => {
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as any };
  };
  const post = async (url: string, body: unknown) => {
    const r = await raw(url, body);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body;
  };
  const get = async (qs = "") => ((await (await fetch(`${base}${qs}`)).json()) as { messages: any[]; session_id?: string });
  return {
    w, approvals, cancels, steers, btws, open, get,
    ask: (text: string, extra: object = {}) => post(base, { text, ...extra }),
    newChat: (body: object = {}) => post(`${base}/new`, body),
    command: (body: object) => raw(`${base}/command`, body),
  };
}

async function withRig<T>(fn: (r: Awaited<ReturnType<typeof rig>>) => Promise<T>, opts: { steerResult?: { queued?: string } } = {}): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r123-mn-"));
  let r: Awaited<ReturnType<typeof rig>> | undefined;
  try {
    r = await rig(dir, opts);
    return await fn(r);
  } finally {
    r?.open();
    await r?.w.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("R123 minion: /steer with a slow ask pending reaches turns.steer(worker, minion-page, text, by)", () => withRig(async (r) => {
  const slow = r.ask("slow question");
  await sleep(40);
  const c = await r.command({ command: "steer", text: "take the short way" });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  assert.equal(c.body.say, "steering: take the short way");
  assert.equal(r.steers.length, 1);
  const [agent, sid, text, by] = r.steers[0]!;
  assert.deepEqual([agent, sid, text], ["worker", "minion-page", "take the short way"]);
  assert.ok(by, "the login is passed as by");
  r.open();
  await slow;
}));

test("R123 minion: /steer answered with follow_up says it is kept for the next turn", () => withRig(async (r) => {
  const c = await r.command({ command: "steer", text: "later" });
  assert.equal(c.status, 200);
  assert.match(c.body.say, /steering: later \(kept for the next turn\)/);
}, { steerResult: { queued: "follow_up" } }));

test("R123 minion: /btw goes to turns.btw, answer is a side note, history has owner line + answer both side", () => withRig(async (r) => {
  const slow = r.ask("slow question");
  await sleep(40);
  const c = await r.command({ command: "btw", text: "where are we?" });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  assert.equal(c.body.say, "side answer to where are we?");
  assert.equal(c.body.side, true);
  assert.deepEqual(r.btws, [["worker", "minion-page", "where are we?"]]);
  const h = (await r.get()).messages;
  const owner = h.find((m) => m.role === "owner" && m.text === "/btw where are we?");
  const ans = h.find((m) => m.role === "agent" && m.text === "side answer to where are we?");
  assert.ok(owner?.side === true, JSON.stringify(h));
  assert.ok(ans?.side === true, JSON.stringify(h));
  r.open();
  await slow;
}));

test("R123 minion: /stop cancels the agent turn and closes the chat's pending approvals", () => withRig(async (r) => {
  r.approvals.notice({ request_id: "ap1", state: "pending", pane_id: "p1", step: 1, kind: "click", label: "", summary: "action ap1", wait_ms: 60000, deadline: Date.now() + 60000 });
  assert.equal((await r.get()).messages.find((m) => m.approval)?.approval.state, "pending");
  const slow = r.ask("slow question");
  await sleep(40);
  const c = await r.command({ command: "stop", text: "" });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  assert.deepEqual(r.cancels, [["worker", "minion-page"]]);
  assert.equal(c.body.kind, "stop");
  const h = (await r.get()).messages;
  const ap = h.find((m) => m.approval);
  assert.notEqual(ap?.approval.state, "pending", JSON.stringify(h));
  assert.equal(ap?.approval.state, "cancelled", JSON.stringify(h));
  assert.ok(h.some((m) => m.role === "owner" && m.text === "/stop"));
  r.open();
  await slow;
}));

test("R123 minion: after New chat the commands use the NEW session id", () => withRig(async (r) => {
  await sleep(5);
  const nc = await r.newChat();
  assert.match(nc.session_id, /^minion-page-1-/);
  await r.command({ command: "steer", text: "x" });
  await r.command({ command: "btw", text: "q" });
  await r.command({ command: "stop", text: "" });
  assert.equal(r.steers[0]![1], nc.session_id);
  assert.equal(r.btws[0]![1], nc.session_id);
  assert.equal(r.cancels[0]![1], nc.session_id);
}));

test("R123 minion: the add-on's request body (screen browser) works the same", () => withRig(async (r) => {
  const s = await r.command({ screen: "browser", command: "steer", text: "from the panel" });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.equal(s.body.say, "steering: from the panel");
  assert.equal(r.steers[0]![0], "worker");
  assert.equal(r.steers[0]![1], "minion-page");
  const b = await r.command({ screen: "browser", command: "btw", text: "panel q" });
  assert.equal(b.body.side, true);
  assert.deepEqual(r.btws, [["worker", "minion-page", "panel q"]]);
  const c = await r.command({ screen: "browser", command: "stop" });
  assert.equal(c.status, 200);
  assert.deepEqual(r.cancels, [["worker", "minion-page"]]);
}));

test("R123 minion: /steer with no text is a usage line and turns.steer is NOT called; unknown command is 400", () => withRig(async (r) => {
  const u = await r.command({ command: "steer", text: "   " });
  assert.equal(u.status, 200, JSON.stringify(u.body));
  assert.equal(u.body.kind, "usage");
  assert.equal(r.steers.length, 0);
  const bad = await r.command({ command: "explode", text: "x" });
  assert.equal(bad.status, 400, JSON.stringify(bad.body));
}));
