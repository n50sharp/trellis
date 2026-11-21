// Test helpers for aux-node sprint 4 (T033): a small fake core over a real socket / named pipe with an in-memory
// ledger (ledger.append, ledger.read), proc.launch / proc.signal / proc.list / stop.status, and bus.attach that
// turns the attaching socket into a fake agent peer in-process (the core relay is not under test here).
// Not a test file itself (no .test.ts suffix).

import { createHash } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

import { JsonRpcPeer, generateUuidV7 } from "@trellis/aux-sdk";
import type { LedgerEvent } from "@trellis/aux-sdk";

let seq = 0;

export function tempEndpoint(dir: string, name: string): string {
  if (process.platform === "win32") {
    return `\\\\.\\pipe\\trellis-test-t033-${process.pid}-${++seq}-${name}`;
  }
  return path.join(dir, `${name}.sock`);
}

export function tempDir(t: { after: (fn: () => void) => void }, prefix = "trellis-t033-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

export interface FakeAgentCtx {
  agent: string;
  launchId: string;
  peer: JsonRpcPeer;
}

export interface FakeCore {
  endpoint: string;
  ledger: LedgerEvent[];
  appends: Array<{ principal: string; events: unknown[] }>;
  agents: Map<string, FakeAgentCtx>;
  blobs: Map<string, string>;
  blobPuts: number;
  blobGets: number;
  reads: number;
  /** Push an event as another writer (the agent or the core) would. */
  push(e: Partial<LedgerEvent> & { kind: string }): LedgerEvent;
  failAppend: boolean;
  disableBlobs: boolean;
  close(): Promise<void>;
}

export interface FakeCoreOptions {
  /** Called with the core side of each agent bus; it should send bus.hello and register bus handlers. */
  onAgent?: (ctx: FakeAgentCtx) => void | Promise<void>;
}

export async function startFakeCore(dir: string, opts: FakeCoreOptions = {}): Promise<FakeCore> {
  const endpoint = tempEndpoint(dir, "core");
  const sockets = new Set<net.Socket>();
  const launches: Array<{ launch_id: string; owner_agent: string; kind: string; state: string }> = [];
  let launchN = 0;
  let clock = Date.parse("2026-11-16T09:00:00.000Z");

  const core: FakeCore = {
    endpoint,
    ledger: [],
    appends: [],
    agents: new Map(),
    blobs: new Map(),
    blobPuts: 0,
    blobGets: 0,
    reads: 0,
    failAppend: false,
    disableBlobs: false,
    push(e) {
      clock += 1000;
      const s = core.ledger.length + 1;
      const ev: LedgerEvent = {
        seq: s,
        event_id: e.event_id ?? generateUuidV7(),
        node_id: "n-test",
        ts: e.ts ?? new Date(clock).toISOString(),
        agent_id: e.agent_id === undefined ? "coder" : e.agent_id,
        session_id: e.session_id === undefined ? "s1" : e.session_id,
        turn_id: null,
        kind: e.kind,
        principal: e.principal ?? "agent:coder",
        sensitivity: e.sensitivity ?? "internal",
        payload: e.payload ?? {},
        payload_hash: "sha256:" + "0".repeat(64),
        prev_hash: "sha256:" + "0".repeat(64),
        hash: "sha256:" + String(s).padStart(64, "0"),
      };
      core.ledger.push(ev);
      return ev;
    },
    async close() {
      for (const a of core.agents.values()) a.peer.close();
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };

  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    let rx = Buffer.alloc(0);
    let taken = false;
    const onData = (chunk: Buffer): void => {
      if (taken) return;
      rx = Buffer.concat([rx, chunk]);
      let nl: number;
      while (!taken && (nl = rx.indexOf(0x0a)) !== -1) {
        const line = rx.subarray(0, nl).toString("utf8");
        rx = rx.subarray(nl + 1);
        if (!line.trim()) continue;
        const req = JSON.parse(line) as { id: string; method: string; params?: Record<string, unknown> };
        const reply = (result: unknown): void => {
          socket.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result }) + "\n");
        };
        const replyErr = (code: string, message: string): void => {
          socket.write(
            JSON.stringify({ jsonrpc: "2.0", id: req.id, error: { code: -32000, message, data: { code, message, retryable: false } } }) +
              "\n",
          );
        };
        const p = req.params ?? {};
        switch (req.method) {
          case "core.hello":
            reply({ core_version: "0.1.0", api_versions: ["core.v1"], node_id: "n-test", role: "minion", principal: "aux" });
            break;
          case "health.ping":
            reply({ ok: true });
            break;
          case "stop.status":
            reply({ local: false, fleet: false, kill_inflight: false });
            break;
          case "proc.launch": {
            const launch = { launch_id: `L-${++launchN}`, owner_agent: String(p.owner_agent), kind: String(p.kind), state: "running" };
            launches.push(launch);
            reply({ launch_id: launch.launch_id, endpoint: "unused", pid: 1, os_user: `trellis-a-${launch.owner_agent}` });
            break;
          }
          case "proc.signal": {
            const l = launches.find((x) => x.launch_id === p.launch_id);
            if (l && (p.signal === "stop" || p.signal === "kill")) {
              l.state = "exited";
              core.agents.get(l.owner_agent)?.peer.close();
            }
            reply({ ok: true });
            break;
          }
          case "proc.list":
            reply({ launches: launches.filter((l) => l.state === "running") });
            break;
          case "ledger.append": {
            if (core.failAppend) {
              replyErr("E_UNAVAILABLE", "ledger unavailable");
              break;
            }
            const events = (p.events ?? []) as Array<Record<string, unknown>>;
            core.appends.push({ principal: "aux", events });
            const receipts = events.map((inp) => {
              const ev = core.push({
                kind: String(inp.kind),
                agent_id: (inp.agent_id as string | null | undefined) ?? null,
                session_id: (inp.session_id as string | null | undefined) ?? null,
                sensitivity: (inp.sensitivity as LedgerEvent["sensitivity"]) ?? "internal",
                payload: inp.payload,
                principal: "aux",
              });
              return { event_id: ev.event_id, seq: ev.seq, hash: ev.hash, ts: ev.ts };
            });
            reply({ receipts });
            break;
          }
          case "ledger.read": {
            core.reads++;
            const from = typeof p.from_seq === "number" && p.from_seq >= 1 ? p.from_seq : 1;
            const limit = typeof p.limit === "number" && p.limit > 0 && p.limit <= 500 ? p.limit : 500;
            const f = (p.filter ?? {}) as { kinds?: string[]; session_id?: string; agent_id?: string };
            const out = core.ledger.filter(
              (e) =>
                e.seq >= from &&
                (!f.kinds?.length || f.kinds.includes(e.kind)) &&
                (!f.session_id || e.session_id === f.session_id) &&
                (!f.agent_id || e.agent_id === f.agent_id),
            );
            reply({ events: out.slice(0, limit) });
            break;
          }
          case "blob.put": {
            if (core.disableBlobs) {
              replyErr("E_NOT_FOUND", 'method "blob.put" is not implemented in this slice');
              break;
            }
            const rawData = typeof p.data === "string" ? p.data : "";
            const buf = p.encoding === "base64" ? Buffer.from(rawData, "base64") : Buffer.from(rawData, "utf8");
            const ref = `sha256:${createHash("sha256").update(buf).digest("hex")}`;
            core.blobs.set(ref, buf.toString("utf8"));
            core.blobPuts++;
            reply({ blob_ref: ref, sha256: ref, size: buf.length });
            break;
          }
          case "blob.get": {
            if (core.disableBlobs) {
              replyErr("E_NOT_FOUND", 'method "blob.get" is not implemented in this slice');
              break;
            }
            // Contract is core.v1 blob.get {ref} -> {size, data(base64), encoding:"base64"}
            // (core/internal/api/blob.go); do not accept alias param names here, a double that
            // accepts anything hides a caller sending the wrong field.
            const ref = String(p.ref ?? "");
            const body = core.blobs.get(ref);
            if (body === undefined) {
              replyErr("E_NOT_FOUND", `blob ${ref} not found`);
              break;
            }
            core.blobGets++;
            reply({
              size: Buffer.byteLength(body),
              data: Buffer.from(body).toString("base64"),
              encoding: "base64",
            });
            break;
          }
          case "bus.attach": {
            const agent = String(p.agent);
            const launchId = String(p.launch_id);
            taken = true;
            socket.removeListener("data", onData);
            reply({ ok: true });
            const peer = new JsonRpcPeer(socket, { initialBuffer: rx });
            const ctx: FakeAgentCtx = { agent, launchId, peer };
            core.agents.set(agent, ctx);
            peer.onClose(() => {
              if (core.agents.get(agent) === ctx) core.agents.delete(agent);
              const l = launches.find((x) => x.launch_id === launchId);
              if (l) l.state = "exited";
            });
            // Let aux create its peer before the agent speaks.
            setTimeout(() => void opts.onAgent?.(ctx), 5);
            break;
          }
          default:
            replyErr("E_NOT_FOUND", `unknown method ${req.method}`);
        }
      }
    };
    socket.on("data", onData);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(endpoint, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  return core;
}

