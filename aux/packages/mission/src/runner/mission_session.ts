// R205-A (v1.1.2; research/v1.1-memory-skills/07-r205-one-agent-per-minion.md section 2.1): ONE session, ONE agent per mission on a
// machine. Cheng 11 Dec: "In the minion there should only be a single session and single agent. The step runner and the user shared the
// same agent." refined: "each mission is a separate session with separate canvas and agent".
//
// - The id is fixed, mission:<mission_id> (aux-sdk missionSessionId, the same id the A8 TaskRunner gives every task of the mission), so
//   every run of the mission on this machine, and later the owner's words for it (r205b), reach the same agent session.
// - ONE turn at a time per session: step() runs through the R181 chat queue (assist/turn_queue.ts createChatQueue, keyed by the
//   session id). The runner takes it for each step turn; the owner's talk turn (r205b) takes it between steps.
// - brief() and note() keep text for the NEXT turn of the session (preface()): the run's brief (the whole step list, the app and pane,
//   the fixed rules) rides the run's first agent step turn instead of costing a model call of its own; runner notes (a step's check,
//   the owner's decision) ride the next turn the same way. Nothing here calls the model by itself.
// - steer(): a turn runs -> into it (the agents port's turn.steer); none runs -> kept for the next turn. cancel(): drops what waits and
//   cancels the running turn.
// - R205-B (design section 2.2): talk() is the owner's own turn when no turn runs. talks() lets the runner wait for it before its next
//   step; dropTalks() (the owner's Stop) leaves the talks still waiting unrun.
// - R205-E (design section 2.5): warm() warms the active segment via session.warm on arrival (reusing assist/assist.ts warmedSessions /
//   triggerWarm per-segment dedup and non-blocking error logging). At brief(), used/window > 0.6 or >= 3 compactions rolls over to
//   mission:<id>:<n+1> seeded with the brief and a <= 40-line digest of recorded results and owner decisions. end(id) refuses more turns.

import { missionSessionId } from "@trellis/aux-sdk";
import { createChatQueue, type ChatQueue } from "../assist/turn_queue.ts";

/** The most runner notes kept for the next turn (the newest win): the plan status block in each step prompt holds the rest. */
export const MAX_NOTES = 10;
/** R205-E (design 2.5): roll over to segment mission:<id>:<n+1> when used/window exceeds 0.6 at a run's brief. */
export const ROLLOVER_USAGE_RATIO = 0.6;
/** R205-E (design 2.5): roll over to segment mission:<id>:<n+1> when a segment reaches 3 compactions. */
export const ROLLOVER_COMPACTIONS = 3;
/** R205-E (design 2.5): maximum lines in the results digest seeding a rolled-over segment. */
export const RESULTS_DIGEST_MAX_LINES = 40;

export interface ContextUsageSnapshot {
  used?: number;
  window?: number;
  compactions?: number;
}

export interface MissionSessionDeps {
  /** The one-turn-at-a-time queue (default: a queue of its own). */
  queue?: ChatQueue;
  /** The agents port's turn.steer: words reach the running turn before its next model call. */
  steerTurn?: (agent: string, session_id: string, text: string, by: string) => Promise<void>;
  /** The agents port's turn cancel. */
  cancelTurn?: (agent: string, session_id: string) => Promise<void>;
  /** R205-B: runs an owner talk turn in the session (the runner gives it the mission's pane and tools, and says the answer in its chat). */
  talkTurn?: (session: MissionSession, text: string) => Promise<{ stop_reason: string; text?: string; detail?: string }>;
  /** R205-E: warms a session segment (session.warm) on task arrival. */
  warmSession?: (agent: string, session_id: string) => Promise<void>;
  /** R205-E: reads latest context usage (and optional compactions) for a session segment at brief() time. */
  contextUsage?: (session_id: string, mission_id: string) => ContextUsageSnapshot | null | undefined | Promise<ContextUsageSnapshot | null | undefined>;
  /** R205-E: reads compaction count for a session segment at brief() time. */
  compactions?: (session_id: string, mission_id: string) => number | Promise<number>;
  onError?: (err: unknown) => void;
}

