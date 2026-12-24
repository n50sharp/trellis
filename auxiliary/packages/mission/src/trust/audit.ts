// GET /mission/api/<id>/audit (spec 012 HTTP shapes, Audit categories).
// Read side over the overlord ledger (minion events arrive there as imported events with their own node_id and hash).
import type http from "node:http";
import { sendJson } from "../http.ts";

export type AuditCategory = "observations" | "orders" | "overrides" | "executions";

export interface AuditRow {
  category: AuditCategory;
  ts: string;
  seq: number;
  node_id: string;
  imported: boolean;
  actor: string;
  kind: string;
  summary: string;
  mode?: string;
  mode_rule?: string;
  hash: string;
  /** kind "terminal" rows (spec 015 scenario 6): one row per request_id, never any command output. */
  request_id?: string;
  machine?: string;
  command?: string;
  state?: "requested" | "approved" | "denied" | "expired" | "done";
  decision?: string;
  exit_code?: number;
  bytes?: number;
  result_actor?: string;
  /** Desktop step audit fields (v1.4.0 cu11, design 6.5): hashes and counts only, never typed text. */
  tier?: string;
  app_id?: string;
  verb?: string;
  route?: string;
  level?: number;
  point?: { x: number; y: number };
  ref?: string;
  target_type?: string;
  target_name_sha256?: string;
  sensitive_class?: string;
  approval_ticket_id?: string;
  before_shot_sha256?: string;
  after_shot_sha256?: string;
  chars?: number;
}

/** Ports: both optional lookups; the mission window and task ids only widen what counts as "this mission". */
export interface AuditDeps {
  query: (params: Record<string, unknown>) => Promise<unknown>;
  verify: () => Promise<unknown>;
  /** ledger.read: the only call that serves imported (minion) events, via filter.imported. */
  read?: (params: Record<string, unknown>) => Promise<unknown>;
  /** ledger.head: {seq, hash}. */
  head?: () => Promise<unknown>;
  missions?: { get?: (id: string) => unknown | Promise<unknown> } | unknown;
  tasks?: { listIds?: (missionId: string) => string[] | Promise<string[]> } | unknown;
}

const CATEGORY_KINDS: Record<AuditCategory, string[]> = {
  observations: ["pane_observed", "pane_opened", "pane_closed"],
  orders: [
    "mission_created", "mission_planned", "mission_state_change", "mission_msg", "task_assigned",
    "approval_decided", "mission_recommendation", "mission_recommendation_done",
    "mission_goal_judgement", "mission_goal_confirmed",
  ],
  overrides: ["mission_mode_set", "lease_change", "steer", "stop_set", "stop_cleared", "approval_decided", "approval_expired", "mission_goal_overridden"],
  executions: ["pane_action", "op_called", "terminal_requested", "terminal_decided", "terminal_result"],
};
const TERMINAL_KINDS = ["terminal_requested", "terminal_decided", "terminal_result"];
const CATEGORIES = Object.keys(CATEGORY_KINDS) as AuditCategory[];
export const AUDIT_CAP = 5000;
const PAGE = 1000;

interface Ev {
  seq: number; node_id?: string; ts: string; kind: string; principal?: string; hash?: string;
  imported?: number; payload?: Record<string, unknown>;
}

const str = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));
const isHuman = (e: Ev): boolean => /^(human|owner|user|admin)/.test(e.principal ?? "") || e.payload?.actor_kind === "human";

/** approval_decided carries no decision field (audit.Approval); read decision/state when a writer adds one, else the reason. */
function decision(p: Record<string, unknown>): "approve" | "deny" {
  const d = str(p.decision ?? p.state ?? p.outcome).toLowerCase();
  if (/den|reject/.test(d)) return "deny";
  if (/appro|grant/.test(d)) return "approve";
  return /den|reject/i.test(str(p.reason)) ? "deny" : "approve";
}

function classify(e: Ev, wanted: AuditCategory | undefined): AuditCategory | undefined {
  const p = e.payload ?? {};
  const fits = (c: AuditCategory): boolean => CATEGORY_KINDS[c].includes(e.kind) && (!wanted || wanted === c);
  let cat: AuditCategory | undefined;
  switch (e.kind) {
    case "pane_observed": case "pane_opened": case "pane_closed": cat = "observations"; break;
    case "pane_action": case "op_called": cat = "executions"; break;
    case "mission_created": case "mission_planned": case "task_assigned":
    case "mission_goal_judgement": case "mission_goal_confirmed":
    case "mission_recommendation": case "mission_recommendation_done": cat = "orders"; break;
    case "mission_goal_overridden": cat = "overrides"; break;
    case "mission_state_change": case "mission_msg": cat = isHuman(e) ? "orders" : undefined; break;
    case "approval_decided":
      cat = decision(p) === "deny" ? "overrides" : isHuman(e) ? "orders" : undefined; break;
    case "lease_change": cat = p.to === "human" || p.from === "human" || p.holder === "human" ? "overrides" : undefined; break;
    case "mission_mode_set": case "steer": case "stop_set": case "stop_cleared": case "approval_expired": cat = "overrides"; break;
  }
  return cat && fits(cat) ? cat : undefined;
}

