// B1 (v0.10.2, card t_824855c4; docs/harness-vs-hermes.md gap 3 part 1 + Addendum): agents can use skills.
//  - DEFAULT_AGENT_TOOLSETS: the toolsets overlord, assist and worker agents get by default. agent_profiles.ts
//    (card A2) must read it when it writes new profiles; the orchestrator wires that at merge.
//  - upgradeOldToolsets: an agent profile whose toolsets is exactly the old list is upgraded on start, audited.
//  - sharedSkillsDir / installStarterSkills: one skills folder per node (<state>/skills), starter skills copied
//    into it once and never overwritten.
// Prototype rule (Cheng): no new allow-lists or approval gates; terminal still asks per command as before.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Default toolsets. Names are the registry toolset names: "planning" is the todo tool, "interaction" is clarify,
 * "web" is web_fetch, "terminal" is shell and process (the owner still approves each command).
 */
export const DEFAULT_AGENT_TOOLSETS: readonly string[] = Object.freeze([
  "memory", "history", "pane", "skills", "notes", "planning", "interaction", "files", "web", "terminal",
]);

/** `toolsets = [...]` line text for a new profile. */
export function defaultToolsetsLine(): string {
  return `toolsets = [${DEFAULT_AGENT_TOOLSETS.map((t) => JSON.stringify(t)).join(", ")}]`;
}

const OLD_BASE = ["memory", "history", "pane"];
const OLD_EXTRA = new Set(["escalation", "mission", "change"]);

/** True when `list` is exactly the old default (memory, history, pane) plus any of escalation, mission, change. */
export function isOldToolsets(list: readonly string[]): boolean {
  const set = new Set(list);
  if (set.size !== list.length) return false;
  for (const b of OLD_BASE) if (!set.has(b)) return false;
  return list.every((t) => OLD_BASE.includes(t) || OLD_EXTRA.has(t));
}

const TOOLSETS_RE = /^([ \t]*toolsets[ \t]*=[ \t]*)\[([^\]]*)\]/m;

export interface UpgradedProfile {
  agent: string;
  from: string[];
  to: string[];
}

/**
 * Upgrades `<configDir>/agents/*.toml` whose toolsets is the old list. The extras (escalation, mission, change)
 * are kept after the new defaults. Safe to repeat: an upgraded profile is no longer "old". `audit` is called once
 * with every change, before any file is written.
 */
