// Order card: pending confirmations of one mission as ONE chat approval message (spec 012 scenario 3, T160).
// Rows are the approval_requested events whose pane_action carries mode_rule operator_confirm or operator_fallback
// (or an irreversible act in operator or supervisor mode). Rows outside a mode keep their single approval message.
import type { ChatContext, ChatEvent, ChatMessage, ProjectOptions } from "../chat/project.ts";

export const ORDER_CARD_PREFIX = "order:";

export type OrderRowState = "pending" | "approved" | "denied" | "expired";
export interface OrderRow {
  request_id: string;
  node: string;
  minion: string;
  what: string;
  irreversible_class: string;
  expires_at: string;
  state: OrderRowState;
}
/** The order card: a chat approval message that also lists its rows. */
export type OrderCard = ChatMessage & { rows: OrderRow[] };

export interface OrderGrouping {
  /** The chat TrustProjector: also usable as setTrustProjector(grouping.project). */
  project(ev: ChatEvent, out: ChatMessage[], ctx: ChatContext, opts: ProjectOptions): void;
}

type P = Record<string, unknown>;
const str = (p: P, k: string): string | undefined => (typeof p[k] === "string" && p[k] !== "" ? (p[k] as string) : undefined);
const DEFAULT_TTL_MS = 120_000;

interface Info {
  mission_id?: string;
  minion: string;
  what: string;
  expires_at: string;
  event: ChatEvent;
}
interface Mark {
  cls: string;
  mission_id?: string;
  task_id?: string;
  node?: string;
}
interface State {
  infos: Map<string, Info>;
  marks: Map<string, Mark>;
  orderOf: Map<string, OrderCard>;
  current: OrderCard | null;
  n: number;
}

const bare = (id: string): string => id.replace(/^minion:/, "");

function refresh(card: OrderCard): void {
  const pending = card.rows.filter((r) => r.state === "pending").length;
  const list = card.rows.map((r) => `${r.minion}: ${r.what}${r.state === "pending" ? "" : ` (${r.state})`}`).join("; ");
  card.text = `${card.rows.length} confirmation${card.rows.length === 1 ? "" : "s"} for the owner (${pending} pending): ${list}`;
  if (pending > 0) {
    card.actions = [
      { action: "approve", label: "Confirm all" },
      { action: "deny", label: "Deny all" },
    ];
  } else {
    const done = card.rows.every((r) => r.state === "expired") ? "Expired" : "Decided";
    card.actions = [
      { action: "approve", label: "Confirm all", done },
      { action: "deny", label: "Deny all", done },
    ];
  }
}

