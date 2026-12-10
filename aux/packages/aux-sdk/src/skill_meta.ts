// SKILL.md front matter as Kheira reads it (v1.1.0 card C3, docs/78-v110-design.md section 1 M5 "Format"). Moved here from
// skills/src/spec.ts by v1.1.0 R1 so @trellis/tools (run_skill.ts) can import it by package name without a tools -> skills
// cycle; skills/src/spec.ts re-exports these, so every importer of @trellis/skills is unchanged. One source: never copy it.

import type { YamlValue } from "./yaml.ts";

export type FrontMatter = { [k: string]: YamlValue };

/**
 * Kheira's top-level keys that move under `metadata` (design M5 list, plus app_name and app_kind, which learned, explore and
 * app-driver skills also write at the top). `stale` is not here: it leaves the file for the state sidecar (card C5).
 */
export const KHEIRA_KEYS: readonly string[] = ["learned", "pinned", "version", "explore_method", "spoken_name", "read_ops", "platforms", "app_origins", "app_name", "app_kind"];

/** True when a YAML value is a map (not a list, not a scalar, not null). */
export function isYamlMap(v: YamlValue | undefined): v is FrontMatter {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

/**
 * The front matter as Kheira reads it: each Kheira key found under `metadata` is also set at the top, over a top-level key of
 * the same name (metadata wins). `metadata` itself and every other key stay as written. Returns `fm` itself when nothing moves.
 */
export function liftMetadata(fm: FrontMatter): FrontMatter {
  const meta = fm["metadata"];
  if (!isYamlMap(meta)) return fm;
  let out: FrontMatter | null = null;
  for (const k of KHEIRA_KEYS) {
    if (!Object.hasOwn(meta, k)) continue;
    out ??= { ...fm };
    out[k] = meta[k]!;
  }
  return out ?? fm;
}