/** Plain words for the goal check rows (who and when are the actor and time columns). */
function goalSummary(e: Ev): string | undefined {
  const p = e.payload ?? {};
  if (e.kind === "mission_goal_confirmed") {
    if (str(p.by).startsWith("human:") || isHuman(e)) {
      return p.outcome === "failed" ? "Owner confirmed the goals (not all met, mission failed)" : "Owner confirmed the goals";
    }
    return p.note === "no success goals" ? "No goals set - finished by itself" : "Goals met - finished by itself";
  }
  if (e.kind === "mission_goal_overridden") {
    const what = p.criterion === undefined ? "all goals" : `goal ${str(p.criterion)}`;
    return `Owner changed the goal result: ${what} set to ${str(p.verdict) || "a new result"}`;
  }
  if (e.kind === "mission_goal_judgement") {
    const rows = Array.isArray(p.criteria) ? (p.criteria as { verdict?: unknown }[]) : [];
    if (rows.length === 0) return "Goals checked: no goals set";
    return `Goals checked: ${rows.filter((r) => r.verdict === "met").length} of ${rows.length} met`;
  }
  return undefined;
}

const hasPoint = (v: unknown): v is { x: number; y: number } =>
  typeof v === "object" && v !== null && Number.isFinite(Number((v as { x?: unknown }).x)) && Number.isFinite(Number((v as { y?: unknown }).y));

const isDesktopEvent = (e: Ev): boolean => {
  if (e.kind === "op_called") return true;
  const p = e.payload ?? {};
  return p.tier === "UIA" || p.app_id != null || p.target_name_sha256 != null || p.before_shot_sha256 != null || p.after_shot_sha256 != null || p.sensitive_class != null || p.approval_ticket_id != null;
};

/** Allowlisted desktop audit fields only: never copies raw typed text or values. */
function desktopFields(p: Record<string, unknown>): Partial<AuditRow> {
  return {
    ...(p.tier != null ? { tier: str(p.tier) } : {}),
    ...(p.app_id != null ? { app_id: str(p.app_id) } : {}),
    ...(p.verb != null ? { verb: str(p.verb) } : {}),
    ...(p.route != null ? { route: str(p.route) } : {}),
    ...(p.level != null && Number.isFinite(Number(p.level)) ? { level: Number(p.level) } : {}),
    ...(hasPoint(p.point) ? { point: { x: Number(p.point.x), y: Number(p.point.y) } } : {}),
    ...(p.ref != null ? { ref: str(p.ref) } : {}),
    ...(p.target_type != null ? { target_type: str(p.target_type) } : {}),
    ...(p.target_name_sha256 != null ? { target_name_sha256: str(p.target_name_sha256) } : {}),
    ...(p.sensitive_class != null ? { sensitive_class: str(p.sensitive_class) } : {}),
    ...(p.approval_ticket_id != null ? { approval_ticket_id: str(p.approval_ticket_id) } : {}),
    ...(p.before_shot_sha256 != null ? { before_shot_sha256: str(p.before_shot_sha256) } : {}),
    ...(p.after_shot_sha256 != null ? { after_shot_sha256: str(p.after_shot_sha256) } : {}),
    ...(p.chars != null && Number.isFinite(Number(p.chars)) ? { chars: Number(p.chars) } : {}),
  };
}

/** Plain words for desktop step rows: hashes and counts only, never raw text or values. */
function desktopSummary(e: Ev): string | undefined {
  if (!isDesktopEvent(e)) return undefined;
  const p = e.payload ?? {};
  const bits: string[] = [];
  if (p.verb != null) bits.push(str(p.verb));
  if (p.app_id != null) bits.push(str(p.app_id));
  if (p.route != null || p.level != null) {
    bits.push([p.route != null ? str(p.route) : "", p.level != null ? `L${str(p.level)}` : ""].filter(Boolean).join(" "));
  }
  if (hasPoint(p.point)) bits.push(`@${Number(p.point.x)},${Number(p.point.y)}`);
  if (p.ref != null) bits.push(`ref ${str(p.ref)}`);
  if (p.target_type != null || p.target_name_sha256 != null) {
    const h = p.target_name_sha256 != null ? `#${str(p.target_name_sha256).slice(0, 12)}` : "";
    bits.push([p.target_type != null ? str(p.target_type) : "", h].filter(Boolean).join(" "));
  }
  if (p.sensitive_class != null) bits.push(`class ${str(p.sensitive_class)}`);
  if (p.approval_ticket_id != null) bits.push(`ticket ${str(p.approval_ticket_id)}`);
  if (p.chars != null) bits.push(`${str(p.chars)} chars`);
  if (p.before_shot_sha256 != null) bits.push(`before ${str(p.before_shot_sha256).slice(0, 12)}`);
  if (p.after_shot_sha256 != null) bits.push(`after ${str(p.after_shot_sha256).slice(0, 12)}`);
  if (p.result != null) bits.push(`result ${str(p.result)}`);
  const head = e.kind === "op_called" && p.tier === "UIA" ? "desktop act" : e.kind.replace(/_/g, " ");
  return `${head}${bits.length ? ": " + bits.join(", ") : ""}`;
}

