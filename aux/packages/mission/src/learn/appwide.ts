// D108e (Kheira v1.0.7): exploring never leaves the app changed for the owner. Some presses change how the WHOLE app looks or reads: a language
// or region choice, layout and docking, a theme, units, a panel's size. The Ryzen run of 5 Dec (15 min) pressed "Deutsch DE": the app switched
// to German, kept that after a reload, and no English button name could be found again in the 24 test runs.
// This file says which controls those are and how a press of one is put back; objective.ts presses each kind at most once, puts it back at once
// and says so in its closing message. Generic by rule: nothing here names an app.

import { switchBase, switchLabels } from "./goal.ts";

export type AppWideKind = "language" | "layout" | "theme" | "units" | "size";

/** The plain word for a kind, for the closing message. */
export const APP_WIDE_WORDS: Record<AppWideKind, { choice: string; many: string }> = {
  language: { choice: "language", many: "languages" },
  layout: { choice: "layout", many: "layout choices" },
  theme: { choice: "theme", many: "theme choices" },
  units: { choice: "units", many: "unit choices" },
  size: { choice: "panel size", many: "panel size choices" },
};

/** The state a control shows: pressed, checked, expanded or selected (the first it shows). */
export const stateOf = (r: { checked?: boolean | "mixed"; pressed?: boolean; expanded?: boolean; selected?: boolean } | undefined): boolean | undefined =>
  !r ? undefined : typeof r.pressed === "boolean" ? r.pressed : typeof r.checked === "boolean" ? r.checked : typeof r.expanded === "boolean" ? r.expanded : typeof r.selected === "boolean" ? r.selected : undefined;

const key1 = (s: string): string => s.replace(/\s+/g, " ").trim().toLowerCase();

const LANGUAGE_NAMES = new Set(["english", "español", "espanol", "spanish", "français", "francais", "french", "deutsch", "german", "italiano", "italian", "português", "portugues", "portuguese", "nederlands", "dutch", "svenska", "norsk", "dansk", "suomi", "polski", "polish", "čeština", "česky", "türkçe", "turkce", "turkish", "русский", "russian", "українська", "ελληνικά", "العربية", "arabic", "עברית", "हिन्दी", "hindi", "日本語", "japanese", "한국어", "korean", "中文", "简体中文", "繁體中文", "chinese", "tiếng việt", "bahasa indonesia", "bahasa melayu", "ไทย"]);
// a language's own name, then at most a short code in the list's style: "Deutsch DE", "English (US)", "Français - FR"
const CODE = /^[\s\-–—·|/(]*[a-z]{2,3}(?:[-_][a-z]{2,4})?[\s)]*$/i;
const GROUP_KIND: Array<[RegExp, AppWideKind]> = [
  [/\b(languages?|locales?|regions?|countr(?:y|ies)|langue|idioma|sprache|lingua)\b/i, "language"],
  [/\b(themes?|appearance|colou?r (?:scheme|mode))\b/i, "theme"],
  [/\b(units?|measurements?)\b/i, "units"],
  [/\b(layout|docking|dock)\b/i, "layout"],
];
const NAME_KIND: Array<[RegExp, AppWideKind]> = [
  [/\b(?:un)?dock\b|\blayout\b|\b(?:move|snap|pin|swap)\b.*\b(?:left|right|top|bottom)\b|\b(?:left|right)\s+(?:sidebar|panel|pane)\b/i, "layout"],
  [/\b(?:minimi[sz]e|maximi[sz]e|resize|shrink|enlarge|widen|narrow)\b|\bfull[\s-]?screen\b|\b(?:font|text) size\b|\b(?:larger|smaller|bigger) (?:text|font)\b|\b(?:expand|collapse)\b.*\b(?:panel|sidebar|pane)\b/i, "size"],
  [/\b(?:dark|light|night|high[\s-]contrast)\s+(?:mode|theme)\b|\b(?:themes?|colou?r scheme)\b/i, "theme"],
  [/\b(?:metric|imperial|celsius|fahrenheit|km\/h|mph|knots|units?)\b|°\s?[cf]\b/i, "units"],
];

/** Is this one choice of a list of languages (the language's own name, then at most a short code)? */
function languageOption(name: string): boolean {
  const n = key1(name);
  if (LANGUAGE_NAMES.has(n)) return true;
  for (const l of LANGUAGE_NAMES) if (n.startsWith(`${l} `) && CODE.test(n.slice(l.length))) return true;
  return false;
}

/**
 * The kind of whole-app change a press of this control makes, or null when it is an ordinary control. A bare "Language" or "Settings" button
 * that only opens a list is NOT one: opening a list changes nothing; the choices inside it are.
 */
export function appWideKind(f: { name: string; group?: string }): AppWideKind | null {
  const name = f.name.replace(/\s+/g, " ").trim();
  if (switchBase(name) !== null && !/\b(dark|light|night)\s+(mode|theme)\b/i.test(name)) return null; // a layer switch ("Weather: OFF") is the app's own feature
  if (languageOption(name)) return "language";
  // a bare noun ("Theme", "Units", "Layout") opens a list or a menu, like a bare "Language": the choices inside it are what change the app
  if (/^(?:the\s+)?(?:themes?|units?|layout|appearance|size|dock|docking)$/i.test(name)) return null;
  for (const [re, k] of NAME_KIND) if (re.test(name)) return k;
  if (f.group) for (const [re, k] of GROUP_KIND) if (re.test(f.group)) return k;
  return null;
}

