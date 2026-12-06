// Card t_05039a98 (R50): the owner gives a machine agent a job in Agent Chat; this keeps the jobs that watch.
// A watch job re-checks every N minutes (default 5), ONE check at a time across all jobs, through the machine's own
// agent (the R49 agent_turn route, so its normal tools and approvals apply). It posts into the SAME chat only when the
// condition is met, and as a finding of the mission (so the mission agent's brief shows it). It stops when the owner
// says stop, the mission ends, or `until` is reached. The jobs live in a JSON file in the aux state dir, so an aux
// restart picks them up again (load() reschedules from each job's next_at).
import fs from "node:fs/promises";
import path from "node:path";
import { atomicWriteJson } from "../../../tools/src/atomic_file.ts";
import { applyThreshold, extractValue, parsePlan, planPrompt, readingLabel, reduceReading, thresholdStatus, type CheckPlan, type PlanRead, type Reading } from "../fast/checkplan.ts";

export const DEFAULT_EVERY_MINUTES = 5;
const RENOTIFY_CHECKS = 12; // a condition that stays met is repeated about once an hour at the default pace

export interface WorkJob {
  id: string;
  mission_id: string;
  task_id: string;
  /** Chat history the job was given in; alerts are posted there. */
  session_id: string;
  node: string;
  machine_name: string;
  instruction: string;
  steps?: string[];
  report_when: string;
  every_minutes: number;
  /** ms since epoch */
  until?: number;
  next_at: number;
  state: "watching" | "stopped";
  stop_reason?: string;
  met: boolean;
  checks: number;
  since_alert: number;
  last_status?: string;
  last_check_at?: number;
  /** R76: the check plan written once when the job was added (a learned read op and a rule in code); absent = every tick is an agent turn. */
  plan?: CheckPlan;
  /** R76: the plan was asked for (or could not be); it is never asked for twice. */
  plan_tried?: boolean;
  /** R76: failed quick reads in a row; the third drops the plan. */
  plan_fails?: number;
  /** R76: checks in a row the threshold has held. */
  plan_streak?: number;
  /** R76: a plain reason there is no plan (shown to whoever reads the job). */
  plan_note?: string;
}

/** R76: the settings of the fast path, as fast.json says (the caller's reader; re-read at every use). */
export interface QuickSettings {
  mode: "off" | "shadow" | "on";
  readings: "off" | "reduced";
}

/** What a quick read gives back: the op's answer data, or why it did not work. */
export type QuickRead = { ok: true; data: unknown; stale?: boolean } | { ok: false; reason: string };

/**
 * R76: what the quick check needs of the machine and of JEV. It replaces a DECISION only: a read still goes through the same
 * tool, principal, trust mode and approvals as the agent's own (the wiring calls the machine's op runner).
 */
export interface QuickPort {
  settings(): QuickSettings;
  /** Can a quick read run on this job's machine? (The main machine only today: no fleet route carries an app op to a minion.) */
  canRead(job: WorkJob): boolean | Promise<boolean>;
  /** Is this a learned op of the machine? */
  knownOp(job: WorkJob, read: PlanRead): Promise<boolean>;
  /** Runs the learned read op and returns its answer. Never throws (a throw counts as a failed read). */
  read(job: WorkJob, read: PlanRead): Promise<QuickRead>;
  /** The decider's yesno (R76 jevcore): only the reduced reading is ever in `state`. */
  yesno(q: { question: string; state: Record<string, unknown>; ids: { mission_id: string; task_id: string; job_id: string } }): Promise<{ p: number } | { fallback: string }>;
  /** One fast_decision audit event (ids, numbers, no words). */
  audit(payload: Record<string, unknown>): void | Promise<void>;
}

/** A JEV answer must be at least this sure (the decider's own confidence floor) before it counts as a verdict. */
const JEV_SURE = 0.85;
/** Failed quick reads in a row after which the job drops its plan for good. */
export const PLAN_MAX_FAILS = 3;

