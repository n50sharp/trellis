// R125: an owner chat turn carries on past caps.tool_calls (progress line, hard stop at 3x, waits are not steps),
// and learned skills of the owner's open app are offered first. Real AgentRuntime over the fake core/upstream sockets.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { CoreClient } from "@trellis/aux-sdk";
import type { PaneToolHost, PaneView } from "../../tools/src/pane.ts";
import { connectBus } from "./bus.ts";
import { AgentRuntime } from "./loop.ts";
import { startFakeCoreAndUpstream, type FakeCoreAndUpstream, type StoredLedgerEvent } from "./test-harness.ts";
import type { AgentProfile, CatalogModel, TurnRunResult } from "./types.ts";

// A node-wide shared skills folder of the machine running the tests must not leak into them.
delete process.env.TRELLIS_SHARED_SKILLS_DIR;

const TIMEOUT = { timeout: 90_000 };

const CATALOG: CatalogModel[] = [
  {
    id: "claude-test",
    provider: "anthropic",
    api: "anthropic-messages",
    egress_profile: "anthropic",
    context_window: 200_000,
    max_output: 4096,
    cost: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 },
    capabilities: ["tools"],
  },
];

interface FakePanes {
  host: PaneToolHost;
  acts: Array<{ paneId: string; request: Record<string, unknown> }>;
}

function fakePanes(panes: PaneView[] = []): FakePanes {
  const acts: FakePanes["acts"] = [];
  const host: PaneToolHost = {
    open: async () => {
      throw new Error("pane_open is not used here");
    },
    snapshot: async () => ({ text: "page", url: "https://app.example/map" }),
    act: async (paneId, _agentId, request) => {
      acts.push({ paneId, request });
      return { ok: true, step: acts.length, kind: String(request.kind), summary: `did ${String(request.kind)}` };
    },
    yieldLease: async () => ({ state: "paused", holder: "a" }),
    canvasShow: async (paneId, _agentId, canvas) => ({ pane_id: paneId, canvas }),
    list: () => panes,
  };
  return { host, acts };
}

function ownerPane(url = "https://app.example/map", source = "owner_open_app"): PaneView {
  return { pane_id: "p1", app: new URL(url).host, url, in_canvas: "main", source, lease: { state: "agent", holder: "a" } };
}

