// v1.4.0 cu4 (docs/v1.4.0/cu0-computer-use-design.md section 5 "Pictures to the model" and "Cost of pictures"):
// the whole path, real AgentRuntime over the fake core/upstream sockets. A tool returns a picture through
// registry.runTool; session_store ingests it into the context (view.ts keeps the image part, prune.ts drops older
// pictures of the same window); the next model request carries exactly the newest picture per window; the ledger
// keeps the picture's sha256 and never its bytes.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { obj, opt, str } from "@earendil-works/pi-schema";
import { CoreClient } from "@trellis/aux-sdk";
import type { DesktopToolHost, PaneToolHost, ToolSpec } from "@trellis/tools";
import { connectBus } from "./bus.ts";
import { AgentRuntime } from "./loop.ts";
import { startFakeCoreAndUpstream, type RecordedUpstreamRequest } from "./test-harness.ts";
import type { AgentProfile, CatalogModel, TurnRunResult } from "./types.ts";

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
    // pi-ai 1.5.2 (transform-messages.js downgradeUnsupportedImages) replaces tool pictures for a model without "image";
    // that last gate is models.toml + toPiModel (cu5/cu16), not this card
    capabilities: ["tools", "image"],
  },
  // cu7 step 5: a model flagged computer_use (models.toml, cu5)
  {
    id: "claude-cu",
    provider: "anthropic",
    api: "anthropic-messages",
    egress_profile: "anthropic",
    context_window: 200_000,
    max_output: 4096,
    cost: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 },
    capabilities: ["tools", "image", "computer_use"],
  },
];

/** A PNG header (signature + IHDR) of the given size; `fill` makes each picture's bytes different. */
function png(width: number, height: number, fill: number): Buffer {
  const b = Buffer.alloc(96, fill);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]).copy(b, 0);
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b;
}

const SHOTS = [png(800, 600, 0x11), png(800, 600, 0x22), png(640, 480, 0x33)];
const B64 = SHOTS.map((b) => b.toString("base64"));
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

/** A desktop-snapshot stand-in: `shot` picks the picture, `window` names it. */
const snapTool: ToolSpec = {
  name: "snap_window",
  description: "Take a picture of one window.",
  schema: obj({ window: str(), shot: str(), at: opt(str()) }),
  toolset: "files",
  available: () => true,
  async run(args: { window: string; shot: string; at?: string }) {
    const i = Number(args.shot);
    return { text: `picture of ${args.window}`, image: { base64: B64[i]!, mediaType: "image/png", window: args.window, at: args.at ?? `10:4${i}:00` } };
  },
};

async function harness(t: TestContext, model = "claude-test", o: { catalog?: CatalogModel[]; paneHost?: PaneToolHost } = {}) {
  const workspace = mkdtempSync(join(tmpdir(), "trellis-cu4-ws-"));
  const home = mkdtempSync(join(tmpdir(), "trellis-cu4-home-"));
  const fake = await startFakeCoreAndUpstream();
  const profile: AgentProfile = {
    persona: "You are a helpful test agent.",
    role: "worker",
    model,
    toolsets: o.paneHost ? ["files", "pane"] : ["files"],
    caps: { turns: 50, tool_calls: 50, input_tokens: 100_000_000, wall_s: 300 },
    learning: { review: false, curator: false },
  };
  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([fake.attachBus("test-agent", "launch-1"), connectBus(fake.coreEndpoint)]);
  auxBus.onHello(() => ({ profile, catalog: o.catalog ?? CATALOG }));
  const hello = await bus.request<{ profile: AgentProfile; catalog: CatalogModel[] }>("bus.hello", { agent: "test-agent", launch_id: "launch-1", version: "0.0.0" });
  const runtime = new AgentRuntime({ agentId: "test-agent", workspace, home, stateDir: home, coreEndpoint: fake.coreEndpoint, core, bus, profile: hello.profile, catalog: hello.catalog, ...(o.paneHost ? { paneHost: o.paneHost } : {}) });
  runtime.registry.register(snapTool);
  runtime.registry.register(dualTool);
  t.after(async () => {
    await runtime.close();
    bus.close();
    auxBus.close();
    await core.close();
    await fake.close();
    rmSync(workspace, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });
  const run = (turnId: string, text: string) => auxBus.call<TurnRunResult>("turn.run", { session_id: "s-cu4", turn_id: turnId, text });
  return { fake, run, runtime };
}

type Block = { type?: string; text?: string; content?: string | Block[]; source?: { data?: string } };

/** Every image block anywhere in one model request (Anthropic: inside tool_result content). */
function images(req: RecordedUpstreamRequest): Block[] {
  const out: Block[] = [];
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") {
      if ((v as Block).type === "image") out.push(v as Block);
      Object.values(v).forEach(walk);
    }
  };
  walk((req.parsedBody as { messages: unknown }).messages);
  return out;
}

