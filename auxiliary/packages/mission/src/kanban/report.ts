// plain-words mission end report for Agent Chat and the mission's board card.
// docs/v1.4.7/README.md nc2: a mission nothing judged never says "Objective met".
import { clockText, type StepResult, type WatchResult } from "../runner/steps.ts";
import { clip } from "../util/text.ts";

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
  /** Seconds the step took. */
  secs?: number;
  /** The skill that did the step. */
  skill?: string;
  /** The skill saved from this step (worked out live, confirmed). */
  learned?: string;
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
  /** Which run this report is (2 and up for a rerun; absent for the first). */
  run?: number;
  /** Seconds all timed steps took together. */
  secs?: number;
  /** A rerun's one plain line on what improved since the last run. */
  improved?: string;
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
  /** The run number of a rerun (2 and up). */
  run?: number;
  /** The last run's report, to say what improved. */
  previous?: Pick<MissionReport, "steps" | "secs">;
}

export function clockOfSecs(sec: number): string {
  return clockText(sec);
}

const byASkill = (steps: ReportStep[]): number => steps.filter((s) => s.way === "skill" && s.confirmed && !s.skipped).length;
const timed = (steps: ReportStep[]): number => steps.reduce((n, s) => n + (typeof s.secs === "number" ? s.secs : 0), 0);

/** One plain line on what improved since the last run: steps done by a skill, the time taken, the skills saved. */
function improvedLine(prev: Pick<MissionReport, "steps" | "secs">, steps: ReportStep[], secs: number | undefined): string {
  const parts: string[] = [`${byASkill(steps)} of ${steps.length} steps ran by a skill (before: ${byASkill(prev.steps)} of ${prev.steps.length}).`];
  if (secs !== undefined && prev.secs !== undefined && secs > 0 && prev.secs > 0) {
    const d = prev.secs - secs;
    parts.push(
      d === 0
        ? `It took ${clockText(secs)}, the same as the ${clockText(prev.secs)} before.`
        : d > 0
          ? `It took ${clockText(secs)}, which is ${clockText(d)} faster than the ${clockText(prev.secs)} before.`
          : `It took ${clockText(secs)}, which is ${clockText(-d)} slower than the ${clockText(prev.secs)} before.`,
    );
  }
  const learned = steps.flatMap((s) => (s.learned ? [s.learned] : []));
  if (learned.length > 0) parts.push(`${learned.length} new skill${learned.length === 1 ? "" : "s"} saved: ${learned.join("; ")}.`);
  return `Since the last run: ${parts.join(" ")}`;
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
    ...(typeof r.secs === "number" ? { secs: r.secs } : {}),
    ...(r.skill ? { skill: r.skill } : {}),
    ...(r.learned ? { learned: r.learned } : {}),
    ...(targets.length > 0 ? { targets } : {}),
    ...(pictures.length > 0 ? { pictures } : {}),
  };
}

/** Each step of a run that was not fully checked, in the owner's words. */
export function openSteps(results: StepResult[]): string[] {
  return results.flatMap((r) => {
    const how = r.skipped ? "was skipped" : !r.confirmed ? "was not confirmed" : r.doubt ? "was not fully checked" : "";
    return how ? [`step ${r.step} (${clip(r.instruction, 80)}) ${how}`] : [];
  });
}

/**
 * The verdict of a mission that ended done by itself with no goals: nothing judged the result, so it never says "met".
 * `open` names each card or step that was not fully checked.
 */
export function unjudgedVerdict(open: string[]): string {
  return open.length === 0
    ? "Finished, but not checked: the mission had no goals."
    : `Finished, but not fully checked: ${clip(open.join("; "), 400)}. The mission had no goals.`;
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

  const secsAll = timed(steps);
  const secs = secsAll > 0 ? secsAll : undefined;
  const run = input.run && input.run > 1 ? input.run : undefined;
  const improved = run && input.previous ? improvedLine(input.previous, steps, secs) : undefined;
  const lines: string[] = [
    `Mission report (${input.state}${run ? `, run ${run}` : ""}): ${input.verdict}`,
    `Objective: ${input.objective || "None"}`,
    `Result: ${input.verdict}`,
  ];
  if (steps.length > 0) {
    lines.push("Steps:");
    for (const s of steps) {
      const status = s.skipped ? "skipped" : s.confirmed ? "confirmed" : "not confirmed";
      const ev = s.evidence ? ` (${s.evidence})` : "";
      lines.push(`${s.step}. ${s.instruction} — way: ${s.way}, ${status}${ev}`);
      if (s.learned) lines.push(`   Saved as a skill: ${s.learned}`);
      if (s.targets && s.targets.length > 0) {
        const ts = s.targets.map((t) => `${t.target} (${t.from} to ${t.to}): ${t.summary}`).join("; ");
        lines.push(`   Targets followed: ${ts}`);
      }
    }
  }
  if (improved) lines.push(improved);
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
    ...(run ? { run } : {}),
    ...(secs !== undefined ? { secs } : {}),
    ...(improved ? { improved } : {}),
  };
}
