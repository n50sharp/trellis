// R134 SRC-3 (Kheira v1.0.8): "use source code <folder>" in Agent Chat.
// Design: docs/design/2026-12-06-r134-use-source-code.md (sections 2 and 5, card 7 of section 7).
//   - matchSource: the small matcher, in code (the model is not trusted to start it), beside matchExplore (D73).
//   - createSourceChat: which app (the pane the owner looks at / the only one / ask) -> check the folder -> ONE approval card with the
//     plain numbers -> only after yes: look at the live app, read the code (learn/source/extract.ts), make and test the skills
//     (learn/source/make.ts draftSourceSkills) with progress lines -> ONE review card.
//   - createSourceReviews: the review card. It has the SAME shape as the Learn API card (LearnReview / LearnReviewMessage /
//     LearnReviews of assist/learn_review.ts), so the page's Keep / Drop / Rename / Save buttons and its HTTP route draw and drive it
//     without a second card. Save -> this machine (saveSourceSkills) -> sharing (skills sync) -> the owner is told what happened.
// Reused, not rewritten: explore_chat.ts (splitCanvasHint, chooseExplorePane, ExplorePaneRow: one matcher pattern, one pane choice),
// learn/ops_review.ts (the card's data shape, Keep/Drop/Rename rules and wording), learn/source/* (SRC-1 reader, SRC-2 skills).
// From Hermes Agent (MIT) tools/skills_guard.py format_scan_report: the compact "verdict line, then one line per finding" report is the
// model for the "Left out" rows (name - why). Hermes has no chat flow to copy.

import os from "node:os";
import { LearnError, type LearnedApp } from "../learn/types.ts";
import type { SeedList } from "../learn/seed.ts";
import { extractFacts } from "../learn/source/extract.ts";
import type { IntakeResult, SourceFacts } from "../learn/source/facts.ts";
import { intakeRepo } from "../learn/source/intake.ts";
import { draftSourceSkills, saveSourceSkills, type SourceDraft, type SourceMakeDeps, type SourceMakeInput, type SourceRow, type SourceSaved } from "../learn/source/make.ts";
import type { LearnReview, LearnReviewMessage, ReviewOp } from "../learn/ops_review.ts";
import { chooseExplorePane, splitCanvasHint, SOURCE_ASK, type ExplorePaneRow } from "./explore_chat.ts";
import type { LearnReviews } from "./learn_review.ts";

// ---- the matcher ------------------------------------------------------------------------------------------------------------------

const QUESTION_START = /^\s*(what|why|how|does|do|is|are|can you tell|could you explain)\b/i;
/** "stop using source code", "do not use source code /x": not a request to start one. */
const NOT_NOW = /^\s*(stop|cancel|end|quit|abort|don'?t|do not|never|no longer|please stop|please don'?t)\b|\b(stop|cancel|quit) (using|reading)\b|\bnot (to )?use\b/i;
/** A folder path as the owner types it: absolute, a drive letter, ~/ or ./ */
const PATH_START = /^(?:[A-Za-z]:[\\/]|~(?:[\\/]|$)|\.{1,2}[\\/]|[\\/])/;
const LINK_WORDS = /\b(?:of|at|from|in|inside|under|folder|repo|repository|directory|path)\s*$/i;
const squash = (s: string): string => s.replace(/\s+/g, " ").trim();

export interface SourceMatch {
  /** The folder the owner named; missing when the words name none. A path with spaces needs quotes. */
  path?: string;
  /** The rest of the sentence (the app's name may be in it). */
  rest: string;
}

