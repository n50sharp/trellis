# Traces and Metrics

Trellis derives OpenTelemetry traces and per-node metrics on the overlord directly from the replicated ledger (`specs/013-fleet-safety-tail/spec.md` design decision 4).

## Pinned Semantic Convention

- **OpenTelemetry GenAI Semantic Conventions**: `SEMCONV_VERSION = "1.30.0"` (exported from `auxiliary/packages/mission/src/traces/spans.ts`).

## What Is Traced

- **Turn (`invoke_agent`)**: One span per `turn_id`, spanning the earliest to latest event in that turn.
- **Model call (`chat`)**: One span per `usage` event (`gen_ai.provider.name`, `gen_ai.request.model`, `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens`).
- **Tool execution (`execute_tool`)**: One span pairing `tool_call` -> `tool_result` by `tool_call_id` (`gen_ai.tool.name`, `gen_ai.tool.call.id`, `trellis.tool.duration_ms`, `trellis.tool.ok`).
- **Compaction (`compaction`)**: One span per `compaction` event (`trellis.compaction.tokens_before`, `trellis.compaction.tokens_after`, `trellis.compaction.trigger`, `trellis.compaction.coverage_ok`).
- **Release (`release.*`)**: One span per `release.staged`, `release.activated`, `release.rolled_back`, `release.quarantined`, or `release.promoted_lkg` event.
- **Retrieval**: Skipped — `schema/v1/events.json` does not define a memory recall / retrieval ledger event kind.

Every span includes:
- `trellis.node.id`
- `trellis.core.version`, `trellis.aux.version` (from `fleet.status`)
- `trellis.ledger.event_id`, `trellis.ledger.seq`
- `trace_id` derived from `session_id` (falling back to `turn_id` or `event_id`), `span_id` derived from event / turn / tool-call IDs.

## No Content in Attributes

Span attributes **never** include prompts, tool arguments, tool results, or message text. Only IDs, versions, model/provider names, token counts, tool names, durations, and boolean status flags are emitted.

## Gap Fill and Retention

Minions keep their own append-only ledger on disk as their telemetry buffer and run no exporter. When a minion reconnects after being offline, the core replicator pushes missed events in sequence order; `createSpans` places late events by their own `ts` and `turn_id` so gaps fill automatically. Pending unsynced events appear as `lag_events` (from `fleet.status` `outbox_depth`) on `GET /mission/api/metrics`.

Spans are retained in memory for `keep_h` hours (default `24`). When older spans expire, the oldest are dropped first and counted in `dropped`.

## Pointing an OTLP Collector at Trellis

1. **Push mode (`auxiliary.toml`)**:
   ```toml
   [telemetry]
   otlp_endpoint = "http://127.0.0.1:4318"
   keep_h = 24
   ```
   When `otlp_endpoint` is set, the overlord pushes new spans as OTLP/JSON (`ExportTraceServiceRequest`) to `<otlp_endpoint>/v1/traces` every 30 seconds. Leaving `otlp_endpoint = ""` disables pushing. An existing `aux.toml` is still read and is renamed to `auxiliary.toml` by Kheira.

2. **Pull / HTTP endpoints**:
   - `GET /mission/api/traces?node=&since=&until=&limit=` -> `{ spans, dropped }`
   - `GET /mission/api/traces/otlp?node=&since=` -> OTLP/JSON `ExportTraceServiceRequest`
   - `GET /mission/api/metrics` -> `{ nodes: [...] }`
