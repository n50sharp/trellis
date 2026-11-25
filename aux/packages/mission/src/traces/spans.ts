// Spans from the replicated ledger (spec 013). Filled by T173.
export interface Span {
  trace_id: string;
  span_id: string;
  parent_span_id?: string;
  name: string;
  start: string;
  end: string;
  attributes: Record<string, unknown>;
}

export interface Spans {
  query(q: { node?: string; since?: string; until?: string; limit?: number }): { spans: Span[]; dropped: number };
}

/** STUB(T173) */
export function createSpans(_opts: { versionsOf: (node: string) => { core: string; aux: string }; keepH: number; now: () => Date }): Spans {
  throw Object.assign(new Error("E_UNAVAILABLE: createSpans (T173)"), { code: "E_UNAVAILABLE" });
}
