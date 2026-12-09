// v1.1.0 C16 (docs/78-v110-design.md 5.2, 5.4, 5.5, 6.5, 6.9 'C16'): Skill health read-only HTTP API.
// Mounted where the learn routes are (overlord wire_services -> handleLearnHttp, minion minion_pages -> nodeLearnHttp / nodeSkillHealthHttp):
//   GET /mission/api/skills/health           { skills: SkillHealthSummary[], chat_hint }
//   GET /mission/api/skills/health/<skill>   { skill, runs, groups, what_changed, review, chat_words }
// Strictly read-only (6.5): no POST/PUT/DELETE/PATCH route; any write method returns 405 Allow: GET with chat words.
// K2 redaction: every sensitive string field is masked via aux-sdk redactSensitiveText before leaving the machine.
//
// Reuse (named per the owner's rule):
// - Kheira mission/src/learn/plan_journal_http.ts (send/fail helpers, one regex, false for other paths)
// - Kheira mission/src/memory/memory_http.ts (setNodeMemoryView / nodeMemoryHttp registration pattern, maskRow)
// - Hermes Agent v1.0 (MIT License, Copyright (c) Nous Research) hermes_cli/journey.py _build_payload (summary payload shaping)

import type http from "node:http";

import { redactSensitiveText } from "../../../aux-sdk/src/redact.ts";

export const SKILL_HEALTH_API = "/mission/api/skills/health";
const ROUTE = /^\/mission\/api\/skills\/health(?:\/([^/]+)(?:\/(.*))?)?\/?$/;

export const READ_ONLY_HEALTH_WORDS =
  "Skill health is read-only here. To change a skill, tell Kheira in chat, for example: roll back <skill>.";
export const HEALTH_CHAT_HINT =
  "To change a skill, tell Kheira: roll back <skill> / try <skill> again / repair <skill> / retire <skill>";

export type HealthState = "working" | "broken_after_working" | "never_worked" | "retired" | "untested";

export interface FailureGroupSummary {
  fp: string;
  count: number;
  error_text?: string | null;
  error_code?: string | null;
  failed_step?: number | null;
  failed_step_text?: string | null;
  first_at?: string | null;
  last_at?: string | null;
  last_seen?: string | null;
}

export interface SkillHealthSummary {
  skill: string;
  title?: string;
  state: HealthState | string;
  wobbly?: boolean;
  runs?: number;
  good_runs?: number;
  bad_runs?: number;
  last_run_at?: string | null;
  last_good_run?: string | null;
  first_bad_run?: string | null;
  last_good_at?: string | null;
  last_good_by?: string | null;
  last_good_machine?: string | null;
  first_bad_at?: string | null;
  first_bad_by?: string | null;
  first_bad_machine?: string | null;
  held?: boolean;
  held_since?: string | null;
  retired?: boolean;
  needs_attention?: boolean;
  cause?: string | null;
  action?: string | null;
  why?: string | null;
  groups_summary?: string;
  groups?: FailureGroupSummary[];
  chat_words?: string;
  [k: string]: unknown;
}

export interface SkillHealthReviewSummary {
  first_bad_run?: string | null;
  cause?: string | null;
  action?: string | null;
  why?: string | null;
  by?: string | null;
  review_by?: string | null;
  reviewed_at?: string | null;
  needs_attention?: boolean;
}

export interface SkillHealthDetail {
  skill: SkillHealthSummary;
  runs: Array<Record<string, unknown> & { error_text?: string | null }>;
  groups: FailureGroupSummary[];
  what_changed: Array<string | { kind?: string; text: string }>;
  review: SkillHealthReviewSummary | null;
  chat_words: string;
}

export interface SkillHealthReadView {
  list(): Promise<SkillHealthSummary[]> | SkillHealthSummary[];
  get(skill: string): Promise<SkillHealthDetail | null> | SkillHealthDetail | null;
}

const STATE_LABELS: Record<string, string> = {
  working: "working",
  broken_after_working: "broken after working",
  never_worked: "never worked",
  retired: "retired",
  untested: "untested",
};

/** Plain-word label for a skill health state. */
export function healthStateLabel(state: string): string {
  return STATE_LABELS[state] ?? state.replace(/_/g, " ");
}

/** Badges for a skill health row (primary state + optional "on hold" / "needs you"). */
export function healthBadges(row: Pick<SkillHealthSummary, "state" | "held" | "held_since" | "needs_attention">): string[] {
  const out = [healthStateLabel(String(row.state ?? "untested"))];
  if (row.held === true || (typeof row.held_since === "string" && row.held_since !== "")) out.push("on hold");
  if (row.needs_attention === true) out.push("needs you");
  return out;
}

/** Formats failure groups as "14x the same way, 2 other ways". */
export function groupsSummary(groups: readonly FailureGroupSummary[] | undefined): string {
  if (!groups || groups.length === 0) return "";
  const sorted = [...groups].sort((a, b) => (b.count ?? 0) - (a.count ?? 0));
  const first = sorted[0]!;
  const rest = sorted.length - 1;
  if (rest > 0) return `${first.count}x the same way, ${rest} other ${rest === 1 ? "way" : "ways"}`;
  if ((first.count ?? 0) > 1) return `${first.count}x the same way`;
  return "1 failure";
}

