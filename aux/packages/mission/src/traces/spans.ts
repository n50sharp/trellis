// Spans projection from the replicated ledger (specs/013-fleet-safety-tail/spec.md design decision 4,
// scenario 3; docs/spec/01-prd.md E18-S01, E18-S07; schema/v1/events.json).
import crypto from "node:crypto";

/** Pinned OpenTelemetry GenAI semantic convention version implemented by this module. */
export const SEMCONV_VERSION = "1.30.0";

export interface Span {
  trace_id: string;
  span_id: string;
  parent_span_id?: string;
  name: string;
  start: string;
  end: string;
  attributes: Record<string, unknown>;
}

export interface LedgerEventLike {
  seq: number;
  event_id: string;
  node_id: string;
  ts: string;
  kind: string;
  turn_id?: string | null;
  session_id?: string | null;
  agent_id?: string | null;
  imported?: number;
  payload?: Record<string, unknown>;
}

export interface SpanQuery {
  node?: string;
  since?: string;
  until?: string;
  limit?: number;
}

export interface Spans {
  project(ev: LedgerEventLike): void;
  query(q?: SpanQuery): { spans: Span[]; dropped: number };
  drainNew?(): Span[];
  stats?(): { dropped: number; count: number };
}

export interface CreateSpansOptions {
  versionsOf: (node: string) => { core: string; aux: string };
  keepH?: number;
  now?: () => Date;
}