export interface MissionSession {
  /** mission:<mission_id> (after rollover: mission:<mission_id>:<seg>) */
  readonly id: string;
  readonly mission_id: string;
  /** R205-E: current 1-based segment index (1 = mission:<id>, 2 = mission:<id>:2, ...). */
  readonly segment: number;
  /** R205-E: all segment session ids opened for this mission so far, in order. */
  segments(): string[];
  /** The agent the mission's runs use on this machine (set by the runner when a run starts). */
  agent: string | undefined;
  /** R205-E: true after end(mission_id) closed this session instance. */
  ended(): boolean;
  /** R205-E: warms the active segment via session.warm at most once per segment; never throws. */
  warm(agent?: string): Promise<boolean>;
  /** R205-E: updates tracked usage / compactions for the current segment. */
  recordUsage(usage: ContextUsageSnapshot): void;
  /** R205-E: increments tracked compactions for the current segment. */
  recordCompaction(count?: number): void;
  /** R205-E: records one step result or owner decision for the rollover digest. */
  recordResult(line: string): void;
  /** R205-E: formats recorded results/decisions into <= maxLines (default 40) lines. */
  resultsDigest(maxLines?: number): string[];
  /**
   * The run's brief: rides the session's next turn (one per run; a newer brief replaces one not sent yet). A function is called when the
   * brief is sent, so it says the plan as it is then. Checks for segment rollover (> 0.6 used/window or >= 3 compactions).
   */
  brief(text: string | (() => string), usage?: ContextUsageSnapshot): boolean | Promise<boolean>;
  /** A runner note (a step's check, the owner's decision): rides the next turn. */
  note(text: string): void;
  /** Takes what rides the next turn: the brief, any rollover results digest, then the notes; empty when nothing waits. */
  preface(): string[];
  /** Runs one turn of this session: never two at once (a second waits for the first). */
  step<T>(fn: () => Promise<T>): Promise<T>;
  /** R205-B: the owner's turn (after the turn that runs now, if any); answers the agent's reply ("" for a talk a Stop dropped). */
  talk(text: string, by: string): Promise<string>;
  /** R205-B: settles when every talk turn asked so far has ended; undefined when none runs or waits. */
  talks(): Promise<void> | undefined;
  /** R205-B: the talk turns still waiting are not run (the owner's Stop). */
  dropTalks(): void;
  /** Owner words: into the running turn ("steered"), else kept for the next turn ("queued"). */
  steer(text: string, by: string): Promise<"steered" | "queued">;
  /** Drops what waits and cancels the running turn. */
  cancel(): Promise<void>;
  /** True while a turn of this session runs. */
  busy(): boolean;
}

export interface MissionSessions {
  of(mission_id: string): MissionSession;
  /** The mission ended here: its session object is closed to more turns and forgotten (the ledger keeps its history). */
  end(mission_id: string): void;
  /** R205-E: true while the mission is ended (until a new session is opened via of() on rerun). */
  isEnded(mission_id: string): boolean;
}

/** The owner's words kept for the next turn, marked as the owner's. */
export function ownerWords(text: string, by: string): string {
  return `The owner${by && by !== "owner" ? ` (${by})` : ""} said: ${text.trim()}`;
}

function isPromiseLike<T>(v: T | Promise<T>): v is Promise<T> {
  return typeof v === "object" && v !== null && typeof (v as Promise<T>).then === "function";
}

function shouldRollover(snap: ContextUsageSnapshot | null | undefined): boolean {
  if (!snap) return false;
  if (typeof snap.window === "number" && snap.window > 0 && typeof snap.used === "number" && snap.used / snap.window > ROLLOVER_USAGE_RATIO) {
    return true;
  }
  return typeof snap.compactions === "number" && snap.compactions >= ROLLOVER_COMPACTIONS;
}

function formatResultsDigest(items: readonly string[], maxLines = RESULTS_DIGEST_MAX_LINES): string[] {
  if (items.length === 0 || maxLines <= 0) return [];
  const header = "Previous results and owner decisions digest:";
  if (maxLines === 1) return [header];
  const budget = maxLines - 1;
  if (items.length <= budget) return [header, ...items.map((item) => `- ${item}`)];
  if (budget >= 2) {
    const kept = budget - 1;
    const omitted = items.length - kept;
    return [header, `- (${omitted} earlier entries omitted)`, ...items.slice(-kept).map((item) => `- ${item}`)];
  }
  return [header, `- ${items[items.length - 1]!}`];
}

