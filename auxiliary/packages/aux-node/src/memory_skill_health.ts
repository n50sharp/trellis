// Skill health and the skill side of the memory service: skill.health (the chat tool skill_health), skill.in_use,
// memory.owner_change (applies a queued owner change to a skill), skill.health_facts and skill.health_review.
// Specification references: docs/78-v110-design.md 1 M1, 5.3, 6.2, 6.4, 6.9.

import fs from "node:fs";
import path from "node:path";

import { CoreError } from "@trellis/aux-sdk";
import type { LedgerEvent } from "@trellis/aux-sdk";
import { SkillStore } from "@trellis/skills";

import { changeRef, parseRef, skillRef } from "../../mission/src/memory/refs.ts";
import { redactSensitiveText } from "../../aux-sdk/src/redact.ts";
import type { SkillHealthReviewPayload } from "../../aux-sdk/src/types.ts";
import { skillFailures, skillRun, skillRuns, whatChanged, type SkillHealthRow, type SkillRunRow, type SkillWrite } from "../../memory/src/skill_runs.ts";
import { MAX_REVIEWS_PER_PASS, type SkillReviewFacts } from "../../skills/src/health_review.ts";

import type { MemoryService } from "./memory.ts";
import { actingFor, agentAppend, BACKGROUND_WRITER, backgroundOnly, bad, obj, optInt, optStr, readEvents, reqStr, stampBy } from "./memory_history.ts";

/** skill_health_review actions (aux-sdk types.ts SkillHealthAction). */
const HEALTH_ACTIONS: ReadonlySet<string> = new Set(["repair", "rollback", "relearn", "retire", "wait", "needs_attention"]);

/** bus skill.in_use {skill} (background only): whether a risky change to that skill must wait (design 6.4). */
export function skillInUse(svc: MemoryService, caller: string, params: unknown): { in_use: boolean } {
  const m = "skill.in_use";
  backgroundOnly(caller, m);
  const skill = reqStr(obj(params, m), "skill", m);
  return { in_use: svc.inUse(`skill:${skill}`) };
}

/** A queued owner change (design 6.5: risky ones wait until the thing is not in use). */
export async function queueOwnerChange(svc: MemoryService, agent: string, ref: string, what: string): Promise<{ text: string; job_id: string; queued: true }> {
  const queue = svc.ownerQueue();
  if (!queue) throw new CoreError({ code: "E_UNAVAILABLE", message: "Background work is not running on this machine, so nothing was changed. Try again later.", retryable: true });
  const jobId = await queue.enqueueOwnerChange({ for_agent: agent, ref });
  svc.kick();
  return { text: `I will do it as soon as ${what} is not in use; you will see it under Changes made in the background (${changeRef(jobId)}).`, job_id: jobId, queued: true };
}

export async function skillStore(svc: MemoryService, agent: string, by?: string): Promise<SkillStore> {
  const home = await svc.home(agent);
  return new SkillStore({ home, append: agentAppend(svc, agent, by) });
}

/** The skill_health row of a skill (skill_health projection), or undefined. */
export function healthRow(svc: MemoryService, skill: string): Record<string, unknown> | undefined {
  return svc.db.stmt("SELECT * FROM skill_health WHERE skill = ?").get(skill) as Record<string, unknown> | undefined;
}

