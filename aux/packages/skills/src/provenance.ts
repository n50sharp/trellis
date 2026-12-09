// v1.1.0 C5 (docs/78-v110-design.md 1 M5 "Life cycle hooks" and "Migration", 2 C5): who made each skill.
// Ported from Hermes Agent (MIT) tools/skill_provenance.py: the write origin is a context value (Python ContextVar, here
// node:async_hooks AsyncLocalStorage) set around a piece of work, so a skill created inside it is stamped with that origin
// without passing it through every call. Hermes has two origins ("foreground" / "background_review"); Kheira has the
// design's seven `created_by` values: the post-turn review sets `review` (agent-runtime/src/review.ts runReview), Watch/Learn
// and explore set `learn` (with no origin set, a create whose frontmatter says `learned: true` / `explore_method: true` is
// `learn` too: see createOrigin), adopt sets `fleet` (adopt.ts), installStarterSkills sets `starter` (aux-node/src/skills_home.ts),
// and anything else (a normal agent turn) is `agent`.
//
// The stamp is made when SkillStore.manage("create") returns. skills.ts is not this card's file, so the hook is installed
// here on SkillStore.prototype.manage, once per process (see the C5 Trail learning: a card that owns skills.ts should move
// the three lines into SkillStore.create and delete installCreateHook). The sidecar write is queued, never awaited by the
// tool call, so a create inside a turn is not slower (design 6.1).
import { AsyncLocalStorage } from "node:async_hooks";
import path from "node:path";
import { SkillStore, type ManageArgs, type ManageResult } from "./skills.ts";
import { recordCreated, usageFile, type CreatedBy } from "./usage.ts";
import { parseYaml, splitFrontmatter } from "./yaml.ts";

/** The origin of a skill write: every created_by value except `unknown`, which is only ever inferred. */
export type WriteOrigin = Exclude<CreatedBy, "unknown">;

const origin = new AsyncLocalStorage<WriteOrigin>();

/** Runs `fn` with `o` as the write origin of every skill it creates (Hermes set_current_write_origin / reset). */
export function withWriteOrigin<T>(o: WriteOrigin, fn: () => T): T {
  return origin.run(o, fn);
}

/** The write origin here: `agent` outside any withWriteOrigin (Hermes get_current_write_origin, default foreground). */
export function currentWriteOrigin(): WriteOrigin {
  return origin.getStore() ?? "agent";
}

/** True inside the post-turn review (Hermes is_background_review). */
export function isReviewWrite(): boolean {
  return currentWriteOrigin() === "review";
}

/** A skill Watch/Learn or explore made says so in its frontmatter (`learned: true` / `explore_method: true`). */
function isLearnedFrontmatter(fm: Record<string, unknown>): boolean {
  return fm["learned"] === true || fm["explore_method"] === true;
}

/** The frontmatter of the content a create writes, or {} when it has none or it does not parse. */
function contentFrontmatter(content: string | undefined): Record<string, unknown> {
  const split = content ? splitFrontmatter(content.replace(/^\uFEFF/, "")) : null;
  if (!split) return {};
  try {
    return parseYaml(split.yaml);
  } catch {
    return {};
  }
}

/**
 * Who makes a skill with this content here: the origin set by withWriteOrigin wins; with none set, content that says
 * `learned: true` / `explore_method: true` is `learn` (aux-node wire_learn.ts learnStorePort.create, used by Watch/Learn
 * and explore, calls manage without an origin), anything else an agent turn.
 */
export function createOrigin(content: string | undefined): WriteOrigin {
  const set = origin.getStore();
  if (set) return set;
  return isLearnedFrontmatter(contentFrontmatter(content)) ? "learn" : "agent";
}

const HOOKED = Symbol.for("trellis.skills.provenance.createHook");

/** Stamps created_by (the current write origin) in the sidecar of the folder a create wrote to. Idempotent. */
export function installCreateHook(): void {
  const proto = SkillStore.prototype as unknown as Record<symbol | string, unknown>;
  if (proto[HOOKED]) return;
  const manage = SkillStore.prototype.manage;
  SkillStore.prototype.manage = async function (this: SkillStore, a: ManageArgs): Promise<ManageResult> {
    const by = a.action === "create" ? createOrigin(a.content) : "agent"; // read before the first await, in the caller's context
    const r = await manage.call(this, a);
    if (a.action === "create") {
      // the store's own clock (tests pass one); private in skills.ts, read the same way as SkillsOptions.now
      const now = (this as unknown as { opts?: { now?: () => Date } }).opts?.now?.() ?? new Date();
      void recordCreated(usageFile(path.dirname(r.path)), r.skill, by, now).catch(() => {});
    }
    return r;
  };
  proto[HOOKED] = true;
}
installCreateHook();

/** What the migration knows besides the skill itself (design 1 M5 "Migration"). */
export interface CreatedByHints {
  /** Names in the starter manifest (`<shared skills>/.starter-installed.json`). */
  starter?: ReadonlySet<string>;
  /** Names first written by adopt (ledger actor `fleet:*`, or the adopt lock). */
  fleet?: ReadonlySet<string>;
  /** Who wrote each skill first in the ledger: the curation lane (`review`) or an agent turn (`agent`). */
  firstWrite?: ReadonlyMap<string, "review" | "agent" | "fleet">;
}

/** A ledger event as the migration reads it: `skill_write` with the skill name, and whatever says who wrote it. */
export interface LedgerWrite {
  kind: string;
  actor?: string;
  lane?: string;
  payload?: { skill?: unknown; op?: unknown; actor?: unknown; lane?: unknown; origin?: unknown } | Record<string, unknown>;
}

/**
 * The first `skill_write` of each skill in ledger order: adopt (actor `fleet:...`) -> fleet, the curation lane or a review
 * origin -> review, else an agent turn -> agent. Later writes (patches) never change who made it.
 */
export function creatorsFromLedger(events: Iterable<LedgerWrite>): Required<Pick<CreatedByHints, "fleet" | "firstWrite">> {
  const firstWrite = new Map<string, "review" | "agent" | "fleet">();
  const fleet = new Set<string>();
  for (const e of events) {
    if (e.kind !== "skill_write") continue;
    const p = (e.payload ?? {}) as Record<string, unknown>;
    const skill = typeof p.skill === "string" ? p.skill : "";
    if (!skill || firstWrite.has(skill)) continue;
    const actor = String(e.actor ?? p.actor ?? "");
    const lane = String(e.lane ?? p.lane ?? "");
    const by = actor.startsWith("fleet:") ? "fleet" : lane === "curation" || p.origin === "review" ? "review" : "agent";
    firstWrite.set(skill, by);
    if (by === "fleet") fleet.add(skill);
  }
  return { fleet, firstWrite };
}

/**
 * created_by for a skill that has none in its sidecar (written before C5), in the design's order: starter manifest ->
 * starter, `learned: true` (or an exploring method) -> learn, adopt -> fleet, first ledger write -> review or agent, else
 * unknown (never archived).
 */
export function inferCreatedBy(skill: { name: string; frontmatter: Record<string, unknown> }, hints: CreatedByHints): CreatedBy {
  if (hints.starter?.has(skill.name)) return "starter";
  if (isLearnedFrontmatter(skill.frontmatter)) return "learn";
  if (hints.fleet?.has(skill.name)) return "fleet";
  return hints.firstWrite?.get(skill.name) ?? "unknown";
}