function hexId(seed: string, bytes: number): string {
  return crypto.createHash("sha256").update(seed).digest("hex").slice(0, bytes * 2);
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function parseMs(ts: string): number {
  const ms = Date.parse(ts);
  return Number.isFinite(ms) ? ms : 0;
}

function addMsIso(ts: string, deltaMs: number): string {
  const ms = parseMs(ts);
  if (ms <= 0) return ts;
  return new Date(ms + Math.max(0, deltaMs)).toISOString();
}

function subMsIso(ts: string, deltaMs: number): string {
  const ms = parseMs(ts);
  if (ms <= 0) return ts;
  return new Date(Math.max(0, ms - Math.max(0, deltaMs))).toISOString();
}

function minIso(a: string, b: string): string {
  return parseMs(a) <= parseMs(b) ? a : b;
}

function maxIso(a: string, b: string): string {
  return parseMs(a) >= parseMs(b) ? a : b;
}

export function createSpans(opts: CreateSpansOptions): Spans {
  const keepH = typeof opts.keepH === "number" && opts.keepH > 0 ? opts.keepH : 24;
  const keepMs = keepH * 3_600_000;
  const nowFn = opts.now ?? (() => new Date());

  const seenEvents = new Set<string>();
  const spansById = new Map<string, Span>();
  const turnSpans = new Map<string, Span>();
  const toolSpans = new Map<string, Span>();
  const pushedIds = new Set<string>();
  let dropped = 0;

  function commonAttrs(ev: LedgerEventLike): Record<string, unknown> {
    const v = opts.versionsOf(ev.node_id) ?? { core: "", aux: "" };
    const attrs: Record<string, unknown> = {
      "trellis.node.id": ev.node_id,
      "trellis.core.version": v.core ?? "",
      "trellis.aux.version": v.aux ?? "",
      "trellis.ledger.event_id": ev.event_id,
      "trellis.ledger.seq": ev.seq,
      "trellis.semconv.version": SEMCONV_VERSION,
    };
    if (ev.agent_id) attrs["trellis.agent.id"] = ev.agent_id;
    if (ev.session_id) attrs["trellis.session.id"] = ev.session_id;
    if (ev.turn_id) attrs["trellis.turn.id"] = ev.turn_id;
    return attrs;
  }

  function traceIdFor(ev: LedgerEventLike): string {
    const seed = str(ev.session_id) ?? str(ev.turn_id) ?? ev.event_id;
    return hexId(`trace:${seed}`, 16);
  }

  function ensureTurnSpan(ev: LedgerEventLike, endOverride?: string): string | undefined {
    const turnId = str(ev.turn_id);
    if (!turnId) return undefined;
    const key = `${ev.node_id}:${turnId}`;
    const spanId = hexId(`turn:${key}`, 8);
    const evEnd = endOverride ?? ev.ts;
    let span = turnSpans.get(key);
    if (!span) {
      const attrs = commonAttrs(ev);
      attrs["gen_ai.operation.name"] = "invoke_agent";
      if (ev.agent_id) attrs["gen_ai.agent.id"] = ev.agent_id;
      span = {
        trace_id: traceIdFor(ev),
        span_id: spanId,
        name: ev.agent_id ? `invoke_agent ${ev.agent_id}` : "invoke_agent",
        start: ev.ts,
        end: evEnd,
        attributes: attrs,
      };
      turnSpans.set(key, span);
      spansById.set(span.span_id, span);
    } else {
      span.start = minIso(span.start, ev.ts);
      span.end = maxIso(span.end, evEnd);
    }
    return span.span_id;
  }

  function evictExpired(): void {
    const cutoff = nowFn().getTime() - keepMs;
    const expired: Array<{ id: string; endMs: number }> = [];
    for (const [id, span] of spansById) {
      const endMs = parseMs(span.end);
      if (endMs > 0 && endMs < cutoff) {
        expired.push({ id, endMs });
      }
    }
    expired.sort((a, b) => a.endMs - b.endMs);
    for (const item of expired) {
      const span = spansById.get(item.id);
      if (!span) continue;
      spansById.delete(item.id);
      pushedIds.delete(item.id);
      const nodeId = str(span.attributes["trellis.node.id"]) ?? "";
      const turnId = str(span.attributes["trellis.turn.id"]);
      if (span.attributes["gen_ai.operation.name"] === "invoke_agent" && turnId) {
        turnSpans.delete(`${nodeId}:${turnId}`);
      }
      const callId = str(span.attributes["gen_ai.tool.call.id"]);
      if (span.attributes["gen_ai.operation.name"] === "execute_tool" && callId) {
        toolSpans.delete(`${nodeId}:${callId}`);
      }
      dropped += 1;
    }
  }

  function project(ev: LedgerEventLike): void {
    if (!ev || !ev.event_id || !ev.node_id) return;
    if (seenEvents.has(ev.event_id)) return;
    seenEvents.add(ev.event_id);

    const payload = ev.payload ?? {};
    const traceId = traceIdFor(ev);

    if (ev.kind === "usage") {
      const parentId = ensureTurnSpan(ev);
      const attrs = commonAttrs(ev);
      attrs["gen_ai.operation.name"] = "chat";
      attrs["gen_ai.provider.name"] = str(payload.provider) ?? "";
      attrs["gen_ai.request.model"] = str(payload.model) ?? "";
      attrs["gen_ai.usage.input_tokens"] = num(payload.input) ?? 0;
      attrs["gen_ai.usage.output_tokens"] = num(payload.output) ?? 0;
      const cacheRead = num(payload.cache_read);
      if (cacheRead !== undefined) attrs["gen_ai.usage.cache_read.input_tokens"] = cacheRead;
      const cacheWrite = num(payload.cache_write);
      if (cacheWrite !== undefined) attrs["gen_ai.usage.cache_creation.input_tokens"] = cacheWrite;
      const model = str(payload.model);
      const span: Span = {
        trace_id: traceId,
        span_id: hexId(`ev:${ev.event_id}`, 8),
        ...(parentId ? { parent_span_id: parentId } : {}),
        name: model ? `chat ${model}` : "chat",
        start: ev.ts,
        end: ev.ts,
        attributes: attrs,
      };
      spansById.set(span.span_id, span);
      evictExpired();
      return;
    }

    if (ev.kind === "tool_call") {
      const parentId = ensureTurnSpan(ev);
      const callId = str(payload.tool_call_id) ?? ev.event_id;
      const toolKey = `${ev.node_id}:${callId}`;
      const toolName = str(payload.tool) ?? "";
      const existing = toolSpans.get(toolKey);
      if (existing) {
        // tool_result arrived before tool_call (gap fill / out-of-order)
        const durationMs = num(existing.attributes["trellis.tool.duration_ms"]) ?? 0;
        existing.name = toolName ? `execute_tool ${toolName}` : "execute_tool";
        existing.start = ev.ts;
        existing.end = durationMs > 0 ? addMsIso(ev.ts, durationMs) : maxIso(ev.ts, existing.end);
        if (parentId && !existing.parent_span_id) existing.parent_span_id = parentId;
        existing.attributes["gen_ai.tool.name"] = toolName;
        existing.attributes["trellis.ledger.event_id"] = ev.event_id;
        existing.attributes["trellis.ledger.seq"] = ev.seq;
      } else {
        const attrs = commonAttrs(ev);
        attrs["gen_ai.operation.name"] = "execute_tool";
        attrs["gen_ai.tool.name"] = toolName;
        attrs["gen_ai.tool.call.id"] = callId;
        const span: Span = {
          trace_id: traceId,
          span_id: hexId(`tool:${toolKey}`, 8),
          ...(parentId ? { parent_span_id: parentId } : {}),
          name: toolName ? `execute_tool ${toolName}` : "execute_tool",
          start: ev.ts,
          end: ev.ts,
          attributes: attrs,
        };
        toolSpans.set(toolKey, span);
        spansById.set(span.span_id, span);
      }
      evictExpired();
      return;
    }

    if (ev.kind === "tool_result") {
      const durationMs = num(payload.duration_ms) ?? 0;
      const ok = Boolean(payload.ok);
      const callId = str(payload.tool_call_id) ?? ev.event_id;
      const toolKey = `${ev.node_id}:${callId}`;
      const existing = toolSpans.get(toolKey);
      if (existing) {
        const endIso = durationMs > 0 ? addMsIso(existing.start, durationMs) : maxIso(existing.start, ev.ts);
        existing.end = endIso;
        existing.attributes["trellis.tool.duration_ms"] = durationMs;
        existing.attributes["trellis.tool.ok"] = ok;
        if (!ok) existing.attributes["error.type"] = "tool_error";
        ensureTurnSpan(ev, endIso);
      } else {
        const startIso = durationMs > 0 ? subMsIso(ev.ts, durationMs) : ev.ts;
        const parentId = ensureTurnSpan(ev, ev.ts);
        const attrs = commonAttrs(ev);
        attrs["gen_ai.operation.name"] = "execute_tool";
        attrs["gen_ai.tool.name"] = "";
        attrs["gen_ai.tool.call.id"] = callId;
        attrs["trellis.tool.duration_ms"] = durationMs;
        attrs["trellis.tool.ok"] = ok;
        if (!ok) attrs["error.type"] = "tool_error";
        const span: Span = {
          trace_id: traceId,
          span_id: hexId(`tool:${toolKey}`, 8),
          ...(parentId ? { parent_span_id: parentId } : {}),
          name: "execute_tool",
          start: startIso,
          end: ev.ts,
          attributes: attrs,
        };
        toolSpans.set(toolKey, span);
        spansById.set(span.span_id, span);
      }
      evictExpired();
      return;
    }

    if (ev.kind === "compaction") {
      const parentId = ensureTurnSpan(ev);
      const attrs = commonAttrs(ev);
      attrs["gen_ai.operation.name"] = "compaction";
      attrs["trellis.compaction.tokens_before"] = num(payload.tokens_before) ?? 0;
      attrs["trellis.compaction.tokens_after"] = num(payload.tokens_after) ?? 0;
      const trigger = str(payload.trigger);
      if (trigger) attrs["trellis.compaction.trigger"] = trigger;
      if (typeof payload.coverage_ok === "boolean") attrs["trellis.compaction.coverage_ok"] = payload.coverage_ok;
      const span: Span = {
        trace_id: traceId,
        span_id: hexId(`ev:${ev.event_id}`, 8),
        ...(parentId ? { parent_span_id: parentId } : {}),
        name: "compaction",
        start: ev.ts,
        end: ev.ts,
        attributes: attrs,
      };
      spansById.set(span.span_id, span);
      evictExpired();
      return;
    }

    if (ev.kind.startsWith("release.")) {
      const attrs = commonAttrs(ev);
      attrs["trellis.release.kind"] = ev.kind;
      const version = str(payload.version);
      if (version) attrs["trellis.release.version"] = version;
      const slot = str(payload.slot);
      if (slot) attrs["trellis.release.slot"] = slot;
      const fromSlot = str(payload.from_slot);
      if (fromSlot) attrs["trellis.release.from_slot"] = fromSlot;
      const toSlot = str(payload.to_slot);
      if (toSlot) attrs["trellis.release.to_slot"] = toSlot;
      const span: Span = {
        trace_id: traceId,
        span_id: hexId(`ev:${ev.event_id}`, 8),
        name: ev.kind,
        start: ev.ts,
        end: ev.ts,
        attributes: attrs,
      };
      spansById.set(span.span_id, span);
      evictExpired();
      return;
    }

    if (ev.turn_id) {
      ensureTurnSpan(ev);
      evictExpired();
    }
  }

  function sortedSpans(): Span[] {
    const all = Array.from(spansById.values());
    all.sort((a, b) => {
      const diff = parseMs(a.start) - parseMs(b.start);
      if (diff !== 0) return diff;
      const seqA = num(a.attributes["trellis.ledger.seq"]) ?? 0;
      const seqB = num(b.attributes["trellis.ledger.seq"]) ?? 0;
      if (seqA !== seqB) return seqA - seqB;
      return a.span_id.localeCompare(b.span_id);
    });
    return all;
  }

  function query(q: SpanQuery = {}): { spans: Span[]; dropped: number } {
    evictExpired();
    const sinceMs = q.since ? parseMs(q.since) : undefined;
    const untilMs = q.until ? parseMs(q.until) : undefined;
    let out = sortedSpans().filter((s) => {
      if (q.node && s.attributes["trellis.node.id"] !== q.node) return false;
      const startMs = parseMs(s.start);
      if (sinceMs !== undefined && startMs < sinceMs) return false;
      if (untilMs !== undefined && startMs > untilMs) return false;
      return true;
    });
    if (typeof q.limit === "number" && q.limit > 0 && out.length > q.limit) {
      out = out.slice(0, q.limit);
    }
    return { spans: out, dropped };
  }

  function drainNew(): Span[] {
    evictExpired();
    const fresh: Span[] = [];
    for (const s of sortedSpans()) {
      if (!pushedIds.has(s.span_id)) {
        pushedIds.add(s.span_id);
        fresh.push(s);
      }
    }
    return fresh;
  }

  function stats(): { dropped: number; count: number } {
    evictExpired();
    return { dropped, count: spansById.size };
  }

  return { project, query, drainNew, stats };
}
