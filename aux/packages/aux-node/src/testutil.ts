// Test helpers for aux-node sprint 4: a small fake core over a real socket / named pipe with an in-memory
// ledger (ledger.append, ledger.read), proc.launch / proc.signal / proc.list / stop.status, and bus.attach that
// turns the attaching socket into a fake agent peer in-process (the core relay is not under test here).
// Not a test file itself (no .test.ts suffix).

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { JsonRpcPeer, generateUuidV7 } from "@trellis/aux-sdk";
import type { LedgerEvent } from "@trellis/aux-sdk";
import type { FleetDelivery } from "./fleet.ts";
import type { MissionsCorePort } from "./missions.ts";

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

export interface FakeLaunch {
  launch_id: string;
  owner_agent: string;
  kind: string;
  state: string;
  argv: string[];
  endpoint?: string;
  pid?: number;
  os_user?: string;
  paused?: boolean;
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
  requests: Array<{ method: string; params: unknown }>;
  published: Array<{ header: Record<string, unknown>; body: Buffer }>;
  launches: FakeLaunch[];
  signals: Array<{ launch_id: string; signal: string }>;
  fleetSubs: net.Socket[];
  stopped: boolean;
  /** Push an event as another writer (the agent or the core) would. */
  push(e: Partial<LedgerEvent> & { kind: string }): LedgerEvent;
  pushLive(msg: Record<string, unknown>): void;
  pushFleet(kind: string, payload?: unknown, sender?: string, target?: net.Socket): void;
  stopServer(): Promise<void>;
  listen(): Promise<void>;
  failAppend: boolean;
  disableBlobs: boolean;
  close(): Promise<void>;
}

export interface FakeCoreOptions {
  /** Called with the core side of each agent bus; it should send bus.hello and register bus handlers. */
  onAgent?: (ctx: FakeAgentCtx) => void | Promise<void>;
  role?: string;
  nodeId?: string;
  endpoint?: string;
  paneEnabled?: boolean;
  liveEnabled?: boolean;
  ledgerArray?: boolean;
  requireLaunch?: boolean;
  fleetStatus?: Record<string, unknown>;
  onPaneCdp?: (socket: net.Socket, params: Record<string, unknown>, initialBuf: Buffer) => void;
}

