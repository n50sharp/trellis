// R171 (Cheng 8 Dec 2026, verbatim): "As i said it mostly the plan that cased the problem. It tell the agent to do the wrong things."
// The owner's own Changi plan is four plain on-screen goals ("Open <app>. Wait for the loading to complete" / "Zoom to <place>" / "Type
// show live flights over Singapore" / "select any of the aircraft around Singapore and track it"). Tonight's plans instead:
//   - added a part of a step from a skill name the objective never asked for ("... and bring up its data layers panel", hinted with that skill);
//   - hinted a skill that types into a box WITHOUT submitting on the place step (the map never moved);
//   - used a background data command ("Aircraft in area") as the way to pick and select the aircraft (nothing on the owner's screen).
// Here: the planner's rules for that (said in the prompt) and the checks on its answer (run after it is read, again after the repair turn's
// kept skills). A skill or command the owner named (an owner change or chat word, R170) is never taken away here. Nothing here names an app.

import { COMMAND_PREFIX, PLACE_RADIUS_KM, isIdentityKey, showCommandName } from "./command_step.ts";
import { knownPlaceIn } from "../runner/known_places.ts";
import { kindsIn } from "../runner/kinds.ts";
import { namedByOwner } from "./owner_change.ts";
import { appFor, type AppSkill, type PlanContext } from "./parse.ts";

/** R171: how the planner writes steps and hints, in the owner's words; always said. */
export function ownerStyleLines(): string[] {
  return [
    "The owner's planning rules (they win over the skills list and your lessons):",
    "  - Steps come only from the objective and the owner's words: one plain goal per step that the owner can see happen on the app's screen, in the owner's own style.",
    '  - Never add a step, or a part of a step, because a skill or a command exists (no "open a panel", "look up its details" or "read its route" unless the objective or the owner asks for it).',
    '  - Do not narrow what the owner asked: "any" means any one; add no conditions the owner did not say (airborne, climbing, lowest, nearest).',
    "  - What the owner watches happens on the app's screen. Show, zoom, put in view, turn on and select steps use the app's visible ways: its search box (type the words, then press Enter in the same step), or its own command that moves the view.",
    "  - A command that only reads data is never the way to find, pick or select something on its own, nor to show it: alone it answers in the background and nothing changes on the screen. An app with no such read and show commands has its find, pick and select steps done on the app's screen (look at the live map, click one, read its name from the app's own panel), with no way_hint.",
    // R179 (owner, 8 Dec 07:25: \"For picking use context which will produce the live flights callsign name, just choose one and select or track
    // that callsign\"); R176 before it: the fresh command + show-on-screen path, now the first way for every find/pick/select step that has it
    "  - The owner's rule for find, pick and select steps (it comes first): when the app has a read command that lists the live things around a place (their callsigns, names or ids) and its own show command (one that flies to, shows, selects or centres on something), the step names that read command with the place's inputs. The runner chooses one name from current data, shows it on the screen with the show command and posts its name; a later follow or track step names the app's track or info command for that same thing (its id comes from the pick). No clicking on map pixels and no typing into the app's ask box to pick. Data that is not current is looked at once more and never used without saying how old it is. This is also the way when the app draws its items only on a map or canvas.",
    "  - way_hint only when that skill's own goal does exactly this step's goal. A skill that only types or fills a box without submitting never goes on a place, search or show step. A skill whose test did not pass is never named.",
    "  - When unsure, leave way_hint out: the agent sees the app's working skills when it works the step and chooses one itself.",
  ];
}

interface StepLike {
  step_no: number;
  instruction: string;
  goal?: string;
  done_when?: string;
  kind?: "once" | "watch";
  app_origin: string;
  assignee: string;
  way_hint?: unknown;
}

