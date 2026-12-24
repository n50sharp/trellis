// Minion T1 change proposal (spec 011 design decisions 2, 3 and 6; scenarios 3 to 5; PRD E14-S02; architecture 6.4).
// proposeT1Change: classify (must be T1) -> gate (fail blocks submit) -> append change_proposed -> send change.propose.
import { randomUUID } from "node:crypto";
import type { ToolSpec } from "../../../tools/src/registry.ts";

export interface ChangeFile {
  path: string;
  content: string;
}
export interface GateOutcome {
  result: "pass" | "fail";
  checks: { name: string; ok: boolean; detail: string }[];
  candidate_hash: string;
  run_id?: string;
}
export interface ChangeEvent {
  id?: string;
  kind: string;
  payload?: Record<string, unknown>;
}
export interface ChangeDeps {
  classify(input: { paths: string[]; kind?: string }): { tier: string; reason: string };
  runGate(candidate: { kind: "skill" | "prompt" | "config"; name: string; files: ChangeFile[] }): Promise<GateOutcome>;
  send(msg: { kind: string; payload: Record<string, unknown> }): Promise<unknown>;
  append(events: { kind: string; payload: Record<string, unknown>; sensitivity?: string }[]): Promise<unknown>;
  /** Events of the current task turn, oldest first. */
  readEvents(): Promise<ChangeEvent[]>;
  now(): number;
}
export interface ChangeInput {
  kind: "skill" | "prompt" | "config";
  name: string;
  files: ChangeFile[];
  rationale: string;
  mission_id?: string;
  task_id?: string;
  need?: string;
}
export type ChangeResult =
  | { ok: true; proposal_id: string; candidate_hash: string; gate: GateOutcome; diff: string }
  | { ok: false; reason: string; gate?: GateOutcome };

export const MAX_PAYLOAD_BYTES = 64 * 1024;
const MAX_SOURCE_EVENTS = 20;

/** New-file unified diff of every file (a candidate is a full replacement of its files). */
export function buildDiff(files: ChangeFile[]): string {
  return files
    .map((f) => {
      const lines = f.content.split("\n");
      return `--- /dev/null\n+++ b/${f.path}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join("\n")}`;
    })
    .join("\n");
}

export async function proposeT1Change(deps: ChangeDeps, input: ChangeInput): Promise<ChangeResult> {
  const c = deps.classify({ paths: input.files.map((f) => f.path), kind: input.kind });
  if (c.tier !== "T1") return { ok: false, reason: `tier ${c.tier}, not T1: ${c.reason}` };
  if (Buffer.byteLength(JSON.stringify(input.files)) > MAX_PAYLOAD_BYTES) return { ok: false, reason: "too large" };

  const gate = await deps.runGate({ kind: input.kind, name: input.name, files: input.files });
  if (gate.result !== "pass") return { ok: false, reason: "gate failed", gate };

  const events = await deps.readEvents();
  const source_event_ids = events.map((e) => e.id).filter((x): x is string => typeof x === "string").slice(-MAX_SOURCE_EVENTS);
  const write = [...events].reverse().find((e) => e.kind === "skill_write" && e.payload?.skill === input.name);
  const diff = buildDiff(input.files);
  const proposal_id = randomUUID();
  const diff_ref = typeof write?.payload?.diff_ref === "string" ? write.payload.diff_ref : `sha256:${gate.candidate_hash}`;
  const gate_report_ref = gate.run_id ?? gate.candidate_hash;
  const summary = `${input.kind} ${input.name}: ${input.files.length} file(s)`;
  const base = {
    proposal_id,
    tier: "T1",
    ...(input.mission_id ? { mission_id: input.mission_id } : {}),
    ...(input.task_id ? { task_id: input.task_id } : {}),
    rationale: input.rationale,
    source_event_ids,
    gate_report_ref,
    summary,
  };
  await deps.append([
    { kind: "change_proposed", payload: { ...base, hash: gate.candidate_hash, reason: c.reason, diff_ref }, sensitivity: "internal" },
  ]);
  await deps.send({
    kind: "change.propose",
    payload: {
      ...base,
      kind: input.kind,
      name: input.name,
      files: input.files,
      diff,
      candidate_hash: gate.candidate_hash,
      ...(input.need ? { need: input.need } : {}),
    },
  });
  return { ok: true, proposal_id, candidate_hash: gate.candidate_hash, gate, diff };
}

export interface ChangeToolDeps extends ChangeDeps {
  /** The agent's own candidate files, read from its skills directory. */
  readCandidate(kind: string, name: string): Promise<ChangeFile[]>;
  ids?(): { mission_id?: string; task_id?: string };
}

export function changeToolSpec(deps: ChangeToolDeps): ToolSpec<{ kind: "skill" | "prompt" | "config"; name: string; rationale: string; need?: string }> {
  return {
    name: "change_propose",
    description:
      "Propose a change you already wrote (for example a skill saved with skill_manage) to the mission owner. Runs the gate checks, then submits the diff, your rationale and the events that led to it.",
    schema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["skill", "prompt", "config"] },
        name: { type: "string", description: "Name of the candidate" },
        rationale: { type: "string", description: "Why this change helps" },
        need: { type: "string", description: "The need it answers" },
      },
      required: ["kind", "name", "rationale"],
    } as never,
    toolset: "changes",
    available: () => true,
    timeoutMs: 120_000,
    maxResultBytes: 16_000,
    parallelSafe: false,
    replay: "unsafe",
    async run(args) {
      const files = await deps.readCandidate(args.kind, args.name);
      if (files.length === 0) throw Object.assign(new Error(`no files found for ${args.kind} ${args.name}; write it first`), { code: "E_NOT_FOUND" });
      const r = await proposeT1Change(deps, { ...args, files, ...(deps.ids?.() ?? {}) });
      const checks = (g?: GateOutcome) => (g ? g.checks.map((k) => `${k.ok ? "ok" : "FAIL"} ${k.name}: ${k.detail}`).join("\n") : "");
      if (!r.ok) return { text: `Not submitted: ${r.reason}\n${checks(r.gate)}`.trim(), details: { ok: false } };
      return { text: `Submitted change ${r.proposal_id} (${args.kind} ${args.name}). Gate passed:\n${checks(r.gate)}`, details: { ok: true, proposal_id: r.proposal_id } };
    },
  };
}
