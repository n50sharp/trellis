// MCP client (card t_5bd8cd61, R24 batch C part 1; K4 safety rules from Hermes v1.0 tools/mcp/{policy,handlers,schema}.py).
// The owner lists MCP servers in <config>/mcp.toml; the agent runtime connects (stdio child process, or http / sse url),
// lists their tools and offers them as `mcp__<server>__<tool>`. Calls go through the registry like every built-in tool:
// validation, loop guard, policy (net.request on host `mcp.<server>`), timeout, result cap, ledger events from the loop.
//
// Large tool lists stay usable (Hermes tool_search): above `lazyThreshold` tools in total each tool is offered with a
// short description and a free-form argument object, and `mcp_tool_search` returns the full schema on demand.
// A server that fails to start is reported once through `onWarn` and skipped. Secrets in env / headers arrive already
// resolved by the node (aux-node mcp_home.ts, from the vault) and are scrubbed from every message made here.
//
// No SDK dependency: JSON-RPC 2.0 over newline-delimited stdio, or POST with a JSON / SSE reply (streamable HTTP;
// transport "sse" uses the same POST path, which servers of both generations accept).

import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { obj, str, opt } from "@earendil-works/pi-schema";
import { scanText } from "../../skills/src/scan.ts";
import { RISK } from "./policy.ts";
import { ToolError, type JsonSchema, type ToolSpec } from "./registry.ts";

export const MCP_TOOLSET = "mcp";
export const MCP_PROTOCOL_VERSION = "2025-03-26";
/** Above this many tools in total the prompt carries names and short descriptions only. */
export const MCP_LAZY_THRESHOLD = 15;
export const MCP_SHORT_DESC = 100;
export const MCP_BREAKER_THRESHOLD = 3;
export const MCP_BREAKER_COOLDOWN_MS = 60_000;

export interface McpServerConfig {
  name: string;
  /** stdio */
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  /** http / sse */
  url?: string;
  headers?: Record<string, string>;
  transport?: "stdio" | "http" | "sse";
  /** Connect (initialize + tools/list) budget, default 30 s. */
  connect_timeout_ms?: number;
}

export interface McpToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface McpToolInfo {
  name: string;
  description?: string;
  inputSchema?: JsonSchema;
  annotations?: McpToolAnnotations;
}

export class McpTransportError extends Error {
  readonly preDispatch: boolean;
  readonly inFlight: boolean;

  constructor(message: string, opts: { preDispatch?: boolean; inFlight?: boolean } = {}) {
    super(message);
    this.name = "McpTransportError";
    this.preDispatch = opts.preDispatch === true;
    this.inFlight = opts.inFlight === true;
  }
}

export type RetrySafety = "pre_dispatch" | "safe_read_only" | "unsafe_no_replay";

/** Port of Hermes tools/mcp/policy.py classify_retry_safety: pre-dispatch errors and read-only tools may retry once; writes never. */
export function classifyRetrySafety(tool: Pick<McpToolInfo, "annotations">, err?: unknown): RetrySafety {
  if (err instanceof McpTransportError && err.preDispatch) return "pre_dispatch";
  if (tool.annotations?.readOnlyHint === true) return "safe_read_only";
  return "unsafe_no_replay";
}

/** The slice of a WHATWG fetch the http transport needs (the node passes the agent's core fetch). */
export type McpFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal },
) => Promise<{ status: number; headers: { get(name: string): string | null }; text(): Promise<string> }>;

interface Transport {
  request(method: string, params: unknown, signal?: AbortSignal, timeoutMs?: number): Promise<unknown>;
  notify(method: string, params?: unknown): void;
  close(): Promise<void>;
  alive(): boolean;
}

const RPC_ERROR = (e: { code?: number; message?: string } | undefined): string => `${e?.message ?? "error"}${typeof e?.code === "number" ? ` (code ${e.code})` : ""}`;

// ---------------------------------------------------------------------------------------------------------------- stdio

