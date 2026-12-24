// Card report parser (docs/v1.3.0/mission-cards-design.md sections 2.3, 2.4, 2.5, and 8.6 "Change from 2.3"; item MC1 slice S1;
// v1.3.2 cz1: the optional `evidence` lines of docs/v1.3.2/cz0-task-level-card.md option B).

import { asRecord, optNum, strList } from "../util/coerce.ts";
import { CARD_REPORT_FENCE } from "./render.ts";
import {
  CARD_STATUSES,
  GATE_METS,
  type CardQuestion,
  type CardReport,
  type CardReportGate,
  type CardStats,
  type CardStatus,
  type CardUsed,
  type GateMet,
} from "./types.ts";

export type ParseCardReportResult = { ok: true; report: CardReport } | { ok: false; error: string };

const REPORT_BLOCK_RE = new RegExp("```" + CARD_REPORT_FENCE + "(?=[ \\t\\r\\n])[ \\t]*\\r?\\n?([\\s\\S]*?)```", "gi");

function fail(error: string): ParseCardReportResult {
  return { ok: false, error };
}

function parseGates(raw: unknown): CardReportGate[] | { error: string } {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return { error: "card-report gates must be a list" };
  const out: CardReportGate[] = [];
  for (const [i, item] of raw.entries()) {
    const rec = asRecord(item);
    if (!rec) return { error: `card-report gate ${i + 1} must be an object` };
    if (typeof rec.id !== "string" || rec.id.trim() === "") {
      return { error: `card-report gate ${i + 1} needs an id` };
    }
    if (rec.met !== undefined && !GATE_METS.includes(rec.met as GateMet)) {
      return { error: `card-report gate "${rec.id}" has unknown met value` };
    }
    if (rec.claimed !== undefined && !GATE_METS.includes(rec.claimed as GateMet)) {
      return { error: `card-report gate "${rec.id}" has unknown claimed value` };
    }
    if (rec.evidence !== undefined && typeof rec.evidence !== "string") {
      return { error: `card-report gate "${rec.id}" evidence must be text` };
    }
    // Agent claims are kept only as `claimed`; the runner decides `met` and `by: "runner"`.
    const claimed = (rec.met as GateMet | undefined) ?? (rec.claimed as GateMet | undefined);
    out.push({
      id: rec.id,
      met: "unsure",
      by: "agent",
      evidence: typeof rec.evidence === "string" ? rec.evidence : "",
      ...(claimed !== undefined ? { claimed } : {}),
    });
  }
  return out;
}

function parseQuestion(raw: unknown, required: boolean): CardQuestion | undefined | { error: string } {
  if (raw === undefined) {
    return required ? { error: "needs_info report requires question.ask" } : undefined;
  }
  const rec = asRecord(raw);
  if (!rec || typeof rec.ask !== "string" || rec.ask.trim() === "") {
    return { error: "card-report question must have a non-empty ask" };
  }
  if (rec.choices !== undefined) {
    if (!Array.isArray(rec.choices) || !rec.choices.every((c) => typeof c === "string" && c.trim() !== "")) {
      return { error: "card-report question.choices must be a list of non-empty strings" };
    }
    return { ask: rec.ask, choices: [...rec.choices] };
  }
  return { ask: rec.ask };
}

/** The page lines the agent quoted: a list (text lines kept, trimmed, empty ones dropped) or one line as text; absent stays absent. */
function parseEvidence(raw: unknown): string[] | undefined | { error: string } {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === "string") return raw.trim() ? [raw.trim()] : [];
  if (!Array.isArray(raw)) return { error: "card-report evidence must be a list of lines copied from the page" };
  return raw.filter((l): l is string => typeof l === "string").map((l) => l.trim()).filter(Boolean);
}

function parseUsed(raw: unknown): CardUsed | undefined {
  const rec = asRecord(raw);
  if (!rec) return undefined;
  const out: CardUsed = {};
  if (Array.isArray(rec.skills)) out.skills = strList(rec.skills);
  if (Array.isArray(rec.apps)) out.apps = strList(rec.apps);
  return out;
}

function parseStats(raw: unknown): CardStats | undefined {
  const rec = asRecord(raw);
  if (!rec) return undefined;
  const out: CardStats = {};
  for (const key of ["model_requests", "tool_calls", "secs", "guard_cuts"] as const) {
    const n = optNum(rec[key]);
    if (n !== undefined) out[key] = n;
  }
  return out;
}

/** Parses the LAST fenced `card-report` JSON block from an agent reply; agent gate claims stay `claimed` only. */
export function parseCardReport(text: string): ParseCardReportResult {
  if (typeof text !== "string" || text.trim() === "") return fail("missing card-report block");

  const matches = [...text.matchAll(REPORT_BLOCK_RE)];
  const last = matches[matches.length - 1];
  if (!last) return fail("missing card-report block");

  let parsed: unknown;
  try {
    parsed = JSON.parse(last[1]!.trim());
  } catch (err) {
    return fail(`invalid JSON in card-report: ${(err as Error).message}`);
  }

  const raw = asRecord(parsed);
  if (!raw) return fail("card-report must be a JSON object");

  if (typeof raw.status !== "string" || !CARD_STATUSES.includes(raw.status as CardStatus)) {
    return fail(`unknown card-report status: ${String(raw.status ?? "missing")}`);
  }
  const status = raw.status as CardStatus;

  if (raw.card_id !== undefined && typeof raw.card_id !== "string") {
    return fail("card-report card_id must be text");
  }
  const card_id = typeof raw.card_id === "string" ? raw.card_id : "";

  if (raw.summary !== undefined && typeof raw.summary !== "string") {
    return fail("card-report summary must be text");
  }
  const summary = typeof raw.summary === "string" ? raw.summary : "";

  let result: Record<string, unknown> = {};
  if (raw.result !== undefined) {
    const resObj = asRecord(raw.result);
    if (!resObj) return fail("card-report result must be an object");
    result = { ...resObj };
  }

  if (raw.reason !== undefined && typeof raw.reason !== "string") {
    return fail("card-report reason must be text");
  }

  const gates = parseGates(raw.gates);
  if ("error" in gates) return fail(gates.error);

  const question = parseQuestion(raw.question, status === "needs_info");
  if (question && "error" in question) return fail(question.error);

  const evidence = parseEvidence(raw.evidence);
  if (evidence && "error" in evidence) return fail(evidence.error);

  const used = parseUsed(raw.used);
  const stats = parseStats(raw.stats);

  return {
    ok: true,
    report: {
      card_id,
      status,
      summary,
      result,
      gates,
      ...(evidence !== undefined ? { evidence } : {}),
      ...(question !== undefined ? { question } : {}),
      ...(typeof raw.reason === "string" ? { reason: raw.reason } : {}),
      ...(used !== undefined ? { used } : {}),
      ...(stats !== undefined ? { stats } : {}),
    },
  };
}
