// Minion T1 change proposal (spec 011 T135 stub; real body lands in T145).
/** Stub until T145: throws E_UNAVAILABLE. */
function unavailable(what: string): never {
  throw Object.assign(new Error(`E_UNAVAILABLE: ${what} (T145)`), { code: "E_UNAVAILABLE" });
}

export async function proposeT1Change(_deps: unknown, _input: unknown): Promise<unknown> {
  return unavailable("proposeT1Change");
}

export function changeToolSpec(_deps: unknown): unknown {
  return unavailable("changeToolSpec");
}
