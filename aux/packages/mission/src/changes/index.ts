// Mission change API and rollout (T149 handler re-exported; createRollout still a stub).
/** Stub until T149: throws E_UNAVAILABLE. */
function unavailable(what: string): never {
  throw Object.assign(new Error(`E_UNAVAILABLE: ${what} (T149)`), { code: "E_UNAVAILABLE" });
}

export { handleChanges, listChanges, type ChangesDeps, type ChangeRow } from "./api.ts";

export function createRollout(_deps: unknown): unknown {
  return unavailable("createRollout");
}
