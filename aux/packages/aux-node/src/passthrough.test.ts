// Tests for checkpoints.* on aux.v1 over a real socket/pipe, and verifying removed admin passthroughs are unregistered.
// Specification references:
// - schema/v1/aux-api.json (checkpoints.*)
// - specs/005-m1-agent-works-unattended/plan.md Design Decisions 1, 8

import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { test } from "node:test";

import { CoreClient, CoreError, JsonRpcCodes, generateUuidV7, type LedgerEvent } from "@trellis/aux-sdk";

import { Checkpointer } from "../../checkpoints/src/index.ts";
import { startAuxApiServer } from "./api.ts";
import { connect, helloAgent, startFakeCore, tempDir, tempEndpoint, writeConfig } from "./testutil.ts";

const CODER_TOML = `schema_version = 1
persona = "Coder"
role = "coder"
model = "claude-sonnet-4-6"
`;

interface FakeAdminCore {
  endpoint: string;
  calls: Array<{ method: string; params: Record<string, unknown> }>;
  ledger: LedgerEvent[];
  runningAgents: Set<string>;
  setNextError(method: string, code: string, message: string): void;
  close(): Promise<void>;
}

async function startFakeAdminCore(dir: string): Promise<FakeAdminCore> {
  const endpoint = tempEndpoint(dir, "admin-core");
  const sockets = new Set<net.Socket>();
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const ledger: LedgerEvent[] = [];
  const runningAgents = new Set<string>();
  const nextErrors = new Map<string, { code: string; message: string }>();

  const pushLedger = (ev: Partial<LedgerEvent> & { kind: string }): LedgerEvent => {
    const seq = ledger.length + 1;
    const item: LedgerEvent = {
      seq,
      event_id: ev.event_id ?? generateUuidV7(),
      node_id: "n-test",
      ts: ev.ts ?? new Date(Date.parse("2026-11-21T10:00:00.000Z") + seq * 1000).toISOString(),
      agent_id: ev.agent_id === undefined ? "coder" : ev.agent_id,
      session_id: ev.session_id === undefined ? "s1" : ev.session_id,
      turn_id: ev.turn_id ?? null,
      kind: ev.kind,
      principal: ev.principal ?? "core",
      sensitivity: ev.sensitivity ?? "internal",
      payload: ev.payload ?? {},
      payload_hash: "sha256:" + "0".repeat(64),
      prev_hash: "sha256:" + "0".repeat(64),
      hash: "sha256:" + String(seq).padStart(64, "0"),
    };
    ledger.push(item);
    return item;
  };

  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    let rx = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      rx = Buffer.concat([rx, chunk]);
      let nl: number;
      while ((nl = rx.indexOf(0x0a)) !== -1) {
        const line = rx.subarray(0, nl).toString("utf8");
        rx = rx.subarray(nl + 1);
        if (!line.trim()) continue;
        const req = JSON.parse(line) as { id: string; method: string; params?: Record<string, unknown> };
        const p = req.params ?? {};
        const cleanParams: Record<string, unknown> = { ...p };
        delete cleanParams.request_id;
        calls.push({ method: req.method, params: cleanParams });

        const reply = (result: unknown): void => {
          socket.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result }) + "\n");
        };
        const replyErr = (code: string, message: string): void => {
          socket.write(
            JSON.stringify({
              jsonrpc: "2.0",
              id: req.id,
              error: { code: -32000, message, data: { code, message, retryable: false } },
            }) + "\n",
          );
        };

        const injected = nextErrors.get(req.method);
        if (injected) {
          nextErrors.delete(req.method);
          replyErr(injected.code, injected.message);
          continue;
        }

        switch (req.method) {
          case "core.hello":
            reply({ core_version: "0.1.0", api_versions: ["core.v1"], node_id: "n-test", role: "minion", principal: "aux" });
            break;
          case "health.ping":
            reply({ ok: true });
            break;
          case "ledger.read": {
            const from = typeof p.from_seq === "number" && p.from_seq >= 1 ? p.from_seq : 1;
            const limit = typeof p.limit === "number" && p.limit > 0 && p.limit <= 500 ? p.limit : 500;
            const f = (p.filter ?? {}) as { kinds?: string[]; agent_id?: string };
            const out = ledger.filter(
              (e) =>
                e.seq >= from &&
                (!f.kinds?.length || f.kinds.includes(e.kind)) &&
                (!f.agent_id || e.agent_id === f.agent_id),
            );
            reply({ events: out.slice(0, limit) });
            break;
          }
          case "ledger.append": {
            const events = (p.events ?? []) as Array<Record<string, unknown>>;
            const receipts = events.map((inp) => {
              const ev = pushLedger({
                kind: String(inp.kind),
                agent_id: (inp.agent_id as string | null | undefined) ?? null,
                session_id: (inp.session_id as string | null | undefined) ?? null,
                turn_id: (inp.turn_id as string | null | undefined) ?? null,
                sensitivity: (inp.sensitivity as LedgerEvent["sensitivity"]) ?? "internal",
                payload: inp.payload,
                principal: "aux",
              });
              return { event_id: ev.event_id, seq: ev.seq, hash: ev.hash, ts: ev.ts };
            });
            reply({ receipts });
            break;
          }
          case "proc.list": {
            const filter = (p.filter ?? {}) as { owner_agent?: string };
            const launches = Array.from(runningAgents)
              .filter((a) => !filter.owner_agent || filter.owner_agent === a)
              .map((a) => ({ launch_id: `L-${a}`, owner_agent: a, kind: "agent", state: "running" }));
            reply({ launches });
            break;
          }
          default:
            replyErr("E_NOT_FOUND", `unknown method ${req.method}`);
        }
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(endpoint, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  return {
    endpoint,
    calls,
    ledger,
    runningAgents,
    setNextError(method, code, message) {
      nextErrors.set(method, { code, message });
    },
    async close() {
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

test("aux.v1 does not register admin methods (approvals.*, audit.*, budget.*) so aux can never decide approvals", async (t) => {
  const dir = tempDir(t);
  const configDir = writeConfig(dir, { "agents/coder.toml": CODER_TOML });
  const core = await startFakeAdminCore(dir);
  const client = new CoreClient({ endpoint: core.endpoint });
  const srv = await startAuxApiServer({
    core: client,
    socketPath: tempEndpoint(dir, "aux"),
    configDir,
    stateDir: path.join(dir, "state"),
  });
  const cli = await connect(srv.socketPath);

  const removedMethods: Array<[string, Record<string, unknown>]> = [
    ["approvals.list", {}],
    ["approvals.show", { id: "esc-1" }],
    ["approvals.decide", { id: "esc-1", decision: "approve" }],
    ["audit.query", {}],
    ["audit.export", { format: "json" }],
    ["budget.status", {}],
    ["budget.set", { period: "day", agent_id: "coder", limit_usd: 5 }],
  ];

  try {
    const callsBefore = core.calls.length;
    for (const [method, params] of removedMethods) {
      await assert.rejects(
        () => cli.call(method, params),
        (err: unknown) =>
          err instanceof CoreError &&
          err.rpcCode === JsonRpcCodes.METHOD_NOT_FOUND &&
          err.code === "E_NOT_FOUND",
        `expected ${method} to be unregistered`,
      );
    }
    assert.equal(core.calls.length, callsBefore, "removed admin methods must not forward to core");
  } finally {
    cli.close();
    await srv.close();
    await client.close();
    await core.close();
  }
});

test("checkpoints.list and checkpoints.roll resolve agent.created home/workspace, append ledger event, and refuse while running", async (t) => {
  const dir = tempDir(t);
  const configDir = writeConfig(dir, { "agents/coder.toml": CODER_TOML });
  const agentHome = path.join(dir, "agent-home-coder");
  const workspace = path.join(dir, "ws-coder");
  await fsp.mkdir(agentHome, { recursive: true });
  await fsp.mkdir(workspace, { recursive: true });

  const fileA = path.join(workspace, "a.txt");
  const fileB = path.join(workspace, "new.txt");
  await fsp.writeFile(fileA, "original-a\n", "utf8");

  const core = await startFakeAdminCore(dir);
  // Seed agent.created in the core ledger so aux discovers home & workspace automatically.
  core.ledger.push({
    seq: 1,
    event_id: generateUuidV7(),
    node_id: "n-test",
    ts: "2026-11-21T09:00:00.000Z",
    agent_id: "coder",
    session_id: "",
    turn_id: null,
    kind: "agent.created",
    principal: "admin",
    sensitivity: "internal",
    payload: { agent: "coder", os_user: "trellis-a-coder", uid: 1001, gid: 1001, home: agentHome, workspace, by: "admin" },
    payload_hash: "sha256:" + "0".repeat(64),
    prev_hash: "sha256:" + "0".repeat(64),
    hash: "sha256:" + "1".padStart(64, "0"),
  });

  const cp = new Checkpointer({ agentHome, allowedRoots: [workspace] });
  const cp1 = await cp.beforeWrite({ turn_id: "turn-1", paths: [fileA, fileB] });
  assert.ok(cp1.checkpointId);
  await fsp.writeFile(fileA, "mutated-a\n", "utf8");
  await fsp.writeFile(fileB, "created-b\n", "utf8");

  const cp2 = await cp.beforeWrite({ turn_id: "turn-2", paths: [fileA] });
  assert.ok(cp2.checkpointId);

  const client = new CoreClient({ endpoint: core.endpoint });
  const srv = await startAuxApiServer({
    core: client,
    socketPath: tempEndpoint(dir, "aux"),
    configDir,
    stateDir: path.join(dir, "state"),
  });
  const cli = await connect(srv.socketPath);

  try {
    const listedAll = await cli.call<{ checkpoints: Array<{ id: string; turn_id: string; fileCount: number }> }>(
      "checkpoints.list",
      { agent_id: "coder" },
    );
    assert.equal(listedAll.checkpoints.length, 2);
    // Newest first
    assert.equal(listedAll.checkpoints[0]?.id, cp2.checkpointId);
    assert.equal(listedAll.checkpoints[1]?.id, cp1.checkpointId);
    assert.equal(listedAll.checkpoints[1]?.fileCount, 2);

    const listedOne = await cli.call<{ checkpoints: Array<{ id: string }> }>("checkpoints.list", {
      agent_id: "coder",
      limit: 1,
    });
    assert.equal(listedOne.checkpoints.length, 1);
    assert.equal(listedOne.checkpoints[0]?.id, cp2.checkpointId);

    // Refuse while running (via proc.list)
    core.runningAgents.add("coder");
    await assert.rejects(
      () => cli.call("checkpoints.roll", { agent_id: "coder", checkpoint_id: cp1.checkpointId }),
      (err: unknown) => err instanceof CoreError && err.code === "E_CONFLICT",
    );
    assert.equal(await fsp.readFile(fileA, "utf8"), "mutated-a\n");
    core.runningAgents.delete("coder");

    // Missing checkpoint -> E_NOT_FOUND
    await assert.rejects(
      () => cli.call("checkpoints.roll", { agent_id: "coder", checkpoint_id: "cp_00000000000000000000000000" }),
      (err: unknown) => err instanceof CoreError && err.code === "E_NOT_FOUND",
    );

    // Roll back cp1 -> restores fileA, removes fileB, appends checkpoint restored ledger event
    const rb = await cli.call<{ checkpointId: string; restored: string[]; deleted: string[] }>("checkpoints.roll", {
      agent_id: "coder",
      checkpoint_id: cp1.checkpointId,
    });
    assert.equal(rb.checkpointId, cp1.checkpointId);
    assert.equal(rb.restored.length, 1);
    assert.equal(rb.deleted.length, 1);
    assert.equal(await fsp.readFile(fileA, "utf8"), "original-a\n");
    assert.equal(fs.existsSync(fileB), false);

    const restoredEv = core.ledger.find((e) => e.kind === "checkpoint");
    assert.ok(restoredEv, "checkpoint restored event appended to core ledger");
    assert.equal(restoredEv.agent_id, "coder");
    assert.deepEqual((restoredEv.payload as Record<string, unknown>).op, "restored");
    assert.deepEqual((restoredEv.payload as Record<string, unknown>).checkpoint_id, cp1.checkpointId);
  } finally {
    cli.close();
    await srv.close();
    await client.close();
    await core.close();
  }
});

test("checkpoints.roll refuses with E_CONFLICT when agent is active on aux bus", async (t) => {
  const dir = tempDir(t);
  const configDir = writeConfig(dir, { "agents/coder.toml": CODER_TOML });
  const homesDir = path.join(dir, "homes");
  const wsDir = path.join(dir, "ws");
  const agentHome = path.join(homesDir, "coder");
  const workspace = path.join(wsDir, "coder");
  await fsp.mkdir(agentHome, { recursive: true });
  await fsp.mkdir(workspace, { recursive: true });

  const fileA = path.join(workspace, "a.txt");
  await fsp.writeFile(fileA, "v1\n", "utf8");
  const cp = new Checkpointer({ agentHome, allowedRoots: [workspace] });
  const snap = await cp.beforeWrite({ turn_id: "t1", paths: [fileA] });
  assert.ok(snap.checkpointId);

  const core = await startFakeCore(dir, { onAgent: helloAgent(() => {}) });
  const client = new CoreClient({ endpoint: core.endpoint });
  const srv = await startAuxApiServer({
    core: client,
    socketPath: tempEndpoint(dir, "aux"),
    configDir,
    stateDir: path.join(dir, "state"),
    agentHomesDir: homesDir,
    agentWorkspacesDir: wsDir,
  });
  const cli = await connect(srv.socketPath);

  try {
    await cli.call("agent.start", { agent: "coder" });
    await assert.rejects(
      () => cli.call("checkpoints.roll", { agent_id: "coder", checkpoint_id: snap.checkpointId }),
      (err: unknown) => err instanceof CoreError && err.code === "E_CONFLICT",
    );
  } finally {
    cli.close();
    await srv.close();
    await client.close();
    await core.close();
  }
});
