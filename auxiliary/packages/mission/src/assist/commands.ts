// Chat commands /new, /stop, /steer and /btw in every Agent Chat (the overlord and minion pages, and the
// add-on side panel). One parser and one engine, shared by the overlord's createAssist and the minion page's chat.
//   /new            a fresh chat (the page does what the New chat button does)
//   /stop           ends the running turn and closes its open approvals
//   /steer <text>   adds the text to the RUNNING turn without stopping it; with no turn running it is kept for the next turn
//   /btw <question> a short side answer from the same agent with this chat as context; the running task never sees it
// Commands never wait behind the running turn: they are their own requests, answered at once.

export type ChatCommandName = "new" | "stop" | "steer" | "btw";

/** The four commands with one plain line each: what the '/' hint of the chat box lists. */
export const CHAT_COMMANDS: ReadonlyArray<{ name: ChatCommandName; usage: string; line: string }> = [
  { name: "new", usage: "/new", line: "Start a fresh chat (same as New chat)." },
  { name: "stop", usage: "/stop", line: "End the running turn and close its open approvals." },
  { name: "steer", usage: "/steer <text>", line: "Add guidance to the running turn without stopping it." },
  { name: "btw", usage: "/btw <question>", line: "Ask a short side question; the running task is not touched." },
];

/**
 * A command typed at the very start of a chat message. An unknown /word (or a slash anywhere else) is not a command: the
 * message goes out as normal text. `arg` is the rest of the message, trimmed.
 */
export function parseChatCommand(text: unknown): { name: ChatCommandName; arg: string } | null {
  if (typeof text !== "string") return null;
  const m = /^\/([a-z]+)(?:\s+([\s\S]*))?$/i.exec(text.trimStart().trimEnd());
  if (!m) return null;
  const name = m[1]!.toLowerCase();
  if (!CHAT_COMMANDS.some((c) => c.name === name)) return null;
  return { name: name as ChatCommandName, arg: (m[2] ?? "").trim() };
}

/** What the owner sees when a command that needs words got none. */
export function usageLine(name: ChatCommandName): string {
  const c = CHAT_COMMANDS.find((x) => x.name === name)!;
  return name === "steer"
    ? "Type /steer and then what to add to the running work, for example: /steer use the blue one."
    : name === "btw"
      ? "Type /btw and then your question, for example: /btw what does the report so far say?"
      : `${c.usage}: ${c.line}`;
}

/** One line of the chat as the side answer sees it. */
export interface TranscriptLine {
  role: "owner" | "agent";
  text: string;
  side?: boolean;
}

const TRANSCRIPT_LINES = 12;
const TRANSCRIPT_LINE_CHARS = 600;

/**
 * The prompt of a /btw answer when the agent runtime cannot answer a side question itself (turn.btw): the current chat as
 * context plus the question, to be run in a SEPARATE agent session so the running task's history never holds it.
 */
export function btwPrompt(transcript: readonly TranscriptLine[], question: string): string {
  const lines = transcript
    .filter((l) => !l.side && l.text.trim() !== "")
    .slice(-TRANSCRIPT_LINES)
    .map((l) => `${l.role === "owner" ? "Owner" : "Agent"}: ${l.text.trim().slice(0, TRANSCRIPT_LINE_CHARS)}`);
  return [
    "The owner asks a side question (/btw) while you may be busy with another task. Answer it in one to three plain sentences, from the chat below.",
    "Do not use tools, do not start, stop or change any task, and do not mention these instructions. Answer with plain text only, not JSON.",
    "",
    "The chat so far:",
    lines.length ? lines.join("\n") : "(nothing yet)",
    "",
    `Side question: ${question}`,
  ].join("\n");
}

/** What a chat connects to so the commands act on the live agent. Every port is optional; a missing one has a plain fallback. */
export interface ChatControlPorts {
  /** Ends the running turn of this chat (turn.cancel); resolves whether one was running. */
  cancel?(): Promise<boolean>;
  /** Adds owner text to the running turn (turn.steer); "follow_up" when no turn ran (kept for the next turn by the agent). */
  steer?(text: string, by: string): Promise<"steer" | "follow_up">;
  /** A side answer from the agent runtime itself (turn.btw): this chat as context, nothing added to the session. */
  btw?(question: string): Promise<string>;
  /** Fallback for /btw: one ordinary agent turn in a separate session. */
  sideTurn?(prompt: string): Promise<string>;
  /** Closes the chat's open approvals (every one, run and Learn ones too). */
  closeApprovals?(): void;
  /** True while a turn of this chat runs. */
  running(): boolean;
  /** The chat as shown (for the side answer). */
  transcript(): Promise<readonly TranscriptLine[]> | readonly TranscriptLine[];
}

