// Where the owner is in the flow (spec 015, GET /mission/api/flow).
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

/** Pure step rule: the first of welcome, mission, team that is not done, else operate. */
export function flowState(i: {
  login?: string;
  welcome_done: boolean;
  mission_id: string | null;
  team: { size: number; joined: number };
  machines_online: number;
}): FlowState {
  const step: FlowStep = !i.welcome_done ? "welcome" : i.mission_id === null ? "mission" : i.team.joined < 1 ? "team" : "operate";
  return { login: i.login ?? "", step, welcome_done: i.welcome_done, mission_id: i.mission_id, team: i.team, machines_online: i.machines_online };
}

export function createFlow(deps: FlowDeps): { get(login: string): Promise<FlowState> } {
  return {
    async get(login: string) {
      const [welcome_done, mission_id, team, machines_online] = await Promise.all([
        deps.welcomeDone(),
        deps.missionId(),
        deps.team(),
        deps.machinesOnline(),
      ]);
      return flowState({ login, welcome_done, mission_id, team, machines_online });
    },
  };
}