export async function startFakeCore(dir: string, opts: FakeCoreOptions = {}): Promise<FakeCore> {
  const endpoint = opts.endpoint ?? tempEndpoint(dir, "core");
  const role = opts.role ?? "minion";
  const nodeId = opts.nodeId ?? "n-test";
  const sockets = new Set<net.Socket>();
  const liveSockets = new Set<net.Socket>();
  const launches: FakeLaunch[] = [];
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
    requests: [],
    published: [],
    launches,
    signals: [],
    fleetSubs: [],
    stopped: false,
    failAppend: false,
    disableBlobs: false,
    push(e) {
      clock += 1000;
      const s = core.ledger.length + 1;
      const ev: LedgerEvent = {
        seq: s,
        event_id: e.event_id ?? generateUuidV7(),
        node_id: nodeId,
        ts: e.ts ?? new Date(clock).toISOString(),
        agent_id: e.agent_id === undefined ? "coder" : e.agent_id,
        session_id: e.session_id === undefined ? "s1" : e.session_id,
        turn_id: e.turn_id ?? null,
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
    pushLive(msg) {
      const line = `${JSON.stringify(msg)}\n`;
      for (const s of liveSockets) s.write(line);
    },
    pushFleet(kind, payload = {}, sender = "overlord", target) {
      const line = `${JSON.stringify({ envelope: { kind, sender, payload } })}\n`;
      if (target) {
        target.write(line);
        return;
      }
      for (const s of core.fleetSubs) s.write(line);
    },
    async stopServer() {
      for (const a of core.agents.values()) a.peer.close();
      for (const s of core.fleetSubs.splice(0)) s.destroy();
      for (const s of liveSockets) s.destroy();
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (!endpoint.startsWith("\\\\.\\pipe\\")) fs.rmSync(endpoint, { force: true });
    },
    async listen() {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(endpoint, () => {
          server.removeListener("error", reject);
          resolve();
        });
      });
    },
    async close() {
      for (const a of core.agents.values()) a.peer.close();
      for (const s of core.fleetSubs.splice(0)) s.destroy();
      for (const s of liveSockets) s.destroy();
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
      if (rx.subarray(0, 5).toString("utf8") === "POST ") {
        // live.publish is an HTTP POST on the core socket
        const end = rx.indexOf("\r\n\r\n");
        if (end === -1) return;
        const head = rx.subarray(0, end).toString("utf8");
        const len = Number(/content-length:\s*(\d+)/i.exec(head)?.[1] ?? 0);
        if (rx.length < end + 4 + len) return;
        const hdr = /trellis-live-req:\s*(.+)/i.exec(head)?.[1];
        if (hdr) {
          core.published.push({
            header: JSON.parse(hdr) as Record<string, unknown>,
            body: Buffer.from(rx.subarray(end + 4, end + 4 + len)),
          });
        }
        rx = Buffer.alloc(0);
        socket.end('HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 17\r\nConnection: close\r\n\r\n{"dropped":false}');
        return;
      }
      let nl: number;
      while (!taken && (nl = rx.indexOf(0x0a)) !== -1) {
        const line = rx.subarray(0, nl).toString("utf8");
        rx = rx.subarray(nl + 1);
        if (!line.trim()) continue;
        const req = JSON.parse(line) as { id: string; method: string; params?: Record<string, unknown> };
        core.requests.push({ method: req.method, params: req.params });
        const reply = (result: unknown): void => {
          socket.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result }) + "\n");
        };
        const replyErr = (code: string, message: string, rpcCode = -32000): void => {
          socket.write(
            JSON.stringify({ jsonrpc: "2.0", id: req.id, error: { code: rpcCode, message, data: { code, message, retryable: false } } }) +
              "\n",
          );
        };
        const p = req.params ?? {};
        switch (req.method) {
          case "core.hello":
            reply({ core_version: "0.1.0", api_versions: ["core.v1"], node_id: nodeId, role, principal: "aux" });
            break;
          case "health.ping":
            reply({ ok: true });
            break;
          case "stop.status":
            reply({ local: core.stopped, fleet: false, kill_inflight: false });
            break;
          case "fleet.status":
            reply(opts.fleetStatus ?? { role, node_id: nodeId, nodes: [] });
            break;
          case "fleet.subscribe":
            core.fleetSubs.push(socket);
            reply({ subscribed: true });
            break;
          case "pane.cdp":
            if (opts.onPaneCdp && p.pane_id) {
              taken = true;
              socket.removeListener("data", onData);
              reply({ ok: true });
              opts.onPaneCdp(socket, p, rx);
            } else if (opts.paneEnabled) {
              replyErr("E_BAD_REQUEST", "pane.cdp: pane_id is required", -32602);
            } else {
              replyErr("E_NOT_FOUND", "Method not found", -32601);
            }
            break;
          case "live.subscribe":
            if (!opts.liveEnabled) {
              replyErr("E_NOT_FOUND", "Method not found", -32601);
            } else {
              liveSockets.add(socket);
              socket.once("close", () => liveSockets.delete(socket));
              reply({ subscribed: true });
            }
            break;
          case "live.reply":
            reply({ ok: true });
            break;
          case "proc.launch": {
            if (core.stopped) {
              replyErr("E_STOPPED", "emergency stop active");
              break;
            }
            const launchId = `L-${++launchN}`;
            const launch: FakeLaunch = {
              launch_id: launchId,
              owner_agent: String(p.owner_agent),
              kind: String(p.kind),
              state: "running",
              argv: Array.isArray(p.argv) ? p.argv.map(String) : [],
              endpoint: "unused",
              pid: 1000 + launchN,
              os_user: `trellis-a-${String(p.owner_agent)}`,
              paused: false,
            };
            launches.push(launch);
            reply({ launch_id: launch.launch_id, endpoint: launch.endpoint, pid: launch.pid, os_user: launch.os_user, proxy_token: "tok-123" });
            break;
          }
          case "proc.signal": {
            core.signals.push({ launch_id: String(p.launch_id), signal: String(p.signal) });
            const l = launches.find((x) => x.launch_id === p.launch_id);
            if (!l && opts.requireLaunch) {
              replyErr("E_NOT_FOUND", "launch not found");
              break;
            }
            if (l) {
              if (p.signal === "pause") l.paused = true;
              if (p.signal === "resume") l.paused = false;
              if (p.signal === "stop" || p.signal === "kill") {
                l.state = "exited";
                core.agents.get(l.owner_agent)?.peer.close();
              }
            }
            reply({ ok: true });
            break;
          }
          case "proc.list": {
            const f = (p.filter ?? {}) as { owner_agent?: string; state?: string; kind?: string };
            const state = f.state ?? "running";
            const filtered = launches.filter((l) => {
              if (f.owner_agent && l.owner_agent !== f.owner_agent) return false;
              if (state && l.state !== state) return false;
              if (f.kind && l.kind !== f.kind) return false;
              return true;
            });
            reply({ launches: filtered });
            break;
          }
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
            reply(opts.ledgerArray ? receipts : { receipts });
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
            if (opts.requireLaunch && !launches.some((l) => l.owner_agent === agent && l.launch_id === launchId && l.state === "running")) {
              replyErr("E_NOT_FOUND", "not running");
              socket.destroy();
              return;
            }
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
            replyErr("E_NOT_FOUND", `unknown method ${req.method}`, -32601);
        }
      }
    };
    socket.on("data", onData);
  });

  await core.listen();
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

