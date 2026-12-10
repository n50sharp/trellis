// `trellis spend` CLI verb (v1.1.1 D7 V7): spend report by agent, mission, or lane, plus CSV export.

import { EXIT_OK } from "./chat.ts";
import type { CliIO } from "./chat.ts";
import { UsageError, allowOnly, noExtra, pad, s, type Action, type ParsedFlags } from "./verbs.ts";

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

export interface SpendReport {
  by: "agent" | "mission" | "lane";
  days: number;
  since: string;
  rows: SpendRow[];
  totals: {
    calls: number;
    tokens_in: number;
    tokens_out: number;
    cost_usd: number;
    unpriced_calls: number;
  };
  total_text?: string;
}

export const SPEND_CSV_HEADER = "date,agent,mission,lane,calls,tokens_in,tokens_out,cost_usd,unpriced_calls";

function csvCell(v: string | number): string {
  const str = String(v);
  return /[",\n\r]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
}

export function formatSpendCsv(report: SpendReport): string {
  const lines = [SPEND_CSV_HEADER];
  for (const r of report.rows ?? []) {
    lines.push(
      [r.date, r.agent, r.mission, r.lane, r.calls, r.tokens_in, r.tokens_out, r.cost_usd, r.unpriced_calls]
        .map(csvCell)
        .join(","),
    );
  }
  return lines.join("\n") + "\n";
}

function formatTotal(costUsd: number, unpricedCalls: number): string {
  const base = `$${costUsd.toFixed(4)}`;
  return unpricedCalls > 0 ? `${base} + ${unpricedCalls} unpriced calls` : base;
}

export function formatSpendTable(report: SpendReport): string {
  const rows = report.rows ?? [];
  if (rows.length === 0) {
    return `no spend recorded in the last ${report.days} days\n`;
  }
  const keyCol = report.by === "mission" ? "MISSION" : report.by === "lane" ? "LANE" : "AGENT";
  const table = pad([
    ["DATE", keyCol, "CALLS", "IN", "OUT", "COST", "UNPRICED"],
    ...rows.map((r) => [
      s(r.date),
      s(report.by === "mission" ? r.mission : report.by === "lane" ? r.lane : r.agent),
      s(r.calls),
      s(r.tokens_in),
      s(r.tokens_out),
      `$${Number(r.cost_usd ?? 0).toFixed(4)}`,
      s(r.unpriced_calls),
    ]),
  ]);
  const totalText =
    report.total_text ?? formatTotal(Number(report.totals?.cost_usd ?? 0), Number(report.totals?.unpriced_calls ?? 0));
  return `${table}\ntotal: ${totalText}\n`;
}

export function planSpend(
  positionals: string[],
  values: ParsedFlags & { by?: string; days?: string; csv?: boolean },
  io: CliIO,
): Action {
  allowOnly(values, ["by", "days", "csv"], "spend");
  noExtra(positionals, 1);

  const by = values.by ?? "agent";
  if (by !== "agent" && by !== "mission" && by !== "lane") {
    throw new UsageError(`--by must be "agent", "mission", or "lane", got ${JSON.stringify(by)}`);
  }

  let days = 14;
  if (values.days !== undefined) {
    const n = Number(values.days);
    if (!Number.isInteger(n) || n <= 0) {
      throw new UsageError("--days must be a positive integer");
    }
    days = n;
  }

  const csv = values.csv === true;
  return async (peer) => {
    const res = await peer.call<SpendReport>("spend.report", { by, days });
    if (io.json) {
      io.stdout.write(JSON.stringify(res) + "\n");
    } else if (csv) {
      io.stdout.write(formatSpendCsv(res));
    } else {
      io.stdout.write(formatSpendTable(res));
    }
    return EXIT_OK;
  };
}
