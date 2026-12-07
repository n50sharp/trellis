// R154: a screen the skill does not own can sit over the page and swallow a click: a dialog (role dialog / alertdialog) or an app's own
// first-run prompt ("Welcome", "Choose your mode", a "Stories" card). The click is reported ok by the pane and nothing changes.
// This finds such a screen from what the pane shows, and puts it away the way the app allows (Skip / Not now / Close / Got it, or the
// Next / Enter ... buttons that finish a first-run flow). Generic: no app is named here. A screen that shows no safe control is
// reported, never clicked under. Controls the skill itself clicks (`keep`) are never used and never count as a blocker.
import { isPopupDismiss } from "./appwide.ts";
import type { ExecNote, LearnPanePort, LearnStep, PaneRef, PaneView, ReplayAs } from "./types.ts";

const norm = (s: string): string => s.replace(/\s+/g, " ").trim().toLowerCase();

/** Words an app's own first-run screen carries in the page text (a dialog role is the other sign). */
const FIRST_RUN = /\b(welcome|choose (?:your|a) mode|pick a mode|get(?:ting)? started|(?:quick |guided |product )?tour|what['’]?s new|stories|tutorial|onboarding|first[- ]time|introducing)\b/i;

/** How safe a control is to press to put a first-run screen away; lower is first. undefined = not a first-run control. */
export function controlRank(name: string): number | undefined {
  const n = name.replace(/\s+/g, " ").trim();
  if (n === "" || n.length > 90) return undefined;
  if (isPopupDismiss(n) || /^\s*(?:no,? thanks|close(?:\s+(?:dialog|popup|prompt|tour|welcome|window|modal|card))?|[x×✕✖])\s*$/i.test(n)) return 0;
  if (/\bmanual(?:ly)?\b/i.test(n)) return 1; // "Explore manually": the choice that commits to nothing
  if (/^(?:next|continue|done|finish|ok|okay|i understand|understood|proceed)\b/i.test(n)) return 2;
  if (/^(?:enter|get started|start|begin|let['’]?s go|explore|launch)\b/i.test(n)) return 3;
  return undefined;
}

/** A name that only moves a first-run flow along: a skill made only of these is an onboarding skill. */
export const isOnboardingControl = (name: string): boolean => controlRank(name) !== undefined;

/** Every click, select or type target of the steps is a first-run control: the skill is a recording of an app's onboarding. */
export function onboardingOnly(steps: readonly LearnStep[]): boolean {
  const named = steps.filter((s): s is Extract<LearnStep, { kind: "click" | "select" | "type" }> => s.kind === "click" || s.kind === "select" || s.kind === "type");
  return named.length > 0 && named.every((s) => s.kind !== "type" && isOnboardingControl(s.target.name));
}

export interface Blocker {
  /** What it is, in words for the owner ("the \"Welcome\" dialog", "a first-run screen (\"Welcome\")"). */
  words: string;
  /** The safe controls, safest first. Empty: there is nothing safe to press. */
  controls: Array<{ ref: PaneRef; rank: number }>;
  /** The refs that belong to the screen itself (the dialog and what is in it, or the first-run controls), left out when asking "did the page change". */
  own: PaneRef[];
}

const center = (r: PaneRef): { x: number; y: number } | undefined => r.point ?? (r.box ? { x: r.box.x + r.box.w / 2, y: r.box.y + r.box.h / 2 } : undefined);
const inside = (r: PaneRef, b: NonNullable<PaneRef["box"]>): boolean => {
  const c = center(r);
  return !!c && c.x >= b.x && c.x <= b.x + b.w && c.y >= b.y && c.y <= b.y + b.h;
};
const CLICKABLE = /^(?:button|link|clickable|menuitem|tab|option|radio|checkbox|switch)$/i;

/** The first-run / dialog screen over the page, or undefined when the page is clear (or the screen is the skill's own: it clicks in it). */
export function findBlocker(view: PaneView, keep: ReadonlySet<string>): Blocker | undefined {
  const usable = (r: PaneRef): boolean => !r.sensitive && CLICKABLE.test(r.role) && norm(r.name) !== "" && !keep.has(norm(r.name));
  const pickControls = (scope: PaneRef[]): Blocker["controls"] =>
    scope
      .filter(usable)
      .map((ref) => ({ ref, rank: controlRank(ref.name) }))
      .filter((c): c is { ref: PaneRef; rank: number } => c.rank !== undefined)
      .sort((a, b) => a.rank - b.rank);

  const dialogs = view.refs.filter((r) => /^(?:dialog|alertdialog)$/i.test(r.role));
  for (const d of dialogs) {
    // a dialog takes every click while it is open (its backdrop covers the rest), so what lies outside its box is covered too
    const b = d.box;
    const scope = b ? view.refs.filter((r) => r !== d && inside(r, b)) : view.refs.filter((r) => r !== d);
    if (scope.some((r) => keep.has(norm(r.name)))) continue; // the skill works inside this dialog
    const name = d.name.replace(/\s+/g, " ").trim();
    return { words: name ? `the "${name.slice(0, 60)}" dialog` : "a dialog", controls: pickControls(scope), own: [d, ...scope] };
  }

  const text = `${view.title} ${view.text ?? ""}`;
  const hit = FIRST_RUN.exec(text);
  if (hit) {
    const controls = pickControls(view.refs);
    if (controls.length > 0) return { words: `a first-run screen ("${hit[1]!.trim().slice(0, 40)}")`, controls, own: controls.map((c) => c.ref) };
  }
  return undefined;
}

/** What the page shows, for "did anything change after the click" (names, states and address, never a picture). */
export function viewSignature(v: PaneView, leave: readonly PaneRef[] = []): string {
  return v.url + "|" + v.refs.filter((r) => !leave.includes(r)).map((r) => `${r.role}:${norm(r.name)}:${r.pressed ?? ""}:${r.checked ?? ""}:${r.expanded ?? ""}:${r.selected ?? ""}`).join("|");
}

export interface ClearResult {
  view: PaneView;
  /** What was pressed, in order ("Next", "Not now"). */
  did: string[];
  /** A screen still over the page that could not be put away, and why. */
  stuck?: { blocker: Blocker; why: string };
}

const MAX_CLEAR_CLICKS = 8;

/**
 * Presses the safest control of the screen over the page, again and again, until the page is clear (a first-run flow takes a few
 * presses: Next, a choice, Enter, Not now). Stops plainly when no control is safe, when a press changes nothing, or after
 * a few presses. Never presses a control the skill itself uses.
 */
export async function clearBlockers(
  port: LearnPanePort,
  paneId: string,
  first: PaneView,
  o: { keep: ReadonlySet<string>; as: ReplayAs; note?: ExecNote; sleep: (ms: number) => Promise<void>; settle: number },
): Promise<ClearResult> {
  let view = first;
  const did: string[] = [];
  const pressed = new Map<string, number>();
  for (let n = 0; n < MAX_CLEAR_CLICKS + 1; n++) {
    const b = findBlocker(view, o.keep);
    if (!b) return { view, did };
    const pick = b.controls.find((c) => (pressed.get(norm(c.ref.name)) ?? 0) < 2);
    if (!pick) {
      return { view, did, stuck: { blocker: b, why: b.controls.length === 0 ? `I found no Close, Not now, Skip or Next control on it` : `its controls (${b.controls.slice(0, 3).map((c) => `"${c.ref.name.trim()}"`).join(", ")}) did not put it away` } };
    }
    if (n === MAX_CLEAR_CLICKS) return { view, did, stuck: { blocker: b, why: `it was still there after ${MAX_CLEAR_CLICKS} presses` } };
    const c = center(pick.ref);
    const name = pick.ref.name.replace(/\s+/g, " ").trim();
    const r = await port.exec(paneId, { kind: "click", ref: pick.ref.ref, ...(c ? { x: Math.round(c.x), y: Math.round(c.y) } : {}), text: pick.ref.name }, o.as, o.note);
    pressed.set(norm(name), (pressed.get(norm(name)) ?? 0) + 1);
    if (!r.ok) return { view, did, stuck: { blocker: b, why: `pressing "${name}" did not run: ${r.error}` } };
    did.push(name.slice(0, 60));
    await o.sleep(Math.max(o.settle, 0));
    const before = viewSignature(view);
    view = await port.view(paneId, { refs: true });
    if (viewSignature(view) === before) return { view, did, stuck: { blocker: b, why: `pressing "${name}" changed nothing` } };
  }
  return { view, did };
}
