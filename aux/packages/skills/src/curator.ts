// B2 (card t_e2ac88e6) item 3: the skills curator (a simple version of Hermes agent/curator.py). Once a day at
// idle it (1) fixes broken front matter, (2) merges exact duplicate skills (same body): the keeper stays, the
// other is archived through skill_manage archive, never deleted. Every change to a skill folder goes through the
// store, so each one is a ledger `skill_write` first.
// v1.1.0 C5 (docs/78-v110-design.md 1 M5 "Life cycle hooks" + "Migration", 2 C5, 6.9 C5): step 3 is the life cycle
// active -> stale -> archived, ported from Hermes Agent (MIT) agent/curator.py apply_automatic_transitions:
//   - unused for N days (default 30) -> stale; unused for M days (default 90) -> archived (skill_manage archive into .archive);
//   - used again -> active; never used and younger than N days -> untouched;
//   - only created_by agent or review is ever archived; pinned, owner, starter, fleet, learn and unknown never are;
//     pinned and exploring methods are never touched at all.
// The state lives in the usage sidecar (usage.ts), so SKILL.md is no longer patched for stale (an old `stale: true` line
// is taken out once). Before the transitions, the migration fills created_by for skills made before C5 (provenance.ts
// inferCreatedBy) and anchors their archive clock at first sight (Hermes first_seen_at), so an old skill is never put
// away the first time the curator sees it. Card C18 calls this from the background agent; here it stays a plain function.
import { createHash } from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import { SKILL_FILE, loadSkills, parseSkillText, type Skill } from "./loader.ts";
import { atomicWrite, stamp } from "./common.ts";
import { recordUse, setState, updateUsage, usageFile, type SkillUse } from "./usage.ts";
import { inferCreatedBy, type CreatedByHints } from "./provenance.ts";
import { splitFrontmatter } from "./yaml.ts";
import type { SkillStore } from "./skills.ts";
import { smallDiff } from "@trellis/tools";

export const STALE_DAYS = 30;
export const ARCHIVE_DAYS = 90;
const DAY_MS = 86_400_000;

export interface CuratorAction {
  /** reactivated: a stale skill used again; restored: an archived skill that is back in the folder; migrated: created_by filled or an old stale line taken out. */
  kind: "stale" | "reactivated" | "archived" | "restored" | "migrated" | "merged" | "fixed" | "skipped";
  skill: string;
  detail: string;
}
export interface CuratorReport {
  ran_at: string;
  actions: CuratorAction[];
}

function normBody(body: string): string {
  return body.replace(/\r\n/g, "\n").replace(/[ \t]+$/gm, "").trim();
}

/** `name` of a broken skill dir: lowercase, letters digits and dashes. */
function nameFromDir(dir: string): string {
  const n = path.basename(dir).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return n.slice(0, 64) || "skill";
}

