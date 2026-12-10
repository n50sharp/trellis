// v1.1.1 D7 V7 spend report per day by agent, mission and lane, plus CSV export.
// Reuse: VAOS /home/ngom/mission-control/vaos_cost.py (row_cost, aggregate, export_csv) -> rowCost, aggregateSpend, exportSpendCsv.

import fs from "node:fs";
import path from "node:path";
import { CoreError, type CoreClient, type LedgerEvent } from "@trellis/aux-sdk";
import { openNodeDb } from "@trellis/memory";
import { NODE_DB } from "./memory.ts";

export type SpendBy = "agent" | "mission" | "lane";

export interface SpendRow {
  date: string;
  agent: string;
  mission: string;
  lane: string;
  calls: number;
  tokens_in: number;
  tokens_out: number;
  cost_usd: number;
  unpriced_calls: number;
}

export interface SpendTotals {
  calls: number;
  tokens_in: number;
  tokens_out: number;
  cost_usd: number;
  unpriced_calls: number;
}

export interface SpendReport {
  by: SpendBy;
  days: number;
  since: string;
  rows: SpendRow[];
  totals: SpendTotals;
  total_text: string;
}

export interface OutcomeSpendRow {
  turn_id: string;
  mission_id: string | null;
  agent_id: string | null;
  tokens_in: number;
  tokens_out: number;
  cost_usd: number;
  ts: string;
}

export const SPEND_CSV_HEADER = "date,agent,mission,lane,calls,tokens_in,tokens_out,cost_usd,unpriced_calls";
const DEFAULT_DAYS = 14;
const LEDGER_PAGE = 500;

export function formatCostTotal(costUsd: number, unpricedCalls: number): string {
  const base = `$${costUsd.toFixed(4)}`;
  return unpricedCalls > 0 ? `${base} + ${unpricedCalls} unpriced calls` : base;
}

export function rowCost(payload: Record<string, unknown>): { cost_usd: number; priced: boolean } {
  if (payload.unpriced === true || typeof payload.cost !== "number" || !Number.isFinite(payload.cost)) {
    return { cost_usd: 0, priced: false };
  }
  return { cost_usd: payload.cost, priced: true };
}

function sinceDate(days: number, nowMs: number): string {
  const d = new Date(nowMs);
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() - (days - 1));
  return d.toISOString().slice(0, 10);
}

function dayOf(ts: string): string {
  return typeof ts === "string" && ts.length >= 10 ? ts.slice(0, 10) : "";
}

function roundUsd(v: number): number {
  return Math.round(v * 1_000_000) / 1_000_000;
}

function nonNegInt(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.trunc(v) : 0;
}

export function aggregateSpend(
  events: readonly LedgerEvent[],
  outcomes: readonly OutcomeSpendRow[],
  opts: { by?: SpendBy; days?: number; now?: () => number } = {},
): SpendReport {
  const by: SpendBy = opts.by ?? "agent";
  const days = opts.days ?? DEFAULT_DAYS;
  const since = sinceDate(days, opts.now ? opts.now() : Date.now());

  const buckets = new Map<string, SpendRow>();
  const bucketFor = (date: string, key: string): SpendRow => {
    const id = `${date}|${key}`;
    let row = buckets.get(id);
    if (!row) {
      row = {
        date,
        agent: by === "agent" ? key : "",
        mission: by === "mission" ? key : "",
        lane: by === "lane" ? key : "",
        calls: 0,
        tokens_in: 0,
        tokens_out: 0,
        cost_usd: 0,
        unpriced_calls: 0,
      };
      buckets.set(id, row);
    }
    return row;
  };

  if (by === "mission") {
    const turnToMission = new Map<string, string>();
    for (const o of outcomes) {
      const date = dayOf(o.ts);
      const mission = o.mission_id && o.mission_id.trim() ? o.mission_id : "unattributed";
      if (o.turn_id) turnToMission.set(o.turn_id, mission);
      if (!date || date < since) continue;
      const b = bucketFor(date, mission);
      b.calls += 1;
      b.tokens_in += nonNegInt(o.tokens_in);
      b.tokens_out += nonNegInt(o.tokens_out);
      b.cost_usd += typeof o.cost_usd === "number" && Number.isFinite(o.cost_usd) ? o.cost_usd : 0;
    }
    for (const ev of events) {
      if (ev.kind !== "usage") continue;
      const date = dayOf(ev.ts);
      if (!date || date < since) continue;
      const payload = (ev.payload ?? {}) as Record<string, unknown>;
      const rc = rowCost(payload);
      if (!rc.priced && ev.turn_id && turnToMission.has(ev.turn_id)) {
        bucketFor(date, turnToMission.get(ev.turn_id)!).unpriced_calls += 1;
      }
    }
  } else {
    // Background jobs emit per-call `usage` events (with `job_id`) and a summary `bg_job_run` event on completion.
    // Prefer `usage` events (which carry tokens, lane, and unpriced flags) and skip `bg_job_run` when its `job_id` is already represented.
    const usageJobIds = new Set<string>();
    for (const ev of events) {
      if (ev.kind !== "usage") continue;
      const date = dayOf(ev.ts);
      if (!date || date < since) continue;
      const payload = (ev.payload ?? {}) as Record<string, unknown>;
      const jobId = typeof payload.job_id === "string" ? payload.job_id.trim() : "";
      if (jobId) usageJobIds.add(jobId);
    }
    for (const ev of events) {
      const date = dayOf(ev.ts);
      if (!date || date < since) continue;
      const payload = (ev.payload ?? {}) as Record<string, unknown>;
      if (ev.kind === "usage") {
        const key =
          by === "agent"
            ? (ev.agent_id && ev.agent_id.trim() ? ev.agent_id : "unknown")
            : (typeof payload.lane === "string" && payload.lane.trim() ? payload.lane : "main");
        const b = bucketFor(date, key);
        b.calls += 1;
        b.tokens_in += nonNegInt(payload.input);
        b.tokens_out += nonNegInt(payload.output);
        const rc = rowCost(payload);
        if (rc.priced) b.cost_usd += rc.cost_usd;
        else b.unpriced_calls += 1;
      } else if (ev.kind === "bg_job_run" && typeof payload.cost_usd === "number" && Number.isFinite(payload.cost_usd)) {
        const jobId = typeof payload.job_id === "string" ? payload.job_id.trim() : "";
        if (jobId && usageJobIds.has(jobId)) continue;
        const key = by === "agent" ? (ev.agent_id && ev.agent_id.trim() ? ev.agent_id : "background") : "curation";
        const b = bucketFor(date, key);
        const calls = typeof payload.model_calls === "number" && payload.model_calls > 0 ? Math.trunc(payload.model_calls) : 1;
        b.calls += calls;
        b.cost_usd += payload.cost_usd;
      }
    }
  }

  const rows = [...buckets.values()].map((r) => ({ ...r, cost_usd: roundUsd(r.cost_usd) }));
  rows.sort((a, b) => {
    if (a.date !== b.date) return b.date.localeCompare(a.date);
    if (a.cost_usd !== b.cost_usd) return b.cost_usd - a.cost_usd;
    const ka = a.agent || a.mission || a.lane;
    const kb = b.agent || b.mission || b.lane;
    return ka.localeCompare(kb);
  });

  const totals: SpendTotals = { calls: 0, tokens_in: 0, tokens_out: 0, cost_usd: 0, unpriced_calls: 0 };
  for (const r of rows) {
    totals.calls += r.calls;
    totals.tokens_in += r.tokens_in;
    totals.tokens_out += r.tokens_out;
    totals.cost_usd += r.cost_usd;
    totals.unpriced_calls += r.unpriced_calls;
  }
  totals.cost_usd = roundUsd(totals.cost_usd);

  return {
    by,
    days,
    since,
    rows,
    totals,
    total_text: formatCostTotal(totals.cost_usd, totals.unpriced_calls),
  };
}

