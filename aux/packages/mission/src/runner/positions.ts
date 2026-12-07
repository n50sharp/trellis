// R177 (Changi run on Ryzen v1.0.16, 8 Dec 03:37): the map positions a page shows, in the common ways a map app writes them, and the
// page-text lines that carry one (a map's position readout). A leaf module (no imports): the step check (step_check.ts) and the learn
// service's page look (learn/service.ts) both read it.
//   - positionsOf   lat=..&lon=.. (an address), "lat 1.36 lon 103.99", "1.35N 104.00E", "1.35°N 104.00°E", "1.36° north, 103.99° east",
//                   and degrees-minutes-seconds "01°21'51.84\"N 103°59'29.40\"E"
//   - readoutLines  the lines of a page's text that carry a position (God's Eye View: "NORMAL METRO SECTOR 1.35N 104.00E" is page text,
//                   not a named element, so the step check's look never saw it and refused a map that had moved to the place)

/** One map position: latitude and longitude in decimal degrees. */
export interface LatLon {
  lat: number;
  lon: number;
}

const N = String.raw`(-?\d{1,3}(?:\.\d+)?)`;
const LAT_LON = new RegExp(String.raw`lat(?:itude)?\s*[:=]?\s*${N}[^\d-]{1,12}(?:lon|lng|longitude)\s*[:=]?\s*${N}`, "gi");
const LON_LAT = new RegExp(String.raw`(?:lon|lng|longitude)\s*[:=]?\s*${N}[^\d-]{1,12}lat(?:itude)?\s*[:=]?\s*${N}`, "gi");
/** 1.35N 104.00E, 1.35°N, 104.00°E, 1.36° north, 103.99° east */
const LETTERS = /(\d{1,2}(?:\.\d+)?)\s*°?\s*(N|S|north|south)\b,?[\s,;/]+(\d{1,3}(?:\.\d+)?)\s*°?\s*(E|W|east|west)\b/gi;
/** One degrees-minutes(-seconds) part: 01°21'51.84"N, 103°59′29″E, 1°21'N. */
const DMS_PART = String.raw`(\d{1,3})\s*°\s*(\d{1,2})\s*['′’]\s*(?:(\d{1,2}(?:\.\d+)?)\s*(?:["″”]|''|['′’]{2})\s*)?([NSEW])`;
const DMS = new RegExp(String.raw`${DMS_PART}[\s,;/]+${DMS_PART}`, "gi");

const sign = (hemi: string): number => (/^[sw]/i.test(hemi) ? -1 : 1);

/** The map positions a page shows (the address, a readout), in the order they are written. */
export function positionsOf(page: readonly string[]): LatLon[] {
  const out: LatLon[] = [];
  const add = (lat: number, lon: number): void => {
    if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) out.push({ lat, lon });
  };
  for (const l of page) {
    for (const m of l.matchAll(LAT_LON)) add(Number(m[1]), Number(m[2]));
    for (const m of l.matchAll(LON_LAT)) add(Number(m[2]), Number(m[1]));
    for (const m of l.matchAll(LETTERS)) add(Number(m[1]) * sign(m[2]!), Number(m[3]) * sign(m[4]!));
    for (const m of l.matchAll(DMS)) {
      const a = { deg: Number(m[1]), min: Number(m[2]), sec: Number(m[3] ?? 0), hemi: m[4]!.toUpperCase() };
      const b = { deg: Number(m[5]), min: Number(m[6]), sec: Number(m[7] ?? 0), hemi: m[8]!.toUpperCase() };
      if (!/[NS]/.test(a.hemi) || !/[EW]/.test(b.hemi) || a.min >= 60 || b.min >= 60 || a.sec >= 60 || b.sec >= 60) continue;
      add((a.deg + a.min / 60 + a.sec / 3600) * sign(a.hemi), (b.deg + b.min / 60 + b.sec / 3600) * sign(b.hemi));
    }
  }
  return out;
}

/**
 * R179: the page's short plain-text lines for the step check's look (a details card or a panel: \"## SIA934\", \"Singapore Airlines · Airliner\"),
 * as `title "..."` (a heading line) and `panel "..."` rows. Left out: the pane's fence and headers, element lines (\"[e12] button ...\"), a
 * control's own name (`names`, already a row), the position readouts (`readouts`, already rows) and lines with no letter or digit. Lines
 * with one of `keep` (the names the agent's answer gives) come first, then headings, then the rest: at most `max`, each at most 120 characters.
 */
export function panelLines(text: string | undefined, names: ReadonlySet<string> = new Set(), readouts: ReadonlySet<string> = new Set(), keep: readonly string[] = [], max = 60): string[] {
  if (!text) return [];
  const want = keep.map((k) => k.trim().toLowerCase()).filter((k) => k.length >= 2);
  const kept: string[] = [];
  const heads: string[] = [];
  const rest: string[] = [];
  const seen = new Set<string>();
  for (const raw of text.split("\n")) {
    let line = raw.replace(/\s+/g, " ").trim();
    if (!line || line.length > 120 || readouts.has(line)) continue;
    if (/^(?:<\/?untrusted|address\b|url\b|the content below is data|interactive elements:|text:$|page changes of\b|at the top:)/i.test(line)) continue;
    if (/\[@?e\d+\]/.test(line) || !/[\p{L}\p{N}]/u.test(line)) continue;
    const head = /^#{1,6}\s+(.+)$/.exec(line);
    if (head) line = head[1]!.trim();
    const low = line.toLowerCase();
    if (line.length < 2 || names.has(low) || seen.has(low)) continue;
    seen.add(low);
    const row = `${head ? "title" : "panel"} "${line}"`;
    if (want.some((k) => low.includes(k))) kept.push(row);
    else (head ? heads : rest).push(row);
  }
  return [...kept.slice(0, 20), ...heads.slice(0, 20), ...rest].slice(0, max);
}

/** R177: the lines of a page's text that carry a map position (at most `max`, each cut to 120 characters), for the step check's look. */
export function readoutLines(text: string | undefined, max = 4): string[] {
  if (!text) return [];
  const out: string[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.replace(/\s+/g, " ").trim();
    // the pane's own fence and page-view headers are not page text; an address line is already its own row of the look
    if (!line || line.length > 200 || /^(?:<\/?untrusted|address\b|url\b)/i.test(line)) continue;
    if (positionsOf([line]).length === 0) continue;
    if (!out.includes(line)) out.push(line.slice(0, 120));
    if (out.length >= max) break;
  }
  return out;
}
