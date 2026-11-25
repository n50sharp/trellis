// Assist: the model proposes a patch for a setup screen, the page applies it (spec 015, tasks.md 'Assist patches').
// STUB(T197): filled by T197.
export type AssistScreen = "mission" | "team" | "operate";

export interface AssistMessage {
  msg_id: string;
  role: "owner" | "agent";
  text: string;
  patch?: Record<string, unknown> | null;
  at: string;
}

export interface AssistDeps {
  runTurn?: (prompt: string) => Promise<string>;
  stateDir?: string;
}

export interface Assist {
  ask(input: { screen: AssistScreen; text: string; form?: unknown; mission_id?: string }): Promise<{ msg_id: string; say: string; patch: Record<string, unknown> | null }>;
  history(screen: AssistScreen, missionId?: string): Promise<AssistMessage[]>;
}

export function createAssist(_deps: AssistDeps): Assist {
  const notBuilt = (): never => {
    throw new Error("assist not built");
  };
  return { ask: notBuilt, history: notBuilt };
}
