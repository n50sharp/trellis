// Fleet skill adopter (spec 011; docs/spec/03-architecture.md section 6.4 self-change & fleet rollout;
// docs/spec/01-prd.md E14-S02, E14-S07; specs/011-mission-changes-code/spec.md design decision 4 & scenario 4).
// Adopts approved skill items from fleet memory into the local skills directory through the skill write path.
// Skills shared by the realm install through here
// too (there is no second install path). Taken from Hermes Agent (MIT):
//   tools/skills_hub_install.py hub_install_lock: one install at a time per skills folder.
//   tools/skills_sync.py _replace_skill_dir / _recover_orphan_backup: keep a backup of the folder being replaced, put
//     it back when a write fails, and restore one a crash left behind before looking at what is installed.
// A create records `created_by: fleet` in the usage sidecar (Hermes tools/skill_usage.py record_installed).

import fsp from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { smallDiff } from "@trellis/tools";
import {
  SKILL_FILE,
  VERSIONS_FILE,
  cmp,
  loadSkills,
  parseSkillText,
  readVersions,
  type Skill,
} from "./loader.ts";
import { atomicWriteFile, isWindowsReservedName, windowsReservedNameMessage } from "@trellis/aux-sdk";
import { type AppendFn } from "./common.ts";
import { recordCreated, usageFile } from "./usage.ts";
import { candidateHash, type CoreGatePort, type GateCandidate, type GateResult, runT1Gate } from "./gate.ts";

export interface FleetSkillFile {
  path: string;
  content: string;
}

export interface FleetSkillPayload {
  name: string;
  files: FleetSkillFile[];
}

export interface FleetSkillItem {
  item_id?: string;
  version?: number | string;
  kind?: string;
  skill?: FleetSkillPayload;
  proposal_id?: string;
  approved_by?: string;
  valid_from?: string;
  supersedes?: string;
  name?: string;
  files?: FleetSkillFile[];
  text?: string;
  [k: string]: unknown;
}

export interface SkippedItem {
  name: string;
  reason: string;
}

export interface AdoptionResult {
  adopted: string[];
  skipped: SkippedItem[];
}

export interface SkillStoreLike {
  dir: string;
  list?(): Promise<Skill[]>;
}

export type SkillAdopterSkills = SkillStoreLike | string;

export interface SkillAdopterDeps {
  /** SkillStore instance or directory path */
  skills: SkillAdopterSkills;
  /** Gate runner: runT1Gate, custom function, or CoreGatePort */
  runGate: unknown;
  /** List of opted out skill names, or predicate function */
  optOut?: string[] | ((name: string) => boolean) | Set<string>;
  /** Core ledger.append seam called before any file changes */
  append: AppendFn | ((events: any[]) => Promise<unknown>);
  /** Stores a diff and returns its reference (default sha256 hex) */
  diffRef?(diff: string): Promise<string>;
  /** Logger for gate failures or skipped adoption reasons */
  log?(message: string): void;
  now?(): Date;
  /** Install although the version is the same or lower, when the content differs (the caller already decided). */
  replace?: boolean;
  /** Subfolders ("ops") made to match the item exactly: a file of theirs the item no longer has is removed. */
  mirror?: string[];
  /** Who the ledger says wrote the skill (default "fleet:adopt"). */
  actor?: string;
}

export type SkillAdopterHandler = (
  itemOrItems: FleetSkillItem | FleetSkillItem[] | { items: FleetSkillItem[] }
) => Promise<AdoptionResult>;

/** One tail per skills folder (Hermes hub_install_lock; every install of a node runs in its one aux process). */
const installQueue = new Map<string, Promise<unknown>>();
function oneAtATime<T>(dir: string, run: () => Promise<T>): Promise<T> {
  const key = path.resolve(dir);
  const next = (installQueue.get(key) ?? Promise.resolve()).then(run, run);
  installQueue.set(key, next.catch(() => undefined));
  return next;
}

/** Nested, so no skill loader or mirror sync takes a backup for a skill. */
const BACKUP_DIR = ".adopt-bak";

const exists = (p: string): Promise<boolean> => fsp.lstat(p).then(() => true, () => false);

