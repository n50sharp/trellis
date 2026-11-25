// change_propose for agent turns (spec 011 design decisions 3 and 6, scenario 4; e2e009 scenario 6 change half).
// The agent writes a skill with skill_manage, then calls change_propose: this tool reads the candidate's files from the
// agent's own skills directory and sends them over the agent bus as `change.propose`; aux-node runs the gate, records
// change_proposed and sends change.propose to the overlord (gate.run, gate.report and fleet.send are aux-only calls).
import { promises as fs } from "node:fs";
import path from "node:path";
import { obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { ToolError, type ToolSpec } from "@trellis/tools";
import { busCall, type BusCaller } from "./bus-tools.ts";

export const CHANGES_TOOLSET = "changes";

const MAX_FILES = 20;

/** Every file of one skill as `skills/<name>/<rel>` (the path form the T1 risk table classifies). */
export async function readSkillFiles(skillsDir: string, name: string): Promise<{ path: string; content: string }[]> {
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(name)) throw new ToolError("E_BAD_REQUEST", `bad skill name ${name}`);
  const root = path.join(skillsDir, name);
  const out: { path: string; content: string }[] = [];
  const walk = async (dir: string): Promise<void> => {
    for (const ent of await fs.readdir(dir, { withFileTypes: true })) {
      if (out.length >= MAX_FILES) return;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) await walk(full);
      else if (ent.isFile()) out.push({ path: path.posix.join("skills", name, path.relative(root, full).split(path.sep).join("/")), content: await fs.readFile(full, "utf8") });
    }
  };
  try {
    await walk(root);
  } catch {
    return [];
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

export function changeProposeTool(d: { bus: BusCaller; skillsDir: () => string; timeoutMs?: number }): ToolSpec<{
  kind: "skill" | "prompt" | "config";
  name: string;
  rationale: string;
  need?: string;
}> {
  return {
    name: "change_propose",
    toolset: CHANGES_TOOLSET,
    description:
      "Propose a change you already wrote (for example a skill saved with skill_manage) to the mission owner. Runs the gate checks, then submits the diff, your rationale and the events that led to it.",
    schema: obj({
      kind: oneOf(["skill", "prompt", "config"]),
      name: str({ minLength: 1, maxLength: 128, description: "Name of the candidate" }),
      rationale: str({ maxLength: 4000, description: "Why this change helps" }),
      need: opt(str({ maxLength: 1000, description: "The need it answers" })),
    }),
    available: () => true,
    policy: () => null,
    timeoutMs: 120_000,
    maxResultBytes: 16_000,
    parallelSafe: false,
    replay: "unsafe",
    async run(a) {
      if (a.kind !== "skill") throw new ToolError("E_UNAVAILABLE", `change_propose supports skills only here (got ${a.kind})`);
      const files = await readSkillFiles(d.skillsDir(), a.name);
      if (files.length === 0) throw new ToolError("E_NOT_FOUND", `no files found for skill ${a.name}; write it first with skill_manage`);
      let r: { ok?: boolean; proposal_id?: string; reason?: string; gate?: { checks?: { name: string; ok: boolean; detail: string }[] } };
      try {
        r = await busCall(d.bus, "change.propose", { kind: a.kind, name: a.name, rationale: a.rationale, ...(a.need ? { need: a.need } : {}), files }, d.timeoutMs ?? 110_000);
      } catch (e) {
        const code = (e as { code?: unknown })?.code;
        throw new ToolError(typeof code === "string" && /^E_[A-Z_]+$/.test(code) ? code : "E_UNAVAILABLE", `change.propose failed: ${e instanceof Error ? e.message : String(e)}`);
      }
      const checks = (r.gate?.checks ?? []).map((k) => `${k.ok ? "ok" : "FAIL"} ${k.name}: ${k.detail}`).join("\n");
      if (!r.ok) return { text: `Not submitted: ${r.reason ?? "refused"}\n${checks}`.trim(), details: { ok: false } };
      return { text: `Submitted change ${r.proposal_id} (skill ${a.name}). Gate passed:\n${checks}`.trim(), details: { ok: true, proposal_id: r.proposal_id } };
    },
  };
}
