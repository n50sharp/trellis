// Change risk classifier (spec 011 T135 stub; real body lands in T136).
/** Stub until T136: throws E_UNAVAILABLE. */
function unavailable(what: string): never {
  throw Object.assign(new Error(`E_UNAVAILABLE: ${what} (T136)`), { code: "E_UNAVAILABLE" });
}

export function classifyChange(_input: { paths: string[]; kind?: string }): { tier: string; reason: string } {
  return unavailable("classifyChange");
}
