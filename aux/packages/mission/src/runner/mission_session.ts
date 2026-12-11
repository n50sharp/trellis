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

import { missionSessionId } from "@trellis/aux-sdk";
import { createChatQueue, type ChatQueue } from "../assist/turn_queue.ts";

/** The most runner notes kept for the next turn (the newest win): the plan status block in each step prompt holds the rest. */
export const MAX_NOTES = 10;

export interface MissionSessionDeps {
  /** The one-turn-at-a-time queue (default: a queue of its own). */
  queue?: ChatQueue;
  /** The agents port's turn.steer: words reach the running turn before its next model call. */
  steerTurn?: (agent: string, session_id: string, text: string, by: string) => Promise<void>;
  /** The agents port's turn cancel. */
  cancelTurn?: (agent: string, session_id: string) => Promise<void>;
  /** r205b: runs an owner talk turn in the session (the runner gives it the mission's pane and tools). */
  talkTurn?: (session: MissionSession, text: string) => Promise<{ stop_reason: string; text?: string; detail?: string }>;
  onError?: (err: unknown) => void;
}

export interface MissionSession {
  /** mission:<mission_id> */
  readonly id: string;
  readonly mission_id: string;
  /** The agent the mission's runs use on this machine (set by the runner when a run starts). */
  agent: string | undefined;
  /**
   * The run's brief: rides the session's next turn (one per run; a newer brief replaces one not sent yet). A function is called when the
   * brief is sent, so it says the plan as it is then.
   */
  brief(text: string | (() => string)): void;
  /** A runner note (a step's check, the owner's decision): rides the next turn. */
  note(text: string): void;
  /** Takes what rides the next turn: the brief, then the notes; empty when nothing waits. */
  preface(): string[];
  /** Runs one turn of this session: never two at once (a second waits for the first). */
  step<T>(fn: () => Promise<T>): Promise<T>;
  /** r205b: an owner turn when no turn runs; answers the agent's reply. */
  talk(text: string, by: string): Promise<string>;
  /** Owner words: into the running turn ("steered"), else kept for the next turn ("queued"). */
  steer(text: string, by: string): Promise<"steered" | "queued">;
  /** Drops what waits and cancels the running turn. */
  cancel(): Promise<void>;
  /** True while a turn of this session runs. */
  busy(): boolean;
}

export interface MissionSessions {
  of(mission_id: string): MissionSession;
  /** The mission ended here: its session object is forgotten and what waits is dropped (the ledger keeps its history). */
  end(mission_id: string): void;
}

/** The owner's words kept for the next turn, marked as the owner's. */
export function ownerWords(text: string, by: string): string {
  return `The owner${by && by !== "owner" ? ` (${by})` : ""} said: ${text.trim()}`;
}

export function missionSessions(deps: MissionSessionDeps = {}): MissionSessions {
  const queue = deps.queue ?? createChatQueue();
  const onError = deps.onError ?? (() => {});
  const all = new Map<string, MissionSession>();
  const make = (mission_id: string): MissionSession => {
    const id = missionSessionId(mission_id);
    let brief: string | (() => string) | undefined;
    let notes: string[] = [];
    let running = false;
    const s: MissionSession = {
      id,
      mission_id,
      agent: undefined,
      brief(text) {
        brief = text;
      },
      note(text) {
        const t = text.trim();
        if (t) notes = [...notes, t].slice(-MAX_NOTES);
      },
      preface() {
        const out: string[] = [];
        if (brief !== undefined) {
          try {
            out.push(typeof brief === "string" ? brief : brief());
          } catch (err) {
            onError(err);
          }
        }
        if (notes.length > 0) out.push("Notes since your last turn (from the mission runner):", ...notes.map((n) => `- ${n}`));
        brief = undefined;
        notes = [];
        return out;
      },
      step(fn) {
        return queue.run(id, async () => {
          running = true;
          try {
            return await fn();
          } finally {
            running = false;
          }
        });
      },
      async talk(text, by) {
        if (!deps.talkTurn) throw new Error("this machine cannot run an owner turn in a mission session yet");
        const out = await s.step(() => deps.talkTurn!(s, [...s.preface(), ownerWords(text, by)].join("\n")));
        return out.text ?? out.detail ?? "";
      },
      async steer(text, by) {
        if (running && s.agent && deps.steerTurn) {
          try {
            await deps.steerTurn(s.agent, id, text, by || "owner");
            return "steered";
          } catch (err) {
            onError(err);
          }
        }
        s.note(ownerWords(text, by));
        return "queued";
      },
      async cancel() {
        queue.drop(id);
        if (running && s.agent && deps.cancelTurn) {
          try {
            await deps.cancelTurn(s.agent, id);
          } catch (err) {
            onError(err);
          }
        }
      },
      busy: () => running,
    };
    return s;
  };
  return {
    of(mission_id) {
      let s = all.get(mission_id);
      if (!s) all.set(mission_id, (s = make(mission_id)));
      return s;
    },
    end(mission_id) {
      const s = all.get(mission_id);
      if (!s) return;
      queue.drop(s.id);
      all.delete(mission_id);
    },
  };
}
