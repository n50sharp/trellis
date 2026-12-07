// R154 (reworked after the Chief Engineer's review): a dialog or an app's own first-run screen can sit over the control a skill
// wants to click, so the click is swallowed (the pane says ok, nothing changes). The ONLY signal that counts is the pane's own
// hit test: `port.covering` says the element on top at the target's point is not the target and sits inside an overlay (a dialog,
// an aria-modal box, a fixed layer over the page). Page words ("Welcome", "Stories") never count.
// Inside a cover only a control that just closes it is pressed (Close, X, Dismiss, Skip, Not now, No thanks, Maybe later, Got it).
// Never Next / Continue / OK / Done / Start / Enter / Save / Yes ...: they commit or start something. A cover that asks for a
// decision (an alertdialog, or words like unsaved / discard / delete / confirm / payment) is never pressed at all. With nothing safe
// to press the run is handed over plainly and nothing is clicked under the cover.
import type { CoverProbe, ExecNote, LearnPanePort, PaneView, ReplayAs } from "./types.ts";

const norm = (s: string): string => s.replace(/\s+/g, " ").trim().toLowerCase();

/** A control whose only effect is to put a screen away. Whole-name match: "Skip", "Not now", "Close dialog", "SKIP · ESC", "×". */
const DISMISS = /^(?:skip|dismiss|close|not now|no,? thanks|no thank you|maybe later|got it)(?:\s*[·|•\-–—]\s*esc(?:ape)?)?(?:\s+(?:tour|intro|dialog|popup|pop-up|prompt|tips?|welcome|window|modal|card|banner|message|panel))?$|^[x×✕✖⨉]$/i;
/** Words in a control's name that commit or start something: never pressed, even when the rest of the name looks like a dismiss. */
const COMMIT = /\b(?:next|continue|ok|okay|done|finish|proceed|start|enter|launch|explore|submit|save|confirm|yes|delete|discard|accept|agree|apply|pay|buy|purchase|send|publish|remove|reset|allow|sign)\b/i;
/** A cover that asks the owner to decide something: nothing in it is pressed. */
const DECISION = /\b(?:unsaved|discard|delete|remove|confirm|are you sure|permanently|cannot be undone|can['’]?t be undone|payment|purchase|checkout|order|subscribe|sign out|log ?out|sign ?in|log ?in|password|overwrite|leave this page)\b/i;

export const isDismissControl = (name: string): boolean => {
  const n = name.replace(/\s+/g, " ").trim();
  return n !== "" && n.length <= 40 && DISMISS.test(n) && !COMMIT.test(n);
};

/** What may be pressed in a cover: its dismiss controls, or why there are none (ends the sentence "…, and <why>"). */
export function safeControls(c: CoverProbe): { controls: CoverProbe["controls"] } | { why: string } {
  if (c.alert) return { why: "it is an alert asking for a decision" };
  const asked = DECISION.exec(`${c.words} ${c.text}`);
  if (asked) return { why: `it asks for a decision (it mentions "${asked[0]}")` };
  // a dialog with a field to type in (a compose box, a rename, a login) may hold what someone typed: closing it can throw that away
  if ((c.fields ?? 0) > 0) return { why: `it holds ${c.fields === 1 ? "a field" : "fields"} to type in${c.filled ? " (with something typed)" : ""}, and closing it could lose that` };
  const controls = c.controls.filter((x) => isDismissControl(x.name));
  if (controls.length > 0) return { controls };
  const names = c.controls.slice(0, 5).map((x) => `"${x.name.slice(0, 40)}"`);
  return { why: names.length > 0 ? `none of its controls only closes it (${names.join(", ")})` : "I found no Close, Not now or Skip control on it" };
}

/** What the page shows, for "did anything change after the click" (names, states and address, never a picture); `leave` names are left out. */
export function viewSignature(v: PaneView, leave: ReadonlySet<string> = new Set()): string {
  return v.url + "|" + v.refs.filter((r) => !leave.has(norm(r.name))).map((r) => `${r.role}:${norm(r.name)}:${r.pressed ?? ""}:${r.checked ?? ""}:${r.expanded ?? ""}:${r.selected ?? ""}`).join("|");
}

export interface ClearResult {
  /** What was pressed, in order. */
  did: string[];
  /** The cover still over the target, and why it was left. */
  stuck?: { cover: CoverProbe; why: string };
}

const MAX_CLEAR = 3;

/**
 * Asks the pane whether something covers the target at (x, y) and, while one does, presses its safest dismiss control (by its point).
 * Returns no `stuck` when nothing covers the target (or the port cannot tell). Never presses a commit-type control.
 */
export async function clearCover(
  port: LearnPanePort,
  paneId: string,
  at: { x: number; y: number; name: string; ref?: string },
  o: { as: ReplayAs; note?: ExecNote; sleep: (ms: number) => Promise<void>; settle: number },
): Promise<ClearResult> {
  if (!port.covering) return { did: [] };
  return clearCoverWith(() => port.covering!(paneId, at), port, paneId, o);
}

/** The same, for any way of asking what covers (the runner asks about the page, not about one target). */
export async function clearCoverWith(
  ask: () => Promise<CoverProbe | null>,
  port: Pick<LearnPanePort, "exec">,
  paneId: string,
  o: { as: ReplayAs; note?: ExecNote; sleep: (ms: number) => Promise<void>; settle: number; /** a cover whose words this says true for is left alone (the step works in it) */ mine?: (c: CoverProbe) => boolean },
): Promise<ClearResult> {
  const did: string[] = [];
  for (let n = 0; n <= MAX_CLEAR; n++) {
    let cover: CoverProbe | null;
    try {
      cover = await ask();
    } catch {
      return { did }; // the pane could not be asked: the click goes as it did before R154
    }
    if (!cover || o.mine?.(cover)) return { did };
    const safe = safeControls(cover);
    if ("why" in safe) return { did, stuck: { cover, why: safe.why } };
    if (n === MAX_CLEAR) return { did, stuck: { cover, why: `it was still there after ${MAX_CLEAR} presses` } };
    const pick = safe.controls.find((c) => !did.includes(c.name.replace(/\s+/g, " ").trim().slice(0, 60))) ?? safe.controls[0]!;
    const r = await port.exec(paneId, { kind: "click", x: Math.round(pick.x), y: Math.round(pick.y) }, o.as, o.note);
    if (!r.ok) return { did, stuck: { cover, why: `pressing "${pick.name.slice(0, 40)}" did not run: ${r.error}` } };
    did.push(pick.name.replace(/\s+/g, " ").trim().slice(0, 60));
    await o.sleep(Math.max(o.settle, 0));
  }
  return { did };
}
