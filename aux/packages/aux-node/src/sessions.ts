// Session list and history projections over core ledger.read (survives aux restarts).
// Specification references:
// - schema/v1/aux-api.json (session.list, session.history, agent.list sessions count)
// - docs/spec/05-design.md section 2.2 (ledger.read)
// - docs/78-v110-design.md 6.7 (C17, no hidden session): the background agent has one session per day ("bg-<date>"),
//   built from its bg_job_run records, one line per job try; no user_msg is ever made for it, so recall and the
//   owner_signal never see background text.

import type { CoreClient, LedgerEvent, LedgerReadFilter } from "@trellis/aux-sdk";
import { CoreError } from "@trellis/aux-sdk";

import { validateAgentName } from "./config.ts";

const LEDGER_PAGE_LIMIT = 500;
const SESSION_KINDS = ["user_msg", "assistant_msg"] as const;
/** C17: the background agent (background_gate.ts BACKGROUND_AGENT); its sessions come from bg_job_run. */
const BG_AGENT = "background";
const BG_KINDS = ["bg_job_run"] as const;

const BG_WHAT: Record<string, string> = {
  review: "Reviewed",
  outcome_signal: "Read the owner's answer to",
  curator: "Looked after the skills",
  handover: "Wrote the handover of",
  skill_health: "Checked skill health",
  health_rollback: "Tried a skill rollback",
  health_sweep: "Checked skill health",
  failure_notes: "Cleaned up failure notes",
  usage_fold: "Counted skill use",
  migrate_profile: "Merged the owner profile",
  migrate_skill_format: "Moved skills to the new format",
  owner_change: "Did what the owner asked",
  // v1.1.1 D2: the save check of a new memory (agent-runtime background/save_check.ts)
  save_check: "Checked a new memory",
  // v1.1.1 D3: the nightly sleep pass (agent-runtime background/jobs/sleep.ts)
  sleep: "Went over the day's chats",
};

function bgDay(ev: LedgerEvent): string {
  return `bg-${(typeof ev.ts === "string" ? ev.ts : "").slice(0, 10)}`;
}

/** One plain line per job try: what, for which agent, result, time, cost. */
export function bgRunLine(payload: Record<string, unknown>, ts: string): string {
  const kind = typeof payload.kind === "string" ? payload.kind : "job";
  const who = typeof payload.for_agent === "string" && payload.for_agent ? payload.for_agent : "";
  const target = !who ? "" : kind === "review" ? ` ${who}'s turn` : kind === "handover" || kind === "outcome_signal" ? ` ${who}` : ` for ${who}`;
  const what = `${BG_WHAT[kind] ?? kind}${target}`;
  const status = typeof payload.status === "string" ? payload.status : "";
  const attempt = typeof payload.attempt === "number" ? payload.attempt : 1;
  const changes = Array.isArray(payload.changes) ? payload.changes.filter((c) => typeof c === "string") : [];
  const err = typeof payload.error === "string" && payload.error ? payload.error : "";
  let result = "started";
  if (status === "done") result = changes.length > 0 ? `done: ${changes.join(", ")}` : "done, nothing to change";
  else if (status === "failed") result = `failed (try ${attempt}, tried again later)${err ? `: ${err}` : ""}`;
  else if (status === "gave_up") result = `gave up after ${attempt} tries${err ? `: ${err}` : ""}`;
  else if (status === "stopped") result = "stopped: the machine got busy (goes on later)";
  else if (status === "skipped") result = `skipped${err ? `: ${err}` : ""}`;
  const parts = [`${ts.slice(11, 16)} ${what}: ${result}`];
  if (typeof payload.ms === "number") parts.push(`${Math.max(0, Math.round(payload.ms / 1000))} s`);
  if (typeof payload.cost_usd === "number" && payload.cost_usd > 0) parts.push(`$${payload.cost_usd.toFixed(3)}`);
  return parts.join(" · ");
}

export interface SessionSummary {
  session_id: string;
  title: string;
  started_at: string;
  last_event_seq: number;
}

export interface SessionMessage {
  event_id: string;
  kind: "user_msg" | "assistant_msg";
  ts: string;
  content: unknown[];
  model?: string;
}

