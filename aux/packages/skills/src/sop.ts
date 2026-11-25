// SOP skills (spec 012 design decision 4, tasks.md "SOP skill"). STUB(T158): bodies come with that card.
import type { Skill } from "./loader.ts";

export interface SopEntry {
  app_origins?: string[];
  kinds: string[];
  labels?: string[];
  irreversible?: string[];
}

/** The act a pane is about to run, as far as SOP matching needs it (same shape as the pane package's ActInfo). */
export interface SopAct {
  kind: string;
  label?: string;
  origin: string;
  irreversible: boolean;
  irreversible_class: string;
}

export interface SopSkill {
  name: string;
  description: string;
  version: string;
  allow: SopEntry[];
}

export type SopMatch = { hit: true; sop: string; entry: SopEntry } | { hit: false };

/** STUB(T158): null when the skill has no `sop_allow`; throws with a reason on a malformed entry. */
export function parseSopSkill(_skill: Skill): SopSkill | null {
  throw new Error("parseSopSkill is not built yet (STUB(T158))");
}

/** STUB(T158): the first SOP entry that covers the act. */
export function sopMatch(_sops: Array<{ name: string; allow: SopEntry[] }>, _act: SopAct): SopMatch {
  throw new Error("sopMatch is not built yet (STUB(T158))");
}
