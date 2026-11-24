// App driver skills (spec 011 T135 stub; real body lands in T141).
/** Stub until T141: throws E_UNAVAILABLE. */
function unavailable(what: string): never {
  throw Object.assign(new Error(`E_UNAVAILABLE: ${what} (T141)`), { code: "E_UNAVAILABLE" });
}

export function parseDriverSkill(_text: string): unknown {
  return unavailable("parseDriverSkill");
}

export function driversForApp(_skills: unknown, _app: string): unknown[] {
  return unavailable("driversForApp");
}

export function driverPromptBlock(_drivers: unknown): string {
  return unavailable("driverPromptBlock");
}

export async function proposeDriverChange(_input: unknown): Promise<unknown> {
  return unavailable("proposeDriverChange");
}