/** bus skill.health {action: status|try_again|rollback|repair|relearn|retire, skill}: the chat tool skill_health. */
export async function skillHealth(svc: MemoryService, caller: string, params: unknown): Promise<{ text: string; [k: string]: unknown }> {
  const m = "skill.health";
  const p = obj(params, m);
  const { agent, by } = actingFor(caller, p, m);
  const raw = reqStr(p, "skill", m);
  const skill = raw.startsWith("skill:") ? raw.slice(6) : raw;
  const ref = parseRef(skillRef(skill));
  if (!ref || ref.kind !== "skill") throw bad(`${m}: skill must be a skill name from the list or the Memory page`);
  const action = p.action;
  const h = healthRow(svc, skill);
  if (action === "status") {
    if (!h) return { text: `${skill}: no runs recorded yet.`, skill };
    const held = typeof h.held_since === "string" && h.held_since !== "";
    const parts = [`${skill}: ${String(h.state)}`, `${Number(h.good_runs ?? 0)} of ${Number(h.runs ?? 0)} runs worked`];
    if (h.last_run_at) parts.push(`last run ${String(h.last_run_at)}`);
    if (held) parts.push(`on hold since ${String(h.held_since)} (it failed the same way twice); say "try again" to lift the hold`);
    if (Number(h.retired ?? 0) === 1) parts.push("retired");
    if (h.cause) parts.push(`cause: ${String(h.cause)}`);
    return { text: parts.join(", "), skill, health: h };
  }
  if (action === "try_again") {
    if (!h || !(typeof h.held_since === "string" && h.held_since !== "")) return { text: `${skill} is not on hold; it runs as usual.`, skill };
    const payload: Record<string, unknown> = { skill, reason: "owner_try_again", ...(typeof h.hold_fp === "string" ? { fp: h.hold_fp } : {}), by: by ?? "owner" };
    const [rec] = await svc.opts.append([{ kind: "skill_hold_lifted", agent_id: agent, session_id: optStr(p, "session_id", m) ?? null, sensitivity: "internal", payload } as never]);
    svc.kick();
    return { text: `The hold on ${skill} is lifted: it will be tried once more.`, skill, event_id: (rec as { event_id?: string } | undefined)?.event_id };
  }
  if (action === "rollback" || action === "repair" || action === "relearn" || action === "retire") return queueOwnerChange(svc, agent, `${skillRef(skill)} ${action}`, skill);
  throw bad(`${m}: action must be status, try_again, rollback, repair, relearn or retire`);
}

/**
 * bus memory.owner_change {agent, ref, job_id} (background only): applies one queued owner change when the skill is not in
 * use (design 6.4: re-check in use right before the write; a skill in use answers `waiting` and nothing is written).
 * restore = back from `.archive` (one skill_write create), retire = SkillStore archive (one skill_write archive),
 * undo <job> = the opposite of an earlier restore / retire. Rollback runs in the background agent through learn.health_rollback
 * ; repair and re-learn need the owner (they are listed, never guessed).
 */
export async function applyOwnerChange(svc: MemoryService, caller: string, params: unknown): Promise<{ status: "applied" | "waiting" | "needs_attention" | "skipped"; line: string }> {
  const m = "memory.owner_change";
  backgroundOnly(caller, m);
  const p = obj(params, m);
  const { agent, by } = actingFor(caller, p, m);
  let ref = reqStr(p, "ref", m).trim();
  const undo = /^undo (\S+)$/.exec(ref);
  if (undo) {
    const row = svc.db.stmt("SELECT ref FROM bg_jobs WHERE job_id = ?").get(undo[1]!) as { ref: string } | undefined;
    const was = row ? /^skill:(\S+) (restore|retire)$/.exec(row.ref) : null;
    if (!was) return { status: "needs_attention", line: `cannot undo ${undo[1]} by itself (${row?.ref ?? "unknown change"}): tell me what to put back` };
    ref = `skill:${was[1]} ${was[2] === "restore" ? "retire" : "restore"}`;
  }
  const sm = /^skill:(\S+) (restore|retire|repair|relearn|rollback)$/.exec(ref);
  if (!sm) return { status: "skipped", line: `unknown owner change: ${ref}` };
  const name = sm[1]!;
  const act = sm[2]!;
  if (svc.inUse(`skill:${name}`)) return { status: "waiting", line: `${name} is in use` };
  if (act === "repair" || act === "relearn") return { status: "needs_attention", line: `${name}: to ${act === "repair" ? "repair" : "re-learn"} it, show it again on the Learned skills page (Watch me)` };
  if (act === "rollback") return { status: "skipped", line: `${name}: rollback runs as health_rollback` };
  const store = await skillStore(svc, agent, by);
  if (act === "retire") {
    const rows = await store.rows();
    if (!rows.some((r) => r.name === name && r.state === "active")) return { status: "skipped", line: `${name} is not active; nothing to retire` };
    await store.manage({ action: "archive", name } as never);
    svc.kick();
    return { status: "applied", line: `retired skill ${name} (moved to the archive; files kept)` };
  }
  const archived = (await store.rows()).filter((r) => r.name === name && r.state === "archived").sort((a, b) => a.path.localeCompare(b.path));
  const last = archived[archived.length - 1];
  if (!last) return { status: "skipped", line: `${name} is not in the archive` };
  const root = path.dirname(path.dirname(last.path));
  const dest = path.join(root, name);
  if (fs.existsSync(dest)) return { status: "needs_attention", line: `${name}: a skill with that name is already there; nothing was moved` };
  // one ledgered write before the files change (SkillStore's rule), then one atomic rename back out of .archive
  await stampBy(svc.opts.append, by)([{ kind: "skill_write", agent_id: agent, session_id: null, sensitivity: "internal", payload: { skill: name, op: "create", why: "restored from the archive by the owner", from: path.relative(root, last.path).split(path.sep).join("/") } } as never]);
  fs.renameSync(last.path, dest);
  svc.kick();
  return { status: "applied", line: `restored skill ${name} from the archive` };
}

