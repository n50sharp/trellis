// Objective-first exploring (docs 67-68, items 2 and 7), the page side: what a look shows (ready, done-checks), getting a feature on screen,
// pressing it, and getting back to the start view. Everything here works on the surface it is given and the run's record (ExploreRun).
// The passes that decide WHAT to press are objective_items.ts (seed list, item cards) and objective_features.ts (visible features).

import type { SeedCoverageItem } from "./coverage.ts";
import { appWideKind, planPutBack, stateOf, type AppWideKind } from "./appwide.ts";
import { isDriftingKey } from "./direct.ts";
import { FEATURE_ROLES, sameControl, type ExploreView, type Feature, type SweepSkip } from "./explore.ts";
import { switchBase, switchLabels } from "./goal.ts";
import type { ItemTrail, Way } from "./explore_skill.ts";
import { learnVocabFromChange } from "./vocab.ts";
import type { DoneCheck, ObjectiveGoal } from "./types.ts";
import type { ExploreTry, ObjectiveOptions, ObjectiveResult, ObjectiveSurface } from "./objective.ts";

import { normSpace } from "../util/text.ts";

export const norm = normSpace;
const realSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
/** The pause between two looks and how to wait it (tests pass 0 and do not wait). */
const pace = (o: Pick<ObjectiveOptions, "sleep" | "readyGapMs">): { gap: number; sleep: (ms: number) => Promise<void> } => ({ gap: Math.max(0, o.readyGapMs ?? 1000), sleep: o.sleep ?? realSleep });

// ---- done-checks ------------------------------------------------------------------------------------------------------------------

/** What the page shows, as far as a check reads it (the pane's own look); `data` is what a read answered with, for a data check. */
export type CheckView = Pick<ExploreView, "url" | "refs"> & { title?: string };

// Parameter keys that drift on their own (camera position, time, scroll) are ignored via isDriftingKey in direct.ts.

function addrParams(url: string): Map<string, string> {
  const out = new Map<string, string>();
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return out;
  }
  const put = (q: string): void => {
    for (const part of q.split("&")) {
      if (part === "") continue;
      const i = part.indexOf("=");
      const dec = (x: string): string => {
        try {
          return decodeURIComponent(x);
        } catch {
          return x;
        }
      };
      const k = dec(i < 0 ? part : part.slice(0, i));
      if (/^[A-Za-z_][\w.-]{0,39}$/.test(k)) out.set(k, i < 0 ? "" : dec(part.slice(i + 1)));
    }
  };
  put(u.search.replace(/^\?/, ""));
  const h = u.hash.replace(/^#/, "");
  put(h.includes("?") ? h.slice(h.indexOf("?") + 1) : h.includes("=") ? h : "");
  return out;
}

