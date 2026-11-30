// Learn session for a Windows desktop app (R75-8; the desktop twin of apilearn.ts, R72 "Watch me" on desktop).
// Inside Apprentice mode the owner asks "learn this app" and works in the app by hand:
//   - refused outside Apprentice (same answer as the API session); an elevated app is refused with a plain reason;
//   - ONE approval card on the machine that carries it out;
//   - the UIA helper (a port here, so this module stays free of Windows) raises events; UiaRecorder keeps the steps;
//   - 10-minute cap; Stop ends it (owner, cap, window closed, node stop);
//   - on stop the steps become one candidate `uia` op (synthesizeUiaOp), the save-time gate (injected) must accept it, and the
//     op is replayed once to check it ("works / failed" on the review card, proposal section 3.3 step 5).
// Saving the kept ops as a new version of app-driver-<slug> is the existing T1 proposal path, not done here.

import { LearnError } from "./types.ts";
import { APPRENTICE_MODE, API_LEARN_CAP_MS, NEEDS_APPRENTICE_MESSAGE } from "./apilearn.ts";
import { UiaRecorder, synthesizeUiaOp, type UiaCandidateResult, type UiaRecEvent, type UiaRecording, type UiaSlotHint } from "./uia_record.ts";

export const ELEVATED_REASON = "app runs as administrator; Trellis cannot drive it";

export interface UiaWinRef {
  handle: string;
  title: string;
  className: string;
  process: string;
  pid: number;
}
export interface UiaLearnApproval {
  app: string;
  /** The card text, in plain words. */
  what: string;
  minutes: number;
  signal?: AbortSignal;
}
export interface UiaLearnPorts {
  mode(): string | undefined;
  machine?(): string;
  /** The open windows matching a query (class, process or part of the title). */
  find(q: { name?: string; cls?: string; process?: string }): Promise<UiaWinRef[]>;
  /** The window's process token is elevated; undefined when the helper cannot tell. */
  elevated(win: UiaWinRef): Promise<boolean | undefined>;
  /** Names of the owner's own tabs already open (so a restored tab is never taken for one the op created). */
  ownerNames?(win: UiaWinRef): Promise<string[]>;
  approve(req: UiaLearnApproval): Promise<{ approved: boolean; message?: string }>;
  record(win: UiaWinRef, onEvent: (e: UiaRecEvent) => void, onClosed: () => void): Promise<{ stop(): Promise<void> }>;
  /** The save-time gate: validateAppOp(raw, ctx) of @trellis/skills. */
  validate(raw: unknown): { ok: true } | { ok: false; code?: string; reason: string };
  /** Replays the op once with the example arguments ("works / failed"). */
  verify?(raw: Record<string, unknown>, args: Record<string, string | number>): Promise<{ ok: boolean; message?: string }>;
  audit(kind: "learn_uia_started" | "learn_uia_stopped", payload: Record<string, unknown>): void | Promise<void>;
}
export interface UiaLearnDeps {
  ports: UiaLearnPorts;
  now?: () => number;
  newId?: () => string;
  capMs?: number;
  timer?: (fn: () => void, ms: number) => () => void;
}

export type UiaStopReason = "owner" | "cap" | "window_closed" | "node_stop";
export interface UiaLearnSession {
  id: string;
  app: string;
  state: "learning" | "stopped";
  started_at: string;
  ends_at: string;
  steps: number;
}
export interface UiaLearnResult {
  session: UiaLearnSession;
  reason: UiaStopReason;
  duration_ms: number;
  recording: Pick<UiaRecording, "dropped" | "steps">;
  candidate: UiaCandidateResult;
  /** Replayed once with the example arguments; absent when there was no candidate or no verifier. */
  verified?: { ok: boolean; message?: string };
  message: string;
}

export interface UiaStopOptions {
  /** Op name and a plain description of what it does. */
  name: string;
  description: string;
  /** What the owner did with each value while recording, to find the arguments. */
  slots?: UiaSlotHint[];
}

interface Live {
  info: UiaLearnSession;
  win: UiaWinRef;
  rec: UiaRecorder;
  handle: { stop(): Promise<void> };
  cancelTimer: () => void;
  startedMs: number;
  ending?: Promise<UiaLearnResult>;
  reason?: UiaStopReason;
}

export function uiaApprovalText(app: string, machine: string, minutes: number): string {
  return `Watch ${app} on ${machine} for up to ${minutes} minutes. Records which controls you use (their ids and names) and the text you type into a new tab or window, with secrets removed. Stop any time.`;
}

function defaultTimer(fn: () => void, ms: number): () => void {
  const t = setTimeout(fn, ms);
  t.unref?.();
  return () => clearTimeout(t);
}

