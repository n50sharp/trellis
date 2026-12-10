// T112 step 2: the owner confirms or overrides the goal judgement (E36-S06).
// Specification references:
// - specs/009-missions/spec.md scenario 7 (mission_goal_confirmed / mission_goal_overridden, actor human:<login>;
//   the mission ends done, or failed when a criterion is judged unmet and not overridden), design decisions 3 and
//   10 (`done` requires the goal judgement; `failed` is a deliberate end state)
// - specs/009-missions/tasks.md T112: POST /mission/api/<id>/confirm and /override {criterion?, verdict, note}
//
// The book is a replayable projection of the three judgement kinds: the latest judgement per mission with the
// owner's overrides applied. v0.11.1 (D45/D48, Cheng 30 Nov): a mission with no goals, or whose goals are all met,
// ends done by itself (actor overlord; turn.ts finishByItself, GoalJudge.finishByItself). It waits for the owner only
// when a goal is unmet or unclear:
// - confirm appends mission_goal_confirmed and moves judging -> done when every row is met (or there are none), else -> failed;
// - override {criterion, verdict} flips one row (the mission stays judging until confirm);
// - override {verdict} without a criterion sets every row and ends the mission like confirm.
// - GET /mission/api/<id>/judgement shows the rows, the outcome and whether the owner has to act.
// v1.1.1 D19 (R195, Cheng 10 Dec: "I should be able to say the mission is successful thru the chat agent"): ownerConfirm is the override
// {verdict: met} the owner gives in the mission's chat ("the mission is done"): one mission_goal_confirmed {verdict: met, way: owner} sets
// every row met and ends the mission done, also before the judge's turn has answered (the owner's own judgement is written first).

import type http from "node:http";
import { CoreError, type ErrorCode, type LedgerAppendEventInput } from "@trellis/aux-sdk";

import type { AppendFn } from "../store/api.ts";
import { VERDICTS, allGoalsMet, finishByItself, type JudgeMissionsPort, type JudgementRow, type Verdict } from "./turn.ts";

export const JUDGE_EVENT_KINDS = ["mission_goal_judgement", "mission_goal_confirmed", "mission_goal_overridden"] as const;

export interface JudgeEvent {
  kind: string;
  event_id: string;
  seq: number;
  payload: Record<string, unknown>;
}

export interface CurrentJudgement {
  mission_id: string;
  judgement_id: string;
  event_id: string;
  rows: JudgementRow[];
  /** Set once the owner ended it. */
  outcome?: "done" | "failed";
  by?: string;
}

function fail(code: ErrorCode, message: string): CoreError {
  return new CoreError({ code, message });
}

/** Replayable projection: the latest judgement per mission, overrides applied. */
export class JudgementBook {
  private readonly cur = new Map<string, CurrentJudgement>();

  apply(ev: JudgeEvent): boolean {
    const p = ev.payload ?? {};
    const mission_id = typeof p.mission_id === "string" ? p.mission_id : "";
    if (!mission_id) return false;
    if (ev.kind === "mission_goal_judgement") {
      const rows = Array.isArray(p.criteria) ? (p.criteria as JudgementRow[]).map((r) => ({ ...r, evidence_refs: [...(r.evidence_refs ?? [])] })) : [];
      this.cur.set(mission_id, { mission_id, judgement_id: String(p.judgement_id ?? ev.event_id), event_id: ev.event_id, rows });
      return true;
    }
    const j = this.cur.get(mission_id);
    if (!j || p.judgement_id !== j.judgement_id) return false;
    // R195: the owner's word in the chat confirms with a verdict: it sets every row like an override without a criterion
    if (ev.kind === "mission_goal_overridden" || (ev.kind === "mission_goal_confirmed" && VERDICTS.includes(p.verdict as Verdict))) {
      const verdict = p.verdict as Verdict;
      for (const r of j.rows) if (p.criterion === undefined || r.criterion === p.criterion) r.verdict = verdict;
    }
    if (typeof p.outcome === "string") {
      j.outcome = p.outcome as "done" | "failed";
      if (typeof p.by === "string") j.by = p.by;
    }
    return ev.kind === "mission_goal_confirmed" || ev.kind === "mission_goal_overridden";
  }

  get(mission_id: string): CurrentJudgement | null {
    const j = this.cur.get(mission_id);
    return j ? structuredClone(j) : null;
  }
}

export interface GoalJudgeOptions {
  missions: JudgeMissionsPort;
  append: AppendFn;
  book?: JudgementBook;
  now?: () => Date;
}

export interface OverrideParams {
  criterion?: number;
  verdict: Verdict;
  note?: string;
}

export interface OwnerResult {
  mission_id: string;
  judgement_id: string;
  rows: JudgementRow[];
  /** The mission state after the action. */
  state: "judging" | "done" | "failed";
}

export interface JudgementView {
  judgement_id: string;
  rows: { criterion: number; text: string; verdict: Verdict }[];
  outcome: "done" | "failed" | null;
  state: string;
  waiting_for_owner: boolean;
}