// ---- the background skill-health review (design 5.3, 6.2, 6.9) ----

/** skill_write events of one skill with seq > fromSeq (one filtered core read; none when node.db saw no skill_write since). */
async function skillWrites(svc: MemoryService, skill: string, fromSeq: number): Promise<Array<SkillWrite & { seq: number }>> {
  const any = svc.db.stmt("SELECT seq FROM ledger_events WHERE kind = 'skill_write' AND seq > ? ORDER BY seq LIMIT 1").get(fromSeq) as { seq: number | bigint } | undefined;
  if (any === undefined) return [];
  const from = Number(any.seq);
  const events = await readEvents(svc.opts.read, from, 500, { kinds: ["skill_write"] }, 1000);
  const out: Array<SkillWrite & { seq: number }> = [];
  for (const ev of events) {
    const pl = (ev.payload ?? {}) as Record<string, unknown>;
    if (ev.kind !== "skill_write" || pl.skill !== skill || typeof pl.op !== "string") continue;
    const by = typeof pl.by === "string" && pl.by !== "" ? pl.by : ev.agent_id ?? undefined;
    out.push({ seq: ev.seq, op: pl.op, at: ev.ts, ...(by ? { by } : {}), ...(typeof pl.version === "number" ? { version: pl.version } : {}) });
  }
  return out;
}

/** The head of the skill's SKILL.md in the home of the agent that ran it, and its learned step count; nothing when not found. */
async function skillText(svc: MemoryService, agent: string | null, skill: string): Promise<{ head?: string; steps?: number }> {
  if (!agent || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(skill)) return {};
  try {
    const text = await fs.promises.readFile(path.join(await svc.home(agent), "skills", skill, "SKILL.md"), "utf8");
    const out: { head?: string; steps?: number } = { head: redactSensitiveText(text.slice(0, 400)) };
    const block = /```json trellis-learned\s*\n([\s\S]*?)```/.exec(text)?.[1];
    if (block) {
      const steps = (JSON.parse(block) as { steps?: unknown }).steps;
      if (Array.isArray(steps)) out.steps = steps.length;
    }
    return out;
  } catch {
    return {};
  }
}

/** One skill's review facts from the skill_health projection (skill_runs.ts skillHealth / whatChanged / skillFailures). */
async function reviewFacts(svc: MemoryService, h: SkillHealthRow): Promise<SkillReviewFacts> {
  const skill = h.skill;
  const B = skillRun(svc.db, h.first_bad_run!) as (SkillRunRow & { agent_id?: string | null }) | undefined;
  const G = h.last_good_run ? skillRun(svc.db, h.last_good_run) : undefined;
  const runs = skillRuns(svc.db, skill);
  const since = B ? runs.filter((r) => Number(r.seq) >= Number(B.seq)) : [];
  const uniq = (xs: Array<string | null | undefined>): string[] => [...new Set(xs.filter((x): x is string => typeof x === "string" && x !== ""))];
  const writes = await skillWrites(svc, skill, Number(G?.seq ?? B?.seq ?? 0));
  const between = G && B ? writes.filter((w) => w.seq > Number(G.seq) && w.seq <= Number(B.seq)) : [];
  const after = B ? writes.filter((w) => w.seq > Number(B.seq)) : [];
  const edits = between.filter((w) => w.op !== "archive" && w.op !== "create");
  const edit = edits[edits.length - 1];
  const firstJudged = runs.find((r) => r.judged !== "");
  const text = await skillText(svc, B?.agent_id ?? null, skill);
  const missing = new Set(since.filter((r) => r.judged === "bad" && Number(r.missing_target) === 1 && r.failed_step !== null && r.failed_step !== undefined).map((r) => r.failed_step));
  return {
    skill,
    state: h.state,
    first_bad_run: h.first_bad_run!,
    first_bad_at: B?.at ?? null,
    last_good_at: G?.at ?? null,
    first_run_at: firstJudged?.at ?? null,
    changes: G && B ? whatChanged(G, B, between) : [],
    edit: edit ? { at: edit.at, by: edit.by ?? null } : null,
    // every skill write keeps the replaced version first (skills versions.ts keepBefore, repair.ts keptStepsPath)
    older_version: !!G && !!B && (edits.length > 0 || (G.steps_version != null && B.steps_version != null && G.steps_version !== B.steps_version)),
    steps_total: text.steps ?? null,
    steps_missing: missing.size,
    machines_failing: uniq(since.filter((r) => r.judged === "bad").map((r) => r.machine)),
    machines_working: uniq(since.filter((r) => r.judged === "good").map((r) => r.machine)),
    repaired: after.some((w) => w.op !== "archive" && w.op !== "create" && w.op !== "rollback"),
    failures: skillFailures(svc.db, skill).map((f) => ({ count: f.count, error_text: f.error_text, failed_step: f.failed_step, failed_step_text: f.failed_step_text, first_at: f.first_at, last_at: f.last_at })),
    good_error: null,
    bad_error: B?.error_text ?? null,
    skill_head: text.head ?? null,
  };
}

