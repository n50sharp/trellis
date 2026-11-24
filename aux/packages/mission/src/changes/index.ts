// Mission change API and rollout (spec 011 T135 stub; real body lands in T149).
/** Stub until T149: throws E_UNAVAILABLE. */
function unavailable(what: string): never {
  throw Object.assign(new Error(`E_UNAVAILABLE: ${what} (T149)`), { code: "E_UNAVAILABLE" });
}

export function handleChanges(_deps: unknown): unknown {
  return unavailable("handleChanges");
}

export function createRollout(_deps: unknown): unknown {
  return unavailable("createRollout");
}