export type PaneCallReply = {
  result?: any;
  error?: { code: number; message: string; data?: { code: string; message: string } };
};

/** One JSON-RPC call over a pane.sock endpoint. */
export function paneCall(socketPath: string, method: string, params?: unknown): Promise<PaneCallReply> {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ path: socketPath });
    let buf = "";
    sock.setEncoding("utf8");
    sock.on("error", reject);
    sock.on("connect", () => sock.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })}\n`));
    sock.on("data", (c: string) => {
      buf += c;
      const nl = buf.indexOf("\n");
      if (nl === -1) return;
      sock.destroy();
      const msg = JSON.parse(buf.slice(0, nl)) as PaneCallReply;
      resolve(msg.error ? { error: msg.error } : { result: msg.result });
    });
  });
}

export interface FakeLedgerEv {
  seq: number;
  event_id: string;
  kind: string;
  ts: string;
  payload: Record<string, unknown>;
}

export interface FakeMissionsCoreOptions {
  nodes?: unknown[];
  health?: unknown[];
  ts?: string;
  onCall?: (method: string, params?: unknown) => unknown | Promise<unknown>;
}

/** In-memory MissionsCorePort / FleetCorePort double shared across missions and wiring tests. */
export class FakeMissionsCore implements MissionsCorePort {
  sent: Array<{ kind: string; to?: string; payload: Record<string, unknown> }> = [];
  calls: Array<{ method: string; params: unknown }> = [];
  ledger: FakeLedgerEv[] = [];
  imported: Array<FakeLedgerEv & { node_id: string; import_seq: number; imported: number }> = [];
  cbs: Array<{ kinds: string[]; cb: (d: FleetDelivery) => void }> = [];
  createdTasks: Array<Record<string, unknown>> = [];
  peer?: FakeMissionsCore;
  mirror?: FakeMissionsCore;
  readonly role: string;
  readonly nodeId?: string;
  readonly nodes: unknown[];
  readonly health?: unknown[];
  readonly ts?: string;
  private readonly onCall?: (method: string, params?: unknown) => unknown | Promise<unknown>;

  constructor(role = "overlord", nodeId?: string, opts: FakeMissionsCoreOptions = {}) {
    this.role = role;
    if (nodeId) this.nodeId = nodeId;
    this.nodes = opts.nodes ?? [];
    if (opts.health) this.health = opts.health;
    if (opts.ts) this.ts = opts.ts;
    this.onCall = opts.onCall;
  }

  async hello() {
    return { role: this.role, ...(this.nodeId ? { node_id: this.nodeId } : {}) };
  }

  async call<T>(method: string, params?: unknown): Promise<T> {
    this.calls.push({ method, params });
    if (this.onCall) {
      const handled = await this.onCall(method, params);
      if (handled !== undefined) return handled as T;
    }
    if (method === "fleet.send") {
      const p = (params ?? {}) as { kind: string; to?: string; payload: Record<string, unknown> };
      this.sent.push(p);
      this.peer?.deliver(p.kind, this.nodeId ?? this.role, p.payload);
      return { msg_id: `msg-${this.sent.length}` } as T;
    }
    if (method === "fleet.status") {
      return {
        ...(this.nodeId ? { node_id: this.nodeId } : {}),
        nodes: this.nodes,
        ...(this.health ? { health: this.health } : {}),
      } as T;
    }
    if (method === "core.hello") {
      return {
        role: this.role,
        ...(this.nodeId ? { node_id: this.nodeId } : {}),
        core_version: "1.0.0",
        aux_version: "1.0.0",
      } as T;
    }
    if (method === "blob.put") return { sha256: "sha256:" + "a".repeat(64), size: 3 } as T;
    if (method === "fleet.send_object" || method === "release.apply") return { ok: true } as T;
    if (method === "policy.versions") return { current: { version: "v1", hash: "h1" }, versions: [] } as T;
    if (method === "ledger.query") return { events: [], has_more: false } as T;
    if (method === "ledger.read") return { events: [] } as T;
    if (method === "backup.status") return { last: null, target: "", key_fp: null } as T;
    if (method === "fleet.tasks.create") {
      const p = (params ?? {}) as Record<string, unknown>;
      this.createdTasks.push(p);
      return { task: { task_id: `t-${this.createdTasks.length}` }, created: true } as T;
    }
    if (method === "ledger.append") {
      const events = (params as { events: Array<{ kind: string; payload: Record<string, unknown> }> }).events;
      return (await this.ledgerAppend(events)) as T;
    }
    throw new Error(`unexpected ${method}`);
  }

  subscribe(kinds: string[], cb: (d: FleetDelivery) => void) {
    const s = { kinds, cb };
    this.cbs.push(s);
    return () => {
      this.cbs = this.cbs.filter((x) => x !== s);
    };
  }

  emit(d: FleetDelivery) {
    for (const s of [...this.cbs]) if (s.kinds.includes(d.envelope.kind)) s.cb(d);
  }

  deliver(kind: string, from: string, payload: unknown) {
    this.emit({ from, envelope: { kind, sender: from, payload } } as FleetDelivery);
  }

  async ledgerAppend(events: Array<{ kind: string; payload?: unknown; ts?: string }>) {
    return events.map((e) => {
      const seq = this.ledger.length + 1;
      const ev: FakeLedgerEv = {
        seq,
        event_id: `${this.nodeId ?? "ev"}-${seq}`,
        kind: e.kind,
        ts: e.ts ?? this.ts ?? new Date().toISOString(),
        payload: (e.payload ?? {}) as Record<string, unknown>,
      };
      this.ledger.push(ev);
      if (this.mirror) void this.mirror.ledgerAppend([{ kind: e.kind, payload: e.payload }]);
      return { event_id: ev.event_id, seq, hash: "h" };
    });
  }

  async ledgerRead(from_seq: number, limit: number) {
    return this.ledger.filter((e) => e.seq >= from_seq).slice(0, limit);
  }

  importFrom(node_id: string, seq: number, kind: string, payload: Record<string, unknown>) {
    const import_seq = this.imported.length + 1;
    this.imported.push({ seq, event_id: `${node_id}-${seq}`, kind, ts: new Date().toISOString(), payload, node_id, import_seq, imported: 1 });
  }

  async ledgerReadImported(from_import_seq: number, limit: number) {
    return this.imported.filter((e) => e.import_seq >= from_import_seq).slice(0, limit);
  }

  async reply() {}
}

export interface FakeExtTab {
  pane_id: string;
  title: string;
  app: string;
  url: string;
  in_canvas?: "none" | "main" | "second";
  [k: string]: unknown;
}

export interface FakeExtOptions {
  tabs?: FakeExtTab[];
  isExtId?: (id: string) => boolean;
  snapshot?: () => { text: string; url: string; title?: string } | Promise<{ text: string; url: string; title?: string }>;
  onAct?: (paneId: string, asAgent: string, req: Record<string, unknown>) => unknown | Promise<unknown>;
  onStartWatchMe?: (paneId: string, cb: (ev: Record<string, unknown>) => void) => void | Promise<void>;
  onStartNetCapture?: (paneId: string, origin: string, cb: (c: unknown) => void) => void | Promise<void>;
  calls?: unknown[];
}

/** BrowserExtWiring.service double for wire_learn* tests. */
export function fakeExt(opts: FakeExtOptions = {}) {
  const tabs: FakeExtTab[] = opts.tabs ? [...opts.tabs] : [];
  const acts: Array<Record<string, unknown>> = [];
  const touched: string[] = [];
  const seen = { netStart: 0, watchStart: 0, snapshot: 0 };
  const calls: unknown[] = opts.calls ?? [];
  let learnHandler: unknown = null;
  let watchCb: ((ev: Record<string, unknown>) => void) | undefined;
  let netCb: ((c: unknown) => void) | undefined;

  const service = {
    isExtId: opts.isExtId ?? ((id: string) => id.startsWith("x-")),
    status: () => ({ connected: true, current_ext_version: "0", tabs: [] as unknown[] }),
    isPaired: () => true,
    list: () => tabs,
    listFor: () => [],
    missionOfAgent: () => undefined,
    setLearnHandler: (h: unknown) => {
      learnHandler = h;
    },
    startWatchMe: async (paneId: string, cb: (ev: Record<string, unknown>) => void) => {
      seen.watchStart++;
      watchCb = cb;
      if (opts.onStartWatchMe) await opts.onStartWatchMe(paneId, cb);
    },
    stopWatchMe: async () => {},
    startNetCapture: async (paneId: string, origin: string, cb: (c: unknown) => void) => {
      seen.netStart++;
      netCb = cb;
      if (opts.onStartNetCapture) await opts.onStartNetCapture(paneId, origin, cb);
    },
    stopNetCapture: async () => ({ seen: calls.length, dropped: {}, calls }),
    snapshot: async () => {
      seen.snapshot++;
      touched.push("snapshot");
      if (opts.snapshot) return opts.snapshot();
      const first = tabs[0];
      return { text: `Page: ${first?.title ?? ""}`, url: first?.url ?? "", title: first?.title ?? "" };
    },
    act: async (paneId: string, asAgent: string, req: Record<string, unknown>) => {
      touched.push(`act:${String(req["kind"])}`);
      acts.push(req);
      if (opts.onAct) return opts.onAct(paneId, asAgent, req);
      return { ok: true, result: "ok", summary: "done" };
    },
  };

  return {
    service,
    tabs,
    acts,
    touched,
    seen,
    calls,
    handler: <T = any>(): T => learnHandler as T,
    emitEvent: (ev: Record<string, unknown>) => watchCb?.(ev),
    emitCall: (c: unknown) => {
      calls.push(c);
      netCb?.(c);
    },
  };
}

/** Spawns aux-node main.ts against a fake core socket and waits for READY on stdout. */
export async function spawnMain(opts: {
  socket: string;
  auxSocket: string;
  configDir: string;
  stateDir: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}): Promise<{ close(): Promise<void> }> {
  const mainPath = fileURLToPath(new URL("./main.ts", import.meta.url));
  const child = spawn(
    process.execPath,
    [mainPath, "--socket", opts.socket, "--interval-ms", "40", "--aux-socket", opts.auxSocket, "--aux-config", opts.configDir, "--aux-state", opts.stateDir],
    { env: { ...process.env, ...opts.env }, stdio: ["pipe", "pipe", "pipe"] },
  );
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (d: string) => {
    stdout += d;
  });
  child.stderr.on("data", (d: string) => {
    stderr += d;
  });
  const close = async (): Promise<void> => {
    if (child.exitCode === null) {
      if (process.platform === "win32") child.stdin.end();
      else child.kill("SIGTERM");
      await new Promise<void>((resolve) => {
        const t = setTimeout(() => {
          if (child.exitCode === null) child.kill("SIGKILL");
          resolve();
        }, 2000);
        child.once("close", () => {
          clearTimeout(t);
          resolve();
        });
      });
    }
  };
  try {
    await waitFor(() => {
      if (child.exitCode !== null) throw new Error(`main.ts exited early (${child.exitCode}): stderr=${stderr}`);
      return stdout.includes("READY\n");
    }, opts.timeoutMs ?? 15_000, `main.ts READY (stdout=${stdout}, stderr=${stderr})`);
  } catch (err) {
    await close();
    throw err;
  }
  return { close };
}
