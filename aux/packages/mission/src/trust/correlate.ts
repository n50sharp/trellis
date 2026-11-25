// Advisor correlation turn over the recent events of a mission's minions (spec 012 scenario 2). STUB(T161).
export interface CorrelatorDeps {
  runTurn: (prompt: string) => Promise<string>;
  recent: (mission_id: string) => Promise<unknown[]> | unknown[];
  modeOf: (mission_id: string, minion?: string) => string;
  append: (events: Array<{ kind: string; payload: Record<string, unknown> }>) => Promise<unknown>;
  now: () => Date;
}
export interface Correlator {
  onFinding(mission_id: string): Promise<void>;
}

function unavailable(what: string): never {
  throw Object.assign(new Error(`E_UNAVAILABLE: ${what} (T161)`), { code: "E_UNAVAILABLE" });
}

export function createCorrelator(_deps: CorrelatorDeps): Correlator {
  return unavailable("createCorrelator");
}