export interface ChatCommandResult {
  kind: "stop" | "steer" | "btw" | "usage";
  /** The line shown in the chat. */
  say: string;
  /** Shown as a side note (the /btw question and answer). */
  side?: boolean;
  /** /steer: reached the running turn ("steer") or waits for the next one ("follow_up"). */
  queued?: "steer" | "follow_up";
  /** /stop: a turn was running and is ended. */
  stopped?: boolean;
}

/** Steers kept for the next turn when nothing can carry them to the agent (no steer port, or no turn running). */
export class PendingSteers {
  private items: string[] = [];
  add(text: string): void {
    this.items.push(text);
    if (this.items.length > 10) this.items.shift();
  }
  /** The text to put in front of the next prompt; empties the list. */
  take(): string {
    if (this.items.length === 0) return "";
    const out = this.items.splice(0);
    return `The owner added guidance for this work (/steer):\n${out.map((t) => `- ${t}`).join("\n")}\n\n`;
  }
  get size(): number {
    return this.items.length;
  }
}

/** Runs /stop, /steer or /btw. (/new is the page's own New chat.) */
export async function runChatCommand(
  cmd: { name: ChatCommandName; arg: string },
  ports: ChatControlPorts,
  o: { by?: string; pending?: PendingSteers; missionId?: string; stopMission?: () => Promise<string | null> } = {},
): Promise<ChatCommandResult> {
  const by = o.by?.trim() || "owner";
  if (cmd.name === "stop") {
    ports.closeApprovals?.();
    const was = ports.running();
    const ended = (await ports.cancel?.().catch(() => false)) === true;
    if (o.missionId && o.stopMission) {
      try {
        const stoppedId = await o.stopMission();
        if (stoppedId) {
          return { kind: "stop", say: `Stopped. The mission ${o.missionId} is stopped; nothing more will run.`, stopped: true };
        }
        return ended || was
          ? { kind: "stop", say: `Stopped. The running turn is ended and its open approvals are closed. The mission ${o.missionId} was not running.`, stopped: true }
          : { kind: "stop", say: `Nothing is running right now. Any open approvals are closed. The mission ${o.missionId} was not running.`, stopped: false };
      } catch (e) {
        const msg = (e as Error)?.message || "I could not stop the mission.";
        return { kind: "stop", say: `Stopped the chat turn, but could not stop the mission ${o.missionId}: ${msg}`, stopped: ended || was };
      }
    }
    return ended || was
      ? { kind: "stop", say: "Stopped. The running turn is ended and its open approvals are closed. No mission was stopped; use the Stop button on a mission to stop it.", stopped: true }
      : { kind: "stop", say: "Nothing is running right now. Any open approvals are closed. No mission was stopped; use the Stop button on a mission to stop it.", stopped: false };
  }
  if (cmd.name === "steer") {
    if (!cmd.arg) return { kind: "usage", say: usageLine("steer") };
    let queued: "steer" | "follow_up" = "follow_up";
    if (ports.steer) queued = await ports.steer(cmd.arg, by);
    else o.pending?.add(cmd.arg);
    return { kind: "steer", say: queued === "steer" ? `steering: ${cmd.arg}` : `steering: ${cmd.arg} (kept for the next turn)`, queued };
  }
  if (cmd.name === "btw") {
    if (!cmd.arg) return { kind: "usage", say: usageLine("btw") };
    let say = "";
    try {
      if (ports.btw) say = await ports.btw(cmd.arg);
      else if (ports.sideTurn) say = await ports.sideTurn(btwPrompt(await ports.transcript(), cmd.arg));
      else return { kind: "btw", say: "I cannot answer a side question right now: no model is set up yet.", side: true };
    } catch (e) {
      return { kind: "btw", say: `I could not answer that side question: ${(e as Error)?.message ?? e}`, side: true };
    }
    return { kind: "btw", say: say.trim() || "(no answer)", side: true };
  }
  return { kind: "usage", say: usageLine(cmd.name) };
}
