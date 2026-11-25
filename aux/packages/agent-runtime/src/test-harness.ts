// Test harness for @trellis/agent-runtime: fake upstream provider + fake core socket
// (core.hello, ledger.append, ledger.read, bus.attach/bus.connect relay, and /egress/ HTTP proxy)
// over a real Unix socket or Windows named pipe. No real network calls.

import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CatalogModel, AgentProfile } from "./types.ts";

export interface RecordedUpstreamRequest {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
  parsedBody?: Record<string, unknown>;
  closedEarly?: boolean;
}

export interface StoredLedgerEvent {
  seq: number;
  event_id: string;
  node_id: string;
  ts: string;
  agent_id: string | null;
  session_id: string | null;
  turn_id: string | null;
  kind: string;
  principal: string;
  sensitivity: string;
  payload: unknown;
  payload_hash: string;
  prev_hash: string;
  hash: string;
}

export type UpstreamScriptStep =
  | {
      type: "anthropic_text";
      chunks: string[];
      usage?: {
        input_tokens: number;
        output_tokens: number;
        cache_read_input_tokens?: number;
        cache_creation_input_tokens?: number;
      };
      delayMs?: number;
      omitUsage?: boolean;
      stopReason?: string;
    }
  | {
      type: "anthropic_tool_calls";
      textBefore?: string[];
      calls: Array<{ id: string; name: string; input: Record<string, unknown> }>;
      usage?: {
        input_tokens: number;
        output_tokens: number;
        cache_read_input_tokens?: number;
        cache_creation_input_tokens?: number;
      };
      delayMs?: number;
    }
  | {
      type: "openai_text";
      chunks: string[];
      usage?: {
        prompt_tokens: number;
        completion_tokens: number;
        prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
      };
      omitUsage?: boolean;
      delayMs?: number;
    }
  | {
      type: "openai_tool_calls";
      textBefore?: string[];
      calls: Array<{ id: string; name: string; arguments: Record<string, unknown> }>;
      usage?: {
        prompt_tokens: number;
        completion_tokens: number;
        prompt_tokens_details?: { cached_tokens?: number };
      };
      delayMs?: number;
    }
  | {
      type: "http_error";
      status: number;
      body: unknown;
      headers?: Record<string, string>;
    }
  | {
      type: "cut_stream";
      api: "anthropic" | "openai";
      chunks: string[];
    };

/** Returned by a setRpcHandler handler to fall through to the built-in methods. */
export const RPC_UNHANDLED: unique symbol = Symbol("rpc-unhandled");

/** The fake core's default policy.decide answer. */
export const PERMIT_ALL = { decision: "permit", policy_ids: ["test-permit-all"], bundle_version: "test", hardline: false };

