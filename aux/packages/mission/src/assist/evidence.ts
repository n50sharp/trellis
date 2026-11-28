// D12 (v0.10.4, card t_90fcca31): evidence check for Agent Chat replies, next to R31 rule 2 "Evidence before answers".
// Deterministic: the owner's message and the reply are matched against small keyword lists, the steps the code ran
// in this turn are known. Used by the overlord Operation page and the browser side panel (assist.ts) and the minion page.

/** The owner's message asks for an action on a screen. */
const ASKS_ACTION =
  /\b(go to|goto|navigate|turn (?:it |the \w+ )?(?:on|off)|switch (?:it |the \w+ )?(?:on|off|to)|toggle|enable|disable|click|press|tap|type|enter|fill|submit|select|choose|scroll|search|fly|zoom|log ?in|sign ?in|close|open (?:the|a|an|my|up)|open up|check the box|uncheck)\b/i;

/** The reply claims an action was done. */
const CLAIMS_DONE =
  /\b(done|completed?|finished|turned (?:it )?(?:on|off)|switched|toggled|enabled|disabled|clicked|pressed|typed|entered|selected|scrolled|opened|closed|navigated|flown|flew|confirmed|submitted)\b/i;

export const NO_ACTION_NOTE = "Note: no action was run on the screen in this turn.";
export const FAILED_STEP_NOTE = "Note: the last step failed, so this is not done.";

export interface EvidenceStep {
  ok: boolean;
  kind?: string;
}

export const asksForAction = (ownerText: string): boolean => ASKS_ACTION.test(ownerText);
export const claimsDone = (reply: string): boolean => CLAIMS_DONE.test(reply);

/** A step that changes the screen (a snapshot only reads it). */
const isAction = (s: EvidenceStep): boolean => s.kind !== "snapshot";

/**
 * The plain line to append to the shown reply, or "" when the reply stands.
 *  - no step ran at all and (the owner asked for an action or the reply claims one): "no action was run".
 *  - an action step ran and the last one failed while the reply claims it is done: the failure note.
 * Reading the screen (snapshot) is not an action, so asking for one and only reading it still gets the note.
 */
export function evidenceNote(ownerText: string, reply: string, steps: readonly EvidenceStep[]): string {
  const wantsOrClaims = asksForAction(ownerText) || claimsDone(reply);
  const actions = steps.filter(isAction);
  if (actions.length === 0) return wantsOrClaims ? NO_ACTION_NOTE : "";
  const last = actions[actions.length - 1]!;
  if (!last.ok && claimsDone(reply)) return FAILED_STEP_NOTE;
  return "";
}

/** "Checked: <title> <url>" from a pane snapshot's text (first title and first address in it), with the pane's own title and url as fallback. */
export function checkedLine(snapshot: string, fallback: { title?: string; url?: string; pane_id?: string } = {}): string {
  const title = /^\s*(?:page\s+)?title\s*[:=]\s*(.+)$/im.exec(snapshot)?.[1]?.trim() || fallback.title?.trim() || "";
  const url = /\bhttps?:\/\/[^\s"'<>)]+/i.exec(snapshot)?.[0] || fallback.url?.trim() || "";
  const what = [title, url].filter(Boolean).join(" ");
  return `Checked: ${what || `fresh read of ${fallback.pane_id ?? "the screen"}`}`;
}
