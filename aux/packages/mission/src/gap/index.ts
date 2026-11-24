// Capability gap handler (spec 011 T135 stub; real body lands in T148).
/** Stub until T148: throws E_UNAVAILABLE. */
function unavailable(what: string): never {
  throw Object.assign(new Error(`E_UNAVAILABLE: ${what} (T148)`), { code: "E_UNAVAILABLE" });
}

export function createGapHandler(_deps: { append: unknown; tasks: unknown; fleet: unknown; now: () => number }): unknown {
  return unavailable("createGapHandler");
}
