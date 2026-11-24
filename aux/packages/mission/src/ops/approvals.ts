// GET /mission/api/approvals?state=pending|all (specs/010-ops-setup/spec.md design decision 4,
// tasks.md "HTTP shapes"; T126). Read-side view of the chat projection's approval events.

import type http from "node:http";

import { msgIdOf, type ChatEvent, type ChatMessage, type ChatTaskInfo } from "../chat/project.ts";
import { sendJSON, type OpsDeps } from "./index.ts";

export type ApprovalState = "pending" | "approved" | "denied" | "expired";

export interface ApprovalRow {
  request_id: string;
  msg_id: string;
  mission_id: string;
  task_id?: string;
  minion: string;
  what: string;
  risk: string;
  reason: string;
  requested_at: string;
  expires_at: string;
  state: ApprovalState;
  decided_by?: string;
}

export interface ProjectApprovalsContext {
  task?: (task_id: string) => ChatTaskInfo | null | undefined;
}

export interface ProjectApprovalsOptions {
  state?: "pending" | "all";
}

const DEFAULT_TTL_MS = 120_000;

type P = Record<string, unknown>;

function str(p: P, k: string): string | undefined {
  const v = p[k];
  return typeof v === "string" && v !== "" ? v : undefined;
}

function first(p: P, ...keys: string[]): string | undefined {
  for (const k of keys) {
    const v = str(p, k);
    if (v) return v;
  }
  return undefined;
}

function bareMinion(raw: string): string {
  return raw.startsWith("minion:") ? raw.slice("minion:".length) : raw;
}

function resolveMinion(ev: ChatEvent, p: P, t: ChatTaskInfo | null | undefined): string {
  const direct = str(p, "minion");
  if (direct) return bareMinion(direct);
  const by = str(p, "by");
  if (by && /^(minion|human):/.test(by)) return bareMinion(by);
  if (t?.minion) return bareMinion(t.minion);
  if (t?.assignee.startsWith("minion:")) return bareMinion(t.assignee);
  if (ev.node_id) return bareMinion(ev.node_id);
  return "overlord";
}

function computeExpiresAt(p: P, requestedAt: string): string {
  const explicit = str(p, "expires_at");
  if (explicit) return explicit;
  const ms = requestedAt ? Date.parse(requestedAt) : NaN;
  if (Number.isFinite(ms)) return new Date(ms + DEFAULT_TTL_MS).toISOString();
  return "";
}

function decidedState(p: P): "approved" | "denied" {
  const raw = first(p, "decision", "outcome");
  if (raw) {
    const low = raw.toLowerCase();
    if (low === "deny" || low === "denied") return "denied";
    if (low === "approve" || low === "approved") return "approved";
  }
  const reason = str(p, "reason")?.toLowerCase();
  if (reason === "denied" || reason?.startsWith("denied")) return "denied";
  return "approved";
}

interface InternalRow {
  row: ApprovalRow;
  seq: number;
  order: number;
}

/**
 * Project one ApprovalRow per approval_requested event, newest first.
 * Approval state transitions follow approval_decided and approval_expired events.
 */
export function projectApprovals(
  events: Iterable<ChatEvent>,
  ctx: ProjectApprovalsContext = {},
  opts: ProjectApprovalsOptions = {},
): ApprovalRow[] {
  const sorted = [...events].sort((a, b) => a.seq - b.seq);
  const byReq = new Map<string, InternalRow>();
  let order = 0;

  for (const ev of sorted) {
    if (ev.kind !== "approval_requested" && ev.kind !== "approval_decided" && ev.kind !== "approval_expired") {
      continue;
    }
    const p = (ev.payload ?? {}) as P;
    const request_id = str(p, "request_id");
    if (!request_id) continue;

    if (ev.kind === "approval_requested") {
      const task_id = str(p, "task_id");
      const t = task_id ? ctx.task?.(task_id) : null;
      const mission_id = str(p, "mission_id") ?? t?.mission_id ?? undefined;
      if (!mission_id) continue;

      const requested_at = str(p, "requested_at") ?? str(p, "at") ?? ev.ts ?? "";
      const expires_at = computeExpiresAt(p, requested_at);
      const what = first(p, "digest", "summary") ?? str(p, "reason") ?? "";
      const risk = str(p, "risk") ?? "";
      const reason = str(p, "reason") ?? "";

      const row: ApprovalRow = {
        request_id,
        msg_id: msgIdOf(ev),
        mission_id,
        ...(task_id ? { task_id } : {}),
        minion: resolveMinion(ev, p, t),
        what,
        risk,
        reason,
        requested_at,
        expires_at,
        state: "pending",
      };
      byReq.set(request_id, { row, seq: ev.seq, order: order++ });
      continue;
    }

    const entry = byReq.get(request_id);
    if (!entry || entry.row.state !== "pending") continue;
    if (ev.kind === "approval_expired") {
      entry.row.state = "expired";
    } else {
      entry.row.state = decidedState(p);
      const by = str(p, "approver") ?? str(p, "by");
      if (by) entry.row.decided_by = by;
    }
  }

  const wantState = opts.state ?? "pending";
  const rows = [...byReq.values()].filter((e) => wantState === "all" || e.row.state === "pending");
  rows.sort((a, b) => {
    if (a.seq !== b.seq) return b.seq - a.seq;
    const ta = a.row.requested_at ? Date.parse(a.row.requested_at) : NaN;
    const tb = b.row.requested_at ? Date.parse(b.row.requested_at) : NaN;
    if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return tb - ta;
    return b.order - a.order;
  });
  return rows.map((e) => e.row);
}