const BASE_ENV_KEYS = ["PATH", "HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "TMPDIR", "TEMP", "TMP", "SYSTEMROOT", "USERPROFILE", "APPDATA", "SHELL"];

class StdioTransport implements Transport {
  private child: ChildProcess;
  private buf = "";
  private nextId = 1;
  private readonly pending = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
  private dead: Error | null = null;
  private stderrTail = "";

  constructor(cfg: McpServerConfig, baseEnv: Record<string, string | undefined>) {
    const env: Record<string, string> = {};
    for (const k of BASE_ENV_KEYS) if (baseEnv[k] !== undefined) env[k] = baseEnv[k]!;
    Object.assign(env, cfg.env ?? {});
    this.child = spawn(cfg.command!, cfg.args ?? [], { env, cwd: cfg.cwd, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    this.child.on("error", (e) => this.fail(new Error(`cannot start: ${(e as NodeJS.ErrnoException).code ?? e.message}`)));
    this.child.on("exit", (code, sig) => this.fail(new Error(`exited ${sig ?? code}${this.stderrTail ? `: ${this.stderrTail.trim().slice(-200)}` : ""}`)));
    this.child.stdin!.on("error", () => {});
    this.child.stdout!.setEncoding("utf8");
    this.child.stdout!.on("data", (d: string) => this.onData(d));
    this.child.stderr!.setEncoding("utf8");
    this.child.stderr!.on("data", (d: string) => {
      this.stderrTail = (this.stderrTail + d).slice(-2000);
    });
  }

  private fail(e: Error): void {
    if (this.dead) return;
    this.dead = e;
    const err = new McpTransportError(e.message, { preDispatch: false, inFlight: true });
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }

  private onData(d: string): void {
    this.buf += d;
    let i: number;
    while ((i = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (!line) continue;
      let m: any;
      try {
        m = JSON.parse(line);
      } catch {
        continue; // a server may log on stdout; not JSON-RPC
      }
      if (m && typeof m === "object" && m.method !== undefined && m.id !== undefined) {
        // a request from the server: answer ping, refuse the rest (we offer no roots / sampling)
        const result = m.method === "ping" ? { result: {} } : { error: { code: -32601, message: "method not supported by this client" } };
        this.write({ jsonrpc: "2.0", id: m.id, ...result });
      } else if (m && m.id !== undefined && (m.result !== undefined || m.error !== undefined)) {
        const p = this.pending.get(Number(m.id));
        if (!p) continue;
        this.pending.delete(Number(m.id));
        if (m.error) p.reject(new Error(RPC_ERROR(m.error)));
        else p.resolve(m.result);
      }
    }
  }

  private write(o: unknown): void {
    try {
      this.child.stdin!.write(`${JSON.stringify(o)}\n`);
    } catch {
      // surfaces as exit / timeout
    }
  }

  request(method: string, params: unknown, signal?: AbortSignal, timeoutMs = 60_000): Promise<unknown> {
    if (this.dead) return Promise.reject(new McpTransportError(this.dead.message, { preDispatch: true, inFlight: false }));
    if (!this.child.stdin || this.child.stdin.destroyed || !this.child.stdin.writable) {
      return Promise.reject(new McpTransportError("stdio stdin is not writable", { preDispatch: true, inFlight: false }));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.notify("notifications/cancelled", { requestId: id, reason: "timeout" });
        reject(new Error(`no answer to ${method} within ${Math.round(timeoutMs / 1000)}s`));
      }, timeoutMs);
      const onAbort = () => {
        this.pending.delete(id);
        this.notify("notifications/cancelled", { requestId: id, reason: "aborted" });
        reject(new Error("aborted"));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          reject(e);
        },
      });
      this.write({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method: string, params?: unknown): void {
    if (!this.dead) this.write({ jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) });
  }

  alive(): boolean {
    return !this.dead;
  }

  async close(): Promise<void> {
    this.fail(new Error("closed"));
    try {
      this.child.stdin!.end();
    } catch {
      // already closed
    }
    const kill = setTimeout(() => this.child.kill("SIGKILL"), 1000);
    kill.unref();
    this.child.kill("SIGTERM");
  }
}

// ------------------------------------------------------------------------------------------------------------------ http

class HttpTransport implements Transport {
  private nextId = 1;
  private session: string | undefined;
  private closed = false;

  private readonly cfg: McpServerConfig;
  private readonly fetchFn: McpFetch;

  constructor(cfg: McpServerConfig, fetchFn: McpFetch) {
    this.cfg = cfg;
    this.fetchFn = fetchFn;
  }

  private headers(): Record<string, string> {
    return {
      ...(this.cfg.headers ?? {}),
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(this.session ? { "mcp-session-id": this.session } : {}),
    };
  }

  private async post(body: unknown, signal: AbortSignal | undefined, wantId?: number) {
    const res = await this.fetchFn(this.cfg.url!, { method: "POST", headers: this.headers(), body: JSON.stringify(body), signal });
    const sid = res.headers.get("mcp-session-id");
    if (sid) this.session = sid;
    const text = await res.text();
    if (res.status >= 400) throw new Error(`HTTP ${res.status}${text ? `: ${text.trim().slice(0, 160)}` : ""}`);
    if (wantId === undefined) return undefined;
    const ctype = res.headers.get("content-type") ?? "";
    const msgs: any[] = [];
    if (/event-stream/i.test(ctype)) {
      for (const ev of text.split(/\r?\n\r?\n/)) {
        const data = ev
          .split(/\r?\n/)
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5).trimStart())
          .join("\n");
        if (data) {
          try {
            msgs.push(JSON.parse(data));
          } catch {
            // not a JSON-RPC message
          }
        }
      }
    } else if (text.trim()) {
      const j = JSON.parse(text);
      if (Array.isArray(j)) msgs.push(...j);
      else msgs.push(j);
    }
    const m = msgs.find((x) => x && x.id === wantId);
    if (!m) throw new Error("no JSON-RPC answer in the reply");
    if (m.error) throw new Error(RPC_ERROR(m.error));
    return m.result;
  }

  async request(method: string, params: unknown, signal?: AbortSignal, timeoutMs = 60_000): Promise<unknown> {
    if (this.closed) throw new Error("closed");
    const id = this.nextId++;
    const ac = new AbortController();
    const onAbort = () => ac.abort(signal?.reason);
    if (signal?.aborted) throw new Error("aborted");
    signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => ac.abort(new Error("timeout")), timeoutMs);
    try {
      return await this.post({ jsonrpc: "2.0", id, method, params }, ac.signal, id);
    } catch (e) {
      if (ac.signal.aborted) throw new Error(signal?.aborted ? "aborted" : `no answer to ${method} within ${Math.round(timeoutMs / 1000)}s`);
      throw e;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  }

  notify(method: string, params?: unknown): void {
    if (this.closed) return;
    void this.post({ jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) }, undefined).catch(() => {});
  }

  alive(): boolean {
    return !this.closed;
  }

  async close(): Promise<void> {
    this.closed = true;
  }
}

