// The step check after an action is
// ONE quick page read with a hard cap (CHECK_CAP_MS), and a step the agent reports done is accepted when the page does not show it failed.
//   - withinCap        one read (look + smarter check) raced against the cap; never waits longer
//   - lenientVerdict   the agent said "Step done: yes", and the page shows the step in the expected state (close synonyms: on / active /
//                      enabled / FALLBACK with a count; coordinates matching the place) or nothing says otherwise: accepted, marked "lenient".
//                      Refused only with clear page evidence of failure: an explicit OFF, error text, the map at another place.
//   - placesOf         the places a plan's own steps name with coordinates (an app command's area.place / area.lat / area.lon)
// Nothing here knows an app. A report-only step (chatOnlyStep) and a step that saves, sends, deletes, buys or uploads never come here.

import { readsEarlierAnswer } from "../plan/command_step.ts";
import { saidDone, wordsOf, placeShown, type StepPick, type StepResult, type StepSpec } from "./steps.ts";
import { clip } from "./progress.ts";
import { positionsOf } from "./positions.ts";
import { knownPlaceIn } from "./known_places.ts";
import { kindOf } from "./kinds.ts";

/** The longest the check after an action may take (ms): one page read and the smarter check, together. */
export const CHECK_CAP_MS = 4000;

/** What a capped read gives when the cap came first. */
export const LATE: unique symbol = Symbol("late");

/**
 * `work` or the cap, whichever comes first. `sleep` is the runner's clock (tests move it by hand); without it a real timer
 * is used and cleared. A read that comes in late is dropped (its error too).
 */
export async function withinCap<T>(work: Promise<T>, ms: number, sleep?: (ms: number) => Promise<void>): Promise<T | typeof LATE> {
  work.catch(() => undefined);
  if (sleep) return Promise.race([work, sleep(ms).then((): typeof LATE => LATE)]);
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([work, new Promise<typeof LATE>((res) => (timer = setTimeout(() => res(LATE), ms)))]);
  } finally {
    clearTimeout(timer);
  }
}

/** Standing rules of a mission agent (step prompt and the whole-task prompt). Plain words, no app named. */
export const NO_RELOAD_RULE =
  "Never reload or refresh the app while you work a step: no F5, no Ctrl+R, no location.reload, no opening the same address again. A reload throws away the page and your pane. " +
  "Never toggle a layer or switch that already reads on during a step.";
export const LAYER_ON_RULE =
  "A layer or switch whose row reads ON, FALLBACK or STALE with a count (for example \"14.4K - STALE\") is on: say Step done: yes at once and move on. Old or backup data is still working data. Do not re-toggle it, and do not refuse it because the map is not over the place.";
/** The agent added \"Give the feed time to connect\" and \"Let the flight feed settle\" waits (2 min each on a busy map) to a step that was done. */
export const NO_SETTLE_WAIT_RULE =
  "Do not wait for a feed, layer or map to connect, load or settle: pane_act already waits for the page and shows what changed. Wait only when the step itself asks you to wait. When a page read fails or is slow, use what the last action showed instead of reading again and again.";
/** Two findings timed out on a busy page and the agent sent them again; a finding is a note, never part of the step. */
export const FINDING_RULE =
  "A finding (mission_finding) is optional and never needed to finish a step: send it once, and if it fails do not send it again.";
export const SEARCH_BOX_RULE =
  "When you type into a search or location box to put a place in view or to search, replace what is in the box (type with clear: true, not on top of old text) and press Enter (submit: true) in the same action. Typing alone does not move the map. Then read the page and check the map moved.";

/** A place a step of the plan names with its coordinates. */
export interface PlaceAt {
  name: string;
  lat: number;
  lon: number;
}

const num = (v: unknown): number | undefined => (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : undefined);

/** The places the plan's steps carry with a latitude and longitude (an app command or skill input: area.place, area.lat, area.lon). */
export function placesOf(specs: ReadonlyArray<Pick<StepSpec, "command" | "way_hint">>): PlaceAt[] {
  const out: PlaceAt[] = [];
  for (const s of specs) {
    const inputs = s.command?.inputs ?? (s.way_hint && typeof s.way_hint === "object" ? s.way_hint.inputs : undefined);
    if (!inputs) continue;
    let lat: number | undefined;
    let lon: number | undefined;
    let name = "";
    for (const [k, v] of Object.entries(inputs)) {
      if (/(^|[._ -])lat(itude)?$/i.test(k)) lat = num(v);
      else if (/(^|[._ -])(lon|lng|longitude)$/i.test(k)) lon = num(v);
      else if (/(^|[._ -])(place|location|airport|city|name)$/i.test(k) && typeof v === "string" && v.trim()) name = v.trim();
    }
    if (lat !== undefined && lon !== undefined && name && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) out.push({ name, lat, lon });
  }
  return out;
}

/** The map positions a page shows: the address (lat=..&lon=..), a readout (1.35N 103.99E, 1.35°N 104.00°E, lat 1.36, lon 103.99, 01°21'51"N 103°59'29"E). */
export { positionsOf } from "./positions.ts";

const words = (s: string): string[] => s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3);

/**
 * A step whose whole job is to move the map to a place (put it in view, zoom, fly, centre, go to), not one that does something
 * else on the map there (select, pick, watch, follow, turn a layer on): only such a step is judged by a well-known place's coordinates.
 */
