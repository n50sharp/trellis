import { normSpace, originOf } from "../util/text.ts";

// explore-an-app. Two pure helpers for a Watch/Learn session the AGENT runs on one of its panes:
//   - exploreCheck: the safe-actions guard. While a session is marked exploring the agent may only look and move around the
//     app (navigate inside the app's own site, click links / tabs / menus, open and close dialogs, scroll, type into search
//     boxes). Anything that saves, sends, buys, deletes, signs out, downloads, types a password or leaves the site is refused
//     with a plain reason the agent can read back to the owner.
//   - agentEvents: the agent's own pane actions as the recorder's input events, so what the agent clicks and types is recorded
//     as the same steps the owner's hands make (Recorder, skillfile.ts). The element is named from the view taken BEFORE the
//     action (a hint on the event), because the page has already changed when the recorder would look.
// Design: docs/learn-mode.md. Wiring: aux-node/src/wire_learn.ts (agent Watch/Learn).

import { switchBase, switchLabels } from "./goal.ts";
import { secretField, secretText } from "./redact.ts";
import { controlKey, elementAt, type RecInputEvent, type RecTargetHint } from "./recorder.ts";
import { findItemLists, itemRefs, type ItemList } from "./items.ts";
import { isRiskyByVerbAndObject } from "./risk.ts";
import type { SeedCoverageItem } from "./coverage.ts";
import type { PaneView } from "./types.ts";

/** The longest an exploring session runs when the agent does not say: 15 minutes (10 was too short to cover an app's features). */
export const EXPLORE_DEFAULT_MS = 15 * 60_000;
/** The most it may run, whatever the agent asks for: 30 minutes. */
export const EXPLORE_MAX_MS = 30 * 60_000;

/** The time limit in ms for a requested number of minutes: default 15, at most 30. */
export function exploreLimitMs(minutes: unknown): number {
  if (typeof minutes !== "number" || !Number.isFinite(minutes) || minutes < 1) return EXPLORE_DEFAULT_MS;
  return Math.min(EXPLORE_MAX_MS, Math.round(minutes * 60_000));
}

/** A pane view; a link's ref says where it goes (href: absolute http/https), as the pane driver's snapshot gives it (pane/src/driver/snapshot.ts linkTarget). */
export type ExploreView = Omit<PaneView, "refs"> & { refs: Array<PaneView["refs"][number] & { href?: string; heading?: string }> };

export type ExploreVerdict = { ok: true } | { ok: false; reason: string };

/** Buttons named like these save, send, buy, delete or leave: never pressed while exploring (reset/clear judged with object). */
const RISKY_NAME = /\b(save|send|submit|delete|remove|buy|pay|purchase|confirm|publish|checkout|check out|place order|order now|erase|destroy|discard|archive|approve|reject|transfer|apply changes|sign out|log out|logout|unsubscribe|subscribe|reset|resets|clear|clears|merge|deploy|post|create|add to cart|download|export)\b/i;
const DOWNLOAD_NAME = /\b(download|export)\b/i;
const FILE_NAME = /\.(zip|gz|tgz|7z|rar|exe|msi|dmg|pkg|deb|rpm|iso|csv|xlsx?|docx?|pptx?|pdf)\s*(\(|$)/i;
const DOWNLOAD_HREF = /\.(zip|gz|tgz|7z|rar|exe|msi|dmg|pkg|deb|rpm|iso|csv|xlsx?|docx?|pptx?|pdf)(\?|#|$)/i;
const SEARCH_FIELD = /\b(search|find|filter|query|look ?up|go to|jump to)\b/i;
const SAFE_KEYS = new Set(["Escape", "Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown", "Enter", " ", "Backspace"]);
const KINDS = new Set(["click", "type", "key", "scroll", "navigate", "select", "wait", "screenshot", "batch"]);

const refuse = (reason: string): ExploreVerdict => ({ ok: false, reason });

/**
 * A tab of the owner's own browser (through the add-on) gives the page as text, one line per element: `[e12] link "Name" (flags)`,
 * with `Page:`, `URL:` and `Viewport:` lines on top. This reads that text as the same view a Kheira pane gives (no boxes, no link
 * addresses: the add-on's snapshot does not carry them). `fallback` fills what the text lacks (the tab's own address and title).
 */
export function exploreViewFromText(text: string, fallback: { url?: string; title?: string } = {}): ExploreView {
  const lines = String(text ?? "").split(/\r?\n/);
  let title = "";
  let url = "";
  let viewport = { w: 1280, h: 800 };
  const refs: ExploreView["refs"] = [];
  for (const line of lines) {
    const page = /^Page:\s*(.*)$/.exec(line);
    if (page) {
      if (page[1] !== "(untitled)") title = page[1]!.trim();
      continue;
    }
    const u = /^URL:\s*(\S+)/.exec(line);
    if (u) {
      url = u[1]!;
      continue;
    }
    const vp = /^Viewport:\s*(\d+)x(\d+)/.exec(line);
    if (vp) {
      viewport = { w: Number(vp[1]), h: Number(vp[2]) };
      continue;
    }
    const el = /^\[@?(e\d+)\]\s+(\S+)(?:\s+"((?:[^"\\]|\\.)*)")?(?:\s+\(((?:[^")]|"(?:[^"\\]|\\.)*")*)\))?\s*$/.exec(line);
    if (!el) continue;
    const name = (el[3] ?? "").replace(/\\"/g, '"');
    refs.push({ ref: el[1]!, role: el[2]!.toLowerCase(), name, ...(name === "Sensitive field" ? { sensitive: true } : {}), ...flagStates(el[4]) });
  }
  return { url: url || fallback.url || "", title: title || fallback.title || "", viewport, refs };
}

