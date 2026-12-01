// R76 (v0.11.2) fast-decision report (docs/fast-decisions.md): summarizes watch-job check cost (agent turn vs fast check),
// fast_decision counts/latency/cost, shadow agreement per skill and per jev model version, and PASS/FAIL for switching on.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FAST_ON_MIN_AGREEMENT, FAST_ON_MIN_CASES, agreementGate } from "./api.ts";

export interface CheckCostStats {
  count: number;
  avgSeconds: number;
  avgTokens: number;
}

export interface AgreementStats {
  cases: number;
  agrees: number;
}

export interface FastReport {
  agentChecks: CheckCostStats;
  fastChecks: CheckCostStats;
  totalFastDecisions: number;
  countsByUseOutcome: Record<string, number>;
  avgLatencyMs: number;
  p95LatencyMs: number;
  totalCostUsd: number;
  agreementBySkill: Record<string, AgreementStats>;
  agreementByModel: Record<string, AgreementStats>;
  switchGate: { pass: boolean; model: string; why: string };
}

interface ParsedRow {
  tsMs: number | null;
  kind: string;
  sessionId: string;
  turnId: string;
  payload: Record<string, unknown>;
}

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

function parsePayload(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw === "string" && raw.startsWith("{")) {
    try {
      const v = JSON.parse(raw) as unknown;
      if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
    } catch { /* ignore malformed payload */ }
  }
  return {};
}

function parseRows(jsonl: string): ParsedRow[] {
  const rows: ParsedRow[] = [];
  for (const rawLine of jsonl.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    let obj: unknown;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) continue;
    const rec = obj as Record<string, unknown>;
    const kind = str(rec.kind);
    if (!kind) continue;
    const tsRaw = str(rec.ts);
    const parsedTs = tsRaw ? Date.parse(tsRaw) : Number.NaN;
    rows.push({
      tsMs: Number.isFinite(parsedTs) ? parsedTs : null,
      kind,
      sessionId: str(rec.session_id),
      turnId: str(rec.turn_id),
      payload: parsePayload(rec.payload),
    });
  }
  return rows;
}

function p95(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(0.95 * sorted.length) - 1));
  return sorted[idx]!;
}

function bumpAgreement(map: Record<string, AgreementStats>, key: string, agree: boolean): void {
  const bucket = (map[key] ??= { cases: 0, agrees: 0 });
  bucket.cases += 1;
  if (agree) bucket.agrees += 1;
}