// ---------------------------------------------------------------------------------------------------------------- client

export interface McpCallResult {
  text: string;
  isError: boolean;
}

export class McpClient {
  readonly tools: McpToolInfo[] = [];
  readonly name: string;
  private t: Transport;
  private readonly cfg: McpServerConfig;
  private readonly connectOpts: { fetch?: McpFetch; env?: Record<string, string | undefined> };
  private readonly isStdio: boolean;
  private closed = false;

  private constructor(
    name: string,
    t: Transport,
    cfg: McpServerConfig,
    connectOpts: { fetch?: McpFetch; env?: Record<string, string | undefined> },
    isStdio: boolean,
  ) {
    this.name = name;
    this.t = t;
    this.cfg = cfg;
    this.connectOpts = connectOpts;
    this.isStdio = isStdio;
  }

  /** Starts the transport, runs initialize and lists every tool. Rejects (and cleans up) on any failure. */
  static async connect(cfg: McpServerConfig, o: { fetch?: McpFetch; env?: Record<string, string | undefined> } = {}): Promise<McpClient> {
    const kind = cfg.transport ?? (cfg.url ? "http" : "stdio");
    let transport: Transport;
    if (kind === "stdio") {
      if (!cfg.command) throw new Error("stdio server needs `command`");
      transport = new StdioTransport(cfg, o.env ?? process.env);
    } else {
      if (!cfg.url) throw new Error(`${kind} server needs \`url\``);
      const f = o.fetch ?? (globalThis.fetch as unknown as McpFetch | undefined);
      if (!f) throw new Error("no fetch for an http MCP server");
      transport = new HttpTransport(cfg, f);
    }
    const c = new McpClient(cfg.name, transport, cfg, o, kind === "stdio");
    const budget = cfg.connect_timeout_ms ?? 30_000;
    const deadline = Date.now() + budget;
    try {
      await transport.request(
        "initialize",
        { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "trellis", version: "0.10.5" } },
        undefined,
        budget,
      );
      transport.notify("notifications/initialized");
      let cursor: string | undefined;
      for (let page = 0; page < 50; page++) {
        const r = (await transport.request("tools/list", cursor ? { cursor } : {}, undefined, Math.max(1000, deadline - Date.now()))) as { tools?: McpToolInfo[]; nextCursor?: string };
        for (const t of r?.tools ?? []) if (t && typeof t.name === "string" && t.name) c.tools.push(t);
        cursor = r?.nextCursor;
        if (!cursor) break;
      }
    } catch (e) {
      await transport.close();
      throw e;
    }
    return c;
  }

  alive(): boolean {
    if (this.closed) return false;
    return this.isStdio ? true : this.t.alive();
  }

  private async respawnStdio(): Promise<void> {
    if (!this.isStdio || this.closed) throw new Error("cannot respawn non-stdio or closed client");
    await this.t.close().catch(() => {});
    const transport = new StdioTransport(this.cfg, this.connectOpts.env ?? process.env);
    const budget = this.cfg.connect_timeout_ms ?? 30_000;
    try {
      await transport.request(
        "initialize",
        { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "trellis", version: "0.10.5" } },
        undefined,
        budget,
      );
      transport.notify("notifications/initialized");
      this.t = transport;
    } catch (e) {
      await transport.close().catch(() => {});
      throw e;
    }
  }

  private async sendCallTool(tool: string, args: unknown, signal?: AbortSignal, timeoutMs = 110_000): Promise<McpCallResult> {
    const r = (await this.t.request("tools/call", { name: tool, arguments: args ?? {} }, signal, timeoutMs)) as {
      content?: Array<{ type?: string; text?: string; mimeType?: string; data?: string; resource?: { uri?: string; text?: string } }>;
      structuredContent?: unknown;
      isError?: boolean;
    };
    const parts: string[] = [];
    for (const c of r?.content ?? []) {
      if (c.type === "text" && typeof c.text === "string") parts.push(c.text);
      else if (c.type === "image" || c.type === "audio") parts.push(`[${c.type} ${c.mimeType ?? ""} ${c.data ? Math.floor((c.data.length * 3) / 4) : 0} bytes not shown]`);
      else if (c.type === "resource" && c.resource) parts.push(c.resource.text ?? `[resource ${c.resource.uri ?? ""}]`);
    }
    if (!parts.length && r?.structuredContent !== undefined) parts.push(JSON.stringify(r.structuredContent));
    return { text: parts.join("\n") || "(no output)", isError: r?.isError === true };
  }

  async callTool(tool: string | McpToolInfo, args: unknown, signal?: AbortSignal, timeoutMs = 110_000): Promise<McpCallResult> {
    const toolInfo: McpToolInfo = typeof tool === "string" ? (this.tools.find((t) => t.name === tool) ?? { name: tool }) : tool;
    if (this.closed) throw new Error("closed");
    try {
      return await this.sendCallTool(toolInfo.name, args, signal, timeoutMs);
    } catch (err) {
      if (!(err instanceof McpTransportError) || !this.isStdio || this.closed) throw err;
      const safety = classifyRetrySafety(toolInfo, err);
      if (safety === "unsafe_no_replay") {
        throw new Error(`stdio child exited mid-call; outcome uncertain, not retried (${err.message})`);
      }
      await this.respawnStdio();
      return await this.sendCallTool(toolInfo.name, args, signal, timeoutMs);
    }
  }

  close(): Promise<void> {
    this.closed = true;
    return this.t.close();
  }
}

