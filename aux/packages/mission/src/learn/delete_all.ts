// R141 (CHANGELOG R141, Cheng: "there are a lot of skills that I not sure it working. we need to delete all the skills and try to build a
// new set that work without causing confusion to the agents"): delete every learned skill, on this machine and (scope "all") on every
// machine of the realm, with a backup written first. Two ways in, one code path:
//   - Agent Chat: the owner asks, the agent calls app_learn action "delete_all"; the node asks the owner's approval on a card first
//     (aux-node wire_learn.ts); no page button (Cheng: agents do the work);
//   - POST /mission/api/learn/skills/delete-all {confirm: "delete all learned skills", scope?: "all"|"here"} for the orchestrator (learn/http.ts):
//     the exact words are required, so no stray request deletes anything.
// Order: backup of every learned skill folder (LearnService deps.backup; refuses without one), then each skill is archived (the archive keeps
// it too) and sharing is told (forget "all": the realm tombstones it, every machine that has that version archives it, an older copy never
// comes back). On the overlord the realm itself also marks every skill it holds as deleted (skills_sync.ts SkillSync.forgetAll), so skills
// made on other machines that this one never installed go too. A skill only one machine has and never shared is removed by calling the
// route on that machine.

import type { LearnService } from "./service.ts";
import { LearnError } from "./types.ts";

/** The words the delete-all route needs in `confirm`. */
export const DELETE_ALL_CONFIRM = "delete all learned skills";

/** The overlord's realm copy of the shared skills (skills_sync.ts SkillSync): every skill it holds is marked deleted. */
export interface RealmForgetAll {
  forgetAll(): Promise<number>;
}

export interface DeleteAllResult {
  deleted: string[];
  kept: Array<{ skill: string; reason: string }>;
  backup: string;
  scope: "all" | "here";
  /** Shared skills the realm marked deleted (overlord only). */
  realm: number;
  /** One plain answer for the owner. */
  message: string;
}

export async function deleteAllLearned(svc: Pick<LearnService, "deleteAll">, o: { scope?: unknown; realm?: RealmForgetAll | null } = {}): Promise<DeleteAllResult> {
  const scope = o.scope === undefined ? "all" : o.scope;
  if (scope !== "all" && scope !== "here") throw new LearnError("E_BAD_REQUEST", 'scope must be "all" (every machine) or "here" (this machine only)');
  const r = await svc.deleteAll(scope);
  const realm = scope === "all" && o.realm ? await o.realm.forgetAll().catch(() => 0) : 0;
  const where = scope === "all" ? "on this machine, and every machine that shares skills removes its copies at the next sync (about a minute)" : "on this machine only";
  const message = [
    r.deleted.length === 0 ? "There were no learned skills to delete." : `I deleted ${r.deleted.length} learned skill${r.deleted.length === 1 ? "" : "s"} ${where}.`,
    `A backup of every one was written first, to ${r.backup}; they are also kept in the skills archive.`,
    r.kept.length ? `${r.kept.length} could not be deleted and stay as they are: ${r.kept.map((k) => `${k.skill} (${k.reason})`).join("; ")}.` : "",
    "New skills are test-run as they are saved and are offered to the agents only once they work.",
  ].filter(Boolean).join(" ");
  return { ...r, scope, realm, message };
}