type Ref = ExploreView["refs"][number];

/** The on/off states a snapshot line's "(...)" group says (the words elementFlags writes), so a press that flips one can be seen. */
function flagStates(group = ""): Pick<Ref, "checked" | "pressed" | "expanded" | "selected"> {
  const flags = new Set((group.match(/(?:[^,"]|"(?:[^"\\]|\\.)*")+/g) ?? []).map((s) => s.trim()).filter(Boolean));
  return {
    ...(flags.has("checked") ? { checked: true } : flags.has("mixed") ? { checked: "mixed" as const } : {}),
    ...(flags.has("pressed") || flags.has("not pressed") ? { pressed: flags.has("pressed") } : {}),
    ...(flags.has("expanded") || flags.has("collapsed") ? { expanded: flags.has("expanded") } : {}),
    ...(flags.has("selected") ? { selected: true } : {}),
  };
}

/** The element an action names: by ref, by its visible words, or by the point. */
function target(view: ExploreView, a: Record<string, unknown>): Ref | undefined {
  if (typeof a["ref"] === "string") return view.refs.find((r) => r.ref === a["ref"]);
  if (typeof a["text"] === "string" && a["kind"] === "click") {
    const want = a["text"].trim().toLowerCase();
    if (want === "") return undefined;
    return view.refs.find((r) => r.name.trim().toLowerCase() === want) ?? view.refs.find((r) => r.name.toLowerCase().includes(want));
  }
  if (typeof a["x"] === "number" && typeof a["y"] === "number") return elementAt(view.refs, a["x"], a["y"]) as Ref | undefined;
  return undefined;
}

/**
 * Tells the feature list what an act did, BEFORE it runs: a click of a named control (what the page shows next that was not there is
 * credited to it, as the presses that reveal those controls), or an address load (the page starts over). `view` is the page the act was made on.
 */
export function noteAct(list: FeatureList, req: unknown, view: ExploreView): void {
  if (!req || typeof req !== "object") return;
  const a = req as Record<string, unknown>;
  if (a["kind"] === "batch" && Array.isArray(a["actions"])) {
    for (const x of a["actions"]) noteAct(list, x, view);
    return;
  }
  if (a["kind"] === "navigate") list.loaded();
  else if (a["kind"] === "click") {
    const name = target(view, a)?.name?.trim();
    if (name) list.pressed(name, view.url);
  }
}

function leavesSite(href: string, view: ExploreView, appOrigin: string): boolean {
  let abs: string;
  try {
    abs = new URL(href, view.url).href;
  } catch {
    return true;
  }
  if (!/^https?:/i.test(abs)) return !/^about:blank$/i.test(abs) && !/^#/.test(href);
  return originOf(abs) !== appOrigin;
}

function one(a: Record<string, unknown>, view: ExploreView, appOrigin: string): ExploreVerdict {
  const kind = a["kind"];
  if (typeof kind !== "string" || !KINDS.has(kind)) return refuse(`while exploring I only look and move around, so "${String(kind)}" is not allowed`);
  if (kind === "wait" || kind === "screenshot") return { ok: true };
  if (kind === "navigate") {
    const url = typeof a["url"] === "string" ? a["url"] : "";
    if (!/^https?:\/\//i.test(url)) return refuse("that address is not a web page of the app");
    if (originOf(url) !== appOrigin) return refuse("that address is outside the app's site, and exploring stays inside the app");
    return { ok: true };
  }
  if (kind === "key") {
    const mods = Array.isArray(a["modifiers"]) ? a["modifiers"] : [];
    const key = typeof a["key"] === "string" ? a["key"] : "";
    if (mods.some((m) => m === "Control" || m === "Meta" || m === "Alt")) return refuse("shortcuts can change things, so exploring does not press them");
    if (!SAFE_KEYS.has(key)) return refuse(`the ${key || "that"} key is not part of looking around`);
    return { ok: true };
  }
  if (kind === "scroll") return { ok: true };
  const el = target(view, a);
  const label = el?.name?.trim() ?? "";
  if (kind === "type") {
    if (el && (secretField(el) || /password|passcode|one[- ]time|\bpin\b|\botp\b/i.test(label))) return refuse("that is a password or secret field: exploring never types there, and I never ask for passwords");
    if (typeof a["text"] === "string" && secretText(a["text"])) return refuse("that text looks like a password or key, so I will not type it");
    if (!el) return refuse("exploring types only into a search box, and I could not find which field that is");
    if (!(el.role === "searchbox" || SEARCH_FIELD.test(label))) return refuse(`exploring types only into search boxes, and "${label || "that field"}" is not one`);
    return { ok: true };
  }
  // click / select
  if (el) {
    if (secretField(el)) return refuse("that is a password or secret field: exploring never uses it");
    if (isRiskyByVerbAndObject(label, RISKY_NAME)) {
      if (DOWNLOAD_NAME.test(label)) return refuse(`"${label}" starts a download, and exploring does not download files`);
      return refuse(`"${label}" could save, send, change or remove something, so exploring does not press it`);
    }
    if (typeof el.href === "string" && el.href !== "") {
      if (leavesSite(el.href, view, appOrigin)) return refuse(`"${label || "that link"}" leaves the app's site, and exploring stays inside the app`);
      if (DOWNLOAD_HREF.test(el.href)) return refuse(`"${label || "that link"}" is a file download, and exploring does not download files`);
    } else if (el.role === "link" && FILE_NAME.test(label)) {
      // A tab of the owner's browser has no link addresses to look at, so a link named like a file is judged by its name
      return refuse(`"${label}" looks like a file download, and exploring does not download files`);
    }
  } else if (typeof a["text"] === "string" && isRiskyByVerbAndObject(a["text"], RISKY_NAME)) {
    return refuse(`"${a["text"]}" could save, send, change or remove something, so exploring does not press it`);
  } else {
    // A ref from an earlier page (or a point/text with nothing under it) cannot be checked, and the pane
    // driver's stale-ref heal could match it to a different element (for example a Delete button), so it is refused.
    return refuse("I cannot find that on the page as it is now, so I do not press it; I take a fresh look at the page first");
  }
  return { ok: true };
}

/**
 * Is this pane action one an exploring agent may do? `view` is the pane as it is now; `appOrigin` the app's own site.
 * A batch is refused whole when any step is.
 */
export function exploreCheck(req: unknown, ctx: { view: ExploreView; appOrigin: string }): ExploreVerdict {
  if (!req || typeof req !== "object") return refuse("that is not a pane action");
  const here = originOf(ctx.view.url);
  const appOrigin = originOf(ctx.appOrigin) || ctx.appOrigin;
  const a = req as Record<string, unknown>;
  if (here && appOrigin && here !== appOrigin && a["kind"] !== "navigate") return refuse("the page is outside the app's site now, so I stop acting here; the owner can sign in or go back first");
  const steps = a["kind"] === "batch" && Array.isArray(a["actions"]) ? (a["actions"] as Array<Record<string, unknown>>) : [a];
  for (const s of steps) {
    if (!s || typeof s !== "object") return refuse("that is not a pane action");
    const v = one(s, ctx.view, appOrigin);
    if (!v.ok) return v;
  }
  return { ok: true };
}

const mid = (b: { x: number; y: number; w: number; h: number }): { x: number; y: number } => ({ x: Math.round(b.x + b.w / 2), y: Math.round(b.y + b.h / 2) });

function hint(r: Ref | undefined, view?: ExploreView): RecTargetHint | undefined {
  // The on/off state the page showed before the action (a switch with no ON/OFF in its name is still a switch)
  // a control the page showed closed (a popover or menu opener) also carries what was on the page before the click
  const closed = r && view && (r as { expanded?: boolean }).expanded === false;
  return r
    ? {
        role: r.role,
        name: r.name,
        ...(r.sensitive ? { sensitive: true } : {}),
        ...(r.box ? { box: r.box } : {}),
        ...(r.checked === true || r.checked === false ? { checked: r.checked } : {}),
        ...(typeof r.pressed === "boolean" ? { pressed: r.pressed } : {}),
        ...(closed && view ? { expanded: false, seen: view.refs.slice(0, 300).map((x) => controlKey(x.role, x.name)) } : {}),
      }
    : undefined;
}

function pointOf(r: Ref | undefined, view: ExploreView, a: Record<string, unknown>): { x: number; y: number } {
  if (r?.box) return mid(r.box);
  if (r?.point) return r.point;
  if (typeof a["x"] === "number" && typeof a["y"] === "number") return { x: a["x"], y: a["y"] };
  return { x: Math.round(view.viewport.w / 2), y: Math.round(view.viewport.h / 2) };
}

/** The recorder's input events for what the agent did; `view` was taken before the action ran. */
export function agentEvents(req: unknown, view: ExploreView): RecInputEvent[] {
  if (!req || typeof req !== "object") return [];
  const a = req as Record<string, unknown>;
  if (a["kind"] === "batch" && Array.isArray(a["actions"])) return (a["actions"] as unknown[]).flatMap((s) => agentEvents(s, view));
  const ctx = { vw: view.viewport.w, vh: view.viewport.h, url: view.url };
  switch (a["kind"]) {
    case "click":
    case "select": {
      const el = target(view, a);
      if (!el && !(typeof a["x"] === "number")) return []; // nothing to name: not a step a replay could find
      const p = pointOf(el, view, a);
      const t = hint(el, view);
      const clicks = typeof a["clickCount"] === "number" && a["clickCount"] > 1 ? a["clickCount"] : undefined;
      return [{ type: "tap", ...p, ...(clicks ? { clicks } : {}), ...(t ? { target: t } : {}), ...ctx }];
    }
    case "type": {
      const text = typeof a["text"] === "string" ? a["text"] : "";
      const el = target(view, a);
      const t = hint(el);
      const secret = (el ? secretField(el) : false) || secretText(text);
      const out: RecInputEvent[] = [];
      if (el || typeof a["x"] === "number") out.push({ type: "tap", ...pointOf(el, view, a), ...(t ? { target: t } : {}), ...ctx });
      out.push({ type: "text", text: secret ? "" : text, ...(secret ? { secret: true, chars: Array.from(text).length } : {}), ...(t ? { target: t } : {}), ...ctx });
      if (a["submit"] === true) out.push({ type: "key_down", key: "Enter", code: "Enter" }, { type: "key_up", key: "Enter", code: "Enter" });
      return out;
    }
    case "key": {
      const key = typeof a["key"] === "string" ? a["key"] : "";
      if (!key) return [];
      const mods = Array.isArray(a["modifiers"]) ? (a["modifiers"] as string[]).reduce((m, n) => m | (n === "Alt" ? 1 : n === "Control" ? 2 : n === "Meta" ? 4 : n === "Shift" ? 8 : 0), 0) : 0;
      return [{ type: "key_down", key, code: key, mods }, { type: "key_up", key, code: key, mods }];
    }
    case "scroll": {
      const el = target(view, a);
      const p = pointOf(el, view, a);
      let dx = typeof a["dx"] === "number" ? a["dx"] : 0;
      let dy = typeof a["dy"] === "number" ? a["dy"] : 0;
      if (dx === 0 && dy === 0 && typeof a["direction"] === "string") {
        const amt = typeof a["amount"] === "number" ? a["amount"] : 400;
        if (a["direction"] === "down") dy = amt;
        else if (a["direction"] === "up") dy = -amt;
        else if (a["direction"] === "right") dx = amt;
        else if (a["direction"] === "left") dx = -amt;
      }
      return dx === 0 && dy === 0 ? [] : [{ type: "wheel", ...p, dx, dy }];
    }
    default:
      return []; // navigate: the recorder sees the new address on the next event's url; wait, screenshot: nothing to replay
  }
}

// ---- the list of clickable features --------------------------------------------------------------------------------------
// The owner's test (4 Dec): "The exploring skill just produce a few skills and stop. There are a lot of clickable features."
// Exploring keeps a list of the clickable features it finds on every screen it sees (FeatureList.add), and works down it,
// saving one skill per feature (sweepFeatures), until the list is done or the time is up. Its last message names what it skipped.
// it runs for real now. The explore session (aux-node/src/wire_learn.ts) feeds every screen the agent sees to a FeatureList, and
// when the agent has mapped what it can, Kheira calls sweepFeatures with featureVisitor (the owner's time left) so each feature gets its own
// saved skill; the chat's last message (assist/explore_chat.ts exploreClosing) lists what was saved and skipped.

/** The roles of the things that change what the app shows when pressed. */
export const FEATURE_ROLES = new Set(["button", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "switch", "checkbox", "radio", "option", "treeitem", "link", "combobox"]);
const MAX_FEATURES = 200;

export interface Feature {
  /** The words on it, as the owner sees them. */
  name: string;
  role: string;
  /** The ref it had on the screen it was first seen on (refs change; the name is what a visit looks for again). */
  ref: string;
  /** The page address it was first seen on. */
  url: string;
  /**
   * The presses (names, in order) that revealed it from the page's start view, for example opening a side panel before its switches
   * appear. A visit loads the page fresh and replays them before it looks for the feature; the saved skill starts with those steps.
   */
  path?: string[];
  /** The heading of the group it was listed under on the page (a "Language" list), when the page names one. */
  group?: string;
}

/** The same page: an app that writes its state into the address has not moved. A "#/page" route is a page of its own. */
const samePage = (a: string, b: string): boolean => a === b || (!/#[/!]/.test(a + b) && a.split("#")[0] === b.split("#")[0]);

export class FeatureList {
  private readonly items: Feature[] = [];
  private readonly seen = new Set<string>();
  private readonly done = new Set<string>();
  private readonly lists: ItemList[] = [];
  /** The press just made on this page, so what the next look shows that was not there before is credited to it (its path) */
  private via: { name: string; url: string; path: string[] } | undefined;
  /** What the last look showed (names and roles), so a look that shows the same page again does not use up the press it follows */
  private lastSig = "";
  private readonly appOrigin: string;
  constructor(appOrigin: string) {
    this.appOrigin = appOrigin;
  }

  /**
   * A press of `name` worked on the page at `url`: controls the next look shows for the first time were revealed by it, so each keeps
   * the presses that led there (the pressed control's own path, then its name). A press that moved the page to another address starts over.
   */
  pressed(name: string, url: string): void {
    const n = name.replace(/\s+/g, " ").trim().toLowerCase();
    const base = (x: string): string => (switchBase(x) ?? x).toLowerCase();
    const known = this.items.find((f) => base(f.name) === base(n) && samePage(f.url, url));
    this.via = { name: name.replace(/\s+/g, " ").trim(), url, path: known?.path ?? [] };
  }

  /** The page was loaded fresh (or moved by an address): what shows next is the page's start view, with no path. */
  loaded(): void {
    this.via = undefined;
  }

  /** Adds the safe, named, new clickable features of this screen; returns how many were new. */
  add(view: ExploreView): number {
    let added = 0;
    // a look that shows what the last look showed (a look made before the press took effect) leaves the press waiting for the one that shows what it did
    const sig = view.refs.map((r) => `${r.role}|${r.name}`).join("\n");
    const changed = sig !== this.lastSig;
    this.lastSig = sig;
    const via = changed ? this.via : undefined;
    if (changed) this.via = undefined;
    const path = via && samePage(via.url, view.url) && via.name !== "" ? [...via.path, via.name] : [];
    // The entries of the app's own lists are items to open (itemLists), not features to press one by one
    const entries = itemRefs(view);
    for (const l of findItemLists(view, this.appOrigin)) if (!this.lists.some((x) => x.heading.toLowerCase() === l.heading.toLowerCase() && x.url === l.url)) this.lists.push(l);
    for (const r of view.refs) {
      if (this.items.length >= MAX_FEATURES) break;
      if (entries.has(r.ref)) continue;
      const name = r.name.replace(/\s+/g, " ").trim();
      if (name === "" || name.length > 80 || !FEATURE_ROLES.has(r.role) || r.sensitive) continue;
      // A switch that carries its state in its name ("Layer: OFF", then "Layer: ON" once pressed) is one feature, not two
      const key = `${r.role === "link" ? "link" : "ctl"}:${(switchBase(name) ?? name).toLowerCase()}`;
      if (this.seen.has(key)) continue;
      // only what exploring may press is a feature: no save / delete / download, no link that leaves the site
      if (!exploreCheck({ kind: "click", ref: r.ref }, { view, appOrigin: this.appOrigin }).ok) continue;
      this.seen.add(key);
      const group = typeof r.heading === "string" && r.heading.trim() !== "" ? r.heading.replace(/\s+/g, " ").trim().slice(0, 60) : undefined;
      this.items.push({ name, role: r.role, ref: r.ref, url: view.url, ...(path.length > 0 ? { path } : {}), ...(group ? { group } : {}) });
      added++;
    }
    return added;
  }

  /** The lists of items (search results, "items in view") seen so far, with the page each was seen on. */
  itemLists(): readonly ItemList[] {
    return this.lists;
  }

  get total(): number {
    return this.items.length;
  }
  /** The features not yet visited, in the order they were found. */
  pending(): Feature[] {
    return this.items.filter((f) => !this.done.has(f.name.toLowerCase() + "|" + f.role));
  }
  /** Every feature seen so far, visited or not (the start view of a page is the ones with no path). */
  all(): readonly Feature[] {
    return this.items;
  }
  markDone(f: Feature): void {
    this.done.add(f.name.toLowerCase() + "|" + f.role);
  }
}

export interface SweepSkip {
  name: string;
  why: string;
}

export interface SweepResult {
  saved: string[];
  skipped: SweepSkip[];
  timeUp: boolean;
  /** Coverage of each seed ability (covered, failed with why, not reached). */
  coverage?: SeedCoverageItem[];
  /** Set (in plain words) when the sweep could not run at all, for example the session had already ended: then nothing was gone through. */
  notRun?: string;
  /** The plain last message for the owner: how many skills were saved, and what was skipped and why. */
  message: string;
}

export interface SweepOptions {
  /** How long the whole sweep may run (ms). */
  limitMs: number;
  now: () => number;
  /**
   * Opens one feature, looks at what it does and saves a skill. Returns the saved skill's name, or `{ skip: why }` when there was
   * nothing worth keeping. May add the features of the new screen to the list (`list.add`) before it returns.
   */
  visit: (f: Feature) => Promise<string | { skip: string }>;
}

/** Works down the list, one skill per feature, until it is empty or the time is up. Never throws: a failed feature is skipped with its reason. */
export async function sweepFeatures(list: FeatureList, o: SweepOptions): Promise<SweepResult> {
  const t0 = o.now();
  const saved: string[] = [];
  const skipped: SweepSkip[] = [];
  let timeUp = false;
  for (;;) {
    const next = list.pending()[0];
    if (!next) break;
    if (o.now() - t0 >= o.limitMs) {
      timeUp = true;
      break;
    }
    list.markDone(next);
    try {
      const r = await o.visit(next);
      if (typeof r === "string") saved.push(r);
      else skipped.push({ name: next.name, why: r.skip });
    } catch (e) {
      skipped.push({ name: next.name, why: (e as Error)?.message ?? String(e) });
    }
  }
  const left = list.pending();
  for (const f of left) skipped.push({ name: f.name, why: "the time was up" });
  return { saved, skipped, timeUp, message: sweepMessage(saved, skipped, timeUp) };
}

/** The plain part of the last message about what was NOT covered ("" when nothing was skipped). */
export function skippedMessage(skipped: readonly SweepSkip[], timeUp: boolean): string {
  const byTime = skipped.filter((s) => s.why === "the time was up").map((s) => s.name);
  const other = skipped.filter((s) => s.why !== "the time was up");
  const parts: string[] = [];
  if (byTime.length > 0) parts.push(`${timeUp ? "The time was up" : "I stopped"} before ${byTime.length} feature${byTime.length === 1 ? "" : "s"}: ${byTime.join(", ")}.`);
  if (other.length > 0) parts.push(`I skipped ${other.map((s) => `${s.name} (${s.why})`).join(", ")}.`);
  return parts.join(" ");
}

/** The plain last message of an exploring run: what was saved, and exactly what was skipped. */
export function sweepMessage(saved: readonly string[], skipped: readonly SweepSkip[], timeUp: boolean): string {
  const head = saved.length === 0 ? "I saved no skills." : `I saved ${saved.length === 1 ? "one skill" : `${saved.length} skills`}: ${saved.join(", ")}.`;
  if (skipped.length === 0) return `${head} I went through every clickable feature I found; nothing skipped.`;
  return `${head} ${skippedMessage(skipped, timeUp)} Ask me to explore again to cover them.`;
}

// ---- visiting one feature -------------------------------------------------------------------------------------------------

/** What a sweep needs of the running app: look at the page, act on it (guarded and recorded by the session), save the steps since the last skill. */
export interface SweepSurface {
  look(): Promise<ExploreView>;
  act(req: Record<string, unknown>): Promise<{ ok: boolean; summary?: string }>;
  /** Saves the steps recorded since the last skill under this name; resolves with the saved skill's name, throws when there was nothing new. */
  save(name: string): Promise<string>;
}

/** The plain name of the skill a feature gets. */
export function featureSkillName(f: Feature): string {
  // A control that carries its state in its name ("Live Flights: OFF") is named for what pressing it does
  const sw = switchLabels(f.name);
  const base = switchBase(f.name);
  if (sw && base) return `Turn ${base} ${sw.start === "on" ? "off" : "on"}`;
  if (f.role === "switch" || f.role === "checkbox") return `Turn ${f.name} on and off`;
  if (f.role === "tab") return `Open the ${f.name} tab`;
  return `Use ${f.name}`;
}

/** The same control by its words; a switch that carries its state in its name is the same control in either state. */
export const sameControl = (a: string, b: string): boolean => normSpace(a) === normSpace(b) || (switchBase(a) !== null && switchBase(b) !== null && normSpace(switchBase(a)!) === normSpace(switchBase(b)!));
const findOn = (view: ExploreView, f: Feature): boolean => view.refs.some((r) => sameControl(r.name, f.name) && (r.role === "link") === (f.role === "link"));

/**
 * The `visit` of a sweep over a running app. For one feature: find it on the page as it is now (else open the page it was first seen
 * on and look again), press it by its words, look at what the page shows now and add the new features to the list, press a switch or
 * checkbox a second time to put it back (so its skill covers on and off), then save the steps as one skill. Nothing found, a refused or
 * failed press, or nothing worth keeping gives `{ skip: <plain reason> }`.
 */
export function featureVisitor(list: FeatureList, s: SweepSurface): (f: Feature) => Promise<string | { skip: string }> {
  return async (f) => {
    let view = await s.look();
    if (!findOn(view, f)) {
      await s.act({ kind: "navigate", url: f.url }).catch(() => undefined);
      view = await s.look();
    }
    if (!findOn(view, f)) return { skip: "I could not find it again on the page" };
    const pressed = await s.act({ kind: "click", text: f.name });
    if (!pressed.ok) return { skip: pressed.summary?.trim() || "it could not be pressed" };
    const after = await s.look().catch(() => undefined);
    if (after) list.add(after);
    if (f.role === "switch" || f.role === "checkbox") await s.act({ kind: "click", text: f.name }).catch(() => undefined);
    try {
      return await s.save(featureSkillName(f));
    } catch (e) {
      const why = (e as Error)?.message?.trim() ?? "";
      return { skip: /nothing (new )?(was )?recorded/i.test(why) || why === "" ? "pressing it changed nothing I could record" : why };
    }
  };
}