export function testEndpoint(prefix = "trellis-test-rt"): { endpoint: string; cleanup: () => void } {
  if (process.platform === "win32") {
    return {
      endpoint: `\\\\.\\pipe\\${prefix}-${process.pid}-${randomBytes(4).toString("hex")}`,
      cleanup: () => {},
    };
  }
  const dir = mkdtempSync(join(tmpdir(), `${prefix}-`));
  return {
    endpoint: join(dir, "core.sock"),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function sse(res: ServerResponse, event: string | undefined, data: unknown): void {
  const payload = typeof data === "string" ? data : JSON.stringify(data);
  res.write(`${event ? `event: ${event}\n` : ""}data: ${payload}\n\n`);
}

export interface TimelineEntry {
  source: "ledger" | "bus";
  kind: string;
  event_id?: string;
  session_id?: string | null;
  turn_id?: string | null;
  payload?: unknown;
}

export interface FakeCoreAndUpstream {
  coreEndpoint: string;
  upstreamEndpoint: string;
  ledgerEvents: StoredLedgerEvent[];
  timeline: TimelineEntry[];
  upstreamRequests: RecordedUpstreamRequest[];
  egressRequests: Array<{ url: string; headers: Record<string, string | string[] | undefined>; purpose?: string }>;
  enqueueStep(step: UpstreamScriptStep | ((req: RecordedUpstreamRequest) => UpstreamScriptStep)): void;
  clearSteps(): void;
  setStopped(stopped: boolean): void;
  setEgressError(status: number, body: unknown): void;
  setWebHandler(handler: ((path: string) => { status: number; headers?: Record<string, string>; body: string }) | undefined): void;
  /** Every core JSON-RPC method call received, in order (T045: assert no approvals.* call). */
  coreCalls: Array<{ method: string; params: Record<string, unknown> }>;
  /** Handles extra core methods (escalate, escalation.status, blob.get). Throw {code,message} for an error. */
  setRpcHandler(handler: ((method: string, params: Record<string, unknown>) => unknown | Promise<unknown> | typeof RPC_UNHANDLED) | undefined): void;
  /** Opens a bus peer connection via bus.attach (just like aux-node). */
  attachBus(agent: string, launchId: string): Promise<FakeBusPeer>;
  close(): Promise<void>;
}

export interface FakeBusNotification {
  method: string;
  params: Record<string, unknown>;
}

export interface FakeBusPeer {
  notifications: FakeBusNotification[];
  onHello(handler: (params: Record<string, unknown>) => { profile: AgentProfile; catalog: CatalogModel[] }): void;
  onRequest(handler: (method: string, params: Record<string, unknown>) => unknown | Promise<unknown>): void;
  call<R = unknown>(method: string, params: unknown): Promise<R>;
  waitForNotification(predicate: (n: FakeBusNotification) => boolean, timeoutMs?: number): Promise<FakeBusNotification>;
  close(): void;
}

async function playStep(
  res: ServerResponse,
  api: "anthropic" | "openai",
  model: string,
  step: UpstreamScriptStep,
  alive: () => boolean,
): Promise<void> {
  if (step.type === "http_error") {
    const body = typeof step.body === "string" ? step.body : JSON.stringify(step.body);
    res.writeHead(step.status, { "content-type": "application/json", ...(step.headers ?? {}) });
    res.end(body);
    return;
  }

  if (step.type === "cut_stream") {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    if (step.api === "anthropic") {
      sse(res, "message_start", {
        type: "message_start",
        message: {
          id: "msg_cut_1",
          type: "message",
          role: "assistant",
          model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 10, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
        },
      });
      sse(res, "content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
      for (const text of step.chunks) {
        if (!alive()) return;
        sse(res, "content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } });
        await sleep(5);
      }
    } else {
      const base = { id: "chatcmpl-cut-1", object: "chat.completion.chunk", created: 1763700000, model };
      sse(res, undefined, { ...base, choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }] });
      for (const content of step.chunks) {
        if (!alive()) return;
        sse(res, undefined, { ...base, choices: [{ index: 0, delta: { content }, finish_reason: null }] });
        await sleep(5);
      }
    }
    res.socket?.destroy();
    return;
  }

  if (step.type === "anthropic_text" || step.type === "anthropic_tool_calls") {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", "request-id": "req_fake_1" });
    const usage =
      step.type === "anthropic_text" && step.omitUsage
        ? { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
        : (step.usage ?? { input_tokens: 100, output_tokens: 25, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 });
    sse(res, "message_start", {
      type: "message_start",
      message: {
        id: `msg_${randomBytes(4).toString("hex")}`,
        type: "message",
        role: "assistant",
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: usage.input_tokens, output_tokens: 1, cache_read_input_tokens: usage.cache_read_input_tokens ?? 0, cache_creation_input_tokens: usage.cache_creation_input_tokens ?? 0 },
      },
    });
    let idx = 0;
    const textChunks = step.type === "anthropic_text" ? step.chunks : (step.textBefore ?? []);
    if (textChunks.length > 0) {
      sse(res, "content_block_start", { type: "content_block_start", index: idx, content_block: { type: "text", text: "" } });
      for (const text of textChunks) {
        if (!alive()) return;
        sse(res, "content_block_delta", { type: "content_block_delta", index: idx, delta: { type: "text_delta", text } });
        await sleep(step.delayMs ?? 5);
      }
      sse(res, "content_block_stop", { type: "content_block_stop", index: idx });
      idx++;
    }
    if (step.type === "anthropic_tool_calls") {
      // delayMs paces text chunks; a tool-call step with no text still holds the call this long (a steer test needs the model call to stay open).
      if (textChunks.length === 0 && step.delayMs) await sleep(step.delayMs);
      for (const call of step.calls) {
        if (!alive()) return;
        sse(res, "content_block_start", {
          type: "content_block_start",
          index: idx,
          content_block: { type: "tool_use", id: call.id, name: call.name, input: {} },
        });
        const jsonStr = JSON.stringify(call.input);
        const mid = Math.ceil(jsonStr.length / 2);
        sse(res, "content_block_delta", { type: "content_block_delta", index: idx, delta: { type: "input_json_delta", partial_json: jsonStr.slice(0, mid) } });
        if (jsonStr.length > mid) {
          sse(res, "content_block_delta", { type: "content_block_delta", index: idx, delta: { type: "input_json_delta", partial_json: jsonStr.slice(mid) } });
        }
        sse(res, "content_block_stop", { type: "content_block_stop", index: idx });
        idx++;
      }
    }
    const stopReason = step.type === "anthropic_tool_calls" ? "tool_use" : (step.stopReason ?? "end_turn");
    sse(res, "message_delta", {
      type: "message_delta",
      delta: { stop_reason: stopReason, stop_sequence: null },
      usage: {
        input_tokens: usage.input_tokens,
        output_tokens: usage.output_tokens,
        cache_read_input_tokens: usage.cache_read_input_tokens ?? 0,
        cache_creation_input_tokens: usage.cache_creation_input_tokens ?? 0,
      },
    });
    sse(res, "message_stop", { type: "message_stop" });
    res.end();
    return;
  }

  // OpenAI completions
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", "x-request-id": "req_fake_oai" });
  const base = { id: `chatcmpl-${randomBytes(4).toString("hex")}`, object: "chat.completion.chunk", created: 1763700000, model };
  const chunk = (delta: object, finish_reason: string | null = null) =>
    sse(res, undefined, { ...base, choices: [{ index: 0, delta, logprobs: null, finish_reason }] });
  chunk({ role: "assistant", content: "" });
  const textChunks = step.type === "openai_text" ? step.chunks : (step.textBefore ?? []);
  for (const content of textChunks) {
    if (!alive()) return;
    chunk({ content });
    await sleep(step.delayMs ?? 5);
  }
  if (step.type === "openai_tool_calls") {
    if (textChunks.length === 0 && step.delayMs) await sleep(step.delayMs);
    for (const [i, call] of step.calls.entries()) {
      const argsJson = JSON.stringify(call.arguments);
      chunk({ tool_calls: [{ index: i, id: call.id, type: "function", function: { name: call.name, arguments: "" } }] });
      chunk({ tool_calls: [{ index: i, function: { arguments: argsJson } }] });
    }
    chunk({}, "tool_calls");
  } else {
    chunk({}, "stop");
  }
  if (!(step.type === "openai_text" && step.omitUsage)) {
    const usage = step.usage ?? { prompt_tokens: 100, completion_tokens: 25, prompt_tokens_details: { cached_tokens: 0 } };
    sse(res, undefined, { ...base, choices: [], usage });
  }
  sse(res, undefined, "[DONE]");
  res.end();
}

export async function startFakeCoreAndUpstream(opts?: {
  injectedApiKey?: string;
  initialLedger?: StoredLedgerEvent[];
}): Promise<FakeCoreAndUpstream> {
  const coreEp = testEndpoint("trellis-core");
  const upEp = testEndpoint("trellis-up");
  const injectedApiKey = opts?.injectedApiKey ?? "sk-real-secret-never-leaves-core";

  const ledgerEvents: StoredLedgerEvent[] = opts?.initialLedger ? [...opts.initialLedger] : [];
  const timeline: TimelineEntry[] = [];
  const upstreamRequests: RecordedUpstreamRequest[] = [];
  const egressRequests: Array<{ url: string; headers: Record<string, string | string[] | undefined>; purpose?: string }> = [];
  const steps: Array<UpstreamScriptStep | ((req: RecordedUpstreamRequest) => UpstreamScriptStep)> = [];

  let stopped = false;
  let egressOverrideError: { status: number; body: unknown } | undefined;
  let webHandler: ((path: string) => { status: number; headers?: Record<string, string>; body: string }) | undefined;
  const coreCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
  let rpcHandler: ((method: string, params: Record<string, unknown>) => unknown | Promise<unknown> | typeof RPC_UNHANDLED) | undefined;

  // Fake upstream server (separate socket, only reached by core's /egress/ proxy)
  const upstreamServer = http.createServer({ keepAlive: false }, (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      let parsedBody: Record<string, unknown> | undefined;
      try {
        parsedBody = JSON.parse(body || "{}") as Record<string, unknown>;
      } catch {
        parsedBody = undefined;
      }
      const rec: RecordedUpstreamRequest = {
        method: req.method ?? "",
        url: req.url ?? "",
        headers: { ...req.headers },
        body,
        parsedBody,
      };
      upstreamRequests.push(rec);
      let open = true;
      res.on("close", () => {
        if (!res.writableFinished) rec.closedEarly = true;
        open = false;
      });
      const route = (req.url ?? "").split("?")[0]!;
      const api = route === "/v1/messages" ? "anthropic" : route === "/v1/chat/completions" ? "openai" : undefined;
      if (!api) {
        res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: "not found" } }));
        return;
      }
      const next = steps.shift();
      const step: UpstreamScriptStep = next
        ? typeof next === "function"
          ? next(rec)
          : next
        : api === "anthropic"
          ? { type: "anthropic_text", chunks: ["default ", "reply"] }
          : { type: "openai_text", chunks: ["default ", "reply"] };
      const model = String(parsedBody?.model ?? "unknown");
      playStep(res, api, model, step, () => open).catch(() => res.destroy());
    });
  });

  await new Promise<void>((resolve, reject) => {
    upstreamServer.once("error", reject);
    upstreamServer.listen(upEp.endpoint, () => resolve());
  });

  // Broker state for bus.attach / bus.connect
  let waitingAgentSocket: { socket: net.Socket; id: string | number | null } | null = null;
  let waitingAuxSocket: { socket: net.Socket; id: string | number | null; agent: string } | null = null;
  const activeRelays = new Set<net.Socket>();

  function pairIfReady(): void {
    if (!waitingAgentSocket || !waitingAuxSocket) return;
    const ag = waitingAgentSocket;
    const ax = waitingAuxSocket;
    waitingAgentSocket = null;
    waitingAuxSocket = null;
    ag.socket.write(JSON.stringify({ jsonrpc: "2.0", id: ag.id, result: { ok: true } }) + "\n");
    ax.socket.write(JSON.stringify({ jsonrpc: "2.0", id: ax.id, result: { ok: true } }) + "\n");
    activeRelays.add(ag.socket);
    activeRelays.add(ax.socket);
    ag.socket.pipe(ax.socket);
    ax.socket.pipe(ag.socket);
    const closeBoth = () => {
      ag.socket.destroy();
      ax.socket.destroy();
      activeRelays.delete(ag.socket);
      activeRelays.delete(ax.socket);
    };
    ag.socket.once("close", closeBoth);
    ax.socket.once("close", closeBoth);
    ag.socket.once("error", closeBoth);
    ax.socket.once("error", closeBoth);
  }

  // HTTP server for /egress/<profile>/... (not listening directly; fed from core net.Server)
  const coreHttpServer = http.createServer({ keepAlive: false }, (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      const url = req.url ?? "";
      egressRequests.push({
        url,
        headers: { ...req.headers },
        purpose: typeof req.headers["x-trellis-purpose"] === "string" ? req.headers["x-trellis-purpose"] : undefined,
      });

      if (stopped) {
        res.writeHead(403, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { code: "E_STOPPED", message: "emergency stop active", retryable: false } }));
        return;
      }
      if (egressOverrideError) {
        res.writeHead(egressOverrideError.status, { "content-type": "application/json" });
        res.end(JSON.stringify(egressOverrideError.body));
        return;
      }

      const match = /^\/egress\/([^/]+)(\/.*)$/.exec(url);
      if (!match) {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { code: "E_NOT_FOUND", message: "not an egress path", retryable: false } }));
        return;
      }
      const profile = match[1]!;
      const forwardPath = match[2]!;
      if (profile === "web" && webHandler) {
        const w = webHandler(forwardPath);
        res.writeHead(w.status, { "content-type": "text/html; charset=utf-8", ...(w.headers ?? {}) });
        res.end(w.body);
        return;
      }

      // Build forwarded headers: keep non-credential headers, inject core secret
      const fwdHeaders: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers)) {
        const lk = k.toLowerCase();
        if (lk === "host" || lk === "connection" || lk === "content-length" || lk.startsWith("x-trellis-")) continue;
        if (lk === "authorization" || lk === "x-api-key" || lk === "api-key") {
          throw new Error(`credential header ${lk} leaked from agent to core!`);
        }
        if (typeof v === "string") fwdHeaders[k] = v;
        else if (Array.isArray(v)) fwdHeaders[k] = v.join(", ");
      }
      if (profile.includes("anthropic")) {
        fwdHeaders["x-api-key"] = injectedApiKey;
      } else if (profile.includes("openai")) {
        fwdHeaders["authorization"] = `Bearer ${injectedApiKey}`;
      }
      if (body.length > 0) fwdHeaders["content-length"] = String(body.length);

      const upReq = http.request(
        {
          socketPath: upEp.endpoint,
          method: req.method,
          path: forwardPath,
          headers: fwdHeaders,
        },
        (upRes) => {
          const outHeaders: Record<string, string | string[]> = {};
          for (const [k, v] of Object.entries(upRes.headers)) {
            if (v !== undefined && k.toLowerCase() !== "transfer-encoding") outHeaders[k] = v;
          }
          res.writeHead(upRes.statusCode ?? 502, outHeaders);
          upRes.on("data", (chunk: Buffer) => {
            res.write(chunk);
          });
          upRes.on("end", () => res.end());
          upRes.on("error", () => res.destroy());
        },
      );
      res.on("close", () => {
        if (!res.writableFinished) upReq.destroy();
      });
      upReq.on("error", (err) => {
        if (!res.headersSent) {
          res.writeHead(502, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: { code: "E_PROVIDER", message: err.message, retryable: false } }));
        } else {
          res.destroy();
        }
      });
      upReq.end(body);
    });
  });

  const rpcSockets = new Set<net.Socket>();
  const allCoreSockets = new Set<net.Socket>();
  const coreServer = net.createServer((socket) => {
    allCoreSockets.add(socket);
    socket.once("close", () => allCoreSockets.delete(socket));
    let decided = false;
    let rxBuf = Buffer.alloc(0);

    const handleRpcLine = (line: string): boolean => {
      const req = JSON.parse(line) as { jsonrpc: string; id: string | number | null; request_id?: string; method: string; params?: Record<string, unknown> };
      const id = req.id ?? req.request_id ?? null;

      if (req.method === "bus.connect") {
        waitingAgentSocket = { socket, id };
        pairIfReady();
        return true; // takeover: stop parsing JSON-RPC on this socket
      }
      if (req.method === "bus.attach") {
        const agent = String(req.params?.agent ?? "");
        waitingAuxSocket = { socket, id, agent };
        pairIfReady();
        return true; // takeover
      }

      const sendOk = (result: unknown) => {
        socket.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
      };
      const sendErr = (code: string, message: string) => {
        socket.write(
          JSON.stringify({
            jsonrpc: "2.0",
            id,
            error: { code: -32000, message, data: { code, message, retryable: false } },
          }) + "\n",
        );
      };

      coreCalls.push({ method: req.method, params: req.params ?? {} });
      if (rpcHandler && req.method !== "core.hello" && req.method !== "ledger.append" && req.method !== "ledger.read") {
        const h = rpcHandler;
        void (async () => {
          try {
            const r = await h(req.method, req.params ?? {});
            if (r === RPC_UNHANDLED && req.method === "policy.decide") sendOk(PERMIT_ALL);
            else if (r === RPC_UNHANDLED) sendErr("E_NOT_FOUND", `unknown method ${req.method}`);
            else sendOk(r);
          } catch (e) {
            const err = e as { code?: string; message?: string };
            sendErr(err.code ?? "E_INTERNAL", err.message ?? String(e));
          }
        })();
        return false;
      }

      if (stopped && req.method !== "core.hello" && req.method !== "ledger.read") {
        sendErr("E_STOPPED", "emergency stop active");
        return false;
      }

      if (req.method === "core.hello") {
        sendOk({
          core_version: "0.0.0-test",
          api_versions: ["core.v1"],
          node_id: "node-test-1",
          role: "minion",
          principal: "agent:test-agent",
        });
        return false;
      }

      if (req.method === "ledger.append") {
        const events = (req.params?.events ?? []) as Array<{
          kind: string;
          agent_id?: string | null;
          session_id?: string | null;
          turn_id?: string | null;
          sensitivity?: string;
          payload?: unknown;
        }>;
        const receipts = events.map((ev) => {
          const seq = ledgerEvents.length + 1;
          const event_id = randomUUID();
          const prev_hash = ledgerEvents.at(-1)?.hash ?? `sha256:${"0".repeat(64)}`;
          const hash = `sha256:${randomBytes(32).toString("hex")}`;
          const rec: StoredLedgerEvent = {
            seq,
            event_id,
            node_id: "node-test-1",
            ts: new Date().toISOString(),
            agent_id: ev.agent_id ?? "test-agent",
            session_id: ev.session_id ?? null,
            turn_id: ev.turn_id ?? null,
            kind: ev.kind,
            principal: "agent:test-agent",
            sensitivity: ev.sensitivity ?? "internal",
            payload: ev.payload ?? {},
            payload_hash: `sha256:${randomBytes(32).toString("hex")}`,
            prev_hash,
            hash,
          };
          ledgerEvents.push(rec);
          timeline.push({
            source: "ledger",
            kind: ev.kind,
            event_id,
            session_id: rec.session_id,
            turn_id: rec.turn_id,
            payload: ev.payload,
          });
          return { event_id, seq, hash };
        });
        sendOk(receipts);
        return false;
      }

      if (req.method === "ledger.read") {
        const fromSeq = Number(req.params?.from_seq ?? 1);
        const limit = Number(req.params?.limit ?? 500);
        const filter = (req.params?.filter ?? {}) as { kinds?: string[]; session_id?: string; agent_id?: string };
        const matched = ledgerEvents.filter((ev) => {
          if (ev.seq < fromSeq) return false;
          if (filter.kinds?.length && !filter.kinds.includes(ev.kind)) return false;
          if (filter.session_id && ev.session_id !== filter.session_id) return false;
          if (filter.agent_id && ev.agent_id !== filter.agent_id) return false;
          return true;
        });
        sendOk({ events: matched.slice(0, limit) });
        return false;
      }

      if (req.method === "policy.decide") {
        // T078: tools ask policy.decide before running; the fake core permits unless a test's handler answers.
        sendOk(PERMIT_ALL);
        return false;
      }

      sendErr("E_NOT_FOUND", `unknown method ${req.method}`);
      return false;
    };

    const onData = (chunk: Buffer) => {
      if (!decided) {
        decided = true;
        // Peek first non-whitespace byte: '{' means JSON-RPC 2.0; otherwise HTTP/1.1
        const trimmed = chunk.toString("utf8").trimStart();
        if (!trimmed.startsWith("{")) {
          socket.removeListener("data", onData);
          socket.unshift(chunk);
          coreHttpServer.emit("connection", socket);
          return;
        }
        rpcSockets.add(socket);
        socket.once("close", () => rpcSockets.delete(socket));
      }
      rxBuf = rxBuf.length === 0 ? chunk : Buffer.concat([rxBuf, chunk]);
      let nl: number;
      while ((nl = rxBuf.indexOf(0x0a)) !== -1) {
        const line = rxBuf.subarray(0, nl).toString("utf8");
        rxBuf = rxBuf.subarray(nl + 1);
        if (!line) continue;
        const tookOver = handleRpcLine(line);
        if (tookOver) {
          socket.removeListener("data", onData);
          if (rxBuf.length > 0) {
            socket.unshift(rxBuf);
            rxBuf = Buffer.alloc(0);
          }
          return;
        }
      }
    };

    socket.on("data", onData);
  });

  await new Promise<void>((resolve, reject) => {
    coreServer.once("error", reject);
    coreServer.listen(coreEp.endpoint, () => resolve());
  });

  const attachBus = async (agent: string, launchId: string): Promise<FakeBusPeer> => {
    const sock = net.createConnection({ path: coreEp.endpoint });
    await new Promise<void>((resolve, reject) => {
      sock.once("error", reject);
      sock.once("connect", () => {
        sock.removeListener("error", reject);
        resolve();
      });
    });

    sock.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "bus.attach", params: { agent, launch_id: launchId } }) + "\n");

    let rxBuf = Buffer.alloc(0);
    await new Promise<void>((resolve, reject) => {
      const onData = (chunk: Buffer) => {
        rxBuf = Buffer.concat([rxBuf, chunk]);
        const nl = rxBuf.indexOf(0x0a);
        if (nl === -1) return;
        const line = rxBuf.subarray(0, nl).toString("utf8");
        rxBuf = rxBuf.subarray(nl + 1);
        sock.removeListener("data", onData);
        const resp = JSON.parse(line) as { result?: { ok?: boolean }; error?: unknown };
        if (resp.error || !resp.result?.ok) {
          reject(new Error(`bus.attach failed: ${line}`));
        } else {
          resolve();
        }
      };
      sock.on("data", onData);
      sock.once("error", reject);
    });

    const notifications: FakeBusNotification[] = [];
    const waiters: Array<{ predicate: (n: FakeBusNotification) => boolean; resolve: (n: FakeBusNotification) => void }> = [];
    const pendingCalls = new Map<string, { resolve: (v: unknown) => void; reject: (e: unknown) => void }>();
    let nextId = 10;
    const pendingHelloQueue: Array<{ id: string | number; params: Record<string, unknown> }> = [];
    let helloHandler: ((params: Record<string, unknown>) => { profile: AgentProfile; catalog: CatalogModel[] }) | undefined;
    let requestHandler: ((method: string, params: Record<string, unknown>) => unknown | Promise<unknown>) | undefined;

    const replyHello = (id: string | number, params: Record<string, unknown>) => {
      if (!helloHandler) return;
      const res = helloHandler(params);
      sock.write(JSON.stringify({ jsonrpc: "2.0", id, result: res }) + "\n");
    };

    const handleAgentRequest = async (id: string | number, method: string, params: Record<string, unknown>) => {
      try {
        let result: unknown;
        if (requestHandler) {
          result = await requestHandler(method, params);
        } else if (method === "memory.recall") {
          result = { hits: [] };
        } else {
          sock.write(
            JSON.stringify({
              jsonrpc: "2.0",
              id,
              error: { code: -32601, message: `method not found: ${method}`, data: { code: "E_NOT_FOUND", message: `method not found: ${method}`, retryable: false } },
            }) + "\n",
          );
          return;
        }
        if (!sock.destroyed) {
          sock.write(JSON.stringify({ jsonrpc: "2.0", id, result: result ?? null }) + "\n");
        }
      } catch (err) {
        if (sock.destroyed) return;
        const anyErr = err as { code?: unknown; data?: { code?: unknown }; message?: unknown } | undefined;
        const code = typeof anyErr?.code === "string" ? anyErr.code : typeof anyErr?.data?.code === "string" ? anyErr.data.code : "E_INTERNAL";
        const message = err instanceof Error ? err.message : String(err);
        sock.write(
          JSON.stringify({
            jsonrpc: "2.0",
            id,
            error: { code: -32000, message, data: { code, message, retryable: false } },
          }) + "\n",
        );
      }
    };

    const handleBusLine = (line: string) => {
      const msg = JSON.parse(line) as {
        id?: string | number | null;
        method?: string;
        params?: Record<string, unknown>;
        result?: unknown;
        error?: { message?: string; data?: unknown };
      };
      if (msg.method && msg.id !== undefined && msg.id !== null) {
        if (msg.method === "bus.hello") {
          if (!helloHandler) {
            pendingHelloQueue.push({ id: msg.id, params: msg.params ?? {} });
            return;
          }
          replyHello(msg.id, msg.params ?? {});
          return;
        }
        void handleAgentRequest(msg.id, msg.method, msg.params ?? {});
        return;
      }
      if (msg.method) {
        const note: FakeBusNotification = { method: msg.method, params: msg.params ?? {} };
        notifications.push(note);
        if (msg.method === "event") {
          const p = note.params as { type?: string; ledger_event_id?: string; session_id?: string; turn_id?: string; data?: unknown };
          timeline.push({
            source: "bus",
            kind: String(p.type ?? ""),
            event_id: p.ledger_event_id,
            session_id: p.session_id ?? null,
            turn_id: p.turn_id ?? null,
            payload: p.data,
          });
        }
        for (let i = waiters.length - 1; i >= 0; i--) {
          if (waiters[i]!.predicate(note)) {
            const w = waiters.splice(i, 1)[0]!;
            w.resolve(note);
          }
        }
        return;
      }
      if (msg.id !== undefined && msg.id !== null) {
        const key = String(msg.id);
        const pending = pendingCalls.get(key);
        if (!pending) return;
        pendingCalls.delete(key);
        if (msg.error) pending.reject(Object.assign(new Error(msg.error.message ?? "rpc error"), { data: msg.error.data }));
        else pending.resolve(msg.result);
      }
    };

    const processBuf = () => {
      let nl: number;
      while ((nl = rxBuf.indexOf(0x0a)) !== -1) {
        const line = rxBuf.subarray(0, nl).toString("utf8");
        rxBuf = rxBuf.subarray(nl + 1);
        if (line) handleBusLine(line);
      }
    };

    sock.on("data", (chunk: Buffer) => {
      rxBuf = Buffer.concat([rxBuf, chunk]);
      processBuf();
    });
    sock.on("close", () => {
      for (const [, p] of pendingCalls) p.reject(new Error("bus peer closed"));
      pendingCalls.clear();
    });
    if (rxBuf.length > 0) processBuf();

    return {
      notifications,
      onHello(handler) {
        helloHandler = handler;
        while (pendingHelloQueue.length > 0) {
          const item = pendingHelloQueue.shift()!;
          replyHello(item.id, item.params);
        }
        if (rxBuf.length > 0) processBuf();
      },
      onRequest(handler) {
        requestHandler = handler;
      },
      call<R = unknown>(method: string, params: unknown): Promise<R> {
        const id = String(nextId++);
        return new Promise<R>((resolve, reject) => {
          pendingCalls.set(id, { resolve: resolve as (v: unknown) => void, reject });
          sock.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
        });
      },
      waitForNotification(predicate, timeoutMs = 5000): Promise<FakeBusNotification> {
        const existing = notifications.find(predicate);
        if (existing) return Promise.resolve(existing);
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("timed out waiting for bus notification")), timeoutMs);
          waiters.push({
            predicate,
            resolve: (n) => {
              clearTimeout(timer);
              resolve(n);
            },
          });
        });
      },
      close() {
        sock.destroy();
      },
    };
  };

  return {
    coreEndpoint: coreEp.endpoint,
    upstreamEndpoint: upEp.endpoint,
    ledgerEvents,
    timeline,
    upstreamRequests,
    egressRequests,
    coreCalls,
    setRpcHandler(handler) {
      rpcHandler = handler;
    },
    enqueueStep(step) {
      steps.push(step);
    },
    clearSteps() {
      steps.length = 0;
    },
    setStopped(val) {
      stopped = val;
    },
    setEgressError(status, body) {
      egressOverrideError = { status, body };
    },
    setWebHandler(handler) {
      webHandler = handler;
    },
    attachBus,
    async close() {
      for (const s of activeRelays) s.destroy();
      for (const s of rpcSockets) s.destroy();
      for (const s of allCoreSockets) s.destroy();
      coreHttpServer.closeAllConnections();
      await new Promise<void>((r) => coreServer.close(() => r()));
      upstreamServer.closeAllConnections();
      await new Promise<void>((r) => upstreamServer.close(() => r()));
      coreEp.cleanup();
      upEp.cleanup();
    },
  };
}