/** The repaired SKILL.md text for a file whose front matter is missing or lacks `name` / `description`; null when it cannot be repaired. */
export function repairFrontmatterText(text: string, dir: string): string | null {
  const split = splitFrontmatter(text);
  const body = split ? split.body : text;
  const firstLine = body.split(/\r?\n/).map((l) => l.replace(/^#+\s*/, "").trim()).find((l) => l !== "") ?? "";
  const desc = (firstLine || nameFromDir(dir)).slice(0, 160).replace(/"/g, "'");
  if (!split) return `---\nname: ${nameFromDir(dir)}\ndescription: "${desc}"\n---\n${text}`;
  const lines = text.split("\n");
  const hasKey = (k: string) => new RegExp(`^${k}:[ \\t]*\\S`, "m").test(split.yaml);
  const add: string[] = [];
  if (!hasKey("name")) add.push(`name: ${nameFromDir(dir)}`);
  if (!hasKey("description")) add.push(`description: "${desc}"`);
  if (add.length === 0) return null; // the failure is a yaml syntax problem: leave it to a person
  // drop empty `name:` / `description:` lines, then insert after the opening ---
  const kept = lines.filter((l, i) => i === 0 || !/^(name|description):[ \t]*$/.test(l));
  kept.splice(1, 0, ...add);
  return kept.join("\n");
}

export interface CuratorOptions {
  /** N: unused this many days -> stale (default 30). */
  staleDays?: number;
  /** M: unused this many days -> archived, for agent- and review-made skills only (default 90). */
  archiveDays?: number;
  now?: () => Date;
  /** What the migration knows from outside the folder (the ledger's first writes, provenance.ts creatorsFromLedger). */
  hints?: CreatedByHints;
}

/** Names in `<root>/.starter-installed.json` (aux-node installStarterSkills' marker): the starter manifest. */
async function starterNames(roots: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (const r of roots) {
    try {
      const v = JSON.parse(await fsp.readFile(path.join(r, ".starter-installed.json"), "utf8")) as unknown;
      const names = Array.isArray(v) ? v : v && typeof v === "object" ? Object.keys(((v as { skills?: object }).skills ?? {}) as object) : [];
      for (const n of names) if (typeof n === "string") out.add(n);
    } catch {
      // no marker in this folder
    }
  }
  return out;
}

const ms = (iso: string | null | undefined): number | undefined => {
  if (!iso) return undefined;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : undefined;
};

/** Latest real activity (a use or a patch), Hermes latest_activity_at. */
function lastActivity(u: SkillUse | undefined): number | undefined {
  const a = ms(u?.last_used_at);
  const b = ms(u?.last_patched_at);
  return a === undefined ? b : b === undefined ? a : Math.max(a, b);
}

/** Only these are ever archived by the curator (design 1 M5). */
const ARCHIVABLE = new Set(["agent", "review"]);

export async function runCurator(store: SkillStore, opts: CuratorOptions = {}): Promise<CuratorReport> {
  const now = opts.now?.() ?? new Date();
  const actions: CuratorAction[] = [];
  const act = (kind: CuratorAction["kind"], skill: string, detail: string) => actions.push({ kind, skill, detail });

  // 1. broken front matter
  for (const root of store.roots()) {
    for (const bad of (await loadSkills(root)).invalid) {
      const file = path.join(bad.path, SKILL_FILE);
      let text: string;
      try {
        text = await fsp.readFile(file, "utf8");
      } catch {
        continue;
      }
      const fixed = repairFrontmatterText(text, bad.path);
      if (fixed === null) {
        act("skipped", path.basename(bad.path), `cannot repair automatically: ${bad.reason}`);
        continue;
      }
      try {
        parseSkillText(fixed);
        const name = nameFromDir(bad.path);
        await store.commit({ name }, "patch", smallDiff(text, fixed), "0", [], {
          after: async () => {
            await fsp.cp(bad.path, path.join(root, ".backup", `curator-${stamp(now)}`, path.basename(bad.path)), { recursive: true });
            await atomicWrite(file, fixed);
          },
        });
        act("fixed", name, `repaired front matter (${bad.reason})`);
      } catch (e) {
        act("skipped", path.basename(bad.path), `repair failed: ${(e as Error).message}`);
      }
    }
  }

  let skills = await store.list();
  const nowIso = now.toISOString();
  const mtimeOf = async (s: Skill): Promise<number | undefined> => {
    try {
      return (await fsp.stat(path.join(s.path, SKILL_FILE))).mtimeMs;
    } catch {
      return undefined;
    }
  };

  // 2. migration: who made each skill written before C5 (one sidecar write per folder), and the pinned mirror
  const hints: CreatedByHints = { ...opts.hints, starter: new Set([...(opts.hints?.starter ?? []), ...(await starterNames(store.roots()))]) };
  const byRoot = new Map<string, Skill[]>();
  for (const s of skills) byRoot.set(store.rootOf(s), [...(byRoot.get(store.rootOf(s)) ?? []), s]);
  for (const [root, list] of byRoot) {
    const mtimes = new Map<string, number | undefined>();
    for (const s of list) mtimes.set(s.name, await mtimeOf(s));
    const filled: string[] = [];
    await updateUsage(usageFile(root), (u) => {
      let dirty = false;
      for (const s of list) {
        let r = u[s.name];
        if (r?.created_by && r.pinned === s.pinned) continue;
        if (!r) r = { use_count: 0, view_count: 0, patch_count: 0, last_used_at: null, state: "active", pinned: s.pinned, count: 0 };
        if (!r.created_by) {
          r.created_by = inferCreatedBy(s, hints);
          const m = mtimes.get(s.name);
          if (!r.created_at && m !== undefined) r.created_at = new Date(m).toISOString(); // the file's age, not now
          r.first_seen_at = nowIso; // Hermes first_seen_at: the archive clock of an old skill starts now
          filled.push(`${s.name}:${r.created_by}`);
        }
        r.pinned = s.pinned;
        u[s.name] = r;
        dirty = true;
      }
      return dirty;
    });
    // bookkeeping in the sidecar, not a change to any skill: one line for the folder
    if (filled.length) act("migrated", "*", `who made it worked out for ${filled.length} skill${filled.length === 1 ? "" : "s"} (${filled.join(", ")})`);
  }
  // the old curator's `stale: true` line leaves SKILL.md: the state is in the sidecar now (a backup first, like any patch)
  for (const s of skills) {
    if (s.frontmatter["stale"] !== true) continue;
    try {
      const text = await fsp.readFile(path.join(s.path, SKILL_FILE), "utf8");
      const yamlEnd = (splitFrontmatter(text)?.yaml.length ?? 0) + text.indexOf("\n") + 1;
      const m = /^stale:[ \t]*true[ \t]*\r?\n/m.exec(text);
      if (!m || m.index >= yamlEnd) continue;
      // with the line before it, so the text to replace is unique (a body may hold the same words)
      const prev = text.lastIndexOf("\n", m.index - 2) + 1;
      const before = text.slice(prev, m.index);
      await store.manage({ action: "patch", name: s.name, old_string: before + m[0], new_string: before });
      act("migrated", s.name, "stale line moved out of SKILL.md into the usage record");
    } catch (e) {
      act("skipped", s.name, `could not take the stale line out: ${(e as Error).message}`);
    }
  }

  let usage = await store.usage();
  const useOf = (n: string) => usage[n]?.use_count ?? 0;

  // 3. exact duplicates (same body): keep one, archive the others
  const groups = new Map<string, Skill[]>();
  for (const s of skills) {
    // D110a: an exploring method (explore-<app>) is never merged away: two apps start with the same words, and each one is patched on its own
    if (s.frontmatter["explore_method"] === true) continue;
    let body = "";
    try {
      body = normBody(parseSkillText(await fsp.readFile(path.join(s.path, SKILL_FILE), "utf8")).body);
    } catch {
      continue;
    }
    if (body === "") continue;
    const h = createHash("sha256").update(body).digest("hex");
    groups.set(h, [...(groups.get(h) ?? []), s]);
  }
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    const ranked = [...g].sort((a, b) => Number(b.pinned) - Number(a.pinned) || useOf(b.name) - useOf(a.name) || (a.name < b.name ? -1 : 1));
    const keeper = ranked[0]!;
    for (const dup of ranked.slice(1)) {
      if (dup.pinned) continue;
      try {
        await store.manage({ action: "archive", name: dup.name });
        await setState(usageFile(store.rootOf(dup)), dup.name, "archived", now);
        const moved = usage[dup.name]?.use_count ?? 0;
        const last = usage[dup.name]?.last_used_at;
        if (moved > 0 && last) await recordUse(usageFile(store.rootOf(keeper)), keeper.name, new Date(last), moved);
        act("merged", dup.name, `exact duplicate of ${keeper.name}; archived (files kept)`);
      } catch (e) {
        act("skipped", dup.name, `merge failed: ${(e as Error).message}`);
      }
    }
  }
  skills = await store.list();
  usage = await store.usage();

  // 4. life cycle (Hermes apply_automatic_transitions)
  const staleDays = opts.staleDays ?? STALE_DAYS;
  const archiveDays = opts.archiveDays ?? ARCHIVE_DAYS;
  const staleCut = now.getTime() - staleDays * DAY_MS;
  const archiveCut = now.getTime() - archiveDays * DAY_MS;
  for (const s of skills) {
    // pinned: never touched; D110a: an exploring method is kept up by exploring, not by use
    if (s.pinned || s.frontmatter["explore_method"] === true) continue;
    const u = usage[s.name];
    const file = usageFile(store.rootOf(s));
    try {
      // an archived skill that is in the folder again was restored: active, and its archive clock starts over
      if (u?.state === "archived") {
        await setState(file, s.name, "active", now, { first_seen_at: nowIso });
        act("restored", s.name, "back in the skills folder; in use again");
        continue;
      }
      const activity = lastActivity(u);
      const anchor = activity ?? ms(u?.created_at) ?? (await mtimeOf(s));
      if (anchor === undefined) continue;
      const state = u?.state ?? "active";
      // use_count 0 is absence of evidence, not staleness: a never-used skill younger than N days is left alone
      if (activity === undefined && (u?.use_count ?? 0) === 0 && anchor > staleCut) {
        if (state === "stale") {
          await setState(file, s.name, "active", now);
          act("reactivated", s.name, "younger than the stale limit");
        }
        continue;
      }
      const archiveAnchor = Math.max(anchor, ms(u?.first_seen_at) ?? -Infinity);
      const archivable = ARCHIVABLE.has(u?.created_by ?? "unknown") && s.frontmatter["learned"] !== true;
      if (archivable && archiveAnchor <= archiveCut) {
        await store.manage({ action: "archive", name: s.name });
        await setState(file, s.name, "archived", now);
        act("archived", s.name, `not used for more than ${archiveDays} days; put away (files kept, can be restored)`);
      } else if (anchor <= staleCut && state === "active") {
        await setState(file, s.name, "stale", now);
        act("stale", s.name, `not used for more than ${staleDays} days`);
      } else if (anchor > staleCut && state === "stale") {
        await setState(file, s.name, "active", now);
        act("reactivated", s.name, "used again");
      }
    } catch (e) {
      act("skipped", s.name, `life cycle step failed: ${(e as Error).message}`);
    }
  }
  return { ran_at: nowIso, actions };
}

/** Marker file of the daily run, beside the shared (or own) skills folder. */
export function curatorMarker(store: SkillStore): string {
  return `${(store.sharedDir ?? store.dir).replace(/[\\/]+$/, "")}.curator.json`;
}

/** Runs the curator when it has not run for `everyMs` (default one day). Returns the report, or null when it was not due. */
export async function runCuratorIfDue(store: SkillStore, opts: CuratorOptions & { everyMs?: number } = {}): Promise<CuratorReport | null> {
  const now = opts.now?.() ?? new Date();
  const marker = curatorMarker(store);
  try {
    const last = Date.parse((JSON.parse(await fsp.readFile(marker, "utf8")) as { ran_at?: string }).ran_at ?? "");
    if (Number.isFinite(last) && now.getTime() - last < (opts.everyMs ?? 86_400_000)) return null;
  } catch {
    // never ran
  }
  // mark first: a crash mid-run must not loop every tick
  await atomicWrite(marker, JSON.stringify({ ran_at: now.toISOString() }) + "\n");
  const report = await runCurator(store, opts);
  await atomicWrite(marker, JSON.stringify(report, null, 2) + "\n");
  return report;
}
