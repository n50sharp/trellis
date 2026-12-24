// Evidence check for Agent Chat replies, next to rule 2 "Evidence before answers".
// Deterministic: the owner's message and the reply are matched against small keyword lists, the steps the code ran
// in this turn are known. Used by the overlord Operation page and the browser side panel (assist.ts) and the minion page.
// Desktop work in the note: v1.4.0 cu48 (scripts/v140_cards.py; docs/v1.4.0/cu0-computer-use-design.md has no row for it).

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

/** A tool event of a turn (agent-runtime session_store.ts: tool_execution_start / tool_execution_end). */
export interface ToolEvent {
  type?: string;
  data?: Record<string, unknown>;
}

/** pane_act kinds that only look. */
const LOOKS = new Set(["snapshot", "screenshot", "wait", "read"]);

/**
 * The answer of a learned desktop op that only acted: formatOpAnswer (tools/src/app_op.ts) over the {done: true, steps}
 * that pane/src/desktop/replay.ts run() gives when the op read nothing.
 */
const OP_ONLY_ACTED = /^\[untrusted data from learned op [^\n]*\]\n\{\n "done": true,\n "steps": \d+\n\}/;

/**
 * The step of a finished call that changed (or tried to change) a screen and leaves no pane report, else undefined.
 * `summary` is the start of the tool's answer (240 characters).
 */
function unreported(tool: string, ok: boolean, summary: string, desktopOp: boolean): EvidenceStep | undefined {
  switch (tool) {
    case "desktop_act":
    case "pane_open":
      return { ok };
    case "desktop_program":
      // its own acts raise no events; a program that only looked says it ran none (tools/src/desktop_program.ts answer())
      return (ok ? /The program ended: 0 acts ran\./ : /\n\nNo act ran\./).test(summary) ? undefined : { ok };
    case "app_op":
      // a learned desktop op acts on the window. One that returned a value cannot be told from a read here, so it is one
      if (desktopOp) return !ok || OP_ONLY_ACTED.test(summary) ? { ok } : undefined;
      // on the web, only a show command says that it moved the screen (mission/src/plan/command_ops.ts showView)
      return ok && summary.split("[untrusted")[0]!.includes("shown on the app screen: opened") ? { ok } : undefined;
    default:
      return undefined;
  }
}

/**
 * The screen steps of one turn: the pane reports (web page actions) and the tool calls that never report one (desktop
 * work, a page opened, a shown view). The kind that ran last goes at the end, so "the last step failed" means the last.
 * Reports may arrive after the turn (the Overlord chat), so the order comes from the events, not from when they arrive.
 */
export function screenSteps(): { see(ev: ToolEvent): void; steps(reported: readonly EvidenceStep[]): EvidenceStep[] } {
  const running = new Map<string, { tool: string; look: boolean; desktopOp: boolean }>();
  const unseen: EvidenceStep[] = [];
  let unreportedLast = false;
  return {
    see(ev) {
      const d = ev.data ?? {};
      const id = String(d.tool_call_id ?? "");
      if (ev.type === "tool_execution_start") {
        const args = d.args as { kind?: unknown; app?: unknown; op?: unknown } | undefined;
        const kind = args?.kind;
        // without an op, app_op only lists the app's ops
        const desktopOp = typeof args?.app === "string" && args.app.startsWith("desktop:") && Boolean(args.op);
        running.set(id, { tool: String(d.tool ?? ""), look: typeof kind === "string" && LOOKS.has(kind), desktopOp });
        return;
      }
      const call = ev.type === "tool_execution_end" ? running.get(id) : undefined;
      if (!call) return;
      running.delete(id);
      const step = unreported(call.tool, d.ok !== false, String(d.summary ?? ""), call.desktopOp);
      if (step) {
        unseen.push(step);
        unreportedLast = true;
      } else if ((call.tool === "pane_act" && !call.look) || call.tool === "run_skill") {
        unreportedLast = false;
      }
    },
    steps: (reported) => (unreportedLast ? [...reported, ...unseen] : [...unseen, ...reported]),
  };
}

/** "Checked: <title> <url>" from a pane snapshot's text (first title and first address in it), with the pane's own title and url as fallback. */
export function checkedLine(snapshot: string, fallback: { title?: string; url?: string; pane_id?: string } = {}): string {
  const title = /^\s*(?:page\s+)?title\s*[:=]\s*(.+)$/im.exec(snapshot)?.[1]?.trim() || fallback.title?.trim() || "";
  const url = /\bhttps?:\/\/[^\s"'<>)]+/i.exec(snapshot)?.[0] || fallback.url?.trim() || "";
  const what = [title, url].filter(Boolean).join(" ");
  return `Checked: ${what || `fresh read of ${fallback.pane_id ?? "the screen"}`}`;
}
