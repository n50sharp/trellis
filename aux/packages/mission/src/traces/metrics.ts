// Per-node counters from the ledger (spec 013). Filled by T173.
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

/** STUB(T173) */
export function metrics(): { nodes: NodeMetrics[] } {
  throw Object.assign(new Error("E_UNAVAILABLE: metrics (T173)"), { code: "E_UNAVAILABLE" });
}