test("cu4: a tool's picture reaches the next model request; only the newest per window stays; the ledger keeps the sha256, never the bytes", TIMEOUT, async (t) => {
  const h = await harness(t);
  const call = (id: string, window: string, shot: number) => ({ type: "anthropic_tool_calls" as const, calls: [{ id, name: "snap_window", input: { window, shot: String(shot) } }] });
  h.fake.enqueueStep(call("tc-1", "Notepad", 0));
  h.fake.enqueueStep(call("tc-2", "Calculator", 1));
  h.fake.enqueueStep(call("tc-3", "Notepad", 2));
  h.fake.enqueueStep({ type: "anthropic_text", chunks: ["Done"] });
  assert.equal((await h.run("t1", "look at notepad and the calculator")).stop_reason, "end");
  const reqs = h.fake.upstreamRequests;
  assert.equal(reqs.length, 4);

  const shown = (r: RecordedUpstreamRequest) => images(r).map((b) => b.source?.data);
  assert.deepEqual(shown(reqs[0]!), [], "no picture before any tool ran");
  assert.deepEqual(shown(reqs[1]!), [B64[0]], "the first picture reaches the next request");
  assert.deepEqual(shown(reqs[2]!), [B64[0], B64[1]], "two windows, one picture each");
  assert.deepEqual(shown(reqs[3]!), [B64[1], B64[2]], "the older Notepad picture is dropped");
  const last = reqs[3]!.body;
  assert.ok(last.includes("[picture of Notepad at 10:40:00 dropped]"), "the dropped picture is one text line");
  assert.ok(!last.includes(B64[0]!));

  const results = h.fake.ledgerEvents.filter((e) => e.kind === "tool_result");
  assert.equal(results.length, 3);
  const ledger = JSON.stringify(results);
  for (const b64 of B64) assert.ok(!ledger.includes(b64), "no picture bytes in the ledger");
  assert.deepEqual(
    results.map((e) => (e.payload as { picture?: { sha256?: string } }).picture?.sha256),
    SHOTS.map(sha),
    "the ledger keeps each picture's sha256",
  );
  const text = (results[0]!.payload as { content: Array<{ type: string; text?: string }> }).content;
  assert.ok(text.every((b) => b.type === "text"));
  assert.match(text.map((b) => b.text).join("\n"), new RegExp(`picture of Notepad at 10:40:00, sha256 ${sha(SHOTS[0]!)}, bytes not kept`));
});

/** cu7 step 5: a tool with a computer_use variant (same name, wider schema, its own run), like desktop_act. */
const dualTool: ToolSpec = {
  name: "dual_act",
  description: "Plain act.",
  schema: obj({ v: str() }),
  toolset: "files",
  available: () => true,
  timeoutMs: 5_000,
  maxResultBytes: 4_000,
  parallelSafe: false,
  async run(a: { v: string }) {
    return `plain ${a.v}`;
  },
  computerUse: {
    name: "dual_act",
    description: "Computer use act.",
    schema: obj({ v: str(), point: opt(str()) }),
    toolset: "files",
    available: () => true,
    timeoutMs: 5_000,
    maxResultBytes: 4_000,
    parallelSafe: false,
    async run(a: { v: string; point?: string }) {
      return `cu ${a.v} at ${a.point ?? "-"}`;
    },
  },
};

type WireTool = { name: string; description?: string; input_schema?: { properties?: Record<string, unknown> } };
const wireTool = (req: RecordedUpstreamRequest): WireTool | undefined =>
  ((req.parsedBody as { tools?: WireTool[] }).tools ?? []).find((w) => w.name === "dual_act");

test("cu7: a turn on a computer_use model sends the variant's schema and runs the variant", TIMEOUT, async (t) => {
  const h = await harness(t, "claude-cu");
  h.fake.enqueueStep({ type: "anthropic_tool_calls", calls: [{ id: "tc-1", name: "dual_act", input: { v: "a", point: "10,20" } }] });
  h.fake.enqueueStep({ type: "anthropic_text", chunks: ["Done"] });
  assert.equal((await h.run("t1", "click it")).stop_reason, "end");
  const w = wireTool(h.fake.upstreamRequests[0]!);
  assert.equal(w?.description, "Computer use act.");
  assert.ok(w?.input_schema?.properties && "point" in w.input_schema.properties, "the variant's schema reaches the model");
  const res = h.fake.ledgerEvents.find((e) => e.kind === "tool_result");
  assert.match(JSON.stringify(res?.payload), /cu a at 10,20/, "the variant's validator and run answered");
});