const STOP = new Set(
  "the a an and or of to in on at is are it its this that with for from by as into onto via so then than when while be been now there their its your our any all one some app apps step steps up".split(" "),
);
/** Content words of a text: lower case, no possessive, a plural s dropped. */
function words(t: string): Set<string> {
  return new Set(
    t
      .toLowerCase()
      .replace(/[\u2018\u2019']s\b/g, "")
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 3 && !STOP.has(w))
      .map((w) => (w.length > 4 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w)),
  );
}

/** A skill whose own words say it types or fills a box and does not submit it. */
const NO_SUBMIT = /\bwithout (?:submitting|submit|pressing enter|enter)\b|\b(?:does ?n[o']t|do not|never|no) (?:submit|press enter)\b|\bonly (?:types?|fills?)\b|\bno enter\b/i;
/** A step about a place, a search, showing or typing something. */
const PLACE_STEP = /\b(?:zoom|go to|fly|in view|into view|search|find|show|locat\w*|place|put|move|type|enter|turn (?:\w+ ){0,4}on|switch (?:\w+ ){0,4}on|cent(?:er|re))\b/i;
/** A command whose own words say it changes what the app shows (its view), not only answers data. */
const VIEW_WORDS = /\b(?:show|view|fly|zoom|display|focus|select|cent(?:er|re)|open)\b/i;
/** A step that shows something or moves the view. */
const SHOW_STEP = /\b(?:zoom|in view|into view|show|display|turn (?:\w+ ){0,4}on|switch (?:\w+ ){0,4}on|go to|fly)\b/i;
/** A step that selects something on the screen. */
const SELECT_STEP = /\b(?:select|highlight|click)\b/i;
/** A step that picks one thing out of many. */
const PICK_STEP = /\b(?:find|identify|pick|choose|settle on|spot)\b/i;
/** R173: a step about the thing already chosen ("that aircraft", "the selected one"): reading its details or track, not choosing. */
const CHOSEN = /\b(?:that|this|the same)\s+(?:same\s+)?(?:\w+\s+)?(?:aircraft|plane|flight|ship|vessel|vehicle|one|item|thing|target)\b|\bthe\s+(?:selected|chosen|highlighted|picked|tracked|followed)\b|\bthe\s+\w+\s+(?:already\s+)?(?:chosen|selected|picked)\b/i;
/** A part of a step about waiting for the app or its loading is never an invented part. */
const WAITING = /\b(?:wait|load)/i;

/** The skills listed for a step's app (any machine). */
function appSkills(step: StepLike, ctx: PlanContext): AppSkill[] {
  return (ctx.app_abilities ?? []).filter((a) => a.app === step.app_origin || appFor([step.app_origin], a.app) !== undefined).flatMap((a) => a.skills);
}

/** Everything the owner said: the changes (R170) and the Agent Chat instructions (R171). */
function ownerWords(ctx: PlanContext): string[] {
  return [...(ctx.owner_changes ?? []), ...(ctx.owner_notes ?? [])];
}

const hintSkill = (h: unknown): string => (h && typeof h === "object" && typeof (h as { skill?: unknown }).skill === "string" ? (h as { skill: string }).skill : "");

/** Sets a step's words; a goal or done-when that only repeated the old words follows them. */
function reword<T extends StepLike>(step: T, instruction: string): T {
  const out = { ...step, instruction };
  if (step.goal === undefined || step.goal === step.instruction) out.goal = instruction;
  if (step.done_when === undefined || step.done_when === step.instruction) out.done_when = instruction;
  return out;
}

/**
 * R171 rule 1: a step the planner hinted with a page skill whose name the objective never asks for got a part made from that skill
 * ("Open <app> and bring up its data layers panel so the map is ready", hinted "Open the app's data layers panel ..."). That part and the
 * hint go: the part shares two or more words with the skill's name and almost none with the objective or the owner's words. The step's
 * first part stays, and a part about waiting for the app to load is never taken out.
 */
function trimInvented<T extends StepLike>(step: T, ctx: PlanContext, allowed: Set<string>): T {
  const name = hintSkill(step.way_hint);
  if (!name || name.startsWith(COMMAND_PREFIX) || ownerWords(ctx).some((w) => namedByOwner(w, name))) return step;
  const skill = appSkills(step, ctx).find((k) => k.name === name && !k.command);
  if (!skill) return step;
  const nameWords = new Set([...words(skill.name)].filter((w) => !skill.inputs.some((i) => words(i).has(w))));
  const parts = step.instruction.split(/\s*,\s*(?:and|then)\s+|\s+and then\s+|\s+and\s+|\s*;\s*/i);
  if (parts.length < 2) return step;
  const kept = parts.filter((part, i) => {
    if (i === 0 || WAITING.test(part)) return true;
    const w = [...words(part)];
    const fromSkill = w.filter((x) => nameWords.has(x)).length;
    const fromOwner = w.filter((x) => allowed.has(x)).length;
    return !(fromSkill >= Math.min(2, nameWords.size) && fromOwner * 3 < w.length);
  });
  if (kept.length === parts.length) return step;
  const out = reword(step, kept.join(" and ").replace(/[\s.,;:]+$/, ""));
  delete out.way_hint;
  return out;
}

/**
 * R171 rules 2 and 3 on one step's hint: a skill that types without submitting never goes on a place, search, show or type step; a command
 * that only reads data is never the way to show (zoom, put in view, turn on) or to select on the screen; a once step that picks something
 * with such a command also shows the pick on the app's screen. A watch reading the chosen thing (its track) keeps its command.
 */
function fixHint<T extends StepLike>(step: T, ctx: PlanContext): T {
  const name = hintSkill(step.way_hint);
  if (!name) return step;
  const bare = name.startsWith(COMMAND_PREFIX) ? name.slice(COMMAND_PREFIX.length) : name;
  if (ownerWords(ctx).some((w) => namedByOwner(w, bare))) return step;
  const skills = appSkills(step, ctx);
  const words_ = `${step.instruction} ${step.goal ?? ""}`;
  if (!name.startsWith(COMMAND_PREFIX)) {
    const skill = skills.find((k) => k.name === name);
    if (skill && NO_SUBMIT.test(`${skill.name} ${skill.goal}`) && PLACE_STEP.test(words_)) {
      const out = { ...step };
      delete out.way_hint;
      return out;
    }
    return step;
  }
  const command = skills.find((k) => k.command && k.name === bare);
  if (!command?.command?.reads_only || VIEW_WORDS.test(`${command.name} ${command.goal}`) || step.kind === "watch") return step;
  // R173: a find / pick / select / show step is done on the screen (the data may be hours old; Changi run 3 picked QFA2 from a 5-hour-old answer)
  if (CHOSEN.test(step.instruction)) return step;
  // R176: except a find / pick / select step of an app that has its own show command: the runner uses the read only when its data is current, shows
  // the pick on the screen with that command (R165) and posts its name. An app that draws its things only on a map canvas has no other way (Ryzen
  // v1.0.16 run 1: no page text for any aircraft, no image model). A step that only shows still uses the app's visible ways.
  const showable = skills.some((k) => k.command?.reads_only && k.name !== command.name && showCommandName(k.name));
  if (showable && (PICK_STEP.test(step.instruction) || SELECT_STEP.test(step.instruction))) return step;
  if (PICK_STEP.test(step.instruction) || SELECT_STEP.test(step.instruction) || SHOW_STEP.test(step.instruction)) {
    const out = { ...step };
    delete out.way_hint;
    return out;
  }
  return step;
}

/** R171: the hint checks alone (after the repair turn's kept skills, which may bring a hint back), then R179's owner pick rule. */
export function ownerStyleHints<T extends StepLike>(steps: T[], ctx: PlanContext): T[] {
  return ownerPickWay(
    steps.map((s) => fixHint(s, ctx)),
    ctx,
  );
}

// ---- R179: the owner's pick rule ---------------------------------------------------------------------------------------------------

/** R175/R179: a watch that follows the thing an earlier step chose ("Follow that same aircraft", "keep tracking it"). */
const FOLLOWS = /\b(?:that|the|this) same\b|\b(?:follow|track|watch|keep)\w*\s+(?:it|that|this|the (?:chosen|selected|picked|same))\b/i;
const leafOf = (input: string): string => input.slice(input.lastIndexOf(".") + 1);
const isLat = (i: string): boolean => /^(?:lat|latitude)$/i.test(leafOf(i));
const isLon = (i: string): boolean => /^(?:lon|lng|longitude)$/i.test(leafOf(i));
const isRadius = (i: string): boolean => /^radius(?:_km)?$/i.test(leafOf(i));
const isPlaceName = (i: string): boolean => /^(?:place|location|where)$/i.test(leafOf(i));
/** A step with no way of its own (none, "agent" or "direct"): only such a step gets the owner's pick way. */
const noWay = (h: unknown): boolean => h === undefined || h === null || h === "" || (typeof h === "string" && /^(?:agent|direct)$/i.test(h.trim()));

/** The place the plan is about, with its coordinates: a step's command inputs that carry them, else a well-known place its words name. */
function planPlace<T extends StepLike>(step: T, steps: T[], ctx: PlanContext): { name: string; lat: number; lon: number } | undefined {
  for (const s of steps) {
    const h = s.way_hint;
    const inputs = h && typeof h === "object" ? ((h as { inputs?: Record<string, unknown> }).inputs ?? {}) : {};
    const lat = Object.entries(inputs).find(([k]) => isLat(k))?.[1];
    const lon = Object.entries(inputs).find(([k]) => isLon(k))?.[1];
    if (lat !== undefined && lon !== undefined && Number.isFinite(Number(lat)) && Number.isFinite(Number(lon))) {
      const name = Object.entries(inputs).find(([k]) => isPlaceName(k))?.[1];
      return { name: typeof name === "string" ? name : "", lat: Number(lat), lon: Number(lon) };
    }
  }
  const known = knownPlaceIn(`${step.instruction} ${step.goal ?? ""}`) ?? knownPlaceIn([...steps.map((s) => s.instruction), ctx.mission.objective].join(" "));
  return known ? { name: known.name, lat: known.lat, lon: known.lon } : undefined;
}

/** The app's read command that lists the live things of the kind a step picks, around a place (never a show command, never one that needs an id). */
function listCommandFor(words_: string, skills: AppSkill[]): AppSkill | undefined {
  const kinds = kindsIn(words_);
  if (kinds.size === 0) return undefined;
  return skills.find((k) => {
    const c = k.command;
    if (!c?.reads_only || showCommandName(k.name) || c.inputs.some((i) => isIdentityKey(leafOf(i)))) return false;
    if (!(c.inputs.some(isLat) && c.inputs.some(isLon)) && !c.inputs.some(isPlaceName)) return false;
    return [...kindsIn(`${k.name} ${k.goal}`)].some((x) => kinds.has(x));
  });
}

/** The app's read command that reads ONE thing by its id (track or info) of that kind; a follow/track step prefers a track command. */
function trackCommandFor(words_: string, kinds: Set<string>, skills: AppSkill[]): AppSkill | undefined {
  const fits = skills.filter((k) => {
    const c = k.command;
    if (!c?.reads_only || showCommandName(k.name) || !c.inputs.some((i) => isIdentityKey(leafOf(i)))) return false;
    return [...kindsIn(`${k.name} ${k.goal}`)].some((x) => kinds.has(x));
  });
  const follows = /\b(?:follow|track)\w*/i.test(words_);
  return fits.find((k) => follows === /\btrack\w*/i.test(k.name)) ?? fits[0];
}

/**
 * R179 (owner, 8 Dec 07:25, verbatim: "For picking use context which will produce the live flights callsign name, just choose one and select or
 * track that callsign"): a find / pick / select once step with no way of its own, on an app that has a read command listing the live things of
 * that kind around a place AND its own show command, runs that read command with the plan's place (the runner chooses one name from current
 * data, shows it with the show command, posts it; old data is never used, R173). A later watch that follows "that same" thing, with no way of
 * its own, reads it with the app's track or info command (its id is filled from the pick). Changi run v1.0.18 step 4 went to the agent, which
 * clicked map pixels and typed into the app's ask box, and was refused three times. A step a skill or the owner already named keeps it.
 */
function ownerPickWay<T extends StepLike>(steps: T[], ctx: PlanContext): T[] {
  let picked: { kinds: Set<string> } | undefined;
  return steps.map((step) => {
    const skills = appSkills(step, ctx);
    const words_ = `${step.instruction} ${step.goal ?? ""}`;
    const showable = skills.some((k) => k.command?.reads_only && showCommandName(k.name));
    const h = step.way_hint;
    const named = hintSkill(h);
    if (named.startsWith(COMMAND_PREFIX) && step.kind !== "watch" && (PICK_STEP.test(step.instruction) || SELECT_STEP.test(step.instruction))) {
      const cmd = skills.find((k) => k.command && k.name === named.slice(COMMAND_PREFIX.length));
      if (cmd && listCommandFor(words_, [cmd])) picked = { kinds: kindsIn(`${words_} ${cmd.name} ${cmd.goal}`) };
      return step;
    }
    if (!showable || !noWay(h)) return step;
    if (step.kind !== "watch" && (PICK_STEP.test(step.instruction) || SELECT_STEP.test(step.instruction)) && !CHOSEN.test(step.instruction)) {
      const list = listCommandFor(words_, skills);
      const place = list ? planPlace(step, steps, ctx) : undefined;
      if (!list || !place) return step;
      const inputs: Record<string, string> = {};
      for (const i of list.command!.inputs) {
        if (isLat(i)) inputs[i] = String(place.lat);
        else if (isLon(i)) inputs[i] = String(place.lon);
        else if (isRadius(i)) inputs[i] = String(PLACE_RADIUS_KM);
      }
      if (Object.keys(inputs).length === 0) {
        const at = list.command!.inputs.find(isPlaceName);
        if (!at || !place.name) return step;
        inputs[at] = place.name;
      }
      picked = { kinds: kindsIn(`${words_} ${list.name} ${list.goal}`) };
      return { ...step, way_hint: { skill: `${COMMAND_PREFIX}${list.name}`, inputs } };
    }
    if (step.kind === "watch" && picked && FOLLOWS.test(step.instruction)) {
      const track = trackCommandFor(words_, picked.kinds, skills);
      if (!track) return step;
      // no inputs: the id (icao24, callsign) is filled from the pick's own record (commandArgs reads the earlier answer)
      return { ...step, way_hint: { skill: `${COMMAND_PREFIX}${track.name}`, inputs: {} } };
    }
    return step;
  });
}

/** R171: every check on a read plan: invented parts out, then the hint checks. The step count and order never change here. */
export function ownerStyleSteps<T extends StepLike>(steps: T[], ctx: PlanContext): T[] {
  const m = ctx.mission;
  const allowed = words([m.objective, ...(m.sub_objectives ?? []), ...m.success_criteria, ...m.constraints, ...ownerWords(ctx)].join(" "));
  return ownerStyleHints(
    steps.map((s) => trimInvented(s, ctx, allowed)),
    ctx,
  );
}