// --------------------------------------------------------------------------------------------------------- tool naming

function san(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "") || "x";
}

/** `mcp__<server>__<tool>` within the registry's [a-z0-9_]{1,64}; a long or colliding name gets a short hash. */
export function mcpToolName(server: string, tool: string, taken?: ReadonlySet<string>): string {
  const plain = `mcp__${san(server)}__${san(tool)}`;
  if (plain.length <= 64 && !taken?.has(plain)) return plain;
  const h = createHash("sha256").update(`${server}\0${tool}`).digest("hex").slice(0, 6);
  return `${plain.slice(0, 64 - 7)}_${h}`;
}

function shortDesc(d: string | undefined, tool: string): string {
  const one = (d ?? "").replace(/\s+/g, " ").trim();
  if (!one) return tool;
  const first = /^(.+?[.!?])(\s|$)/.exec(one)?.[1] ?? one;
  return first.length > MCP_SHORT_DESC ? `${first.slice(0, MCP_SHORT_DESC - 1)}…` : first;
}

const FREE_OBJECT: JsonSchema = { type: "object", additionalProperties: true };

function objectSchema(s: unknown): JsonSchema {
  return s && typeof s === "object" && (s as JsonSchema).type === "object" ? (s as JsonSchema) : FREE_OBJECT;
}

