// Propose a lesson to the overlord (spec 011 design decision 4; docs/spec/03-architecture.md 6.6, PRD E13-S02).
// Order: node item (scope fleet), memory_proposed appended to the ledger, then memory.propose sent. Never a
// direct fleet write: the overlord decides.
//
// v1.1.2 M12 fleet sharing (research/v1.1-memory-skills/06-v1.1.2-design.md decision 5; CHANGELOG R185 plan M12):
// - shareCheck: the privacy check before any fleet write. Only a lesson or a kept workflow skill; aux-sdk redact finds
//   nothing; no path or account; no term of a node-scope owner fact (owner, people, paths, accounts: privateTerms). Anything
//   else stays node scope.
// - proposeFleetMemory with item_id: an existing lesson is shared as it is (no second copy): memory_proposed carries
//   item_id, from_node (the source machine) and revision (its version here); the projection marks it shared (fleet_share)
//   and sets its scope fleet. memory.propose carries the same fields.
// - setFleetProposer: the minion wiring (aux-node wire_changes_minion.ts) hands in its fleet.send; aux-node background.ts
//   uses it when the daily `share` job ends. No sender (no fleet link): nothing leaves, the lessons wait.
// - fleetLessonEvent: how a minion adopts a curated fleet lesson (memory.items kind lesson): one memory_write add with
//   scope fleet, fleet_version, from_node, revision; the projection adopts one version once (memory/src/projection.ts).
// - keepHereEvent: "keep this lesson on this machine" sets scope node for good (fleet_share kept_here).
// - Skill share mark (shareHash / withShareMark / sharedSkillOk): the share job writes `fleet_share: <hash of the checked
//   SKILL.md>` under metadata of a kept workflow skill that passed; mission plan/skills_sync.ts sends only a skill whose
//   mark still equals the hash of its text, so a later edit is never shared unchecked.
// Sources: Kheira fleet/src/fleetmem/intake.ts (the overlord's rule check, unchanged), memory/src/pull.ts nodeDbFleetStore
// (idempotent by item_id + version, here through the ledger so a node.db rebuild keeps it), aux-sdk redact.ts
// redactSensitiveText (Hermes agent/redact.py, MIT).
import { createHash } from "node:crypto";
import { CoreError, generateUuidV7, type LedgerAppendEventInput } from "@trellis/aux-sdk";
import { redactSensitiveText } from "@trellis/aux-sdk";
import type { RememberInput, RememberResult } from "./remember.ts";
import type { Redacted } from "./redact.ts";

export type FleetSend = (msg: { kind: "memory.propose"; payload: Record<string, unknown> }) => Promise<unknown> | unknown;

export interface ProposeDeps {
  /** Makes the node item (scope fleet) of a new text; not needed when input.item_id names an existing item. */
  remember?: (input: RememberInput) => Promise<RememberResult>;
  send: FleetSend;
  redact: (text: string) => Redacted;
  append: (events: LedgerAppendEventInput[]) => Promise<unknown>;
}

export interface ProposeInput {
  text: string;
  agent_id: string;
  session_id?: string;
  sensitivity?: "public" | "internal" | "secret";
  source_event_ids: string[];
  /** M12: an existing lesson shared as it is (no copy is made). */
  item_id?: string;
  /** M12: the machine the lesson comes from. */
  from_node?: string;
  /** M12: the lesson's version on that machine (a newer one is proposed again). */
  revision?: number;
}

export async function proposeFleetMemory(deps: ProposeDeps, input: ProposeInput): Promise<{ proposal_id: string; item_id: string }> {
  const sensitivity = input.sensitivity ?? "internal";
  if (sensitivity === "secret") {
    throw new CoreError({ code: "E_POLICY_FORBID", message: "a secret item is never proposed to the fleet" });
  }
  const text = deps.redact(input.text).text;
  let itemId = input.item_id;
  if (itemId === undefined) {
    if (!deps.remember) throw new CoreError({ code: "E_BAD_REQUEST", message: "propose: a new text needs remember" });
    const item = await deps.remember({
      text,
      agent_id: input.agent_id,
      ...(input.session_id !== undefined ? { session_id: input.session_id } : {}),
      scope: "fleet",
      sensitivity,
      source_event_ids: input.source_event_ids,
    });
    itemId = item.item_id;
  }
  const proposal_id = generateUuidV7();
  const payload: Record<string, unknown> = {
    proposal_id,
    item_id: itemId,
    text,
    sensitivity,
    source_event_ids: input.source_event_ids,
    ...(input.from_node ? { from_node: input.from_node } : {}),
    ...(input.revision !== undefined ? { revision: input.revision } : {}),
  };
  await deps.append([
    { kind: "memory_proposed", agent_id: input.agent_id, session_id: input.session_id ?? null, sensitivity, payload },
  ] as LedgerAppendEventInput[]);
  await deps.send({ kind: "memory.propose", payload: { ...payload, scope: "fleet" } });
  return { proposal_id, item_id: itemId };
}