/** A name or file path that stays inside the folder it is joined to. */
const inside = (p: string): boolean => p !== "" && !path.isAbsolute(p) && !/^[A-Za-z]:/.test(p) && !p.split(/[\\/]/).includes("..");
const folderName = (n: string): boolean => inside(n) && !/[\\/]/.test(n) && !n.startsWith(".");

/** A backup whose skill folder is gone was left by a crash mid-install: it goes back. */
async function recoverBackup(skillsDir: string, name: string): Promise<void> {
  const backup = path.join(skillsDir, BACKUP_DIR, name);
  const dir = path.join(skillsDir, name);
  if (!(await exists(backup))) return;
  if (await exists(dir)) await fsp.rm(backup, { recursive: true, force: true });
  else await fsp.rename(backup, dir);
}

/** Writes the files into the skill's folder; on any failure the folder is as it was before. */
async function writeSkill(skillsDir: string, name: string, files: FleetSkillFile[], mirror: string[]): Promise<void> {
  const dir = path.join(skillsDir, name);
  const backup = path.join(skillsDir, BACKUP_DIR, name);
  const had = await exists(dir);
  await fsp.rm(backup, { recursive: true, force: true });
  if (had) await fsp.cp(dir, backup, { recursive: true, preserveTimestamps: true });
  try {
    await fsp.mkdir(dir, { recursive: true });
    const wanted = new Set(files.map((f) => path.normalize(f.path)));
    for (const sub of mirror) {
      for (const old of await fsp.readdir(path.join(dir, sub)).catch(() => [] as string[])) {
        if (!wanted.has(path.join(sub, old))) await fsp.rm(path.join(dir, sub, old), { recursive: true, force: true });
      }
    }
    for (const f of files) await atomicWriteFile(path.join(dir, f.path), f.content);
  } catch (err) {
    await fsp.rm(dir, { recursive: true, force: true });
    if (had) await fsp.rename(backup, dir);
    throw err;
  }
  await fsp.rm(backup, { recursive: true, force: true });
}

function isOptedOut(name: string, optOut?: string[] | ((n: string) => boolean) | Set<string>): boolean {
  if (!optOut) return false;
  if (typeof optOut === "function") return optOut(name);
  if (Array.isArray(optOut)) return optOut.includes(name);
  if (optOut instanceof Set) return optOut.has(name);
  return false;
}

function parseVersion(v: string | number | null | undefined): number[] {
  if (v === null || v === undefined) return [0];
  const s = String(v).trim();
  const parts = s.split(/[\.-]/).map((p) => {
    const n = parseInt(p, 10);
    return isNaN(n) ? 0 : n;
  });
  return parts.length > 0 ? parts : [0];
}

function compareVersions(a: string | number | null | undefined, b: string | number | null | undefined): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const na = pa[i] ?? 0;
    const nb = pb[i] ?? 0;
    if (na < nb) return -1;
    if (na > nb) return 1;
  }
  return 0;
}

