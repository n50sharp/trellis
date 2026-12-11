// v1.1.2 M11 workflow skills (research/v1.1-memory-skills/06-v1.1.2-design.md decisions 3, 4 and 6; CHANGELOG R185 plan M11).
// The daily `workflow` job (memory/src/projection.ts DAILY_KINDS, handed out after `sleep`):
// - Reviews existing `candidate` workflow skills: `skill.health` counts `skill_run` events (`decideWorkflowCandidate` in
//   skills/src/health_review.ts). 2 ok runs -> kept (`keepCandidate`, removes `candidate: true` from SKILL.md so `(new)`
//   drops from the skill index); 2 failed runs first -> retired via `skill.in_use` + `memory.owner_change` (`skill:<name> retire`)
//   only when idle, and listed in Changes made in the background. A kept (`active`) skill is never retired by this rule.
// - Turns two ok runs with the same steps (job.input.runs) into ONE draft text skill:
//   1. input: bg.next hands the job job.input.runs (aux-node background.ts, from memory projection.ts workflowCandidates): the
//      step fingerprints (tool names + normalised key args, projection.ts workflowStep) whose SECOND ok run came since the
//      workflow job before. No input -> nothing to do, no model call.
//   2. read: both runs by turn id (jobs.ts readTurn, history.turn through aux-node, each from its own agent). A run that reads
//      back not ok, the background agent's own run, or a secret turn (K2) is never sent to a model.
//   3. ask: ONE curation-lane call (save_check.ts laneAsk) with both runs: the owner's request, the tool steps with their
//      arguments (masked, aux-sdk redact), the final answer. The answer is JSON: a skill name, a one-line description, when to
//      use it and the steps in plain words, or {"skill": null}; anything else changes nothing (a warning).
//   4. check, then write: the draft SKILL.md (Agent Skills format: name + description front matter, Kheira keys under
//      metadata) goes through the T1 gate (skills/src/gate.ts runT1Gate: name, front matter, size, forbidden patterns,
//      injection scan). Only a pass writes it, with skill_manage create inside withWriteOrigin('workflow') (created_by
//      workflow, skills/src/provenance.ts), and its usage record starts in the state `candidate` (skills/src/usage.ts).
// bg.stop stops at once: nothing is read or asked after the stop, and an answer that arrives after it is dropped unwritten.
// A second try of the job makes no second call for a fingerprint whose skill is already there (metadata workflow_fingerprint).
// Sources:
// - Kheira background/jobs/lessons.ts (the one-call job shape: Stopped, laneAsk, the strict JSON parse with a fence strip,
//   onCount for tests), jobs.ts readTurn / outcomeOf / digestFromEvents / OWNER_CHANGE_METHOD, skills/src/gate.ts runT1Gate,
//   skills/src/provenance.ts withWriteOrigin (Hermes tools/skill_provenance.py, MIT), skills/src/health_review.ts.
// - Agent Skills format (C3: name + description, Kheira keys under `metadata`), as aux-sdk skill_meta.ts reads it.
// - Hermes Agent v1.0 (MIT) agent/tool_guardrails.py ToolCallSignature (name + canonical args) -> the step fingerprint, in
//   memory/src/projection.ts workflowStep (one copy; this file only reads it from the job input).
// R189: helpers have no token or money cap. Watch out: core's gate.run is an aux-only call (core api.go PermAux), so the
// background agent runs the T1 checks with a local gate port (lint defaults: SKILL_NAME_RE, 64 KB, scan); see localGatePort.
import fsp from "node:fs/promises";
import path from "node:path";
import type { LedgerEvent } from "@trellis/aux-sdk";
import { isCandidateSkill, keepCandidate, runT1Gate, setState, SKILL_FILE, SKILL_NAME_RE, usageFile, usageSettled, type CoreGatePort, type GateResult, type Skill } from "@trellis/skills";
import { redactSensitiveText } from "../../../../aux-sdk/src/redact.ts";
import { decideWorkflowCandidate } from "../../../../skills/src/health_review.ts";
import { withWriteOrigin } from "../../../../skills/src/provenance.ts";
import { digestFromEvents, outcomeOf, OWNER_CHANGE_METHOD, readTurn, type JobCtx, type JobEnv, type JobResult, type JobRunner, type OwnerChangeAnswer } from "../jobs.ts";
import { laneAsk, type SaveCheckAsk } from "../save_check.ts";

