// SOP skills: frontmatter parser and act matcher for Supervisor mode.
// Implements specs/012-trust-modes/spec.md (Design decision 4, Scenario 4)
// and specs/012-trust-modes/tasks.md ("SOP skill").
// All matching is data-driven: no app, origin, or label appears in code.

import { matchOrigin } from "./driver.ts";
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

const ALLOWED_ENTRY_KEYS = new Set(["app_origins", "kinds", "labels", "irreversible"]);

function parseStringList(raw: unknown, field: string, index: number): string[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error(`sop_allow[${index}].${field} must be a non-empty list of strings`);
  }
  const out: string[] = [];
  for (let j = 0; j < raw.length; j++) {
    const item = raw[j];
    if (typeof item !== "string" || item.trim() === "") {
      throw new Error(`sop_allow[${index}].${field}[${j}] must be a non-empty string`);
    }
    out.push(item.trim());
  }
  return out;
}

function parseEntry(raw: unknown, index: number): SopEntry {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error(`sop_allow[${index}] must be a map`);
  }
  const map = raw as Record<string, unknown>;
  for (const key of Object.keys(map)) {
    if (!ALLOWED_ENTRY_KEYS.has(key)) {
      throw new Error(`sop_allow[${index}] has unknown key ${JSON.stringify(key)}`);
    }
  }

  const kinds = parseStringList(map["kinds"], "kinds", index);
  const entry: SopEntry = { kinds };

  if (map["app_origins"] !== undefined) {
    entry.app_origins = parseStringList(map["app_origins"], "app_origins", index);
  }
  if (map["labels"] !== undefined) {
    entry.labels = parseStringList(map["labels"], "labels", index);
  }
  if (map["irreversible"] !== undefined) {
    entry.irreversible = parseStringList(map["irreversible"], "irreversible", index);
  }

  return entry;
}

/**
 * Parses `sop_allow` from a skill's frontmatter.
 * Returns null when the skill has no `sop_allow` key; throws with a reason on a malformed entry.
 */
export function parseSopSkill(skill: Skill): SopSkill | null {
  const fm = skill.frontmatter;
  if (!fm || fm["sop_allow"] === undefined) {
    return null;
  }

  const rawAllow = fm["sop_allow"];
  if (!Array.isArray(rawAllow)) {
    throw new Error("sop_allow must be a list of entries");
  }

  const allow = rawAllow.map((entry, index) => parseEntry(entry, index));
  return {
    name: skill.name,
    description: skill.description,
    version: skill.version ?? "",
    allow,
  };
}

function globToRegex(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[\\s\\S]*");
  return new RegExp(`^${escaped}$`, "i");
}

function matchLabel(patterns: string[], label: string | undefined): boolean {
  if (label === undefined || label === "") {
    return false;
  }
  return patterns.some((p) => globToRegex(p).test(label));
}

function entryMatchesAct(entry: SopEntry, act: SopAct): boolean {
  if (!entry.kinds.includes(act.kind)) {
    return false;
  }
  if (entry.app_origins !== undefined) {
    if (!entry.app_origins.some((originPattern) => matchOrigin(originPattern, act.origin))) {
      return false;
    }
  }
  if (entry.labels !== undefined) {
    if (!matchLabel(entry.labels, act.label)) {
      return false;
    }
  }
  if (act.irreversible) {
    if (!entry.irreversible || !entry.irreversible.includes(act.irreversible_class)) {
      return false;
    }
  }
  return true;
}

/** Returns the first SOP entry that covers the act, or `{ hit: false }`. */
export function sopMatch(sops: Array<{ name: string; allow: SopEntry[] }>, act: SopAct): SopMatch {
  for (const sop of sops) {
    for (const entry of sop.allow) {
      if (entryMatchesAct(entry, act)) {
        return { hit: true, sop: sop.name, entry };
      }
    }
  }
  return { hit: false };
}