test("cu38: a model without the computer_use word gets the variant too; outside a turn the context says no desktop control", TIMEOUT, async (t) => {
  const h = await harness(t, "claude-test");
  h.fake.enqueueStep({ type: "anthropic_tool_calls", calls: [{ id: "tc-1", name: "dual_act", input: { v: "a", point: "10,20" } }] });
  h.fake.enqueueStep({ type: "anthropic_text", chunks: ["Done"] });
  assert.equal((await h.run("t1", "do it")).stop_reason, "end");
  const w = wireTool(h.fake.upstreamRequests[0]!);
  assert.equal(w?.description, "Computer use act.");
  assert.ok(w?.input_schema?.properties && "point" in w.input_schema.properties, "the variant's schema reaches the model");
  const res = h.fake.ledgerEvents.find((e) => e.kind === "tool_result");
  assert.match(JSON.stringify(res?.payload), /cu a at 10,20/);
  const session = h.runtime.sessions.get("s-cu4");
  assert.ok(session, "the session is kept after the turn");
  assert.equal(session.toolCtx.computerUse, false, "outside a turn: today's tools");
});

// cu38 (owner 22 Dec 2026): every selected model has full desktop control; no list of names, no flag in models.toml.
const PICTURE = png(800, 600, 0x44);

const bareModel = (id: string, capabilities?: string[]): CatalogModel => ({
  id,
  provider: "anthropic",
  api: "anthropic-messages",
  egress_profile: "anthropic",
  context_window: 200_000,
  max_output: 4096,
  cost: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 },
  ...(capabilities ? { capabilities } : {}),
});

for (const [label, entry] of [
  ["claude-opus-5-6 with [text, tools, image]", bareModel("claude-opus-5-6", ["text", "tools", "image"])],
  ["zz-future-9 with [text, tools]", bareModel("zz-future-9", ["text", "tools"])],
  ["zz-future-9 with no capabilities", bareModel("zz-future-9")],
] as const) {
  test(`cu38: a turn on ${label} is offered the computer-use desktop tools and desktop_program runs`, TIMEOUT, async (t) => {
    const acts: Array<{ verb: string; batched?: boolean }> = [];
    const snapshots: Array<boolean | undefined> = [];
    const desktop: DesktopToolHost = {
      async snapshot(_window, o) {
        snapshots.push(o?.picture);
        return { text: 'e1 Button "Open"', nodes: 1, truncated: false, ...(o?.picture ? { picture: { jpeg: PICTURE.toString("base64"), w: 800, h: 600 }, rects: { e1: { x: 10, y: 10, w: 50, h: 20 } } } : {}) };
      },
      async act(req) {
        acts.push(req);
        return { ok: true, verdict: "delivered", route: "window_message" };
      },
    };
    const h = await harness(t, entry.id, { catalog: [entry], paneHost: { desktop } as unknown as PaneToolHost });
    const call = (id: string, name: string, input: Record<string, unknown>) => ({ type: "anthropic_tool_calls" as const, calls: [{ id, name, input }] });
    h.fake.enqueueStep(call("tc-1", "desktop_snapshot", { window: { process: "notepad" } }));
    h.fake.enqueueStep(call("tc-2", "desktop_program", { code: 'const a = await tools.desktop_act({ window: { process: "notepad" }, verb: "click", point: { x: 20, y: 15 } }); return { clicked: a.ok };' }));
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["Done"] });
    assert.equal((await h.run("t1", "open it in notepad")).stop_reason, "end");

    const tools = (h.fake.upstreamRequests[0]!.parsedBody as { tools?: WireTool[] }).tools ?? [];
    const offered = (name: string) => tools.find((w) => w.name === name);
    assert.match(offered("desktop_snapshot")?.description ?? "", /one picture of its window/, "desktop_snapshot is the computer-use variant");
    assert.ok("point" in (offered("desktop_act")?.input_schema?.properties ?? {}), "desktop_act has the pointer verbs' point");
    assert.ok(offered("desktop_program"), "desktop_program is offered");

    assert.deepEqual(snapshots, [true], "the snapshot asks for the window picture");
    assert.deepEqual(images(h.fake.upstreamRequests[1]!).map((b) => b.source?.data), [PICTURE.toString("base64")], "the picture reaches the model");
    assert.deepEqual(acts.map((a) => [a.verb, a.batched]), [["click", true]], "desktop_program ran its act");
    const results = JSON.stringify(h.fake.ledgerEvents.filter((e) => e.kind === "tool_result").map((e) => e.payload));
    assert.doesNotMatch(results, /E_UNAVAILABLE/);
    assert.match(results, /clicked/);
  });
}