/** A fake agent that sends bus.hello and keeps the result. */
export function helloAgent(
  onHello: (ctx: FakeAgentCtx, result: { profile: Record<string, unknown>; catalog: unknown[] }) => void,
  register?: (ctx: FakeAgentCtx) => void,
): (ctx: FakeAgentCtx) => Promise<void> {
  return async (ctx) => {
    register?.(ctx);
    const res = await ctx.peer.call<{ profile: Record<string, unknown>; catalog: unknown[] }>("bus.hello", {
      agent: ctx.agent,
      launch_id: ctx.launchId,
      version: "0.1.0",
    });
    onHello(ctx, res);
  };
}

export function writeConfig(dir: string, files: Record<string, string>): string {
  const configDir = path.join(dir, "config");
  fs.mkdirSync(path.join(configDir, "agents"), { recursive: true });
  for (const [name, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(configDir, name)), { recursive: true });
    fs.writeFileSync(path.join(configDir, name), body);
  }
  return configDir;
}

export async function connect(endpoint: string): Promise<JsonRpcPeer> {
  const socket = await new Promise<net.Socket>((resolve, reject) => {
    const s = net.createConnection({ path: endpoint });
    s.once("error", reject);
    s.once("connect", () => {
      s.removeListener("error", reject);
      resolve(s);
    });
  });
  return new JsonRpcPeer(socket);
}

export async function waitFor(cond: () => boolean | Promise<boolean>, ms = 2000, what = "condition"): Promise<void> {
  const end = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}