export interface WorkStore {
  read(): Promise<WorkJob[]>;
  write(jobs: WorkJob[]): Promise<void>;
}

export function fileWorkStore(dir: string): WorkStore {
  const file = path.join(dir, "chat-work.json");
  return {
    async read() {
      try { return JSON.parse(await fs.readFile(file, "utf8")) as WorkJob[]; } catch { return []; }
    },
    async write(jobs) {
      await atomicWriteJson(file, jobs);
    },
  };
}

export interface ChatWorkDeps {
  store: WorkStore;
  now: () => number;
  /** setTimeout-like (a fake clock in tests). */
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (t: unknown) => void;
  /** One check on the machine: the agent's raw answer. Throws when the machine does not answer. */
  check: (job: WorkJob, prompt: string) => Promise<string>;
  /** Puts a line in the chat history of `session_id`, named by the agent. */
  post: (job: WorkJob, text: string) => Promise<void>;
  /** Records the alert as a finding of the mission. */
  finding: (job: WorkJob, text: string) => Promise<void>;
  /** Is the mission still going (not done, failed, archived)? */
  missionActive: (mission_id: string) => Promise<boolean>;
  /** Cancels the job's task on its machine. */
  cancelTask?: (job: WorkJob) => Promise<void>;
  onError?: (err: unknown) => void;
  /** R76: the fast path (absent = every tick is an agent turn, as before). */
  quick?: QuickPort;
}

export function parseUntil(until: string | undefined, now: number): number | undefined {
  if (!until) return undefined;
  const span = /^\s*(\d+(?:\.\d+)?)\s*(m|min|mins|minutes?|h|hr|hrs|hours?|d|days?)\s*$/i.exec(until);
  if (span) {
    const n = Number(span[1]);
    const u = span[2]!.toLowerCase();
    return now + n * (u.startsWith("m") ? 60_000 : u.startsWith("h") ? 3_600_000 : 86_400_000);
  }
  const t = Date.parse(until);
  return Number.isFinite(t) ? t : undefined;
}

export function checkPrompt(job: WorkJob): string {
  return [
    `Watch check for the mission job you took: ${job.instruction}`,
    ...(job.steps?.length ? ["Steps:", ...job.steps.map((s, i) => `${i + 1}. ${s}`)] : []),
    `Owner wants to hear when: ${job.report_when}.`,
    "Look now with your normal tools (one quick look, no long run).",
    'Answer with ONE JSON object only: {"met": true|false, "status": "<one short plain line with the numbers you saw>"}. "met" is true only if the condition above is true right now.',
  ].join("\n");
}

function readCheck(raw: string): { met: boolean; status: string } | null {
  const m = /\{[\s\S]*\}/.exec(raw);
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]) as { met?: unknown; status?: unknown };
    if (typeof j.met !== "boolean") return null;
    return { met: j.met, status: typeof j.status === "string" ? j.status.trim() : "" };
  } catch {
    return null;
  }
}

export class ChatWork {
  readonly #d: ChatWorkDeps;
  #jobs: WorkJob[] = [];
  #timer: unknown = null;
  #busy = false;
  #loaded = false;
  #closed = false;
  #waiters: Array<() => void> = [];
  #learning = new Set<Promise<unknown>>();

