// Fleet skill adopter (spec 011 T147; docs/spec/03-architecture.md section 6.4 self-change & fleet rollout;
// docs/spec/01-prd.md E14-S02, E14-S07; specs/011-mission-changes-code/spec.md design decision 4 & scenario 4).
// Adopts approved skill items from fleet memory into the local skills directory through the skill write path.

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
import { atomicWrite, type AppendFn } from "./common.ts";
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
}

export type SkillAdopterHandler = (
  itemOrItems: FleetSkillItem | FleetSkillItem[] | { items: FleetSkillItem[] }
) => Promise<AdoptionResult>;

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
 * Creates the skill adopter handler for fleet memory items of kind "skill" (card T147).
 * If the skill does not exist, it is created.
 * If it exists with different content and a lower version, it is patched.
 * Every write appends a skill_write event first (actor fleet:adopt, proposal id in reason), then writes atomically.
 * Pinned skills are never overwritten.
 * Failing gate items are skipped with logged reason.
 * Opted-out skills are skipped and recorded as change_decided events with that reason.
 */
export function createSkillAdopter(deps: SkillAdopterDeps): SkillAdopterHandler {
  const skillsDir = typeof deps.skills === "string" ? deps.skills : deps.skills.dir;

  return async (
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
            actor: "fleet:adopt",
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

      // 2. Check existing skill and pinned status
      const { skills: existingSkills } = await loadSkills(skillsDir);
      const existing = existingSkills.find((s) => s.name === name);

      if (existing && existing.pinned) {
        skipped.push({ name, reason: "pinned" });
        continue;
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
        if (cmpResult <= 0) {
          skipped.push({ name, reason: "same_version" });
          continue;
        }

        // Check if content actually changed
        let contentChanged = false;
        if (files.length !== existing.files.length) {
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
        actor: "fleet:adopt",
        reason: proposalId,
        proposal_id: proposalId,
      };

      // 6. Ledger append FIRST
      await deps.append([
        {
          kind: "skill_write",
          actor: "fleet:adopt",
          reason: proposalId,
          proposal_id: proposalId,
          payload,
          sensitivity: "internal",
        },
      ]);

      // 7. Atomic writes to disk
      const targetSkillDir = path.join(skillsDir, name);
      await fsp.mkdir(targetSkillDir, { recursive: true });

      for (const f of files) {
        const targetPath = path.join(targetSkillDir, f.path);
        await atomicWrite(targetPath, f.content);
      }

      // Update .versions.json if version came from counter
      if (!incomingFmVersion) {
        const versions = await readVersions(skillsDir);
        const numV = parseInt(writeVersion, 10);
        versions[name] = isNaN(numV) ? ((versions[name] ?? 0) + 1) : numV;
        await atomicWrite(
          path.join(skillsDir, VERSIONS_FILE),
          JSON.stringify(versions, Object.keys(versions).sort(cmp), 2) + "\n"
        );
      }

      adopted.push(name);
    }

    return { adopted, skipped };
  };
}