function summarize(e: Ev): string {
  const p = e.payload ?? {};
  const goal = goalSummary(e);
  if (goal) return goal;
  const desktop = desktopSummary(e);
  if (desktop) return desktop;
  const bits = ["mission_id", "task_id", "pane_id", "action", "result", "mode", "to", "decision", "text", "note"]
    .filter((k) => p[k] != null && typeof p[k] !== "object")
    .map((k) => `${k.replace("_", " ")} ${str(p[k])}`);
  return `${e.kind.replace(/_/g, " ")}${bits.length ? ": " + bits.join(", ") : ""}`;
}

/** request_id joins requested -> decided -> result into one row (a result without a request still shows). */
function terminalRow(id: string, evs: Ev[]): AuditRow {
  evs.sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts) || a.seq - b.seq);
  const of = (k: string): Ev | undefined => evs.findLast((e) => e.kind === k);
  const req = of("terminal_requested"), dec = of("terminal_decided"), res = of("terminal_result");
  const last = evs[evs.length - 1]!;
  const d = dec ? str(dec.payload?.decision) : "";
  const state: NonNullable<AuditRow["state"]> = res ? "done" : d === "deny" ? "denied" : d === "expire" ? "expired" : d ? "approved" : "requested";
  const decision = d || (res ? str(res.payload?.decision) : "");
  const machine = str(req?.payload?.node ?? res?.payload?.node ?? dec?.payload?.node);
  const command = req ? str(req.payload?.command) : "";
  const actorEv = req ?? dec ?? res!;
  const actor = str(actorEv.principal) || (actorEv.payload?.by ? `human:${str(actorEv.payload.by)}` : "");
  const rp = res?.payload ?? {};
  return {
    category: "executions", ts: last.ts, seq: last.seq, node_id: machine || str(last.node_id),
    imported: (last.imported ?? 0) > 0, actor, kind: "terminal",
    summary: `terminal ${command ? "`" + command + "` " : ""}${state}${decision && decision !== state ? " (" + decision + ")" : ""}` +
      (res && rp.exit_code != null ? `, exit ${str(rp.exit_code)}` : "") + (res && rp.bytes != null ? `, ${str(rp.bytes)} bytes` : ""),
    hash: str(last.hash), request_id: id, machine, ...(req ? { command } : {}), state,
    ...(decision ? { decision } : {}),
    ...(res && rp.exit_code != null ? { exit_code: Number(rp.exit_code) } : {}),
    ...(res && rp.bytes != null ? { bytes: Number(rp.bytes) } : {}),
    ...(res ? { result_actor: str(res.principal) } : {}),
  };
}