async function checkGate(
  runGate: unknown,
  candidate: GateCandidate,
): Promise<{ ok: boolean; reason?: string }> {
  if (!runGate) return { ok: true };

  if (typeof runGate === "object" && runGate !== null && (typeof (runGate as any).gateRun === "function" || typeof (runGate as any).run === "function")) {
    const res = await runT1Gate({ core: runGate as CoreGatePort, candidate });
    if (res.result === "pass") return { ok: true };
    const failChecks = res.checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`).join("; ");
    return { ok: false, reason: failChecks || "gate failed" };
  }

  if (typeof runGate === "function") {
    try {
      const defaultCore: CoreGatePort = {
        async gateRun(kind: string, ref: string) {
          return {
            run_id: `run-${Date.now()}`,
            kind,
            files: [
              {
                name: "lint.json",
                content: JSON.stringify({
                  name_re: "^[a-z0-9][a-z0-9-]{0,63}$",
                  max_bytes: 1048576,
                  required_frontmatter: ["name", "description"],
                }),
              },
            ],
          };
        },
        async gateReport() {
          return { ok: true };
        },
      };

      const mergedInput = Object.assign({}, candidate, {
        candidate,
        core: defaultCore,
      });

      const res = await (runGate as Function)(mergedInput);
      if (typeof res === "boolean") {
        return res ? { ok: true } : { ok: false, reason: "gate returned false" };
      }
      if (res && typeof res === "object") {
        if ("result" in res) {
          if (res.result === "pass") return { ok: true };
          const failChecks = (res.checks ?? []).filter((c: any) => !c.ok).map((c: any) => `${c.name}: ${c.detail}`).join("; ");
          return { ok: false, reason: failChecks || "gate failed" };
        }
        if ("ok" in res) {
          return res.ok ? { ok: true } : { ok: false, reason: res.reason ?? "gate rejected" };
        }
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, reason: (err as Error).message };
    }
  }

  return { ok: true };
}

/**
 * Creates the skill adopter handler for fleet memory items of kind "skill".
 * If the skill does not exist, it is created.
 * If it exists with different content and a lower version, it is patched.
 * Every write appends a skill_write event first (actor fleet:adopt, proposal id in reason), then writes atomically.
 * Pinned skills are never overwritten.
 * Failing gate items are skipped with logged reason.
 * Opted-out skills are skipped and recorded as change_decided events with that reason.
 */
export function createSkillAdopter(deps: SkillAdopterDeps): SkillAdopterHandler {
  const skillsDir = typeof deps.skills === "string" ? deps.skills : deps.skills.dir;

  const actor = deps.actor ?? "fleet:adopt";

  const adopt = async (
    itemOrItems: FleetSkillItem | FleetSkillItem[] | { items: FleetSkillItem[] }
  ): Promise<AdoptionResult> => {
    const rawItems = Array.isArray(itemOrItems)
      ? itemOrItems
      : itemOrItems && typeof itemOrItems === "object" && "items" in itemOrItems && Array.isArray((itemOrItems as any).items)
      ? (itemOrItems as any).items
      : [itemOrItems];

    const adopted: string[] = [];
    const skipped: SkippedItem[] = [];

    for (const item of rawItems) {
      if (!item || typeof item !== "object") continue;

      const skillObj = (item.skill ?? item) as { name?: string; files?: FleetSkillFile[] };
      let files: FleetSkillFile[] = Array.isArray(skillObj.files) ? [...skillObj.files] : [];
      let name = skillObj.name ?? item.name;

      if (!files.some((f) => f.path === SKILL_FILE || f.path.endsWith(`/${SKILL_FILE}`)) && typeof item.text === "string" && item.text.length > 0) {
        files.push({ path: SKILL_FILE, content: item.text });
      }

      if (!name) {
        const skillFile = files.find((f) => f.path === SKILL_FILE || f.path.endsWith(`/${SKILL_FILE}`));
        if (skillFile) {
          try {
            const p = parseSkillText(skillFile.content);
            name = p.name;
          } catch {
            // ignore
          }
        }
      }

      if (!name) {
        name = item.item_id ?? "unknown";
      }

      const proposalId = item.proposal_id ?? item.item_id ?? "";

      // 1. Opt-out check
      if (isOptedOut(name, deps.optOut)) {
        const candHash = candidateHash(files);
        const reason = `opt_out: skill ${name} is in changes.opt_out`;
        await deps.append([
          {
            kind: "change_decided",
            actor,
            reason,
            proposal_id: proposalId,
            sensitivity: "internal",
            payload: {
              proposal_id: proposalId,
              tier: "T1",
              decision: "rejected",
              decided_by: "node",
              reason,
              note: reason,
              hash: candHash,
              skill: name,
            },
          },
        ]);
        skipped.push({ name, reason: "opt_out" });
        continue;
      }

      if (!folderName(name) || !files.every((f) => typeof f.path === "string" && inside(f.path))) {
        skipped.push({ name, reason: "bad_path" });
        continue;
      }
      await recoverBackup(skillsDir, name);

      // 2. Check existing skill and pinned status
      const { skills: existingSkills } = await loadSkills(skillsDir);
      const existing = existingSkills.find((s) => s.name === name);

      if (existing && existing.pinned) {
        skipped.push({ name, reason: "pinned" });
        continue;
      }

      if (!existing) {
        const badName = isWindowsReservedName(name)
          ? name
          : files.flatMap((f) => f.path.split(/[\\/]/).filter(Boolean)).find((seg) => isWindowsReservedName(seg));
        if (badName) {
          const reason = windowsReservedNameMessage(badName);
          deps.log?.(reason);
          skipped.push({ name, reason });
          continue;
        }
      }

      // 3. Determine incoming version and check if same/lower version
      let incomingFmVersion: string | null = null;
      const skillMd = files.find(
        (f) => f.path === SKILL_FILE || f.path === `./${SKILL_FILE}` || f.path.endsWith(`/${SKILL_FILE}`)
      );
      if (skillMd) {
        try {
          const p = parseSkillText(skillMd.content);
          if (p.frontmatter["version"] !== undefined && p.frontmatter["version"] !== null) {
            incomingFmVersion = String(p.frontmatter["version"]).trim();
          }
        } catch {
          // ignore
        }
      }
      const incomingVersion = incomingFmVersion ?? (item.version !== undefined ? String(item.version) : "1");

      if (existing) {
        const existingVersion = existing.version ?? "0";
        const cmpResult = compareVersions(incomingVersion, existingVersion);
        if (cmpResult <= 0 && !deps.replace) {
          skipped.push({ name, reason: "same_version" });
          continue;
        }

        // Check if content actually changed (a replace may keep local files the item lacks: compare the item's own)
        let contentChanged = false;
        if (!deps.replace && files.length !== existing.files.length) {
          contentChanged = true;
        } else {
          for (const f of files) {
            try {
              const existingData = await fsp.readFile(path.join(existing.path, f.path), "utf8");
              if (existingData !== f.content) {
                contentChanged = true;
                break;
              }
            } catch {
              contentChanged = true;
              break;
            }
          }
        }

        // a mirrored folder holding a file the item no longer has is a change too
        for (const sub of deps.mirror ?? []) {
          const has = await fsp.readdir(path.join(existing.path, sub)).catch(() => [] as string[]);
          if (has.some((n) => !files.some((f) => path.normalize(f.path) === path.join(sub, n)))) contentChanged = true;
        }

        if (!contentChanged) {
          skipped.push({ name, reason: "same_version" });
          continue;
        }
      }

      // 4. Gate check
      const candidate: GateCandidate = {
        kind: "skill",
        name,
        files,
      };

      const gateRes = await checkGate(deps.runGate, candidate);
      if (!gateRes.ok) {
        const reason = gateRes.reason || "gate_failed";
        deps.log?.(`skill ${name} skipped: ${reason}`);
        skipped.push({ name, reason: `gate_failed: ${reason}` });
        continue;
      }

      // 5. Compute diff and diff_ref
      const op: "create" | "patch" = existing ? "patch" : "create";
      let diff = "";
      if (existing) {
        const oldText = skillMd
          ? await fsp.readFile(path.join(existing.path, SKILL_FILE), "utf8").catch(() => "")
          : "";
        const newText = skillMd?.content ?? "";
        diff = smallDiff(oldText, newText);
      } else {
        diff = smallDiff("", skillMd?.content ?? "");
      }

      const diff_ref = deps.diffRef
        ? await deps.diffRef(diff)
        : `sha256:${createHash("sha256").update(diff, "utf8").digest("hex")}`;

      const writeVersion = String(incomingVersion);
      const payload = {
        skill: name,
        op,
        diff_ref,
        version: writeVersion,
        actor,
        reason: proposalId,
        proposal_id: proposalId,
      };

      // 6. Ledger append FIRST
      await deps.append([
        {
          kind: "skill_write",
          actor,
          reason: proposalId,
          proposal_id: proposalId,
          payload,
          sensitivity: "internal",
        },
      ]);

      // 7. Atomic writes to disk, with the previous folder put back if one fails
      await writeSkill(skillsDir, name, files, deps.mirror ?? []);

      // Update .versions.json if version came from counter
      if (!incomingFmVersion) {
        const versions = await readVersions(skillsDir);
        const numV = parseInt(writeVersion, 10);
        versions[name] = isNaN(numV) ? ((versions[name] ?? 0) + 1) : numV;
        await atomicWriteFile(
          path.join(skillsDir, VERSIONS_FILE),
          JSON.stringify(versions, Object.keys(versions).sort(cmp), 2) + "\n"
        );
      }

      // A skill new to this folder is recorded as made by the fleet (never archived by the curator)
      if (op === "create") await recordCreated(usageFile(skillsDir), name, "fleet", deps.now?.() ?? new Date()).catch(() => {});

      adopted.push(name);
    }

    return { adopted, skipped };
  };

  return (itemOrItems) => oneAtATime(skillsDir, () => adopt(itemOrItems));
}