export const WORKFLOW_JOB = "workflow";
export const WORKFLOW_CREATED_BY = "workflow";
/** A draft has at least this many steps and at most this many (a skill, not a transcript). */
export const WORKFLOW_MIN_DRAFT_STEPS = 2;
export const WORKFLOW_MAX_DRAFT_STEPS = 20;
const DESCRIPTION_MAX = 200;
const STEP_MAX = 300;

export const WORKFLOW_SYSTEM =
  "You help an assistant turn a task it did twice, with the same steps, into a short how-to skill for next time. " +
  "Answer with one JSON object only, no other text.";

/** One candidate as bg.next hands it out (memory/src/projection.ts WorkflowCandidate). */
export interface WorkflowRun {
  fingerprint: string;
  steps: string[];
  first: { turn_id: string; agent: string };
  second: { turn_id: string; agent: string };
  second_at?: string;
}

/** The draft the model gave, validated. */
export interface WorkflowDraft {
  name: string;
  description: string;
  when: string;
  steps: string[];
}

/** What one job did (tests, MEMEVAL). */
export interface WorkflowCount {
  candidates: number;
  model_calls: number;
  made: number;
  gate_failed: number;
  skipped: number;
  kept: number;
  retired: number;
  waiting: number;
  stopped: boolean;
}

/** One run as the prompt shows it. */
interface RunView {
  request: string;
  steps: Array<{ tool: string; args: string; ok: boolean }>;
  reply: string;
}

const mask = (s: string): string => redactSensitiveText(s).replace(/\s+/g, " ").trim();
const clip = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

function payloadOf(ev: LedgerEvent | undefined): Record<string, unknown> {
  return ev?.payload && typeof ev.payload === "object" && !Array.isArray(ev.payload) ? (ev.payload as Record<string, unknown>) : {};
}

/** The tool steps of a run in order, each with its masked arguments and whether it worked. */
function stepsOf(events: readonly LedgerEvent[]): RunView["steps"] {
  const ok = new Map<string, boolean>();
  for (const e of events) if (e.kind === "tool_result") ok.set(String(payloadOf(e).tool_call_id ?? ""), payloadOf(e).ok !== false);
  return events
    .filter((e) => e.kind === "tool_call")
    .map((e) => {
      const p = payloadOf(e);
      let args = "";
      try {
        args = p.args === undefined ? "" : JSON.stringify(p.args);
      } catch {
        args = "";
      }
      return { tool: typeof p.tool === "string" ? p.tool : "tool", args: clip(mask(args), 200), ok: ok.get(String(p.tool_call_id ?? "")) ?? true };
    });
}

/** The workflow prompt: both runs, what a good skill is, the JSON answer. */
export function workflowPrompt(runs: readonly RunView[]): string {
  const lines = [
    "The assistant did the task below twice and it worked both times, with the same steps. Write a short skill so it can do such a task again.",
    "- name: lowercase words joined by '-', at most 64 characters, saying what the skill does (for example convert-and-send-report).",
    "- description: ONE sentence in plain words: what it does and when to use it.",
    "- when: one short line: the kind of request it is for.",
    `- steps: ${WORKFLOW_MIN_DRAFT_STEPS} to ${WORKFLOW_MAX_DRAFT_STEPS} steps in plain words, in order, each one short sentence naming the tool to use.`,
    "- Make it general: no names of this one file, no one-off values, ids, dates or quoted owner words; say 'the report file', not its path.",
    "- Never put secrets, passwords or tokens in a skill.",
    '- If the two runs do not show a task worth a skill, answer {"skill": null}.',
    "",
  ];
  runs.forEach((r, i) => {
    lines.push(`Run ${i + 1}:`, `Request: ${clip(mask(r.request), 800) || "(none)"}`, "Steps:");
    r.steps.slice(0, 40).forEach((s, j) => lines.push(`${j + 1}. ${s.tool} ${s.args}${s.ok ? "" : " (failed)"}`));
    lines.push(`Final answer: ${clip(mask(r.reply), 800) || "(none)"}`, "");
  });
  lines.push('Answer only with JSON: {"name": "...", "description": "...", "when": "...", "steps": ["...", "..."]}');
  return lines.join("\n");
}