function normalizeAgentId(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw.startsWith("agent:") ? raw.slice("agent:".length) : raw;
}

function parsePayload(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === "string" && raw.trim().startsWith("{")) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Fall through to empty payload.
    }
  }
  return {};
}

function extractContentBlocks(payload: Record<string, unknown>): unknown[] {
  if (Array.isArray(payload.content)) {
    return payload.content;
  }
  if (typeof payload.text === "string") {
    return [{ type: "text", text: payload.text }];
  }
  return [];
}

function extractTitleFromContent(content: unknown[]): string {
  for (const block of content) {
    if (block && typeof block === "object" && !Array.isArray(block)) {
      const b = block as Record<string, unknown>;
      if (b.type === "text" && typeof b.text === "string") {
        const collapsed = b.text.replace(/\s+/g, " ").trim();
        if (collapsed.length > 0) {
          return collapsed.length > 80 ? collapsed.slice(0, 80) : collapsed;
        }
      }
    }
  }
  return "";
}

async function readAllFilteredEvents(
  core: CoreClient,
  filter: LedgerReadFilter,
): Promise<LedgerEvent[]> {
  let fromSeq = 1;
  const out: LedgerEvent[] = [];

  while (true) {
    const res = await core.ledgerRead({
      from_seq: fromSeq,
      limit: LEDGER_PAGE_LIMIT,
      filter,
    });
    const page = Array.isArray(res?.events) ? res.events : [];
    out.push(...page);
    if (page.length < LEDGER_PAGE_LIMIT) {
      break;
    }
    const lastSeq = page[page.length - 1]?.seq;
    if (typeof lastSeq !== "number" || lastSeq < fromSeq) {
      break;
    }
    fromSeq = lastSeq + 1;
  }

  return out;
}

export async function listSessions(core: CoreClient, agent: string): Promise<SessionSummary[]> {
  validateAgentName(agent);
  if (agent === BG_AGENT) return listBackgroundSessions(core);

  const events = await readAllFilteredEvents(core, {
    kinds: [...SESSION_KINDS],
    agent_id: agent,
  });

  const bySession = new Map<
    string,
    { session_id: string; title: string; started_at: string; last_event_seq: number }
  >();

  for (const ev of events) {
    if (ev.kind !== "user_msg" && ev.kind !== "assistant_msg") continue;
    if (normalizeAgentId(ev.agent_id) !== agent) continue;
    const sessionId = typeof ev.session_id === "string" ? ev.session_id.trim() : "";
    if (!sessionId) continue;

    let entry = bySession.get(sessionId);
    if (!entry) {
      entry = {
        session_id: sessionId,
        title: "",
        started_at: ev.ts,
        last_event_seq: ev.seq,
      };
      bySession.set(sessionId, entry);
    }

    if (ev.seq > entry.last_event_seq) {
      entry.last_event_seq = ev.seq;
    }
    if (!entry.title && ev.kind === "user_msg") {
      const payload = parsePayload(ev.payload);
      const title = extractTitleFromContent(extractContentBlocks(payload));
      if (title) {
        entry.title = title;
      }
    }
  }

  const summaries: SessionSummary[] = Array.from(bySession.values()).map((s) => ({
    session_id: s.session_id,
    title: s.title || "(untitled)",
    started_at: s.started_at,
    last_event_seq: s.last_event_seq,
  }));

  summaries.sort((a, b) => b.last_event_seq - a.last_event_seq);
  return summaries;
}

