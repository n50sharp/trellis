// Where the owner is in the flow (spec 015, GET /mission/api/flow).
// STUB(T196): filled by T196.
export type FlowStep = "welcome" | "mission" | "team" | "operate";

export interface FlowState {
  login: string;
  step: FlowStep;
  welcome_done: boolean;
  mission_id: string | null;
  team: { size: number; joined: number };
  machines_online: number;
}

export interface FlowDeps {
  welcomeDone: () => Promise<boolean>;
  missionId: () => Promise<string | null>;
  team: () => Promise<{ size: number; joined: number }>;
  machinesOnline: () => Promise<number>;
}

export function createFlow(_deps: FlowDeps): { get(login: string): Promise<FlowState> } {
  return {
    get: () => {
      throw new Error("flow not built");
    },
  };
}