function movesMapTo(step: Pick<StepSpec, "instruction" | "goal" | "done_when">): boolean {
  if (wantedState(step)) return false;
  const t = `${step.instruction} ${step.goal} ${step.done_when}`;
  return /\b(?:in|into) view\b|\bzoom\w*|\bfl(?:y|ies|ew)\b|\bcent(?:re|er)\w*|\bgo(?:es)? to\b|\bnavigate\w*|\bmove the map\b|\bpan to\b/i.test(t) && !ACTS_ON_MAP_RE.test(t);
}

/**
 * The known place a step is about: a place of the plan (at least half of its name words are in the step's words), else a
 * well-known place the step names in words, for a step that moves the map there (KNOWN_PLACES).
 */
function placeOfStep(step: Pick<StepSpec, "instruction" | "goal" | "done_when">, places: readonly PlaceAt[]): PlaceAt | undefined {
  const text = `${step.instruction} ${step.goal} ${step.done_when}`;
  const have = new Set(words(text));
  const planned = places.find((p) => {
    const w = words(p.name);
    return w.length > 0 && w.filter((x) => have.has(x)).length * 2 >= w.length;
  });
  if (planned || !movesMapTo(step)) return planned;
  const known = knownPlaceIn(text);
  return known ? { name: known.name, lat: known.lat, lon: known.lon } : undefined;
}

/**
 * The agent's own answer says it did not do the step. True when its last
 * "Step done:" line says no; when the answer's first line (its outcome) says it could not / was unable / failed / can't confirm / found
 * nothing to select; or, with no "Step done: yes", when it says so anywhere in the first person (\"I couldn't ...\"). A side note in a
 * done step (\"the listed commands could not be called here, so I did it by hand\") is not that.
 */
export function saidNotDone(text: string | undefined): boolean {
  const t = (text ?? "").trim();
  if (!t) return false;
  const verdict = [...t.matchAll(/step done\s*:[\s*_]*(yes|no)\b/gi)].at(-1)?.[1]?.toLowerCase();
  if (verdict === "no") return true;
  const body = t.replace(/step done\s*:[\s*_]*\w+/gi, " ").replace(/^\s*[\w.-]{1,30}:\s+/, "");
  const lead = body.split(/(?<=[.!?])\s+|\s+[—–]\s+|\s+-\s+|\n/)[0] ?? "";
  if (NOT_DONE_RE.test(lead) && !/\b(?:so I|instead|but I (?:did|then)|then I)\b/i.test(lead)) return true;
  return verdict !== "yes" && FIRST_PERSON_NOT_DONE_RE.test(body);
}
/** The agent's own words that say it was not done (its first line, at most 100 characters), for the chat and the owner question. */
export function notDoneWords(text: string | undefined): string {
  const body = (text ?? "").replace(/step done\s*:[\s*_]*\w+/gi, " ").replace(/^\s*[\w.-]{1,30}:\s+/, "").trim();
  const lead = body.split(/(?<=[.!?])\s+|\s+[—–]\s+|\s+-\s+|\n/)[0] ?? "";
  return clip(lead.replace(/\s+/g, " ").trim() || "it says it was not done", 100);
}

/** A watch step that follows something an earlier step chose (\"Follow that same aircraft\", \"keep tracking it\"). */
const FOLLOWS_EARLIER_RE = /\b(?:that|the|this) same\b|\b(?:follow|track|watch|keep)\w*\s+(?:it|that|this|the (?:chosen|selected|picked|same))\b/i;
/** A step that chooses the thing a later step follows. */
const CHOOSES_RE = /\b(?:pick|select|choose|chose|identify|find|spot)\w*\b/i;

/**
 * A watch step that follows \"that same X\" when nothing was chosen: the earlier step that was to choose it was skipped or not
 * done in this run. Undefined when the watch has something to follow, when no earlier step chooses (a watch that picks its own target),
 * or when it cannot be told (the choosing step ran in an earlier task of a resumed mission).
 */
export function nothingChosen(
  spec: Pick<StepSpec, "n" | "instruction" | "goal">,
  earlier: ReadonlyArray<Pick<StepSpec, "n" | "instruction" | "goal" | "kind">>,
  results: ReadonlyArray<{ step: number; confirmed: boolean; skipped?: boolean }>,
): { chooser: number; why: string } | undefined {
  if (!FOLLOWS_EARLIER_RE.test(`${spec.instruction} ${spec.goal}`)) return undefined;
  const chooser = chooserOf(earlier);
  if (!chooser) return undefined;
  const r = results.find((x) => x.step === chooser.n);
  if (!r) return undefined;
  if (r.skipped) return { chooser: chooser.n, why: `step ${chooser.n}, which was to choose it, was skipped` };
  if (!r.confirmed) return { chooser: chooser.n, why: `step ${chooser.n}, which was to choose it, was not done` };
  return undefined;
}

/** The nearest earlier step that was to choose the thing a later step follows. */
function chooserOf<T extends Pick<StepSpec, "instruction" | "goal" | "kind">>(earlier: ReadonlyArray<T>): T | undefined {
  return earlier.findLast((s) => s.kind !== "watch" && CHOOSES_RE.test(`${s.instruction} ${s.goal}`));
}

/**
 * WHICH thing a step follows: the pick its choosing step was confirmed with. Only for a step that follows an earlier one (its words say
 * so, or its command reads an earlier answer); undefined when no pick was recorded in this run.
 */