export async function getSessionHistory(
  core: CoreClient,
  agent: string,
  sessionId: string,
  limit?: number,
): Promise<SessionMessage[]> {
  validateAgentName(agent);
  if (typeof sessionId !== "string" || sessionId.trim().length === 0) {
    throw new CoreError({
      code: "E_BAD_REQUEST",
      message: "session_id must be a non-empty string",
    });
  }
  if (limit !== undefined && (!Number.isInteger(limit) || limit <= 0)) {
    throw new CoreError({
      code: "E_BAD_REQUEST",
      message: "limit must be a positive integer",
    });
  }

  if (agent === BG_AGENT) {
    const lines = await backgroundSessionLines(core, sessionId);
    return limit !== undefined && lines.length > limit ? lines.slice(-limit) : lines;
  }

  const events = await readAllFilteredEvents(core, {
    kinds: [...SESSION_KINDS],
    agent_id: agent,
    session_id: sessionId,
  });

  const messages: SessionMessage[] = [];
  for (const ev of events) {
    if (ev.kind !== "user_msg" && ev.kind !== "assistant_msg") continue;
    if (normalizeAgentId(ev.agent_id) !== agent) continue;
    if (ev.session_id !== sessionId) continue;

    const payload = parsePayload(ev.payload);
    const msg: SessionMessage = {
      event_id: ev.event_id,
      kind: ev.kind,
      ts: ev.ts,
      content: extractContentBlocks(payload),
    };
    if (typeof payload.model === "string" && payload.model.length > 0) {
      msg.model = payload.model;
    }
    messages.push(msg);
  }

  if (limit !== undefined && messages.length > limit) {
    return messages.slice(-limit);
  }
  return messages;
}

/** C17: one session per day for the background agent, from its bg_job_run records (the started records make no line). */
async function listBackgroundSessions(core: CoreClient): Promise<SessionSummary[]> {
  const events = await readAllFilteredEvents(core, { kinds: [...BG_KINDS], agent_id: BG_AGENT });
  const byDay = new Map<string, SessionSummary & { jobs: number }>();
  for (const ev of events) {
    if (ev.kind !== "bg_job_run" || normalizeAgentId(ev.agent_id) !== BG_AGENT) continue;
    const day = bgDay(ev);
    let e = byDay.get(day);
    if (!e) {
      e = { session_id: day, title: "", started_at: ev.ts, last_event_seq: ev.seq, jobs: 0 };
      byDay.set(day, e);
    }
    e.last_event_seq = Math.max(e.last_event_seq, ev.seq);
    if (parsePayload(ev.payload).status !== "started") e.jobs++;
  }
  return Array.from(byDay.values())
    .map(({ jobs, ...rest }) => ({ ...rest, title: `Background work ${rest.session_id.slice(3)}: ${jobs} job${jobs === 1 ? "" : "s"}` }))
    .sort((a, b) => b.last_event_seq - a.last_event_seq);
}

async function backgroundSessionLines(core: CoreClient, sessionId: string): Promise<SessionMessage[]> {
  const events = await readAllFilteredEvents(core, { kinds: [...BG_KINDS], agent_id: BG_AGENT });
  const out: SessionMessage[] = [];
  for (const ev of events) {
    if (ev.kind !== "bg_job_run" || normalizeAgentId(ev.agent_id) !== BG_AGENT || bgDay(ev) !== sessionId) continue;
    const payload = parsePayload(ev.payload);
    if (payload.status === "started") continue;
    // shown as the agent's line; it is not a ledger assistant_msg and never enters recall
    out.push({ event_id: ev.event_id, kind: "assistant_msg", ts: ev.ts, content: [{ type: "text", text: bgRunLine(payload, ev.ts) }] });
  }
  return out;
}

export async function countSessionsByAgent(core: CoreClient): Promise<Map<string, number>> {
  const events = await readAllFilteredEvents(core, {
    kinds: [...SESSION_KINDS],
  });
  const sets = new Map<string, Set<string>>();
  for (const ev of events) {
    if (ev.kind !== "user_msg" && ev.kind !== "assistant_msg") continue;
    const agent = normalizeAgentId(ev.agent_id);
    const sessionId = typeof ev.session_id === "string" ? ev.session_id.trim() : "";
    if (!agent || !sessionId) continue;
    let s = sets.get(agent);
    if (!s) {
      s = new Set();
      sets.set(agent, s);
    }
    s.add(sessionId);
  }
  const counts = new Map<string, number>();
  for (const [agent, s] of sets) {
    counts.set(agent, s.size);
  }
  // C17: the background agent's sessions are its days with job records
  const bg = await readAllFilteredEvents(core, { kinds: [...BG_KINDS], agent_id: BG_AGENT }).catch(() => [] as LedgerEvent[]);
  const days = new Set(bg.filter((ev) => normalizeAgentId(ev.agent_id) === BG_AGENT).map(bgDay));
  if (days.size > 0) counts.set(BG_AGENT, days.size);
  return counts;
}