export function outcomeOf(rows: JudgementRow[]): "done" | "failed" {
  return allGoalsMet(rows) ? "done" : "failed"; // no rows (no goals set) is done too
}

export class GoalJudge {
  readonly book: JudgementBook;
  private readonly o: GoalJudgeOptions;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(opts: GoalJudgeOptions) {
    this.o = opts;
    this.book = opts.book ?? new JudgementBook();
  }

  /** The open judgement of a judging mission (the owner must act on it). */
  private open(mission_id: string, by: string): CurrentJudgement {
    if (!/^human:.+/.test(by)) throw fail("E_UNAUTHENTICATED", "owner action needs actor human:<login>");
    const { mission } = this.o.missions.get({ mission_id });
    const j = this.book.get(mission_id);
    if (!j) throw fail("E_NOT_FOUND", `mission ${mission_id} has no goal judgement`);
    if (mission.state !== "judging" || j.outcome) throw fail("E_CONFLICT", `mission ${mission_id} is ${mission.state}, not judging`);
    return j;
  }

  /**
   * D45/D48: ends a judging mission by itself when its latest judgement has no rows or every row met (no owner needed).
   * "done" it ended; "waiting" a goal is unmet or unclear; "none" nothing open (not judging, no judgement, or already ended).
   */
  finishByItself(mission_id: string): Promise<"done" | "waiting" | "none"> {
    return this.serial(async () => {
      const j = this.book.get(mission_id);
      if (!j || j.outcome) return "none";
      if (this.o.missions.get({ mission_id }).mission.state !== "judging") return "none";
      if (!allGoalsMet(j.rows)) return "waiting";
      await finishByItself(
        { missions: this.o.missions, append: this.o.append, onEvent: (ev) => void this.book.apply(ev), ...(this.o.now ? { now: this.o.now } : {}) },
        mission_id,
        j.judgement_id,
        j.rows,
      );
      return "done";
    });
  }

  /** GET /mission/api/<id>/judgement: the latest judgement as the Operation page shows it. */
  view(mission_id: string): JudgementView {
    const j = this.book.get(mission_id);
    if (!j) throw fail("E_NOT_FOUND", `mission ${mission_id} has no goal judgement`);
    const state = this.o.missions.get({ mission_id }).mission.state;
    return {
      judgement_id: j.judgement_id,
      rows: j.rows.map((r) => ({ criterion: r.criterion, text: r.text, verdict: r.verdict })),
      outcome: j.outcome ?? null,
      state,
      waiting_for_owner: state === "judging" && !j.outcome && !allGoalsMet(j.rows),
    };
  }

  /** POST /mission/api/<id>/confirm {note?}: the owner accepts the judgement; done when every row is met. */
  confirm(mission_id: string, p: { note?: string }, by: string): Promise<OwnerResult> {
    return this.serial(async () => {
      const j = this.open(mission_id, by);
      return this.end(j, "mission_goal_confirmed", { ...(p.note ? { note: p.note } : {}) }, by);
    });
  }

  /**
   * v1.1.1 D19 (R195): the owner says the mission is done in its chat: every goal is met by the owner's word (actor human:<login>). A judging
   * mission whose judge has not answered yet gets the owner's own judgement first (its goals, each met), so the end needs no model turn.
   * Appends mission_goal_confirmed {verdict: met, way: owner, outcome: done} and moves judging -> done ("goal confirmed by the owner").
   */
  ownerConfirm(mission_id: string, p: { note?: string }, by: string): Promise<OwnerResult> {
    return this.serial(async () => {
      if (!/^human:.+/.test(by)) throw fail("E_UNAUTHENTICATED", "owner action needs actor human:<login>");
      const { mission } = this.o.missions.get({ mission_id });
      if (mission.state !== "judging") throw fail("E_CONFLICT", `mission ${mission_id} is ${mission.state}, not judging`);
      let j = this.book.get(mission_id);
      if (j?.outcome) throw fail("E_CONFLICT", `mission ${mission_id} already ended ${j.outcome}`);
      if (!j) {
        const rows: JudgementRow[] = (mission.success_criteria ?? []).map((text, n) => ({ criterion: n + 1, text, verdict: "met", evidence_refs: [], reason: "the owner said the mission is done" }));
        const at = (this.o.now ?? (() => new Date()))();
        await this.record("mission_goal_judgement", {
          mission_id,
          judgement_id: `j-owner-${at.getTime().toString(36)}`,
          criteria: rows,
          text: `goal judgement by the owner: the mission is done (${rows.length}/${rows.length} criteria met).`,
          actions: [],
          by,
        });
        j = this.book.get(mission_id)!;
      }
      const rows = j.rows.map((r) => ({ ...r, verdict: "met" as Verdict }));
      await this.record("mission_goal_confirmed", { mission_id, judgement_id: j.judgement_id, verdict: "met", way: "owner", ...(p.note ? { note: p.note } : {}), outcome: "done", by });
      await this.o.missions.transition({ mission_id, to: "done", reason: "goal confirmed by the owner", by });
      return { mission_id, judgement_id: j.judgement_id, rows, state: "done" };
    });
  }