export function followedPick(spec: StepSpec, specs: ReadonlyArray<StepSpec>, results: ReadonlyArray<StepResult>): StepPick | undefined {
  if (!FOLLOWS_EARLIER_RE.test(`${spec.instruction} ${spec.goal}`) && !(spec.command && readsEarlierAnswer(spec.command.inputs))) return undefined;
  const chooser = chooserOf(specs.filter((s) => s.n < spec.n));
  const r = chooser && results.find((x) => x.step === chooser.n);
  return r?.confirmed && !r.skipped ? r.pick : undefined;
}

const NOT_DONE_RE =
  /\b(?:could ?n['’]?o?t|can ?not|can['’]t|unable to|not able to|was ?n['’]?o?t able|failed to|did ?n['’]?o?t (?:manage|work|get|find)|not (?:done|confirmed|verified)|nothing (?:to|could be|can be|was) (?:select|pick|choose|follow|find|found)\w*|no \w+(?: \w+)? (?:is |are |was |were )?(?:readable|selectable|found|visible))\b/i;
const FIRST_PERSON_NOT_DONE_RE = /\bI (?:could ?n['’]?o?t|can ?not|can['’]t|was ?n['’]?o?t able|am not able|was unable|am unable|failed to|did ?n['’]?o?t manage)\b/i;

/** Rows that act or take input (a button's label is what it does, a box shows what was typed), never the state of something. */
const CONTROL_ROLES_EV = new Set(["button", "link", "combobox", "textbox", "searchbox", "menuitem", "option", "listbox", "spinbutton"]);
/**
 * The look's rows of the page's plain text (learn/service.ts look): `title` for a heading line of a panel or card (\"## SIA934\"),
 * `panel` for its other short lines (\"Singapore Airlines · Airliner\"). Never a control, never a state row.
 */
export const PANEL_ROLES = new Set(["panel", "title"]);

/**
 * The one thing an agent's answer names as its pick: callsign-, flight-, registration- or id-like tokens (\"SIA934\", \"9V-MBT\",
 * \"76b454\"), in the order written, at most 6. Words only from the answer.
 */
export function namedThings(said: string | undefined): string[] {
  const t = (said ?? "").replace(/step done\s*:[\s*_]*\w+/gi, " ");
  const out: string[] = [];
  const add = (x: string): void => {
    if (!out.some((y) => y.toLowerCase() === x.toLowerCase())) out.push(x);
  };
  // letters and digits together (SIA934, QFA2, 9V-MBT); not a number with a unit (12,000ft, 375kt, 10km) or a time (06:08)
  for (const m of t.matchAll(/\b(?=[A-Z0-9-]*\d)(?=[A-Z0-9-]*[A-Z])[A-Z0-9][A-Z0-9-]{1,9}[A-Z0-9]\b/g)) {
    if (/^\d+(?:FT|KT|KM|M|NM|MPH|KMH|S|H|MIN|Z|UTC)$/i.test(m[0])) continue;
    add(m[0]);
  }
  // a hex id (an ICAO 24-bit address: 76b454)
  for (const m of t.matchAll(/\b(?=[a-f0-9]*\d)(?=[a-f0-9]*[a-f])[a-f0-9]{6}\b/g)) add(m[0]);
  return out.slice(0, 6);
}

/** A step that picks, chooses or selects one thing (not a turn-on/off step). */
const PICKS_RE = /\b(?:select|pick|choose|identify|spot)\w*\b/i;

/** A heading row of the look (a card's or panel's own title). */
const HEAD_ROLES = new Set(["title", "heading"]);
/** The plain text rows a panel or card holds under its heading (never a control, never a page or address row). */
const PANEL_TEXT_ROLES = new Set(["panel", "text", "paragraph", "generic", "label", "status", ""]);
/** A heading over the app's AI-chat answer or over a list of results or nearby things: what sits under it is not the selected thing. */
const NOT_DETAILS_HEAD_RE = /\b(?:ai|chat\w*|assistant|ask\w*|answer\w*|repl(?:y|ies)|conversation|messages?|results?|search\w*|suggest\w*|nearby|near|within|list\w*|found)\b/i;

/**
 * The row at `i` sits in a details panel: going up the look, only text rows of a panel come before a heading, and that heading is not
 * over the app's AI chat or a results/nearby list. A control or any other row in between, or no heading at all: not in a panel.
 */
function underDetailsHeading(all: readonly Row[], i: number): boolean {
  for (let j = i - 1; j >= 0; j--) {
    const r = all[j]!;
    if (HEAD_ROLES.has(r.role)) return !NOT_DETAILS_HEAD_RE.test(r.text);
    if (!PANEL_TEXT_ROLES.has(r.role)) return false;
  }
  return false;
}

/**
 * A select/pick step is shown done
 * when the page's own text names the thing the agent says it chose (its callsign, name or id): a heading of a panel or card (\"## SIA934\"),
 * or a text line that says more than the name alone. Never a control (a button, a box, a list of nearby things: \"SIA246 46 km\"), never the
 * address: that text line only inside a details panel (right under its heading); a line under the app's AI-chat answer, a results or
 * nearby list, or with no heading above it never counts (the chat naming a flight is not a selection). When the agent typed that name itself in this step, a second thing its answer names (an airline, a code) must be on the page too.
 * \"\" when the page does not show it.
 */
