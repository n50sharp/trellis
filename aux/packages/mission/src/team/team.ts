// Team members and their join state (spec 015, tasks.md 'HTTP shapes' GET/PUT /mission/api/team).
// STUB(T199): filled by T199.
export type MemberState = "not_sent" | "request_sent" | "expired" | "pending" | "joined";

export interface TeamMember {
  member_id: string;
  name: string;
  agent_no: number;
  state: MemberState;
  node_id?: string;
  expires_at?: string;
}

export interface TeamState {
  size: number;
  members: TeamMember[];
}

export interface TeamDeps {
  stateDir?: string;
  /** fleet.invites through the core port */
  invites: () => Promise<unknown>;
  /** fleet.status through the core port */
  fleetStatus: () => Promise<unknown>;
}

export interface Team {
  get(): Promise<TeamState>;
  put(input: { members: Array<{ member_id?: string; name: string }> }): Promise<TeamState>;
}

export function createTeam(_deps: TeamDeps): Team {
  const notBuilt = (): never => {
    throw new Error("team not built");
  };
  return { get: notBuilt, put: notBuilt };
}