const q = (s: string): string => (/[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
const COLS = ["category", "ts", "seq", "node_id", "imported", "actor", "kind", "summary", "mode", "mode_rule", "hash"] as const;

export function auditCsv(rows: AuditRow[]): string {
  return [COLS.join(","), ...rows.map((r) => COLS.map((c) => q(str((r as unknown as Record<string, unknown>)[c]))).join(","))].join("\n") + "\n";
}

export async function handleAudit(deps: AuditDeps, req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const url = new URL(req.url ?? "/", "http://x");
  const m = /^\/mission\/api\/([^/]+)\/audit$/.exec(url.pathname);
  const missionId = m ? decodeURIComponent(m[1]!) : "";
  const cat = url.searchParams.get("category") ?? undefined;
  if (cat && !CATEGORIES.includes(cat as AuditCategory)) return sendJson(res, 400, { error: { code: "E_BAD_REQUEST", message: "unknown category" } });
  const wanted = cat as AuditCategory | undefined;
  const since = url.searchParams.get("since") ?? undefined;
  const until = url.searchParams.get("until") ?? undefined;
  const csv = url.searchParams.get("format") === "csv";

  const kinds = [...new Set((wanted ? [wanted] : CATEGORIES).flatMap((c) => CATEGORY_KINDS[c]))];
  const getM = (deps.missions as { get?: (id: string) => unknown } | undefined)?.get;
  const info = ((getM ? await getM.call(deps.missions, missionId) : undefined) ?? {}) as Record<string, unknown>;
  const listIds = (deps.tasks as { listIds?: (id: string) => string[] | Promise<string[]> } | undefined)?.listIds;
  const taskIds = new Set<string>(listIds ? await listIds.call(deps.tasks, missionId) : []);
  const paneIds = new Set<string>();
  // a mission row has created_at and updated_at only; without the row no stop event is attributed
  const winFrom = Date.parse(str(info.created_at)) || Infinity;
  const winTo = Date.parse(str(info.updated_at)) || -Infinity;

  const events: Ev[] = [];
  let afterSeq = 0, more = false;
  const inRange = (e: Ev): boolean => (!since || e.ts >= since) && (!until || e.ts <= until);
  while (events.length < AUDIT_CAP) {
    const page = (await deps.query({ types: kinds, since, until, after_seq: afterSeq, limit: PAGE })) as
      { events?: Ev[]; next_after_seq?: number; has_more?: boolean };
    events.push(...(page.events ?? []));
    more = !!page.has_more;
    if (!more || !page.next_after_seq) break;
    afterSeq = page.next_after_seq;
  }

  // imported minion events live apart from local ones: only ledger.read with filter.imported serves them (cursor = import_seq)
  if (deps.read) {
    let from = 1, got = 0;
    for (;;) {
      const page = (await deps.read({ from_seq: from, limit: 500, filter: { imported: true, kinds } })) as
        { events?: (Ev & { import_seq?: number })[] };
      const evs = page.events ?? [];
      for (const e of evs) { if (inRange(e)) { events.push({ ...e, imported: e.imported || 1 }); got++; } }
      if (evs.length < 500) break;
      if (got >= AUDIT_CAP) { more = true; break; }
      from = (evs[evs.length - 1]!.import_seq ?? from) + 1;
    }
  }

  // first pass learns this mission's pane ids, second keeps the events
  for (const e of events) {
    const p = e.payload ?? {};
    if (p.mission_id === missionId && p.pane_id) paneIds.add(str(p.pane_id));
    if (p.mission_id === missionId && p.task_id) taskIds.add(str(p.task_id));
  }
  const rows: AuditRow[] = [];
  const terminal = new Map<string, Ev[]>();
  for (const e of events) {
    const p = e.payload ?? {};
    if (TERMINAL_KINDS.includes(e.kind)) {
      // not tied to a mission: every mission's audit and the unscoped export show it; category executions only
      if (wanted && wanted !== "executions") continue;
      const id = str(p.request_id);
      terminal.set(id, [...(terminal.get(id) ?? []), e]);
      continue;
    }
    const t = Date.parse(e.ts);
    const mine = p.mission_id === missionId || str(p.request_id).startsWith(`order:${missionId}:`) || (p.task_id != null && taskIds.has(str(p.task_id))) ||
      (p.pane_id != null && paneIds.has(str(p.pane_id))) ||
      ((e.kind === "stop_set" || e.kind === "stop_cleared") && t >= winFrom && t <= winTo);
    const category = mine ? classify(e, wanted) : undefined;
    if (!category) continue;
    rows.push({
      category, ts: e.ts, seq: e.seq, node_id: str(e.node_id), imported: (e.imported ?? 0) > 0,
      actor: (e.kind.startsWith("mission_goal_") ? str(p.by) : "") || str(e.principal), kind: e.kind, summary: summarize(e),
      ...(p.mode != null ? { mode: str(p.mode) } : {}), ...(p.mode_rule != null ? { mode_rule: str(p.mode_rule) } : {}),
      ...(isDesktopEvent(e) ? desktopFields(p) : {}),
      hash: str(e.hash),
    });
  }
  for (const [id, evs] of terminal) rows.push(terminalRow(id, evs));
  // imported events keep their origin's seq, so order by time with seq as tiebreak
  rows.sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts) || b.seq - a.seq);
  if (rows.length > AUDIT_CAP) { rows.length = AUDIT_CAP; more = true; }

  if (csv) {
    res.writeHead(200, { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="audit-${missionId}.csv"` });
    res.end(auditCsv(rows));
    return;
  }
  const v = ((await deps.verify()) ?? {}) as { ok?: boolean; head_seq?: number };
  const h = deps.head ? ((await deps.head()) ?? {}) as { seq?: number } : {};
  const head = h.seq ?? v.head_seq ?? 0;
  sendJson(res, 200, {
    mission_id: missionId,
    verified: { ok: v.ok === true, head_seq: head, checked_at: new Date().toISOString() },
    rows, has_more: more,
  });
}
