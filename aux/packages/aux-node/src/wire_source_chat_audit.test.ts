// SRC-5 (Kheira v1.0.8): createNodeSourceChat passes audit (ledger source_* events) and say (progress lines) on to the chat flow and the
// review cards. FAKE app and folder (no network), the same fake SourceHost and `draft` swap as wire_source_chat.test.ts.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { appKey, skillUid } from "../../mission/src/learn/share_pack.ts";
import type { SourceDraft, SourceRow } from "../../mission/src/learn/source/make.ts";
import type { LearnedApp, LearnedSkillData, LearnStorePort, StoredSkill } from "../../mission/src/learn/types.ts";
import { createNodeSourceChat } from "./wire_source_chat.ts";
import type { SourceHost } from "./wire_learn.ts";

const ORIGIN = "https://weather.example.test";
const APP: LearnedApp = { name: "Weather desk", origin: ORIGIN };
const PANE = { pane_id: "p1", app: ORIGIN, title: "Weather desk", url: `${ORIGIN}/`, owner_opened: true, in_canvas: true };
const SECRET = "ZZSECRET-value-1234";

function folder(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wire-src-audit-"));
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

function fake() {
  const store = new Store();
  const host: SourceHost = {
    panes: () => [PANE],
    machine: () => "Rig",
    async approve() { return true; },
    async target() { return { app: APP, startUrl: `${ORIGIN}/`, make: { store, paneId: "p1", sessionId: "s1" } }; },
  };
  const draft = async (): Promise<SourceDraft> => ({ app: APP, machine: "Rig", rows: [oneRow()], skipped: [], vocab: [] });
  return { host, store, draft };
}

type Ev = { kind: string; payload: Record<string, unknown> };

test("audit: source_started, source_facts, source_tested in order, then source_saved after Save; counts only", async () => {
  const f = fake();
  const events: Ev[] = [];
  const chat = createNodeSourceChat({ host: () => f.host, draft: f.draft, audit: (kind, payload) => void events.push({ kind, payload }) });
  const dir = folder();
  try {
    await chat.run({ prompt: `use source code ${dir}`, session_id: "chat:1" });
    assert.deepEqual(events.map((e) => e.kind), ["source_started", "source_facts", "source_tested"]);
    assert.equal(events[0]!.payload["files"], 1);
    assert.equal(events[1]!.payload["tools"], 1);
    assert.deepEqual([events[2]!.payload["rows"], events[2]!.payload["works"], events[2]!.payload["skipped"]], [1, 1, 0]);

    const id = chat.reviews.messages()[0]!.review.id;
    await chat.reviews.save(id);
    assert.deepEqual(events.map((e) => e.kind), ["source_started", "source_facts", "source_tested", "source_saved"]);
    assert.equal(events[3]!.payload["saved"], 1);
    assert.equal(f.store.skills.size, 1);

    // counts only: every payload value is a number or the review id; no path, no app text
    const text = JSON.stringify(events);
    assert.equal(text.includes(dir), false, "no folder path");
    assert.equal(text.includes(SECRET), false);
    assert.equal(/get_forecast|Weather desk/.test(text), false, "no tool or app names");
    for (const e of events) for (const [k, v] of Object.entries(e.payload)) assert.ok(typeof v === "number" || k === "review", `${e.kind}.${k}`);
  } finally {
    chat.close();
  }
});

test("say: progress lines go to say(session_id, line) and are not put in the answer", async () => {
  const f = fake();
  const said: Array<[string, string]> = [];
  const chat = createNodeSourceChat({ host: () => f.host, draft: f.draft, say: (s, l) => void said.push([s, l]) });
  try {
    const answer = await chat.run({ prompt: `use source code ${folder()}`, session_id: "chat:9" });
    assert.ok(said.length > 0);
    assert.ok(said.every(([s]) => s === "chat:9"));
    assert.ok(said.some(([, l]) => l === "Reading the code..."), JSON.stringify(said));
    for (const [, l] of said) assert.equal(answer!.includes(l), false, l);
    assert.match(answer!, /^I read the code of Weather desk/);
  } finally {
    chat.close();
  }
});

test("no say: the progress lines come first in the answer, a blank line, then the answer", async () => {
  const f = fake();
  const chat = createNodeSourceChat({ host: () => f.host, draft: f.draft });
  try {
    const answer = (await chat.run({ prompt: `use source code ${folder()}`, session_id: "c" }))!;
    assert.ok(answer.startsWith("Reading the code...\n"), answer);
    const [head, tail] = answer.split("\n\n");
    assert.match(head!, /^Reading the code\.\.\./);
    assert.match(tail!, /^I read the code of Weather desk/);
  } finally {
    chat.close();
  }
});

test("a throwing or rejecting audit or say never stops the run or changes the answer", async () => {
  const f = fake();
  const plain = createNodeSourceChat({ host: () => f.host, draft: f.draft });
  const normal = (await plain.run({ prompt: `use source code ${folder()}`, session_id: "c" }))!;
  plain.close();

  for (const [label, d] of [
    ["throws", { audit: () => { throw new Error("ledger down"); }, say: () => { throw new Error("chat down"); } }],
    ["rejects", { audit: async () => { throw new Error("ledger down"); }, say: async () => { throw new Error("chat down"); } }],
  ] as const) {
    const g = fake();
    const chat = createNodeSourceChat({ host: () => g.host, draft: g.draft, audit: d.audit, say: d.say });
    try {
      const answer = await chat.run({ prompt: `use source code ${folder()}`, session_id: "c" });
      assert.match(answer!, /^I read the code of Weather desk/, label);
      assert.equal(answer, normal.split("\n\n").slice(1).join("\n\n"), label);
      const id = chat.reviews.messages()[0]!.review.id;
      await chat.reviews.save(id);
      assert.equal(g.store.skills.size, 1, `${label}: Save still works`);
      await new Promise((r) => setImmediate(r));
    } finally {
      chat.close();
    }
  }
});
