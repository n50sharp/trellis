// v1.1.0 C18 (docs/78-v110-design.md 6.0, 6.1): what a normal agent process no longer does. The post-turn review and the
// daily skills curator run in the background agent (background/main.ts); a chat agent only appends its turn_outcome
// (whose `review` field is the hand-off). main.ts builds every agent process with these options.
import os from "node:os";
import type { AgentRuntimeOptions } from "../loop.ts";

export const AGENT_PROCESS_OPTIONS: Readonly<Pick<AgentRuntimeOptions, "inAgentLearning">> = Object.freeze({ inAgentLearning: false });

/** Lowest CPU priority (Linux nice 19, Windows idle class) for the background process; a refusal is only logged. */
export function lowerPriority(log: (msg: string) => void = () => {}): boolean {
  try {
    os.setPriority(os.constants.priority.PRIORITY_LOW);
    return true;
  } catch (e) {
    log(`could not lower the process priority: ${e instanceof Error ? e.message : String(e)}`);
    return false;
  }
}

/** What the background agent answers to a chat or any other request (design 6.7). */
export const NOT_A_CHAT = "Background work. Ask Kheira in chat to change anything.";
