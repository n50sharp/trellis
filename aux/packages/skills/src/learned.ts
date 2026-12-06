// R125 (CHANGELOG.md row R125, Kheira v1.0.7; learned skills of D41 / D96): the learned skills of the app on the owner's pane,
// with their test status, and the words that tell the model to try them (run_skill) before it works by hand. The skill files
// are written by @trellis/mission learn/skillfile.ts: `learned: true`, `spoken_name`, `app_origins`, a "Test run:" line.
// Matching is by origin only: no app name or address appears in code.

import { readFile } from "node:fs/promises";
import path from "node:path";
import { matchOrigin } from "./driver.ts";
import { SKILL_FILE, learnedTestStatus, type Skill } from "./loader.ts";

export type LearnedStatus = "working" | "not working yet" | "untested";

export interface LearnedSkillRow {
  /** The skill's folder name (skill_view). */
  id: string;
  /** The spoken name run_skill takes. */
  name: string;
  app: string;
  status: LearnedStatus;
}

const LISTED_MAX = 30;
const ORDER: Record<LearnedStatus, number> = { working: 0, untested: 1, "not working yet": 2 };

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
/** One line, no angle brackets: a skill name may come from page words and goes into the prompt. */
const plain = (v: string, max = 80): string => v.replace(/[<>]/g, "").replace(/\s+/g, " ").trim().slice(0, max);

/** A learned skill records its app's exact origin (port included); a hand-edited "*." pattern still matches as a driver's does. */
function sameApp(pattern: string, origin: string): boolean {
  if (pattern.includes("*")) return matchOrigin(pattern, origin);
  try {
    return new URL(pattern).origin === origin;
  } catch {
    return false;
  }
}

async function statusOf(skill: Skill): Promise<LearnedStatus> {
  if (skill.learnedStatus) return skill.learnedStatus;
  return learnedTestStatus(await readFile(path.join(skill.path, SKILL_FILE), "utf8").catch(() => ""));
}

/**
 * The learned skills whose app_origins match the origin of `url` (http or https). R141: only the WORKING ones (their last test run on this
 * machine passed): an untested or not-working skill is not named to the agent, so it cannot be tried before hand work and confuse it.
 */
export async function learnedSkillsFor(skills: readonly Skill[], url: string): Promise<LearnedSkillRow[]> {
  let origin: string;
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return [];
    origin = u.origin;
  } catch {
    return [];
  }
  const rows: LearnedSkillRow[] = [];
  for (const s of skills) {
    const fm = s.frontmatter;
    if (fm["learned"] !== true) continue;
    const origins = Array.isArray(fm["app_origins"]) ? fm["app_origins"] : [fm["app_origins"]];
    if (!origins.some((p) => typeof p === "string" && sameApp(p, origin))) continue;
    const status = await statusOf(s);
    if (status !== "working") continue;
    rows.push({ id: s.name, name: text(fm["spoken_name"]) || s.name, app: text(fm["app_name"]), status });
  }
  return rows.sort((a, b) => ORDER[a.status] - ORDER[b.status] || a.name.localeCompare(b.name));
}

/** The note a turn carries when the owner's app has learned skills; "" when it has none. */
export function learnedSkillsBlock(list: readonly LearnedSkillRow[], host: string): string {
  if (list.length === 0) return "";
  return [
    `Learned skills of the app on the owner's screen (${plain(host)}):`,
    ...list.slice(0, LISTED_MAX).map((s) => `- "${plain(s.name)}" (${s.status === "untested" ? "not tested yet" : s.status})`),
    "Rule: check this list before you work by hand. When one of these skills fits the task, or a part of it, run it first with run_skill (the name as written above) in that app's pane. A working skill that fits is always tried first. Work by hand with pane_act only for what no skill covers, or after the skill failed.",
  ].join("\n");
}
