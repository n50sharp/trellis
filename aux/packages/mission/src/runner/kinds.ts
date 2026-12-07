// R178 / R179: kinds of things a map app shows, so words that name the same kind differently meet ("live aircraft" and the row "Live
// Flights: ON"; a pick step about an aircraft and the app's command "Aircraft in area"). A leaf module (no imports): the step check
// (step_check.ts) and the planner's owner rules (plan/owner_style.ts) both read it. Words, never app names.

export const THING_KINDS: readonly (readonly string[])[] = [
  ["aircraft", "airplane", "aeroplane", "plane", "flight", "jet", "airliner", "adsb"],
  ["vessel", "ship", "boat", "maritime", "marine", "ais"],
  ["train", "rail", "railway"],
  ["satellite", "sat"],
  ["camera", "cctv", "webcam"],
  ["fire", "wildfire", "hotspot"],
  ["earthquake", "quake", "seismic"],
  ["weather", "radar", "rain", "cloud"],
];

/** A word without a plural s ("flights" -> "flight"; "ss" kept). */
export const single = (w: string): string => (w.length > 4 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);

/** The kind a word names ("#0" for aircraft, flight, plane ...), else the word itself (singular). */
export const kindOf = (w: string): string => {
  const one = single(w);
  const g = THING_KINDS.findIndex((k) => k.includes(one) || k.includes(w));
  return g >= 0 ? `#${g}` : one;
};

/** R179: the kinds of things a text names (only the known kinds: "#0" for "aircraft" / "flights" / "planes"). */
export function kindsIn(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 3)
      .map(kindOf)
      .filter((k) => k.startsWith("#")),
  );
}
