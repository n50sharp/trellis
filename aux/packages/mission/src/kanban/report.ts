// R112f (Kheira v1.0.4; CHANGELOG R112): plain-words mission end report for Agent Chat and the mission's board card.
import { clockText, type StepResult, type WatchResult } from "../runner/steps.ts";

export interface ReportPicture {
  label: string;
  at_s: number;
  why: "start" | "change" | "end";
  ref: string;
}

export interface ReportTarget {
  target: string;
  from_s: number;
  to_s: number;
  from: string;
  to: string;
  summary: string;
}

export interface ReportStep {
  step: number;
  instruction: string;
  way: string;
  confirmed: boolean;
  skipped?: boolean;
  evidence: string;
  targets?: ReportTarget[];
  pictures?: ReportPicture[];
}

export interface MissionReport {
  mission_id: string;
  state: "done" | "failed" | "stopped";
  objective: string;
  met: boolean;
  verdict: string;
  steps: ReportStep[];
  pictures: ReportPicture[];
  text: string;
  at: string;
}

export interface BuildReportInput {
  mission_id: string;
  state: "done" | "failed" | "stopped";
  objective: string;
  met: boolean;
  verdict: string;
  stepResults?: StepResult[];
  fallbackSteps?: Array<{ title: string; state: string; detail?: string }>;
  at?: string;
}

function picLabel(why: "start" | "change" | "end", at_s: number): string {
  const head = why === "start" ? "Start" : why === "end" ? "End" : "Change";
  return `${head} (${clockText(at_s)})`;
}

function watchTargetsOf(w: WatchResult): ReportTarget[] {
  if (Array.isArray(w.targets) && w.targets.length > 0) {
    return w.targets.map((t) => ({
      target: t.target,
      from_s: t.from_s,
      to_s: t.to_s,
      from: clockText(t.from_s),
      to: clockText(t.to_s),
      summary: t.summary,
    }));
  }
  if (w.target) {
    return [{ target: w.target, from_s: 0, to_s: 0, from: "0:00", to: "0:00", summary: "followed" }];
  }
  return [];
}

function stepFromResult(r: StepResult): ReportStep {
  const pictures: ReportPicture[] = (r.watch?.pictures ?? []).map((p) => ({
    label: picLabel(p.why, p.at_s),
    at_s: p.at_s,
    why: p.why,
    ref: p.ref,
  }));
  const targets = r.watch ? watchTargetsOf(r.watch) : [];
  return {
    step: r.step,
    instruction: r.instruction,
    way: r.way,
    confirmed: r.confirmed,
    ...(r.skipped ? { skipped: true } : {}),
    evidence: r.evidence,
    ...(targets.length > 0 ? { targets } : {}),
    ...(pictures.length > 0 ? { pictures } : {}),
  };
}

/** Builds one plain-words report for Agent Chat and the mission's board card. */
export function buildMissionReport(input: BuildReportInput): MissionReport {
  const at = input.at ?? new Date().toISOString();
  const steps: ReportStep[] =
    input.stepResults && input.stepResults.length > 0
      ? input.stepResults.map(stepFromResult)
      : (input.fallbackSteps ?? []).map((s, i) => ({
          step: i + 1,
          instruction: s.title,
          way: "agent",
          confirmed: s.state === "done" || s.state === "accepted",
          evidence: s.detail ?? s.state,
        }));

  const pictures: ReportPicture[] = [];
  for (const s of steps) {
    if (s.pictures) pictures.push(...s.pictures);
  }

  const lines: string[] = [
    `Mission report (${input.state}): ${input.verdict}`,
    `Objective: ${input.objective || "None"}`,
    `Result: ${input.verdict}`,
  ];
  if (steps.length > 0) {
    lines.push("Steps:");
    for (const s of steps) {
      const status = s.skipped ? "skipped" : s.confirmed ? "confirmed" : "not confirmed";
      const ev = s.evidence ? ` (${s.evidence})` : "";
      lines.push(`${s.step}. ${s.instruction} — way: ${s.way}, ${status}${ev}`);
      if (s.targets && s.targets.length > 0) {
        const ts = s.targets.map((t) => `${t.target} (${t.from} to ${t.to}): ${t.summary}`).join("; ");
        lines.push(`   Targets followed: ${ts}`);
      }
    }
  }
  if (pictures.length > 0) {
    lines.push("Pictures:");
    for (const p of pictures) {
      lines.push(`- ${p.label}: ${p.ref}`);
    }
  }

  return {
    mission_id: input.mission_id,
    state: input.state,
    objective: input.objective,
    met: input.met,
    verdict: input.verdict,
    steps,
    pictures,
    text: lines.join("\n"),
    at,
  };
}
