// Learn API, steps 4 and 5 (R75-3, proposal 3.3 steps 5 and 6): after a Learn API session stops, turn its calls into candidate
// ops (ops_synth.ts), check each once in the app's own pane (ops_verify.ts), put them on ONE review card in Agent Chat
// (works / failed, Keep / Drop / Rename), and save what the owner kept as a NEW VERSION of app-driver-<slug>, with the
// R72 "Watch me" steps, through the existing T1 change-proposal path (driver.ts proposeDriverChange + a `propose` port).
//
// What the owner sees is plain words only (PLAIN_REPLY): names like "Get flight status (flight number)", never an address,
// an id or an error code. Writes the app made are listed as "seen, not saved". Nothing is saved until the owner presses Save,
// and only the ops marked Keep. The raw ops are never part of the card.
//
// Ledger (counts and hashes, no bodies, no values): op_proposed, op_verified, op_saved.

import { createHash } from "node:crypto";
import { proposeDriverChange, validateAppOp, ownOriginCheck, parseAppOpFile, serializeAppOp, type AppOp } from "../../../skills/src/driver.ts";
import { parseSkillText } from "../../../skills/src/loader.ts";
import { LearnError, type LearnedApp } from "./types.ts";
import { synthesizeOps, renameCandidate, type OpCandidate, type RefusedCandidate, type SeenWrite, type SynthCall, type SynthStep } from "./ops_synth.ts";
import { verifyAll, type PageSession, type VerifyOutcome } from "./ops_verify.ts";
import type { OpFetch } from "../../../pane/src/driver/op_call.ts";

export interface ChangeFileLike {
  path: string;
  content: string;
}

export interface LearnOpsPorts {
  /** CDP of this pane's page (the check replay runs inside the app's own page), or null when the pane is closed. */
  page(paneId: string): PageSession | null;
  /** The files of the existing app-driver skill, or null when there is none yet. */
  existing?(name: string): Promise<{ files: ChangeFileLike[] } | null>;
  /** The T1 change-proposal path. `via` says where it went ("change_proposal": the gate and the owner's review; "skill_store": this machine's own skills folder). */
  propose(c: { kind: "skill"; name: string; files: ChangeFileLike[]; rationale: string }): Promise<{ ok: boolean; message: string; proposal_id?: string; via: "change_proposal" | "skill_store" }>;
  /** Ledger events op_proposed / op_verified / op_saved. Best effort. */
  audit(kind: "op_proposed" | "op_verified" | "op_saved", payload: Record<string, unknown>): void | Promise<void>;
}

export interface LearnOpsDeps {
  ports: LearnOpsPorts;
  now?: () => number;
  newId?: () => string;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  paceMs?: number;
  /** Most ops checked in one review (default 12); the rest are shown as not checked. */
  maxChecked?: number;
  /** R117: egress fetch for verifying public (auth: "none") ops. */
  egressFetch?: OpFetch;
  /** R117: lazy egress fetch resolver (used by ops_wire when wire_services does not pass egressFetch directly). */
  resolveEgressFetch?: () => OpFetch | undefined;
}

export interface StoppedSession {
  session_id: string;
  pane_id: string;
  app: LearnedApp;
  reason: string;
  calls: SynthCall[];
  steps: SynthStep[];
  capture_ref?: string;
  /** R117: approved public outside feed origins for this session. */
  approvedOrigins?: string[];
}

export interface ReviewOp {
  id: string;
  /** Plain name; the owner can rename it. */
  title: string;
  /** What it takes, in plain words ("search text"). */
  takes: string[];
  calls: number;
  verify: VerifyOutcome;
  /** null until the owner decides. */
  choice: "keep" | "drop" | null;
  /** R117: plain name of the control (e.g. layer switch) that turned this read on. */
  control?: string;
}

export type ReviewState = "open" | "saved" | "closed";

export interface LearnReview {
  id: string;
  session_id: string;
  pane_id: string;
  app: LearnedApp;
  at: string;
  state: ReviewState;
  ops: ReviewOp[];
  seen_not_saved: { label: string; count: number }[];
  refused: RefusedCandidate[];
  /** How many Watch-me steps are saved with the ops. */
  steps: number;
  saved?: { kept: number; message: string };
}

export interface LearnReviewMessage {
  msg_id: string;
  role: "agent";
  text: string;
  at: string;
  review: LearnReview;
}

