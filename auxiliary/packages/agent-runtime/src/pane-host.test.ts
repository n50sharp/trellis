// Agent pane tools host over the core: a real CoreClient against an in-process fake core
// socket that answers pane.* the way core/internal/api/pane_tools.go does.
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { CoreClient } from "@trellis/aux-sdk";
import { Registry, fleetWorkTools, paneTools, type ToolContext } from "@trellis/tools";

import { APPROVAL_HOLD_MS } from "../../pane/src/controller/act.ts";
// The desktop tools are offered only when the node says it has a Windows desktop.

import { agentAppLearnTools, agentPaneTools, CorePaneHost, paneCoreFrom, probePaneHost, type PaneCore } from "./pane-host.ts";

type Answer = { result: unknown } | { error: { code: string; message: string; retryable?: boolean } };

async function fakeCore(answer: (method: string, params: Record<string, unknown>, n: number) => Answer) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-panehost-"));
  const endpoint = path.join(dir, "core.sock");
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const server = net.createServer((sock) => {
    let buf = "";
    sock.setEncoding("utf8");
    sock.on("error", () => {});
    sock.on("data", (chunk: string) => {
      buf += chunk;
      let nl: number;
      while ((nl = buf.indexOf("\n")) !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const req = JSON.parse(line) as { id: unknown; method: string; params?: Record<string, unknown> };
        const params = { ...(req.params ?? {}) };
        delete params.request_id;
        calls.push({ method: req.method, params });
        const a = answer(req.method, params, calls.filter((c) => c.method === req.method).length);
        const body =
          "result" in a
            ? { result: a.result }
            : { error: { code: -32000, message: a.error.message, data: { code: a.error.code, message: a.error.message, retryable: a.error.retryable ?? true } } };
        sock.write(`${JSON.stringify({ jsonrpc: "2.0", id: req.id, ...body })}\n`);
      }
    });
  });
  await new Promise<void>((r) => server.listen(endpoint, r));
  const client = new CoreClient({ endpoint });
  return {
    client,
    calls,
    async close() {
      await client.close();
      await new Promise<void>((r) => server.close(() => r()));
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function ctx(): ToolContext & { toolCallId: string } {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-panehost-ws-"));
  return { agentId: "coder", sessionId: "s-1", workspace: ws, home: ws, toolCallId: "tc-1" } as ToolContext & { toolCallId: string };
}

function text(r: { content: Array<{ type: string; text?: string }> }): string {
  return r.content.map((c) => (c.type === "text" ? (c.text ?? "") : "")).join("");
}

/** The pane.act calls of the agent's tools: the one-time desktop probe is left out. */
const actCalls = (core: { calls: Array<{ method: string; params: Record<string, unknown> }> }) =>
  core.calls.filter((x) => x.method === "pane.act" && (x.params.request as { kind?: string } | undefined)?.kind !== "desktop");

const PANE = { pane_id: "p1", agent_id: "coder", app: "https://app.test", url: "https://app.test/", lease: { state: "agent", holder: "coder" } };

test("node with panes: the pane tools and app_op are registered and call the core with the agent id", async () => {
  const core = await fakeCore((method) => {
    if (method === "pane.list") return { result: { panes: [PANE] } };
    if (method === "pane.open") return { result: { pane: PANE, snapshot: "[e1] button Go" } };
    if (method === "pane.act") return { result: { ok: false, step: 1, kind: "click", summary: "clicked e1", error: { code: "E_STALE_REF", message: "stale_ref: e1 is gone" } } };
    if (method === "pane.snapshot") return { result: { text: "[e2] link Next", url: "https://app.test/2", lease: PANE.lease } };
    if (method === "pane.lease") return { result: { state: "paused", holder: "owner" } };
    if (method === "pane.canvas_show") return { result: { pane_id: "p1", canvas: "canvas2" } };
    return { error: { code: "E_NOT_FOUND", message: "Method not found", retryable: false } };
  });
  try {
    const host = await probePaneHost(paneCoreFrom(core.client), "coder", { delayMs: 1 });
    assert.ok(host, "pane.list answered, so the node has panes");
    const reg = new Registry();
    for (const t of agentPaneTools(host)) reg.register(t);
    const c = ctx();
    assert.deepEqual((await reg.availability(c)).available.map((t) => t.name).sort(), ["app_op", "canvas_show", "pane_act", "pane_lease", "pane_list", "pane_open", "pane_snapshot"]);

    const open = await reg.runTool("pane_open", { url: "https://app.test/" }, c);
    assert.match(text(open), /pane p1 open on https:\/\/app\.test/);
    assert.deepEqual(core.calls.find((x) => x.method === "pane.open")!.params, { agent_id: "coder", session_id: "s-1", url: "https://app.test/" });

    const act = await reg.runTool("pane_act", { pane_id: "p1", kind: "click", ref: "e1", intent: "press go" }, c);
    assert.match(text(act), /stale_ref/);
    assert.deepEqual(actCalls(core)[0]!.params, { agent_id: "coder", pane_id: "p1", request: { kind: "click", ref: "e1", session_id: "s-1" }, intent: "press go" }); // R180 review (4): the chat session id rides in the request

    assert.match(text(await reg.runTool("pane_snapshot", { pane_id: "p1" }, c)), /Next/);
    assert.match(text(await reg.runTool("pane_lease", { pane_id: "p1", op: "yield", reason: "stuck" }, c)), /lease paused/);
    assert.deepEqual(core.calls.find((x) => x.method === "pane.lease")!.params, { agent_id: "coder", pane_id: "p1", op: "yield", reason: "stuck" });
    assert.match(text(await reg.runTool("pane_list", {}, c)), /p1 https:\/\/app\.test/);

    await reg.runTool("pane_open", { url: "https://app.test/", canvas: "main" }, c);
    assert.deepEqual(core.calls.filter((x) => x.method === "pane.open")[1]!.params, { agent_id: "coder", session_id: "s-1", url: "https://app.test/", canvas: "main" });
    assert.match(text(await reg.runTool("canvas_show", { pane_id: "p1", canvas: "canvas2" }, c)), /Canvas 2/);
    assert.deepEqual(core.calls.find((x) => x.method === "pane.canvas_show")!.params, { agent_id: "coder", pane_id: "p1", canvas: "canvas2" });
  } finally {
    await core.close();
  }
});

test("controller errors reach the agent as tool errors with the controller's code", async () => {
  const core = await fakeCore((method) =>
    method === "pane.list" ? { result: { panes: [] } } : { error: { code: "E_FORBIDDEN", message: "pane p9 belongs to another agent", retryable: false } },
  );
  try {
    const host = await probePaneHost(paneCoreFrom(core.client), "coder");
    const reg = new Registry();
    for (const t of agentPaneTools(host)) reg.register(t);
    const r = await reg.runTool("pane_snapshot", { pane_id: "p9" }, ctx());
    assert.equal(r.details.isError, true);
    assert.match(text(r), /E_FORBIDDEN|another agent/);
  } finally {
    await core.close();
  }
});

test("node without panes: no pane tools are registered", async () => {
  for (const err of [
    { code: "E_UNAVAILABLE", message: "pane.list: panes are not enabled on this node", retryable: false },
    { code: "E_NOT_FOUND", message: "Method not found", retryable: false },
  ]) {
    const core = await fakeCore(() => ({ error: err }));
    try {
      const host = await probePaneHost(paneCoreFrom(core.client), "coder", { delayMs: 1 });
      assert.equal(host, undefined);
      assert.equal(core.calls.length, 1, "a definite no is not retried");
      assert.deepEqual(agentPaneTools(host), []);
    } finally {
      await core.close();
    }
  }
});

test("probe retries while aux-node's pane socket is still starting", async () => {
  const core = await fakeCore((_m, _p, n) => (n < 3 ? { error: { code: "E_UNAVAILABLE", message: "aux pane controller unreachable", retryable: true } } : { result: { panes: [] } }));
  try {
    assert.ok(await probePaneHost(paneCoreFrom(core.client), "coder", { delayMs: 1 }));
    assert.equal(core.calls.filter((x) => x.method === "pane.list").length, 3);
  } finally {
    await core.close();
  }
  const down = await fakeCore(() => ({ error: { code: "E_UNAVAILABLE", message: "aux pane controller unreachable", retryable: true } }));
  try {
    assert.equal(await probePaneHost(paneCoreFrom(down.client), "coder", { attempts: 2, delayMs: 1 }), undefined);
    assert.equal(down.calls.length, 2);
  } finally {
    await down.close();
  }
});

test("a missing controller answers E_UNAVAILABLE (tools' own behaviour)", async () => {
  const reg = new Registry();
  for (const t of paneTools(() => undefined)) reg.register(t);
  const c = ctx();
  assert.equal((await reg.availability(c)).available.length, 0);
  const r = await reg.runTool("pane_list", {}, c);
  assert.equal(r.details.isError, true);
  assert.match(text(r), /E_UNAVAILABLE|no pane controller/);
});

// The agent can call app_learn. It rides pane.act as {kind:"app_learn"} (the node's learn service answers; Apprentice only).
test("app_learn is offered with the core-backed host and reaches the node as pane.act {kind: app_learn}; a refusal keeps its code and words", async () => {
  let apprentice = false;
  const core = await fakeCore((method, params) => {
    if (method === "pane.list") return { result: { panes: [] } };
    if (method !== "pane.act") return { error: { code: "E_NOT_FOUND", message: "Method not found", retryable: false } };
    const req = params.request as { kind: string; action: string };
    if (!apprentice) return { error: { code: "E_NEEDS_APPRENTICE", message: "Learning an app's API works only in Apprentice mode. Ask the owner to switch to Apprentice mode.", retryable: false } };
    if (req.action === "start") return { result: { id: "la-1", pane_id: "p1", app: { name: "World map", origin: "http://maps.test" }, state: "learning", started_at: "2026-11-30T10:00:00Z", ends_at: "2026-11-30T10:10:00Z", seen: 0, calls: 0, writes: 0 } };
    if (req.action === "status") return { result: { learning: false, sessions: [] } };
    return { result: { session: { id: "la-1", pane_id: "p1", app: { name: "World map", origin: "http://maps.test" }, state: "stopped", started_at: "x", ends_at: "y", seen: 4, calls: 3, writes: 0 }, reason: "owner", duration_ms: 1000, endpoints: [{ method: "GET", host: "maps.test", path: "/api/layers", count: 3, write: false }], linked: 0, capture: { ref: "sha256:" + "a".repeat(64), sha256: "a".repeat(64), expires_at: "2026-12-07T10:00:00Z" }, message: "Stopped learning World map: 3 calls." } };
  });
  try {
    const host = await probePaneHost(paneCoreFrom(core.client), "coder", { delayMs: 1 });
    assert.ok(host);
    assert.deepEqual(agentAppLearnTools(undefined), []);
    assert.deepEqual(agentAppLearnTools({} as never), [], "a host without a learn service offers no app_learn");
    const reg = new Registry();
    for (const t of agentAppLearnTools(host)) reg.register(t);
    const c = ctx();
    assert.deepEqual((await reg.availability(c)).available.map((t) => t.name), ["app_learn"]);

    const refused = await reg.runTool("app_learn", { action: "start", pane_id: "p1" }, c);
    assert.equal(refused.details.isError, true);
    assert.match(text(refused), /E_NEEDS_APPRENTICE/);
    assert.match(text(refused), /Apprentice mode/);

    apprentice = true;
    const started = await reg.runTool("app_learn", { action: "start", pane_id: "p1", app_name: "World map" }, c);
    assert.match(text(started), /learning World map's API on pane p1 \(session la-1\)/);
    assert.deepEqual(core.calls.filter((x) => x.method === "pane.act" && (x.params.request as { action: string }).action === "start").at(-1)!.params, { agent_id: "coder", pane_id: "p1", request: { kind: "app_learn", action: "start", app_name: "World map" } });
    assert.match(text(await reg.runTool("app_learn", { action: "status" }, c)), /not learning/);
    const status = actCalls(core).at(-1)!.params;
    assert.equal(status.pane_id, "*", "status without a pane asks for the agent's own session");
    const stopped = text(await reg.runTool("app_learn", { action: "stop" }, c));
    assert.match(stopped, /GET maps\.test\/api\/layers x3/);
    assert.match(stopped, /raw capture \(secrets removed\) is kept until 2026-12-07/);
  } finally {
    await core.close();
  }
});

// Explore-an-app: the full Watch/Learn rides the same pane.act {kind:"app_learn"} request (the core forwards only
// what the node's pane socket already takes: action, pane_id, app_name), with what the tool adds packed into app_name as "wl1:" + JSON.
test("R108: app_learn explore / save / stop-with-a-name reach the node as the same app_learn request, the extras packed in app_name (wl1:)", async () => {
  const sess = { id: "la-1", pane_id: "p1", app: { name: "Shop", origin: "http://shop.test" }, state: "learning", started_at: "2026-12-03T10:00:00Z", ends_at: "2026-12-03T10:10:00Z", seen: 0, calls: 0, writes: 0 };
  const core = await fakeCore((method, params) => {
    if (method === "pane.list") return { result: { panes: [] } };
    if (method !== "pane.act") return { error: { code: "E_NOT_FOUND", message: "Method not found", retryable: false } };
    const req = params.request as { kind: string; action: string; app_name?: string };
    if (req.action === "start") return { result: { ...sess, watch: { explore: true, ends_at: "2026-12-03T10:07:00Z", steps: 0, refused: 0 } } };
    if (req.action === "stop" && /"keep":true/.test(req.app_name ?? "")) return { result: { saved: { title: "Shop: Open the monthly report", name: "Open the monthly report", steps: 3 }, steps: 3, ends_at: "2026-12-03T10:07:00Z", message: "ok" } };
    if (req.action === "stop") return { result: { session: { ...sess, state: "stopped", calls: 2 }, reason: "owner", duration_ms: 5, endpoints: [], linked: 0, capture: null, message: "Stopped learning Shop's API.", watch: { saved: [{ title: "Shop: Find an order", name: "Find an order", steps: 2 }], steps: 2, explore: true, refused: 1 } } };
    return { result: { learning: false, sessions: [] } };
  });
  try {
    const host = await probePaneHost(paneCoreFrom(core.client), "coder", { delayMs: 1 });
    const reg = new Registry();
    for (const t of agentAppLearnTools(host)) reg.register(t);
    const c = ctx();
    const started = text(await reg.runTool("app_learn", { action: "start", pane_id: "p1", explore: true, minutes: 7 }, c));
    assert.match(started, /exploring Shop on pane p1/);
    const sent = actCalls(core).at(-1)!.params as { pane_id: string; request: { kind: string; action: string; app_name: string } };
    assert.equal(sent.pane_id, "p1");
    assert.equal(sent.request.kind, "app_learn");
    assert.equal(sent.request.action, "start");
    assert.deepEqual(JSON.parse(sent.request.app_name.slice(4)), { explore: true, minutes: 7 });
    assert.ok(sent.request.app_name.startsWith("wl1:"));

    const saved = text(await reg.runTool("app_learn", { action: "save", skill_name: "Open the monthly report" }, c));
    assert.match(saved, /saved "Open the monthly report"/);
    const save = actCalls(core).at(-1)!.params as { pane_id: string; request: { action: string; app_name: string } };
    assert.equal(save.pane_id, "*");
    assert.equal(save.request.action, "stop", "a save is a stop that keeps going, so the core and the pane socket need nothing new");
    assert.deepEqual(JSON.parse(save.request.app_name.slice(4)), { keep: true, skill: "Open the monthly report" });

    const stopped = text(await reg.runTool("app_learn", { action: "stop", skill_name: "Find an order" }, c));
    assert.match(stopped, /"Find an order"/);
    assert.deepEqual(JSON.parse((actCalls(core).at(-1)!.params as { request: { app_name: string } }).request.app_name.slice(4)), { skill: "Find an order" });
    await reg.runTool("app_learn", { action: "stop", save: false }, c);
    assert.deepEqual(JSON.parse((actCalls(core).at(-1)!.params as { request: { app_name: string } }).request.app_name.slice(4)), { save: false });

    // an old plain start is unchanged: no wl1 hint, the app name goes as it was
    await reg.runTool("app_learn", { action: "start", pane_id: "p1", app_name: "World map" }, c);
    assert.equal((actCalls(core).at(-1)!.params as { request: { app_name: string } }).request.app_name, "World map");
  } finally {
    await core.close();
  }
});

// ---------------------------------------------------------------------------------------------------------------- app_op

test("app_op is visible on a node with panes (it was hidden) and every call is a pane.act {kind:\"app_op\"} carrying the agent id, never a function", async () => {
  const view = { ok: true, tagged: { trust: "untrusted", source: "app-op", op: "list_orders", kind: "http", data: ["1001", "1002"] }, step: { tier: "API", via: "pane", ms: 12, event_id: "ev-5" } };
  const core = await fakeCore((method, params) => {
    if (method === "pane.list") return { result: { panes: [PANE] } };
    if (method === "pane.act") {
      const rq = params.request as { kind?: string; action?: string };
      if (rq.kind !== "app_op") return { error: { code: "E_BAD_REQUEST", message: "unexpected request", retryable: false } };
      if (rq.action === "list") return { result: [{ name: "list_orders", kind: "http", description: "List orders", auth: "pane-profile", params: {} }] };
      if (rq.action === "match") return { result: { name: "list_orders" } };
      return { result: view };
    }
    return { error: { code: "E_NOT_FOUND", message: "Method not found", retryable: false } };
  });
  try {
    const host = await probePaneHost(paneCoreFrom(core.client), "coder", { delayMs: 1 });
    assert.ok(host?.appOps, "the core-backed host has appOps");
    const reg = new Registry();
    for (const t of agentPaneTools(host)) reg.register(t);
    const c = ctx();
    assert.ok((await reg.availability(c)).available.some((t) => t.name === "app_op"), "app_op is listed");

    const list = await reg.runTool("app_op", { app: "https://app.test" }, c);
    assert.match(text(list), /list_orders: List orders/);
    assert.deepEqual(actCalls(core)[0]!.params, { agent_id: "coder", pane_id: "*", request: { kind: "app_op", action: "list", app: "https://app.test" } });

    const out = await reg.runTool("app_op", { app: "https://app.test", op: "list_orders", args: { status: "open" }, pane_id: "p1" }, c);
    assert.match(text(out), /untrusted data from learned op list_orders/);
    assert.match(text(out), /1001/);
    const call = actCalls(core)[1]!.params;
    assert.deepEqual(call, { agent_id: "coder", pane_id: "p1", request: { kind: "app_op", action: "call", app: "https://app.test", op: "list_orders", args: { status: "open" }, session_id: "s-1" } });
    assert.ok(!JSON.stringify(call).includes("fetch"), "the egress fetch stays in the agent process");

    const read = await reg.runTool("pane_act", { pane_id: "p1", kind: "read", text: "list the orders" }, c);
    assert.match(text(read), /read via API list_orders/);
    assert.match(text(read), /1002/);
    const acts = actCalls(core).map((x) => (x.params.request as { action?: string }).action);
    assert.deepEqual(acts, ["list", "call", "match", "call"]);
  } finally {
    await core.close();
  }
});

test("app_op failure reaches the agent with the code, the stale note and the next rung; a core error keeps its code", async () => {
  const core = await fakeCore((method, params) => {
    if (method === "pane.list") return { result: { panes: [PANE] } };
    const rq = (params.request ?? {}) as { app?: string };
    if (rq.app === "https://gone.test") return { error: { code: "E_NOT_FOUND", message: "no open pane p9", retryable: false } };
    return { result: { ok: false, code: "op_check_failed", message: "list_orders: check failed ($.orders is missing). The op list_orders is marked stale and will not be called again until it is re-learned. Re-learn it in Apprentice mode.\n\n[page now, rung 2]\n[e1] button Go", step: { tier: "API", event_id: "ev-9" } } };
  });
  try {
    const host = await probePaneHost(paneCoreFrom(core.client), "coder", { delayMs: 1 });
    const reg = new Registry();
    for (const t of agentPaneTools(host)) reg.register(t);
    const r = await reg.runTool("app_op", { app: "https://app.test", op: "list_orders" }, ctx());
    assert.equal(r.details.isError, true);
    assert.match(text(r), /op_check_failed/);
    assert.match(text(r), /marked stale/);
    assert.match(text(r), /Next rung: pane_snapshot and pane_act/);
    assert.match(text(r), /\[e1\] button Go/);
    const gone = await reg.runTool("app_op", { app: "https://gone.test", op: "x" }, ctx());
    assert.equal(gone.details.isError, true);
    assert.match(text(gone), /E_NOT_FOUND|no open pane p9/);
  } finally {
    await core.close();
  }
});

// ---------------------------------------------------------------------------------------------------- desktop tools

test("a node with a Windows desktop: desktop_snapshot and desktop_act are offered and reach it as pane.act {kind:\"desktop\"}", async () => {
  const core = await fakeCore((method, params) => {
    if (method === "pane.list") return { result: { panes: [] } };
    const rq = (params.request ?? {}) as { kind?: string; action?: string; verb?: string };
    if (method === "pane.act" && rq.kind === "desktop") {
      if (rq.action === "status") return { result: { available: true } };
      if (rq.action === "snapshot") return { result: { ok: true, text: "[e1] Edit \"Text editor\"", nodes: 1, truncated: false } };
      if (rq.action === "act") return { result: { ok: true, step: { tier: "UIA" } } };
    }
    return { error: { code: "E_NOT_FOUND", message: "Method not found", retryable: false } };
  });
  try {
    const host = await probePaneHost(paneCoreFrom(core.client), "coder", { delayMs: 1 });
    assert.ok(host?.desktop, "the node answered available: true");
    const reg = new Registry();
    for (const t of agentPaneTools(host)) reg.register(t);
    const c = ctx();
    const names = (await reg.availability(c)).available.map((t) => t.name);
    assert.ok(names.includes("desktop_snapshot") && names.includes("desktop_act"), names.join(","));

    const snap = await reg.runTool("desktop_snapshot", { window: { process: "notepad" } }, c);
    assert.match(text(snap), /untrusted app content/);
    assert.match(text(snap), /\[e1\] Edit/);
    const act = await reg.runTool("desktop_act", { window: { process: "notepad" }, verb: "setvalue", ref: "e1", value: "hi" }, c);
    assert.match(text(act), /setvalue done on e1/);
    const sent = core.calls.filter((x) => x.method === "pane.act").map((x) => x.params);
    assert.deepEqual(sent[1], { agent_id: "coder", pane_id: "*", request: { kind: "desktop", action: "snapshot", window: { process: "notepad" } } });
    assert.deepEqual(sent[2], { agent_id: "coder", pane_id: "*", request: { kind: "desktop", action: "act", window: { process: "notepad" }, verb: "setvalue", ref: "e1", value: "hi" } });
    assert.ok(!JSON.stringify(sent).includes("redact"), "an agent cannot ask for an unredacted snapshot");
  } finally {
    await core.close();
  }
});

test("a node without a Windows desktop (Linux, or an older node): the desktop tools are not offered", async () => {
  for (const answer of [{ result: { available: false } }, { error: { code: "E_BAD_REQUEST", message: "unexpected request", retryable: false } }]) {
    const core = await fakeCore((method, params) => {
      if (method === "pane.list") return { result: { panes: [] } };
      if (method === "pane.act" && (params.request as { kind?: string }).kind === "desktop") return answer;
      return { error: { code: "E_NOT_FOUND", message: "Method not found", retryable: false } };
    });
    try {
      const host = await probePaneHost(paneCoreFrom(core.client), "coder", { delayMs: 1 });
      assert.ok(host, "the node still has panes");
      assert.equal(host.desktop, undefined);
      const reg = new Registry();
      for (const t of agentPaneTools(host)) reg.register(t);
      const av = await reg.availability(ctx());
      assert.ok(!av.available.some((t) => t.name.startsWith("desktop_")));
      assert.ok(av.hidden.some((t) => t.name === "desktop_snapshot"));
    } finally {
      await core.close();
    }
  }
});

// ---------------------------------------------------------------------------------------------------- one session per tab

const REFUSAL = "That tab belongs to mission Arrivals count. Say it in that mission's chat.";
const MISSION_TAB = { ...PANE, session: { kind: "mission", id: "m1", label: "Arrivals count" } };

/** A node whose pane p1 has the row `row`; every pane call but the list succeeds. */
function claimCore(row: Record<string, unknown> = MISSION_TAB) {
  return fakeCore((method, params) => {
    if (method === "pane.list") return { result: { panes: [row] } };
    if (method === "pane.snapshot") return { result: { text: "[e1] button Go", url: "https://app.test/" } };
    if (method === "pane.act") {
      if ((params.request as { kind?: string }).kind === "desktop") return { result: { available: false } };
      return { result: { ok: true, step: 1, kind: "click", summary: "clicked e1" } };
    }
    return { error: { code: "E_NOT_FOUND", message: "Method not found", retryable: false } };
  });
}

const forbidden = (e: unknown): boolean => {
  assert.equal((e as { code?: unknown }).code, "E_FORBIDDEN");
  assert.equal((e as Error).message, REFUSAL);
  return true;
};
const sentOf = (core: { calls: Array<{ method: string }> }, method: string) => core.calls.filter((x) => x.method === method);
const opCall = (sessionId?: string) => ({ agentId: "coder", paneId: "p1", app: "https://app.test", op: "list_orders", args: {}, ...(sessionId ? { sessionId } : {}) });

test("R205-D: another session's pane_act on a mission's tab is refused with E_FORBIDDEN and no pane.act is sent", async () => {
  const core = await claimCore();
  try {
    const host = new CorePaneHost(paneCoreFrom(core.client), { claims: true });
    for (const sessionId of ["agent-chat-1", "mission:m2", "mission:m10"]) {
      await assert.rejects(async () => host.act("p1", "coder", { kind: "click", ref: "e1" }, { sessionId }), forbidden, sessionId);
    }
    assert.equal(sentOf(core, "pane.act").length, 0);
    assert.ok(sentOf(core, "pane.list").length >= 1);
  } finally {
    await core.close();
  }
});

test("R205-D: another session's pane_snapshot of a mission's tab is refused and no pane.snapshot is sent", async () => {
  const core = await claimCore();
  try {
    const host = new CorePaneHost(paneCoreFrom(core.client), { claims: true });
    await assert.rejects(async () => host.snapshot("p1", "coder", { sessionId: "agent-chat-1" }), forbidden);
    assert.equal(sentOf(core, "pane.snapshot").length, 0);
  } finally {
    await core.close();
  }
});

test("R205-D: another session's app_op in a mission's tab is refused and no pane.act is sent", async () => {
  const core = await claimCore();
  try {
    const host = new CorePaneHost(paneCoreFrom(core.client), { claims: true });
    await assert.rejects(async () => host.appOps.call(opCall("agent-chat-1")), forbidden);
    assert.equal(sentOf(core, "pane.act").length, 0);
  } finally {
    await core.close();
  }
});

test("R205-D: probePaneHost turns the ownership check on: the pane_act tool of a chat session gets the refusal line", async () => {
  const core = await claimCore();
  try {
    const host = await probePaneHost(paneCoreFrom(core.client), "coder", { delayMs: 1 });
    assert.ok(host);
    const reg = new Registry();
    for (const t of agentPaneTools(host)) reg.register(t);
    const r = await reg.runTool("pane_act", { pane_id: "p1", kind: "click", ref: "e1" }, ctx());
    assert.equal(r.details.isError, true, text(r));
    assert.ok(text(r).includes(REFUSAL), text(r));
    assert.equal(actCalls(core).length, 0);
  } finally {
    await core.close();
  }
});

test("R205-D: the mission's own session (and its segments) acts, reads and runs ops in its tab", async () => {
  const core = await claimCore();
  try {
    const host = new CorePaneHost(paneCoreFrom(core.client), { claims: true });
    for (const sessionId of ["mission:m1", "mission:m1:2"]) {
      await host.act("p1", "coder", { kind: "click", ref: "e1" }, { sessionId });
      await host.snapshot("p1", "coder", { sessionId });
      await host.appOps.call(opCall(sessionId));
    }
    assert.equal(sentOf(core, "pane.act").length, 4);
    assert.equal(sentOf(core, "pane.snapshot").length, 2);
  } finally {
    await core.close();
  }
});

test("R205-D: a free tab, a chat session's tab, a screenshot and a call without a session id are not refused", async () => {
  for (const row of [PANE, { ...PANE, session: { kind: "chat", id: "coder#s-9", label: "chat with coder" } }]) {
    const core = await claimCore(row);
    try {
      const host = new CorePaneHost(paneCoreFrom(core.client), { claims: true });
      await host.act("p1", "coder", { kind: "click", ref: "e1" }, { sessionId: "agent-chat-1" });
      await host.snapshot("p1", "coder", { sessionId: "agent-chat-1" });
      assert.equal(sentOf(core, "pane.act").length, 1);
      assert.equal(sentOf(core, "pane.snapshot").length, 1);
    } finally {
      await core.close();
    }
  }
  const core = await claimCore();
  try {
    const host = new CorePaneHost(paneCoreFrom(core.client), { claims: true });
    await host.act("p1", "coder", { kind: "screenshot" }, { sessionId: "agent-chat-1" });
    await host.act("p1", "coder", { kind: "click", ref: "e1" });
    await host.snapshot("p1", "coder");
    await host.appOps.call(opCall());
    assert.equal(sentOf(core, "pane.act").length, 3);
    assert.equal(sentOf(core, "pane.snapshot").length, 1);
  } finally {
    await core.close();
  }
});

test("R205-D: a failing pane.list passes the call through", async () => {
  const core = await fakeCore((method) => {
    if (method === "pane.list") return { error: { code: "E_INTERNAL", message: "list broke", retryable: false } };
    if (method === "pane.snapshot") return { result: { text: "[e1] button Go", url: "https://app.test/" } };
    return { result: { ok: true, step: 1, kind: "click", summary: "clicked e1" } };
  });
  try {
    const host = new CorePaneHost(paneCoreFrom(core.client), { claims: true });
    await host.act("p1", "coder", { kind: "click", ref: "e1" }, { sessionId: "agent-chat-1" });
    await host.snapshot("p1", "coder", { sessionId: "agent-chat-1" });
    assert.equal(sentOf(core, "pane.act").length, 1);
    assert.equal(sentOf(core, "pane.snapshot").length, 1);
  } finally {
    await core.close();
  }
});

test("R205-D: without the claims option the host makes no extra core call", async () => {
  const core = await claimCore();
  try {
    const host = new CorePaneHost(paneCoreFrom(core.client));
    await host.act("p1", "coder", { kind: "click", ref: "e1" }, { sessionId: "agent-chat-1" });
    await host.snapshot("p1", "coder", { sessionId: "agent-chat-1" });
    await host.appOps.call(opCall("agent-chat-1"));
    assert.deepEqual(core.calls.map((x) => x.method), ["pane.act", "pane.snapshot", "pane.act"]);
  } finally {
    await core.close();
  }
});

// The agent's pane.act call waits at least as long as the machine holds an action for the owner's OK
// (APPROVAL_HOLD_MS, 15 min), plus a margin, so the call does not give up while the owner is still deciding.
test("D42: pane.act waits at least the approval hold plus a margin, taken from the one constant", async () => {
  const seen: Array<{ method: string; timeoutMs: number }> = [];
  const core: PaneCore = {
    async call<R>(method: string, _params: Record<string, unknown>, opts: { timeoutMs: number }): Promise<R> {
      seen.push({ method, timeoutMs: opts.timeoutMs });
      return {} as R;
    },
  };
  const host = new CorePaneHost(core);
  await host.act("pane-1", "agent-1", { kind: "click" });
  const act = seen.find((s) => s.method === "pane.act")!;
  assert.ok(act.timeoutMs >= APPROVAL_HOLD_MS + 10_000, `act timeout ${act.timeoutMs} must cover the ${APPROVAL_HOLD_MS} ms hold plus a margin`);
  assert.ok(act.timeoutMs <= APPROVAL_HOLD_MS + 120_000, "the margin stays small");
});

// ------------------------------------------- the Overlord chat's helper acts only on its mission's machine (pane-host.ts guard)

type ChatMachine = { node: string; name: string; here: boolean; cannot_see?: string };
const ELSEWHERE: ChatMachine = { node: "n-local", name: "effibit01", here: false };
const BLIND = "I cannot see effibit01's tab right now.";
const OTHER_LINE = "refused: that pane is on n-local, not on effibit01, the machine of this mission.";

/** The helper's pane tools over a real socket; `machine` is what fleet.take_work {chat_machine} answers (an Error: the bus call fails). */
async function helperTools(machine: ChatMachine | null | Error) {
  const core = await fakeCore((method) => {
    if (method === "pane.list") return { result: { panes: [PANE] } };
    if (method === "pane.open") return { result: { pane: PANE, snapshot: "[e1] button Go" } };
    if (method === "pane.snapshot") return { result: { text: "[e2] link Next", url: "https://app.test/" } };
    if (method === "pane.act") return { result: { ok: true, step: 1, kind: "click", summary: "clicked e1" } };
    return { error: { code: "E_NOT_FOUND", message: "Method not found", retryable: false } };
  });
  const host = await probePaneHost(paneCoreFrom(core.client), "overlord-assist", { delayMs: 1 });
  const reg = new Registry();
  for (const t of [...agentPaneTools(host), ...fleetWorkTools]) reg.register(t);
  const busCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const busRequest = async (method: string, params: Record<string, unknown>): Promise<unknown> => {
    busCalls.push({ method, params });
    if (!params.chat_machine) return { done: true, ok: true, text: "effibit01 did it." };
    if (machine instanceof Error) throw machine;
    return { machine };
  };
  let n = 0;
  const run = (name: string, args: Record<string, unknown>, agentId = "overlord-assist") => reg.runTool(name, args, { ...ctx(), agentId, toolCallId: `tc-${++n}`, core: { busRequest } });
  const click = () => run("pane_act", { pane_id: "p1", kind: "click", ref: "e1" });
  return { core, busCalls, run, click };
}

test("helper guard: a mission whose machine is another node refuses pane_act and pane_open in code; cannot_see is the refusal line", async () => {
  for (const [machine, line] of [[ELSEWHERE, OTHER_LINE], [{ ...ELSEWHERE, cannot_see: BLIND }, `refused: ${BLIND}`]] as const) {
    const h = await helperTools(machine);
    try {
      const act = await h.click();
      assert.equal(act.details.isError, true, text(act));
      assert.ok(text(act).includes(`E_FORBIDDEN ${line}`), text(act));
      assert.equal(actCalls(h.core).length, 0);
      // a "wait" that carries a click in actions is run as that click
      const hidden = await h.run("pane_act", { pane_id: "p1", kind: "wait", actions: [{ kind: "click", ref: "e1" }] });
      assert.ok(text(hidden).includes(`E_FORBIDDEN ${line}`), text(hidden));
      assert.equal(actCalls(h.core).length, 0);
      const open = await h.run("pane_open", { url: "https://app.test/" });
      assert.equal(open.details.isError, true, text(open));
      assert.ok(text(open).includes(`E_FORBIDDEN ${line}`), text(open));
      assert.equal(sentOf(h.core, "pane.open").length, 0);
      assert.deepEqual(h.busCalls[0], { method: "fleet.take_work", params: { session_id: "s-1", chat_machine: true } });
    } finally {
      await h.core.close();
    }
  }
});

test("helper guard: a mission whose machine is this node acts; with cannot_see pane_act is refused and pane_open is allowed", async () => {
  const here: ChatMachine = { node: "n-eff", name: "effibit01", here: true };
  const h = await helperTools(here);
  try {
    const act = await h.click();
    assert.equal(act.details.isError, false, text(act));
    assert.equal(actCalls(h.core).length, 1);
  } finally {
    await h.core.close();
  }
  const b = await helperTools({ ...here, cannot_see: BLIND });
  try {
    assert.ok(text(await b.click()).includes(`E_FORBIDDEN refused: ${BLIND}`));
    assert.equal(actCalls(b.core).length, 0);
    const open = await b.run("pane_open", { url: "https://app.test/" });
    assert.equal(open.details.isError, false, text(open));
    assert.equal(sentOf(b.core, "pane.open").length, 1);
  } finally {
    await b.core.close();
  }
});

test("helper guard: a plain chat session (machine null) is untouched, and another agent never asks the node", async () => {
  const h = await helperTools(null);
  try {
    assert.equal((await h.click()).details.isError, false);
    assert.equal(actCalls(h.core).length, 1);
    assert.equal(h.busCalls.length, 1);
    await h.run("pane_act", { pane_id: "p1", kind: "click", ref: "e2" }, "coder");
    assert.equal(h.busCalls.length, 1, "no busRequest for agent coder");
  } finally {
    await h.core.close();
  }
});

test("helper guard: pane_snapshot and pane_list of this machine's own pane still work in another node's mission chat", async () => {
  const h = await helperTools(ELSEWHERE);
  try {
    assert.match(text(await h.run("pane_snapshot", { pane_id: "p1" })), /Next/);
    assert.match(text(await h.run("pane_list", {})), /p1 https:\/\/app\.test/);
    assert.ok(text(await h.click()).includes(OTHER_LINE), "the looks passed with the guard on: a click in the same chat is refused");
  } finally {
    await h.core.close();
  }
});

test("helper guard: take_work to the mission's machine is not refused", async () => {
  const h = await helperTools(ELSEWHERE);
  try {
    const r = await h.run("take_work", { machine: "effibit01", instruction: "click Layers" });
    assert.equal(r.details.isError, false, text(r));
    assert.ok(text(r).includes("effibit01 did it."), text(r));
    assert.deepEqual(h.busCalls, [{ method: "fleet.take_work", params: { session_id: "s-1", machine: "effibit01", instruction: "click Layers" } }]);
    assert.ok(text(await h.click()).includes(OTHER_LINE), "handed over with the guard on: the same click done here is refused");
  } finally {
    await h.core.close();
  }
});

test("helper guard: when the node cannot say which machine the chat is for, pane_act is refused with E_UNAVAILABLE (fail closed)", async () => {
  const h = await helperTools(new Error("bus down"));
  try {
    const r = await h.click();
    assert.equal(r.details.isError, true, text(r));
    assert.match(text(r), /E_UNAVAILABLE/);
    assert.equal(actCalls(h.core).length, 0);
  } finally {
    await h.core.close();
  }
});

// ------------------------------------------------ cu7: computer_use desktop tools over the core (picture, pointer verbs, batched)

const JPEG_1PX = "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=";

/** A node with a desktop; `machine` set: the agent is the Overlord chat's helper and its mission's machine is that. */
async function cuHost(machine?: ChatMachine) {
  const core = await fakeCore((method, params) => {
    if (method === "pane.list") return { result: { panes: [] } };
    const rq = (params.request ?? {}) as { kind?: string; action?: string; picture?: boolean; capture_after?: boolean; verb?: string };
    if (method === "pane.act" && rq.kind === "desktop") {
      if (rq.action === "status") return { result: { available: true } };
      if (rq.action === "snapshot") return { result: { ok: true, text: "e1 Window\n  e2 Button \"OK\" id=OkButton", nodes: 2, truncated: false, ...(rq.picture ? { picture: { jpeg: JPEG_1PX, w: 1280, h: 720 }, rects: { e2: { x: 400, y: 300, w: 100, h: 40 } } } : {}) } };
      if (rq.action === "act")
        return rq.verb === "key"
          ? { result: { ok: false, code: "sensitive_batched", message: "\"the key ctrl+s\" needs the owner's yes every time", verdict: "stopped", step: { tier: "UIA" } } }
          : { result: { ok: true, verdict: "delivered", route: "window_message", via: "WM_LBUTTONDOWN/UP", step: { tier: "UIA" }, ...(rq.capture_after ? { picture: { jpeg: JPEG_1PX, w: 1280, h: 720 } } : {}) } };
    }
    if (method === "pane.act" && (rq as { kind?: string }).kind === "app_op") return { result: { ok: false, code: "sensitive_batched", message: "stopped", step: { tier: "UIA" } } };
    return { error: { code: "E_NOT_FOUND", message: "Method not found", retryable: false } };
  });
  const host = await probePaneHost(paneCoreFrom(core.client), machine ? "overlord-assist" : "coder", { delayMs: 1 });
  const specs = agentPaneTools(host);
  const cu = new Registry();
  for (const t of specs) {
    const v = (t as { computerUse?: Parameters<Registry["register"]>[0] }).computerUse;
    if (v) cu.register(v);
  }
  const busRequest = async () => ({ machine });
  let n = 0;
  const run = (name: string, args: Record<string, unknown>) => cu.runTool(name, args, { ...ctx(), ...(machine ? { agentId: "overlord-assist", core: { busRequest } } : {}), toolCallId: `cu-${++n}` });
  const desk = () => core.calls.filter((x) => x.method === "pane.act" && (x.params.request as { kind?: string; action?: string }).kind === "desktop" && (x.params.request as { action?: string }).action !== "status").map((x) => x.params.request);
  return { core, host, cu, run, desk };
}

test("cu7: a computer_use desktop_snapshot asks the node for the picture and gives the model one picture and the boxes", async () => {
  const h = await cuHost();
  try {
    assert.deepEqual(h.cu.list().map((t) => t.name).sort(), ["desktop_act", "desktop_snapshot"]);
    const r = await h.run("desktop_snapshot", { window: { process: "notepad" } });
    assert.equal(r.details.isError, false, text(r));
    assert.equal(r.content.filter((c) => c.type === "image").length, 1);
    assert.match(text(r), /e2 400,300 100x40/);
    assert.deepEqual(h.desk(), [{ kind: "desktop", action: "snapshot", window: { process: "notepad" }, picture: true }]);
  } finally {
    await h.core.close();
  }
});

test("cu7: a computer_use desktop_act reaches the node with verb, point, route, capture_after and batched, and nothing more", async () => {
  const h = await cuHost();
  try {
    const click = await h.run("desktop_act", { window: { process: "notepad" }, verb: "click", point: { x: 410, y: 310 }, capture_after: true });
    assert.equal(click.details.isError, false, text(click));
    assert.match(text(click), /^verdict: delivered/);
    assert.equal(click.content.filter((c) => c.type === "image").length, 1, "capture_after brings the picture back");
    const key = await h.run("desktop_act", { window: { process: "notepad" }, verb: "key", key: "ctrl+s", batched: true });
    assert.match(text(key), /^verdict: stopped/);
    const drag = await h.run("desktop_act", { window: { process: "notepad" }, verb: "drag", point: { x: 1, y: 2 }, to: { x: 3, y: 4 } });
    assert.equal(drag.details.isError, false, text(drag));
    const typed = await h.run("desktop_act", { window: { process: "notepad" }, verb: "type", text: "hi", ref: "e2", route: "foreground" });
    assert.equal(typed.details.isError, false, text(typed));
    const scroll = await h.run("desktop_act", { window: { process: "notepad" }, verb: "scroll", point: { x: 5, y: 6 }, dy: -2, dx: 1 });
    assert.equal(scroll.details.isError, false, text(scroll));
    assert.deepEqual(h.desk(), [
      { kind: "desktop", action: "act", window: { process: "notepad" }, verb: "click", point: { x: 410, y: 310 }, route: "background", capture_after: true },
      { kind: "desktop", action: "act", window: { process: "notepad" }, verb: "key", key: "ctrl+s", route: "background", batched: true },
      { kind: "desktop", action: "act", window: { process: "notepad" }, verb: "drag", point: { x: 1, y: 2 }, to: { x: 3, y: 4 }, route: "background" },
      { kind: "desktop", action: "act", window: { process: "notepad" }, verb: "type", ref: "e2", text: "hi", route: "foreground" },
      { kind: "desktop", action: "act", window: { process: "notepad" }, verb: "scroll", point: { x: 5, y: 6 }, dy: -2, dx: 1, route: "background" },
    ]);
  } finally {
    await h.core.close();
  }
});

test("cu7: the computer_use variants keep the helper guard: another machine's mission chat refuses the act and sends nothing", async () => {
  const h = await cuHost(ELSEWHERE);
  try {
    const r = await h.run("desktop_act", { window: { process: "notepad" }, verb: "click", point: { x: 1, y: 1 } });
    assert.equal(r.details.isError, true, text(r));
    assert.ok(text(r).includes(`E_FORBIDDEN ${OTHER_LINE}`), text(r));
    assert.deepEqual(h.desk(), []);
  } finally {
    await h.core.close();
  }
});

test("cu7: app_op's host forwards batched:true to the node (code mode), and leaves it out otherwise", async () => {
  const h = await cuHost();
  try {
    await h.host!.appOps.call({ agentId: "coder", app: "desktop:calculator", op: "do_it", args: {}, batched: true });
    await h.host!.appOps.call({ agentId: "coder", app: "desktop:calculator", op: "do_it", args: {} });
    const ops = h.core.calls.filter((x) => x.method === "pane.act" && (x.params.request as { kind?: string }).kind === "app_op").map((x) => x.params.request as Record<string, unknown>);
    assert.equal(ops[0]!.batched, true);
    assert.equal("batched" in ops[1]!, false);
  } finally {
    await h.core.close();
  }
});
