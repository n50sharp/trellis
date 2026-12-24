// One owner turn of an Agent Chat (docs/v1.3.0/k62-overlord-vs-minion.md section 5.2, in the harness repo): the shared chat core,
// moved here from aux-node wire_ui_minion.ts createMinionChat. owner-turn reports -> the agent's turn with the step observer ->
// the closing line on error (plus the hold release) -> cleanReply -> name prefix -> "What I did" -> evidence note -> add-on notice.
// The caller keeps its own queue, session, history and the words it answers in code; everything of the node comes in as a port.
// Callers: the minion page chat (aux-node wire_ui_minion.ts) and, since CC6, the Overlord chat's operate and browser screens (assist.ts).
import { applyNamePrefix } from "../../../agent-runtime/src/default_rules.ts";
import { cleanReply } from "../../../agent-runtime/src/reply_clean.ts";
import { evidenceNote, screenSteps, type ToolEvent } from "../assist/evidence.ts";
import type { StepEvent } from "../assist/steps.ts";
import { withTaskContext } from "./task_context.ts";

/** One action the agent ran during an owner turn (pane owner_turns.ts ActionReport, the part the reply needs). */
export interface ChatTurnReport {
  ok: boolean;
  summary: string;
  error?: { code: string; message: string };
  url?: string;
  title?: string;
}

/** What the agent did in an owner chat turn, as lines for the chat reply ("Clicked ...; the page now shows ..."). */
export function reportLines(reports: ReadonlyArray<ChatTurnReport>): string[] {
  const out: string[] = [];
  reports.forEach((r, i) => {
    out.push(r.ok ? `${i + 1}. ${r.summary}` : `${i + 1}. ${r.summary} - did not work (${r.error?.code ?? "failed"}${r.error?.message ? `: ${r.error.message}` : ""})`);
  });
  const last = [...reports].reverse().find((r) => r.url);
  if (last) out.push(`The page now shows: ${last.title ? `"${last.title}" at ` : ""}${last.url}`);
  return out;
}

/** The closing line of a turn that ended in error (K31): `why` is the model's own words for it, when it gave them. */
export function closingLine(why = ""): string {
  return `The model stopped answering${why ? ` (${why})` : ""}, so the answer was not finished. What was already done on the page stays done; send it again if it did not work.`;
}

type TurnRequest = { prompt: string; session_id: string };
type TurnResult = { text?: string | null; stop_reason?: string };

export interface ChatTurnPorts {
  /** One turn of the agent in `opts.session_id`. */
  turn(agent: string, prompt: string, opts: { session_id: string; onEvent: (ev: StepEvent) => void }): Promise<TurnResult>;
  cancel(agent: string, session_id: string): Promise<void>;
  /** The observer that turns a turn's events into the live step lines of chat `session_id`. */
  steps(session_id: string): (ev: StepEvent) => void;
  /** Whoever else watches the events of a turn in `session_id`; asked when the turn starts, after `wrap` has begun. */
  watch?(session_id: string): ((ev: StepEvent) => void) | undefined;
  /** Around the turn, with the owner's own words. It may answer without running the turn. */
  wrap?(run: (req: TurnRequest) => Promise<string>): (req: TurnRequest) => Promise<string>;
  /** While a turn of the owner runs, the agent's actions count as the owner's and are reported here. */
  ownerTurns?: { begin(agent: string): { reports: ReadonlyArray<ChatTurnReport>; end(): void } };
  /** Lets go of the tabs the chat session holds (the minion page; the Overlord chat wires none). */
  releaseHolds?(agent: string, session_id: string): void;
  agentName?(): string;
  ownerNames?(): readonly string[];
  /** The short, fresh note of this machine's work; goes in front of the owner's words, for the agent only. */
  taskContext?(prompt?: string): Promise<string>;
  /** The line for an out-of-date browser add-on, "" when there is none. */
  addonNotice?(): string;
}