  constructor(d: ChatWorkDeps) { this.#d = d; }

  /** Reads the saved jobs and schedules the next check (call once at start). */
  async load(): Promise<void> {
    this.#jobs = await this.#d.store.read();
    this.#loaded = true;
    this.#arm();
  }

  jobs(mission_id?: string): WorkJob[] { return this.#jobs.filter((j) => !mission_id || j.mission_id === mission_id); }
  active(mission_id: string, node?: string): WorkJob[] { return this.#jobs.filter((j) => j.state === "watching" && j.mission_id === mission_id && (!node || j.node === node)); }

  async add(p: { mission_id: string; task_id: string; session_id: string; node: string; machine_name: string; instruction: string; steps?: string[]; report_when?: string; every_minutes?: number; until?: string }): Promise<WorkJob> {
    if (!this.#loaded) await this.load();
    const now = this.#d.now();
    const every = Math.max(1, Math.round(p.every_minutes && p.every_minutes > 0 ? p.every_minutes : DEFAULT_EVERY_MINUTES));
    const until = parseUntil(p.until, now);
    const job: WorkJob = {
      id: `w_${now.toString(36)}${this.#jobs.length.toString(36)}`,
      mission_id: p.mission_id, task_id: p.task_id, session_id: p.session_id, node: p.node, machine_name: p.machine_name,
      instruction: p.instruction, ...(p.steps?.length ? { steps: p.steps } : {}), report_when: p.report_when?.trim() || "something needs my attention",
      every_minutes: every, ...(until !== undefined ? { until } : {}), next_at: now + every * 60_000,
      state: "watching", met: false, checks: 0, since_alert: 0,
    };
    this.#jobs.push(job);
    await this.#save();
    this.#arm();
    if (this.#mode() !== "off") this.#learnLater(job);
    return job;
  }

  /** Resolves when every plan turn started by add() is over (tests; the owner never waits for it). */
  async settled(): Promise<void> {
    while (this.#learning.size) await Promise.allSettled([...this.#learning]);
  }

  /** Stops the watching jobs of a mission (of one machine when `node` is given). Returns how many stopped. */
  async stop(mission_id: string, node?: string, reason = "the owner said stop"): Promise<number> {
    const hit = this.active(mission_id, node);
    for (const j of hit) await this.#end(j, reason);
    if (hit.length) { await this.#save(); this.#arm(); }
    return hit.length;
  }

  /** A plain status line per active job of the mission (of one machine when `node` is given); "" when none. */
  status(mission_id: string, node?: string): string {
    return this.active(mission_id, node).map((j) => {
      const seen = j.last_status ? `last look: ${j.last_status}` : "no look yet";
      return `${j.machine_name} is watching "${j.instruction.slice(0, 80)}" every ${j.every_minutes} min (${j.checks} checks, ${seen}; ${j.met ? "the condition is met now" : "the condition is not met"}).`;
    }).join(" ");
  }

  close(): void { this.#closed = true; if (this.#timer) this.#d.clearTimer(this.#timer); this.#timer = null; }

  async #end(j: WorkJob, reason: string): Promise<void> {
    j.state = "stopped";
    j.stop_reason = reason;
    await this.#d.cancelTask?.(j).catch((e) => this.#d.onError?.(e));
  }

  /** R113g (F9): saves chain on one promise, so two saves at once never write the file at the same time; each writes the jobs as they are when its turn comes. */
  #saving: Promise<void> = Promise.resolve();
  #save(): Promise<void> {
    const run = this.#saving.then(() => this.#d.store.write(this.#jobs));
    this.#saving = run.catch(() => {});
    return run;
  }

  #mode(): QuickSettings["mode"] {
    try { return this.#d.quick?.settings().mode ?? "off"; } catch { return "off"; }
  }

  /** One machine turn at a time: the plan turn waits for the check that is running, and a tick waits for the plan turn. */
  async #exclusive(fn: () => Promise<void>): Promise<void> {
    while (this.#busy && !this.#closed) await new Promise<void>((r) => this.#waiters.push(r));
    if (this.#closed) return;
    this.#busy = true;
    try { await fn(); } finally { this.#release(); this.#arm(); }
  }

  #release(): void {
    this.#busy = false;
    const w = this.#waiters;
    this.#waiters = [];
    for (const r of w) r();
  }

  #learnLater(job: WorkJob): void {
    const p: Promise<unknown> = this.#exclusive(async () => { await this.#learn(job); await this.#save(); })
      .catch((e) => this.#d.onError?.(e))
      .finally(() => this.#learning.delete(p));
    this.#learning.add(p);
  }

  /** R76 step 3: ONE extra agent turn that names the job's read op, field and rule as JSON (or none); checked strictly. */
  async #learn(j: WorkJob): Promise<void> {
    const q = this.#d.quick;
    if (!q || j.plan_tried || j.state !== "watching") return;
    j.plan_tried = true;
    try {
      if (!(await q.canRead(j))) { j.plan_note = "the quick check runs on the main machine only, so this machine's agent checks it"; return; }
      const plan = parsePlan(await this.#d.check(j, planPrompt(j)));
      if (!plan) { j.plan_note = "no quick check fits this job"; return; }
      if (!(await q.knownOp(j, plan.read))) { j.plan_note = "the op the agent named is not one it has learned"; return; }
      const first = await q.read(j, plan.read);
      const reading = first.ok && !first.stale ? extractValue(first.data, plan.extract) : undefined;
      if (reading === undefined) { j.plan_note = "the field the agent named is not in what the op returns"; return; }
      if (plan.rule.kind === "threshold" ? applyThreshold(plan.rule, reading) === null : reduceReading(reading) === null) { j.plan_note = "the reading is not something a rule can compare"; return; }
      j.plan = plan;
    } catch (err) {
      j.plan_note = "the quick check could not be set up";
      this.#d.onError?.(err);
    }
  }

  #ids(j: WorkJob): { mission_id: string; task_id: string; job_id: string } { return { mission_id: j.mission_id, task_id: j.task_id, job_id: j.id }; }

  async #audit(j: WorkJob, rest: Record<string, unknown>): Promise<void> {
    try { await this.#d.quick?.audit({ use: "monitor", decided: "rule", ...this.#ids(j), ...rest }); } catch (e) { this.#d.onError?.(e); }
  }

  /** A quick read that did not give a usable reading: this tick is an agent turn; the third in a row drops the plan and says so once. */
  async #readFailed(j: WorkJob, reason: string): Promise<null> {
    j.plan_streak = 0;
    j.plan_fails = (j.plan_fails ?? 0) + 1;
    await this.#audit(j, { outcome: "fell_back", fallback_reason: reason.slice(0, 60) });
    if (j.plan_fails >= PLAN_MAX_FAILS) {
      delete j.plan;
      j.plan_note = "the quick check stopped working, so the agent checks it now";
      await this.#d.post(j, `${j.machine_name}: the quick check stopped working, so the agent checks it now`).catch((e) => this.#d.onError?.(e));
    }
    return null;
  }

  /** R76 step 4: the plan's verdict for this tick without a model; null = this tick is an agent turn. */
  async #quickCheck(j: WorkJob, plan: CheckPlan, st: QuickSettings): Promise<{ met: boolean; status: string } | null> {
    const q = this.#d.quick!;
    const rule = plan.rule;
    if (rule.kind === "jev" && st.readings !== "reduced") { j.plan_streak = 0; return null; } // JEV sees nothing of the machine unless the owner allowed readings
    let res: QuickRead;
    try { res = await q.read(j, plan.read); } catch (e) { res = { ok: false, reason: String((e as Error)?.message ?? e) }; }
    const reading: Reading | undefined = res.ok && !res.stale ? extractValue(res.data, plan.extract) : undefined;
    if (reading === undefined) return this.#readFailed(j, res.ok ? (res.stale ? "stale" : "missing_field") : res.reason);
    if (rule.kind === "threshold") {
      const cond = applyThreshold(rule, reading);
      if (cond === null) return this.#readFailed(j, "not_comparable");
      j.plan_fails = 0;
      j.plan_streak = cond ? (j.plan_streak ?? 0) + 1 : 0;
      const met = cond && j.plan_streak >= rule.for_checks;
      const status = met ? thresholdStatus(rule, plan.extract, reading, rule.for_checks) : `${readingLabel(plan.extract)} is ${reading}`;
      if (st.mode === "on") await this.#audit(j, { outcome: "acted" });
      return { met, status };
    }
    j.plan_fails = 0;
    const red = reduceReading(reading);
    if (red === null) { j.plan_streak = 0; return null; }
    const a = await q.yesno({ question: rule.question, state: { reading: red, name: readingLabel(plan.extract) }, ids: this.#ids(j) }).catch(() => ({ fallback: "error" }) as { fallback: string });
    if ("fallback" in a || !Number.isFinite(a.p) || (a.p > 1 - JEV_SURE && a.p < JEV_SURE)) { j.plan_streak = 0; return null; }
    return { met: a.p >= JEV_SURE, status: `${readingLabel(plan.extract)} is ${red}` };
  }

  #arm(): void {
    if (this.#timer) this.#d.clearTimer(this.#timer);
    this.#timer = null;
    if (this.#closed) return;
    const due = this.#jobs.filter((j) => j.state === "watching").map((j) => j.next_at);
    if (!due.length) return;
    const wait = Math.max(0, Math.min(...due) - this.#d.now());
    this.#timer = this.#d.setTimer(() => { this.#timer = null; void this.tick(); }, wait);
  }

  /** Runs the checks that are due, one after another. A tick that arrives while one runs is skipped (light on load). */
  async tick(): Promise<void> {
    if (this.#busy || this.#closed) return;
    this.#busy = true;
    try {
      for (;;) {
        const now = this.#d.now();
        const j = this.#jobs.filter((x) => x.state === "watching" && x.next_at <= now).sort((a, b) => a.next_at - b.next_at)[0];
        if (!j) break;
        await this.#one(j, now);
        await this.#save();
      }
    } catch (err) {
      this.#d.onError?.(err);
    } finally {
      this.#release();
      this.#arm();
    }
  }

  async #one(j: WorkJob, now: number): Promise<void> {
    if (!(await this.#d.missionActive(j.mission_id).catch(() => true))) { await this.#end(j, "the mission ended"); return; }
    if (j.until !== undefined && now >= j.until) {
      await this.#end(j, "the time is up");
      await this.#d.post(j, `${j.machine_name} agent: I stopped watching "${j.instruction.slice(0, 80)}" - the time is up.`).catch((e) => this.#d.onError?.(e));
      return;
    }
    j.next_at = now + j.every_minutes * 60_000;
    j.checks += 1;
    j.last_check_at = now;
    const st: QuickSettings = this.#d.quick ? (() => { try { return this.#d.quick!.settings(); } catch { return { mode: "off", readings: "off" } as QuickSettings; } })() : { mode: "off", readings: "off" };
    if (st.mode !== "off" && !j.plan_tried && !j.plan) await this.#learn(j); // a job made while the fast path was off
    // R76: with a plan (and the fast path on or shadowing) the tick starts with the quick read and the rule in code
    const quick = st.mode !== "off" && j.plan ? await this.#quickCheck(j, j.plan, st) : null;
    let r: { met: boolean; status: string } | null = null;
    if (quick && st.mode === "on") r = quick;
    else {
      try {
        r = readCheck(await this.#d.check(j, checkPrompt(j)));
        if (!r) j.last_status = "the agent's answer could not be read";
      } catch (err) {
        j.last_status = `no answer: ${(err as Error)?.message ?? err}`;
      }
      // shadow: the agent turn is what is acted on; the plan's verdict is only recorded next to it
      if (quick && r && st.mode === "shadow") await this.#audit(j, { outcome: "shadow", agree: quick.met === r.met });
    }
    if (!r) return;
    j.last_status = r.status;
    if (!r.met) { j.met = false; j.since_alert = 0; return; }
    const first = !j.met;
    j.since_alert += 1;
    j.met = true;
    if (!first && j.since_alert < RENOTIFY_CHECKS) return;
    j.since_alert = 0;
    const text = `${j.machine_name} agent: ${r.status || j.report_when}`;
    await this.#d.post(j, text).catch((e) => this.#d.onError?.(e));
    await this.#d.finding(j, text).catch((e) => this.#d.onError?.(e));
  }
}