const oneLine = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  // no YAML or Markdown structure from the model: one line, no quotes or backslashes that would break the front matter
  const t = v.replace(/[\r\n\t]+/g, " ").replace(/["\\`]/g, "'").replace(/\s+/g, " ").trim();
  return t && t.length <= max ? t : null;
};

/**
 * The model's draft, validated (lessons.ts parseLessons' rule: strip a ``` fence, strict JSON). "none" = the model said no
 * skill ({"skill": null}); null = not a usable answer (bad JSON, a name that is not a skill name, too few steps).
 */
export function parseWorkflowSkill(raw: string): WorkflowDraft | "none" | null {
  let text = typeof raw === "string" ? raw.trim() : "";
  if (text.startsWith("```")) {
    const m = /```(?:json)?\s*([\s\S]*?)\s*```/.exec(text);
    if (m) text = m[1]!;
  }
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if ("skill" in o && o.skill === null) return "none";
  const name = typeof o.name === "string" ? o.name.trim() : "";
  if (!SKILL_NAME_RE.test(name)) return null;
  const description = oneLine(o.description, DESCRIPTION_MAX);
  if (!description) return null;
  const when = oneLine(o.when, DESCRIPTION_MAX) ?? description;
  const steps = Array.isArray(o.steps) ? o.steps.map((s) => oneLine(s, STEP_MAX)).filter((s): s is string => s !== null) : [];
  if (steps.length < WORKFLOW_MIN_DRAFT_STEPS) return null;
  return { name, description, when, steps: steps.slice(0, WORKFLOW_MAX_DRAFT_STEPS) };
}

/** The draft as a SKILL.md in the Agent Skills format (name + description; Kheira keys under metadata). */
export function workflowSkillText(d: WorkflowDraft, fingerprint: string): string {
  const title = d.name
    .split("-")
    .filter(Boolean)
    .map((w, i) => (i === 0 ? w[0]!.toUpperCase() + w.slice(1) : w))
    .join(" ");
  return [
    "---",
    `name: ${d.name}`,
    `description: "${d.description}"`,
    "metadata:",
    `  created_by: ${WORKFLOW_CREATED_BY}`,
    `  workflow_fingerprint: "${fingerprint}"`,
    "  candidate: true",
    "---",
    `# ${title}`,
    "",
    `Use when: ${d.when}`,
    "",
    "Made in the background from two runs that worked with the same steps. It is new: it is kept after it helps twice.",
    "",
    "## Steps",
    ...d.steps.map((s, i) => `${i + 1}. ${s}`),
    "",
  ].join("\n");
}

/**
 * The gate port of the background agent: core's gate.run / gate.report are aux-only calls (core api.go PermAux), so the T1
 * checks run here with their defaults (no lint.json from core) and nothing is reported to core.
 */
export function localGatePort(jobId: string): CoreGatePort {
  return {
    gateRun: async () => ({ run_id: `local:${jobId}`, kind: "t1", files: [] }),
    gateReport: async () => ({ ok: true }),
  };
}

/** The fingerprint a skill was made for (metadata.workflow_fingerprint, or lifted to the top of the front matter). */
function fingerprintOf(fm: Record<string, unknown>): string | null {
  const meta = fm.metadata && typeof fm.metadata === "object" && !Array.isArray(fm.metadata) ? (fm.metadata as Record<string, unknown>) : {};
  const v = meta.workflow_fingerprint ?? fm.workflow_fingerprint;
  return typeof v === "string" || typeof v === "number" ? String(v) : null;
}

class Stopped extends Error {}

export interface WorkflowJobOptions {
  /** The curation call (tests: a stub). Default: laneAsk (one curation-lane call). */
  ask?: (env: JobEnv, ctx: JobCtx) => SaveCheckAsk;
  /** The T1 gate's core port (tests: a failing one). Default: localGatePort. */
  gate?: (env: JobEnv, ctx: JobCtx) => CoreGatePort;
  /** What the job did (tests, MEMEVAL). */
  onCount?: (c: WorkflowCount, job: JobCtx["job"]) => void;
}

/** The candidate runs bg.next handed out (job.input.runs), checked. */
function runsOf(ctx: JobCtx): WorkflowRun[] {
  const runs = (ctx.job.input as { runs?: unknown } | undefined)?.runs;
  if (!Array.isArray(runs)) return [];
  const ref = (v: unknown): v is { turn_id: string; agent: string } =>
    !!v && typeof v === "object" && typeof (v as { turn_id?: unknown }).turn_id === "string" && typeof (v as { agent?: unknown }).agent === "string";
  return runs.filter((r): r is WorkflowRun => !!r && typeof r === "object" && typeof (r as WorkflowRun).fingerprint === "string" && ref((r as WorkflowRun).first) && ref((r as WorkflowRun).second));
}

/** Removes `candidate: true` from SKILL.md on promotion so SkillStore cache, mirrors and skillIndex drop `(new)`. */
async function clearCandidateFlag(skills: JobEnv["skills"], s: Skill): Promise<void> {
  try {
    const rawMd = await fsp.readFile(path.join(s.path, SKILL_FILE), "utf8");
    const m = /\r?\n[ \t]+candidate:[ \t]*true(?=[ \t]*\r?\n)/.exec(rawMd);
    if (!m) return;
    const lineStart = rawMd.lastIndexOf("\n", Math.max(0, m.index - 1)) + 1;
    await skills.manage({
      action: "patch",
      name: s.name,
      old_string: rawMd.slice(lineStart, m.index + m[0].length),
      new_string: rawMd.slice(lineStart, m.index),
    });
  } catch {
    // best effort: the usage sidecar already marks the skill active
  }
}

/** The daily workflow job: reviews existing candidates (2 ok -> keep, 2 fails -> retire when idle), then drafts new candidates. */
export async function runWorkflow(env: JobEnv, ctx: JobCtx, o: WorkflowJobOptions = {}): Promise<JobResult> {
  const runs = runsOf(ctx);
  const count: WorkflowCount = { candidates: runs.length, model_calls: 0, made: 0, gate_failed: 0, skipped: 0, kept: 0, retired: 0, waiting: 0, stopped: false };
  const done = (r: JobResult): JobResult => (o.onCount?.(count, ctx.job), r);
  if (ctx.signal.aborted) {
    count.stopped = true;
    return done({ status: "failed", changes: [], error: "stopped" });
  }
  const now = (env.now ?? (() => new Date()))();
  const changes: string[] = [];
  const warnings: string[] = [];
  let waiting = 0;
  let model: SaveCheckAsk | undefined;
  const ask: SaveCheckAsk = (req) => {
    if (ctx.signal.aborted) throw new Stopped("stopped");
    count.model_calls++;
    return (model ??= (o.ask ?? laneAsk)(env, ctx))(req);
  };
  const stopCheck = (): void => {
    if (ctx.signal.aborted) throw new Stopped("stopped");
  };

  /** One run read back; null (with the reason) when it must not be sent to a model. */
  const readRun = async (r: { turn_id: string; agent: string }): Promise<RunView | string> => {
    if (r.agent === "background") return "the background agent's own run";
    stopCheck();
    const turn = await readTurn(env, ctx, r.agent, r.turn_id);
    const outcome = outcomeOf(turn.events);
    if (!outcome || outcome.result !== "done") return `run ${r.turn_id} did not end ok`;
    if (turn.events.some((e) => e.kind === "user_msg" && e.sensitivity === "secret")) return `run ${r.turn_id} is secret`;
    const digest = digestFromEvents(turn.events, outcome);
    return { request: digest.userText || outcome.goal, steps: stepsOf(turn.events), reply: digest.assistantText };
  };

  let failure: string | undefined;
  try {
    // M11 decision 4: evaluate existing candidate skills before drafting new ones
    const listed = await env.skills.list();
    const usage = await env.skills.usage();
    for (const s of listed) {
      stopCheck();
      const u = usage[s.name];
      const isCand = u !== undefined ? u.state === "candidate" : isCandidateSkill(s);
      if (!isCand) continue;
      const healthRes = await env.bus
        .request<{ health?: { state?: string; good_runs?: number; bad_runs?: number } }>("skill.health", { action: "status", skill: s.name })
        .catch(() => undefined);
      ctx.touch();
      stopCheck();
      const decision = decideWorkflowCandidate({
        state: "candidate",
        good_runs: Number(healthRes?.health?.good_runs ?? 0),
        bad_runs: Number(healthRes?.health?.bad_runs ?? 0),
        ...(typeof healthRes?.health?.state === "string" ? { health_state: healthRes.health.state } : {}),
      });
      if (decision.action === "keep") {
        await keepCandidate(usageFile(env.skills.rootOf(s)), s.name, now);
        await clearCandidateFlag(env.skills, s);
        count.kept++;
        changes.push(clip(`kept workflow skill ${s.name} after ${decision.ok} ok runs`, 200));
      } else if (decision.action === "retire") {
        const inUse = await env.bus.request<{ in_use?: boolean }>("skill.in_use", { skill: s.name }).catch(() => ({ in_use: true }));
        ctx.touch();
        stopCheck();
        if (inUse?.in_use !== false) {
          waiting++;
          count.waiting++;
          continue;
        }
        let r: OwnerChangeAnswer | undefined;
        try {
          r = await env.bus.request<OwnerChangeAnswer>(OWNER_CHANGE_METHOD, { ref: `skill:${s.name} retire`, job_id: ctx.job.job_id });
          ctx.touch();
        } catch (err) {
          stopCheck();
          warnings.push(`workflow ${s.name}: could not retire (${err instanceof Error ? err.message : String(err)})`);
          continue;
        }
        stopCheck();
        if (r?.status === "applied") {
          await setState(usageFile(env.skills.rootOf(s)), s.name, "archived", now);
          count.retired++;
          changes.push(clip(r.line ?? `retired workflow skill ${s.name} after ${decision.failed} failed runs`, 200));
        } else if (r?.status === "waiting") {
          waiting++;
          count.waiting++;
        } else if (r?.status === "skipped") {
          await setState(usageFile(env.skills.rootOf(s)), s.name, "archived", now);
        } else if (r?.status === "needs_attention") {
          changes.push(clip(r.line ?? `workflow skill ${s.name} needs attention`, 200));
        } else {
          warnings.push(`workflow ${s.name}: could not retire (${r?.status ?? "no owner_change answer"})`);
        }
      }
    }

    for (const c of runs) {
      stopCheck();
      // a second try of the job: the skill of this fingerprint is there already (no second call)
      if ((await env.skills.list()).some((s) => fingerprintOf(s.frontmatter) === c.fingerprint)) {
        count.skipped++;
        continue;
      }
      const views: RunView[] = [];
      let why: string | undefined;
      for (const r of [c.first, c.second]) {
        const v = await readRun(r);
        if (typeof v === "string") {
          why = v;
          break;
        }
        views.push(v);
      }
      if (why) {
        count.skipped++;
        warnings.push(`workflow ${c.fingerprint}: ${why}, no skill`);
        continue;
      }
      stopCheck();
      const raw = await ask({ system: WORKFLOW_SYSTEM, prompt: workflowPrompt(views), signal: ctx.signal });
      stopCheck(); // an answer after bg.stop is dropped
      const draft = parseWorkflowSkill(raw);
      if (draft === null) {
        warnings.push(`workflow ${c.fingerprint}: the model gave no usable skill, nothing changed`);
        continue;
      }
      if (draft === "none") continue;
      if ((await env.skills.list()).some((s) => s.name === draft.name)) {
        warnings.push(`workflow ${c.fingerprint}: a skill named ${draft.name} is there already, nothing changed`);
        continue;
      }
      const content = workflowSkillText(draft, c.fingerprint);
      const gate: GateResult = await runT1Gate({
        core: (o.gate ?? ((_e, cx) => localGatePort(cx.job.job_id)))(env, ctx),
        candidate: { kind: "skill", name: draft.name, files: [{ path: "SKILL.md", content }] },
      });
      ctx.touch();
      if (gate.result !== "pass") {
        count.gate_failed++;
        const failed = gate.checks.filter((k) => !k.ok).map((k) => k.name);
        warnings.push(`workflow skill ${draft.name} did not pass the check (${failed.join(", ") || "gate"}), nothing written`);
        continue;
      }
      stopCheck();
      const res = await withWriteOrigin(WORKFLOW_CREATED_BY, () => env.skills.manage({ action: "create", name: draft.name, content }));
      ctx.touch();
      // the create hook stamps created_by workflow (state candidate) without awaiting it; wait for it and make sure of the state
      await usageSettled();
      await setState(usageFile(path.dirname(res.path)), res.skill, "candidate", now);
      count.made++;
      changes.push(clip(`new workflow skill ${res.skill} (candidate) from 2 ok runs: ${clip(mask(draft.description), 90)}`, 200));
    }
  } catch (e) {
    if (e instanceof Stopped || ctx.signal.aborted) count.stopped = true;
    else failure = `${e instanceof Error ? e.message : String(e)}: tried again later`;
  }
  const note = warnings.length ? warnings.join("; ").slice(0, 300) : undefined;
  if (failure) return done({ status: "failed", changes, error: failure.slice(0, 300) });
  if (count.stopped) return done({ status: "failed", changes, error: "stopped" });
  if (waiting > 0) return done({ status: "failed", changes, error: `${waiting} skill(s) in use: tried again later` });
  return done({ status: "done", changes, ...(note ? { error: note } : {}) });
}

export function makeWorkflowJob(o: WorkflowJobOptions = {}): JobRunner {
  return (env, ctx) => runWorkflow(env, ctx, o);
}

/**
 * The default `workflow` job (registered in jobs.ts JOB_RUNNERS). A function declaration on purpose: jobs.ts and this file
 * import each other, and a declaration is ready before either module's body runs (lessons.ts runLessonJob, same reason).
 */
export function runWorkflowJob(env: JobEnv, ctx: JobCtx): Promise<JobResult> {
  return runWorkflow(env, ctx);
}
