// @trellis/skills: SKILL.md loader and skill index, skill tools (skills_list, skill_view, skill_manage),
// `/skill-name`, curated notes (MEMORY.md, USER.md) and the injection scanner.
// Specification: docs/spec/03-architecture.md A6; docs/spec/01-prd.md E02-S01, E02-S02, E02-S03, E10-S06 (scan);
// docs/spec/05-design.md `skill_write`, `memory_write`, section 6.1 `ToolSpec`; card T032 in
// specs/004-m1-agent-remembers/tasks.md. A library: T033 (aux) and T034 (agent runtime) wire it in.

import { SkillStore, skillTools, type SkillsOptions } from "./skills.ts";
import { Notes, type NotesOptions } from "./notes.ts";
import type { ToolSpec } from "@trellis/tools";

export const PACKAGE = "@trellis/skills";

export * from "./loader.ts";
export * from "./skills.ts";
export * from "./notes.ts";
export * from "./usage.ts";
export * from "./learned.ts";
export * from "./curator.ts";
export * from "./scan.ts";
export { parseYaml, splitFrontmatter, YamlError, type YamlValue } from "./yaml.ts";
export type { AppendEvent, AppendFn } from "./common.ts";

/** Everything the agent registers for one agent home: the store, the notes and their tool specs. */
export function createAgentFiles(opts: SkillsOptions & Pick<NotesOptions, "budgets" | "sourceEventIds">): {
  skills: SkillStore;
  notes: Notes;
  tools: ToolSpec[];
} {
  const skills = new SkillStore(opts);
  const notes = new Notes(opts);
  return { skills, notes, tools: [...skillTools(skills), notes.tool()] };
}

// spec 011 stubs (T136, T138, T141, T147)
export * from "./risk.ts";
export * from "./gate.ts";
export * from "./driver.ts";
export * from "./adopt.ts";
export * from "./sop.ts";