export function pickShown(step: Pick<StepSpec, "instruction" | "goal" | "done_when">, said: string | undefined, page: readonly string[], typed: readonly string[] = []): string {
  if (wantedState(step) || !PICKS_RE.test(`${step.instruction} ${step.goal} ${step.done_when}`)) return "";
  const ids = namedThings(said);
  if (ids.length === 0) return "";
  const all = page.map(rowOf);
  const rows = all.filter((r) => r.role !== "page" && r.role !== "address" && !CONTROL_ROLES_EV.has(r.role));
  const has = (text: string, id: string): boolean => new RegExp(`(?:^|[^A-Za-z0-9])${id.replace(/[-]/g, "\\-")}(?:$|[^A-Za-z0-9])`, "i").test(text);
  for (const id of ids) {
    const head = rows.find((r) => (HEAD_ROLES.has(r.role) ? has(r.text, id) : false));
    // A plain text row naming it counts only inside a details panel: right under a heading of that panel, with
    // only that panel's own text rows between; never the app's AI-chat answer, a results or nearby list, or a line with no heading above it
    const line = head ?? all.find((r, i) => PANEL_TEXT_ROLES.has(r.role) && has(r.text, id) && words(r.text.replace(new RegExp(id, "ig"), " ")).length >= 1 && underDetailsHeading(all, i));
    if (!line) continue;
    const typedIt = typed.some((t) => has(t, id));
    if (typedIt) {
      // the name came back from the agent's own typing: a second fact of its answer must show (an airline, a 3-letter code), on another line
      const facts = factsOf(said, id);
      const second = rows.find((r) => r !== line && facts.some((f) => r.text.toLowerCase().includes(f.toLowerCase())));
      if (!second) continue;
      return clip(`the page shows ${id}: ${line.line}; ${second.line}`, 160);
    }
    return clip(`the page shows ${id}: ${line.line}`, 160);
  }
  return "";
}

/** The words whose lines the step check's page read keeps whatever its size (the names and facts the agent's answer gives), at most 12. */
export function pickWords(said: string | undefined): string[] {
  const ids = namedThings(said);
  return [...new Set([...ids, ...factsOf(said, ids[0] ?? "")])].slice(0, 12);
}

/** The other things an answer names besides `id`: other ids, 3-letter codes (SIN, DPS) and capitalised names of two words or more. */
function factsOf(said: string | undefined, id: string): string[] {
  const t = said ?? "";
  const out = new Set<string>();
  for (const x of namedThings(t)) if (x.toLowerCase() !== id.toLowerCase()) out.add(x);
  for (const m of t.matchAll(/\b[A-Z]{3}\b/g)) out.add(m[0]);
  for (const m of t.matchAll(/\b[A-Z][a-z]+(?:[ -][A-Z][a-z]+)+\b/g)) out.add(m[0]);
  return [...out].filter((x) => x.length >= 3);
}

/**
 * The page rows that can be evidence for a step's done-when. A control row (a button, a link, a box, a menu item, an option) is
 * evidence only when it names the step's subject (a name or quoted phrase of the done-when, or two of its plain words) and is not the
 * text the agent itself typed in this step (a search history chip, an echo); a control that reads a state (\"Live Flights: ON\", an
 * [on]/[off] mark) is always kept. Page, address and text rows are kept as they are.
 */
export function evidencePage(doneWhen: string, page: readonly string[], typed: readonly string[] = []): string[] {
  const w = wordsOf(doneWhen);
  const named = [...w.names, ...w.exact.filter((x) => x !== "ON" && x !== "OFF")].map((x) => x.toLowerCase());
  const plain = w.plain;
  const echoes = typed.map((x) => x.replace(/…$/, "").trim().toLowerCase()).filter((x) => x.length >= 8);
  return page.filter((line) => {
    const m = /^(\w+)\s+"(.*)"(?:\s+\[(on|off)\])?\s*$/.exec(line);
    // A line of the page's plain text (a panel or a card, read by the look) counts only when it names the step's subject: a busy page's
    // text carries most plain words somewhere, and that is never evidence
    if (m && PANEL_ROLES.has(m[1]!)) {
      const label = m[2]!.toLowerCase();
      return named.some((x) => label.includes(x)) || plain.filter((x) => label.includes(x)).length >= 2;
    }
    if (!m || !CONTROL_ROLES_EV.has(m[1]!.toLowerCase())) return true;
    if (m[3] || STATE_BUTTON_RE.test(m[2]!)) return true;
    const label = m[2]!.toLowerCase();
    if (echoes.some((e) => label.includes(e) || (label.length >= 8 && e.includes(label)))) return false;
    return named.some((x) => label.includes(x)) || plain.filter((x) => label.includes(x)).length >= 2;
  });
}

/** A step that moves the map view to somewhere (zoom, fly, centre, search for a place), told by its words. */
const MAP_MOVE_RE = /\b(?:zoom\w*|fl(?:y|ies|ew)|cent(?:re|er)\w*|pan\w*|map|view|location|coordinates?|readout|navigate\w*)\b/i;

/** A step that does something on the map (select, pick, watch, follow, track), not one that only moves it. */
const ACTS_ON_MAP_RE = /\b(?:select|pick|watch|follow|track)\w*/i;

const NEAR = 0.25;
const FAR = 1;

type Row = { role: string; text: string; line: string };
const rowOf = (line: string): Row => {
  const m = /^(\w+)\s+"(.*)"(?:\s+\[(on|off)\])?\s*$/.exec(line);
  if (!m) return { role: "", text: line, line };
  const role = m[1]!.toLowerCase();
  const text = `${m[2]}${m[3] ? ` [${m[3]}]` : ""}`;
  // A button named \"<thing>: <STATE>\" is a state readout (God's Eye View's layer rows: button \"Live Flights: ON\"), never an action's label
  return { role: role === "button" && STATE_BUTTON_RE.test(m[2]!) ? "status" : role, text, line };
};
/**
 * \"Live Flights: ON\", \"Live Flights: 11.6K · FALLBACK · adsb.lol\", \"Rail: OFF\": a name, a colon, then a state word (with a count or source around it).
 * also the dotted form with no colon (\"Live Flights · 11.6K · ON · OpenSky Network\").
 */