/** The page path plus the hash route (not the parameters): where in the app the address points. */
function routeOf(url: string): string {
  try {
    const u = new URL(url);
    const h = u.hash.replace(/^#/, "");
    const route = h.startsWith("/") || h.startsWith("!") ? h.split("?")[0]! : "";
    return u.pathname + (route ? `#${route}` : "");
  } catch {
    return "";
  }
}

/** The first record of a read's answer: its first list of objects, else the answer itself. A list of plain words is passed over. */
function firstRecord(data: unknown, depth = 0): Record<string, unknown> | undefined {
  if (Array.isArray(data)) {
    const x = data.find((e) => e && typeof e === "object" && !Array.isArray(e));
    return x as Record<string, unknown> | undefined;
  }
  if (data && typeof data === "object") {
    const rec = data as Record<string, unknown>;
    if (depth < 2) {
      for (const v of Object.values(rec)) {
        const first = Array.isArray(v) ? firstRecord(v, depth + 1) : undefined;
        if (first) return first;
      }
    }
    return Object.keys(rec).length > 0 ? rec : undefined;
  }
  return undefined;
}

/** The field names of a read's answer (names only, never values), at most 12. */
export function dataFields(data: unknown): string[] {
  const rec = firstRecord(data);
  return rec ? Object.keys(rec).filter((k) => !/pass|token|secret|auth|key/i.test(k)).slice(0, 12) : [];
}

/** The check in plain words, for the skill file and the closing message. */
export function checkWords(c: DoneCheck): string {
  switch (c.kind) {
    case "address":
      return c.key === "" ? `the page address points to ${c.value ?? "it"}` : c.value !== undefined ? `the page address has ${c.key}=${c.value}` : `the page address has ${c.key}`;
    case "text":
      return `"${c.text}" shows on the page`;
    case "switch":
      return `${c.name} shows as ${c.state}`;
    case "data":
      return `"${c.op}" answers with data that has ${c.fields.join(", ")}`;
  }
}

/** Does the page (or the data a read gave) show the done-check? `seen` says in plain words what was found when it is not. */
export function evaluateCheck(c: DoneCheck, view: CheckView, data?: unknown): { ok: boolean; seen: string } {
  switch (c.kind) {
    case "address": {
      if (c.key === "") {
        const want = c.value ?? "";
        const at = routeOf(view.url);
        let full = "";
        try {
          const u = new URL(view.url);
          full = u.pathname + u.hash;
        } catch {
          // an address that cannot be read shows nothing
        }
        return { ok: want !== "" && (at === want || at.includes(want) || full.includes(want)), seen: `the address is ${at || view.url}` };
      }
      const p = addrParams(view.url);
      const key = [...p.keys()].find((k) => k.toLowerCase() === c.key.toLowerCase());
      const ok = key !== undefined && (c.value === undefined || p.get(key) === c.value);
      return { ok, seen: key === undefined ? `the address has no ${c.key}` : `the address has ${c.key}=${p.get(key)}` };
    }
    case "text": {
      const want = norm(c.text);
      const ok = norm(view.title ?? "").includes(want) || view.refs.some((r) => norm(r.name).includes(want));
      return { ok, seen: ok ? c.text : `no "${c.text}" on the page` };
    }
    case "switch": {
      const want = c.state === "on";
      for (const r of view.refs) {
        if (norm(r.name) === norm(c.name)) {
          const s = stateOf(r);
          if (s !== undefined) return { ok: s === want, seen: `${c.name} is ${s ? "on" : "off"}` };
        }
        const l = switchLabels(r.name);
        if (l && norm(r.name.replace(/[\s:\-\u2013\u2014]+(on|off)$/i, "")) === norm(c.name)) return { ok: l.start === c.state, seen: `${c.name} is ${l.start}` };
      }
      return { ok: false, seen: `no ${c.name} switch on the page` };
    }
    case "data": {
      const rec = firstRecord(data);
      if (!rec) return { ok: false, seen: "no data came back" };
      const have = Object.keys(rec);
      const missing = c.fields.filter((f) => !have.includes(f));
      return { ok: missing.length === 0, seen: missing.length === 0 ? "data came back" : `the data had no ${missing.join(", ")}` };
    }
  }
}

/** The check a press shows: an address change (not a drifting key) > a switch that flipped > a label or text that appeared. null = nothing the page can confirm. */
export function deriveCheck(before: CheckView, after: CheckView, f: Pick<Feature, "name" | "role">, hintKey?: string, item?: string): DoneCheck | null {
  const a = addrParams(before.url);
  const b = addrParams(after.url);
  const changed = [...b.keys()].filter((k) => a.get(k) !== b.get(k) && !isDriftingKey(k));
  const pick = hintKey !== undefined ? changed.find((k) => k.toLowerCase() === hintKey.toLowerCase()) : undefined;
  const key = pick ?? changed[0];
  // A value that is the picked item's own (its name or id) is not kept: the check must hold for any item
  if (key !== undefined) return item !== undefined && norm(b.get(key)!).includes(norm(item)) ? { kind: "address", key } : { kind: "address", key, value: b.get(key)! };
  const ra = routeOf(before.url);
  const rb = routeOf(after.url);
  if (ra !== rb && rb !== "") return { kind: "address", key: "", value: rb };
  // A control whose name carries its state ("Layer: OFF" -> "Layer: ON") has changed when that state flips
  const base0 = switchBase(f.name);
  if (base0 !== null) {
    const start = switchLabels(f.name)!.start;
    const flipped = after.refs.find((r) => {
      const b = switchBase(r.name);
      return b !== null && norm(b) === norm(base0) && switchLabels(r.name)!.start !== start;
    });
    if (flipped) return { kind: "switch", name: base0, state: switchLabels(flipped.name)!.start };
  }
  const was = before.refs.find((r) => norm(r.name) === norm(f.name));
  const now = after.refs.find((r) => norm(r.name) === norm(f.name));
  const s0 = stateOf(was);
  const s1 = stateOf(now);
  if (s0 !== undefined && s1 !== undefined && s0 !== s1) return { kind: "switch", name: f.name.trim(), state: s1 ? "on" : "off" };
  const old = new Set(before.refs.map((r) => norm(r.name)));
  const fresh = after.refs.filter((r) => {
    const n = r.name.replace(/\s+/g, " ").trim();
    return n.length >= 2 && n.length <= 60 && !old.has(norm(n)) && norm(n) !== norm(f.name) && !sameControl(n, f.name) && !(r as { sensitive?: boolean }).sensitive && !(item !== undefined && norm(n).includes(norm(item)));
  });
  const best = fresh.find((r) => r.role === "heading") ?? fresh[0];
  return best ? { kind: "text", text: best.name.replace(/\s+/g, " ").trim() } : null;
}

// ---- waiting for the page ---------------------------------------------------------------------------------------------------------

/** What a look shows of the controls Kheira can see, so two looks can be told apart (names, roles and states; never the picture). */
const lookSignature = (v: ExploreView): string =>
  v.refs
    .map((r) => `${r.role}|${norm(r.name)}|${stateOf(r) ?? ""}`)
    .sort()
    .join("\n");

/** Like lookSignature, with every number read as the same: a live count or clock in a button's name is not the page still opening. */
const calmSignature = (v: ExploreView): string => lookSignature(v).replace(/\d+/g, "#");

/**
 * The short wait after a press made inside a page that is already loaded: two looks `readyGapMs` apart (1 s) that show the same controls
 * (live numbers aside), at most 3 s. A fresh load still uses pageReady.
 */
function pageCalm(o: Pick<ObjectiveOptions, "surface" | "sleep" | "readyGapMs">): () => Promise<ExploreView> {
  const { gap, sleep } = pace(o);
  return async () => {
    let prev = await o.surface.look();
    for (let i = 0; i < (gap > 0 ? Math.ceil(3_000 / gap) : 20); i++) {
      if (gap > 0) await sleep(gap);
      const cur = await o.surface.look();
      if (calmSignature(cur) === calmSignature(prev)) return cur;
      prev = cur;
    }
    return prev;
  };
}

/**
 * Looks at the page until it is ready: the controls Kheira can see (names, roles, states) are the same in two looks at least `readyGapMs`
 * apart (1 s), at most `readyMaxMs` (15 s) in all. A page that keeps changing (a live clock, a map that never settles) is waited on once for the
 * full time; later waits on it are short (3 s), so a busy page does not make every press cost 15 s. Gives the last look it took.
 */
export function pageReady(o: Pick<ObjectiveOptions, "surface" | "now" | "sleep" | "readyGapMs" | "readyMaxMs">): () => Promise<ExploreView> {
  const s = o.surface;
  const { gap, sleep } = pace(o);
  let maxMs = o.readyMaxMs ?? 15_000;
  return async () => {
    const t0 = gap > 0 ? o.now() : 0; // with no pause (tests) the clock is not read, so a fake clock that counts its calls is not moved
    let prev = await s.look();
    let prevSig = lookSignature(prev);
    const looks = gap > 0 ? Math.ceil(maxMs / gap) : 20;
    for (let i = 0; i < looks; i++) {
      if (gap > 0) await sleep(gap);
      const cur = await s.look();
      const sig = lookSignature(cur);
      // a page that shows no control yet (a map still loading) is not ready, however long it stays blank
      if (sig === prevSig && cur.refs.some((r) => FEATURE_ROLES.has(r.role))) return cur;
      prev = cur;
      prevSig = sig;
      if (gap > 0 && o.now() - t0 >= maxMs) break;
    }
    maxMs = Math.min(maxMs, 3_000);
    return prev;
  };
}

// ---- the run's record -------------------------------------------------------------------------------------------------------------

/** What one exploring run has found, done and learned about the app so far: the passes share it, and the result is built from it. */
export type ExploreRun = ReturnType<typeof newRun>;

export function newRun(o: ObjectiveOptions) {
  return {
    o,
    t0: o.now(),
    // The wait after a fresh load (one per run: a page that never settles is only waited on in full once), and the short wait after a press
    ready: pageReady(o),
    calm: pageCalm(o),
    /** The address of the start view. */
    startPage: o.features.pending().find((f) => (f.path ?? []).length === 0)?.url,
    saved: [] as string[],
    updated: [] as string[],
    kept: [] as string[],
    keptSummary: [] as string[],
    keptTrail: new Set<string>(),
    viaTool: [] as ObjectiveResult["viaTool"],
    skipped: [] as SweepSkip[],
    coverage: [] as SeedCoverageItem[],
    alreadyCovered: [] as ObjectiveResult["alreadyCovered"],
    // What a working skill covers is re-checked after the pass (only with the exploring skill's plan: it records the re-checks)
    rechecks: [] as ObjectiveResult["rechecks"],
    appWide: [] as ObjectiveResult["appWide"],
    appChanged: [] as string[],
    featureTrail: [] as ItemTrail[],
    /** Presses really made (counted when the click is sent), so a score can say how many features were tried. */
    tried: 0,
    untried: 0,
    timeUp: false,
    /** A press that changed the whole app and could not be put back ends exploring (what comes next would look for names that are gone). */
    stopped: false,
    // No full reload before each press. After a press what it opened is closed again and the start view is checked (settle); the app is
    // loaded again only when that check fails. `atStartOn` is the page address the app is known to be back on its start view on.
    atStartOn: undefined as string | undefined,
    // The start view is what the LAST fresh load of the page showed, not what the very first look showed: a welcome popup that is gone for
    // good once closed would otherwise make every later check fail, and every press load the app again.
    startViews: new Map<string, ExploreView>(),
    /** How many controls in a row each panel path did not show after it was opened. */
    misses: new Map<string, number>(),
    /** Panel paths that did not open on a freshly loaded app: the other controls behind them are not worth another load each. */
    deadPaths: new Map<string, string>(),
    appWideFirst: new Map<AppWideKind, string>(),
  };
}

export function over(run: ExploreRun): boolean {
  if (run.stopped) return true;
  if (run.o.now() - run.t0 >= run.o.limitMs) run.timeUp = true;
  return run.timeUp;
}

/** Saves the recorded steps as a skill; on failure drops them and says why. */
export async function save(run: ExploreRun, name: string, goal: ObjectiveGoal): Promise<{ skip: string } | undefined> {
  const s = run.o.surface;
  try {
    const r = await s.save(name, goal);
    if (typeof r === "string") run.saved.push(r);
    else if (r.kept) {
      run.kept.push(r.name);
      if (r.summary) run.keptSummary.push(r.summary);
      run.keptTrail.add(name);
      run.keptTrail.add(r.name);
    } else (r.updated ? run.updated : run.saved).push(r.name);
    return undefined;
  } catch (e) {
    const why = (e as Error)?.message?.trim() ?? "";
    await s.drop?.().catch(() => undefined);
    return { skip: /nothing (new )?(was )?recorded|nothing new/i.test(why) || why === "" ? "pressing it changed nothing I could record" : why };
  }
}

/** Tells the caller about one try (best effort). */
export function emitTry(o: ObjectiveOptions, t: Omit<ExploreTry, "way"> & { way?: Way | undefined }): void {
  const { way, ...rest } = t;
  try {
    o.onTry?.({ ...rest, ...(way === "tool" || way === "read" || way === "address" || way === "click" ? { way } : {}) });
  } catch {
    // best effort
  }
}

// ---- the start view ---------------------------------------------------------------------------------------------------------------

// An app may write its state (layers, open panels, the view) into the address as it is used. A feature on the same document as the
// start view is loaded, and its skill test-run, from the start view's own address; a "#/page" route is a page of its own and is kept.
const documentOf = (u: string): string => u.split("#")[0]!.split("?")[0]!;
const home = (run: ExploreRun, url: string): string => (run.startPage !== undefined && documentOf(url) === documentOf(run.startPage) && !/#[/!]/.test(url) ? run.startPage : url);
const sameAddress = (a: string, b: string): boolean => a.split("#")[0] === b.split("#")[0];

/** The control as the page names it now (a switch that carries its state in its name may be in the other state than when it was first seen). */
export const controlOn = (view: ExploreView, f: Feature): ExploreView["refs"][number] | undefined => view.refs.find((r) => sameControl(r.name, f.name) && (r.role === "link") === (f.role === "link"));

/** Is this look the page's start view again: the start controls are there in their start state, and nothing a press opened is still on it? */
function atStart(run: ExploreRun, view: ExploreView, url: string, opened: ReadonlySet<string>): boolean {
  if (!sameAddress(view.url, url)) return false;
  const start = (run.startViews.get(url.split("#")[0]!)?.refs ?? []).filter((r) => FEATURE_ROLES.has(r.role) && !/\d{2,}/.test(r.name));
  /** The control is on the page in the state it had at the start (a switch that carries its state in its name included). */
  const showsAsAtStart = (was: ExploreView["refs"][number]): boolean => {
    const want = switchBase(was.name) !== null ? switchLabels(was.name)?.start : undefined;
    return view.refs.some((r) => sameControl(r.name, was.name) && r.role === was.role && stateOf(r) === stateOf(was) && (want === undefined || switchLabels(r.name)?.start === want));
  };
  if (start.length === 0 || !start.every(showsAsAtStart)) return false;
  if (view.refs.some((r) => opened.has(norm(r.name)))) return false;
  // what an earlier press revealed (it has a path) is not on the start view, unless a fresh load shows it too
  return !run.o.features.all().some((x) => (x.path ?? []).length > 0 && sameAddress(x.url, url) && !start.some((y) => sameControl(y.name, x.name)) && controlOn(view, x));
}

/** The names a press made appear (its own control's new state and live numbers left out). */
function openedBy(before: ExploreView, now: ExploreView, own: string): string[] {
  const old = new Set(before.refs.map((r) => norm(r.name)));
  return now.refs.filter((r) => !old.has(norm(r.name)) && !/\d{2,}/.test(r.name) && !sameControl(r.name, own)).map((r) => norm(r.name));
}

const CLOSER = /\b(?:close|collapse|hide|dismiss|minimi[sz]e|cancel|done|back)\b|^[x\u00d7\u2715\u2716]$/i;

/** Sends one act; false when it did not work or threw. */
const did = async (s: ObjectiveSurface, req: Parameters<ObjectiveSurface["act"]>[0]): Promise<boolean> => (await s.act(req).catch(() => ({ ok: false }))).ok === true;

/**
 * Presses a name-state switch back to the state it had (`own` is its name before the press). A layer that is still starting shows
 * neither ON nor OFF ("Rail: ENABLING"): up to 8 more looks, then one press whatever it says.
 */
async function switchBack(run: ExploreRun, own: string, first: ExploreView): Promise<ExploreView> {
  const s = run.o.surface;
  const base = `${norm(switchBase(own)!)}:`;
  const was = switchLabels(own)!.start;
  const { gap, sleep } = pace(run.o);
  let v = first;
  let presses = 0;
  for (let i = 0; i < 10 && presses < 2; i++) {
    const r = v.refs.find((x) => norm(x.name).startsWith(base));
    if (!r) break;
    const now = switchLabels(r.name)?.start;
    if (now === was) break;
    if (now !== undefined || i >= 8) {
      presses++;
      if (!(await did(s, { kind: "click", text: r.name }))) break;
      v = await run.calm();
    } else {
      if (gap > 0) await sleep(gap);
      v = await s.look();
    }
  }
  return v;
}

/**
 * After a press, puts the app back on its start view without loading it again: Escape, the app's own close or collapse button (one the
 * press itself brought up), the same toggle again (a switch, the control that opened it, the panel it was in). Each step is followed by a look at
 * the start view; the first that brings it back ends it. Leaves `atStartOn` unset when none does, so the next feature loads the app fresh.
 */
async function settle(run: ExploreRun, f: Feature, before: ExploreView, after: ExploreView | undefined, own: string): Promise<void> {
  const s = run.o.surface;
  run.atStartOn = undefined;
  try {
    const opened = new Set(openedBy(before, after ?? before, own));
    let v = await run.calm();
    for (const n of openedBy(before, v, own)) opened.add(n);
    const back = (): boolean => atStart(run, v, f.url, opened);
    const attempt = async (req: Parameters<ObjectiveSurface["act"]>[0]): Promise<boolean> => {
      if (!(await did(s, req))) return false;
      v = await run.calm().catch(() => v);
      return back();
    };
    const clickNamed = (name: string): Promise<boolean> => attempt({ kind: "click", text: name });
    const pressEscape = (): Promise<boolean> => attempt({ kind: "key", key: "Escape" });
    // a second Escape when the first one closed only the top thing (a dialog over an open panel)
    const escape = async (): Promise<boolean> => {
      const was = calmSignature(v);
      return (await pressEscape()) || (calmSignature(v) !== was && (await pressEscape()));
    };
    const closer = async (): Promise<boolean> => {
      const r = v.refs.find((x) => x.role === "button" && opened.has(norm(x.name)) && CLOSER.test(x.name));
      return r !== undefined && clickNamed(r.name);
    };
    const nameState = switchBase(own) !== null;
    // a plain button that brought up on/off switches is a panel's toggle (an app may remember the panel open, even after a load)
    const panelButton = [...opened].some((n) => switchBase(n) !== null);
    const toggle = async (): Promise<boolean> => {
      // a name-state switch was put back above: pressing it again would turn it on
      for (const n of [...(nameState ? [] : [own]), ...[...(f.path ?? [])].reverse()]) {
        const r = v.refs.find((x) => sameControl(x.name, n));
        if (r !== undefined && (n !== own || nameState || stateOf(r) !== undefined || panelButton) && (await clickNamed(r.name))) return true;
      }
      return false;
    };
    let done = back();
    // A layer left on stays on after a load too (the app remembers it) and slows every later look: switch it back before closing
    if (!done && nameState) {
      v = await switchBack(run, own, v);
      done = back();
    }
    for (const step of f.role === "switch" || f.role === "checkbox" ? [toggle, escape, closer] : [escape, closer, toggle]) {
      if (done) break;
      done = await step();
    }
    if (done) run.atStartOn = f.url;
  } catch {
    // a look that fails says nothing: the next feature loads the app fresh
  }
}

// ---- getting a feature on screen and pressing it ----------------------------------------------------------------------------------

export const pathOf = (f: Feature): string => (f.path ?? []).join("\n");

/**
 * Every objective starts on the start view of the page its control was first seen on, with the presses that revealed it replayed. The
 * app is loaded fresh when it is not known to be back on that view (the first time, or after a press that could not be closed again). The
 * panel path is pressed only when the control is not on screen: pressing the opener of a panel that is already open would close it.
 */
async function fresh(run: ExploreRun, f: Feature): Promise<{ view: ExploreView } | { skip: string }> {
  const s = run.o.surface;
  const path = f.path ?? [];
  const pathKey = `${f.url}\n${pathOf(f)}`;
  const dead = run.deadPaths.get(pathKey);
  if (dead !== undefined) return { skip: dead };
  const reach = async (reload: boolean): Promise<{ view: ExploreView } | { skip: string; retry: boolean }> => {
    // an earlier press may have left a panel open, and the test run starts fresh too; what led here is dropped so this skill's steps and
    // start address begin on that page
    run.o.features.loaded();
    let view: ExploreView | undefined;
    if (!reload && run.atStartOn !== undefined && sameAddress(run.atStartOn, f.url)) {
      view = await s.look().catch(() => undefined);
      if (view && !atStart(run, view, f.url, new Set())) view = undefined;
    }
    const reused = view !== undefined;
    let shut: ExploreView | undefined; // the start view before the panel path was pressed
    run.atStartOn = undefined;
    if (!view) {
      await s.act({ kind: "navigate", url: f.url }).catch(() => undefined);
      await s.drop?.().catch(() => undefined);
      view = await run.ready();
      run.startViews.set(f.url.split("#")[0]!, view);
    } else await s.drop?.().catch(() => undefined);
    if (!controlOn(view, f)) {
      shut = view;
      for (const step of path) {
        if (!view.refs.some((r) => norm(r.name) === norm(step))) view = await run.calm();
        const opened = await s.act({ kind: "click", text: step });
        if (!opened.ok) {
          const skip = `I could not open ${step} again to reach it${opened.summary?.trim() ? ` (${opened.summary.trim()})` : ""}`;
          if (!reused) run.deadPaths.set(pathKey, skip);
          return { skip, retry: reused };
        }
        run.o.features.pressed(step, view.url);
        view = await run.calm();
      }
    }
    if (!controlOn(view, f)) {
      if (path.length === 0 && atStart(run, view, f.url, new Set())) run.atStartOn = f.url; // nothing was pressed
      else if (shut) await settle(run, f, shut, view, ""); // close the panel again, so the next feature needs no load
      if (path.length > 0) run.misses.set(pathOf(f), (run.misses.get(pathOf(f)) ?? 0) + 1);
      // the panel opened and it is not in it: another load would open the same panel. With no path, one load unless the last one lacked it too.
      const loaded = run.startViews.get(f.url.split("#")[0]!);
      const shownAtLoad = loaded !== undefined && controlOn(loaded, f) !== undefined;
      return { skip: path.length > 0 ? `I could not find it again on the page after opening ${path.join(" and then ")}` : "I could not find it again on the page", retry: reused && path.length === 0 && shownAtLoad };
    }
    if (path.length > 0) run.misses.delete(pathOf(f));
    return { view };
  };
  let r = await reach(false);
  // the page was not what the start view check said: load it fresh once before giving up on the feature
  if ("skip" in r && r.retry) r = await reach(true);
  return "skip" in r ? { skip: r.skip } : { view: r.view };
}

/** Why a press of a whole-app control was not kept as a skill: repeats the first of its kind, no way back known, the choice in use, tried and put back, or could not be put back. */
type AppWideSkip = { kind: AppWideKind; how: "repeat" | "noway" | "current" | "tried" | "failed" | "other"; first?: string };

/**
 * A control that changes how the whole app looks or reads is tried ONCE per kind, and put back at once: the choice the page shows as
 * in use is pressed again (or the switch is pressed a second time). A control that cannot be put back is not pressed. No skill is kept: a
 * test run of it would change the whole app again. What was tried is told in the closing message.
 */
async function pressAppWide(run: ExploreRun, f: Feature, kind: AppWideKind): Promise<{ skip: string; app: AppWideSkip }> {
  const s = run.o.surface;
  const first = run.appWideFirst.get(kind);
  if (first !== undefined) return { skip: `it repeats ${first}`, app: { kind, how: "repeat", first } };
  const loaded = await fresh(run, f);
  if ("skip" in loaded) return { ...loaded, app: { kind, how: "other" } };
  const view = loaded.view;
  const target = controlOn(view, f) ?? { name: f.name, role: f.role };
  const plan = planPutBack(view.refs, target, kind);
  if (plan.how === "none") return { skip: plan.skip, app: { kind, how: plan.current ? "current" : "noway" } };
  run.appWideFirst.set(kind, f.name);
  run.tried++;
  const pressed = await s.act({ kind: "click", text: target.name });
  if (!pressed.ok) {
    await s.drop?.().catch(() => undefined);
    return { skip: pressed.summary?.trim() || "it could not be pressed", app: { kind, how: "other" } };
  }
  const after = await run.ready().catch(() => undefined);
  let restored = false;
  try {
    if (plan.how === "original") {
      const back = await s.act({ kind: "click", text: plan.control });
      if (back.ok) restored = stateOf((await run.ready()).refs.find((r) => sameControl(r.name, plan.control))) === true;
    } else {
      // a switch or toggle: press it again, by the name it shows now
      const now = after?.refs.find((r) => sameControl(r.name, target.name));
      const back = await s.act({ kind: "click", text: now?.name ?? target.name });
      if (back.ok) {
        const r = (await run.ready()).refs.find((x) => sameControl(x.name, target.name));
        const cur = r ? (switchBase(r.name) !== null ? switchLabels(r.name)!.start : stateOf(r)) : undefined;
        restored = cur !== undefined && cur === plan.was;
      }
    }
  } catch {
    // a press or look that fails: not put back
  }
  // what led here is dropped: the next skill starts clean; and the next look starts the feature list's paths over
  await s.drop?.().catch(() => undefined);
  run.o.features.loaded();
  run.appWide.push({ kind, name: f.name, restored });
  if (!restored) {
    run.appChanged.push(f.name);
    run.stopped = true;
    return { skip: `I pressed it and could not put it back, so the app may still look different`, app: { kind, how: "failed" } };
  }
  return { skip: "I pressed it once to see that it works and put it back; I did not keep a skill for it, because a test run of it would change the whole app again", app: { kind, how: "tried" } };
}

/** Tries to reach one objective by pressing a feature; saves it when the page shows a done-check. */
export async function press(run: ExploreRun, found: Feature, name: string, hintKey?: string): Promise<{ skip: string; app?: AppWideSkip } | undefined> {
  const s = run.o.surface;
  const f: Feature = { ...found, url: home(run, found.url) };
  const kind = appWideKind(f);
  if (kind !== null) return pressAppWide(run, f, kind);
  const loaded = await fresh(run, f);
  if ("skip" in loaded) return loaded;
  const view = loaded.view;
  // the control as the page names it now: a switch that carries its state in its name may start in the other state than when it was first seen
  const at = controlOn(view, f) ?? { name: f.name };
  const target: Feature = { ...f, name: at.name };
  run.tried++;
  let pressed = await s.act({ kind: "click", text: at.name });
  // A popup may be covering the app. Escape closes it and does nothing when the skill is run without one; then one more try.
  if (!pressed.ok && (await did(s, { kind: "key", key: "Escape" }))) {
    await run.calm().catch(() => undefined);
    pressed = await s.act({ kind: "click", text: at.name });
  }
  if (!pressed.ok) {
    await settle(run, f, view, undefined, at.name);
    return { skip: pressed.summary?.trim() || "it could not be pressed" };
  }
  // What a layer switch inside a panel brings up belongs to the panel: replaying the switch would turn its layer on for nothing
  run.o.features.pressed(switchBase(at.name) !== null && (f.path ?? []).length > 0 ? f.path![f.path!.length - 1]! : at.name, view.url);
  let after = await s.look().catch(() => undefined);
  // A layer switch whose name carries its state (X: OFF) may flip a moment later, once its feed has loaded (Satellites, Military Flights,
  // Transit were saved as "changed nothing" for it): look again for up to 3 s before saying that nothing changed
  if (after && switchBase(at.name) !== null && !deriveCheck(view, after, target, hintKey)) {
    const { gap, sleep } = pace(run.o);
    for (let i = 0; i < 3; i++) {
      if (gap > 0) await sleep(gap);
      const again = await s.look().catch(() => undefined);
      if (!again) break;
      after = again;
      if (deriveCheck(view, after, target, hintKey)) break;
    }
  }
  if (after) {
    run.o.features.add(after);
    if (s.onVocab && after.url !== view.url) {
      const entries = learnVocabFromChange(view.url, after.url, f.name || name);
      if (entries.length > 0) s.onVocab(entries);
    }
  }
  // a role-switch whose name stays the same keeps its own end state (goal.ts) and is pressed back; a control that carries its state in its
  // name keeps the state it flipped to as its done-check and is not pressed back (the check would fail)
  const isSwitch = (f.role === "switch" || f.role === "checkbox") && switchBase(f.name) === null;
  const check = after ? deriveCheck(view, after, target, hintKey) : null;
  if (isSwitch) await s.act({ kind: "click", text: f.name }).catch(() => undefined); // put it back: the skill covers on and off
  if (!isSwitch && !check) {
    await s.drop?.().catch(() => undefined);
    await settle(run, f, view, after, at.name);
    return { skip: "pressing it changed nothing I could confirm on the page" };
  }
  const bad = await save(run, name, { objective: name, start: f.url, ...(isSwitch ? {} : { check: check! }) });
  await settle(run, f, view, after, at.name);
  return bad;
}
