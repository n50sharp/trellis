// B2 (card t_e2ac88e6) item 2: skill usage tracking. A small json beside each skills folder
// (`<skills dir>.usage.json`, so `<state>/skills.usage.json` for the shared folder): per skill the number of
// skill_view / `/skill-name` uses and the last-used time. Best effort: a failed write never breaks a turn.
import fsp from "node:fs/promises";
import { atomicWrite } from "./common.ts";

export interface SkillUse {
  count: number;
  last_used: string;
  /** D110a (Hermes tools/skill_usage.py patch_count / last_patched_at): how often the agent patched it, and when last. */
  patches?: number;
  last_patched?: string;
  /** D110a (Hermes is_agent_created): the agent wrote it (an exploring method), not the owner. */
  agent_created?: boolean;
}
export type UsageMap = Record<string, SkillUse>;

/** The usage file for a skills root: a sibling `<root>.usage.json`, so the skills folder itself stays clean. */
export function usageFile(root: string): string {
  return `${root.replace(/[\\/]+$/, "")}.usage.json`;
}

export async function readUsage(file: string): Promise<UsageMap> {
  try {
    const v = JSON.parse(await fsp.readFile(file, "utf8")) as unknown;
    const out: UsageMap = {};
    if (v && typeof v === "object" && !Array.isArray(v)) {
      for (const [k, e] of Object.entries(v as Record<string, unknown>)) {
        const o = e as { count?: unknown; last_used?: unknown; patches?: unknown; last_patched?: unknown; agent_created?: unknown } | null;
        if (o && typeof o.count === "number" && Number.isFinite(o.count) && typeof o.last_used === "string") {
          out[k] = {
            count: o.count,
            last_used: o.last_used,
            ...(typeof o.patches === "number" && Number.isFinite(o.patches) ? { patches: o.patches } : {}),
            ...(typeof o.last_patched === "string" ? { last_patched: o.last_patched } : {}),
            ...(o.agent_created === true ? { agent_created: true } : {}),
          };
        }
      }
    }
    return out;
  } catch {
    return {};
  }
}

// One writer at a time per file inside this process (concurrent views must not lose counts).
const chains = new Map<string, Promise<unknown>>();

export function recordUse(file: string, name: string, now: Date, by = 1): Promise<void> {
  const prev = chains.get(file) ?? Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(async () => {
      const u = await readUsage(file);
      const cur = u[name];
      u[name] = { ...cur, count: (cur?.count ?? 0) + by, last_used: now.toISOString() };
      await atomicWrite(file, JSON.stringify(u, null, 2) + "\n");
    });
  chains.set(file, next);
  return next;
}

/** D110a: counts one patch of a skill the agent keeps itself (an exploring method) and marks it agent-created. The use count and time are untouched. */
export function recordPatch(file: string, name: string, now: Date): Promise<void> {
  const prev = chains.get(file) ?? Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(async () => {
      const u = await readUsage(file);
      const cur = u[name];
      u[name] = { count: cur?.count ?? 0, last_used: cur?.last_used ?? now.toISOString(), ...cur, patches: (cur?.patches ?? 0) + 1, last_patched: now.toISOString(), agent_created: true };
      await atomicWrite(file, JSON.stringify(u, null, 2) + "\n");
    });
  chains.set(file, next);
  return next;
}