export function summarizeFastReport(jsonl: string): FastReport {
  const rows = parseRows(jsonl);

  // Watch-job agent turns: session_id starts with "work:"
  interface UnkeyedTurn {
    startTs: number | null;
    lastUsageTs: number | null;
    tokens: number;
    explicitMs: number | null;
    hasUsage: boolean;
  }
  const activeUnkeyed = new Map<string, UnkeyedTurn>();
  const completedUnkeyed: UnkeyedTurn[] = [];
  const flushUnkeyed = (sessionId: string): void => {
    const prev = activeUnkeyed.get(sessionId);
    if (prev && prev.hasUsage) completedUnkeyed.push(prev);
    activeUnkeyed.delete(sessionId);
  };
  const turnAgg = new Map<string, { tokens: number; minTs: number | null; maxTs: number | null; explicitMs: number | null }>();

  // Fast checks (use === "monitor", outcome !== "fell_back")
  let fastCheckCount = 0;
  let fastCheckMsSum = 0;
  let fastCheckTokensSum = 0;

  // All fast_decision events
  let totalFastDecisions = 0;
  const countsByUseOutcome: Record<string, number> = {};
  const latenciesMs: number[] = [];
  let totalCostUsd = 0;
  const agreementBySkill: Record<string, AgreementStats> = {};
  const agreementByModel: Record<string, AgreementStats> = {};
  let latestJevModel = "";

  for (const row of rows) {
    if (row.sessionId.startsWith("work:")) {
      if (row.turnId) {
        const key = `${row.sessionId}\0${row.turnId}`;
        const cur = turnAgg.get(key) ?? { tokens: 0, minTs: null, maxTs: null, explicitMs: null };
        if (row.tsMs !== null) {
          cur.minTs = cur.minTs === null ? row.tsMs : Math.min(cur.minTs, row.tsMs);
          cur.maxTs = cur.maxTs === null ? row.tsMs : Math.max(cur.maxTs, row.tsMs);
        }
        if (row.kind === "usage") {
          const p = row.payload;
          cur.tokens += (num(p.input) ?? 0) + (num(p.output) ?? 0) + (num(p.cache_read) ?? 0) + (num(p.cache_write) ?? 0);
          const dMs = num(p.duration_ms) ?? num(p.latency_ms);
          if (dMs !== undefined && dMs >= 0) cur.explicitMs = (cur.explicitMs ?? 0) + dMs;
          turnAgg.set(key, cur);
        } else if (turnAgg.has(key)) {
          turnAgg.set(key, cur);
        }
      } else if (row.kind === "user_msg" || row.kind === "turn_start") {
        flushUnkeyed(row.sessionId);
        activeUnkeyed.set(row.sessionId, {
          startTs: row.tsMs,
          lastUsageTs: null,
          tokens: 0,
          explicitMs: null,
          hasUsage: false,
        });
      } else if (row.kind === "usage") {
        const cur = activeUnkeyed.get(row.sessionId) ?? {
          startTs: null,
          lastUsageTs: null,
          tokens: 0,
          explicitMs: null,
          hasUsage: false,
        };
        cur.hasUsage = true;
        const p = row.payload;
        cur.tokens += (num(p.input) ?? 0) + (num(p.output) ?? 0) + (num(p.cache_read) ?? 0) + (num(p.cache_write) ?? 0);
        const dMs = num(p.duration_ms) ?? num(p.latency_ms);
        if (dMs !== undefined && dMs >= 0) cur.explicitMs = (cur.explicitMs ?? 0) + dMs;
        if (row.tsMs !== null) {
          cur.lastUsageTs = cur.lastUsageTs === null ? row.tsMs : Math.max(cur.lastUsageTs, row.tsMs);
        }
        activeUnkeyed.set(row.sessionId, cur);
      }
    }

    if (row.kind !== "fast_decision") continue;
    totalFastDecisions += 1;
    const p = row.payload;
    const use = str(p.use) || "unknown";
    const outcome = str(p.outcome) || "unknown";
    const uoKey = `${use}/${outcome}`;
    countsByUseOutcome[uoKey] = (countsByUseOutcome[uoKey] ?? 0) + 1;

    const lat = num(p.latency_ms);
    if (lat !== undefined && lat >= 0) latenciesMs.push(lat);

    const cost = num(p.cost_usd);
    if (cost !== undefined && cost >= 0) totalCostUsd += cost;

    if (use === "monitor" && outcome !== "fell_back") {
      fastCheckCount += 1;
      fastCheckMsSum += lat !== undefined && lat >= 0 ? lat : 0;
      fastCheckTokensSum += num(p.input_tokens) ?? 0;
    }

    if (outcome === "shadow" && typeof p.agree === "boolean") {
      const model = str(p.jev_model) || "unknown";
      bumpAgreement(agreementByModel, model, p.agree);
      if (model !== "exact" && model !== "unknown") latestJevModel = model;
      if (use === "route") {
        const skill = str(p.skill) || str(p.decided) || "unknown";
        bumpAgreement(agreementBySkill, skill, p.agree);
      }
    }
  }

  for (const t of activeUnkeyed.values()) {
    if (t.hasUsage) completedUnkeyed.push(t);
  }

  let agentCount = 0;
  let agentTokens = 0;
  const agentDurationsMs: number[] = [];
  for (const t of completedUnkeyed) {
    agentCount += 1;
    agentTokens += t.tokens;
    if (t.explicitMs !== null) {
      agentDurationsMs.push(t.explicitMs);
    } else if (t.startTs !== null && t.lastUsageTs !== null && t.lastUsageTs >= t.startTs && t.lastUsageTs - t.startTs <= 600_000) {
      agentDurationsMs.push(t.lastUsageTs - t.startTs);
    }
  }
  for (const t of turnAgg.values()) {
    agentCount += 1;
    agentTokens += t.tokens;
    if (t.explicitMs !== null) agentDurationsMs.push(t.explicitMs);
    else if (t.minTs !== null && t.maxTs !== null && t.maxTs >= t.minTs) agentDurationsMs.push(t.maxTs - t.minTs);
  }

  const avgAgentSec = agentDurationsMs.length > 0
    ? agentDurationsMs.reduce((a, b) => a + b, 0) / agentDurationsMs.length / 1000
    : 0;
  const avgFastSec = fastCheckCount > 0 ? fastCheckMsSum / fastCheckCount / 1000 : 0;
  const avgLatencyMs = latenciesMs.length > 0 ? latenciesMs.reduce((a, b) => a + b, 0) / latenciesMs.length : 0;

  const modelStats = latestJevModel ? agreementByModel[latestJevModel] : undefined;
  const gate = agreementGate(
    modelStats ? { cases: modelStats.cases, agrees: modelStats.agrees, version: latestJevModel } : null,
    latestJevModel || undefined,
  );

  return {
    agentChecks: {
      count: agentCount,
      avgSeconds: avgAgentSec,
      avgTokens: agentCount > 0 ? agentTokens / agentCount : 0,
    },
    fastChecks: {
      count: fastCheckCount,
      avgSeconds: avgFastSec,
      avgTokens: fastCheckCount > 0 ? fastCheckTokensSum / fastCheckCount : 0,
    },
    totalFastDecisions,
    countsByUseOutcome,
    avgLatencyMs,
    p95LatencyMs: p95(latenciesMs),
    totalCostUsd,
    agreementBySkill,
    agreementByModel,
    switchGate: { pass: gate.ok, model: latestJevModel, why: gate.why },
  };
}