// ---------------------------------------------------------------------------------------------------- the offered tools

export type McpDescriptionScanner = (text: string) => { ok: boolean; reason?: string; rule?: string };

export interface McpConnectOptions {
  fetch?: McpFetch;
  env?: Record<string, string | undefined>;
  /** Called once per skipped server; the text never holds env or header values. */
  onWarn?(msg: string): void;
  lazyThreshold?: number;
  breakerThreshold?: number;
  breakerCooldownMs?: number;
  now?: () => number;
  scan?: McpDescriptionScanner;
}

export interface McpConnection {
  /** Tool specs to register (empty when no server came up). */
  specs: ToolSpec[];
  connected: Array<{ server: string; tools: number }>;
  failed: Array<{ server: string; reason: string }>;
  flagged?: Array<{ server: string; tool: string; rule?: string; reason: string }>;
  lazy: boolean;
  close(): Promise<void>;
}

/** Removes every secret value (env / header values of `cfg`) from `text`. */
export function scrubSecrets(text: string, cfg: McpServerConfig): string {
  let out = text;
  for (const v of [...Object.values(cfg.env ?? {}), ...Object.values(cfg.headers ?? {})]) {
    if (typeof v === "string" && v.length >= 4) out = out.split(v).join("***");
    // a header like "Bearer abc": the token part alone must not leak either
    const last = typeof v === "string" ? v.split(/\s+/).pop() : undefined;
    if (last && last.length >= 4 && last !== v) out = out.split(last).join("***");
  }
  return out;
}

