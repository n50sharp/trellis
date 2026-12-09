// C13 (Kheira v1.1.0 M13b): the one run record of a learned skill. docs/78-v110-design.md 5.1 (payload and 'Hooks'), 5.7 C13 and
// 6.9 'C13': every place a learned skill runs (service.ts replay: owner, agent run_skill, fast path, mission; verify: test, check-up;
// the R122 mission proof; the share arrival test in aux-node wire_learn.ts) writes exactly one `skill_run` through recordRun. The
// in-run cost is building one small object and one append that is never awaited by the run's result.
//
// Reused, not invented:
// - Hermes Agent v1.0 (MIT License, Copyright (c) Nous Research) tools/skill_usage.py bump_use / _mutate_and_emit: one write per
//   use, best effort; a failed write is dropped and never breaks the turn (here: never throws, never awaited, a rejected promise
//   is caught).
// - kheira aux-sdk/src/fingerprint.ts (C12): failureFingerprint, skillHash, pageSig, inputsHash. Never a second copy.
// - kheira aux-sdk/src/redact.ts (K2): the one masking module for the error text (mission/src/learn/redact.ts re-exports it).
// - kheira ReplayResult.page / failed_step (D94) and skilltest.ts's hand-over strip for the error text.

import { randomUUID } from "node:crypto";
import { failureFingerprint, inputsHash, pageSig, skillHash } from "../../../aux-sdk/src/fingerprint.ts";
import { redactSensitiveText } from "../../../aux-sdk/src/redact.ts";
import type { SkillRunPayload, SkillRunResult, SkillRunVia } from "../../../aux-sdk/src/types.ts";
import type { LearnedSkillData, ReplayResult, SkillTest } from "./types.ts";

/** Error text keeps at most this many characters (after masking). */
export const ERROR_TEXT_MAX = 300;

/** What a run gave: the replay (when steps ran), the test judgement (verify, mission proof) and/or an error the run threw. */
export interface RunRes {
  replay?: ReplayResult;
  test?: SkillTest;
  error?: string;
}

/** Who ran the skill and where; every field is optional except via and skill. `write` gets the record (best effort). */
export interface RunCtx {
  via: SkillRunVia;
  skill: string;
  write?: ((p: SkillRunPayload) => unknown) | undefined;
  /** The SKILL.md text, for skill_hash (status lines left out). */
  text?: string | undefined;
  steps_version?: number | undefined;
  app?: SkillRunPayload["app"];
  /** Only when known (an MCP server's serverInfo.version); never guessed. */
  app_version?: string | undefined;
  kheira_version?: string | undefined;
  machine?: string | undefined;
  agent_id?: string | undefined;
  turn_id?: string | undefined;
  model?: string | undefined;
  mission_id?: string | undefined;
  task_id?: string | undefined;
  /** Hashed into inputs_hash and taken out of the error text; the values themselves are never stored. */
  inputs?: Readonly<Record<string, string>> | undefined;
  ms?: number | undefined;
  at?: string | undefined;
  run_id?: string | undefined;
}

/** The replay's own words for the run's result. */
function replayResult(r: ReplayResult): SkillRunResult {
  if (r.status === "done") return r.already_past ? "already_past" : "worked";
  return r.status;
}

/**
 * The run's result. A test judgement wins (a replay that finished but never showed the end state did not work), but a more exact
 * replay word is kept: a hand-over stays needs_agent, a secret step needs_input, an onboarding screen already gone already_past.
 */
export function runResultOf(res: RunRes): SkillRunResult {
  const r = res.replay;
  const t = res.test;
  if (t) {
    if (t.status === "working") return "worked";
    if (t.status === "untested") return r?.already_past ? "already_past" : "untested";
    if (r && r.status !== "done") return replayResult(r);
    return "failed";
  }
  if (r) return replayResult(r);
  return "failed";
}

const handOverTail = (m: string): string => m.replace(/\s*(Goal:|The skill wanted:|The page shows)[\s\S]*$/, "").trim();
const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Input values (3+ characters) out first, then the K2 masking, then the cut. */
function clean(text: string, inputs: Readonly<Record<string, string>> | undefined, max = ERROR_TEXT_MAX): string {
  let t = text;
  for (const v of Object.values(inputs ?? {})) {
    const s = typeof v === "string" ? v.trim() : "";
    if (s.length >= 3) t = t.replace(new RegExp(esc(s), "g"), "[input]");
  }
  return redactSensitiveText(t.replace(/\s+/g, " ").trim()).slice(0, max);
}

/** D94 page list entries are `role "name"`: back to role and name for the page signature. */
function pageElements(page: readonly string[]): Array<{ role: string; name: string }> {
  return page.map((p) => {
    const m = /^(\S+) "([\s\S]*)"$/.exec(p);
    return m ? { role: m[1]!, name: m[2]! } : { role: "", name: p };
  });
}

const norm = (s: string): string => s.replace(/\s+/g, " ").trim().toLowerCase();