const STATE_BUTTON_RE = /^[^:]{2,60}:[^:]*\b(?:ON|OFF|FALLBACK|STALE|LIVE|ACTIVE|ENABLED|DISABLED)\b|^[^:·•|]{2,60}\s[·•|]\s[^:]*\b(?:ON|OFF|FALLBACK|STALE)\b/;

/**
 * Kinds of things a map layer shows, so a step's words find the layer's own row when they name it differently (\"live aircraft\" for the
 * row \"Live Flights: ON\"). Words, not app names.
 */
/** Words that say how a layer's data comes (live, real time), never what it shows: alone they never tie a row to a step. */
const LAYER_WEAK = new Set(["live", "real", "time", "data", "feed", "feeds", "new", "all", "current", "latest", "the"]);
/** A row that reads a layer's or switch's own state: \"<name>: <STATE>\" (or the dotted form), or a switch/checkbox with its [on]/[off] mark. */
const isLayerState = (r: Row): boolean => (STATE_ROLES.has(r.role) && STATE_BUTTON_RE.test(r.text)) || (CONTROL_ROLES.has(r.role) && /\[(?:on|off)\]\s*$/.test(r.text));
/** The layer's name in its state row (\"Live Flights: ON\" -> \"Live Flights\"). */
const layerName = (r: Row): string => r.text.replace(/\s*\[(?:on|off)\]\s*$/, "").split(/:|\s[·•|]\s/)[0] ?? "";

/**
 * The state rows of the layer a turn-on/off step is about, found by what the layer shows (aircraft = flights = planes) and not only by the
 * step's exact words: Changi run step 3 \"Turn the live aircraft layer on\" (done-when \"live aircraft are showing on the map around the
 * airport\") was refused three times while the page read button \"Live Flights: ON\" (then FALLBACK), because only the word \"live\" was shared.
 * A row needs one word for the kind of thing it shows in common with the step (\"live\" alone never: \"Live Vessels\" is not the aircraft layer);
 * the best-matching rows win.
 */
function layerRows(step: Pick<StepSpec, "instruction" | "goal" | "done_when">, rows: Row[]): { rows: Row[]; subject: string[] } {
  const stepWords = new Set(words(`${step.instruction} ${step.goal} ${step.done_when}`));
  const kinds = new Set([...stepWords].filter((w) => !LAYER_WEAK.has(w) && !GENERIC.has(w)).map(kindOf));
  const scored = rows
    .filter(isLayerState)
    .map((r) => {
      const name = words(layerName(r));
      const strong = name.filter((w) => !LAYER_WEAK.has(w) && !GENERIC.has(w) && kinds.has(kindOf(w))).length;
      const weak = name.filter((w) => LAYER_WEAK.has(w) && stepWords.has(w)).length;
      return { r, name, strong, score: strong * 2 + weak };
    })
    .filter((x) => x.strong > 0);
  const best = Math.max(0, ...scored.map((x) => x.score));
  const top = scored.filter((x) => x.score === best);
  return { rows: top.map((x) => x.r), subject: [...new Set(top.flatMap((x) => x.name))] };
}

