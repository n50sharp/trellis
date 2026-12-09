// B1 (v0.10.2, card t_824855c4; docs/harness-vs-hermes.md gap 3 part 1 + Addendum): agents can use skills.
//  - DEFAULT_AGENT_TOOLSETS: the toolsets overlord, assist and worker agents get by default. agent_profiles.ts
//    (card A2) must read it when it writes new profiles; the orchestrator wires that at merge.
//  - upgradeOldToolsets: every overlord/assist/worker/missioner profile gets each missing default toolset on start
//    (union, audited; `toolsets_locked = true` opts out).
//  - sharedSkillsDir / installStarterSkills: one skills folder per node (<state>/skills), starter skills copied
//    into it once; D77: a shipped text that changed replaces the machine's copy unless the owner edited that copy.
// Prototype rule (Cheng): no new allow-lists or approval gates; terminal still asks per command as before.
// v1.1.0 C5 (docs/78-v110-design.md 1 M5 "Life cycle hooks"): installStarterSkills records `created_by: starter` in the
// shared folder's usage sidecar (skills/src/usage.ts), so the curator never puts a starter skill away.

import { atomicWriteFileSync } from "@trellis/aux-sdk";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { emptyRecord, updateUsageSync, usageFile } from "../../skills/src/usage.ts";

/**
 * Default toolsets. Names are the registry toolset names: "planning" is the todo tool, "interaction" is clarify,
 * "web" is web_fetch, "terminal" is shell and process (the owner still approves each command), "vision" is
 * vision_analyze (R24 C1), "mcp" holds the tools of the servers in <config>/mcp.toml (none when the file is absent).
 */
