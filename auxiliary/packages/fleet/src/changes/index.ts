// Overlord change intake and decision (spec 011 stub).
/** Stub: throws E_UNAVAILABLE. */
function unavailable(what: string): never {
  throw Object.assign(new Error(`E_UNAVAILABLE: ${what} (T146)`), { code: "E_UNAVAILABLE" });
}

export function createChanges(_deps: unknown): unknown {
  return unavailable("createChanges");
}

export async function intakeChange(_deps: unknown, _payload: unknown): Promise<unknown> {
  return unavailable("intakeChange");
}

export async function decideChange(_deps: unknown, _input: unknown): Promise<unknown> {
  return unavailable("decideChange");
}
