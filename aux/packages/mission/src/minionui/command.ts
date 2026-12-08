// R123 (Kheira v1.0.7): MinionChat.command for the minion page's Agent Chat (and the add-on side panel that talks to it).
// Same engine as the overlord's chat (assist/commands.ts runChatCommand); this file only connects it to the minion chat's own log and
// to the agent's control port, so aux-node's createMinionChat needs one line: `command: createMinionChatCommand({...})`.
import { runChatCommand, type ChatCommandResult, type PendingSteers, type TranscriptLine } from "../assist/commands.ts";
import type { AgentControlTurns } from "../assist/control.ts";
import type { ChatMessage } from "./ui.ts";

export interface MinionChatCommandDeps {
  /** The node's default agent, or none when no agent can answer. */
  agent: () => Promise<string | undefined>;
  /** The chat's current runtime session id (changes with New chat). */
  sessionId: () => string;
  /** True while an owner turn of this chat runs. */
  running: () => boolean;
  /** Adds one row to the chat the page shows. `side` marks a /btw note. */
  push: (role: ChatMessage["role"], text: string, side?: boolean) => void;
  history: () => readonly ChatMessage[];
  /** Closes this chat's own open approvals (the page route closes the run approvals). */
  closeApprovals?: () => void;
  turns: () => Promise<AgentControlTurns> | AgentControlTurns;
  /** /btw when the agent runtime cannot answer a side question itself: one ordinary turn in a separate session. */
  sideTurn?: (prompt: string) => Promise<string>;
  /** Steers kept for the next turn; the chat's ask puts `pending.take()` in front of its next prompt. */
  pending?: PendingSteers;
}

/**
 * R181: `typed` is the owner's own words when a bare "stop" typed in the chat runs as /stop (the line shows what was typed);
 * `extra` goes after the command's answer (a stop names the waiting messages it dropped).
 */
export interface MinionChatCommandOpts {
  typed?: string;
  extra?: string;
}

export function createMinionChatCommand(deps: MinionChatCommandDeps): (name: "stop" | "steer" | "btw", text: string, by: string, opts?: MinionChatCommandOpts) => Promise<ChatCommandResult & { msg_id?: string }> {
  return async (name, text, by, opts) => {
    const arg = typeof text === "string" ? text.trim() : "";
    const agent = await deps.agent().catch(() => undefined);
    const sid = deps.sessionId();
    const turns = agent ? await Promise.resolve(deps.turns()).catch(() => undefined) : undefined;
    const result = await runChatCommand(
      { name, arg },
      {
        ...(turns && agent
          ? {
              cancel: async () => {
                try {
                  await turns.cancel(agent, sid);
                  return true;
                } catch {
                  return false;
                }
              },
              steer: async (t: string, who: string) => ((await turns.steer(agent, sid, t, who)) === "follow_up" ? ("follow_up" as const) : ("steer" as const)),
              ...(turns.btw ? { btw: (q: string) => turns.btw!(agent, sid, q) } : {}),
            }
          : {}),
        ...(deps.sideTurn ? { sideTurn: deps.sideTurn } : {}),
        ...(deps.closeApprovals ? { closeApprovals: deps.closeApprovals } : {}),
        running: deps.running,
        transcript: (): TranscriptLine[] => deps.history().filter((m) => !m.approval).map((m) => ({ role: m.role, text: m.text, ...(m.side ? { side: true } : {}) })),
      },
      { by, ...(deps.pending ? { pending: deps.pending } : {}) },
    );
    // /steer shows only its "steering: <text>" line; /stop and /btw show what the owner typed, then the answer
    if (name !== "steer" && result.kind !== "usage") deps.push("owner", opts?.typed ?? `/${name}${arg ? ` ${arg}` : ""}`, result.side);
    const said = opts?.extra ? { ...result, say: `${result.say}${opts.extra}` } : result;
    deps.push("agent", said.say, said.side);
    const last = deps.history().at(-1);
    return { ...said, ...(last ? { msg_id: last.msg_id } : {}) };
  };
}