export const DEFAULT_AGENT_TOOLSETS: readonly string[] = Object.freeze([
  "memory", "history", "pane", "skills", "notes", "planning", "interaction", "files", "web", "terminal", "vision", "mcp", "code_exec", "delegate", "restart", "cleanup",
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

const UPGRADE_ROLE_RE = /overlord|assist|worker|missioner|plan/;
const ASSIST_ROLE_RE = /assist|plan/;
const ASSIST_SAFE_TOOLSETS: readonly string[] = ["memory", "history", "pane", "skills", "notes", "vision"];
const ASSIST_FORBIDDEN_TOOLSETS = new Set(["files", "terminal", "code_exec", "delegate", "restart"]);
const TOOLSETS_LOCKED_RE = /^[ \t]*toolsets_locked[ \t]*=[ \t]*true\b/m;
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
    const agent0 = n.replace(/\.toml$/, "");
    // D32: files/terminal/code tools are stripped from an assist or planner profile even when it says toolsets_locked
    // (an older install may hold both). Locked only stops additions.
    if (UPGRADE_ROLE_RE.test(agent0) && ASSIST_ROLE_RE.test(agent0) && TOOLSETS_LOCKED_RE.test(text)) {
      const cur = m[2]!.split(",").map((s) => s.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
      const kept0 = cur.filter((t) => !ASSIST_FORBIDDEN_TOOLSETS.has(t));
      if (kept0.length !== cur.length) {
        plan.push({ file, text: text.replace(TOOLSETS_RE, (_a, pre: string) => `${pre}[${kept0.map((t) => JSON.stringify(t)).join(", ")}]`), change: { agent: agent0, from: cur, to: kept0 } });
      }
      continue;
    }
    const from = m[2]!.split(",").map((s) => s.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
    const agent = n.replace(/\.toml$/, "");
    if (!UPGRADE_ROLE_RE.test(agent)) continue; // only overlord / assist / worker / missioner profiles
    if (TOOLSETS_LOCKED_RE.test(text)) continue; // opt out: toolsets_locked = true
    // D8 (v0.10.4) + D27 (v0.10.9): union, existing entries and their order kept, every missing default appended;
    // assist profiles never receive files/terminal/code_exec/delegate/restart.
    const isAssist = ASSIST_ROLE_RE.test(agent);
    const kept = isAssist ? from.filter((t) => !ASSIST_FORBIDDEN_TOOLSETS.has(t)) : from;
    const add = isAssist ? (/plan/.test(agent) && !/assist/.test(agent) ? ["memory", "history"] : ASSIST_SAFE_TOOLSETS) : DEFAULT_AGENT_TOOLSETS;
    const to = [...kept, ...add.filter((t) => !kept.includes(t))];
    if (to.length === from.length && to.every((t, i) => t === from[i])) continue;
    const next = text.replace(TOOLSETS_RE, (_all, pre: string) => `${pre}[${to.map((t) => JSON.stringify(t)).join(", ")}]`);
    plan.push({ file, text: next, change: { agent, from, to } });
  }
  if (plan.length === 0) return [];
  if (audit) await audit(plan.map((p) => p.change));
  for (const p of plan) {
    atomicWriteFileSync(p.file, p.text); // R162: retried rename on Windows EPERM, temp never left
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

/** One spelling of a skill file for hashing: line ends and trailing blanks do not make a copy "edited" (a Windows checkout has CRLF). */
const normText = (t: string): string => t.replace(/\r\n/g, "\n").trimEnd();
const hashText = (t: string): string => createHash("sha256").update(normText(t)).digest("hex");

/**
 * D77: the texts of starter skills shipped BEFORE the marker kept a hash of what it copied (the marker was only a list of names), by
 * skill name. A machine's copy that still equals one of these was never edited by the owner, so a newer shipped text replaces it.
 */
const SHIPPED_BEFORE_HASHES: Record<string, readonly string[]> = {
  // Kheira v1.0.1 (R108: "call app_learn start yourself") and v1.0.2 (D73: Kheira starts it)
  "explore-an-app": ["f18a77a138bc362fab287205cfbcde5d5e82de13532572378a86dce88635a86c", "7e6308879d45165bc170a58829df10fb4ebb4487487be173487e68b0e77bafac"],
};

/** What the marker file says about each starter skill: the hash of the shipped text that was copied ("" = unknown: an older marker, or a copy that was already there). */
function readMarker(markerFile: string): Map<string, string> {
  const done = new Map<string, string>();
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(markerFile, "utf8"));
    if (Array.isArray(parsed)) {
      for (const x of parsed) if (typeof x === "string") done.set(x, "");
    } else if (parsed && typeof parsed === "object") {
      const skills = (parsed as { skills?: unknown }).skills;
      if (skills && typeof skills === "object" && !Array.isArray(skills)) for (const [k, v] of Object.entries(skills as Record<string, unknown>)) done.set(k, typeof v === "string" ? v : "");
    }
  } catch {
    // no marker yet
  }
  return done;
}

const readSkillText = (file: string): string | undefined => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
};

/**
 * Copies each starter skill that is missing into `sharedDir`. A skill is copied once: names are recorded in
 * `.starter-installed.json` with the hash of the shipped text, so one the owner deleted does not come back.
 * D77 (Kheira v1.0.3): when the shipped text of a skill changed since the machine's copy was made, the machine's copy is replaced,
 * unless the owner edited it (its text is neither the text that was copied nor a text shipped before the marker kept hashes).
 * An owner-edited copy is never touched. Returns the names written now (copied or refreshed).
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
  const done = readMarker(markerFile);
  const before = JSON.stringify([...done.entries()].sort());
  const written: string[] = [];
  const firstCopy = new Set<string>();
  for (const name of entries) {
    const shippedText = readSkillText(path.join(source, name, "SKILL.md"));
    if (shippedText === undefined) continue;
    const shipped = hashText(shippedText);
    const dest = path.join(sharedDir, name);
    const have = readSkillText(path.join(dest, "SKILL.md"));
    if (!done.has(name)) {
      if (have !== undefined) {
        // already there (the owner's own, or an older install): never overwrite; an identical copy is a starter copy
        done.set(name, hashText(have) === shipped ? shipped : "");
        continue;
      }
      if (fs.existsSync(dest)) {
        done.set(name, "");
        continue;
      }
      fs.cpSync(path.join(source, name), dest, { recursive: true, errorOnExist: true, force: false });
      done.set(name, shipped);
      written.push(name);
      firstCopy.add(name);
      continue;
    }
    if (have === undefined) continue; // the owner deleted it: it stays gone
    const mine = hashText(have);
    const recorded = done.get(name) ?? "";
    if (mine === shipped) {
      done.set(name, shipped);
      continue;
    }
    if (recorded === shipped) continue; // the shipped text did not change since the copy: what differs is the owner's edit
    const untouched = recorded !== "" ? mine === recorded || (SHIPPED_BEFORE_HASHES[name] ?? []).includes(mine) : (SHIPPED_BEFORE_HASHES[name] ?? []).includes(mine);
    if (!untouched) continue; // the owner edited their copy: it stays
    fs.rmSync(dest, { recursive: true, force: true });
    fs.cpSync(path.join(source, name), dest, { recursive: true, errorOnExist: true, force: false });
    done.set(name, shipped);
    written.push(name);
  }
  if (written.length || !fs.existsSync(markerFile) || JSON.stringify([...done.entries()].sort()) !== before) {
    const skills: Record<string, string> = {};
    for (const k of [...done.keys()].sort()) skills[k] = done.get(k) ?? "";
    atomicWriteFileSync(markerFile, JSON.stringify({ version: 2, skills }, null, 2) + "\n"); // R162
  }
  // C5: a first copy is a new starter skill; a starter copy already here without a creation record gets one (best effort)
  const starter = [...done.keys()].filter((n) => done.get(n) !== "" && fs.existsSync(path.join(sharedDir, n, "SKILL.md")));
  if (starter.length) {
    try {
      const now = new Date();
      updateUsageSync(usageFile(sharedDir), (u) => {
        let dirty = false;
        for (const n of starter) {
          if (firstCopy.has(n)) u[n] = { ...emptyRecord(now), created_by: "starter", state_at: now.toISOString() };
          else if (!u[n]?.created_by) u[n] = { ...(u[n] ?? emptyRecord(now)), created_by: "starter" };
          else continue;
          dirty = true;
        }
        return dirty;
      });
    } catch {
      // the usage record is best effort: the curator's migration also finds starter skills by the marker
    }
  }
  return written;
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
  fs.mkdirSync(sharedDir, { recursive: true });
  // D9 (v0.10.4): every location (shared folder first, then each agent mirror) is both a source and a destination
  const locs: { dir: string; home?: string }[] = [{ dir: sharedDir }, ...homes.map((h) => ({ dir: path.join(h, "shared-skills"), home: h }))];
  const skillNames = (dir: string): string[] => {
    try {
      return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && fs.existsSync(path.join(dir, e.name, "SKILL.md"))).map((e) => e.name);
    } catch {
      return [];
    }
  };
  /** Newest mtime (seconds, as ms number) of any file under `p`. */
  const newest = (p: string): number => {
    let m = 0;
    const walk = (q: string): void => {
      let st: fs.Stats;
      try {
        st = fs.statSync(q);
      } catch {
        return;
      }
      if (st.isDirectory()) {
        for (const e of fs.readdirSync(q)) walk(path.join(q, e));
      } else m = Math.max(m, st.mtimeMs);
    };
    walk(p);
    return m;
  };
  /** Newest archived copy of `name` in `dir`: the archive entry's mtime, or 0 when none. */
  const archivedAt = (dir: string, name: string): number => {
    let m = 0;
    try {
      for (const d of fs.readdirSync(path.join(dir, ".archive"))) if (d.startsWith(`${name}-`) && /^\d{8}[T-]\d/.test(d.slice(name.length + 1))) m = Math.max(m, newest(path.join(dir, ".archive", d)), fs.statSync(path.join(dir, ".archive", d)).mtimeMs);
    } catch {
      // no archive here
    }
    return m;
  };
  // 1. archive anywhere -> archive everywhere the skill is still active and not newer than the archive (never delete)
  const archivedNames = new Set<string>();
  for (const l of locs) {
    try {
      for (const d of fs.readdirSync(path.join(l.dir, ".archive"))) {
        const m = /^(.+)-\d{8}[T-]\d{4,9}/.exec(d);
        if (m) archivedNames.add(m[1]!);
      }
    } catch {
      // no archive here
    }
  }
  for (const name of archivedNames) {
    const at = Math.max(...locs.map((l) => archivedAt(l.dir, name)));
    for (const l of locs) {
      const dir = path.join(l.dir, name);
      if (!fs.existsSync(path.join(dir, "SKILL.md"))) continue;
      if (newest(dir) > at) continue; // re-created after the archive: stays
      const ts = new Date().toISOString().replace(/[-:.]/g, "");
      const dest = path.join(l.dir, ".archive", `${name}-${ts}`);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.renameSync(dir, fs.existsSync(dest) ? `${dest}-${process.pid}` : dest);
    }
  }
  // 2. copy the newest version of each skill to every location that lacks it or holds an older one
  const names = new Set<string>();
  for (const l of locs) for (const n of skillNames(l.dir)) names.add(n);
  for (const name of [...names].sort()) {
    let best: { dir: string; m: number } | null = null;
    for (const l of locs) {
      const d = path.join(l.dir, name);
      if (!fs.existsSync(path.join(d, "SKILL.md"))) continue;
      const m = newest(d);
      if (!best || m > best.m) best = { dir: d, m };
    }
    if (!best) continue;
    for (const l of locs) {
      const dest = path.join(l.dir, name);
      if (dest === best.dir) continue;
      const exists = fs.existsSync(path.join(dest, "SKILL.md"));
      // B2: a skill archived in this folder stays archived (unless the source is newer than the archive)
      const at = archivedAt(l.dir, name);
      if (!exists && at > 0 && best.m <= at) continue;
      if (exists && newest(dest) >= best.m) continue;
      fs.mkdirSync(l.dir, { recursive: true });
      fs.cpSync(best.dir, dest, { recursive: true, force: true, preserveTimestamps: true });
      copied.push(name);
    }
  }
  // The aux runs as root on a Linux install while each agent runs as its own uid: the mirror inside an agent home
  // must belong to that agent or skill_manage (which writes to the shared folder) fails with EACCES.
  for (const l of locs) if (l.home && fs.existsSync(l.dir)) matchOwner(l.dir, l.home);
  return copied;
}

/**
 * D9: runs syncSharedSkills every `everyMs` (default 30 s) so a skill one agent saves reaches the shared folder and
 * every other agent's mirror promptly. The timer is unref'd. Returns a stop function. Errors go to `onError`.
 * v1.1.0 C8: `extra` runs on the same tick after the skills pass (owner_profile.ts mirror of <state>/owner/USER.md into
 * every home, design 1 M4: "reuses the startSkillsSync timer and home listing"); its errors go to `onError` too.
 */
export function startSkillsSync(sharedDir: string, agentHomesDir: string, onError: (e: unknown) => void = () => {}, everyMs = 30_000, extra?: () => void): () => void {
  const t = setInterval(() => {
    try {
      syncSharedSkills(sharedDir, agentHomesDir);
    } catch (err) {
      onError(err);
    }
    if (extra) {
      try {
        extra();
      } catch (err) {
        onError(err);
      }
    }
  }, everyMs);
  t.unref();
  return () => clearInterval(t);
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