/**
 * bus skill.health_facts {skill?, limit?} (background only): the review facts of the skills whose first bad run has no review
 * yet (broken_after_working, then never_worked; retired skills never), at most `limit` (default MAX_REVIEWS_PER_PASS).
 */
export async function healthFacts(svc: MemoryService, caller: string, params: unknown): Promise<{ facts: SkillReviewFacts[] }> {
  const m = "skill.health_facts";
  backgroundOnly(caller, m);
  const p = obj(params, m);
  const raw = optStr(p, "skill", m);
  const one = raw?.startsWith("skill:") ? raw.slice(6) : raw;
  const limit = optInt(p, "limit", m, 50) ?? MAX_REVIEWS_PER_PASS;
  const rows = svc.db
    .stmt(
      "SELECT * FROM skill_health WHERE state IN ('broken_after_working', 'never_worked') AND retired = 0 AND first_bad_run IS NOT NULL " +
        "AND (review_for IS NULL OR review_for <> first_bad_run)" +
        (one !== undefined ? " AND skill = ?" : "") +
        " ORDER BY CASE state WHEN 'broken_after_working' THEN 0 ELSE 1 END, updated_at, skill LIMIT ?",
    )
    .all(...(one !== undefined ? [one] : []), BigInt(limit)) as unknown as SkillHealthRow[];
  const facts: SkillReviewFacts[] = [];
  for (const h of rows) facts.push(await reviewFacts(svc, h));
  return { facts };
}

/**
 * bus skill.health_review {skill, first_bad_run, cause, action, why?, by} (background only): one skill_health_review event (the
 * projection copies it into skill_health.cause / action). A review of a streak that is over is not written ({stale: true}).
 */
export async function healthReview(svc: MemoryService, caller: string, params: unknown): Promise<{ event_id?: string; stale?: true }> {
  const m = "skill.health_review";
  backgroundOnly(caller, m);
  const p = obj(params, m);
  const skill = reqStr(p, "skill", m);
  const firstBad = reqStr(p, "first_bad_run", m);
  const action = reqStr(p, "action", m);
  if (!HEALTH_ACTIONS.has(action)) throw bad(`${m}: action must be one of ${[...HEALTH_ACTIONS].join(", ")}`);
  const by = reqStr(p, "by", m);
  if (by !== "rules" && by !== "model") throw bad(`${m}: by must be rules or model`);
  const h = healthRow(svc, skill);
  if (!h || h.first_bad_run !== firstBad) return { stale: true };
  const why = optStr(p, "why", m);
  // The cause and why may quote error text or a model answer; they show on the owner's pages
  const payload: SkillHealthReviewPayload = {
    skill,
    first_bad_run: firstBad,
    cause: redactSensitiveText(reqStr(p, "cause", m)).slice(0, 200),
    action: action as SkillHealthReviewPayload["action"],
    ...(why ? { why: redactSensitiveText(why).slice(0, 300) } : {}),
    by,
  };
  const [rec] = await svc.opts.append([{ kind: "skill_health_review", agent_id: BACKGROUND_WRITER, session_id: null, sensitivity: "internal", payload } as never]);
  svc.kick();
  return { event_id: (rec as { event_id?: string } | undefined)?.event_id };
}
