// Mode store and mode events (spec 012, tasks.md Aux signatures). STUB(T156): the body comes with that card.
export type Mode = "advisor" | "operator" | "supervisor";
export const MODES: readonly Mode[] = ["advisor", "operator", "supervisor"];
export interface SopEntry {
  app_origins?: string[];
  kinds: string[];
  labels?: string[];
  irreversible?: string[];
}
export interface ModesDeps {
  append: (events: Array<{ kind: string; payload: Record<string, unknown> }>) => Promise<unknown>;
  missions: unknown;
  resolveSops: (names: string[]) => Promise<Array<{ name: string; version: string; allow: SopEntry[] }>> | Array<{ name: string; version: string; allow: SopEntry[] }>;
  push: (minion: string, payload: Record<string, unknown>) => Promise<unknown> | unknown;
  defaults: { default_mode: Mode; default_sops: string[] };
  now: () => Date;
}
export interface Modes {
  effective(mission_id: string, minion?: string): Mode;
}

function unavailable(what: string): never {
  throw Object.assign(new Error(`E_UNAVAILABLE: ${what} (T156)`), { code: "E_UNAVAILABLE" });
}

export function createModes(_deps: ModesDeps): Modes {
  return unavailable("createModes");
}
