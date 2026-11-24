// Fleet memory pull (spec 011 T135 stub; real body lands in T139).
/** Stub until T139: throws E_UNAVAILABLE. */
function unavailable(what: string): never {
  throw Object.assign(new Error(`E_UNAVAILABLE: ${what} (T139)`), { code: "E_UNAVAILABLE" });
}

export function createFleetPull(_deps: { send: unknown; store: unknown; handlers: unknown; now: () => number }): unknown {
  return unavailable("createFleetPull");
}
