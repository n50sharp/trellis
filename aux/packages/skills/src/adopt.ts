// Fleet skill adopter (spec 011 T135 stub; real body lands in T147).
/** Stub until T147: throws E_UNAVAILABLE. */
function unavailable(what: string): never {
  throw Object.assign(new Error(`E_UNAVAILABLE: ${what} (T147)`), { code: "E_UNAVAILABLE" });
}

export function createSkillAdopter(_deps: { skills: unknown; runGate: unknown; optOut?: string[]; append: unknown }): unknown {
  return unavailable("createSkillAdopter");
}
