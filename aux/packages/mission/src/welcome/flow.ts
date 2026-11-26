// Where the owner is in the flow (spec 015, GET /mission/api/flow; card T216 adds setup_complete, role, join).
// Overlord: welcome -> mission -> team -> operate. Minion: welcome -> join -> operate.
// "operate" is only ever the step once setup_complete is true; a machine going offline or a mission finishing
// never sends the owner back into setup.
export type FlowStep = "welcome" | "mission" | "team" | "join" | "operate";
export type FlowRole = "overlord" | "minion";
export interface JoinState {
  state: "none" | "pending" | "joined";
  overlord?: string;
}

export interface FlowState {
  login: string;
  role: FlowRole;
  step: FlowStep;
  setup_complete: boolean;
  welcome_done: boolean;
  mission_id: string | null;
  /** invited = members whose request was sent, pending or joined (extra detail for the Finish rule) */
  team: { size: number; joined: number; invited?: number };
  machines_online: number;
  join: JoinState;
}

export interface FlowDeps {
  welcomeDone: () => Promise<boolean>;
  setupComplete?: () => Promise<boolean>;
  role?: FlowRole;
  missionId: () => Promise<string | null>;
  team: () => Promise<{ size: number; joined: number; invited?: number }>;
  machinesOnline: () => Promise<number>;
  join?: () => Promise<JoinState>;
}

export interface FlowInput {
  login?: string;
  role?: FlowRole;
  setup_complete?: boolean;
  welcome_done: boolean;
  mission_id: string | null;
  team: { size: number; joined: number; invited?: number };
  machines_online: number;
  join?: JoinState;
}

/** Pure step rule: first unfinished step; once setup_complete, always operate. */
export function flowState(i: FlowInput): FlowState {
  const role: FlowRole = i.role ?? "overlord";
  const setup_complete = i.setup_complete === true;
  const join: JoinState = i.join ?? { state: "none" };
  let step: FlowStep;
  if (setup_complete) step = "operate";
  else if (!i.welcome_done) step = "welcome";
  else if (role === "minion") step = "join";
  else if (i.mission_id === null) step = "mission";
  else step = "team"; // all steps done but not finished: the Team page holds the Finish button
  return { login: i.login ?? "", role, step, setup_complete, welcome_done: i.welcome_done, mission_id: i.mission_id, team: i.team, machines_online: i.machines_online, join };
}

/** Why Finish is refused, in plain words, or null when every earlier step is done. */
export function finishBlocker(f: FlowState): string | null {
  if (!f.welcome_done) return "Save the Welcome page first.";
  if (f.role === "minion") return f.join.state === "joined" ? null : "Join the overlord first.";
  if (f.mission_id === null) return "Create your mission first.";
  if (f.team.size < 1 || (f.team.invited ?? f.team.joined) < 1) return "Add at least one team member and invite or join them first.";
  return null;
}

export function createFlow(deps: FlowDeps): { get(login: string): Promise<FlowState> } {
  return {
    async get(login: string) {
      const [welcome_done, setup_complete, mission_id, team, machines_online, join] = await Promise.all([
        deps.welcomeDone(),
        deps.setupComplete ? deps.setupComplete() : Promise.resolve(false),
        deps.missionId(),
        deps.team(),
        deps.machinesOnline(),
        deps.join ? deps.join() : Promise.resolve({ state: "none" } as JoinState),
      ]);
      return flowState({ login, role: deps.role ?? "overlord", setup_complete, welcome_done, mission_id, team, machines_online, join });
    },
  };
}