/** Does this chat message ask Kheira to use an app's source code? Pure words, no I/O. */
export function matchSource(text: unknown): SourceMatch | null {
  if (typeof text !== "string") return null;
  const t = splitCanvasHint(text).text.trim();
  if (t === "" || t.length > 600 || QUESTION_START.test(t) || NOT_NOW.test(t)) return null;
  const m = SOURCE_ASK.exec(t);
  if (!m) return null;
  const before = t.slice(0, m.index);
  const after = t.slice(m.index + m[0].length);
  let found: { at: number; len: number; path: string } | undefined;
  // a quoted path may hold spaces; a quote only counts when what is inside reads as a path (God's Eye View is not one)
  for (const q of after.matchAll(/(["'`])([^"'`\n]{1,400})\1/g)) {
    if (PATH_START.test(q[2]!.trim())) {
      found = { at: q.index!, len: q[0].length, path: q[2]!.trim() };
      break;
    }
  }
  if (!found) {
    for (const w of after.matchAll(/\S+/g)) {
      const bare = w[0].replace(/^["'`(]+/, "").replace(/[.,;:!?)"'`]+$/, "");
      if (PATH_START.test(bare)) {
        found = { at: w.index!, len: w[0].length, path: bare };
        break;
      }
    }
  }
  const left = found ? after.slice(0, found.at) : after;
  const right = found ? after.slice(found.at + found.len) : "";
  const rest = squash(`${before} ${left.replace(LINK_WORDS, "")} ${right}`);
  return { ...(found ? { path: found.path } : {}), rest };
}

// ---- ports ------------------------------------------------------------------------------------------------------------------------

/** What Kheira knows about the live app once the owner has said yes (its pane, address, command list and the way to call it). */
export interface SourceTarget {
  app: LearnedApp;
  /** The address the app's pane is on now. */
  startUrl: string;
  /** What the running app offers (seed.collectSeed). */
  seed?: SeedList;
  /** The names of the commands the live app lists (the live check of extract E2). */
  liveTools?: string[];
  /** The tools draftSourceSkills / saveSourceSkills work with (store, tool client, pane port, vocabulary, ops review). */
  make: SourceMakeDeps;
}

export interface SourceApprovalCard {
  /** The owner's question, in plain words (shown on the approval card). */
  text: string;
  app: string;
  folder: string;
  files: number;
  bytes: number;
  /** The app's address, host only. */
  site?: string;
}

export type SourceAuditKind = "source_started" | "source_facts" | "source_tested" | "source_saved";

export interface SourceChatDeps {
  /** The apps open on this machine (the same rows exploring uses). */
  panes(): ExplorePaneRow[] | Promise<ExplorePaneRow[]>;
  /** This machine's name (kept on each skill as made_on). */
  machine: string;
  /** Looks at the live app of that pane. Called only AFTER the owner approved. */
  target(pane: ExplorePaneRow, o: { signal?: AbortSignal }): Promise<SourceTarget>;
  /** The ONE approval card. Resolves true on Approve, false on Decline (an E_DENIED error means the same). */
  approve(card: SourceApprovalCard, o: { signal?: AbortSignal; agent?: string }): Promise<boolean>;
  /** The review card service (the same shape as the Learn API review card). */
  reviews: SourceReviews;
  /** A short progress line in the chat. */
  say?(session_id: string, line: string): void;
  /** Counts only, never a path, a value or a body. */
  audit?(kind: SourceAuditKind, payload: Record<string, unknown>): void;
  /** Tests can swap the reader and the skill maker. */
  intake?: (root: string) => Promise<IntakeResult>;
  draft?: (input: SourceMakeInput, deps: SourceMakeDeps) => Promise<SourceDraft>;
}

/** What sharing did: `machines` told now; `off` sharing is switched off here; `later` another machine (the main one) collects them on its next round. */
export interface SourceShared {
  machines: number;
  off?: boolean;
  later?: boolean;
}

export interface SourceReviewsDeps {
  /** Sends what was saved to the other machines of the fleet; answers how many it told. A rejection never undoes the save. */
  share?: () => Promise<SourceShared | void>;
  audit?: (kind: SourceAuditKind, payload: Record<string, unknown>) => void;
  save?: typeof saveSourceSkills;
  now?: () => number;
  newId?: () => string;
}

export type SourceReviews = LearnReviews & {
  /** Opens the card for a draft. `make` is what Save writes with. */
  begin(draft: SourceDraft, ctx: { session_id: string; pane_id: string; make: SourceMakeDeps }): LearnReview;
};

// ---- plain words ------------------------------------------------------------------------------------------------------------------

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

function sizeWords(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** The approval question: the numbers are real (the folder was measured), and what Kheira will and will not do. */
export function sourceApprovalText(c: Omit<SourceApprovalCard, "text">): string {
  return `Read the code of ${c.app} in ${c.folder} (${plural(c.files, "file")}, ${sizeWords(c.bytes)} after skipping build and library folders) to make skills for the app${c.site ? ` at ${c.site}` : ""}? Kheira only reads files; it runs nothing from the code, never opens .env or key files, and tests each skill against the running app. About 3-6 minutes.`;
}

interface Counts {
  works: number;
  failed: number;
  asks: number;
  untried: number;
  reads: number;
}

function countRows(rows: readonly SourceRow[], reads: number): Counts {
  const n = (f: (r: SourceRow) => boolean): number => rows.filter(f).length;
  return { works: n((r) => r.outcome === "works"), failed: n((r) => r.outcome === "failed" || r.outcome === "needs_key"), asks: n((r) => r.outcome === "asks"), untried: n((r) => r.outcome === "unchecked"), reads };
}

/** "From the code: 31 skills work, 3 failed, 2 change something (they will ask you every run)" */
export function sourceCountsText(c: Counts): string {
  const parts = [c.works === 1 ? "1 skill works" : `${c.works} skills work`];
  if (c.failed > 0) parts.push(`${c.failed} failed`);
  if (c.asks > 0) parts.push(c.asks === 1 ? "1 changes something (it will ask you every run)" : `${c.asks} change something (they will ask you every run)`);
  if (c.untried > 0) parts.push(`${c.untried} could not be tried`);
  if (c.reads > 0) parts.push(`${plural(c.reads, "data read")} also worked`);
  return `From the code: ${parts.join(", ")}`;
}

/** The compact "why left out" rows, one line each (the shape of Hermes skills_guard format_scan_report: a header, then one line per finding). */
function leftOutText(refused: readonly { title: string; reason: string }[]): string {
  if (refused.length === 0) return "";
  const shown = refused.slice(0, 8).map((r) => `  ${r.title} - ${r.reason}`);
  if (refused.length > shown.length) shown.push(`  and ${refused.length - shown.length} more`);
  return `Left out (${refused.length}):\n${shown.join("\n")}`;
}

// ---- the review card --------------------------------------------------------------------------------------------------------------

const OP_PREFIX = "op:";

interface Inside {
  review: LearnReview;
  draft: SourceDraft;
  rows: Map<string, SourceRow>;
  make: SourceMakeDeps;
  names: Map<string, string>;
  counts: Counts;
  saving?: Promise<LearnReview>;
}

const stateOf = (o: SourceRow["outcome"]): ReviewOp["verify"]["state"] => (o === "works" ? "works" : o === "failed" || o === "needs_key" ? "failed" : "unchecked");

function cardText(r: Inside): string {
  const app = r.review.app.name;
  const { state, saved } = r.review;
  if (state === "saved") return `Saved ${plural(saved?.kept ?? 0, "skill")} for ${app}. ${saved?.message ?? ""}`.trim();
  if (state === "closed") return `Nothing was saved for ${app}.`;
  const out = leftOutText(r.review.refused);
  return `${sourceCountsText(r.counts)}. Keep or Drop each one, then press Save.${out ? `\n\n${out}` : ""}`;
}

/** The sentence the owner reads after Save: this machine first, then what sharing did. Never claims more than it did. */
function shareWords(told: SourceShared | void | "off" | Error): string {
  if (told === "off" || (told && !(told instanceof Error) && told.off)) return "They are on this machine. Sharing to other machines is not switched on here.";
  if (told instanceof Error) return `They are on this machine. I could not tell the other machines yet (${told.message.slice(0, 120)}); they go out in the next sharing round.`;
  if (told && told.later) return "They are on this machine. The main machine collects them within a minute and sends them to the other machines; each one tests them on its own copy of the app.";
  if (!told || told.machines <= 0) return "They are on this machine. This is the only machine in your fleet right now; any machine that joins later gets them.";
  return `They are on this machine and were sent to ${plural(told.machines, "other machine")}; each one tests them on its own copy of the app.`;
}

/** The review card service: same card data and rules as LearnOpsService, for skills read from code. */
export function createSourceReviews(deps: SourceReviewsDeps = {}): SourceReviews {
  const cards = new Map<string, Inside>();
  const now = deps.now ?? Date.now;
  let seq = 0;
  const saveFn = deps.save ?? saveSourceSkills;
  const audit = (kind: SourceAuditKind, payload: Record<string, unknown>): void => {
    try {
      deps.audit?.(kind, payload);
    } catch {
      // the ledger is a record, not a gate
    }
  };
  const get = (id: unknown): Inside => {
    const r = cards.get(typeof id === "string" ? id : "");
    if (!r) throw new LearnError("E_NOT_FOUND", "that review is not here any more");
    return r;
  };
  const view = (r: Inside): LearnReview => JSON.parse(JSON.stringify(r.review)) as LearnReview;

  const doSave = async (r: Inside): Promise<LearnReview> => {
    const kept = r.review.ops.filter((o) => o.choice === "keep");
    const keep = kept.filter((o) => !o.id.startsWith(OP_PREFIX)).map((o) => o.id);
    const keepOps = kept.filter((o) => o.id.startsWith(OP_PREFIX)).map((o) => o.id.slice(OP_PREFIX.length));
    const names = Object.fromEntries(r.names);
    let out: SourceSaved;
    try {
      out = await saveFn(r.draft, r.make, { keep, names, keepOps });
    } catch (e) {
      throw new LearnError("E_CONFLICT", `I could not save it: ${(e as Error).message.replace(/^E_[A-Z_]+:\s*/, "")}`);
    }
    const count = out.saved.length + out.updated.length + out.ops;
    // this machine first (done), then sharing: the skills folder is what the fleet's sharing reads
    let told: SourceShared | void | "off" | Error = "off";
    if (count > 0 && deps.share) {
      try {
        told = await deps.share();
      } catch (e) {
        told = e instanceof Error ? e : new Error(String(e));
      }
    }
    audit("source_saved", { review: r.review.id, saved: out.saved.length, updated: out.updated.length, ops: out.ops, shared: typeof told === "object" && !(told instanceof Error) ? told.machines : 0 });
    r.review.state = "saved";
    r.review.saved = { kept: count, message: `${out.message}${count > 0 ? ` ${shareWords(told)}` : ""}`.trim() };
    return view(r);
  };

  return {
    begin(draft, ctx) {
      const rows = new Map(draft.rows.map((x) => [x.id, x] as const));
      const ops: ReviewOp[] = draft.rows.map((x) => ({
        id: x.id,
        title: x.title,
        takes: [],
        calls: 0,
        verify: { state: stateOf(x.outcome), detail: x.words, ...(x.evidence.fields.length > 0 ? { fields: x.evidence.fields } : {}), ...(x.evidence.ms ? { ms: x.evidence.ms } : {}) },
        // R142: only what worked when tried here starts as Keep; a failed or untried one (not run, needs a key, changes something) starts as
        // Drop. The draft's own keep (make.ts saves every command) is not the card's default; the owner can still press Keep.
        choice: x.outcome === "works" && x.keep ? "keep" : "drop",
      }));
      // the data reads (routes) the draft found already went through the ops review check: they sit on the same card
      for (const o of draft.review?.ops ?? []) ops.push({ ...o, id: `${OP_PREFIX}${o.id}`, choice: o.verify.state === "works" ? "keep" : "drop" });
      const id = deps.newId?.() ?? `sr-${now().toString(36)}-${(++seq).toString(36)}`;
      const r: Inside = {
        review: {
          id,
          session_id: ctx.session_id,
          pane_id: ctx.pane_id,
          app: draft.app,
          at: new Date(now()).toISOString(),
          state: ops.length === 0 ? "closed" : "open",
          ops,
          seen_not_saved: [],
          refused: draft.skipped.map((s) => ({ title: s.name, reason: s.why })),
          steps: 0,
        },
        draft,
        rows,
        make: ctx.make,
        names: new Map(),
        counts: countRows(draft.rows, (draft.review?.ops ?? []).filter((o) => o.verify.state === "works").length),
      };
      cards.set(id, r);
      return view(r);
    },
    review: (id) => view(get(id)),
    messages(): LearnReviewMessage[] {
      return [...cards.values()].map((r) => ({ msg_id: `lr-${r.review.id}`, role: "agent" as const, text: cardText(r), at: r.review.at, review: view(r) }));
    },
    decide(reviewId, opId, d) {
      const r = get(reviewId);
      if (r.review.state !== "open") throw new LearnError("E_CONFLICT", `this review is already ${r.review.state === "saved" ? "saved" : "closed"}`);
      const op = r.review.ops.find((o) => o.id === opId);
      if (!op) throw new LearnError("E_NOT_FOUND", "that one is not on the card");
      if (d.action === "keep") {
        // R142: a command that failed may still be kept (it is saved marked "not working" and not offered to agents until it works); a data
        // read that failed cannot be: the ops review refuses to save it
        if (op.verify.state === "failed" && op.id.startsWith(OP_PREFIX)) throw new LearnError("E_BAD_REQUEST", "That data read did not work when I tried it, so I will not save it. Drop it instead.");
        op.choice = "keep";
      } else if (d.action === "drop") {
        op.choice = "drop";
      } else if (d.action === "rename") {
        const title = typeof d.name === "string" ? squash(d.name) : "";
        if (!title) throw new LearnError("E_BAD_REQUEST", "Type the new name first.");
        if (title.length > 80) throw new LearnError("E_BAD_REQUEST", "That name is too long; keep it under 80 letters.");
        if (opId.startsWith(OP_PREFIX)) throw new LearnError("E_BAD_REQUEST", "A data read cannot be renamed here; rename it in the ops review.");
        op.title = title;
        r.names.set(opId, title);
      } else {
        throw new LearnError("E_BAD_REQUEST", "action must be keep, drop or rename");
      }
      return view(r);
    },
    close(reviewId) {
      const r = get(reviewId);
      if (r.review.state === "open") {
        r.review.state = "closed";
        const ops = r.draft.review;
        if (ops) {
          try {
            r.make.ops?.close(ops.id);
          } catch {
            // the data reads' own card may already be closed
          }
        }
      }
      return view(r);
    },
    async save(reviewId) {
      const r = get(reviewId);
      if (r.review.state === "saved") return view(r);
      if (r.review.state !== "open") throw new LearnError("E_CONFLICT", "this review is closed");
      if (!r.review.ops.some((o) => o.choice === "keep")) throw new LearnError("E_BAD_REQUEST", "Press Keep on at least one first, or Drop them all to close this.");
      // a second press while the first is still saving gets the same answer, never a second save
      r.saving ??= doSave(r).finally(() => {
        r.saving = undefined;
      });
      return r.saving;
    },
  };
}

// ---- the chat side ----------------------------------------------------------------------------------------------------------------

function siteOf(pane: ExplorePaneRow): string | undefined {
  for (const u of [pane.url, pane.app]) {
    try {
      if (u) return new URL(u).host || undefined;
    } catch {
      // not an address
    }
  }
  return undefined;
}

const nameOf = (r: ExplorePaneRow): string => (r.title?.trim() || r.app || r.pane_id).slice(0, 60);

/** Which open app the code is for. The same choice exploring makes; only the words to the owner are for code. */
function chooseApp(rows: readonly ExplorePaneRow[], ask: string, canvasPane?: string, addonPane?: string): { pane: ExplorePaneRow } | { say: string } {
  const picked = chooseExplorePane(rows, canvasPane, ask, addonPane);
  if ("pane" in picked) return picked;
  const owned = rows.filter((r) => r.owner_opened);
  if (owned.length === 0) return { say: "I do not see an app you opened on this machine, and I test every skill against the running app. Open the app first, then ask again (use the Open app button)." };
  return { say: `Which open app is this code for? I see ${owned.map(nameOf).join(", ")}. Put the one you mean in the canvas, or say its name, and ask me again.` };
}

/**
 * The chat side of "use source code". Returns null when the message is not that request (the caller runs its normal turn), else the
 * plain line to show the owner. Nothing from the live app is touched, and no skill is made, before the owner approves.
 */
export function createSourceChat(deps: SourceChatDeps): (i: { text: string; session_id: string; canvasPane?: string; addonPane?: string; agent?: string; signal?: AbortSignal }) => Promise<string | null> {
  const say = (session: string, line: string): void => {
    try {
      deps.say?.(session, line);
    } catch {
      // a progress line is not worth a failure
    }
  };
  const audit = (kind: SourceAuditKind, payload: Record<string, unknown>): void => {
    try {
      deps.audit?.(kind, payload);
    } catch {
      // the ledger is a record, not a gate
    }
  };
  const stopped = (): string => "Stopped. I did not finish reading the code, and nothing was saved.";
  return async (i) => {
    const hint = splitCanvasHint(i.text);
    const want = matchSource(hint.text);
    if (!want) return null;
    if (!want.path) return "Which folder is the app's code in? Say it with the full path, for example: use source code /home/me/apps/my-app (put the path in quotes when it has spaces).";
    if (/^\.{1,2}[\\/]/.test(want.path)) return "Give me the full path of the folder (it starts with / or a drive letter such as D:\\), so I read the right one.";
    const folder = want.path.startsWith("~") ? want.path.replace(/^~(?=$|[\\/])/, os.homedir()) : want.path;
    const rows = await Promise.resolve(deps.panes()).catch(() => [] as ExplorePaneRow[]);
    const picked = chooseApp(rows, want.rest, hint.pane ?? i.canvasPane, i.addonPane);
    if ("say" in picked) return picked.say;
    const name = nameOf(picked.pane);

    // check the folder first: only a measure of what is there, nothing is run and nothing of the live app is touched
    const intake = await (deps.intake ?? ((root) => intakeRepo(root)))(folder).catch((e): IntakeResult => ({ ok: false, root: folder, files: [], envKeys: [], stats: { totalFiles: 0, totalBytes: 0, skippedDeny: 0, skippedOther: 0, ms: 0 }, error: (e as Error)?.message ?? String(e) }));
    if (intake.stoppedReason) return `That folder is too big to read in one go (${intake.stoppedReason.message}). I read nothing and saved nothing. Point me at the app's own folder instead.`;
    if (!intake.ok) {
      return /not a folder/i.test(intake.error ?? "") ? `${want.path} is not a folder, so there is no code to read. Give me the folder of the app's code.` : `I could not open the folder ${want.path} on this machine, so I did not start. Check the path and ask again.`;
    }
    if (intake.files.length === 0) return `I found no code files in ${want.path} (after skipping build and library folders), so there is nothing to read. Nothing was saved.`;

    // the ONE approval card, before anything else: denied or failed -> a plain line and nothing more
    const site = siteOf(picked.pane);
    const parts = { app: name, folder: want.path, files: intake.stats.totalFiles || intake.files.length, bytes: intake.stats.totalBytes || intake.files.reduce((n, f) => n + f.bytes, 0), ...(site ? { site } : {}) };
    let yes: boolean;
    try {
      yes = await deps.approve({ ...parts, text: sourceApprovalText(parts) }, { ...(i.signal ? { signal: i.signal } : {}), ...(i.agent ? { agent: i.agent } : {}) });
    } catch (e) {
      if ((e as { code?: unknown } | null)?.code !== "E_DENIED") return `I could not ask you about reading the code of ${name}: ${(e as Error)?.message ?? String(e)}. I read nothing and nothing was saved.`;
      yes = false;
    }
    if (!yes) return `You did not approve reading the code of ${name}, so I read nothing more and nothing was saved.`;
    if (i.signal?.aborted) return stopped();

    // only now: the live app, then the code
    say(i.session_id, "Reading the code...");
    audit("source_started", { files: parts.files, bytes: parts.bytes });
    let target: SourceTarget;
    try {
      target = await deps.target(picked.pane, { ...(i.signal ? { signal: i.signal } : {}) });
    } catch (e) {
      return `I could not look at the running ${name}: ${(e as Error)?.message ?? String(e)}. I did not read the code, and nothing was saved.`;
    }
    let facts: SourceFacts;
    try {
      facts = extractFacts(intake, target.liveTools ? { liveTools: target.liveTools } : {});
    } catch (e) {
      return `I could not finish reading the code: ${(e as Error)?.message ?? String(e)}. Nothing was saved.`;
    }
    audit("source_facts", { tools: facts.tools.length, address: facts.addressKeys.length, routes: facts.routes.length, fetches: facts.fetches.length });
    if (i.signal?.aborted) return stopped();
    let draft: SourceDraft;
    try {
      draft = await (deps.draft ?? draftSourceSkills)(
        { app: target.app, startUrl: target.startUrl, facts, ...(target.seed ? { seed: target.seed } : {}), machine: deps.machine },
        { ...target.make, ...(i.signal ? { signal: i.signal } : {}), progress: (line) => say(i.session_id, line) },
      );
    } catch (e) {
      return `I could not finish reading the code: ${(e as Error)?.message ?? String(e)}. Nothing was saved.`;
    }
    if (i.signal?.aborted) return stopped();
    const reads = draft.review?.ops.length ?? 0;
    audit("source_tested", { rows: draft.rows.length, works: draft.rows.filter((r) => r.outcome === "works").length, skipped: draft.skipped.length, reads });
    if (draft.rows.length === 0 && reads === 0) return `I did not find anything in that code that I can turn into skills for ${name}. Is it the code of that app? Nothing was saved.`;
    const card = deps.reviews.begin(draft, { session_id: i.session_id, pane_id: picked.pane.pane_id, make: target.make });
    void card;
    const counts = countRows(draft.rows, (draft.review?.ops ?? []).filter((o) => o.verify.state === "works").length);
    return `I read the code of ${name} and tested each skill on the running app. ${sourceCountsText(counts)}. The list is on the card below: Keep or Drop each one, rename if you like, then press Save. Saved skills go to this machine first, then to your other machines.`;
  };
}