function fmtPct(agrees: number, cases: number): string {
  return cases > 0 ? `${((agrees / cases) * 100).toFixed(1)}%` : "0.0%";
}

export function formatFastReport(r: FastReport): string {
  if (r.totalFastDecisions === 0 && r.agentChecks.count === 0) return "no fast decisions yet\n";

  const lines: string[] = [];
  lines.push("Watch-job checks (agent turn vs fast check):");
  lines.push(`  agent turn checks: ${r.agentChecks.count} (avg ${r.agentChecks.avgSeconds.toFixed(2)}s, ${Math.round(r.agentChecks.avgTokens)} tokens)`);
  lines.push(`  fast checks: ${r.fastChecks.count} (avg ${r.fastChecks.avgSeconds.toFixed(2)}s, ${Math.round(r.fastChecks.avgTokens)} tokens)`);
  lines.push("");

  lines.push(`Fast decisions (${r.totalFastDecisions} total):`);
  for (const key of Object.keys(r.countsByUseOutcome).sort()) {
    lines.push(`  ${key}: ${r.countsByUseOutcome[key]}`);
  }
  lines.push(`  avg latency: ${Math.round(r.avgLatencyMs)} ms`);
  lines.push(`  p95 latency: ${Math.round(r.p95LatencyMs)} ms`);
  lines.push(`  cost: $${r.totalCostUsd.toFixed(5)}`);
  lines.push("");

  lines.push("Shadow agreement by skill:");
  const skills = Object.keys(r.agreementBySkill).sort();
  if (skills.length === 0) lines.push("  (none)");
  for (const k of skills) {
    const s = r.agreementBySkill[k]!;
    lines.push(`  ${k}: ${s.agrees}/${s.cases} (${fmtPct(s.agrees, s.cases)})`);
  }
  lines.push("");

  lines.push("Shadow agreement by jev model version:");
  const models = Object.keys(r.agreementByModel).sort();
  if (models.length === 0) lines.push("  (none)");
  for (const k of models) {
    const m = r.agreementByModel[k]!;
    lines.push(`  ${k}: ${m.agrees}/${m.cases} (${fmtPct(m.agrees, m.cases)})`);
  }
  lines.push("");

  const minPct = Math.round(FAST_ON_MIN_AGREEMENT * 100);
  if (r.switchGate.pass) {
    const m = r.agreementByModel[r.switchGate.model]!;
    lines.push(`Switch shadow -> on: PASS (${r.switchGate.model}: ${m.agrees}/${m.cases} = ${fmtPct(m.agrees, m.cases)}, threshold >= ${minPct}% over >= ${FAST_ON_MIN_CASES} cases)`);
  } else if (r.switchGate.model) {
    const m = r.agreementByModel[r.switchGate.model]!;
    lines.push(`Switch shadow -> on: FAIL (${r.switchGate.model}: ${m.agrees}/${m.cases} = ${fmtPct(m.agrees, m.cases)}, need >= ${minPct}% over >= ${FAST_ON_MIN_CASES} cases)`);
  } else {
    lines.push(`Switch shadow -> on: FAIL (no jev model shadow cases yet, need >= ${minPct}% over >= ${FAST_ON_MIN_CASES} cases)`);
  }

  return lines.join("\n") + "\n";
}

export function renderFastReport(jsonl: string): string {
  return formatFastReport(summarizeFastReport(jsonl));
}

const isCli = Boolean(process.argv[1]) && path.resolve(process.argv[1]!) === fileURLToPath(import.meta.url);
if (isCli) {
  const file = process.argv[2];
  if (!file) {
    process.stderr.write("usage: node aux/packages/mission/src/fast/report.ts <events.jsonl>\n");
    process.exit(2);
  }
  const text = fs.readFileSync(file, "utf8");
  process.stdout.write(renderFastReport(text));
}
