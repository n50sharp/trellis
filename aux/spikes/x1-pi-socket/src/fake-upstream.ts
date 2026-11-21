// Spike X1 fake upstream (specs/003-m1-agent-thinks/tasks.md S4). Stands in for the core's `/egress/<profile>/...`
// endpoint (docs/spec/05-design.md 2.3) on a Unix socket or Windows named pipe and plays canned provider SSE.
// The scenario is picked by the `model` field of the JSON request body:
//   ok | fast (no gaps) | slow | gate | 429 | 429-once | 401 | cut   (any prefix before the last `-x1-` is ignored)
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

export interface RecordedRequest {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
  closedEarly?: boolean;
}

export interface FakeUpstream {
  endpoint: string;
  requests: RecordedRequest[];
  /** Resolves the `gate` scenario: the server holds the stream after the first chunk until this is called. */
  openGate(): void;
  close(): Promise<void>;
}

/** Unix socket in a fresh temp dir on Linux/macOS; a unique `\\.\pipe\trellis-test-...` on Windows. */
export function testEndpoint(): { endpoint: string; cleanup: () => void } {
  if (process.platform === "win32") {
    return { endpoint: `\\\\.\\pipe\\trellis-test-x1-${process.pid}-${randomBytes(4).toString("hex")}`, cleanup: () => {} };
  }
  const dir = mkdtempSync(join(tmpdir(), "trellis-test-x1-"));
  return { endpoint: join(dir, "core.sock"), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function sse(res: ServerResponse, event: string | undefined, data: unknown): void {
  const payload = typeof data === "string" ? data : JSON.stringify(data);
  res.write(`${event ? `event: ${event}\n` : ""}data: ${payload}\n\n`);
}

export const TEXT_PARTS = ["Hel", "lo ", "from ", "the ", "socket."];
export const TOOL_ARGS = ['{"ci', 'ty": "Pa', 'ris", "unit', 's": "c"}'];
export const ANTHROPIC_USAGE = { input_tokens: 21, output_tokens: 57, cache_read_input_tokens: 1800, cache_creation_input_tokens: 300 };
export const OPENAI_USAGE = { prompt_tokens: 2100, completion_tokens: 57, total_tokens: 2157, prompt_tokens_details: { cached_tokens: 1800 } };
const GAP_MS = 15;
const gapOf = (scenario: string) => (scenario === "slow" ? 25 : scenario === "fast" ? 0 : GAP_MS);

function scenarioOf(body: string): string {
  try {
    const model = String((JSON.parse(body) as { model?: unknown }).model ?? "ok");
    const i = model.lastIndexOf("-x1-");
    return i >= 0 ? model.slice(i + 4) : model;
  } catch {
    return "ok";
  }
}

function errorBody(api: "anthropic" | "openai", status: number): string {
  if (api === "anthropic") {
    const type = status === 429 ? "rate_limit_error" : "authentication_error";
    const message = status === 429 ? "Number of requests has exceeded your rate limit" : "invalid x-api-key";
    return JSON.stringify({ type: "error", error: { type, message }, request_id: "req_fake_1" });
  }
  return status === 429
    ? JSON.stringify({ error: { message: "Rate limit reached for requests", type: "requests", param: null, code: "rate_limit_exceeded" } })
    : JSON.stringify({ error: { message: "Incorrect API key provided", type: "invalid_request_error", param: null, code: "invalid_api_key" } });
}

async function playAnthropic(res: ServerResponse, model: string, scenario: string, gate: Promise<void>, alive: () => boolean): Promise<void> {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", "request-id": "req_fake_ok" });
  sse(res, "message_start", {
    type: "message_start",
    message: { id: "msg_fake_1", type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 21, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } },
  });
  sse(res, "content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
  sse(res, "ping", { type: "ping" });
  const parts = scenario === "slow" ? Array.from({ length: 400 }, (_, i) => `tok${i} `) : TEXT_PARTS;
  for (const [i, text] of parts.entries()) {
    if (!alive()) return;
    sse(res, "content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } });
    if (i === 0 && scenario === "gate") await gate;
    if (scenario === "cut" && i === 2) {
      await sleep(GAP_MS);
      res.socket?.destroy();
      return;
    }
    await sleep(gapOf(scenario));
  }
  sse(res, "content_block_stop", { type: "content_block_stop", index: 0 });
  sse(res, "content_block_start", { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_fake_1", name: "get_weather", input: {} } });
  for (const partial_json of TOOL_ARGS) {
    sse(res, "content_block_delta", { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json } });
    await sleep(gapOf(scenario));
  }
  sse(res, "content_block_stop", { type: "content_block_stop", index: 1 });
  sse(res, "message_delta", { type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: ANTHROPIC_USAGE });
  sse(res, "message_stop", { type: "message_stop" });
  res.end();
}

async function playOpenAI(res: ServerResponse, model: string, scenario: string, gate: Promise<void>, alive: () => boolean): Promise<void> {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", "x-request-id": "req_fake_ok" });
  const base = { id: "chatcmpl-fake-1", object: "chat.completion.chunk", created: 1763700000, model, system_fingerprint: "fp_fake" };
  const chunk = (delta: object, finish_reason: string | null = null) =>
    sse(res, undefined, { ...base, choices: [{ index: 0, delta, logprobs: null, finish_reason }] });
  chunk({ role: "assistant", content: "" });
  const parts = scenario === "slow" ? Array.from({ length: 400 }, (_, i) => `tok${i} `) : TEXT_PARTS;
  for (const [i, content] of parts.entries()) {
    if (!alive()) return;
    chunk({ content });
    if (i === 0 && scenario === "gate") await gate;
    if (scenario === "cut" && i === 2) {
      await sleep(GAP_MS);
      res.socket?.destroy();
      return;
    }
    await sleep(gapOf(scenario));
  }
  chunk({ tool_calls: [{ index: 0, id: "call_fake_1", type: "function", function: { name: "get_weather", arguments: "" } }] });
  for (const args of TOOL_ARGS) {
    chunk({ tool_calls: [{ index: 0, function: { arguments: args } }] });
    await sleep(gapOf(scenario));
  }
  chunk({}, "tool_calls");
  sse(res, undefined, { ...base, choices: [], usage: OPENAI_USAGE });
  sse(res, undefined, "[DONE]");
  res.end();
}

export async function startFakeUpstream(endpoint: string): Promise<FakeUpstream> {
  const requests: RecordedRequest[] = [];
  const once429 = new Set<string>();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));

  const server = createServer({ keepAlive: false }, (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      const rec: RecordedRequest = { method: req.method ?? "", url: req.url ?? "", headers: { ...req.headers }, body };
      requests.push(rec);
      let open = true;
      res.on("close", () => {
        if (!res.writableFinished) rec.closedEarly = true;
        open = false;
      });
      const url = req.url ?? "";
      const route = url.split("?")[0]!;
      const api = /^\/egress\/[^/]+\/v1\/messages$/.test(route) ? "anthropic" : /^\/egress\/[^/]+\/v1\/chat\/completions$/.test(route) ? "openai" : undefined;
      const raw = /^\/egress\/[^/]+(\/raw\/.*)$/.exec(url);
      if (raw) return void playRaw(res, raw[1]!, rec, gate, () => open);
      if (!api || req.method !== "POST") {
        res.writeHead(404, { "content-type": "application/json" }).end('{"error":"no such route"}');
        return;
      }
      const model = String((JSON.parse(body || "{}") as { model?: unknown }).model ?? "");
      let scenario = scenarioOf(body);
      if (scenario === "429-once") {
        if (once429.has(api)) scenario = "ok";
        else {
          once429.add(api);
          scenario = "429";
        }
      }
      if (scenario === "429" || scenario === "401") {
        const status = Number(scenario);
        const headers: Record<string, string> = { "content-type": "application/json" };
        if (status === 429) headers["retry-after"] = "1";
        res.writeHead(status, headers).end(errorBody(api, status));
        return;
      }
      const play = api === "anthropic" ? playAnthropic : playOpenAI;
      play(res, model, scenario, gate, () => open).catch(() => res.destroy());
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(endpoint, () => resolve());
  });

  return {
    endpoint,
    requests,
    openGate: () => release(),
    close: () =>
      new Promise<void>((resolve) => {
        release();
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/**
 * Raw routes for socket-fetch unit tests (under any /egress/<profile>):
 *   /raw/gate  streams "one", waits for openGate(), then "two";  /raw/echo returns the request it saw as JSON.
 */
async function playRaw(res: ServerResponse, path: string, rec: RecordedRequest, gate: Promise<void>, alive: () => boolean): Promise<void> {
  if (path.startsWith("/raw/echo")) {
    res.writeHead(201, { "content-type": "application/json", "x-fake": "yes" }).end(JSON.stringify(rec));
    return;
  }
  if (path === "/raw/gate") {
    res.writeHead(200, { "content-type": "text/plain" });
    res.write("one");
    await gate;
    if (alive()) res.end("two");
    return;
  }
  res.writeHead(404).end();
}
