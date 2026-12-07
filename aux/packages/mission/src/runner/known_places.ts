// R177: the coordinates of well-known places a plan's step names in words ("Put Singapore Changi Airport in view on the map"), so the
// step check knows where the map should be when the plan carries no coordinates of its own (placesOf reads only an app command's
// area.lat / area.lon). Only major airports and cities; a place not in this list is checked by "the map moved since before the step".
// Coordinates: the airport's reference point / the city centre, to 4 decimals (the check's tolerance is 0.25 degrees).

/** A well-known place: the words that name it (any one of them, all its distinctive words in the step), and where it is. */
export interface KnownPlace {
  name: string;
  /** Other ways a step names it ("Changi", "SIN"). */
  aka: string[];
  lat: number;
  lon: number;
}

export const KNOWN_PLACES: readonly KnownPlace[] = [
  { name: "Singapore Changi Airport", aka: ["Changi", "Changi Airport", "WSSS"], lat: 1.3644, lon: 103.9915 },
  { name: "Singapore", aka: [], lat: 1.3521, lon: 103.8198 },
  { name: "London Heathrow Airport", aka: ["Heathrow", "EGLL"], lat: 51.47, lon: -0.4543 },
  { name: "London", aka: [], lat: 51.5072, lon: -0.1276 },
  { name: "New York JFK Airport", aka: ["John F. Kennedy International Airport", "JFK Airport", "KJFK"], lat: 40.6413, lon: -73.7781 },
  { name: "New York", aka: ["New York City", "NYC"], lat: 40.7128, lon: -74.006 },
  { name: "Los Angeles International Airport", aka: ["LAX Airport", "KLAX"], lat: 33.9416, lon: -118.4085 },
  { name: "Los Angeles", aka: [], lat: 34.0522, lon: -118.2437 },
  { name: "Dubai International Airport", aka: ["DXB Airport", "OMDB"], lat: 25.2532, lon: 55.3657 },
  { name: "Dubai", aka: [], lat: 25.2048, lon: 55.2708 },
  { name: "Hong Kong International Airport", aka: ["Chek Lap Kok", "VHHH"], lat: 22.308, lon: 113.9185 },
  { name: "Hong Kong", aka: [], lat: 22.3193, lon: 114.1694 },
  { name: "Tokyo Haneda Airport", aka: ["Haneda", "RJTT"], lat: 35.5494, lon: 139.7798 },
  { name: "Tokyo Narita Airport", aka: ["Narita", "RJAA"], lat: 35.772, lon: 140.3929 },
  { name: "Tokyo", aka: [], lat: 35.6762, lon: 139.6503 },
  { name: "Sydney Airport", aka: ["Kingsford Smith Airport", "YSSY"], lat: -33.9399, lon: 151.1753 },
  { name: "Sydney", aka: [], lat: -33.8688, lon: 151.2093 },
  { name: "Paris Charles de Gaulle Airport", aka: ["Charles de Gaulle", "CDG Airport", "LFPG"], lat: 49.0097, lon: 2.5479 },
  { name: "Paris", aka: [], lat: 48.8566, lon: 2.3522 },
  { name: "Frankfurt Airport", aka: ["EDDF"], lat: 50.0379, lon: 8.5622 },
  { name: "Amsterdam Schiphol Airport", aka: ["Schiphol", "EHAM"], lat: 52.3105, lon: 4.7683 },
  { name: "Kuala Lumpur International Airport", aka: ["KLIA", "WMKK"], lat: 2.7456, lon: 101.7072 },
  { name: "Kuala Lumpur", aka: [], lat: 3.139, lon: 101.6869 },
  { name: "Bangkok Suvarnabhumi Airport", aka: ["Suvarnabhumi", "VTBS"], lat: 13.69, lon: 100.7501 },
  { name: "Bangkok", aka: [], lat: 13.7563, lon: 100.5018 },
  { name: "Seoul Incheon International Airport", aka: ["Incheon Airport", "RKSI"], lat: 37.4602, lon: 126.4407 },
  { name: "Doha Hamad International Airport", aka: ["Hamad International Airport", "OTHH"], lat: 25.2731, lon: 51.6081 },
];

/** Words that say what kind of place it is, never which one: they never pick a place alone. */
const KIND_WORDS = new Set(["airport", "international", "intl", "city", "the", "of", "de", "and"]);
const wordsIn = (s: string): string[] => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/**
 * The well-known place a text names: a name (or aka) whose distinctive words are all in the text. The most specific wins (the one
 * whose name has the most words in the text: \"Singapore Changi Airport\" over \"Singapore\"). Undefined when none is named.
 */
export function knownPlaceIn(text: string): KnownPlace | undefined {
  const have = new Set(wordsIn(text));
  let best: { p: KnownPlace; score: number } | undefined;
  for (const p of KNOWN_PLACES) {
    for (const n of [p.name, ...p.aka]) {
      const w = wordsIn(n);
      const key = w.filter((x) => !KIND_WORDS.has(x));
      if (key.length === 0 || !key.every((x) => have.has(x))) continue;
      // more of its words in the text first; then fewer words missing (\"Sydney\" names the city, not \"Sydney Airport\")
      const hit = w.filter((x) => have.has(x)).length;
      const score = hit * 10 - (w.length - hit);
      if (!best || score > best.score) best = { p, score };
    }
  }
  return best?.p;
}
