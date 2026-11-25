// Overlord intake of change.propose (spec 011 design decision 3 and scenario 3, T146).
// Classifies the files (must be T1), re-runs the T1 gate on the overlord against the received files (the files are
// trusted, not the minion's report), stores the proposal pending and records change_proposed on the ledger.
import { classifyChange } from "../../../skills/src/risk.ts";
import { runT1Gate, type CoreGatePort } from "../../../skills/src/gate.ts";
import { ChangeStore, type ChangeFile, type ChangeRecord, type ChangeSummary } from "./store.ts";

export type AppendFn = (events: { kind: string; payload: Record<string, unknown>; sensitivity?: string }[]) => Promise<unknown>;

export interface IntakeDeps {
  store: ChangeStore;
  core: CoreGatePort;
  append: AppendFn;
  /** True when the minion's change_proposed already replicated to this ledger. */
  replicated?: (proposal_id: string) => boolean;
  /**
   * The open capability gap the sending minion was asked to close (spec 011 decision 6): names the mission and the
   * waiting needs_change task when the proposal itself carries none (the build task is an ordinary task).
   */
  gapOf?: (minion: string) => { mission_id: string; task_id: string } | undefined;
  now?: () => Date;
}

export interface IntakeDelivery {
  from?: string;
  envelope: { kind?: string; sender?: string; payload?: unknown };
}

function refuse(code: string, msg: string): never {
  throw Object.assign(new Error(`${code}: ${msg}`), { code });
}

export function diffSummary(files: ChangeFile[], diff: string): ChangeSummary {
  let added = 0;
  let removed = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("+")) added++;
    else if (line.startsWith("-")) removed++;
  }
  return { files: files.length, added, removed };
}

/** Plain words for the owner: "add skill <name>: <first sentence of the rationale>". */
export function whatOf(c: { kind: string; name: string; rationale: string }): string {
  const first = (c.rationale.trim().split(/(?<=[.!?])\s|\n/)[0] ?? "").trim();
  return `add ${c.kind} ${c.name}${first ? `: ${first}` : ""}`;
}

export async function intakeChange(deps: IntakeDeps, delivery: IntakeDelivery): Promise<ChangeRecord> {
  const p = (delivery.envelope.payload ?? {}) as Record<string, unknown>;
  const proposal_id = String(p.proposal_id ?? "");
  const files = (Array.isArray(p.files) ? p.files : []) as ChangeFile[];
  if (!proposal_id || files.length === 0) refuse("E_BAD_REQUEST", "change.propose needs proposal_id and files");
  const prior = deps.store.get(proposal_id);
  if (prior) return prior;

  const cls = classifyChange({ paths: files.map((f) => f.path), kind: String(p.kind ?? "") });
  if (cls.tier !== "T1") refuse("E_FORBIDDEN", `${cls.tier} change refused: ${cls.reason}`);

  const kind = (["skill", "prompt", "config"].includes(String(p.kind)) ? p.kind : "skill") as "skill" | "prompt" | "config";
  const name = String(p.name ?? "");
  const gate = await runT1Gate({ core: deps.core, candidate: { kind, name, files } as never });
  const minion = delivery.from || delivery.envelope.sender || "";
  const diff = String(p.diff ?? "");
  const rationale = String(p.rationale ?? "");
  const rec: ChangeRecord = {
    proposal_id,
    minion,
    tier: "T1",
    kind,
    name,
    files,
    diff,
    rationale,
    summary: diffSummary(files, diff),
    gate: { result: gate.result, checks: gate.checks, minion: p.gate ?? p.gate_report_ref },
    state: "pending",
    requested_at: (deps.now ?? (() => new Date()))().toISOString(),
  };
  if (typeof p.mission_id === "string") rec.mission_id = p.mission_id;
  if (typeof p.task_id === "string") rec.task_id = p.task_id;
  const gap = !rec.mission_id && minion ? deps.gapOf?.(minion) : undefined;
  if (gap) {
    rec.mission_id = gap.mission_id;
    rec.task_id = gap.task_id;
  }
  deps.store.insert(rec);

  if (!deps.replicated?.(proposal_id)) {
    await deps.append([
      {
        kind: "change_proposed",
        payload: {
          proposal_id,
          tier: "T1",
          kind,
          name,
          minion,
          what: whatOf(rec),
          rationale,
          summary: rec.summary,
          gate_result: gate.result,
          ...(rec.mission_id ? { mission_id: rec.mission_id } : {}),
          ...(rec.task_id ? { task_id: rec.task_id } : {}),
          ...(typeof p.gate_report_ref === "string" ? { gate_report_ref: p.gate_report_ref } : {}),
          source_event_ids: Array.isArray(p.source_event_ids) ? p.source_event_ids : [],
        },
        sensitivity: "internal",
      },
    ]);
  }
  return rec;
}
