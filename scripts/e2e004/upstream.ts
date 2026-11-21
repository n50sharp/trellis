// Fake Anthropic-messages HTTP SSE upstream for scripts/e2e004.
// Listens on first non-loopback IPv4 (default Cedar policy forbids loopback egress), records exact raw request
// bodies and parsed messages/system/tools, and plays scripted SSE responses or HTTP errors.

import http from "node:http";

export interface RecordedUpstreamRequest {
  at: number;
  host: string;
  path: string;
  apiKeyHeader: string;
  rawBody: string;
  model: string;
  system: unknown;
  tools: unknown;
  messages: Array<{ role: string; content: unknown }>;
  lastUserText: string;
  marker: string | null;
  step: number;
  status: number;
}

export interface UpstreamToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export type UpstreamReply =
  | {
      kind: "text";
      text: string;
      usage?: { input_tokens?: number; output_tokens?: number };
    }
  | {
      kind: "tool_calls";
      calls: UpstreamToolCall[];
      text?: string;
      usage?: { input_tokens?: number; output_tokens?: number };
    }
  | {
      kind: "http_error";
      status: number;
      body: string;
    };

export type UpstreamHandler = (req: RecordedUpstreamRequest, nthForMarker: number) => UpstreamReply | Promise<UpstreamReply>;

const MARKER_RE = /E2E\[([a-z0-9_-]+)\]/;

function extractText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const b of content) {
    if (!b || typeof b !== "object") continue;
    const obj = b as Record<string, unknown>;
    if (obj.type === "text" && typeof obj.text === "string") {
      parts.push(obj.text);
    } else if (obj.type === "tool_result") {
      parts.push(extractText(obj.content));
    }
  }
  return parts.join("\n");
}

function writeAnthropicSSE(res: http.ServerResponse, model: string, reply: Extract<UpstreamReply, { kind: "text" | "tool_calls" }>): void {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
  });
  const usage = {
    input_tokens: reply.usage?.input_tokens ?? 120,
    output_tokens: reply.usage?.output_tokens ?? 15,
    cache_read_input_tokens: 7,
    cache_creation_input_tokens: 3,
  };
  const send = (ev: string, data: unknown) => {
    res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  send("message_start", {
    type: "message_start",
    message: {
      id: `msg_e4_${Date.now()}`,
      type: "message",
      role: "assistant",
      model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { ...usage, output_tokens: 1 },
    },
  });

  let idx = 0;
  const text = reply.text ?? "";
  if (text.length > 0 || reply.kind === "text") {
    send("content_block_start", { type: "content_block_start", index: idx, content_block: { type: "text", text: "" } });
    send("content_block_delta", { type: "content_block_delta", index: idx, delta: { type: "text_delta", text } });
    send("content_block_stop", { type: "content_block_stop", index: idx });
    idx++;
  }
  if (reply.kind === "tool_calls") {
    for (const c of reply.calls) {
      send("content_block_start", {
        type: "content_block_start",
        index: idx,
        content_block: { type: "tool_use", id: c.id, name: c.name, input: {} },
      });
      send("content_block_delta", {
        type: "content_block_delta",
        index: idx,
        delta: { type: "input_json_delta", partial_json: JSON.stringify(c.args) },
      });
      send("content_block_stop", { type: "content_block_stop", index: idx });
      idx++;
    }
  }
  send("message_delta", {
    type: "message_delta",
    delta: { stop_reason: reply.kind === "tool_calls" ? "tool_use" : "end_turn", stop_sequence: null },
    usage,
  });
  send("message_stop", { type: "message_stop" });
  res.end();
}

export class FakeUpstreamServer {
  readonly requests: RecordedUpstreamRequest[] = [];
  private readonly markerCounts = new Map<string, number>();
  private handler: UpstreamHandler;
  private readonly server: http.Server;
  private boundPort = 0;

  private constructor(handler: UpstreamHandler) {
    this.handler = handler;
    this.server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        void this.onRequest(req, res, Buffer.concat(chunks).toString("utf8"));
      });
    });
  }

  static async start(ip: string, handler: UpstreamHandler): Promise<FakeUpstreamServer> {
    const u = new FakeUpstreamServer(handler);
    await new Promise<void>((resolve, reject) => {
      u.server.once("error", reject);
      u.server.listen(0, ip, () => {
        u.server.removeListener("error", reject);
        const addr = u.server.address();
        if (!addr || typeof addr === "string") {
          reject(new Error("unexpected address"));
          return;
        }
        u.boundPort = addr.port;
        resolve();
      });
    });
    return u;
  }

  get port(): number {
    return this.boundPort;
  }

  setHandler(handler: UpstreamHandler): void {
    this.handler = handler;
  }

  private async onRequest(req: http.IncomingMessage, res: http.ServerResponse, rawBody: string): Promise<void> {
    let parsed: { model?: string; system?: unknown; tools?: unknown; messages?: Array<{ role: string; content: unknown }> } = {};
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      // keep empty
    }
    const msgs = Array.isArray(parsed.messages) ? parsed.messages : [];
    let lastUserIdx = -1;
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i]!;
      const hasToolResult = Array.isArray(m.content) && m.content.some((b) => (b as { type?: string })?.type === "tool_result");
      if (m.role === "user" && !hasToolResult) {
        lastUserIdx = i;
        break;
      }
    }
    const lastUserText = lastUserIdx >= 0 ? extractText(msgs[lastUserIdx]!.content) : "";
    const marker = MARKER_RE.exec(lastUserText)?.[1] ?? null;
    let step = 0;
    if (lastUserIdx >= 0) {
      for (let i = lastUserIdx + 1; i < msgs.length; i++) {
        if (msgs[i]!.role === "assistant") step++;
      }
    }
    const key = `${parsed.model ?? ""}:${marker ?? "_"}`;
    const nth = (this.markerCounts.get(key) ?? 0) + 1;
    this.markerCounts.set(key, nth);

    const rec: RecordedUpstreamRequest = {
      at: Date.now(),
      host: String(req.headers.host ?? ""),
      path: req.url ?? "",
      apiKeyHeader: String(req.headers["x-api-key"] ?? ""),
      rawBody,
      model: String(parsed.model ?? ""),
      system: parsed.system,
      tools: parsed.tools,
      messages: msgs,
      lastUserText,
      marker,
      step,
      status: 200,
    };

    const reply = await this.handler(rec, nth);
    rec.status = reply.kind === "http_error" ? reply.status : 200;
    this.requests.push(rec);

    if (reply.kind === "http_error") {
      res.writeHead(reply.status, { "Content-Type": "application/json" });
      res.end(reply.body);
      return;
    }
    writeAnthropicSSE(res, rec.model, reply);
  }

  close(): Promise<void> {
    return new Promise((resolve) => this.server.close(() => resolve()));
  }
}