export interface ChatTurn {
  /** `say` as the owner sees it: with the agent's name in front, when it has one. */
  named(say: string): string;
  /** One owner turn in `session_id` whose step lines show in chat `stepsOf`: the agent's own words, cleaned. Throws as the turn throws. */
  run(agent: string, text: string, session_id: string, stepsOf: string): Promise<{ text: string; stop_reason?: string }>;
  /** One owner message, answered: the finished reply, or (`finished` false) the closing line of a turn that ended in error. */
  answer(agent: string, text: string, session_id: string): Promise<{ say: string; finished: boolean }>;
  cancel(agent: string, session_id: string): Promise<void>;
}

export function createChatTurn(ports: ChatTurnPorts): ChatTurn {
  const named = (say: string): string => (ports.agentName ? applyNamePrefix(say, ports.agentName(), ports.ownerNames?.()) : say);

  const turnOf = async (agent: string, text: string, session_id: string, stepsOf: string, seen?: (ev: ToolEvent) => void): Promise<TurnResult> => {
    let out: TurnResult | undefined;
    const run = async (req: TurnRequest): Promise<string> => {
      const note = ports.taskContext ? await ports.taskContext(req.prompt).catch(() => "") : "";
      const watcher = ports.watch?.(req.session_id);
      const step = ports.steps(stepsOf);
      const onEvent = (ev: StepEvent): void => {
        step(ev);
        watcher?.(ev);
        seen?.(ev);
      };
      out = await ports.turn(agent, withTaskContext(req.prompt, note, req.session_id, { plain: false }), { session_id: req.session_id, onEvent });
      return out.text ?? "";
    };
    const reply = await (ports.wrap ? ports.wrap(run) : run)({ prompt: text, session_id });
    // the turn's own result; only a reply the wrap itself gave has no turn behind it
    return out ?? { stop_reason: "end", text: reply };
  };

  return {
    named,
    cancel: (agent, session_id) => ports.cancel(agent, session_id),
    async run(agent, text, session_id, stepsOf) {
      const turn = ports.ownerTurns?.begin(agent);
      try {
        const out = await turnOf(agent, text, session_id, stepsOf);
        return { text: cleanReply(out.text ?? "").trim(), ...(out.stop_reason !== undefined ? { stop_reason: out.stop_reason } : {}) };
      } finally {
        turn?.end();
      }
    },
    async answer(agent, text, session_id) {
      // The owner asked for whatever the agent does in this turn: its pane actions pass the trust-mode gate
      // (owner_chat_request) and are reported back below.
      const turn = ports.ownerTurns?.begin(agent);
      const screen = screenSteps();
      let out: TurnResult | undefined;
      let why = ""; // K31: the model's own words for a turn that ended in error, when it gave them
      try {
        out = await turnOf(agent, text, session_id, session_id, screen.see);
      } catch (err) {
        why = String((err as { message?: unknown } | null)?.message ?? "").replace(/\s+/g, " ").trim().slice(0, 160);
      } finally {
        turn?.end();
      }
      if (!out || out.stop_reason === "error") {
        // Say so once, and let go of the tabs this chat held (they stayed held for ten minutes), so the next message is not refused
        ports.releaseHolds?.(agent, session_id);
        return { say: named(closingLine(why)), finished: false };
      }
      let say = named(cleanReply(out.text ?? "").trim() || (out.stop_reason === "end" ? "(no answer)" : `The agent stopped: ${out.stop_reason}.`));
      if (!turn) return { say, finished: true };
      const did = reportLines(turn.reports);
      if (did.length) say += `\n\nWhat I did:\n${did.join("\n")}`;
      // The reply is checked against the screen steps this turn really ran, web and desktop (only when the turn is observed).
      const reported = turn.reports.map((r) => ({ ok: r.ok, kind: /^\W*(snapshot|read)\b/i.test(r.summary) ? "snapshot" : "act" }));
      const note = evidenceNote(text, say, screen.steps(reported));
      if (note) say += `\n\n${note}`;
      const addon = ports.addonNotice?.() ?? "";
      if (addon && turn.reports.some((r) => !r.ok) && !say.includes(addon)) say += `\n\n${addon}`;
      return { say, finished: true };
    },
  };
}
