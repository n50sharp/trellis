// Minion-side update: drain the intake, apply the signed targets via release.apply, report update_result
// (spec 013 design decision 6; tasks.md Contracts update.offer, update_result, release.apply).
// D11 (v1.1.1): the update also waits until the machine is idle (no chat turn, no mission step, no background job), at most
// 30 minutes, then says plainly what still runs; an offer with now skips the wait. waitForIdle is shared with
// aux-node/src/restart.ts. Design from Hermes hermes_cli/config_defaults.py restart_after_turn_timeout ("restart when idle":
// live work is never cut on a timer), with a cap that gives up instead of forcing.
import fs from "node:fs";
import { atomicWriteJsonSync } from "../../../tools/src/atomic_file.ts";

export interface IntakeHandle {
  pause(): void;
  resume(): void;
  running(): number;
  /** cancel what runs now (the way task.cancel does); returns how many were cancelled */
  cancelRunning?(): Promise<number>;
}

export interface Updater {
  onOffer(offer: unknown): Promise<void>;
  resume(): Promise<void>;
}

interface Target { name: string; kind: "core" | "aux"; ref: string; sig_ref: string; parts?: string[] }
interface Offer { offer_id: string; version: string; targets: Target[]; drain_s?: number; now?: boolean }

/** D11: how long an update or a restart waits for the machine to go idle before it gives up and says why. */
export const IDLE_CAP_MS = 30 * 60_000;

/**
 * Waits until busy() names nothing (returns []) or capMs passed (returns what still runs). A busy source that throws counts
 * as busy: a restart must never cut work it could not see.
 */
export async function waitForIdle(
  busy: () => string[],
  o: { capMs?: number; pollMs?: number; now?: () => number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<string[]> {
  const cap = o.capMs ?? IDLE_CAP_MS;
  const pollMs = o.pollMs ?? 1000;
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const t0 = now();
  for (;;) {
    let running: string[];
    try {
      running = busy();
    } catch {
      running = ["work this machine cannot name"];
    }
    if (running.length === 0) return [];
    if (now() - t0 >= cap) return running;
    await sleep(pollMs);
  }
}

/** The plain line when the wait ran out: "not restarted: a chat turn is running; say restart now to do it anyway". */
export function notIdleLine(what: "restarted" | "updated", running: string[]): string {
  const list = running.length > 1 ? `${running.slice(0, -1).join(", ")} and ${running[running.length - 1]}` : (running[0] ?? "work");
  const verb = what === "restarted" ? "restart" : "update";
  return `not ${what}: ${list} ${running.length > 1 ? "are" : "is"} running; say ${verb} now to do it anyway`;
}

export function createUpdater(opts: {
  call: (method: string, params?: unknown) => Promise<unknown>;
  append: (kind: string, payload: unknown) => Promise<unknown>;
  intake: IntakeHandle;
  drainS: number;
  stateFile: string;
  now: () => Date;
  /** poll step while draining (default 1000 ms) */
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** D11: what keeps this machine busy now (empty = idle); aux-node wire_tail_minion.ts passes the background gate's view. */
  busy?: () => string[];
  /** D11: the most an update waits for idle (default IDLE_CAP_MS, 30 min) */
  idleCapMs?: number;
}): Updater {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const pollMs = opts.pollMs ?? 1000;
  const report = (o: { offer_id: string; version: string }, phase: string, extra: Record<string, unknown> = {}) =>
    opts.append("update_result", { offer_id: o.offer_id, version: o.version, phase, ...extra });

  async function onOffer(raw: unknown): Promise<void> {
    const o = raw as Offer;
    let drained = 0;
    try {
      await report(o, "draining");
      opts.intake.pause();
      // D11: first wait until no chat turn, mission step or background job runs (never cut one); give up plainly at the cap,
      // before any fleet task is cancelled. New fleet tasks stay paused meanwhile.
      if (opts.busy && o.now !== true) {
        const running = await waitForIdle(opts.busy, { capMs: opts.idleCapMs, pollMs, sleep, now: () => opts.now().getTime() });
        if (running.length > 0) {
          await report(o, "failed", { error: notIdleLine("updated", running), running });
          opts.intake.resume();
          return;
        }
      }
      const drainS = o.drain_s ?? opts.drainS;
      const t0 = opts.now().getTime();
      while (opts.intake.running() > 0 && opts.now().getTime() - t0 < drainS * 1000) await sleep(pollMs);
      if (opts.intake.running() > 0) drained = (await opts.intake.cancelRunning?.()) ?? 0;
      await report(o, "applying", drained ? { drained_tasks: drained } : {});
      const hasCore = o.targets.some((t) => t.kind === "core");
      if (hasCore) atomicWriteJsonSync(opts.stateFile, o); // R113g (F8): read after the core restart, so never half a file
      const r = (await opts.call("release.apply", {
        targets: o.targets.map((t) => ({ name: t.name, kind: t.kind, ref: t.ref, sig_ref: t.sig_ref, ...(t.parts ? { parts: t.parts } : {}) })),
      })) as { ok?: boolean; restart?: boolean };
      if (r && r.ok === false) throw new Error("release.apply refused");
      if (hasCore || r?.restart) return; // the core restarts; resume() reports after the next start
      fs.rmSync(opts.stateFile, { force: true });
      await report(o, "done", { kind: "aux" });
      opts.intake.resume();
    } catch (e) {
      fs.rmSync(opts.stateFile, { force: true });
      await report(o, "failed", { error: String((e as Error).message ?? e) });
      opts.intake.resume();
    }
  }

  async function resume(): Promise<void> {
    let o: Offer;
    try { o = JSON.parse(fs.readFileSync(opts.stateFile, "utf8")) as Offer; } catch { opts.intake.resume(); return; }
    fs.rmSync(opts.stateFile, { force: true });
    try {
      // a minion's fleet.status has no versions; core.hello names the running core. Aux is this process, restarted by
      // release.apply alongside the core, so a matching core is the check.
      const hello = (await opts.call("core.hello", {})) as Record<string, any>;
      const core = hello?.["core_version"];
      const aux = o.version;
      const ok = (core === o.version || !o.targets.some((t) => t.kind === "core")) &&
        (aux === o.version || !o.targets.some((t) => t.kind === "aux"));
      if (ok) await report(o, "done", { kind: "core" });
      else await report(o, "failed", { error: `running core ${core ?? "?"} aux ${aux ?? "?"}, offered ${o.version}` });
    } catch (e) {
      await report(o, "failed", { error: String((e as Error).message ?? e) });
    }
    opts.intake.resume();
  }

  return { onOffer, resume };
}