  /** POST /mission/api/<id>/override {criterion?, verdict, note}. */
  override(mission_id: string, p: OverrideParams, by: string): Promise<OwnerResult> {
    return this.serial(async () => {
      const j = this.open(mission_id, by);
      if (!VERDICTS.includes(p.verdict)) throw fail("E_BAD_REQUEST", "verdict must be met, unmet or unknown");
      if (p.criterion !== undefined && !j.rows.some((r) => r.criterion === p.criterion)) {
        throw fail("E_BAD_REQUEST", `criterion ${String(p.criterion)} is not in the judgement`);
      }
      const extra: Record<string, unknown> = { verdict: p.verdict, ...(p.note ? { note: p.note } : {}) };
      if (p.criterion === undefined) return this.end(j, "mission_goal_overridden", extra, by);
      await this.record("mission_goal_overridden", { mission_id, judgement_id: j.judgement_id, criterion: p.criterion, ...extra, by });
      const after = this.book.get(mission_id)!;
      return { mission_id, judgement_id: j.judgement_id, rows: after.rows, state: "judging" };
    });
  }

  private async end(j: CurrentJudgement, kind: string, extra: Record<string, unknown>, by: string): Promise<OwnerResult> {
    const rows = kind === "mission_goal_overridden" ? j.rows.map((r) => ({ ...r, verdict: extra.verdict as Verdict })) : j.rows;
    const outcome = outcomeOf(rows);
    await this.record(kind, { mission_id: j.mission_id, judgement_id: j.judgement_id, ...extra, outcome, by });
    const unmet = rows.filter((r) => r.verdict !== "met").map((r) => r.criterion);
    const reason = outcome === "done" ? "goal confirmed: every criterion met" : `goal not met: criteria ${unmet.join(", ")}`;
    await this.o.missions.transition({ mission_id: j.mission_id, to: outcome, reason, by });
    return { mission_id: j.mission_id, judgement_id: j.judgement_id, rows: this.book.get(j.mission_id)!.rows, state: outcome };
  }

  private async record(kind: string, payload: Record<string, unknown>): Promise<void> {
    const body = { ...payload, at: (this.o.now ?? (() => new Date()))().toISOString() };
    const ev: LedgerAppendEventInput = { kind: kind as LedgerAppendEventInput["kind"], payload: body, sensitivity: "internal" };
    const [r] = await this.o.append([ev]);
    if (!r) throw fail("E_INTERNAL", `ledger.append returned no receipt for ${kind}`);
    this.book.apply({ kind, event_id: r.event_id, seq: r.seq, payload: body });
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }
}

// --- HTTP: mounted ahead of the /mission/ routes by the wiring card (web/routes.ts is not this card's file). ---

const STATUS: Record<string, number> = { E_BAD_REQUEST: 400, E_UNAUTHENTICATED: 401, E_NOT_FOUND: 404, E_CONFLICT: 409 };

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

async function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    throw fail("E_BAD_REQUEST", "invalid JSON body");
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) throw fail("E_BAD_REQUEST", "JSON body must be an object");
  return v as Record<string, unknown>;
}

const JUDGE_RE = /^\/mission\/api\/([^/]+)\/(confirm|override|judgement)$/;

/** Serve GET /mission/api/<id>/judgement and POST .../confirm and /override; false when the path is not one. Actor human:<login> from Trellis-Login. */
export async function handleJudgeHttp(judge: GoalJudge, req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
  const m = JUDGE_RE.exec(new URL(req.url || "/", "http://mission.local").pathname);
  if (!m) return false;
  try {
    if (m[2] === "judgement") {
      if (req.method !== "GET") throw fail("E_BAD_REQUEST", "method not allowed");
      json(res, 200, judge.view(decodeURIComponent(m[1]!)));
      return true;
    }
    if (req.method !== "POST") throw fail("E_BAD_REQUEST", "method not allowed");
    const login = req.headers["trellis-login"];
    if (typeof login !== "string" || login.trim() === "") throw fail("E_UNAUTHENTICATED", "no owner login");
    const by = `human:${login.trim()}`;
    const mission_id = decodeURIComponent(m[1]!);
    const b = await readBody(req);
    const note = typeof b.note === "string" && b.note !== "" ? { note: b.note } : {};
    if (m[2] === "confirm") {
      json(res, 200, await judge.confirm(mission_id, note, by));
    } else {
      const crit = b.criterion === undefined || b.criterion === null ? {} : { criterion: Number(b.criterion) };
      json(res, 200, await judge.override(mission_id, { ...crit, verdict: b.verdict as Verdict, ...note }, by));
    }
    return true;
  } catch (err) {
    const code = err && typeof err === "object" && "code" in err && typeof err.code === "string" ? err.code : "E_INTERNAL";
    json(res, STATUS[code] ?? 500, { error: { code, message: err instanceof Error ? err.message : code, retryable: false } });
    return true;
  }
}
