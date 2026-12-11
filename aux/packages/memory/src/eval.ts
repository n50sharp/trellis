// M6 memory evaluation runner and diagnostics.
// Specification references:
// - docs/78-v110-design.md section 1 (M6 Memory test set), section 2 (C2), section 6.6
// Reuse:
// - mnemosyne core/recall_diagnostics.py (RecallDiagnostics: per-tier hit counts and empty-call tracking)
// - mnemosyne core/recall_provenance.py (append_recall_provenance: query -> returned ids provenance records)
// - aux/packages/memory/src/bench.test.ts (Projector + NodeDb fixture loading pattern)

import { appendFile, readFile, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { LedgerEvent } from "@trellis/aux-sdk";
import type { NodeDb } from "./db.ts";
import { Projector } from "./projection.ts";
import { BuiltinProvider, ProviderRegistry } from "./providers.ts";
import type { RecallHit } from "./recall.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_EVALSET_DIR = join(HERE, "evalset");
export const FIXTURE_NOW = Date.parse("2026-11-22T12:00:00.000Z");

export interface EvalCase {
  id: string;
  ability: string;
  ask: string;
  agent_id?: string;
  agents?: string[];
  prev_turn?: string;
  expect_refs: string[];
  expect_absent_refs: string[];
  unanswerable?: boolean;
}

export interface EvalOptions {
  mode?: "keyword" | "minilm";
  k?: number;
  max_tokens?: number;
  now?: number;
  provenancePath?: string;
  modelDir?: string;
}

export interface RecallProvenanceRecord {
  ts: string;
  case_id: string;
  ability: string;
  agent_id: string;
  query: string;
  top_k: number;
  results: Array<{ ref: string; source: string; score: number }>;
}

export interface EvalCaseResult {
  id: string;
  ability: string;
  hit_at_5: boolean;
  rr: number;
  stale_first: boolean;
  abstained: boolean;
  injected_tokens: number;
  latency_ms: number;
  returned_refs: string[];
}

export interface AbilitySummary {
  count: number;
  recall_at5: number;
  mrr: number;
}

export interface EvalReport {
  mode: "keyword" | "minilm";
  total_cases: number;
  recall_at5: number;
  mrr: number;
  stale_first: number;
  abstain: number;
  injected_tokens: number;
  injected_tokens_p95: number;
  p95_ms: number;
  by_ability: Record<string, AbilitySummary>;
  tier_hits: Record<string, number>;
  provenance: RecallProvenanceRecord[];
  cases: EvalCaseResult[];
}

export interface FloorsConfig {
  baseline_commit?: string;
  eval?: {
    recall_at5?: number;
    mrr?: number;
    stale_first_max?: number;
    abstain?: number;
    injected_tokens_max?: number;
    p95_ms_max?: number;
  };
  reply_bench?: {
    reply_pre_p50_ms_max?: number;
    reply_pre_p95_ms_max?: number;
    reply_total_p95_ms_max?: number;
    turn_cpu_ms_max?: number;
  };
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * p));
  return sorted[idx]!;
}

/** Load LedgerEvents from fixture.jsonl in the evalset directory. */
export async function loadFixtureEvents(jsonlPath = join(DEFAULT_EVALSET_DIR, "fixture.jsonl")): Promise<LedgerEvent[]> {
  const raw = await readFile(jsonlPath, "utf8");
  const events: LedgerEvent[] = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    events.push(JSON.parse(trimmed) as LedgerEvent);
  }
  return events;
}

export interface LoadEvalCasesOptions {
  evalsetDir?: string;
  /** M10: load only this cases file (e.g. "cases-m10.json"). */
  only?: string;
  /** M10: include cases-m10.json in the full list (left out by default so M6 stays 50 cases). */
  includeM10?: boolean;
}

/** Load cases-*.json files from the evalset directory (excludes cases-m10.json unless asked). */
export async function loadEvalCases(dirOrOpts: string | LoadEvalCasesOptions = DEFAULT_EVALSET_DIR): Promise<EvalCase[]> {
  const opts = typeof dirOrOpts === "string" ? { evalsetDir: dirOrOpts } : dirOrOpts;
  const evalsetDir = opts.evalsetDir ?? DEFAULT_EVALSET_DIR;
  const entries = (await readdir(evalsetDir))
    .filter((f) => {
      if (opts.only !== undefined) return f === opts.only;
      return f.startsWith("cases-") && f.endsWith(".json") && (opts.includeM10 === true || f !== "cases-m10.json");
    })
    .sort();
  const all: EvalCase[] = [];
  for (const file of entries) {
    const raw = await readFile(join(evalsetDir, file), "utf8");
    const parsed = JSON.parse(raw) as EvalCase[];
    all.push(...parsed);
  }
  return all;
}