export function createOrderGrouping(): OrderGrouping {
  const states = new WeakMap<ChatMessage[], State>();

  function stateOf(out: ChatMessage[]): State {
    let st = states.get(out);
    if (st) return st;
    st = { infos: new Map(), marks: new Map(), orderOf: new Map(), current: null, n: 0 };
    states.set(out, st);
    const s = st;
    const push = out.push.bind(out);
    // The per-request approval messages of grouped rows are replaced by the order card: drop them as they arrive.
    out.push = (...ms: ChatMessage[]) => push(...ms.filter((m) => !suppressed(s, m)));
    return st;
  }

  function suppressed(st: State, m: ChatMessage): boolean {
    return m.type === "approval" && !m.msg_id.startsWith(ORDER_CARD_PREFIX) && !!m.refs.request_id && st.orderOf.has(m.refs.request_id);
  }

  function addRow(st: State, rid: string, out: ChatMessage[], ctx: ChatContext, opts: ProjectOptions): void {
    const info = st.infos.get(rid)!;
    if ((info.mission_id ?? st.marks.get(rid)?.mission_id) !== opts.mission_id || st.orderOf.has(rid)) return;
    const mk = st.marks.get(rid)!;
    const t = mk.task_id ? ctx.task(mk.task_id) : null;
    const minion = info.minion !== "overlord" ? info.minion : bare(t?.minion ?? (t?.assignee?.startsWith("minion:") ? t.assignee : undefined) ?? mk.node ?? info.minion);
    const row: OrderRow = {
      request_id: rid,
      node: minion,
      minion,
      what: info.what,
      irreversible_class: st.marks.get(rid)!.cls,
      expires_at: info.expires_at,
      state: "pending",
    };
    let card = st.current;
    if (!card || card.rows.every((r) => r.state !== "pending")) {
      st.n += 1;
      const id = `${ORDER_CARD_PREFIX}${opts.mission_id}:${st.n}`;
      card = { msg_id: id, mission_id: opts.mission_id, from: "overlord", type: "approval", refs: { request_id: id }, text: "", actions: [], seq: info.event.seq, ...(info.event.ts ? { at: info.event.ts } : {}), rows: [] };
      st.current = card;
      out.push(card);
    }
    card.rows.push(row);
    st.orderOf.set(rid, card);
    refresh(card);
  }

  function project(ev: ChatEvent, out: ChatMessage[], ctx: ChatContext, opts: ProjectOptions): void {
    const st = stateOf(out);
    const p = (ev.payload ?? {}) as P;
    if (ev.kind === "pane_action") {
      const rid = str(p, "approval_request_id");
      const rule = str(p, "mode_rule");
      const mode = str(p, "mode");
      if (rid && (rule === "operator_confirm" || rule === "operator_fallback" || (p.irreversible === true && (mode === "operator" || mode === "supervisor")))) {
        st.marks.set(rid, { cls: str(p, "irreversible_class") ?? "none", ...(str(p, "mission_id") ? { mission_id: str(p, "mission_id")! } : {}), ...(str(p, "task_id") ? { task_id: str(p, "task_id")! } : {}), ...(ev.node_id ? { node: ev.node_id } : {}) });
        if (st.infos.has(rid)) addRow(st, rid, out, ctx, opts);
      }
    } else if (ev.kind === "approval_requested") {
      const rid = str(p, "request_id");
      if (!rid) return;
      const task_id = str(p, "task_id");
      const t = task_id ? ctx.task(task_id) : null;
      const requested = str(p, "requested_at") ?? str(p, "at") ?? ev.ts ?? "";
      const ms = Date.parse(requested);
      const minion = bare(str(p, "minion") ?? t?.minion ?? (t?.assignee.startsWith("minion:") ? t.assignee : undefined) ?? ev.node_id ?? "overlord");
      const mission_id = str(p, "mission_id") ?? t?.mission_id ?? undefined;
      st.infos.set(rid, {
        ...(mission_id ? { mission_id } : {}),
        minion,
        what: str(p, "digest") ?? str(p, "summary") ?? str(p, "reason") ?? "",
        expires_at: str(p, "expires_at") ?? (Number.isFinite(ms) ? new Date(ms + DEFAULT_TTL_MS).toISOString() : ""),
        event: ev,
      });
      if (st.marks.has(rid)) addRow(st, rid, out, ctx, opts);
    } else if (ev.kind === "approval_decided" || ev.kind === "approval_expired") {
      const rid = str(p, "request_id");
      const card = rid ? st.orderOf.get(rid) : undefined;
      const row = card?.rows.find((r) => r.request_id === rid);
      if (card && row) {
        // The core's approval_decided payload (audit.Approval) has no decision field: a deny is recorded with reason "denied" (broker Decide).
        const d = (str(p, "decision") ?? str(p, "outcome") ?? str(p, "reason") ?? "").toLowerCase();
        row.state = ev.kind === "approval_expired" ? "expired" : d.startsWith("deny") || d === "denied" ? "denied" : "approved";
        refresh(card);
      }
    }
    // Replace the single approval messages already pushed for grouped rows.
    for (let i = out.length - 1; i >= 0; i--) if (suppressed(st, out[i]!)) out.splice(i, 1);
  }

  return { project };
}
