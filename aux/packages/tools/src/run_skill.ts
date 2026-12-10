// run_skill (D41, v0.11.0): one tool call runs a skill the owner taught by watching ("show cloud layer") in a pane, instead of
// reading the skill and replaying its steps one by one with pane_act. The call goes through pane.act (request kind
// run_skill), so the node's pane controller does the work: each step finds its target again by role and name in a fresh
// look at the page, and every step passes the same trust mode, approvals, domain checks and ledger as a pane_act step.
// Offered only while this agent can see at least one learned skill (frontmatter `learned: true` in the shared skills folder).
// v1.1.0 C3b: `learned` is read in both front-matter forms (top level, or under `metadata` in the Agent Skills form, metadata
// wins) through the C3 reader liftMetadata. v1.1.0 R1: liftMetadata and the YAML parser live in @trellis/aux-sdk and are imported
// by package name (@trellis/skills depends on this package, so tools cannot depend on it; a relative "../../skills/src/..."
// import broke the installed bundle, where each package is copied into another's node_modules).
// v1.1.0 C13 (docs/78-v110-design.md 5.1 'Hooks'): the call passes the turn's id and model (and the mission task) from the ToolContext
// with the pane act, so the node's `skill_run` record of the run says which turn and model ran it (aux-node wire_learn.ts
// decodeSkillCall). They ride the act's name after RUN_META_SEP, the way R112b's inputs do (pane act.ts hands the runner only the name).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { obj, str, opt } from "@earendil-works/pi-schema";
import { ToolError, type ToolContext, type ToolSpec } from "./registry.ts";
import type { PaneActView, PaneStepView, PaneToolHost } from "./pane.ts";
import { liftMetadata, parseYaml, splitFrontmatter } from "@trellis/aux-sdk";

/** Same names as @trellis/skills SHARED_SKILLS_ENV / SHARED_MIRROR_DIR (tools does not depend on the skills package). */
const SHARED_SKILLS_ENV = "TRELLIS_SHARED_SKILLS_DIR";
const SHARED_MIRROR_DIR = "shared-skills";

/** `learned: true` in a SKILL.md, at the top or under metadata (metadata wins), read the way the skills loader reads it. */
function isLearnedText(text: string): boolean {
  const split = splitFrontmatter(text);
  return !!split && liftMetadata(parseYaml(split.yaml))["learned"] === true;
}

/** True when a skills folder this agent reads holds at least one skill the owner taught by watching. */
export function hasLearnedSkills(ctx: Pick<ToolContext, "env" | "home">): boolean {
  const env = ctx.env ?? process.env;
  const home = ctx.home ?? os.homedir();
  const roots = [env[SHARED_SKILLS_ENV], path.join(home, SHARED_MIRROR_DIR), path.join(home, "skills")].filter((r): r is string => typeof r === "string" && r !== "");
  for (const root of new Set(roots)) {
    let names: string[];
    try {
      names = fs.readdirSync(root);
    } catch {
      continue;
    }
    for (const n of names) {
      try {
        if (isLearnedText(fs.readFileSync(path.join(root, n, "SKILL.md"), "utf8"))) return true;
      } catch {
        // not a skill folder, or front matter that is not readable YAML (the skills loader skips it too)
      }
    }
  }
  return false;
}

function stepLine(s: PaneStepView): string {
  const extra = [s.result ? `result ${s.result}` : "", s.approval_state ? `approval ${s.approval_state}` : ""].filter(Boolean).join(", ");
  return `step ${s.step} ${s.kind}: ${s.summary}${extra ? ` (${extra})` : ""}${s.error ? `\nerror ${s.error.code}: ${s.error.message}` : ""}`;
}

/** R112b: delimiter used when forwarding inputs through pane.act's name field. */
const SKILL_INPUTS_SEP = "\u001f";
/** C13: delimiter of the run's meta (after the inputs). JSON.stringify escapes it, so it never appears inside the inputs part. */
export const RUN_META_SEP = "\u001e";

/** C13: who runs the skill, for its run record. Never an input value. */
export interface RunMetaWire {
  agent_id: string;
  turn_id?: string;
  model?: string;
  mission_id?: string;
  task_id?: string;
}

