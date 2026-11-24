// Fleet redaction (spec 011 T135 stub; real body lands in T139).
/** Stub until T139: throws E_UNAVAILABLE. */
function unavailable(what: string): never {
  throw Object.assign(new Error(`E_UNAVAILABLE: ${what} (T139)`), { code: "E_UNAVAILABLE" });
}

export function redactForFleet(_text: string, _extraPatterns?: string[]): string {
  return unavailable("redactForFleet");
}