export async function upgradeOldToolsets(
  configDir: string,
  audit?: (changes: UpgradedProfile[]) => Promise<void> | void,
): Promise<UpgradedProfile[]> {
  const dir = path.join(configDir, "agents");
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith(".toml")).sort();
  } catch {
    return [];
  }
  const plan: { file: string; text: string; change: UpgradedProfile }[] = [];
  for (const n of names) {
    const file = path.join(dir, n);
    let text: string;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    const m = TOOLSETS_RE.exec(text);
    if (!m) continue;
    const from = m[2]!.split(",").map((s) => s.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
    if (!isOldToolsets(from)) continue;
    const to = [...DEFAULT_AGENT_TOOLSETS, ...from.filter((t) => OLD_EXTRA.has(t))];
    const next = text.replace(TOOLSETS_RE, (_all, pre: string) => `${pre}[${to.map((t) => JSON.stringify(t)).join(", ")}]`);
    plan.push({ file, text: next, change: { agent: n.replace(/\.toml$/, ""), from, to } });
  }
  if (plan.length === 0) return [];
  if (audit) await audit(plan.map((p) => p.change));
  for (const p of plan) {
    const tmp = `${p.file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, p.text);
    fs.renameSync(tmp, p.file);
  }
  return plan.map((p) => p.change);
}

/** The node's shared skills folder. */
export function sharedSkillsDir(stateDir: string): string {
  return path.join(stateDir, "skills");
}

/** Where the starter skills live: the repo's skills/starter, or starter-skills in the aux bundle (release.sh). */
export function starterSkillsSource(): string | null {
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const c of [path.resolve(here, "../../../../skills/starter"), path.resolve(here, "../../../starter-skills")]) {
    try {
      if (fs.statSync(c).isDirectory()) return c;
    } catch {
      // try the next place
    }
  }
  return null;
}

const MARKER = ".starter-installed.json";

/**
 * Copies each starter skill that is missing into `sharedDir`. A skill is copied once: names are recorded in
 * `.starter-installed.json`, so one the owner deleted does not come back and one the owner edited is never
 * touched. Returns the names copied now.
 */
export function installStarterSkills(sharedDir: string, source: string | null = starterSkillsSource()): string[] {
  if (!source) return [];
  let entries: string[];
  try {
    entries = fs.readdirSync(source, { withFileTypes: true }).filter((e) => e.isDirectory() && fs.existsSync(path.join(source, e.name, "SKILL.md"))).map((e) => e.name).sort();
  } catch {
    return [];
  }
  fs.mkdirSync(sharedDir, { recursive: true });
  const markerFile = path.join(sharedDir, MARKER);
  let done: string[] = [];
  try {
    const parsed = JSON.parse(fs.readFileSync(markerFile, "utf8"));
    if (Array.isArray(parsed)) done = parsed.filter((x): x is string => typeof x === "string");
  } catch {
    done = [];
  }
  const copied: string[] = [];
  for (const name of entries) {
    if (done.includes(name)) continue;
    done.push(name);
    const dest = path.join(sharedDir, name);
    if (fs.existsSync(dest)) continue; // never overwrite
    fs.cpSync(path.join(source, name), dest, { recursive: true, errorOnExist: true, force: false });
    copied.push(name);
  }
  if (copied.length || !fs.existsSync(markerFile)) {
    fs.writeFileSync(markerFile, JSON.stringify([...done].sort(), null, 2) + "\n");
  }
  return copied;
}

/**
 * An agent sandbox mounts only its own home, so it cannot read <state>/skills and does not inherit the node's
 * environment. Each agent home therefore gets a mirror `<home>/shared-skills` (the SkillStore finds it with no
 * env). Merge, copy-missing only, never overwrite: skills an agent created in its mirror are copied up to the
 * shared folder, then every shared skill is copied into each mirror. Runs on start; returns the names copied.
 */
/** True when `<dir>/.archive` holds an archived copy of skill `name` (`<name>-<timestamp>`). */
function isArchivedIn(dir: string, name: string): boolean {
  try {
    return fs.readdirSync(path.join(dir, ".archive")).some((d) => d.startsWith(`${name}-`));
  } catch {
    return false;
  }
}

export function syncSharedSkills(sharedDir: string, agentHomesDir: string): string[] {
  const copied: string[] = [];
  let homes: string[];
  try {
    homes = fs.readdirSync(agentHomesDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(agentHomesDir, e.name));
  } catch {
    return copied;
  }
  const skillNames = (dir: string): string[] => {
    try {
      return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && fs.existsSync(path.join(dir, e.name, "SKILL.md"))).map((e) => e.name);
    } catch {
      return [];
    }
  };
  const copyMissing = (from: string, to: string, ownerHome?: string): void => {
    for (const name of skillNames(from)) {
      const dest = path.join(to, name);
      if (fs.existsSync(dest)) continue;
      // B2: a skill the curator archived (merged duplicate) in this folder stays archived; do not copy it back
      if (isArchivedIn(to, name)) continue;
      fs.mkdirSync(to, { recursive: true });
      fs.cpSync(path.join(from, name), dest, { recursive: true, errorOnExist: true, force: false });
      copied.push(name);
    }
    // The aux runs as root on a Linux install while each agent runs as its own uid: the mirror inside an agent home
    // must belong to that agent or skill_manage (which writes to the shared folder) fails with EACCES.
    if (ownerHome && fs.existsSync(to)) matchOwner(to, ownerHome);
  };
  fs.mkdirSync(sharedDir, { recursive: true });
  for (const h of homes) copyMissing(path.join(h, "shared-skills"), sharedDir);
  for (const h of homes) copyMissing(sharedDir, path.join(h, "shared-skills"), h);
  return copied;
}

export interface OwnerDeps {
  stat: (p: string) => { uid: number; gid: number };
  chown: (p: string, uid: number, gid: number) => void;
  readdir: (p: string) => fs.Dirent[];
  isRoot: () => boolean;
}

const defaultOwnerDeps: OwnerDeps = {
  stat: (p) => fs.statSync(p),
  chown: (p, uid, gid) => fs.chownSync(p, uid, gid),
  readdir: (p) => fs.readdirSync(p, { withFileTypes: true }),
  isRoot: () => process.platform !== "win32" && typeof process.getuid === "function" && process.getuid() === 0,
};

/** Give `tree` (and everything under it) the owner of `home`, when running as root on a POSIX system. No-op otherwise. */
export function matchOwner(tree: string, home: string, deps: OwnerDeps = defaultOwnerDeps): void {
  if (!deps.isRoot()) return;
  const { uid, gid } = deps.stat(home);
  const walk = (p: string): void => {
    deps.chown(p, uid, gid);
    let entries: fs.Dirent[] = [];
    try {
      entries = deps.readdir(p);
    } catch {
      return;
    }
    for (const e of entries) {
      const child = path.join(p, e.name);
      if (e.isDirectory()) walk(child);
      else deps.chown(child, uid, gid);
    }
  };
  walk(tree);
}