export function missionSessions(deps: MissionSessionDeps = {}): MissionSessions {
  const queue = deps.queue ?? createChatQueue();
  const onError = deps.onError ?? (() => {});
  const all = new Map<string, { session: MissionSession; markEnded: () => void }>();
  const endedMissions = new Set<string>();

  const make = (mission_id: string): { session: MissionSession; markEnded: () => void } => {
    const baseId = missionSessionId(mission_id);
    let seg = 1;
    let segId = baseId;
    const allSegments = [segId];
    let nextBrief: string | (() => string) | undefined;
    let pendingDigest: string[] = [];
    let notes: string[] = [];
    const recordedResults: string[] = [];
    let trackedUsed: number | undefined;
    let trackedWindow: number | undefined;
    let trackedCompactions = 0;
    let running = false;
    let isEnded = false;
    let pendingBrief: Promise<boolean> | undefined;
    const warmedSegments = new Set<string>();
    const warmingSegments = new Map<string, Promise<boolean>>();
    const open = new Set<Promise<void>>(); // R205-B: the talk turns that run or wait
    let drops = 0;

    const endedError = () => new Error(`mission session ${segId} has ended`);

    const applyRollover = (snap: ContextUsageSnapshot | null | undefined): boolean => {
      if (!shouldRollover(snap)) return false;
      seg += 1;
      segId = `${baseId}:${seg}`;
      allSegments.push(segId);
      trackedUsed = 0;
      trackedCompactions = 0;
      pendingDigest = formatResultsDigest(recordedResults, RESULTS_DIGEST_MAX_LINES);
      return true;
    };

    const s: MissionSession = {
      get id() {
        return segId;
      },
      mission_id,
      get segment() {
        return seg;
      },
      segments: () => [...allSegments],
      agent: undefined,
      ended: () => isEnded,
      warm(agent) {
        if (isEnded) return Promise.resolve(false);
        const who = agent ?? s.agent;
        if (agent && !s.agent) s.agent = agent;
        if (!who || !deps.warmSession) return Promise.resolve(false);
        if (warmedSegments.has(segId)) return Promise.resolve(true);
        const inflight = warmingSegments.get(segId);
        if (inflight) return inflight;
        const targetSeg = segId;
        warmedSegments.add(targetSeg);
        const p = Promise.resolve()
          .then(() => deps.warmSession!(who, targetSeg))
          .then(
            () => true,
            (err) => {
              onError(err);
              return false;
            },
          )
          .finally(() => {
            if (warmingSegments.get(targetSeg) === p) warmingSegments.delete(targetSeg);
          });
        warmingSegments.set(targetSeg, p);
        return p;
      },
      recordUsage(u) {
        if (isEnded) return;
        if (typeof u.used === "number" && Number.isFinite(u.used) && u.used >= 0) trackedUsed = u.used;
        if (typeof u.window === "number" && Number.isFinite(u.window) && u.window >= 0) trackedWindow = u.window;
        if (typeof u.compactions === "number" && Number.isFinite(u.compactions) && u.compactions >= 0) trackedCompactions = u.compactions;
      },
      recordCompaction(count = 1) {
        if (isEnded || !Number.isFinite(count) || count <= 0) return;
        trackedCompactions += Math.floor(count);
      },
      recordResult(line) {
        if (isEnded) return;
        const clean = line.replace(/\s+/g, " ").trim();
        if (clean) recordedResults.push(clean);
      },
      resultsDigest: (maxLines = RESULTS_DIGEST_MAX_LINES) => formatResultsDigest(recordedResults, maxLines),
      brief(text, usage) {
        if (isEnded) throw endedError();
        nextBrief = text;
        const targetSeg = segId;
        const extUsage = deps.contextUsage ? deps.contextUsage(targetSeg, mission_id) : undefined;
        const extComp = deps.compactions ? deps.compactions(targetSeg, mission_id) : undefined;
        const merge = (u: ContextUsageSnapshot | null | undefined, c: number | undefined): ContextUsageSnapshot => ({
          used: usage?.used ?? u?.used ?? trackedUsed,
          window: usage?.window ?? u?.window ?? trackedWindow,
          compactions: usage?.compactions ?? c ?? u?.compactions ?? trackedCompactions,
        });
        if (isPromiseLike(extUsage) || isPromiseLike(extComp)) {
          const p = Promise.all([Promise.resolve(extUsage), Promise.resolve(extComp)])
            .then(([u, c]) => (isEnded ? false : applyRollover(merge(u, c))))
            .finally(() => {
              if (pendingBrief === p) pendingBrief = undefined;
            });
          pendingBrief = p;
          return p;
        }
        return applyRollover(merge(extUsage, extComp));
      },
      note(text) {
        if (isEnded) return;
        const t = text.trim();
        if (t) notes = [...notes, t].slice(-MAX_NOTES);
      },
      preface() {
        const out: string[] = [];
        if (nextBrief !== undefined) {
          try {
            out.push(typeof nextBrief === "string" ? nextBrief : nextBrief());
          } catch (err) {
            onError(err);
          }
        }
        if (pendingDigest.length > 0) out.push(...pendingDigest);
        if (notes.length > 0) out.push("Notes since your last turn (from the mission runner):", ...notes.map((n) => `- ${n}`));
        nextBrief = undefined;
        pendingDigest = [];
        notes = [];
        return out;
      },
      async step(fn) {
        if (isEnded) throw endedError();
        if (pendingBrief) await pendingBrief;
        if (isEnded) throw endedError();
        return queue.run(segId, async () => {
          if (isEnded) throw endedError();
          running = true;
          try {
            return await fn();
          } finally {
            running = false;
          }
        });
      },
      talk(text, by) {
        if (isEnded) return Promise.reject(endedError());
        const turn = deps.talkTurn;
        if (!turn) return Promise.reject(new Error("this machine cannot run an owner turn in a mission session yet"));
        const asked = drops;
        const reply = s
          .step(async () => (asked === drops && !isEnded ? turn(s, [...s.preface(), ownerWords(text, by)].join("\n")) : { stop_reason: "cancelled", text: "" }))
          .then((out) => out.text ?? out.detail ?? "");
        const ended: Promise<void> = reply.then(
          () => void open.delete(ended),
          () => void open.delete(ended),
        );
        open.add(ended);
        return reply;
      },
      talks: () => (open.size > 0 ? Promise.all([...open]).then(() => undefined) : undefined),
      dropTalks() {
        drops++;
      },
      async steer(text, by) {
        if (isEnded) throw endedError();
        if (running && s.agent && deps.steerTurn) {
          try {
            await deps.steerTurn(s.agent, segId, text, by || "owner");
            return "steered";
          } catch (err) {
            onError(err);
          }
        }
        s.note(ownerWords(text, by));
        return "queued";
      },
      async cancel() {
        queue.drop(segId);
        if (running && s.agent && deps.cancelTurn) {
          try {
            await deps.cancelTurn(s.agent, segId);
          } catch (err) {
            onError(err);
          }
        }
      },
      busy: () => running,
    };
    return {
      session: s,
      markEnded: () => {
        isEnded = true;
      },
    };
  };

  return {
    of(mission_id) {
      let entry = all.get(mission_id);
      if (!entry) {
        endedMissions.delete(mission_id);
        entry = make(mission_id);
        all.set(mission_id, entry);
      }
      return entry.session;
    },
    end(mission_id) {
      endedMissions.add(mission_id);
      const entry = all.get(mission_id);
      if (!entry) return;
      entry.markEnded();
      entry.session.dropTalks();
      queue.drop(entry.session.id);
      if (entry.session.busy() && entry.session.agent && deps.cancelTurn) {
        void deps.cancelTurn(entry.session.agent, entry.session.id).catch(onError);
      }
      all.delete(mission_id);
    },
    isEnded(mission_id) {
      return endedMissions.has(mission_id);
    },
  };
}