// --- v1.1.2 M12: who sends proposals to the overlord on this node ---

let proposer: FleetSend | null = null;
/** The minion wiring hands in fleet.send (null when it goes). */
export function setFleetProposer(fn: FleetSend | null): void {
  proposer = fn;
}
/** fleet.send for memory.propose on this node, or null when the node has no fleet link. */
export const fleetProposer = (): FleetSend | null => proposer;

// --- v1.1.2 M12: the privacy check ---

/** The daily background job that shares lessons and kept workflow skills (agent-runtime background/jobs/share.ts). */
export const SHARE_JOB = "share";
/** A lesson the check kept on this machine, at one revision (aux-node background.ts appends it; projection fleet_share). */
export const SHARE_CHECKED_KIND = "memory_share_checked";
/** payload.by of a minion's adopted fleet lesson. */
export const FLEET_BY = "fleet";

export type ShareVerdict = { ok: true } | { ok: false; reason: string };

export interface ShareItem {
  /** "lesson" or "skill" (a kept workflow skill); anything else is never shared. */
  kind: string;
  text: string;
  sensitivity?: string;
}

/** A node-scope fact (memory_facts subject + kind, the item's text). */
export interface PrivateFact {
  subject: string;
  kind?: string;
  text: string;
}

const PATH_RE = /(?:^|[\s"'`(=,;])(?:~|[A-Za-z]:)?[\\/][\w.@-]+[\\/][\w.@\\/-]*/g;
const EMAIL_RE = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const HANDLE_RE = /(?:^|\s)@[\w.-]{3,}/g;
const NUMBER_RE = /\b\d{5,}\b/g;
const NAME_RE = /\b[A-Z][A-Za-z'’-]{2,}\b/g;
/** Words that are never a private term by themselves (common words, the fact subjects' own names, days and months). */
const COMMON = new Set(
  (
    "the this that these those they them their there then than when where what which while with without from into onto " +
    "about after before always never often usually prefers prefer likes like lives works uses use used using wants want " +
    "owner owners user users people person persons path paths account accounts machine machines project projects name " +
    "names email emails timezone lesson lessons fact facts note notes kheira agent agents assistant fleet node skill skills " +
    "monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september " +
    "october november december morning evening today tomorrow yesterday please also every each some most more less and but " +
    "for not you your his her its our has have had was were are is be been being does did do can could should would will"
  ).split(" "),
);

const termOk = (t: string): boolean => t.length >= 3 && !COMMON.has(t.toLowerCase());

/** The terms of node-scope owner facts that must never leave the machine: names, paths, accounts, handles, long numbers. */
export function privateTerms(facts: readonly PrivateFact[]): string[] {
  const out = new Set<string>();
  const add = (t: string): void => {
    const v = t.trim().replace(/['’]s$/i, "").replace(/[.,;:!?)"'`]+$/, "").toLowerCase();
    if (termOk(v)) out.add(v);
  };
  for (const f of facts) {
    if (f.subject === "lesson") continue;
    for (const w of f.subject.split(/[\s_.:-]+/)) add(w);
    const text = typeof f.text === "string" ? f.text : "";
    for (const re of [PATH_RE, EMAIL_RE, HANDLE_RE, NUMBER_RE, NAME_RE]) for (const m of text.matchAll(re)) add(m[0]);
  }
  return [...out].sort();
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** True when `term` appears in `lower` as a whole word (a path, account or handle: as a part). */
function mentions(lower: string, term: string): boolean {
  if (/^[a-z0-9]+$/.test(term)) return new RegExp(`(?<![a-z0-9])${escapeRe(term)}(?![a-z0-9])`).test(lower);
  return lower.includes(term);
}

/**
 * M12: may this item go to the fleet? Only a lesson or a kept workflow skill, not secret; the aux-sdk redact finds nothing;
 * no path or account; no term of a node-scope owner fact. The reason is plain words and never quotes the private term.
 */
export function shareCheck(item: ShareItem, o: { privateTerms?: readonly string[]; redact?: (text: string) => string } = {}): ShareVerdict {
  if (item.kind !== "lesson" && item.kind !== "skill") return { ok: false, reason: "only lessons and kept workflow skills are shared" };
  if (item.sensitivity === "secret") return { ok: false, reason: "it is marked secret" };
  const text = typeof item.text === "string" ? item.text : "";
  if (!text.trim()) return { ok: false, reason: "it is empty" };
  if ((o.redact ?? ((t: string) => redactSensitiveText(t)))(text) !== text) return { ok: false, reason: "it holds something that looks like a key or a password" };
  if (new RegExp(PATH_RE.source).test(text)) return { ok: false, reason: "it names a path on this machine" };
  if (new RegExp(EMAIL_RE.source).test(text) || new RegExp(HANDLE_RE.source).test(text)) return { ok: false, reason: "it names an account" };
  const lower = text.toLowerCase();
  for (const t of o.privateTerms ?? []) {
    if (t && mentions(lower, t.toLowerCase())) return { ok: false, reason: "it names something from the owner's private facts" };
  }
  return { ok: true };
}

// --- v1.1.2 M12: a minion adopts a fleet lesson; the owner keeps one here ---

const factKind = (itemId: string): string => `fleet:${itemId.toLowerCase().replace(/[^a-z0-9_.:-]/g, "-")}`.slice(0, 64);

/**
 * The memory_write a minion appends to adopt one curated fleet lesson (memory.items, kind lesson), or null when it is not one
 * (or holds a key: the overlord refuses those, this is the second look). The projection adopts each fleet version once.
 */
export function fleetLessonEvent(raw: unknown): LedgerAppendEventInput | null {
  if (!raw || typeof raw !== "object") return null;
  const it = raw as Record<string, unknown>;
  const itemId = typeof it.item_id === "string" ? it.item_id.trim() : "";
  const version = it.version;
  const text = typeof it.text === "string" ? it.text : "";
  if (it.kind !== "lesson" || !itemId || typeof version !== "number" || !Number.isSafeInteger(version) || version < 1 || !text.trim()) return null;
  if (redactSensitiveText(text) !== text) return null;
  const from = typeof it.from_node === "string" ? it.from_node : typeof it.source_node === "string" ? it.source_node : "";
  const revision = typeof it.revision === "number" && Number.isSafeInteger(it.revision) ? it.revision : version;
  return {
    kind: "memory_write",
    sensitivity: "internal",
    payload: {
      item_id: itemId,
      op: "add",
      scope: "fleet",
      sensitivity: "internal",
      text,
      ...(typeof it.valid_from === "string" ? { valid_from: it.valid_from } : {}),
      source_event_ids: [],
      fleet_version: version,
      revision,
      ...(from ? { from_node: from.slice(0, 120) } : {}),
      by: FLEET_BY,
      subject: "lesson",
      kind: factKind(itemId),
    },
  } as LedgerAppendEventInput;
}

/** "Keep this lesson on this machine": scope node for good (the share job never offers it again). */
export function keepHereEvent(itemId: string, agentId?: string | null): LedgerAppendEventInput {
  return {
    kind: "memory_write",
    ...(agentId ? { agent_id: agentId } : {}),
    sensitivity: "internal",
    payload: { item_id: itemId, op: "update", scope: "node", keep_here: true, by: "owner" },
  } as LedgerAppendEventInput;
}

// --- v1.1.2 M12: the share mark of a kept workflow skill ---

const MARK_LINE_RE = /^[ \t]+fleet_share:[^\r\n]*\r?\n/m;

/** SKILL.md without its share mark line. */
export function withoutShareMark(md: string): string {
  return md.replace(MARK_LINE_RE, "");
}

/**
 * The hash the share mark holds: of SKILL.md as it was checked, without the mark and without the front matter's version
 * line (skills/src/skills.ts patch bumps it when the mark is written; a version alone changes nothing that is shared).
 */
export function shareHash(md: string): string {
  const bare = withoutShareMark(md).replace(/^---\r?\n[\s\S]*?\r?\n---/, (fm) => fm.replace(/^[ \t]*version:[^\r\n]*\r?\n/gm, ""));
  return createHash("sha256").update(bare).digest("hex").slice(0, 32);
}

/** The mark in SKILL.md's metadata, or null. */
export function shareMarkOf(md: string): string | null {
  return /^[ \t]+fleet_share:[ \t]*([0-9a-f]{32})[ \t]*$/m.exec(md)?.[1] ?? null;
}

/** SKILL.md with the mark set under metadata (null: removed). Null when the text has no front matter to hold it. */
export function withShareMark(md: string, mark: string | null): string | null {
  const bare = withoutShareMark(md);
  if (mark === null) return bare;
  const fm = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(bare);
  if (!fm) return null;
  const start = fm[0].indexOf("\n") + 1;
  const body = fm[1]!;
  const meta = /^metadata:[ \t]*\r?$/m.exec(body);
  const line = `  fleet_share: ${mark}`;
  const nextBody = meta ? `${body.slice(0, meta.index + meta[0].length)}\n${line}${body.slice(meta.index + meta[0].length)}` : `${body}\nmetadata:\n${line}`;
  return bare.slice(0, start) + nextBody + bare.slice(start + body.length);
}

/** A kept workflow skill whose mark still equals its text: it may travel (plan/skills_sync.ts). */
export function sharedSkillOk(md: string): boolean {
  const mark = shareMarkOf(md);
  if (mark === null || mark !== shareHash(md)) return false;
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(md)?.[1] ?? "";
  return /^[ \t]+created_by:[ \t]*workflow[ \t]*$/m.test(fm) && !/^[ \t]+candidate:[ \t]*true[ \t]*$/m.test(fm);
}
