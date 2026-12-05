// R123 (Kheira v1.0.7): the live-agent side of /stop, /steer and /btw. The page servers (aux-node) hand their AuxTurns here; this turns it
// into the AssistControl that createAssist wants (overlord) and the control port the minion chat command wants (minionui/command.ts).
import type { AssistControl } from "./assist.ts";

/** The slice of AuxTurns (aux-node wire_turns.ts) the commands need: chat.cancel, chat.steer and, when the runtime offers it, turn.btw. */
export interface AgentControlTurns {
  cancel(agent: string, session_id: string): Promise<unknown>;
  /** chat.steer: "steer" when the text joined the running turn, "follow_up" when no turn ran. A port that returns nothing is read as "steer". */
  steer(agent: string, session_id: string, text: string, by: string): Promise<"steer" | "follow_up" | void>;
  /** turn.btw: a side answer that never joins the session's history. Leave it out and the chat answers /btw with a turn of its own side session. */
  btw?(agent: string, session_id: string, question: string): Promise<string>;
}

/** AssistControl for createAssist: every call goes to `agent` (the helper that runs the chat's turns) in the chat's runtime session. */
export function assistControlFromTurns(turns: AgentControlTurns, agent: string): AssistControl {
  return {
    cancel: async (session_id) => {
      try {
        await turns.cancel(agent, session_id);
        return true;
      } catch {
        // the agent is not running: nothing ended, and the command says so in plain words
        return false;
      }
    },
    steer: async (session_id, text, by) => ((await turns.steer(agent, session_id, text, by)) === "follow_up" ? "follow_up" : "steer"),
    ...(turns.btw ? { btw: (session_id: string, question: string) => turns.btw!(agent, session_id, question) } : {}),
  };
}
