// Mission change rollout (createRollout still a stub). R113b removed the old GET /mission/api/changes handler: it always answered 503.
/** Stub until T149: throws E_UNAVAILABLE. */
function unavailable(what: string): never {
  throw Object.assign(new Error(`E_UNAVAILABLE: ${what} (T149)`), { code: "E_UNAVAILABLE" });
}

export function createRollout(_deps: unknown): unknown {
  return unavailable("createRollout");
}