/** The `skill_run` payload of one run (pure, microseconds). */
export function skillRunOf(res: RunRes, ctx: RunCtx): SkillRunPayload {
  const result = runResultOf(res);
  const r = res.replay;
  const good = result === "worked";
  const p: SkillRunPayload = {
    run_id: ctx.run_id ?? randomUUID(),
    at: ctx.at ?? new Date().toISOString(),
    skill: ctx.skill,
    skill_kind: "learned",
    via: ctx.via,
    result,
  };
  if (ctx.steps_version !== undefined) p.steps_version = ctx.steps_version;
  if (ctx.text !== undefined) p.skill_hash = skillHash(ctx.text, "learned");
  if (!good) {
    const bad = r?.steps.find((s) => !s.ok);
    const fs = r?.failed_step ?? (bad ? { index: bad.index } : undefined);
    if (fs) p.failed_step = { index: fs.index, ...("text" in fs && typeof fs.text === "string" ? { text: clean(fs.text, ctx.inputs, 160) } : {}) };
    const code = r && r.status !== "done" ? r.status : res.test && res.test.status !== "working" ? res.test.status : res.error !== undefined ? "error" : undefined;
    if (code) p.error_code = code;
    const raw = res.test?.reason ?? (r ? handOverTail(r.message) : undefined) ?? res.error;
    if (raw) p.error_text = clean(raw, ctx.inputs);
  }
  if (r?.page && r.page.length > 0) {
    p.page_sig = pageSig(pageElements(r.page));
    if (!good && r.failed_step) {
      const want = norm(r.failed_step.text);
      p.missing_target = !pageElements(r.page).some((e) => norm(e.name) === want);
    }
  }
  if (ctx.app) p.app = ctx.app;
  if (ctx.app_version) p.app_version = ctx.app_version;
  for (const k of ["kheira_version", "machine", "agent_id", "turn_id", "model", "mission_id", "task_id"] as const) {
    const v = ctx[k];
    if (typeof v === "string" && v !== "") p[k] = v;
  }
  if (ctx.inputs && Object.keys(ctx.inputs).length > 0) p.inputs_hash = inputsHash(ctx.inputs);
  if (ctx.ms !== undefined) p.ms = Math.max(0, Math.round(ctx.ms));
  p.fp = good || result === "untested" || result === "already_past" || result === "needs_input"
    ? ""
    : failureFingerprint({ skill: ctx.skill, error_code: p.error_code ?? null, step_index: p.failed_step?.index ?? null, error_text: p.error_text ?? null });
  return p;
}

/**
 * Hermes bump_use: one record per run, best effort. Builds the payload and hands it to ctx.write without waiting for it; a throw
 * or a rejected promise is dropped. Never throws. Returns the record (undefined only when it could not even be built).
 */
export function recordRun(res: RunRes | ReplayResult | SkillTest, ctx: RunCtx): SkillRunPayload | undefined {
  let p: SkillRunPayload;
  try {
    p = skillRunOf(asRunRes(res), ctx);
  } catch {
    return undefined;
  }
  try {
    const out = ctx.write?.(p);
    if (out && typeof (out as Promise<unknown>).then === "function") (out as Promise<unknown>).then(undefined, () => undefined);
  } catch {
    // a run record never breaks a run
  }
  return p;
}

function asRunRes(res: RunRes | ReplayResult | SkillTest): RunRes {
  if ("steps" in res && "skill" in res && "message" in res) return { replay: res as ReplayResult };
  if ("status" in res && (res.status === "working" || res.status === "not_working" || res.status === "untested")) return { test: res as SkillTest };
  return res as RunRes;
}

/**
 * The app of a run: name and origin, plus the MCP endpoint for a skill whose tool way is MCP. app_version only from that MCP server's
 * own serverInfo.version (`versionOf`); absent otherwise, never guessed.
 */
export function appOf(
  info: { app: { name: string; origin: string } },
  data: Pick<LearnedSkillData, "tool">,
  versionOf?: (origin: string) => string | undefined,
): { app: NonNullable<SkillRunPayload["app"]>; app_version?: string } {
  const mcp = data.tool?.via === "mcp" ? data.tool.endpoint : undefined;
  const app = { name: info.app.name, origin: info.app.origin, ...(mcp ? { mcp_server: mcp } : {}) };
  const v = mcp ? versionOf?.(info.app.origin) : undefined;
  return { app, ...(v ? { app_version: v } : {}) };
}

/** serverInfo.version of an MCP initialize answer (plain JSON or an event stream); undefined when it has none. */
export function mcpServerVersion(text: string): string | undefined {
  const tries = [text, ...text.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5))];
  for (const t of tries) {
    try {
      const j = JSON.parse(t) as { result?: { serverInfo?: { version?: unknown } } };
      const v = j?.result?.serverInfo?.version;
      if (typeof v === "string" && v.trim() !== "") return v.trim().slice(0, 64);
    } catch {
      // not this one
    }
  }
  return undefined;
}
