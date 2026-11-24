// T108 step 1: the minion agent tool `mission.finding` (E36-S03).
// Specification references:
// - specs/009-missions/spec.md design decision 3 (minion kind `mission_finding {mission_id, task_id, finding_id, text,
//   evidence_refs[], matched_interest?, goal_at_risk?}`; evidence blobs are linked by `sha256:`, never embedded),
//   decision 9 (a finding links to the pane step that caused it: pane_event_id), scenario 3
// - docs/spec/05-design.md section 2.2 (ledger.append), blob.put as the A10 controller uses it
//
// The tool captures the evidence the agent asks for through the task's pane (a frame for `screenshot`, the page text
// for `page_text`), stores each with blob.put and appends one mission_finding carrying only the refs. The mission and
// task come from the running task (T107's runner passes them in `context`), never from the app or a fixed name.

import { ulid } from "../store/api.ts";

export const FINDING_TOOL = "mission.finding";
export const EVIDENCE_KINDS = ["screenshot", "page_text"] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

/** The core client surface used here (`call("blob.put")`, `call("ledger.append")`). */
export interface FindingCore {
  call<T = unknown>(method: string, params?: unknown): Promise<T>;
}

/** The pane the task works in (pane.snapshot text; a JPEG frame of the viewer). */
export interface FindingPane {
  snapshot(paneId: string): Promise<{ text: string }>;
  frame(paneId: string): Promise<Uint8Array | null>;
}

/** What the running mission task knows: who is reporting, for which task, in which pane. */
export interface FindingContext {
  mission_id: string;
  task_id: string;
  agent_id: string;
  session_id?: string;
  pane_id?: string;
  /** The last pane_action event of this task, so the timeline links the finding to its app step. */
  pane_event_id?: string;
}

export interface FindingToolDeps {
  core: FindingCore;
  pane?: FindingPane;
  context: () => FindingContext | null;
  newId?: () => string;
}

export interface FindingParams {
  text: string;
  evidence?: EvidenceKind[];
  matched_interest?: string | boolean;
  goal_at_risk?: string | boolean;
  pane_id?: string;
}

export interface FindingResult {
  finding_id: string;
  evidence_refs: string[];
  event_id: string;
}

/** Agent-facing tool description (parameters as JSON Schema). */
export const FINDING_TOOL_SPEC = {
  name: FINDING_TOOL,
  description:
    "Report something you found while doing your mission task. Ask for evidence (a screenshot of the app, the page text) and it is stored and linked to the finding. Set matched_interest when it matches what the mission watches for, goal_at_risk when a success criterion is at risk.",
  parameters: {
    type: "object",
    required: ["text"],
    properties: {
      text: { type: "string", description: "What you found, in plain words." },
      evidence: { type: "array", items: { type: "string", enum: [...EVIDENCE_KINDS] } },
      matched_interest: { type: ["string", "boolean"], description: "The mission interest it matches." },
      goal_at_risk: { type: ["string", "boolean"], description: "The success criterion at risk." },
      pane_id: { type: "string", description: "The pane to capture from; default the task's pane." },
    },
  },
} as const;

async function putBlob(core: FindingCore, bytes: Uint8Array, contentType: string): Promise<string> {
  const r = await core.call<{ sha256?: string }>("blob.put", {
    content_type: contentType,
    encoding: "base64",
    data: Buffer.from(bytes).toString("base64"),
  });
  if (!r?.sha256) throw new Error("blob.put returned no hash");
  return r.sha256.startsWith("sha256:") ? r.sha256 : `sha256:${r.sha256}`;
}

function flag(v: unknown, name: string): string | boolean | undefined {
  if (v === undefined || v === null || v === false || v === "") return undefined;
  if (typeof v === "string" || v === true) return v;
  throw new Error(`${name} must be a string or true`);
}

/** mission.finding: capture evidence, blob.put it, append mission_finding with the sha256 refs only. */
export async function missionFinding(deps: FindingToolDeps, params: FindingParams): Promise<FindingResult> {
  const ctx = deps.context();
  if (!ctx) throw new Error("mission.finding is only available inside a running mission task");
  const p = (params ?? {}) as FindingParams;
  if (typeof p.text !== "string" || p.text.trim() === "") throw new Error("text must be a non-empty string");
  const evidence = p.evidence ?? [];
  if (!Array.isArray(evidence) || !evidence.every((e) => (EVIDENCE_KINDS as readonly string[]).includes(e))) {
    throw new Error(`evidence must be a list of ${EVIDENCE_KINDS.join(" | ")}`);
  }
  const matched_interest = flag(p.matched_interest, "matched_interest");
  const goal_at_risk = flag(p.goal_at_risk, "goal_at_risk");

  const evidence_refs: string[] = [];
  if (evidence.length > 0) {
    const paneId = p.pane_id ?? ctx.pane_id;
    if (!deps.pane || !paneId) throw new Error("evidence needs an open pane for this task");
    for (const kind of new Set(evidence)) {
      if (kind === "screenshot") {
        const frame = await deps.pane.frame(paneId);
        if (!frame || frame.length === 0) throw new Error(`pane ${paneId} gave no frame`);
        evidence_refs.push(await putBlob(deps.core, frame, "image/jpeg"));
      } else {
        const snap = await deps.pane.snapshot(paneId);
        evidence_refs.push(await putBlob(deps.core, Buffer.from(snap.text, "utf8"), "text/plain; charset=utf-8"));
      }
    }
  }

  const finding_id = deps.newId ? deps.newId() : `f-${ulid()}`;
  const payload: Record<string, unknown> = {
    mission_id: ctx.mission_id,
    task_id: ctx.task_id,
    finding_id,
    text: p.text,
    evidence_refs,
  };
  if (matched_interest !== undefined) payload.matched_interest = matched_interest;
  if (goal_at_risk !== undefined) payload.goal_at_risk = goal_at_risk;
  if (ctx.pane_event_id) payload.pane_event_id = ctx.pane_event_id;

  const receipts = await deps.core.call<Array<{ event_id?: string }>>("ledger.append", {
    events: [
      {
        agent_id: ctx.agent_id,
        ...(ctx.session_id ? { session_id: ctx.session_id } : {}),
        kind: "mission_finding",
        sensitivity: "internal",
        payload,
      },
    ],
  });
  const event_id = Array.isArray(receipts) ? receipts[0]?.event_id : undefined;
  if (!event_id) throw new Error("ledger.append returned no receipt for mission_finding");
  return { finding_id, evidence_refs, event_id };
}

export function findingToolHandlers(deps: FindingToolDeps): Record<typeof FINDING_TOOL, (p: unknown) => Promise<FindingResult>> {
  return { [FINDING_TOOL]: (p: unknown) => missionFinding(deps, p as FindingParams) };
}
