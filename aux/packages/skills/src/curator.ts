// B2 (card t_e2ac88e6) item 3: the skills curator (a simple version of Hermes agent/curator.py). Once a day at
// idle it (1) fixes broken front matter, (2) merges exact duplicate skills (same body): the keeper stays, the
// other is archived through skill_manage archive, never deleted, (3) flags skills unused for 30 days with
// `stale: true` in their front matter (and clears the flag when they were used again). Pinned skills are never
// archived or flagged. Every change goes through the store, so each one is a ledger `skill_write` first.
import { createHash } from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import { SKILL_FILE, loadSkills, parseSkillText, type Skill } from "./loader.ts";
import { atomicWrite, stamp } from "./common.ts";
import { recordUse, usageFile } from "./usage.ts";
import { splitFrontmatter } from "./yaml.ts";
import type { SkillStore } from "./skills.ts";
import { smallDiff } from "@trellis/tools";

export const STALE_DAYS = 30;

export interface CuratorAction {
  kind: "stale" | "unstale" | "merged" | "fixed" | "skipped";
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
  staleDays?: number;
  now?: () => Date;
}

export async function runCurator(store: SkillStore, opts: CuratorOptions = {}): Promise<CuratorReport> {
  const now = opts.now?.() ?? new Date();
  const staleMs = (opts.staleDays ?? STALE_DAYS) * 86_400_000;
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
  const usage = await store.usage();
  const useOf = (n: string) => usage[n]?.count ?? 0;

  // 2. exact duplicates (same body): keep one, archive the others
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
        const moved = usage[dup.name]?.count ?? 0;
        if (moved > 0) await recordUse(usageFile(store.rootOf(keeper)), keeper.name, new Date(usage[dup.name]!.last_used), moved);
        act("merged", dup.name, `exact duplicate of ${keeper.name}; archived (files kept)`);
      } catch (e) {
        act("skipped", dup.name, `merge failed: ${(e as Error).message}`);
      }
    }
  }
  skills = await store.list();

  // 3. stale: unused for staleDays (never used: measured from the last change of SKILL.md)
  for (const s of skills) {
    // D110a: an exploring method is kept up by exploring, not by use: the idle flag does not apply to it
    if (s.pinned || s.frontmatter["explore_method"] === true) continue;
    let ref: number;
    const u = usage[s.name];
    try {
      ref = u ? Date.parse(u.last_used) : (await fsp.stat(path.join(s.path, SKILL_FILE))).mtimeMs;
    } catch {
      continue;
    }
    const isStale = s.frontmatter["stale"] === true;
    const shouldBeStale = Number.isFinite(ref) && now.getTime() - ref > staleMs;
    try {
      if (shouldBeStale && !isStale) {
        const text = await fsp.readFile(path.join(s.path, SKILL_FILE), "utf8");
        const sp = splitFrontmatter(text)!;
        const first = sp.yaml.split("\n")[0] ?? "";
        const eol = text.includes("\r\n") ? "\r\n" : "\n";
        const open = text.slice(0, text.indexOf("\n") + 1);
        await store.manage({ action: "patch", name: s.name, old_string: open + first, new_string: `${open}stale: true${eol}${first}` });
        act("stale", s.name, `not used for more than ${opts.staleDays ?? STALE_DAYS} days`);
      } else if (!shouldBeStale && isStale) {
        await store.manage({ action: "patch", name: s.name, old_string: /stale: true\r?\n/.exec(await fsp.readFile(path.join(s.path, SKILL_FILE), "utf8"))![0], new_string: "" });
        act("unstale", s.name, "used again; stale flag removed");
      }
    } catch (e) {
      act("skipped", s.name, `stale flag failed: ${(e as Error).message}`);
    }
  }
  return { ran_at: now.toISOString(), actions };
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