/** Rows whose words are state, never an action's label (\"Turn Live Flights off\" is a button that turns it off). */
const STATE_ROLES = new Set(["switch", "checkbox", "radio", "menuitemcheckbox", "menuitemradio", "text", "status", "heading", "listitem", "cell", "row", "option", "tab", "img", "label", "generic", "paragraph"]);
const GENERIC = new Set(["layer", "layers", "switch", "panel", "panels", "toggle", "button", "state", "count", "shown", "view", "map", "data", "over", "into", "that", "this", "with", "from"]);
const OFF_RE = /\[off\]|(?:^|[^A-Za-z])(?:off|disabled|inactive|hidden)\b/i;
const ON_RE = /\[on\]|(?:^|[^A-Za-z])(?:on|active|enabled|activated|visible|showing|connected|online|live|fallback|backup|limited)\b/i;
const COUNT_RE = /\b\d[\d,]*\s*(?:aircraft|flights?|planes?|vessels?|ships?|targets?|items?|results?|markers?|objects?|tracks?)\b/i;
const ERROR_RE = /^(?:error\b|failed\b|failure\b|something went wrong|could not\b|couldn't\b|unable to\b|not found\b|no results?\b|request failed|timed out)/i;
const ERROR_ALERT_RE = /\b(?:error|failed|failure|could not|couldn't|unable to|not found|timed out|no results?)\b/i;
const NO_PROBLEM_RE = /\bno (?:errors?|problems?|issues?)\b/gi;
/** An error word in a row's text, \"no error(s)\" taken out first. */
const errorIn = (t: string): boolean => ERROR_ALERT_RE.test(t.replace(NO_PROBLEM_RE, " "));
/**
 * A negation just before the state word (\"not enabled\", \"failed to turn on\", \"could not be turned on\"), never a negation
 * elsewhere in the text (\"ON (not limited)\", \"FALLBACK (no live feed)\"). `want` is the state word's side.
 */
const NEG_ON_RE = /\b(?:not|never|isn['’]?t|wasn['’]?t|failed to|unable to|could ?n['’]?o?t|cannot|can['’]?t)\s+(?:\w+\s+){0,2}(?:on|enabled|active|activated|live)\b/i;
const NEG_OFF_RE = /\b(?:not|never|isn['’]?t|wasn['’]?t|failed to|unable to|could ?n['’]?o?t|cannot|can['’]?t)\s+(?:\w+\s+){0,2}(?:off|disabled|inactive|hidden|deactivated)\b/i;
const negated = (s: string, want: "on" | "off" = "on"): boolean => (want === "on" ? NEG_ON_RE : NEG_OFF_RE).test(s);
/** The owner's rule (\"Fallback is still working not no live feed\"): FALLBACK, with any words after it, is a working ON state. */
const FALLBACK_RE = /\bfallback\b/i;
const CONTROL_ROLES = new Set(["switch", "checkbox", "menuitemcheckbox"]);
/** A layer row that reads STALE with a number (\"14.4K — STALE · OpenSky Network · Source snapshot 4 min old\") is on: it has data, only old. */
const STALE_RE = /\bstale\b/i;
const staleOn = (s: string): boolean => STALE_RE.test(s) && /\d/.test(s) && !OFF_RE.test(s.replace(/\b\d+\s*(?:min|sec|s|h)\w*\s+old\b/gi, " "));

/**
 * The thing a state step is about, from the most exact words to the loosest: a quoted phrase of the done-when ("Live Flights"), the names in
 * it, the names in the instruction or the goal, else plain words. The page rows that carry all of its words (most of them when it has more than two).
 */
function subjectRows(step: Pick<StepSpec, "instruction" | "goal" | "done_when">, rows: Row[], layerFirst = true): { rows: Row[]; subject: string[] } {
  const d = wordsOf(step.done_when);
  const quoted = d.exact.filter((x) => x !== "ON" && x !== "OFF" && /[a-z]/.test(x) && !/\d/.test(x));
  // A turn-on/off step is about its layer's own state row (\"Live Flights: ON\"), whatever words the done-when uses for it; a quoted name
  // in the done-when still comes first
  if (layerFirst && wantedState(step)) {
    const q = quoted.map((w) => w.toLowerCase());
    const byQuote = q.length > 0 && rows.some((r) => STATE_ROLES.has(r.role) && q.every((w) => r.text.toLowerCase().includes(w)));
    if (!byQuote) {
      const layer = layerRows(step, rows);
      if (layer.rows.length > 0) return layer;
    }
  }
  const groups = [quoted, d.names, wordsOf(step.instruction).names, wordsOf(step.goal).names];
  const plain = [...wordsOf(step.instruction).plain, ...wordsOf(step.goal).plain, ...d.plain].filter((w) => !GENERIC.has(w));
  const match = (g: string[], named: boolean): { rows: Row[]; subject: string[] } => {
    const subject = [...new Set(g.map((w) => w.toLowerCase()))];
    if (subject.length === 0) return { rows: [], subject };
    const need = named ? (subject.length <= 2 ? subject.length : Math.ceil(subject.length / 2)) : Math.min(2, subject.length);
    return { rows: rows.filter((r) => STATE_ROLES.has(r.role) && subject.filter((w) => r.text.toLowerCase().includes(w)).length >= need), subject };
  };
  // A name that only says where (\"aircraft flying around Changi\") and is on no state row does not hide the row the step is about
  // (\"Live Flights: ON\"): the next group of words is tried, the plain words last
  let first: { rows: Row[]; subject: string[] } | undefined;
  for (const g of groups) {
    if (g.length === 0) continue;
    const got = match(g, true);
    if (got.rows.length > 0) return got;
    first ??= got;
  }
  const loose = match(plain, false);
  return loose.rows.length > 0 || !first ? loose : first;
}

/** What a state row says about the thing, the subject's own words taken out (\"Live Flights: FALLBACK\" -> \": FALLBACK\"). */
const stateText = (r: Row, subject: string[]): string => {
  const i = r.text.lastIndexOf(":");
  return i >= 0 ? r.text.slice(i + 1) : subject.reduce((t, w) => t.toLowerCase().split(w).join(" "), r.text);
};

/** What the step wants of a layer or switch: on, off, or neither. */
function wantedState(step: Pick<StepSpec, "instruction" | "goal" | "done_when">): "on" | "off" | undefined {
  const t = `${step.instruction} ${step.goal} ${step.done_when}`;
  // ON / OFF in capitals is the state word; a lower-case "on" is mostly a preposition ("the map is on Changi"), so it counts only after turn / switch / toggle
  const off = /\b(?:turn|switch|toggle|set|hide)\w*\b[^.]{0,60}\boff\b|\b(?:disable[ds]?|deactivate[ds]?)\b/i.test(t) || /\bOFF\b/.test(t);
  const on = /\b(?:turn|switch|toggle)\w*\b[^.]{0,60}\bon\b|\b(?:enable[ds]?|activate[ds]?)\b|\blayer (?:is )?(?:on|active|enabled)\b|\bis (?:active|enabled)\b/i.test(t) || /\bON\b/.test(t);
  return off && !on ? "off" : on && !off ? "on" : undefined;
}

/** Page evidence that the step failed (never a guess): the line that says so, else "". */
function failureOf(step: Pick<StepSpec, "instruction" | "goal" | "done_when">, rows: Row[], places: readonly PlaceAt[]): string {
  const bad = rows.find((r) => (r.role === "alert" ? ERROR_ALERT_RE.test(r.text) : ["text", "status", "heading", "paragraph", "dialog"].includes(r.role) && ERROR_RE.test(r.text.trim())));
  if (bad) return `error text on the page: ${clip(bad.line, 80)}`;
  // The layer's own state row, and (as before) the rows the step's words name: an error or an OFF in either is evidence
  const first = subjectRows(step, rows);
  const plainSubj = subjectRows(step, rows, false);
  const subj = [...new Set([...first.rows, ...plainSubj.rows])];
  const subject = [...new Set([...first.subject, ...plainSubj.subject])];
  // An error anywhere in a state row that carries the step's subject or place ("Live Flights failed to turn on",
  // "Singapore Changi Airport not found"); the anchored form above is kept for rows about something else
  const place = placeOfStep(step, places);
  const placeWords = place ? words(place.name) : [];
  const carries = (r: Row): boolean => subj.includes(r) || (placeWords.length > 0 && STATE_ROLES.has(r.role) && placeWords.filter((w) => r.text.toLowerCase().includes(w)).length * 2 >= placeWords.length);
  const said = rows.find((r) => carries(r) && !FALLBACK_RE.test(r.text) && errorIn(r.text));
  if (said) return `error text on the page: ${clip(said.line, 80)}`;
  const want = wantedState(step);
  if (want) {
    const states = subj.map((r) => ({ r, s: stateText(r, subject) }));
    // The switch's own state wins over the text rows around it
    if (want === "off") {
      const ctl = subj.filter((r) => CONTROL_ROLES.has(r.role));
      const stillOn = ctl.find((r) => /\[on\]\s*$/.test(r.text));
      if (stillOn && !ctl.some((r) => /\[off\]\s*$/.test(r.text))) return `still ON: ${clip(stillOn.line, 80)}`;
    }
    // "not enabled", "failed to turn on" is failure evidence for a turn-on step, unless the switch itself says [on]
    const fb = (s: string): boolean => FALLBACK_RE.test(s);
    const ctlOn = subj.some((r) => CONTROL_ROLES.has(r.role) && /\[on\]\s*$/.test(r.text));
    const no = want === "on" && !ctlOn ? states.find(({ s }) => !fb(s) && negated(s)) : undefined;
    if (no) return `the page says it did not work: ${clip(no.r.line, 80)}`;
    const on = states.some(({ s }) => fb(s) || staleOn(s) || (ON_RE.test(s) && !OFF_RE.test(s) && !negated(s)));
    const off = states.find(({ s }) => !fb(s) && OFF_RE.test(s));
    if (want === "on" && off && !on) return `an explicit OFF: ${clip(off.r.line, 80)}`;
    if (want === "off" && on && !off) return `still ON: ${clip(states.find(({ s }) => fb(s) || staleOn(s) || (ON_RE.test(s) && !negated(s)))!.r.line, 80)}`;
  }
  const at = positionsOf(rows.map((r) => r.line));
  if (place && at.length > 0 && at.every((p) => Math.abs(p.lat - place.lat) > FAR || Math.abs(p.lon - place.lon) > FAR)) {
    return `the map shows another place than ${place.name}: ${at.map((p) => `${p.lat}, ${p.lon}`).slice(0, 2).join("; ")}`;
  }
  return "";
}

/** The subject rows that read the wanted state (and a count line of the page for a turn-on), joined for the chat; "" when none does. */
function stateShown(subj: Row[], subject: string[], want: "on" | "off", page: readonly string[]): string {
  const counted = COUNT_RE.test(page.join("\n"));
  const hit = subj.filter((r) => {
    const s = stateText(r, subject);
    // owner rule: FALLBACK is working, whatever words follow it, with or without a count
    if (want === "on" && FALLBACK_RE.test(s)) return true;
    // STALE with a count is on too (the data is old, the layer works)
    if (want === "on" && staleOn(s)) return true;
    // "not enabled" / "failed to turn on" is never evidence that the step worked
    if (negated(s, want)) return false;
    if (want === "off") return OFF_RE.test(s);
    // on / active / enabled; a backup feed (backup, limited) counts as on when it shows a count
    if (!ON_RE.test(s) || OFF_RE.test(s)) return false;
    return !/\b(?:backup|limited)\b/i.test(s) || counted || /\d/.test(s);
  });
  if (hit.length === 0) return "";
  const count = want === "on" ? page.find((l) => COUNT_RE.test(l)) : undefined;
  return [...hit.map((r) => r.line), ...(count && !hit.some((r) => r.line === count) ? [count] : [])].slice(0, 3).join("; ");
}

/** Page evidence that the step is in the state it was asked for: the lines that show it, else "". */
function shownOf(step: Pick<StepSpec, "instruction" | "goal" | "done_when">, rows: Row[], page: string[], places: readonly PlaceAt[], before?: readonly string[]): string {
  const want = wantedState(step);
  if (want) {
    const { rows: subj, subject } = subjectRows(step, rows);
    const shown = stateShown(subj, subject, want, page);
    if (shown) return shown;
  }
  const at = positionsOf(page);
  const place = placeOfStep(step, places);
  if (place) {
    const near = at.find((p) => Math.abs(p.lat - place.lat) <= NEAR && Math.abs(p.lon - place.lon) <= NEAR);
    if (near) return `the map is at ${near.lat}, ${near.lon}, which is ${place.name}`;
  } else if (at.length > 0 && MAP_MOVE_RE.test(`${step.instruction} ${step.goal} ${step.done_when}`) && !want && !ACTS_ON_MAP_RE.test(`${step.instruction} ${step.goal} ${step.done_when}`)) {
    // Never for a step that does something ON the map (select, pick, follow an aircraft): a moved map is no evidence of that
    // the place's coordinates are not known to the runner: a position readout on the page, with the agent's word, is the page having moved,
    // when it is not the position the page showed before the action
    const was = before ? positionsOf([...before]) : [];
    const unmoved = was.length > 0 && at.every((p) => was.some((q) => Math.abs(p.lat - q.lat) < 1e-6 && Math.abs(p.lon - q.lon) < 1e-6));
    if (!unmoved) return `the map shows a position: ${at.slice(0, 1).map((p) => `${p.lat}, ${p.lon}`).join("")}`;
  }
  if (placeShown(step.done_when, page)) {
    const w = wordsOf(step.done_when);
    const hits = [...w.names, ...w.exact].map((x) => x.toLowerCase());
    const lines = page.filter((l) => !/^(?:page|address)\b/i.test(l) && hits.some((h) => l.toLowerCase().includes(h)));
    return clip(lines.slice(0, 3).join("; ") || "the page shows the step's place", 140);
  }
  return "";
}

/**
 * A step that puts a place in view on the map (zoom, centre, search for a place, \"in view\"), told by its words; never a layer or switch step.
 * Its proof is the map: a skill that only typed and left the dropdown open has not done it.
 */
export function isPlaceStep(step: Pick<StepSpec, "instruction" | "goal" | "done_when">, places: readonly PlaceAt[] = []): boolean {
  if (wantedState(step)) return false;
  const t = `${step.instruction} ${step.goal} ${step.done_when}`;
  return MAP_MOVE_RE.test(t) && (placeOfStep(step, places) !== undefined || /\b(?:in|into) view\b|\bsearch\w*\b|\bfind\b|\blocate\b|\bgo to\b|\bfly\b/i.test(t));
}

/**
 * The page evidence that a place-in-view step worked, else "": the map reads near the place's coordinates (the lenient place check of an
 * agent step), or, when no coordinates are known for it, the position the page reads is not the one it read before the step. An open dropdown is no evidence.
 */
export function placeEvidence(step: Pick<StepSpec, "instruction" | "goal" | "done_when">, page: string[], places: readonly PlaceAt[], before?: readonly string[]): string {
  const at = positionsOf(page);
  if (at.length === 0) {
    // no coordinates on the page: the place's name in a readout row (text, heading, status), never in a box, option or list of suggestions
    const readout = page.filter((l) => ["text", "heading", "status", "paragraph", "generic", "label"].includes(rowOf(l).role));
    return placeShown(step.done_when, readout) ? clip(readout.find((l) => placeShown(step.done_when, [l])) ?? "the page shows the place", 140) : "";
  }
  const place = placeOfStep(step, places);
  if (place) {
    const near = at.find((p) => Math.abs(p.lat - place.lat) <= NEAR && Math.abs(p.lon - place.lon) <= NEAR);
    return near ? `the map is at ${near.lat}, ${near.lon}, which is ${place.name}` : "";
  }
  const was = before ? positionsOf([...before]) : [];
  const unmoved = was.length > 0 && at.every((p) => was.some((q) => Math.abs(p.lat - q.lat) < 1e-6 && Math.abs(p.lon - q.lon) < 1e-6));
  return unmoved ? "" : `the map shows a position: ${at.slice(0, 1).map((p) => `${p.lat}, ${p.lon}`).join("")}`;
}

export interface Verdict {
  accept: boolean;
  /** The clear page evidence of failure (accept is false then). */
  failure?: string;
  /** What the page shows that makes it accepted (or, with `unread`, why the page was not used). */
  evidence: string;
}

/**
 * The agent's word counts when the page does not say otherwise. Needs the agent's own "Step done: yes". `readable` is false when
 * the one page read failed or ran out of time: that is never a reason to refuse, so the agent's word stands.
 */
export function lenientVerdict(p: {
  step: Pick<StepSpec, "instruction" | "goal" | "done_when">;
  page: string[];
  said?: string;
  readable: boolean;
  places?: readonly PlaceAt[];
  /** The page as it was before the step (the last read of an earlier check), when the runner has one. */
  before?: readonly string[];
  /** What the agent typed in this step (an echo of it on the page is never evidence). */
  typed?: readonly string[];
}): Verdict {
  if (!saidDone(p.said)) return { accept: false, evidence: "" };
  // The agent's answer says it could not do it: never accepted on its word, whatever the page shows
  if (saidNotDone(p.said)) return { accept: false, evidence: "" };
  if (!p.readable) return { accept: true, evidence: "the page could not be read in time, so the agent's own check stands" };
  const rows = p.page.map(rowOf);
  const failure = failureOf(p.step, rows, p.places ?? []);
  if (failure) return { accept: false, failure, evidence: "" };
  // A select/pick step whose chosen thing (the callsign or id the agent named) is on the page's own text: a details card, a panel heading
  const picked = pickShown(p.step, p.said, p.page, p.typed);
  if (picked) return { accept: true, evidence: picked };
  // A button or box that does not name the step's subject (or repeats what the agent typed) is never evidence
  const ev = evidencePage(p.step.done_when, p.page, p.typed);
  const shown = shownOf(p.step, ev.map(rowOf), ev, p.places ?? [], p.before);
  return shown ? { accept: true, evidence: shown } : { accept: false, evidence: "" };
}