/**
 * D108g: is this app chrome (how the app looks, reads or is reached) rather than something the app does? Language, layout, docking, panel size,
 * theme and units (appWideKind), and attribution, help, about, sign-in or keys, share links. Exploring tries what the app does first and chrome
 * last, so a short run spends its time on the real features. A control behind a chrome panel (its path starts there) is chrome too.
 */
const CHROME_NAME = [
  /^(?:the\s+)?(?:themes?|units?|layout|appearance|size)$/i,
  /\b(?:panel|sidebar|window|screen) size\b|\bdock(?:ing|ed)?\b/i,
  /\b(?:attributions?|copyright|acknowledg(?:e)?ments?)\b/i,
  /\b(?:help|tutorials?|tours?|welcome|feedback|support|privacy|terms|cookies?|licen[cs]es?|keyboard shortcuts?|shortcuts?)\b/i,
  /\b(?:sign[\s-]?in|sign[\s-]?up|sign[\s-]?out|log[\s-]?in|log[\s-]?out|login|logout|oauth|keys|api[\s-]?key|access (?:key|tokens?))\b/i,
  // closing, skipping or putting off a popup does nothing in the app
  /^(?:close|collapse|dismiss|hide)\b(?!\s+(?:approach|call|pass))|^(?:skip|don[’']?t show|not now|maybe later|got it)\b|^(?:back|next|previous|ok|okay|cancel|done|tour)$/i,
  // "share" only as the thing done ("Share view", "Share link"), never inside a feature's name ("Bike Share")
  /^share\b|\bshare (?:links?|url|this)\b|\b(?:permalink|embed|short ?links?)\b|\bcopy (?:the )?(?:link|url|address)\b/i,
  /^(?:my\s+)?account(?: settings)?$|^about\b/i,
  /\blanguages?\b/i,
];
/** D108g: a button that puts a first-visit card away ("SKIP · ESC", "Don't show this again", "Not now"). */
export const isPopupDismiss = (name: string): boolean => /^\s*(?:skip\b|don[’']?t show|not now\b|maybe later\b|got it\b|dismiss\b)/i.test(name);

/**
 * D108g: a button that makes or removes something ("NEW SCENE", "+ CAPTURE SHOT", "DEL"). An app may ask for a name or a yes in a browser box,
 * which freezes the page until a person answers it, so exploring tries these after everything else: a freeze then costs nothing.
 */
export const mayRaiseBox = (name: string): boolean => /^\s*\+?\s*(?:new\s|create\b|capture\b|update\b|del\b)/i.test(name) && switchBase(name.trim()) === null;

export function isChrome(f: { name: string; group?: string; path?: readonly string[] }): boolean {
  if (appWideKind(f) !== null) return true;
  const name = f.name.replace(/\s+/g, " ").trim();
  // a layer switch ("Weather: OFF") is the app's own feature, whatever it is called
  if (switchBase(name) !== null) return false;
  if (CHROME_NAME.some((re) => re.test(name))) return true;
  const first = f.path?.[0];
  return first !== undefined && first !== name && isChrome({ name: first });
}

type RefLike = { name: string; role: string; heading?: string; checked?: boolean | "mixed"; pressed?: boolean; expanded?: boolean; selected?: boolean };

/** How a press is put back, worked out BEFORE it is made; or why it is better not to press it. */
export type PutBackPlan =
  | { how: "again"; was: boolean | "on" | "off" } // a switch or toggle: press it a second time
  | { how: "original"; control: string } // a list of choices: press the one the app used before
  | { how: "none"; skip: string; current?: boolean };

/**
 * The control `target` changes the whole app. Can the press be put back? A switch is pressed again; a list of choices is put back by pressing
 * the choice the page shows as the one in use. When the page shows neither, the press is not made: it could not be undone.
 */
export function planPutBack(refs: readonly RefLike[], target: RefLike, kind: AppWideKind): PutBackPlan {
  const myState = stateOf(target);
  const base = switchBase(target.name);
  if (base !== null) return { how: "again", was: switchLabels(target.name)!.start };
  const siblings = refs.filter((r) => key1(r.name) !== key1(target.name) && appWideKind({ name: r.name, ...(r.heading ? { group: r.heading } : {}) }) === kind);
  const inUse = siblings.find((r) => stateOf(r) === true);
  if (myState === true) {
    if (siblings.length > 0) return { how: "none", skip: "it is the choice the app uses now, so pressing it changes nothing", current: true };
    return { how: "again", was: true };
  }
  if (inUse) return { how: "original", control: inUse.name };
  if (myState === false && siblings.length === 0) return { how: "again", was: false };
  return { how: "none", skip: `it changes how the whole app looks or reads and I could not tell how to put it back, so I did not press it` };
}
