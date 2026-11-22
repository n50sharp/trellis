// Loop guard (story E04-S04, docs/spec/01-prd.md; card T025 item 4).
// Per session: the same tool with byte-identical canonical arguments `limit` times in a row (default 3) refuses
// that call and every further identical one, with a `guard_notice` payload {kind: "loop", detail}
// (schema/v1/events.json). Any different call resets the streak.

export interface GuardNotice {
  /** schema/v1/events.json guard_notice kinds; the loop guard itself only emits "loop". */
  kind: "loop" | "cap" | "budget" | "denial_breaker" | "unavailable";
  detail: string;
}

export type GuardVerdict = { refuse: false; count: number } | { refuse: true; count: number; notice: GuardNotice };

export class LoopGuard {
  private lastKey: string | undefined;
  private count = 0;
  readonly limit: number;

  constructor(limit = 3) {
    if (!Number.isInteger(limit) || limit < 2) throw new Error("loop guard limit must be an integer >= 2");
    this.limit = limit;
  }

  check(tool: string, args: unknown): GuardVerdict {
    const key = `${tool}\u0000${canonicalJson(args)}`;
    if (key === this.lastKey) this.count++;
    else {
      this.lastKey = key;
      this.count = 1;
    }
    if (this.count >= this.limit) {
      return {
        refuse: true,
        count: this.count,
        notice: { kind: "loop", detail: `${tool} called ${this.count} times in a row with identical arguments; call refused` },
      };
    }
    return { refuse: false, count: this.count };
  }

  reset(): void {
    this.lastKey = undefined;
    this.count = 0;
  }
}

/** JSON with object keys sorted at every level; `undefined` members are dropped as JSON does. */
export function canonicalJson(v: unknown): string {
  return JSON.stringify(sortKeys(v)) ?? "null";
}

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object" && (v as object).constructor === Object) {
    const o = v as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(o).sort()) out[k] = sortKeys(o[k]);
    return out;
  }
  return v;
}