interface ChatInternals {
  events?: readonly ChatEvent[];
  o?: { tasks?: { get(task_id: string): ChatTaskInfo | null } };
}

function fallbackFromChatMessages(deps: OpsDeps, wantState: "pending" | "all"): ApprovalRow[] {
  const out: Array<{ row: ApprovalRow; seq: number }> = [];
  const missions = deps.kanban?.missions?.() ?? [];
  for (const mission_id of missions) {
    const msgs: ChatMessage[] = deps.chat?.list?.(mission_id) ?? [];
    for (const m of msgs) {
      if (m.type !== "approval" || !m.refs?.request_id || m.actions.length === 0) continue;
      const done = m.actions.find((a) => a.done)?.done ?? "";
      let state: ApprovalState = "pending";
      let decided_by: string | undefined;
      if (done) {
        const low = done.toLowerCase();
        if (low.startsWith("expired")) state = "expired";
        else if (low.startsWith("denied")) state = "denied";
        else state = "approved";
        const byIdx = done.indexOf(" by ");
        if (byIdx !== -1) decided_by = done.slice(byIdx + 4);
      }
      if (wantState !== "all" && state !== "pending") continue;
      const requested_at = m.at ?? "";
      const ms = requested_at ? Date.parse(requested_at) : NaN;
      const expires_at = Number.isFinite(ms) ? new Date(ms + DEFAULT_TTL_MS).toISOString() : "";
      out.push({
        seq: m.seq,
        row: {
          request_id: m.refs.request_id,
          msg_id: m.msg_id,
          mission_id: m.mission_id,
          ...(m.refs.task_id ? { task_id: m.refs.task_id } : {}),
          minion: bareMinion(m.from || "overlord"),
          what: m.text,
          risk: "",
          reason: m.text,
          requested_at,
          expires_at,
          state,
          ...(decided_by ? { decided_by } : {}),
        },
      });
    }
  }
  out.sort((a, b) => b.seq - a.seq);
  return out.map((x) => x.row);
}

function taskLookupFromDeps(deps: OpsDeps): (task_id: string) => ChatTaskInfo | null {
  const chatTasks = (deps.chat as unknown as ChatInternals | undefined)?.o?.tasks;
  return (task_id: string) => {
    const fromChat = chatTasks?.get?.(task_id);
    if (fromChat) return fromChat;
    const missions = deps.kanban?.missions?.() ?? [];
    for (const mission_id of missions) {
      const board = deps.kanban.board(mission_id);
      for (const list of Object.values(board.columns)) {
        const card = list.find((c) => c.task_id === task_id);
        if (card) {
          return {
            task_id: card.task_id,
            mission_id: card.mission_id,
            assignee: card.minion ? `minion:${card.minion}` : "capability:any",
            ...(card.minion ? { minion: `minion:${card.minion}` } : {}),
            state: card.state,
          };
        }
      }
    }
    return null;
  };
}

export function listApprovals(deps: OpsDeps, state: "pending" | "all" = "pending"): ApprovalRow[] {
  const internals = deps.chat as unknown as ChatInternals | undefined;
  if (Array.isArray(internals?.events)) {
    return projectApprovals(internals.events, { task: taskLookupFromDeps(deps) }, { state });
  }
  return fallbackFromChatMessages(deps, state);
}

export async function handleApprovals(deps: OpsDeps, req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const internals = deps.chat as unknown as ChatInternals | undefined;
  if (!Array.isArray(internals?.events) && typeof deps.chat?.list !== "function") {
    sendJSON(res, 501, { error: "E_UNAVAILABLE" });
    return;
  }
  const url = new URL(req.url ?? "/mission/api/approvals", "http://ops");
  const rawState = url.searchParams.get("state");
  if (rawState !== null && rawState !== "pending" && rawState !== "all") {
    sendJSON(res, 400, { error: "E_BAD_REQUEST", message: `invalid state ${rawState}` });
    return;
  }
  const state: "pending" | "all" = rawState === "all" ? "all" : "pending";
  sendJSON(res, 200, { approvals: listApprovals(deps, state) });
}