/** Suggested owner action expressed as the words to say in chat. */
export function chatWordsFor(skill: string, action?: string | null, opts?: { held?: boolean; state?: string }): string {
  if (action === "rollback") return `tell Kheira: roll back ${skill}`;
  if (action === "repair") return `tell Kheira: repair ${skill}`;
  if (action === "relearn") return `tell Kheira: relearn ${skill}`;
  if (action === "retire") return `tell Kheira: retire ${skill}`;
  if (action === "try_again" || opts?.held) return `tell Kheira: try ${skill} again`;
  if (opts?.state === "retired") return `tell Kheira: restore skill ${skill}`;
  return `tell Kheira: check ${skill} health`;
}

const SKIP_MASK_KEYS = new Set(["skill", "run_id", "fp", "state", "action", "kind", "last_good_run", "first_bad_run"]);

function maskRecord<T extends Record<string, unknown>>(rec: T): T {
  const out: Record<string, unknown> = { ...rec };
  for (const [k, v] of Object.entries(out)) {
    if (typeof v === "string" && !SKIP_MASK_KEYS.has(k)) {
      out[k] = redactSensitiveText(v);
    }
  }
  return out as T;
}

function enrichSummary(row: SkillHealthSummary): SkillHealthSummary {
  const masked = maskRecord(row);
  if (!masked.groups_summary && Array.isArray(masked.groups) && masked.groups.length > 0) {
    masked.groups_summary = groupsSummary(masked.groups);
  }
  if (!masked.chat_words) {
    masked.chat_words = chatWordsFor(masked.skill, masked.action ?? null, {
      held: Boolean(masked.held || masked.held_since),
      state: String(masked.state ?? ""),
    });
  }
  return masked;
}

function enrichDetail(detail: SkillHealthDetail): SkillHealthDetail {
  const groups = (detail.groups ?? []).map((g) => maskRecord(g));
  const summary = enrichSummary({
    ...detail.skill,
    groups_summary: detail.skill.groups_summary || groupsSummary(groups),
  });
  const runs = (detail.runs ?? []).map((r) => maskRecord(r));
  const what_changed = (detail.what_changed ?? []).map((item) =>
    typeof item === "string"
      ? redactSensitiveText(item)
      : { ...item, text: redactSensitiveText(item.text) },
  );
  const review = detail.review ? maskRecord(detail.review) : null;
  const chat_words = detail.chat_words
    ? redactSensitiveText(detail.chat_words)
    : summary.chat_words || chatWordsFor(summary.skill, review?.action ?? summary.action ?? null);
  return { skill: summary, runs, groups, what_changed, review, chat_words };
}

function send(res: http.ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...extra });
  res.end(JSON.stringify(body));
}

const fail = (res: http.ServerResponse, status: number, code: string, message: string, extra: Record<string, string> = {}): true => {
  send(res, status, { error: { code, message, retryable: false } }, extra);
  return true;
};

/** Handles /mission/api/skills/health and /mission/api/skills/health/<skill>; false for any other path. */
export async function handleSkillHealthHttp(
  view: SkillHealthReadView | null | undefined,
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<boolean> {
  const url = new URL(req.url || "/", "http://mission.local");
  const m = ROUTE.exec(url.pathname);
  if (!m) return false;
  const method = req.method ?? "GET";
  if (method !== "GET" && method !== "HEAD") {
    return fail(res, 405, "E_BAD_REQUEST", READ_ONLY_HEALTH_WORDS, { Allow: "GET" });
  }
  const rawSkill = m[1];
  const extra = m[2];
  if (extra) {
    return fail(res, 404, "E_NOT_FOUND", "There is no such skill health route.");
  }
  if (!view) {
    return fail(res, 503, "E_UNAVAILABLE", "Skill health is not available on this machine yet.");
  }
  if (!rawSkill) {
    const rows = await view.list();
    send(res, 200, { skills: rows.map(enrichSummary), chat_hint: HEALTH_CHAT_HINT });
    return true;
  }
  const skill = decodeURIComponent(rawSkill);
  const detail = await view.get(skill);
  if (!detail) {
    return fail(res, 404, "E_NOT_FOUND", `No skill health record found for "${skill}".`);
  }
  send(res, 200, enrichDetail(detail));
  return true;
}

let activeView: SkillHealthReadView | null = null;

/** Registers the node's skill health read view (overlord and minion). */
export function setNodeSkillHealthView(view: SkillHealthReadView | null): void {
  activeView = view;
}

/** Current node's registered skill health read view. */
export function nodeSkillHealthView(): SkillHealthReadView | null {
  return activeView;
}

/** Node-level HTTP handler bound to the registered skill health view (matches nodeMemoryHttp). */
export function nodeSkillHealthHttp(): { handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> } {
  return {
    handle: (req, res) => handleSkillHealthHttp(activeView, req, res),
  };
}