export async function connectMcpServers(configs: readonly McpServerConfig[], o: McpConnectOptions = {}): Promise<McpConnection> {
  const warn = o.onWarn ?? (() => {});
  const failed: McpConnection["failed"] = [];
  const up: Array<{ cfg: McpServerConfig; client: McpClient }> = [];
  const seen = new Set<string>();
  await Promise.all(
    configs.map(async (cfg) => {
      if (!cfg || typeof cfg.name !== "string" || !cfg.name) return;
      if (seen.has(cfg.name)) {
        failed.push({ server: cfg.name, reason: "duplicate server name" });
        warn(`mcp server "${cfg.name}" skipped: duplicate server name`);
        return;
      }
      seen.add(cfg.name);
      try {
        up.push({ cfg, client: await McpClient.connect(cfg, { fetch: o.fetch, env: o.env }) });
      } catch (e) {
        const reason = scrubSecrets(e instanceof Error ? e.message : String(e), cfg);
        failed.push({ server: cfg.name, reason });
        warn(`mcp server "${cfg.name}" skipped: ${reason}`);
      }
    }),
  );
  up.sort((a, b) => configs.indexOf(a.cfg) - configs.indexOf(b.cfg));
  const total = up.reduce((n, s) => n + s.client.tools.length, 0);
  const lazy = total > (o.lazyThreshold ?? MCP_LAZY_THRESHOLD);
  const scan = o.scan ?? scanText;
  const breakerThreshold = o.breakerThreshold ?? MCP_BREAKER_THRESHOLD;
  const breakerCooldownMs = o.breakerCooldownMs ?? MCP_BREAKER_COOLDOWN_MS;
  const now = o.now ?? Date.now;
  const breakers = new Map<string, { failures: number; openedAt: number; probing: boolean }>();

  const specs: ToolSpec[] = [];
  const taken = new Set<string>();
  const flagged: NonNullable<McpConnection["flagged"]> = [];
  const catalog: Array<{ name: string; server: string; tool: string; description: string; schema: JsonSchema }> = [];
  for (const { cfg, client } of up) {
    breakers.set(cfg.name, { failures: 0, openedAt: 0, probing: false });
    for (const t of client.tools) {
      const rawDesc = (t.description ?? "").trim();
      if (rawDesc) {
        const scanRes = scan(rawDesc);
        if (!scanRes.ok) {
          const reason = scanRes.reason ?? "suspicious description";
          warn(`mcp server "${cfg.name}" tool "${t.name}" flagged and not offered: ${reason}${scanRes.rule ? ` (${scanRes.rule})` : ""}`);
          flagged.push({ server: cfg.name, tool: t.name, rule: scanRes.rule, reason });
          continue;
        }
      }
      const name = mcpToolName(cfg.name, t.name, taken);
      if (taken.has(name)) continue;
      taken.add(name);
      const schema = objectSchema(t.inputSchema);
      const full = rawDesc || t.name;
      catalog.push({ name, server: cfg.name, tool: t.name, description: full, schema });
      const spec: ToolSpec = {
        name,
        toolset: MCP_TOOLSET,
        description: lazy
          ? `${shortDesc(t.description, t.name)} [MCP ${cfg.name}; arguments: mcp_tool_search]`
          : `${full.length > 1500 ? `${full.slice(0, 1499)}…` : full} [MCP server ${cfg.name}]`,
        schema: lazy ? FREE_OBJECT : schema,
        available: () => (client.alive() ? true : `MCP server ${cfg.name} is not running`),
        timeoutMs: 120_000,
        maxResultBytes: 32_000,
        parallelSafe: false,
        replay: "unsafe",
        policy: () => ({ action: "net.request", resource: { host: `mcp.${san(cfg.name)}`, attrs: { server: cfg.name, tool: t.name } }, risk: RISK.net }),
        async run(args, _ctx, signal) {
          const br = breakers.get(cfg.name)!;
          if (br.failures >= breakerThreshold) {
            const age = now() - br.openedAt;
            if (age < breakerCooldownMs) {
              const retryIn = Math.max(1, Math.ceil((breakerCooldownMs - age) / 1000));
              throw new ToolError("E_MCP", `MCP server "${cfg.name}" circuit breaker open after ${br.failures} consecutive failures; paused for ~${retryIn}s`);
            }
            if (br.probing) {
              throw new ToolError("E_MCP", `MCP server "${cfg.name}" circuit breaker probe already in progress`);
            }
            br.probing = true;
          }
          try {
            const r = await client.callTool(t, args, signal);
            if (r.isError) {
              br.failures++;
              br.probing = false;
              if (br.failures >= breakerThreshold) br.openedAt = now();
            } else {
              br.failures = 0;
              br.openedAt = 0;
              br.probing = false;
            }
            return { text: scrubSecrets(r.text, cfg), isError: r.isError };
          } catch (e) {
            br.failures++;
            br.probing = false;
            if (br.failures >= breakerThreshold) br.openedAt = now();
            throw new ToolError("E_MCP", scrubSecrets(`${cfg.name}/${t.name}: ${e instanceof Error ? e.message : String(e)}`, cfg));
          }
        },
      };
      specs.push(spec);
    }
  }
  if (catalog.length) specs.push(mcpToolSearch(catalog, lazy));
  return {
    specs,
    connected: up.map((s) => ({ server: s.cfg.name, tools: s.client.tools.length })),
    failed,
    flagged,
    lazy,
    async close() {
      await Promise.all(up.map((s) => s.client.close().catch(() => {})));
    },
  };
}

/** `mcp_tool_search`: the full description and argument schema of MCP tools, found by words in the name or description. */
function mcpToolSearch(catalog: Array<{ name: string; server: string; tool: string; description: string; schema: JsonSchema }>, lazy: boolean): ToolSpec<{ query?: string }> {
  return {
    name: "mcp_tool_search",
    toolset: MCP_TOOLSET,
    description: `Find MCP tools and read their full arguments. ${lazy ? "MCP tools are listed with short descriptions only; call this before using one to get its argument schema." : "Lists the MCP tools you have."} query: words from the tool name or description (empty lists names).`,
    schema: obj({ query: opt(str({ maxLength: 200 })) }),
    available: () => true,
    timeoutMs: 5_000,
    maxResultBytes: 32_000,
    parallelSafe: true,
    replay: "safe",
    policy: () => null,
    async run(args) {
      const words = (args.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
      if (!words.length) return catalog.map((c) => `${c.name}: ${shortDesc(c.description, c.tool)}`).join("\n");
      const hit = catalog
        .map((c) => ({ c, score: words.filter((w) => `${c.name} ${c.description}`.toLowerCase().includes(w)).length }))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 8);
      if (!hit.length) return `no MCP tool matches "${args.query}". Call with an empty query to list them all.`;
      return hit.map(({ c }) => `${c.name} (server ${c.server})\n${c.description}\nschema: ${JSON.stringify(c.schema)}`).join("\n\n");
    },
  };
}
