/**
 * Normalised URL origin, or null when `url` is invalid or has an opaque ("null") origin.
 * Callers that need a string fallback should supply it explicitly (`originOf(url) ?? ...`).
 */
export function originOf(url: string): string | null {
  try {
    const o = new URL(url).origin;
    return o === "null" ? null : o;
  } catch {
    return null;
  }
}

/** True when `a` and `b` parse to the same non-opaque origin. */
export function sameOrigin(a: string, b: string): boolean {
  const oa = originOf(a);
  return oa !== null && oa === originOf(b);
}