async function harness(t: TestContext, opts: { toolCalls: number; paneHost?: PaneToolHost; home?: string }) {
  const workspace = mkdtempSync(join(tmpdir(), "trellis-r125-ws-"));
  const home = opts.home ?? mkdtempSync(join(tmpdir(), "trellis-r125-home-"));
  const fake = await startFakeCoreAndUpstream();
  const profile: AgentProfile = {
    persona: "You are a helpful test agent.",
    role: "worker",
    model: "claude-test",
    toolsets: ["files", "pane", "delegate"],
    caps: { turns: 500, tool_calls: opts.toolCalls, input_tokens: 10_000_000, wall_s: 300 },
    learning: { review: false, curator: false },
  };
  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([fake.attachBus("test-agent", "launch-1"), connectBus(fake.coreEndpoint)]);
  auxBus.onHello(() => ({ profile, catalog: CATALOG }));
  const hello = await bus.request<{ profile: AgentProfile; catalog: CatalogModel[] }>("bus.hello", {
    agent: "test-agent",
    launch_id: "launch-1",
    version: "0.0.0",
  });
  const make = () =>
    new AgentRuntime({
      agentId: "test-agent",
      workspace,
      home,
      stateDir: home,
      coreEndpoint: fake.coreEndpoint,
      core,
      bus,
      profile: hello.profile,
      catalog: hello.catalog,
      ...(opts.paneHost ? { paneHost: opts.paneHost } : {}),
    });
  const runtimes = [make()];
  t.after(async () => {
    for (const r of runtimes) await r.close();
    bus.close();
    auxBus.close();
    await core.close();
    await fake.close();
    rmSync(workspace, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });
  const run = (turnId: string, text: string, extra: Record<string, unknown> = {}, sessionId = "s-r125") =>
    auxBus.call<TurnRunResult>("turn.run", { session_id: sessionId, turn_id: turnId, text, ...extra });
  return {
    workspace,
    fake,
    auxBus,
    run,
    /** Close the first runtime and start a new one on the same core and ledger. */
    async restart() {
      await runtimes[0]!.close();
      const next = make();
      runtimes.push(next);
      return next;
    },
  };
}

type Call = { name: string; input: Record<string, unknown> };

let callSeq = 0;
/** One model reply per call, then (optionally) a text answer. */
function script(fake: FakeCoreAndUpstream, calls: Call[], finalText?: string): void {
  for (const c of calls) {
    fake.enqueueStep({ type: "anthropic_tool_calls", calls: [{ id: `tc-${++callSeq}`, ...c }] });
  }
  if (finalText !== undefined) fake.enqueueStep({ type: "anthropic_text", chunks: [finalText] });
}

// Every call has its own arguments, so the identical-call loop guard stays out of the way.
const writes = (n: number, prefix = "f"): Call[] =>
  Array.from({ length: n }, (_, i) => ({ name: "write_file", input: { path: `${prefix}${i + 1}.txt`, content: "x" } }));
const waitCall = (i: number): Call => ({ name: "pane_act", input: { pane_id: "p1", kind: "wait", ms: 1, intent: `wait ${i}` } });
const clickCall = (i: number): Call => ({ name: "pane_act", input: { pane_id: "p1", kind: "click", ref: `e${i}` } });
const batchCall = (i: number, ...actions: Array<Record<string, unknown>>): Call => ({
  name: "pane_act",
  input: { pane_id: "p1", kind: "batch", intent: `batch ${i}`, actions },
});

type Payload = { content?: Array<{ type?: string; text?: string }>; progress?: boolean; ok?: boolean; tool?: string };
const payload = (e: StoredLedgerEvent) => e.payload as Payload;
const textOf = (e: StoredLedgerEvent) => (payload(e).content ?? []).map((b) => b.text ?? "").join("");
const byKind = (fake: FakeCoreAndUpstream, kind: string, turnId?: string) =>
  fake.ledgerEvents.filter((e) => e.kind === kind && (turnId === undefined || e.turn_id === turnId));
const stillLines = (fake: FakeCoreAndUpstream, turnId?: string) =>
  byKind(fake, "assistant_msg", turnId)
    .map(textOf)
    .filter((t) => t.includes("still working on"));
const progressMsgs = (fake: FakeCoreAndUpstream, turnId?: string) => byKind(fake, "assistant_msg", turnId).filter((e) => payload(e).progress === true);
const okResults = (fake: FakeCoreAndUpstream, turnId?: string) => byKind(fake, "tool_result", turnId).filter((e) => payload(e).ok !== false).length;
const lastAssistantText = (fake: FakeCoreAndUpstream, turnId: string) => textOf(byKind(fake, "assistant_msg", turnId).at(-1)!);

// ---------------------------------------------------------------- carry on

test("R125: an owner chat turn passes caps.tool_calls with one 'still working' progress line and no extra user message", TIMEOUT, async (t) => {
  const h = await harness(t, { toolCalls: 50 });
  script(h.fake, writes(70), "All done");
  const res = await h.run("t1", "Find me\nflights to Tokyo");

  assert.equal(res.stop_reason, "end");
  assert.equal(okResults(h.fake, "t1"), 70);
  assert.ok(existsSync(join(h.workspace, "f70.txt")));

  const want = "50 steps used; still working on: Find me flights to Tokyo";
  assert.deepEqual(stillLines(h.fake), [want]);
  const progress = progressMsgs(h.fake);
  assert.equal(progress.length, 1);
  assert.equal(textOf(progress[0]!), want);

  const busEnds = h.auxBus.notifications.filter(
    (n) => n.method === "event" && n.params.type === "message_end" && (n.params.data as { progress?: boolean }).progress === true,
  );
  assert.equal(busEnds.length, 1);
  assert.equal((busEnds[0]!.params.data as { content: Array<{ text: string }> }).content[0]!.text, want);

  assert.equal(byKind(h.fake, "user_msg").length, 1);
  assert.equal(lastAssistantText(h.fake, "t1"), "All done");
});

test("R125: pane waits and all-wait batches are not steps", TIMEOUT, async (t) => {
  const panes = fakePanes();
  const h = await harness(t, { toolCalls: 5, paneHost: panes.host });
  script(
    h.fake,
    [
      ...Array.from({ length: 10 }, (_, i) => waitCall(i)),
      batchCall(1, { kind: "wait", ms: 1 }, { kind: "wait", ms: 2 }),
      ...Array.from({ length: 5 }, (_, i) => clickCall(i + 1)),
    ],
    "Done",
  );
  const res = await h.run("t1", "click around");

  assert.equal(res.stop_reason, "end");
  assert.equal(panes.acts.length, 16);
  assert.deepEqual(stillLines(h.fake), []);
});

test("R125: a batch with a wait and a click counts as one step", TIMEOUT, async (t) => {
  const panes = fakePanes();
  const h = await harness(t, { toolCalls: 2, paneHost: panes.host });
  script(h.fake, [waitCall(1), waitCall(2), waitCall(3), clickCall(1), clickCall(2), batchCall(1, { kind: "wait", ms: 1 }, { kind: "click", ref: "e9" })], "Done");
  const res = await h.run("t1", "mixed batch");

  assert.equal(res.stop_reason, "end");
  assert.equal(panes.acts.length, 6);
  assert.deepEqual(stillLines(h.fake), ["2 steps used; still working on: mixed batch"]);
});

test("R125: an owner chat turn stops at 3x the limit and asks; a later 'yes' still names the first task", TIMEOUT, async (t) => {
  const h = await harness(t, { toolCalls: 2 });
  script(h.fake, writes(7), "not reached");
  const res = await h.run("t1", "tidy the\nreports");

  assert.equal(res.stop_reason, "tool_cap");
  assert.equal(okResults(h.fake, "t1"), 6);
  assert.ok(existsSync(join(h.workspace, "f6.txt")));
  assert.ok(!existsSync(join(h.workspace, "f7.txt")));
  assert.equal(lastAssistantText(h.fake, "t1"), "6 steps used and the task is not finished yet (still working on: tidy the reports). Keep going?");
  assert.equal(textOf(progressMsgs(h.fake, "t1")[0]!), "2 steps used; still working on: tidy the reports");

  h.fake.clearSteps();
  script(h.fake, writes(3, "g"), "Finished");
  const res2 = await h.run("t2", "yes");
  assert.equal(res2.stop_reason, "end");
  assert.deepEqual(
    progressMsgs(h.fake, "t2").map(textOf),
    ["2 steps used; still working on: tidy the reports"],
  );
});

for (const [label, extra] of [
  ["cron", { trigger: "cron" }],
  ["fleet", { trigger: "fleet" }],
  ["mission", { mission: { mission_id: "m1", task_id: "k1" } }],
] as const) {
  test(`R125: a ${label} turn still stops hard at caps.tool_calls (guard, passes before the change)`, TIMEOUT, async (t) => {
    const h = await harness(t, { toolCalls: 2 });
    script(h.fake, writes(4), "not reached");
    const res = await h.run("t1", "unattended work", extra);

    assert.equal(res.stop_reason, "tool_cap");
    assert.equal(okResults(h.fake, "t1"), 2);
    assert.ok(!existsSync(join(h.workspace, "f3.txt")));
    assert.deepEqual(stillLines(h.fake), []);
  });
}

test("R125: after a carried-on turn the rebuilt session has no progress line and intact tool pairs", TIMEOUT, async (t) => {
  const h = await harness(t, { toolCalls: 2 });
  script(h.fake, writes(4), "First done");
  const res = await h.run("t1", "write four files");
  assert.equal(res.stop_reason, "end");
  assert.equal(progressMsgs(h.fake, "t1").length, 1);

  const runtime2 = await h.restart();
  h.fake.clearSteps();
  script(h.fake, [], "Second done");
  const before = h.fake.upstreamRequests.length;
  const res2 = await runtime2.runTurn({ session_id: "s-r125", turn_id: "t2", text: "and now?" });
  assert.equal(res2.stop_reason, "end");

  const req = h.fake.upstreamRequests[before]!;
  assert.ok(!req.body.includes("still working on"), "the progress line must not reach the model");
  assert.ok(!req.body.includes("interrupted"), "no tool call may look interrupted");

  type Block = { type: string; id?: string; tool_use_id?: string };
  const messages = (req.parsedBody as { messages: Array<{ role: string; content: string | Block[] }> }).messages;
  const blocks = (m: { content: string | Block[] } | undefined) => (m && Array.isArray(m.content) ? m.content : []);
  let uses = 0;
  messages.forEach((m, i) => {
    const ids = blocks(m).filter((b) => b.type === "tool_use").map((b) => b.id);
    if (ids.length === 0) return;
    uses += ids.length;
    const results = blocks(messages[i + 1]).filter((b) => b.type === "tool_result").map((b) => b.tool_use_id);
    assert.deepEqual(results, ids, `tool_use at message ${i} is not followed by its tool_result`);
  });
  assert.equal(uses, 4);
});

test("R125: delegate children share the parent's limit and their waits are not counted", TIMEOUT, async (t) => {
  const panes = fakePanes();
  const h = await harness(t, { toolCalls: 2, paneHost: panes.host });
  // parent delegate_task (1) + 8 waits (not steps) + 5 clicks = 6 steps = 3x the limit: all run.
  script(h.fake, [{ name: "delegate_task", input: { goal: "wait then click" } }]);
  script(h.fake, [...Array.from({ length: 8 }, (_, i) => waitCall(i)), ...Array.from({ length: 5 }, (_, i) => clickCall(i + 1))], "child done");
  script(h.fake, [], "parent done");
  const res = await h.run("t1", "delegate the clicking");

  assert.equal(res.stop_reason, "end");
  assert.equal(panes.acts.length, 13);
});

// ---------------------------------------------------------------- learned skills first

function learnedSkill(home: string, id: string, spoken: string, origin: string, testLine?: string): void {
  const dir = join(home, "skills", id);
  mkdirSync(dir, { recursive: true });
  const app = new URL(origin).host;
  writeFileSync(
    join(dir, "SKILL.md"),
    [
      "---",
      `name: ${id}`,
      `description: "Learned by watching the owner."`,
      "version: 0.1.0",
      "learned: true",
      `app_name: ${JSON.stringify(app)}`,
      `spoken_name: ${JSON.stringify(spoken)}`,
      "app_origins:",
      `  - ${JSON.stringify(origin)}`,
      "---",
      "",
      `# ${app}: ${spoken}`,
      "",
      ...(testLine ? [testLine, ""] : []),
      "## Steps",
      "",
      "1. Click button \"Go\"",
      "",
    ].join("\n"),
  );
}

function skillsHome(): string {
  const home = mkdtempSync(join(tmpdir(), "trellis-r125-skills-"));
  // ids chosen so that alphabetical order is NOT the wanted order (the untested one sorts first)
  learnedSkill(home, "a-turn-on-live-flight", "Turn on live flight", "https://app.example");
  learnedSkill(home, "b-search-and-fly", "Search and fly to a place", "https://app.example", "Test run: working. Checked on 2026-12-01.");
  learnedSkill(home, "c-other-app", "Other app thing", "https://other.example", "Test run: working. Checked on 2026-12-01.");
  return home;
}

/** Every string inside the model request (system prompt, messages, tool declarations). */
function strings(v: unknown, out: string[] = []): string[] {
  if (typeof v === "string") out.push(v);
  else if (v && typeof v === "object") for (const x of Object.values(v)) strings(x, out);
  return out;
}

const WORKING_LINE = '- "Search and fly to a place" (working)';
const UNTESTED_LINE = '- "Turn on live flight" (not tested yet)';

test("R125: a chat turn offers the learned skills of the owner's open app first, and run_skill reaches the pane", TIMEOUT, async (t) => {
  const panes = fakePanes([ownerPane()]);
  const h = await harness(t, { toolCalls: 20, paneHost: panes.host, home: skillsHome() });
  script(h.fake, [{ name: "run_skill", input: { pane_id: "p1", name: "Search and fly to a place" } }], "Flew there");
  const ask = "fly to Paris";
  const res = await h.run("t1", ask);
  assert.equal(res.stop_reason, "end");

  const sent = strings(h.fake.upstreamRequests[0]!.parsedBody);
  const block = sent.find((s) => s.includes(WORKING_LINE));
  assert.ok(block, "the first model request lists the working skill of the open app");
  assert.ok(block.includes(UNTESTED_LINE), "and the untested one");
  assert.ok(block.indexOf(WORKING_LINE) < block.indexOf(UNTESTED_LINE), "working first");
  assert.ok(!block.includes('- "Other app thing"'), "not another app's skill");
  const rule = block.slice(block.indexOf(UNTESTED_LINE) + UNTESTED_LINE.length);
  assert.ok(rule.includes("run_skill"), `a rule to run a fitting skill with run_skill follows the list: ${rule}`);

  assert.equal(payload(byKind(h.fake, "tool_call", "t1")[0]!).tool, "run_skill");
  assert.equal(panes.acts[0]!.paneId, "p1");
  assert.equal(panes.acts[0]!.request.kind, "run_skill");

  const users = byKind(h.fake, "user_msg");
  assert.equal(users.length, 1);
  assert.equal(textOf(users[0]!), ask);
});

for (const [label, panes] of [
  ["no pane is open", []],
  ["the open app has no learned skill", [ownerPane("https://third.example/x")]],
  ["the pane is not one the owner opened", [{ ...ownerPane("https://app.example/map", "mission_task"), in_canvas: "none" }]],
] as const) {
  test(`R125: no learned-skill block when ${label} (guard, passes before the change)`, TIMEOUT, async (t) => {
    const h = await harness(t, { toolCalls: 20, paneHost: fakePanes([...panes]).host, home: skillsHome() });
    script(h.fake, [], "Hello");
    const res = await h.run("t1", "fly to Paris");
    assert.equal(res.stop_reason, "end");
    const sent = strings(h.fake.upstreamRequests[0]!.parsedBody).join("\n");
    for (const line of ['- "Search and fly to a place" (', '- "Turn on live flight" (', '- "Other app thing" (']) {
      assert.ok(!sent.includes(line), `unexpected ${line}`);
    }
  });
}

// A pane shown in the owner's canvas is on the owner's screen whoever opened it; the opener counts only when none is shown.
for (const [label, pane] of [
  ["a mission_task pane is shown in canvas main", ownerPane("https://app.example/map", "mission_task")],
  ["an owner_open_app pane is in no canvas and nothing is shown", { ...ownerPane(), in_canvas: "none" }],
  ["the canvas is given in the pane's stamp", stampedPane()],
] as const) {
  test(`R125: the learned-skill block is offered when ${label}`, TIMEOUT, async (t) => {
    const h = await harness(t, { toolCalls: 20, paneHost: fakePanes([pane]).host, home: skillsHome() });
    script(h.fake, [], "Hello");
    const res = await h.run("t1", "fly to Paris");
    assert.equal(res.stop_reason, "end");
    const sent = strings(h.fake.upstreamRequests[0]!.parsedBody).join("\n");
    assert.ok(sent.includes(WORKING_LINE), "lists the working skill");
    assert.ok(sent.includes(UNTESTED_LINE), "and the untested one");
  });
}

/** The canvas only under `stamp`, not as a top-level field. */
function stampedPane(): PaneView {
  const { in_canvas: _, ...rest } = ownerPane("https://app.example/map", "mission_task");
  return { ...rest, stamp: { in_canvas: "main" } } as unknown as PaneView;
}
