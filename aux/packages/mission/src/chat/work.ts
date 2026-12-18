// The owner gives a machine agent a job in Agent Chat; this keeps the jobs that watch.
// A watch job re-checks every N minutes (default 5), ONE check at a time across all jobs, through the machine's own
// agent (the agent_turn route, so its normal tools and approvals apply). It posts into the SAME chat only when the
// condition is met, and as a finding of the mission (so the mission agent's brief shows it). It stops when the owner
// says stop, the mission ends, or `until` is reached. The jobs live in a JSON file in the aux state dir, so an aux
// restart picks them up again (load() reschedules from each job's next_at).
// v1.3.2 jv2 (docs/v1.3.2/v132-design.md, removal cards): the quick check (a check plan read by code or asked of a
// decider, mission/src/fast/) is gone; every check is an agent turn. A job saved by an older Kheira that still carries a
// plan loads, drops it and says the quick check is not available any more (dropLegacyPlan).
import fs from "node:fs/promises";
import path from "node:path";
import { atomicWriteJson } from "@trellis/aux-sdk";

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
  /** Set only on a job saved with a quick-check plan by an older Kheira: the plan is not used any more (shown to whoever reads the job). */
  plan_note?: string;
}

/** The fields an older Kheira kept for the quick check of a job. */
const LEGACY_PLAN_FIELDS = ["plan", "plan_tried", "plan_fails", "plan_streak"] as const;
const PLAN_GONE_NOTE = "the quick check is not available any more, so the agent checks it";

/** A job saved with quick-check fields loads as a plain job: the fields go and the note says why (never throws). */
function dropLegacyPlan(j: WorkJob): void {
  const old = j as WorkJob & Partial<Record<(typeof LEGACY_PLAN_FIELDS)[number], unknown>>;
  if (!LEGACY_PLAN_FIELDS.some((k) => k in old)) return;
  for (const k of LEGACY_PLAN_FIELDS) delete old[k];
  j.plan_note = PLAN_GONE_NOTE;
}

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

  constructor(d: ChatWorkDeps) { this.#d = d; }

  /** Reads the saved jobs and schedules the next check (call once at start). */
  async load(): Promise<void> {
    this.#jobs = await this.#d.store.read();
    for (const j of this.#jobs) dropLegacyPlan(j);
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
    return job;
  }

  /** Resolves when every save started so far is over (tests; the owner never waits for it). */
  async settled(): Promise<void> {
    await this.#saving;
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
      return `${j.machine_name} is watching "${j.instruction.slice(0, 80)}" every ${j.every_minutes} min (${j.checks} checks, ${seen}; ${j.met ? "the condition is met now" : "the condition is not met"}${j.plan_note ? `; ${j.plan_note}` : ""}).`;
    }).join(" ");
  }

  close(): void { this.#closed = true; if (this.#timer) this.#d.clearTimer(this.#timer); this.#timer = null; }

  async #end(j: WorkJob, reason: string): Promise<void> {
    j.state = "stopped";
    j.stop_reason = reason;
    await this.#d.cancelTask?.(j).catch((e) => this.#d.onError?.(e));
  }

  /** Saves chain on one promise, so two saves at once never write the file at the same time; each writes the jobs as they are when its turn comes. */
  #saving: Promise<void> = Promise.resolve();
  #save(): Promise<void> {
    const run = this.#saving.then(() => this.#d.store.write(this.#jobs));
    this.#saving = run.catch(() => {});
    return run;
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
      this.#busy = false;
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
    let r: { met: boolean; status: string } | null = null;
    try {
      r = readCheck(await this.#d.check(j, checkPrompt(j)));
      if (!r) j.last_status = "the agent's answer could not be read";
    } catch (err) {
      j.last_status = `no answer: ${(err as Error)?.message ?? err}`;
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