/** Load floors.json if present; returns null when not yet written. */
export async function loadFloors(floorsPath = join(DEFAULT_EVALSET_DIR, "floors.json")): Promise<FloorsConfig | null> {
  try {
    const raw = await readFile(floorsPath, "utf8");
    return JSON.parse(raw) as FloorsConfig;
  } catch {
    return null;
  }
}

/** Project fixture events into NodeDb through the real Projector. */
export async function projectFixture(db: NodeDb, events: LedgerEvent[]): Promise<number> {
  let offset = 0;
  const projector = new Projector({
    db,
    batch: 500,
    read: async (_fromSeq, limit) => {
      const slice = events.slice(offset, offset + limit);
      offset += slice.length;
      return { events: slice };
    },
  });
  const res = await projector.sync();
  return res.applied;
}

/**
 * Run M6 evaluation cases against NodeDb using BuiltinProvider + ProviderRegistry
 * (matching the bus memory.recall path).
 */
export async function runEval(db: NodeDb, cases: EvalCase[], opts: EvalOptions = {}): Promise<EvalReport> {
  const mode = opts.mode ?? "keyword";
  const k = opts.k ?? 5;
  const maxTokens = opts.max_tokens ?? 3000;
  const now = opts.now ?? FIXTURE_NOW;

  const registry = new ProviderRegistry();
  registry.register(
    new BuiltinProvider({
      db,
      append: async () => [],
      now: () => now,
    }),
  );

  // Per-tier diagnostics counters (adapted from mnemosyne RecallDiagnostics)
  const tierHits: Record<string, number> = { item: 0, capsule: 0, event: 0, skill: 0, empty: 0 };
  const provenance: RecallProvenanceRecord[] = [];
  const results: EvalCaseResult[] = [];
  const allLatencies: number[] = [];
  const allTokens: number[] = [];

  for (const c of cases) {
    const agents = c.agents && c.agents.length > 0 ? c.agents : [c.agent_id ?? "overlord"];
    const agentHits: RecallHit[][] = [];
    let caseLatency = 0;

    for (const agent of agents) {
      const t0 = performance.now();
      const hits = await registry.recall(
        { text: c.ask, k, max_tokens: maxTokens, now },
        { agent_id: agent },
      );
      const dt = performance.now() - t0;
      caseLatency += dt;
      allLatencies.push(dt);
      agentHits.push(hits);

      if (hits.length === 0) {
        tierHits.empty = (tierHits.empty ?? 0) + 1;
      } else {
        for (const h of hits) {
          tierHits[h.source] = (tierHits[h.source] ?? 0) + 1;
        }
      }

      const rec: RecallProvenanceRecord = {
        ts: new Date(now).toISOString(),
        case_id: c.id,
        ability: c.ability,
        agent_id: agent,
        query: c.ask.slice(0, 200),
        top_k: k,
        results: hits.slice(0, 20).map((h) => ({ ref: h.ref, source: h.source, score: h.score })),
      };
      provenance.push(rec);
      if (opts.provenancePath) {
        await appendFile(opts.provenancePath, JSON.stringify(rec) + "\n", "utf8");
      }
    }

    const firstHits = agentHits[0] ?? [];
    const tokens = firstHits.reduce((s, h) => s + h.tokens, 0);
    allTokens.push(tokens);

    const returnedRefs = firstHits.map((h) => h.ref);
    const isUnanswerable = c.unanswerable === true || (c.expect_refs.length === 0 && !c.expect_absent_refs.length);

    let hitAt5 = false;
    let rr = 0;
    if (!isUnanswerable && c.expect_refs.length > 0) {
      // For multi-agent cases (owner_profile), every agent must return at least one expected ref in top-5.
      hitAt5 = agentHits.every((hits) =>
        hits.slice(0, 5).some((h) => c.expect_refs.includes(h.ref)),
      );
      const rrs = agentHits.map((hits) => {
        const idx = hits.findIndex((h) => c.expect_refs.includes(h.ref));
        return idx >= 0 ? 1 / (idx + 1) : 0;
      });
      rr = rrs.reduce((a, b) => a + b, 0) / rrs.length;
    }

    // Stale-first: an expect_absent_ref appears before the first expect_ref (or appears when expect_ref is missing).
    let staleFirst = false;
    if (c.expect_absent_refs.length > 0) {
      const absentIdx = firstHits.findIndex((h) => c.expect_absent_refs.includes(h.ref));
      if (absentIdx >= 0) {
        if (c.expect_refs.length === 0) {
          staleFirst = true;
        } else {
          const expectIdx = firstHits.findIndex((h) => c.expect_refs.includes(h.ref));
          if (expectIdx < 0 || absentIdx < expectIdx) {
            staleFirst = true;
          }
        }
      }
    }

    // Abstain: for unanswerable cases, no hits returned (or no forbidden refs).
    const abstained = isUnanswerable
      ? agentHits.every((hits) => hits.length === 0)
      : false;

    results.push({
      id: c.id,
      ability: c.ability,
      hit_at_5: hitAt5,
      rr,
      stale_first: staleFirst,
      abstained,
      injected_tokens: tokens,
      latency_ms: caseLatency,
      returned_refs: returnedRefs,
    });
  }

  const answerable = results.filter((r) => {
    const c = cases.find((x) => x.id === r.id)!;
    return c.unanswerable !== true && c.expect_refs.length > 0;
  });
  const unanswerable = results.filter((r) => {
    const c = cases.find((x) => x.id === r.id)!;
    return c.unanswerable === true || (c.expect_refs.length === 0 && c.expect_absent_refs.length === 0);
  });
  const staleEligible = results.filter((r) => {
    const c = cases.find((x) => x.id === r.id)!;
    return c.expect_absent_refs.length > 0;
  });

  const recallAt5 = answerable.length > 0 ? answerable.filter((r) => r.hit_at_5).length / answerable.length : 1;
  const mrr = answerable.length > 0 ? answerable.reduce((s, r) => s + r.rr, 0) / answerable.length : 1;
  const staleFirstRate = staleEligible.length > 0 ? staleEligible.filter((r) => r.stale_first).length / staleEligible.length : 0;
  const abstainRate = unanswerable.length > 0 ? unanswerable.filter((r) => r.abstained).length / unanswerable.length : 1;
  const avgTokens = allTokens.length > 0 ? allTokens.reduce((a, b) => a + b, 0) / allTokens.length : 0;

  const byAbility: Record<string, AbilitySummary> = {};
  for (const r of results) {
    const grp = byAbility[r.ability] ?? { count: 0, recall_at5: 0, mrr: 0 };
    grp.count += 1;
    grp.recall_at5 += r.hit_at_5 ? 1 : 0;
    grp.mrr += r.rr;
    byAbility[r.ability] = grp;
  }
  for (const [kAbility, grp] of Object.entries(byAbility)) {
    const abilityCases = results.filter((r) => r.ability === kAbility);
    const ansCount = abilityCases.filter((r) => {
      const c = cases.find((x) => x.id === r.id)!;
      return c.unanswerable !== true && c.expect_refs.length > 0;
    }).length;
    if (ansCount > 0) {
      grp.recall_at5 = grp.recall_at5 / ansCount;
      grp.mrr = grp.mrr / ansCount;
    } else {
      grp.recall_at5 = 0;
      grp.mrr = 0;
    }
  }

  return {
    mode,
    total_cases: cases.length,
    recall_at5: recallAt5,
    mrr,
    stale_first: staleFirstRate,
    abstain: abstainRate,
    injected_tokens: Math.round(avgTokens),
    injected_tokens_p95: Math.round(percentile(allTokens, 0.95)),
    p95_ms: Number(percentile(allLatencies, 0.95).toFixed(2)),
    by_ability: byAbility,
    tier_hits: tierHits,
    provenance,
    cases: results,
  };
}

/** Format the MEMEVAL summary line consumed by C11 report and CI logs. */
export function formatMemEvalLine(report: EvalReport, modeTag?: string): string {
  const tag = modeTag ? ` mode=${modeTag}` : "";
  return (
    `MEMEVAL${tag} recall_at5=${report.recall_at5.toFixed(3)} mrr=${report.mrr.toFixed(3)} ` +
    `stale_first=${report.stale_first.toFixed(3)} abstain=${report.abstain.toFixed(3)} ` +
    `injected_tokens=${report.injected_tokens} p95_ms=${report.p95_ms.toFixed(2)}`
  );
}
