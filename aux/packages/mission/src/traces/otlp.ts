// OTLP/JSON ExportTraceServiceRequest and periodic pusher (specs/013-fleet-safety-tail/spec.md, tasks.md).
import { SEMCONV_VERSION, type Span, type Spans } from "./spans.ts";

export interface OtlpKeyValue {
  key: string;
  value: {
    stringValue?: string;
    intValue?: string;
    doubleValue?: number;
    boolValue?: boolean;
  };
}

export interface OtlpSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: number;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes: OtlpKeyValue[];
  status: { code: number };
}

export interface OtlpExportTraceServiceRequest {
  resourceSpans: Array<{
    resource: { attributes: OtlpKeyValue[] };
    scopeSpans: Array<{
      scope: { name: string; version: string };
      spans: OtlpSpan[];
    }>;
  }>;
}

function toAnyValue(v: unknown): OtlpKeyValue["value"] {
  if (typeof v === "boolean") return { boolValue: v };
  if (typeof v === "number" && Number.isFinite(v)) {
    return Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v };
  }
  return { stringValue: String(v ?? "") };
}

function toUnixNano(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms) || ms <= 0) return "0";
  return String(BigInt(Math.trunc(ms)) * 1_000_000n);
}

function toOtlpAttrs(attrs: Record<string, unknown>): OtlpKeyValue[] {
  return Object.entries(attrs).map(([key, value]) => ({
    key,
    value: toAnyValue(value),
  }));
}

export function toOtlpJson(spans: Span[]): OtlpExportTraceServiceRequest {
  const byNode = new Map<string, Span[]>();
  for (const s of spans) {
    const node = typeof s.attributes["trellis.node.id"] === "string" ? s.attributes["trellis.node.id"] : "unknown";
    let list = byNode.get(node);
    if (!list) {
      list = [];
      byNode.set(node, list);
    }
    list.push(s);
  }

  const resourceSpans = Array.from(byNode.entries()).map(([nodeId, nodeSpans]) => ({
    resource: {
      attributes: [
        { key: "service.name", value: { stringValue: "trellis" } },
        { key: "trellis.node.id", value: { stringValue: nodeId } },
      ],
    },
    scopeSpans: [
      {
        scope: { name: "trellis.mission.traces", version: SEMCONV_VERSION },
        spans: nodeSpans.map((s): OtlpSpan => ({
          traceId: s.trace_id,
          spanId: s.span_id,
          ...(s.parent_span_id ? { parentSpanId: s.parent_span_id } : {}),
          name: s.name,
          kind: 1,
          startTimeUnixNano: toUnixNano(s.start),
          endTimeUnixNano: toUnixNano(s.end),
          attributes: toOtlpAttrs(s.attributes),
          status: { code: s.attributes["trellis.tool.ok"] === false ? 2 : 1 },
        })),
      },
    ],
  }));

  return { resourceSpans };
}

export interface Pusher {
  start(): void;
  stop(): void;
  flush(): Promise<void>;
}

export interface PusherOptions {
  endpoint: string;
  post: (url: string, body: unknown) => Promise<void>;
  every_s: number;
  spans?: Spans;
  readNew?: () => Span[];
  onError?: (err: unknown) => void;
}

export function createPusher(opts: PusherOptions): Pusher {
  const endpoint = (opts.endpoint ?? "").trim().replace(/\/+$/, "");
  const everyMs = Math.max(1, Number(opts.every_s) || 30) * 1000;
  let timer: ReturnType<typeof setInterval> | null = null;
  let flushing = false;

  async function flush(): Promise<void> {
    if (!endpoint || flushing) return;
    const newSpans = opts.readNew
      ? opts.readNew()
      : opts.spans?.drainNew
        ? opts.spans.drainNew()
        : [];
    if (newSpans.length === 0) return;
    flushing = true;
    try {
      await opts.post(`${endpoint}/v1/traces`, toOtlpJson(newSpans));
    } catch (err) {
      opts.onError?.(err);
    } finally {
      flushing = false;
    }
  }

  function start(): void {
    if (!endpoint || timer) return;
    timer = setInterval(() => {
      void flush();
    }, everyMs);
    timer.unref?.();
  }

  function stop(): void {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  return { start, stop, flush };
}