/**
 * C13: the run's meta from the ToolContext: the turn, the turn's model (when the runtime gives it) and the mission task. Undefined
 * without any of them (the fast path runs this tool outside a turn): the name then goes out exactly as before.
 * FOLLOW-UP (C13 review, files this card does not own): ToolContext (registry.ts) has no `model` field and the toolCtx built in
 * agent-runtime/src/loop.ts sets none, so in a live turn `model` is absent until both add it; this read picks it up unchanged then.
 */
export function runMetaOf(ctx: ToolContext): RunMetaWire | undefined {
  const model = (ctx as { model?: unknown }).model;
  const m: RunMetaWire = {
    agent_id: ctx.agentId,
    ...(ctx.turnId ? { turn_id: ctx.turnId } : {}),
    ...(typeof model === "string" && model !== "" ? { model } : {}),
    ...(ctx.mission?.mission_id ? { mission_id: ctx.mission.mission_id } : {}),
    ...(ctx.mission?.task_id ? { task_id: ctx.mission.task_id } : {}),
  };
  return m.turn_id || m.model || m.mission_id ? m : undefined;
}

function cleanInputs(raw: unknown): Record<string, string> | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) throw new ToolError("E_BAD_REQUEST", "inputs must be an object of text values");
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v !== "string") throw new ToolError("E_BAD_REQUEST", `input "${k}" must be text`);
    out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** The run_skill tool, bound to the same host resolver as the pane tools. */
export function runSkillTool(
  need: (ctx: ToolContext) => PaneToolHost,
  err: (e: unknown) => never,
  base: Pick<ToolSpec, "toolset" | "policy" | "parallelSafe">,
): ToolSpec<{ pane_id: string; name: string; inputs?: Record<string, unknown>; intent?: string }> {
  return {
    ...base,
    name: "run_skill",
    description:
      "Run a skill the owner taught by showing it once (for example run_skill \"show cloud layer\", or \"Go to [place]\" with inputs {\"place\": \"Tokyo\"}) in an open pane of that app, in ONE call. Each step finds its target again by role and name, so a moved button still works. Every step follows the same rules as pane_act: Irreversible actions wait for the owner's approval, and a step that types a password or other secret stops with needs_input (do that step by hand, then continue). Give the skill's spoken name, or \"<app>: <name>\" when two apps have the same one. Missing inputs use the skill's recorded example. The result lists each step.",
    schema: obj({ pane_id: str({ minLength: 1, maxLength: 128 }), name: str({ minLength: 1, maxLength: 160 }), inputs: opt(obj({}, { open: true })), intent: opt(str({ maxLength: 120 })) }),
    available: (ctx) => (hasLearnedSkills(ctx) ? true : "no learned skills on this machine yet"),
    timeoutMs: 180_000,
    maxResultBytes: 64_000,
    replay: "unsafe",
    async run(a, ctx, signal) {
      const name = a.name.replace(/\s+/g, " ").trim();
      if (name === "") throw new ToolError("E_BAD_REQUEST", "name the skill to run, for example: show cloud layer");
      const inputs = cleanInputs(a.inputs);
      const meta = runMetaOf(ctx);
      const wireName = `${inputs ? `${name}${SKILL_INPUTS_SEP}${JSON.stringify(inputs)}` : name}${meta ? `${RUN_META_SEP}${JSON.stringify(meta)}` : ""}`;
      // C13: with meta the pane's step line is told the skill in plain words (it would otherwise show the name as sent)
      const intent = a.intent ?? (meta ? `skill: ${name}`.slice(0, 120) : undefined);
      const r: PaneActView = await need(ctx)
        .act(a.pane_id, ctx.agentId, { kind: "run_skill", name: wireName, ...(inputs ? { inputs } : {}) }, { ...(intent ? { intent } : {}), signal })
        .catch(err);
      const lines = [r.summary, ...(r.steps ?? []).map(stepLine), ...(r.error && !(r.steps ?? []).some((s) => s.error?.code === r.error!.code) ? [`error ${r.error.code}: ${r.error.message}`] : [])];
      // D108i: the page after a skill run goes in as what changed since the agent's last read
      if (r.snapshot) lines.push("", ctx.pageViews ? ctx.pageViews.read(a.pane_id, { text: r.snapshot.text, url: r.snapshot.url, title: r.snapshot.title }).text : r.snapshot.text);
      return { text: lines.join("\n"), isError: !r.ok, details: { ok: r.ok, step: r.step, ...(r.error ? { error: r.error } : {}) } };
    },
  };
}