function csvCell(v: string | number): string {
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function exportSpendCsv(report: SpendReport): string {
  const lines = [SPEND_CSV_HEADER];
  for (const r of report.rows) {
    lines.push(
      [r.date, r.agent, r.mission, r.lane, r.calls, r.tokens_in, r.tokens_out, r.cost_usd, r.unpriced_calls]
        .map(csvCell)
        .join(","),
    );
  }
  return lines.join("\n") + "\n";
}

async function readUsageEvents(core: CoreClient | null): Promise<LedgerEvent[]> {
  if (!core) return [];
  const out: LedgerEvent[] = [];
  let fromSeq = 1;
  for (;;) {
    const res = await core.ledgerRead({ from_seq: fromSeq, limit: LEDGER_PAGE, filter: { kinds: ["usage", "bg_job_run"] } });
    const batch = res?.events ?? [];
    if (batch.length === 0) break;
    out.push(...batch);
    const lastSeq = batch[batch.length - 1]!.seq;
    if (lastSeq < fromSeq || batch.length < LEDGER_PAGE) break;
    fromSeq = lastSeq + 1;
  }
  return out;
}

function readOutcomeRows(stateDir: string | undefined, since: string): OutcomeSpendRow[] {
  if (!stateDir) return [];
  const dbPath = path.join(stateDir, NODE_DB);
  if (!fs.existsSync(dbPath)) return [];
  const db = openNodeDb(dbPath, { vectors: false });
  try {
    return db
      .stmt("SELECT turn_id, mission_id, agent_id, tokens_in, tokens_out, cost_usd, ts FROM outcomes WHERE ts >= ?")
      .all(since) as unknown as OutcomeSpendRow[];
  } finally {
    db.close();
  }
}

export async function readSpendReport(opts: {
  core: CoreClient | null;
  stateDir?: string;
  by?: SpendBy;
  days?: number;
  now?: () => number;
}): Promise<SpendReport> {
  const by = opts.by ?? "agent";
  const days = opts.days ?? DEFAULT_DAYS;
  const since = sinceDate(days, opts.now ? opts.now() : Date.now());
  const events = await readUsageEvents(opts.core);
  const outcomes = by === "mission" ? readOutcomeRows(opts.stateDir, since) : [];
  return aggregateSpend(events, outcomes, { by, days, now: opts.now });
}

export function parseSpendParams(raw: unknown): { by: SpendBy; days: number } {
  const p = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const byRaw = p.by ?? "agent";
  if (byRaw !== "agent" && byRaw !== "mission" && byRaw !== "lane") {
    throw new CoreError({ code: "E_BAD_REQUEST", message: `by must be "agent", "mission", or "lane", got ${JSON.stringify(byRaw)}` });
  }
  const daysRaw = p.days ?? DEFAULT_DAYS;
  if (typeof daysRaw !== "number" || !Number.isInteger(daysRaw) || daysRaw <= 0) {
    throw new CoreError({ code: "E_BAD_REQUEST", message: `days must be a positive integer, got ${JSON.stringify(daysRaw)}` });
  }
  return { by: byRaw, days: daysRaw };
}

export function spendReportHandler(opts: { core: CoreClient | null; stateDir?: string; now?: () => number }) {
  return async (params: unknown): Promise<SpendReport> => {
    const { by, days } = parseSpendParams(params);
    return readSpendReport({ core: opts.core, stateDir: opts.stateDir, by, days, now: opts.now });
  };
}
