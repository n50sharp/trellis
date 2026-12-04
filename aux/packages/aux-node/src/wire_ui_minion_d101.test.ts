// D101 (Kheira v1.0.4): New chat on the minion page and in the add-on really starts empty, through the real routes of the
// wired minion page (wireMinionPages): messages, New chat, several polls -> nothing from before comes back.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import type { FleetDelivery } from "./fleet.ts";
import type { MissionsCorePort } from "./missions.ts";

class FakeCore implements MissionsCorePort {
  role = "minion";
  agents: Array<{ agent: string }>;
  constructor(agents: Array<{ agent: string }>) {
    this.agents = agents;
  }
  async hello() {
    return { role: this.role };
  }
  async call<T>(_method: string, _params?: unknown): Promise<T> {
    return {} as T;
  }
  subscribe(_kinds: string[], _cb: (d: FleetDelivery) => void) {
    return () => {};
  }
  async ledgerAppend(events: Array<{ kind: string }>) {
    return events.map((_e, i) => ({ event_id: `ev-${i}`, seq: i + 1, hash: "h" }));
  }
  async ledgerRead() {
    return [];
  }
  async reply() {}
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function rig(dir: string, release?: { answer: Promise<void> }) {
  const { wireMinionPages } = await import("./wire_ui_minion.ts");
  const { createChatApprovals } = await import("../../mission/src/assist/approvals.ts");
  const configDir = path.join(dir, "config");
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, "aux.toml"), "[minion_pages]\nport = 0\n");
  const core = new FakeCore([]);
  core.call = (async (method: string) => (method === "fleet.status" ? { state: "connected", overlord: "ov-1" } : method === "ledger.read" ? { events: [] } : {})) as never;
  const approvals = createChatApprovals({ decide: async () => {}, runApprovals: null });
  const w = await wireMinionPages({
    port: core,
    runner: null,
    turns: async () => ({
      turn: async (_agent: string, prompt: string) => {
        if (release && /slow question/.test(prompt)) await release.answer;
        return { stop_reason: "end", text: "Fine, thanks." };
      },
      listAgents: async () => ["worker"],
    }),
    stateDir: path.join(dir, "state"),
    configDir,
    onError: (e: unknown) => { throw e; },
    control: { ownerTurns: { begin: () => ({ end() {}, reports: [] }) }, approvals },
  } as never);
  assert.ok(w);
  const base = `http://127.0.0.1:${w.handle.port}/mission/api/assist`;
  const post = async (url: string, body: unknown) => {
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    assert.equal(res.status, 200, await res.clone().text());
    return (await res.json()) as any;
  };
  const get = async (qs = "") => {
    const res = await fetch(`${base}${qs}`);
    assert.equal(res.status, 200, await res.clone().text());
    return (await res.json()) as { messages: any[]; session_id?: string };
  };
  return { w, approvals, ask: (text: string, extra: object = {}) => post(base, { text, ...extra }), newChat: (body: object = {}) => post(`${base}/new`, body), get };
}

test("D101: page path: messages, New chat, 3 polls -> empty; an answered approval does not come back, a waiting one stays", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "d101-wmp-"));
  let r: Awaited<ReturnType<typeof rig>> | undefined;
  try {
    r = await rig(dir);
    const note = (id: string, state: "pending" | "approved") => r!.approvals.notice({ request_id: id, state, pane_id: "p1", step: 1, kind: "click", label: "", summary: `action ${id}`, wait_ms: 60000, deadline: Date.now() + 60000 });
    note("old-answered", "pending");
    await r.approvals.decide("old-answered", "approve", "sam");
    note("old-waiting", "pending");
    await r.ask("how are you");
    assert.ok((await r.get()).messages.length >= 4, "owner, agent and both approvals before New chat");

    await sleep(5);
    const nc = await r.newChat();
    assert.match(nc.session_id, /^minion-page-1-/);
    for (let i = 0; i < 3; i++) {
      const g = await r.get();
      assert.deepEqual(g.messages.map((m) => m.msg_id), ["ap-old-waiting"], `poll ${i + 1}`);
      assert.equal(g.messages[0].approval.state, "pending");
      assert.equal(g.session_id, nc.session_id);
    }
    // the next message works in the new chat and shows up next to the approval still waiting
    await r.ask("hello again");
    const after = await r.get();
    assert.deepEqual(after.messages.map((m) => m.role + ":" + m.text.replace(/^Kheira: /, "").slice(0, 11)).sort(), ["agent:Fine, thank", "agent:I need your", "owner:hello again"]);
  } finally {
    await r?.w.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("D101: add-on path: New chat from the side panel (screen browser, its own session id on every poll) starts empty and stays empty", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "d101-wmp-"));
  let r: Awaited<ReturnType<typeof rig>> | undefined;
  try {
    r = await rig(dir);
    await r.ask("first question", { screen: "browser", session_id: "assist-browser-aaaa" });
    assert.equal((await r.get("?screen=browser&session_id=assist-browser-aaaa")).messages.length, 2);
    await sleep(5);
    const nc = await r.newChat({ screen: "browser" });
    assert.ok(nc.session_id);
    // the add-on keeps asking with its old stored session id until it learns the new one, and the page's own poll too
    for (let i = 0; i < 3; i++) {
      assert.deepEqual((await r.get("?screen=browser&session_id=assist-browser-aaaa")).messages, [], `add-on poll ${i + 1}`);
      assert.deepEqual((await r.get()).messages, [], `page poll ${i + 1}`);
    }
  } finally {
    await r?.w.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("D101: an answer still being written when New chat is pressed does not land in the new chat", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "d101-wmp-"));
  let open!: () => void;
  const answer = new Promise<void>((res) => { open = res; });
  let r: Awaited<ReturnType<typeof rig>> | undefined;
  try {
    r = await rig(dir, { answer });
    const slow = r.ask("slow question");
    await sleep(30);
    await r.newChat();
    open();
    await slow;
    assert.deepEqual((await r.get()).messages, [], "neither the old question nor its late answer come back");
  } finally {
    await r?.w.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
