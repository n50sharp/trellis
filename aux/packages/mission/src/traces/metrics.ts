// Per-node counters from the ledger (specs/013-fleet-safety-tail/spec.md scenario 3, tasks.md HTTP shapes).
import type { Spans } from "./spans.ts";

export interface NodeMetrics {
  node: string;
  core_version: string;
  aux_version: string;
  turns: number;
  model_calls: number;
  input_tokens: number;
  output_tokens: number;
  tool_calls: number;
  tool_errors: number;
  compactions: number;
  p50_tool_ms: number;
  lag_events: number;
  dropped: number;
}

export interface MetricsOptions {
  spans?: Spans;
  fleetStatus?: unknown;
  versionsOf?: (node: string) => { core: string; aux: string };
}

type RawRecord = Record<string, unknown>;

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function p50(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid]!;
  return (sorted[mid - 1]! + sorted[mid]!) / 2;
}

interface NodeAccum {
  core_version: string;
  aux_version: string;
  turns: number;
  model_calls: number;
  input_tokens: number;
  output_tokens: number;
  tool_calls: number;
  tool_errors: number;
  compactions: number;
  tool_durations: number[];
  lag_events: number;
}

export function metrics(opts: MetricsOptions = {}): { nodes: NodeMetrics[] } {
  const byNode = new Map<string, NodeAccum>();

  const ensure = (node: string): NodeAccum => {
    let acc = byNode.get(node);
    if (!acc) {
      const v = opts.versionsOf?.(node);
      acc = {
        core_version: v?.core ?? "",
        aux_version: v?.aux ?? "",
        turns: 0,
        model_calls: 0,
        input_tokens: 0,
        output_tokens: 0,
        tool_calls: 0,
        tool_errors: 0,
        compactions: 0,
        tool_durations: [],
        lag_events: 0,
      };
      byNode.set(node, acc);
    }
    return acc;
  };

  if (opts.fleetStatus && typeof opts.fleetStatus === "object") {
    const s = opts.fleetStatus as RawRecord;
    const healthById = new Map<string, RawRecord>();
    if (Array.isArray(s.health)) {
      for (const h of s.health) {
        if (h && typeof h === "object") {
          const hr = h as RawRecord;
          const id = str(hr.node_id);
          if (id) healthById.set(id, hr);
        }
      }
    }
    const overlordId = str(s.node_id);
    if (overlordId) {
      const acc = ensure(overlordId);
      const info = (s.info && typeof s.info === "object" ? s.info : undefined) as RawRecord | undefined;
      acc.core_version = str(s.core_version) ?? str(info?.core_version) ?? acc.core_version;
      acc.aux_version = str(s.aux_version) ?? str(info?.aux_version) ?? acc.aux_version;
      acc.lag_events = num(s.outbox_depth) ?? 0;
    }
    if (Array.isArray(s.nodes)) {
      for (const rawNode of s.nodes) {
        if (!rawNode || typeof rawNode !== "object") continue;
        const n = rawNode as RawRecord;
        const id = str(n.node_id);
        if (!id) continue;
        const h = healthById.get(id);
        const info = (h?.info && typeof h.info === "object" ? h.info : undefined) as RawRecord | undefined;
        const acc = ensure(id);
        acc.core_version = str(info?.core_version) ?? str(n.core_version) ?? acc.core_version;
        acc.aux_version = str(info?.aux_version) ?? str(n.aux_version) ?? acc.aux_version;
        acc.lag_events = num(n.outbox_depth) ?? num(info?.outbox_depth) ?? acc.lag_events;
      }
    }
  }

  let dropped = 0;
  if (opts.spans) {
    const res = opts.spans.query({});
    dropped = res.dropped;
    for (const span of res.spans) {
      const attrs = span.attributes;
      const node = str(attrs["trellis.node.id"]);
      if (!node) continue;
      const acc = ensure(node);
      if (!acc.core_version) acc.core_version = str(attrs["trellis.core.version"]) ?? "";
      if (!acc.aux_version) acc.aux_version = str(attrs["trellis.aux.version"]) ?? "";

      const op = attrs["gen_ai.operation.name"];
      if (op === "invoke_agent") {
        acc.turns += 1;
      } else if (op === "chat") {
        acc.model_calls += 1;
        acc.input_tokens += num(attrs["gen_ai.usage.input_tokens"]) ?? 0;
        acc.output_tokens += num(attrs["gen_ai.usage.output_tokens"]) ?? 0;
      } else if (op === "execute_tool") {
        acc.tool_calls += 1;
        if (attrs["trellis.tool.ok"] === false) {
          acc.tool_errors += 1;
        }
        const dur = num(attrs["trellis.tool.duration_ms"]);
        if (dur !== undefined) acc.tool_durations.push(dur);
      } else if (op === "compaction") {
        acc.compactions += 1;
      }
    }
  }

  const nodes: NodeMetrics[] = Array.from(byNode.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([node, acc]) => ({
      node,
      core_version: acc.core_version,
      aux_version: acc.aux_version,
      turns: acc.turns,
      model_calls: acc.model_calls,
      input_tokens: acc.input_tokens,
      output_tokens: acc.output_tokens,
      tool_calls: acc.tool_calls,
      tool_errors: acc.tool_errors,
      compactions: acc.compactions,
      p50_tool_ms: p50(acc.tool_durations),
      lag_events: acc.lag_events,
      dropped,
    }));

  return { nodes };
}