export class UiaLearnService {
  private readonly live = new Map<string, Live>();
  private readonly starting = new Set<string>();
  private readonly deps: UiaLearnDeps;
  private seq = 0;
  constructor(deps: UiaLearnDeps) {
    this.deps = deps;
  }
  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  async start(p: { window: { name?: string; cls?: string; process?: string }; app_name?: unknown; signal?: AbortSignal }): Promise<UiaLearnSession> {
    const ports = this.deps.ports;
    if (ports.mode() !== APPRENTICE_MODE) throw new LearnError("E_NEEDS_APPRENTICE", NEEDS_APPRENTICE_MESSAGE);
    if (!p.window || (!p.window.name && !p.window.cls && !p.window.process)) throw new LearnError("E_BAD_REQUEST", "say which window to learn: its class, process or part of its title");
    const win = (await ports.find(p.window))[0];
    if (!win) throw new LearnError("E_NOT_FOUND", "that app is not open on this desktop. Open it first");
    const key = win.handle;
    if (this.live.has(key) || this.starting.has(key)) throw new LearnError("E_CONFLICT", "already learning this app; stop that one first");
    const appName = (typeof p.app_name === "string" ? p.app_name.replace(/\s+/g, " ").trim().slice(0, 60) : "") || win.process || win.className;
    this.starting.add(key);
    try {
      if ((await ports.elevated(win).catch(() => undefined)) === true) throw new LearnError("E_ELEVATED", `${appName}: ${ELEVATED_REASON}`);
      const minutes = Math.round((this.deps.capMs ?? API_LEARN_CAP_MS) / 60_000);
      const a = await ports.approve({ app: appName, what: uiaApprovalText(appName, ports.machine?.() ?? "this machine", minutes), minutes, ...(p.signal ? { signal: p.signal } : {}) }).catch((e: unknown) => ({ approved: false, message: (e as Error)?.message }));
      if (!a.approved) throw new LearnError("E_DENIED", `The owner did not approve learning ${appName}${a.message ? `: ${a.message}` : ""}`);
      const rec = new UiaRecorder();
      rec.prime(await ports.ownerNames?.(win).catch(() => []) ?? []);
      const id = this.deps.newId?.() ?? `ul-${++this.seq}`;
      const startedMs = this.now();
      const cap = this.deps.capMs ?? API_LEARN_CAP_MS;
      let self: Live | undefined;
      const handle = await ports.record(win, (e) => rec.feed(e), () => void (self && this.end(self, "window_closed")));
      self = {
        info: { id, app: appName, state: "learning", started_at: new Date(startedMs).toISOString(), ends_at: new Date(startedMs + cap).toISOString(), steps: 0 },
        win,
        rec,
        handle,
        startedMs,
        cancelTimer: (this.deps.timer ?? defaultTimer)(() => void this.end(self!, "cap"), cap),
      };
      this.live.set(key, self);
      try {
        await ports.audit("learn_uia_started", { session: id, app: appName, window_class: win.className, process: win.process });
      } catch {
        // the ledger is a record, not a gate
      }
      return { ...self.info };
    } finally {
      this.starting.delete(key);
    }
  }

  /** The sessions that are learning. */
  active(): UiaLearnSession[] {
    return [...this.live.values()].map((l) => ({ ...l.info, steps: l.rec.steps.length }));
  }

  /** Ends one session and returns the candidate op. Stopping twice returns the same result. */
  stop(id: string, opts: UiaStopOptions): Promise<UiaLearnResult> {
    const l = [...this.live.values()].find((x) => x.info.id === id);
    if (!l) return Promise.reject(new LearnError("E_NOT_FOUND", "no such learning session (already stopped?)"));
    this.opts.set(l, opts);
    return this.end(l, "owner");
  }

  /** The node or fleet Stop: ends every session. Their candidates are kept in the result, not saved. */
  async stopAll(): Promise<void> {
    await Promise.all([...this.live.values()].map((l) => this.end(l, "node_stop").catch(() => undefined)));
  }

  private readonly opts = new WeakMap<Live, UiaStopOptions>();

  private end(l: Live, reason: UiaStopReason): Promise<UiaLearnResult> {
    if (l.ending) return l.ending;
    l.reason = reason;
    l.ending = (async () => {
      l.cancelTimer();
      await l.handle.stop().catch(() => undefined);
      const rec = l.rec.finish();
      this.live.delete(l.win.handle);
      l.info = { ...l.info, state: "stopped", steps: rec.steps.length };
      const o = this.opts.get(l);
      const ports = this.deps.ports;
      let candidate: UiaCandidateResult = { ok: false, reason: reason === "owner" ? "no name was given for the op" : `the session ended (${reason}) before the owner named the op; the steps were not turned into an op` };
      let verified: UiaLearnResult["verified"];
      if (o) {
        candidate = synthesizeUiaOp(rec, { name: o.name, description: o.description, window: { cls: l.win.className }, ...(o.slots ? { slots: o.slots } : {}), session: l.info.id }, (raw) => ports.validate(raw));
        if (candidate.ok && ports.verify) {
          const v = await ports.verify(candidate.op, candidate.example_args).catch((e: unknown) => ({ ok: false, message: (e as Error)?.message ?? String(e) }));
          verified = v;
        }
      }
      try {
        await ports.audit("learn_uia_stopped", { session: l.info.id, reason, steps: rec.steps.length, dropped: rec.dropped, op: candidate.ok ? (candidate.op["name"] as string) : null, verified: verified?.ok ?? null });
      } catch {
        // the ledger is a record, not a gate
      }
      const message = candidate.ok
        ? `${l.info.app}: learned "${String(candidate.op["name"])}" from ${rec.steps.length} steps${verified ? (verified.ok ? "; replayed once and it works" : `; replay failed: ${verified.message ?? "no reason given"}`) : ""}`
        : `${l.info.app}: no op saved: ${candidate.reason}`;
      return { session: { ...l.info }, reason, duration_ms: this.now() - l.startedMs, recording: { steps: rec.steps, dropped: rec.dropped }, candidate, ...(verified ? { verified } : {}), message };
    })();
    return l.ending;
  }
}
