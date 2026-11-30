// Agent pane tools host over the core (defect card t_5ed8bddd): a real CoreClient against an in-process fake core
// socket that answers pane.* the way core/internal/api/pane_tools.go does.
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { CoreClient } from "@trellis/aux-sdk";
import { Registry, paneTools, type ToolContext } from "@trellis/tools";

import { agentAppLearnTools, agentPaneTools, paneCoreFrom, probePaneHost } from "./pane-host.ts";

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

const PANE = { pane_id: "p1", agent_id: "coder", app: "https://app.test", url: "https://app.test/", lease: { state: "agent", holder: "coder" } };

test("node with panes: the five pane tools are registered and call the core with the agent id", async () => {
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
    assert.deepEqual((await reg.availability(c)).available.map((t) => t.name).sort(), ["canvas_show", "pane_act", "pane_lease", "pane_list", "pane_open", "pane_snapshot"]);

    const open = await reg.runTool("pane_open", { url: "https://app.test/" }, c);
    assert.match(text(open), /pane p1 open on https:\/\/app\.test/);
    assert.deepEqual(core.calls.find((x) => x.method === "pane.open")!.params, { agent_id: "coder", session_id: "s-1", url: "https://app.test/" });

    const act = await reg.runTool("pane_act", { pane_id: "p1", kind: "click", ref: "e1", intent: "press go" }, c);
    assert.match(text(act), /stale_ref/);
    assert.deepEqual(core.calls.find((x) => x.method === "pane.act")!.params, { agent_id: "coder", pane_id: "p1", request: { kind: "click", ref: "e1" }, intent: "press go" });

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
    assert.equal(core.calls.length, 3);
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

// R75-2: the agent can call app_learn. It rides pane.act as {kind:"app_learn"} (the node's learn service answers; Apprentice only).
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
    const status = core.calls.filter((x) => x.method === "pane.act").at(-1)!.params;
    assert.equal(status.pane_id, "*", "status without a pane asks for the agent's own session");
    const stopped = text(await reg.runTool("app_learn", { action: "stop" }, c));
    assert.match(stopped, /GET maps\.test\/api\/layers x3/);
    assert.match(stopped, /raw capture \(secrets removed\) is kept until 2026-12-07/);
  } finally {
    await core.close();
  }
});
