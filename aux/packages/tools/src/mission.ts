// Agent tool for mission task turns: mission_finding (specs/009-missions design decision 3, E36-S03; docs/spec/05-design.md
// section 2.2 ledger.append). The tool name uses `_` (registry rule [a-z0-9_]). It appends one mission_finding event whose
// mission_id and task_id come from the running task (ToolContext.mission, set by the node for the turn), never from the model.
// Offered only while a mission task turn runs.
// Evidence (scenario 5, design decision 3): `evidence: ["page_text" | "screenshot"]` captures it from the task's pane
// (ToolContext.mission.pane_id, set by the node) and stores each as a blob; the event links them by `sha256:` ref only.

import { arr, obj, oneOf, str, opt } from "@earendil-works/pi-schema";
import { ToolError, type ToolContext, type ToolSpec } from "./registry.ts";
import type { PaneToolHost } from "./pane.ts";

export const MISSION_TOOLSET = "mission";

export const EVIDENCE_KINDS = ["page_text", "screenshot"] as const;

interface FindingArgs {
  text: string;
  evidence?: Array<(typeof EVIDENCE_KINDS)[number]>;
  matched_interest?: string | boolean;
  goal_at_risk?: string | boolean;
}

function shaRef(r: unknown): string | undefined {
  const o = r as { sha256?: unknown; blob_ref?: unknown } | string | null | undefined;
  const v = typeof o === "string" ? o : typeof o?.sha256 === "string" ? o.sha256 : typeof o?.blob_ref === "string" ? o.blob_ref : undefined;
  if (!v) return undefined;
  return v.startsWith("sha256:") ? v : `sha256:${v}`;
}

/** Any sha256: ref inside a pane result (a screenshot step's frame or screenshot ref). */
function firstRef(v: unknown): string | undefined {
  const m = /sha256:[0-9a-f]{64}/.exec(JSON.stringify(v ?? null));
  return m?.[0];
}

function flag(v: unknown): string | true | undefined {
  return typeof v === "string" && v !== "" ? v : v === true ? true : undefined;
}

/**
 * R174: the longest a finding waits for its evidence (ms). A page read of a busy map took 30 to 60 s, so two findings with page text ran into
 * the tool's limit and the agent sent them again. Past this the finding is recorded without that evidence: a finding never holds the step.
 */
export const EVIDENCE_CAP_MS = 4_000;

/** R174: what the agent is told when evidence was left out, so it does not send the finding again. */
const NO_RESEND = "The finding is recorded: do not send it again.";

/** `value` or undefined when the cap comes first; a late answer (or its error) is dropped. */
async function withinMs<T>(value: Promise<T>, ms: number): Promise<T | undefined> {
  value.catch(() => undefined);
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([value, new Promise<undefined>((res) => (timer = setTimeout(() => res(undefined), ms)))]);
  } finally {
    clearTimeout(timer);
  }
}

/** host: the node's pane host (agent-runtime passes its CorePaneHost); evidence needs it and core.blobPut. */
export function missionTools(host?: (ctx: ToolContext) => PaneToolHost | undefined, opts: { evidenceCapMs?: number } = {}): ToolSpec[] {
  const evidenceCapMs = opts.evidenceCapMs ?? EVIDENCE_CAP_MS;
  const missionFinding: ToolSpec<FindingArgs> = {
    name: "mission_finding",
    toolset: MISSION_TOOLSET,
    description:
      "Report something you found while doing your mission task. Ask for evidence (page_text: the page text, screenshot: an image of the app) and it is stored and linked to the finding; evidence the page cannot give within a few seconds is left out and the finding is still recorded. Set matched_interest when it matches what the mission watches for, goal_at_risk when a success criterion is at risk. A finding is never needed to finish a step: send it once and never send the same finding again.",
    schema: obj({
      text: str({ minLength: 1, maxLength: 4000 }),
      evidence: opt(arr(oneOf([...EVIDENCE_KINDS]), { maxItems: 4 })),
      matched_interest: opt(str({ maxLength: 500 })),
      goal_at_risk: opt(str({ maxLength: 500 })),
    }),
    available: (ctx) => (ctx.mission ? true : "not a mission task turn"),
    policy: () => null,
    parallelSafe: false,
    timeoutMs: 8_000, // R174: short; the evidence has its own cap (EVIDENCE_CAP_MS) below this
    maxResultBytes: 2_000,
    replay: "unsafe",
    async run(a, ctx) {
      const m = ctx.mission;
      if (!m) throw new ToolError("E_UNAVAILABLE", "mission_finding is only available inside a running mission task");
      if (!ctx.core?.ledgerAppend) throw new ToolError("E_UNAVAILABLE", "no ledger on this node");
      if (typeof a.text !== "string" || a.text.trim() === "") throw new ToolError("E_BAD_REQUEST", "text must be a non-empty string");
      const evidence_refs: string[] = [];
      const left_out: string[] = [];
      const wanted = [...new Set(a.evidence ?? [])];
      if (wanted.length > 0) {
        const h = host?.(ctx);
        if (!h || !m.pane_id) throw new ToolError("E_UNAVAILABLE", "evidence needs the task's open pane");
        if (!ctx.core.blobPut) throw new ToolError("E_UNAVAILABLE", "evidence needs blob storage on this node");
        const blobPut = ctx.core.blobPut;
        const paneId = m.pane_id;
        // R174: all evidence together, within one short cap; what is not there in time is left out (a busy page never holds the finding)
        const capture = async (kind: (typeof EVIDENCE_KINDS)[number]): Promise<string | undefined> => {
          if (kind === "page_text") {
            const snap = await h.snapshot(paneId, ctx.agentId);
            return shaRef(await blobPut(snap.text, { mediaType: "text/plain; charset=utf-8" }));
          }
          return firstRef(await h.act(paneId, ctx.agentId, { kind: "screenshot" }, { intent: "finding evidence" }));
        };
        const got = await Promise.all(wanted.map((kind) => withinMs(capture(kind), evidenceCapMs).catch(() => undefined)));
        got.forEach((ref, i) => (ref ? evidence_refs.push(ref) : left_out.push(wanted[i]!)));
      }
      const finding_id = `f-${globalThis.crypto.randomUUID()}`;
      const payload: Record<string, unknown> = { mission_id: m.mission_id, task_id: m.task_id, finding_id, text: a.text, evidence_refs };
      const mi = flag(a.matched_interest);
      const gr = flag(a.goal_at_risk);
      if (mi !== undefined) payload.matched_interest = mi;
      if (gr !== undefined) payload.goal_at_risk = gr;
      const r = await ctx.core.ledgerAppend([{ kind: "mission_finding", payload, session_id: ctx.sessionId, ...(ctx.turnId ? { turn_id: ctx.turnId } : {}) }]);
      const skipped = left_out.length > 0 ? ` The ${left_out.map((k) => (k === "page_text" ? "page text" : k)).join(" and ")} was not attached: the page did not give it in time. ${NO_RESEND}` : "";
      return { text: `finding ${finding_id} recorded${skipped ? `.${skipped}` : ""}`, details: { finding_id, event_id: r?.[0]?.event_id, ...(left_out.length > 0 ? { evidence_left_out: left_out } : {}) } };
    },
  };
  return [missionFinding];
}