interface Inside extends LearnReview {
  cands: Map<string, OpCandidate>;
  stepWords: string[];
  stopped: StoppedSession;
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** The chat text for a review in the state it is in. Plain words: no address, id or code. */
export function reviewText(r: LearnReview): string {
  const app = r.app.name;
  if (r.state === "saved") return `Saved ${plural(r.saved?.kept ?? 0, "thing")} for ${app}. ${r.saved?.message ?? ""}`.trim();
  if (r.state === "closed") return r.ops.length === 0 ? `I did not find anything in ${app} that I can safely look up on my own. Nothing was saved.` : `Nothing was saved for ${app}.`;
  const works = r.ops.filter((o) => o.verify.state === "works").length;
  const failed = r.ops.filter((o) => o.verify.state === "failed").length;
  const unchecked = r.ops.length - works - failed;
  const parts = [`I found ${plural(r.ops.length, "thing")} I can look up in ${app} without clicking around.`];
  const tried = [`${works} worked when I tried it`, failed ? `${failed} did not` : "", unchecked ? `${unchecked} could not be tried` : ""].filter(Boolean);
  parts.push(`${tried.join(", ")}.`);
  if (r.seen_not_saved.length) parts.push(`I also saw ${plural(r.seen_not_saved.reduce((n, w) => n + w.count, 0), "action")} that change something; I did not save those.`);
  parts.push("Keep or Drop each one, then press Save.");
  return parts.join(" ");
}

const sha = (s: string): string => createHash("sha256").update(s, "utf8").digest("hex");

export class LearnOpsService {
  private readonly reviews = new Map<string, Inside>();
  private seq = 0;
  private readonly deps: LearnOpsDeps;
  constructor(deps: LearnOpsDeps) {
    this.deps = deps;
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private async audit(kind: Parameters<LearnOpsPorts["audit"]>[0], payload: Record<string, unknown>): Promise<void> {
    try {
      await this.deps.ports.audit(kind, payload);
    } catch {
      // the ledger is a record, not a gate
    }
  }

  /** Synthesises, checks once each and opens the review. Never throws for a bad capture: an empty review says so. */
  async begin(s: StoppedSession): Promise<LearnReview> {
    const synth = synthesizeOps({ app: s.app, session_id: s.session_id, calls: s.calls, steps: s.steps, ...(s.capture_ref ? { capture_ref: s.capture_ref } : {}), ...(s.approvedOrigins ? { approvedOrigins: s.approvedOrigins } : {}) });
    const max = this.deps.maxChecked ?? 12;
    const checkNow = synth.candidates.slice(0, max);
    const page = this.deps.ports.page(s.pane_id);
    const egressFetch = this.deps.egressFetch ?? this.deps.resolveEgressFetch?.();
    const checked = await verifyAll(
      checkNow.map((c) => ({ id: c.id, op: c.op as unknown as AppOp })),
      s.app.origin,
      page,
      { ...(this.deps.sleep ? { sleep: this.deps.sleep } : {}), ...(this.deps.random ? { random: this.deps.random } : {}), ...(this.deps.paceMs !== undefined ? { paceMs: this.deps.paceMs } : {}), ...(egressFetch ? { egressFetch } : {}), now: () => this.now() },
    );
    const id = this.deps.newId?.() ?? `lr-${this.now().toString(36)}-${(++this.seq).toString(36)}`;
    const ops: ReviewOp[] = synth.candidates.map((c) => ({
      id: c.id,
      title: c.title,
      takes: c.slots.map((x) => x.label),
      calls: c.calls,
      verify: checked.get(c.id) ?? { state: "unchecked", detail: "too many to check in one go; this one was not tried" },
      choice: null,
      ...(c.control ? { control: c.control } : {}),
    }));
    const wordsOf = s.steps.map((x) => x.words).filter((w): w is string => typeof w === "string" && w.trim() !== "");
    const r: Inside = {
      id,
      session_id: s.session_id,
      pane_id: s.pane_id,
      app: s.app,
      at: new Date(this.now()).toISOString(),
      state: ops.length === 0 ? "closed" : "open",
      ops,
      seen_not_saved: synth.seen_not_saved.map((w: SeenWrite) => ({ label: w.label, count: w.count })),
      refused: synth.refused,
      steps: wordsOf.length,
      cands: new Map(synth.candidates.map((c) => [c.id, c])),
      stepWords: wordsOf,
      stopped: s,
    };
    this.reviews.set(id, r);
    for (const c of synth.candidates) {
      const op = c.op as { request?: { method?: string; url?: string } };
      await this.audit("op_proposed", {
        session_id: s.session_id,
        review_id: id,
        pane_id: s.pane_id,
        op: c.id,
        endpoint_sha256: sha(`${op.request?.method} ${op.request?.url}`),
        slots: c.slots.map((x) => x.name),
        calls: c.calls,
      });
    }
    for (const o of ops) {
      await this.audit("op_verified", { session_id: s.session_id, review_id: id, op: o.id, result: o.verify.state, ...(o.verify.status !== undefined ? { status: o.verify.status } : {}), ...(o.verify.ms !== undefined ? { duration_ms: o.verify.ms } : {}) });
    }
    return this.view(r);
  }

  private view(r: Inside): LearnReview {
    const { cands: _c, stepWords: _w, stopped: _s, ...card } = r;
    void _c; void _w; void _s;
    return JSON.parse(JSON.stringify(card)) as LearnReview;
  }

  private get(id: string): Inside {
    const r = this.reviews.get(typeof id === "string" ? id : "");
    if (!r) throw new LearnError("E_NOT_FOUND", "that review is not here any more");
    return r;
  }

  review(id: string): LearnReview {
    return this.view(this.get(id));
  }

  /** One chat message per review, oldest first (the Agent Chat panel draws the buttons on an open one). */
  messages(): LearnReviewMessage[] {
    return [...this.reviews.values()].map((r) => ({ msg_id: `lr-${r.id}`, role: "agent" as const, text: reviewText(r), at: r.at, review: this.view(r) }));
  }

  /** Keep, Drop or Rename one op. */
  decide(reviewId: string, opId: string, d: { action: unknown; name?: unknown }): LearnReview {
    const r = this.get(reviewId);
    if (r.state !== "open") throw new LearnError("E_CONFLICT", `this review is already ${r.state === "saved" ? "saved" : "closed"}`);
    const op = r.ops.find((o) => o.id === opId);
    const cand = r.cands.get(opId);
    if (!op || !cand) throw new LearnError("E_NOT_FOUND", "that one is not on the card");
    if (d.action === "keep") {
      if (op.verify.state === "failed") throw new LearnError("E_BAD_REQUEST", "That one did not work when I tried it, so I will not save it. Drop it instead.");
      op.choice = "keep";
    } else if (d.action === "drop") {
      op.choice = "drop";
    } else if (d.action === "rename") {
      const title = typeof d.name === "string" ? d.name.replace(/\s+/g, " ").trim() : "";
      if (!title) throw new LearnError("E_BAD_REQUEST", "Type the new name first.");
      if (title.length > 80) throw new LearnError("E_BAD_REQUEST", "That name is too long; keep it under 80 letters.");
      const taken = new Set(r.ops.map((o) => o.id));
      const next = renameCandidate(cand, title, taken);
      const checked = validateAppOp(next.op, { isOwnOrigin: ownOriginCheck([r.app.origin]) });
      if (!checked.ok) throw new LearnError("E_BAD_REQUEST", "That name cannot be used. Try plainer words.");
      r.cands.delete(opId);
      next.op = JSON.parse(JSON.stringify(checked.op)) as Record<string, unknown>;
      r.cands.set(next.id, next);
      op.id = next.id;
      op.title = next.title;
    } else {
      throw new LearnError("E_BAD_REQUEST", "action must be keep, drop or rename");
    }
    return this.view(r);
  }

  /** Closes the review without saving anything. */
  close(reviewId: string): LearnReview {
    const r = this.get(reviewId);
    if (r.state === "open") r.state = "closed";
    return this.view(r);
  }

  /** Saves the kept ops (and the Watch-me steps) as a new version of app-driver-<slug> through the T1 change path. */
  async save(reviewId: string): Promise<LearnReview> {
    const r = this.get(reviewId);
    if (r.state === "saved") return this.view(r);
    if (r.state !== "open") throw new LearnError("E_CONFLICT", "this review is closed");
    const kept = r.ops.filter((o) => o.choice === "keep");
    if (kept.length === 0) throw new LearnError("E_BAD_REQUEST", "Press Keep on at least one first, or Drop them all to close this.");
    const keptOps = kept.map((o) => r.cands.get(o.id)!.op);

    const probe = await proposeDriverChange({ app_origin: r.app.origin, steps: ["x"], ops: [] });
    const name = probe.name;
    const existing = (await this.deps.ports.existing?.(name).catch(() => null)) ?? null;

    // the ops already in the skill stay, unless a kept one has the same name
    const byName = new Map<string, unknown>();
    let oldVersion: string | null = null;
    let oldSteps: string[] = [];
    let oldDescription: string | undefined;
    const allOrigins = new Set<string>([r.app.origin, ...(r.stopped.approvedOrigins ?? [])]);
    if (existing) {
      for (const f of existing.files) {
        if (f.path === "SKILL.md") {
          // v1.1.0 C3b: version and app_origins at the top (old form) or under metadata (Agent Skills form, metadata wins),
          // read by the skills loader (skills/src/spec.ts liftMetadata); a file it cannot read keeps no version (0.1.0 next)
          let fm: Record<string, unknown> = {};
          try {
            fm = parseSkillText(f.content).frontmatter;
          } catch {
            // not readable front matter: nothing carried over but the steps below
          }
          const v = fm["version"];
          oldVersion = typeof v === "string" ? v.trim() || null : typeof v === "number" ? String(v) : null;
          if (typeof fm["description"] === "string" && fm["description"].trim()) oldDescription = fm["description"].trim();
          const origins = fm["app_origins"];
          for (const o of Array.isArray(origins) ? origins : [origins]) if (typeof o === "string" && o.trim()) allOrigins.add(o.trim());
          const body = f.content.split(/^## Steps\s*$/m)[1];
          if (body) oldSteps = body.split("\n").filter((l) => /^\d+\.\s/.test(l)).map((l) => l.replace(/^\d+\.\s+/, ""));
        }
      }
      const own = { isOwnOrigin: ownOriginCheck([...allOrigins]) };
      for (const f of existing.files) {
        if (/^ops\/[^/]+\.json$/.test(f.path)) {
          const p = parseAppOpFile(f.content, own);
          if (p.ok) byName.set(p.op.name, p.op);
        }
      }
    }
    for (const o of keptOps) byName.set(String(o["name"]), o);

    const own = { isOwnOrigin: ownOriginCheck([...allOrigins]) };
    const opFiles: ChangeFileLike[] = [];
    const opNames: string[] = [];
    for (const rawOp of byName.values()) {
      const v = validateAppOp(rawOp, own);
      if (!v.ok) throw new LearnError("E_BAD_REQUEST", `I could not save these: ${v.reason}`);
      opNames.push(v.op.name);
      opFiles.push({ path: `ops/${v.op.name}.json`, content: serializeAppOp(v.op) });
    }

    let cand: Awaited<ReturnType<typeof proposeDriverChange>>;
    try {
      cand = await proposeDriverChange({
        app_origin: r.app.origin,
        name,
        description: oldDescription ?? `Driver skill for ${r.app.name}`,
        app_kind: "web",
        // R117 review 2: an existing driver keeps its learned steps (a new session only merges ops into it); new steps only for a new driver
        steps: oldSteps.length ? oldSteps : r.stepWords.length ? r.stepWords : ["Open the app."],
        ops: [],
      });
    } catch (e) {
      throw new LearnError("E_BAD_REQUEST", `I could not save these: ${(e as Error).message.replace(/^E_[A-Z_]+:\s*/, "")}`);
    }
    // a NEW VERSION of the skill: one patch step above the one already there
    const version = bumpPatch(oldVersion);
    const originsYaml = [...allOrigins].map((orig) => `  - ${orig}`).join("\n");
    const files: ChangeFileLike[] = [
      ...cand.files.map((f) => {
        if (f.path !== "SKILL.md") return f;
        const content = f.content
          .replace(/^version:\s*\S+/m, `version: ${version}`)
          .replace(/^app_origins:\s*\n(?:\s+-\s+.+\n?)*/m, `app_origins:\n${originsYaml}\n`)
          .replace(/^read_ops:\s*.*$/m, `read_ops: ${JSON.stringify(opNames)}`);
        return { ...f, content };
      }),
      ...opFiles,
    ];
    const res = await this.deps.ports.propose({
      kind: "skill",
      name,
      files,
      rationale: `Learned ${plural(keptOps.length, "read-only data call")} for ${r.app.name} by watching it with the owner (Learn API).`,
    });
    if (!res.ok) throw new LearnError("E_CONFLICT", `I could not save it: ${res.message}`);
    for (const o of kept) await this.audit("op_saved", { session_id: r.session_id, review_id: r.id, op: o.id, skill: name, version, via: res.via, ...(res.proposal_id ? { proposal_id: res.proposal_id } : {}) });
    r.state = "saved";
    r.saved = { kept: kept.length, message: res.message };
    return this.view(r);
  }
}

/** "0.1.0" -> "0.1.1"; none -> "0.1.0". */
export function bumpPatch(v: string | null): string {
  const m = (v ?? "").match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return v ? `${v}.1` : "0.1.0";
  return `${m[1]}.${m[2]}.${Number(m[3]) + 1}`;
}
