// A10 ledger-first actions (spec 008 design decisions 7, 8, 9; scenarios 3, 5, 6, 7; docs/spec/05-design.md
// section 3 row pane_action and 10.3 action/action_update). Per step: the driver classifies (BLOCKED returns an
// error before any CDP call); SAFE appends pane_action {result: ok} before the first actuating CDP call; APPROVAL
// escalates app.act, appends pane_action {result: waiting, approval_request_id}, waits at most 120 s, consumes the
// approval (single use, bound to the digest) and only then runs once. Before and after frames are
// Page.captureScreenshot JPEG q60 stored with blob.put; their hashes ride in the events. A follow-up pane_action
// with update_of carries the result, approval_state and after_hash. The agent may act only under an agent lease.

import { createHash } from "node:crypto";
import { CdpError, type CdpCaller } from "../driver/cdp.ts";
import {
  BATCH_MAX_STEPS,
  type ApprovalRequest,
  type ApprovalResponse,
  type BatchStepAction,
  type ActInfo,
  type ModeDecision,
  type ModeGate,
  type PaneActionRequest,
  PaneDriver,
  type SingleActionResult,
} from "../driver/actions.ts";
import { actionDigest, validatePaneUrl } from "../driver/safety.ts";
import type { Box } from "../index.ts";
import type { Point, RefStore, SnapshotResult } from "../driver/snapshot.ts";
import { type CoreApi, type EventCtx, PaneControlError, appendEvent, clip, errCode, putBlob, ulid } from "./core.ts";
import type { Lease, LeaseChange } from "./lease.ts";
import type { LocalDecisions } from "./local_decisions.ts";
import { OWNER_DENIED_EARLIER, OWNER_REFUSED_MESSAGE, type OwnerDenials } from "./denials.ts";
import { type ActionReport, type ApprovalNotice, OWNER_CHAT_RULE, type OwnerTurns } from "./owner_turns.ts";

/** Longest wait for an owner decision (design decision 8). */
export const APPROVAL_WAIT_MS = 120_000;

/** CDP methods that change the page: the SAFE pane_action is appended before the first of them. */
const ACTUATING = new Set([
  "Input.dispatchMouseEvent",
  "Input.dispatchKeyEvent",
  "Input.insertText",
  "Page.navigate",
  "Page.reload",
  "DOM.focus",
  "DOM.scrollIntoViewIfNeeded",
  "Runtime.callFunctionOn",
]);

type PageCdp = CdpCaller & { waitForEvent?: PaneDriverWait };
type PaneDriverWait = NonNullable<ConstructorParameters<typeof PaneDriver>[0]["cdp"]["waitForEvent"]>;

export type StepResult = "ok" | "failed" | "waiting" | "denied" | "drafted";
export type ApprovalState = "pending" | "approved" | "denied" | "expired";

export const MAX_SCREENSHOT_BYTES = 5 * 1024 * 1024;

export interface StepOutcome {
  ok: boolean;
  step: number;
  kind: string;
  event_id?: string;
  result?: StepResult;
  approval_state?: ApprovalState;
  summary: string;
  before_hash?: string;
  after_hash?: string;
  screenshot?: { media_type: string; base64: string };
  error?: { code: string; message: string };
}

export interface ActOutcome extends StepOutcome {
  steps?: StepOutcome[];
  snapshot?: SnapshotResult;
  url?: string;
}

export interface OverlayItem {
  item: "action" | "action_update";
  [k: string]: unknown;
}

export interface ActorOptions {
  api: CoreApi;
  ev: EventCtx;
  paneId: string;
  /** The pane's page session (raw, not gated). */
  cdp: PageCdp;
  lease: Lease;
  refs?: RefStore;
  currentUrl?: string;
  /** Pane clock: ms since pane_opened (design 10). */
  clock(): number;
  approvalWaitMs?: number;
  /** The minion this pane belongs to (mission_recommendation.minion); defaults to the agent id. */
  minion?: string;
  onOverlay?(item: OverlayItem): void;
  /** Trust-mode gate (spec 012); can also be set later with setModeGate. */
  modeGate?: ModeGate;
  /** Owner chat turns: an action the owner asked for in Agent Chat passes the gate (rule owner_chat_request). */
  ownerTurns?: OwnerTurns;
  /** Tells the chat about an approval the agent waits on (pending) and how it ended. Never fails the action. */
  onApprovalNotice?(notice: ApprovalNotice): void;
  /** Owner decisions made on this node (a minion's own page): they end the wait at once, no core admin call. */
  localDecisions?: LocalDecisions;
  /** Owner denials of the mission task (shared by every pane of the controller): one Deny covers the task. */
  denials?: OwnerDenials;
}

interface StepCtx {
  step: number;
  kind: string;
  tier: "ax" | "raw";
  target_ref: string;
  point?: Point;
  box?: Box;
  label?: string;
  summary: string;
  text_preview?: string;
  secret: boolean;
  irreversible: boolean;
  before_hash: string;
  eventId?: string;
  approvalId?: string;
  approvalState?: ApprovalState;
  approvalError?: string;
  appended?: Promise<void>;
  navigateUrl?: string;
  mode?: string;
  modeRule?: string;
  /** The trust-mode gate asked for a confirmation: the core parks it for a human even where policy permits. */
  modeConfirm?: boolean;
}

/**
 * Validates a pane open/navigate URL against metadata, restricted-scheme, and unreadable-host guards
 * before connect, while letting path/query parameters (e.g. ?token=) pass through to the core tunnel.
 */
export function resolveNavigateUrl(
  raw: string,
): { ok: true; url: string; origin: string; guardUrl: string } | { ok: false; error: "url_blocked"; reason: string } {
  const v = validatePaneUrl(raw);
  if (v.ok) return { ...v, guardUrl: v.url };
  if (v.reason === "secret_in_url") {
    const s = raw
      .replace(/[\t\r\n]/g, "")
      .trim()
      .normalize("NFKC")
      .replace(/^(https?:)\\+/i, "$1//")
      .replace(/^(https?:)(?!\/\/)/i, "$1//");
    try {
      const u = new URL(s);
      if (u.host) {
        const ov = validatePaneUrl(`${u.protocol}//${u.host}/`);
        if (ov.ok) return { ok: true, url: raw, origin: ov.origin, guardUrl: ov.url };
        return ov;
      }
    } catch {
      // fall through to original url_blocked result
    }
  }
  return v;
}

export class PaneActor {
  readonly driver: PaneDriver;
  private readonly o: ActorOptions;
  private stepNo = 0;
  private busy = false;
  private cur: StepCtx | undefined;
  private abort: AbortController | undefined;
  private batchOk = false;
  private gated = false;
  private lastReport: ActionReport | undefined;

  constructor(o: ActorOptions) {
    this.o = o;
    const raw = o.cdp;
    const gated: PageCdp = {
      send: async <T>(method: string, params?: Record<string, unknown>, opts?: { timeoutMs?: number; signal?: AbortSignal }) => {
        if (method === "Page.navigate" && this.cur?.navigateUrl) params = { ...params, url: this.cur.navigateUrl };
        if (ACTUATING.has(method) && this.cur && !this.cur.eventId) await this.appendFirst(this.cur, "ok");
        return raw.send<T>(method, params, opts);
      },
      ...(raw.waitForEvent ? { waitForEvent: raw.waitForEvent.bind(raw) } : {}),
    };
    const st = o.lease.state();
    this.driver = new PaneDriver({
      cdp: gated,
      refs: o.refs,
      paneId: o.paneId,
      leaseId: st.leaseId ?? "",
      leaseState: st.state,
      currentUrl: o.currentUrl,
      onApproval: (req) => this.approve(req),
    });
    if (o.modeGate) this.setModeGate(o.modeGate);
    // A lease change invalidates every agent ref and ends a running action or batch (design decision 7).
    o.lease.onChange((c: LeaseChange) => {
      this.driver.setLease(c.state, c.leaseId);
      this.abort?.abort();
    });
  }

  /** Sets or clears the trust-mode gate; it applies from the next act (spec 012). */
  setModeGate(gate: ModeGate | null): void {
    this.gated = !!gate;
    this.driver.setModeGate(
      gate
        ? (raw: ActInfo): ModeDecision => {
            // The pane's stamp names its mission and task (spec 012): the gate looks the mode up by them.
            const st = this.o.ev.stamp;
            const info: ActInfo = { ...raw, ...(raw.mission_id || !st?.mission_id ? {} : { mission_id: st.mission_id }), ...(raw.task_id || !st?.task_id ? {} : { task_id: st.task_id }) };
            let d = gate(info);
            // The owner asked for this in Agent Chat (the turn their message started is running): that is the
            // owner's confirmation in every mode, advisor drafts and operator confirms included.
            if (this.ownerChat()) d = { ...d, decision: "allow", rule: OWNER_CHAT_RULE };
            else
            // Operator batch: one confirmation was given before the first step; its steps run without asking again.
            if (this.batchOk && d.decision === "confirm" && d.mode === "operator") d = { ...d, decision: "allow", rule: "operator_batch_confirmed" };
            if (this.cur) {
              this.cur.mode = d.mode;
              this.cur.modeRule = d.rule;
              this.cur.modeConfirm = d.decision === "confirm";
            }
            return d;
          }
        : null,
    );
  }

  /** An owner chat turn of this agent is running: what the agent does now is what the owner asked for. */
  private ownerChat(): boolean {
    return !!this.o.ownerTurns?.active(this.o.ev.agentId);
  }

  get nextStep(): number {
    return this.stepNo + 1;
  }

  async act(request: PaneActionRequest, opts: { intent?: string; signal?: AbortSignal } = {}): Promise<ActOutcome> {
    const l = this.o.lease.state();
    if (l.state !== "agent") {
      throw new PaneControlError("E_FORBIDDEN", `pane ${this.o.paneId} is held by ${l.holder} (lease ${l.state}); the agent may act only after hand back`);
    }
    if (this.busy) throw new PaneControlError("controller_busy", "another pane.act is running on this pane");
    this.busy = true;
    const ac = new AbortController();
    this.abort = ac;
    const onOuter = () => ac.abort();
    opts.signal?.addEventListener("abort", onOuter, { once: true });
    try {
      const intent = opts.intent ? clip(opts.intent, 120) : undefined;
      if (request?.kind === "batch") return await this.batch(request.actions, request.stopOnError !== false, intent, ac.signal);
      const out: ActOutcome = await this.step(request as BatchStepAction, intent, ac.signal);
      if (!ac.signal.aborted && (out.ok || out.error?.code === "stale_ref")) {
        const snap = await this.freshSnapshot();
        if (snap) {
          out.snapshot = snap;
          this.pageNow(snap);
        }
      }
      return out;
    } finally {
      opts.signal?.removeEventListener("abort", onOuter);
      this.batchOk = false;
      this.abort = undefined;
      this.busy = false;
    }
  }

  private async batch(actions: BatchStepAction[], stopOnError: boolean, intent: string | undefined, signal: AbortSignal): Promise<ActOutcome> {
    const reject = (code: string, message: string): ActOutcome => ({ ok: false, step: 0, kind: "batch", summary: `Batch rejected (${code})`, error: { code, message } });
    if (!Array.isArray(actions) || actions.length === 0) return reject("invalid_batch", "batch needs a non-empty actions array");
    if (actions.length > BATCH_MAX_STEPS) return reject("batch_too_large", `a batch has at most ${BATCH_MAX_STEPS} steps`);
    if (actions.some((a) => !a || typeof a !== "object" || (a.kind as string) === "batch" || (a.kind as string) === "screenshot")) {
      return reject("batch_action_not_allowed", "batch steps may not be batch or screenshot");
    }
    const steps: StepOutcome[] = [];
    let stopped: { code: string; message: string } | undefined;
    try {
      const denied = await this.confirmBatch(actions, intent);
      if (denied) return { ok: false, step: 0, kind: "batch", summary: `Batch not confirmed (${denied.code})`, error: denied };
    } catch (err) {
      return reject("E_INTERNAL", String((err as Error)?.message ?? err));
    }
    for (const a of actions) {
      if (signal.aborted || this.o.lease.state().state !== "agent") {
        stopped = { code: "controller_paused", message: `lease changed to ${this.o.lease.state().state}; batch ended` };
        break;
      }
      const r = await this.step(a, intent, signal);
      steps.push(r);
      if (!r.ok && (stopOnError || r.error?.code === "controller_paused" || r.error?.code === "pane_closed")) {
        stopped = r.error;
        break;
      }
    }
    const done = steps.filter((s) => s.ok).length;
    const out: ActOutcome = {
      ok: !stopped && done === steps.length,
      step: steps[steps.length - 1]?.step ?? 0,
      kind: "batch",
      summary: `Batch ${stopped ? "stopped" : "completed"}: ${done}/${actions.length} steps`,
      steps,
      ...(stopped ? { error: stopped } : {}),
    };
    if (stopped?.code !== "controller_paused" && stopped?.code !== "pane_closed") {
      const snap = await this.freshSnapshot();
      if (snap) {
        out.snapshot = snap;
        this.pageNow(snap);
      }
    }
    return out;
  }

  /** The page after the last step, for the owner chat report. */
  private pageNow(snap: SnapshotResult): void {
    if (!this.lastReport) return;
    this.lastReport.url = snap.url;
    if (snap.title) this.lastReport.title = snap.title;
  }

  private notice(ctx: StepCtx, state: ApprovalNotice["state"], waitMs: number, deadline: number): void {
    if (!ctx.approvalId) return;
    try {
      this.o.onApprovalNotice?.({
        request_id: ctx.approvalId,
        state,
        pane_id: this.o.paneId,
        step: ctx.step,
        kind: ctx.kind,
        label: ctx.label ?? "",
        summary: clip(ctx.summary, 160),
        wait_ms: waitMs,
        deadline,
      });
    } catch {
      // the chat is a projection; it never fails an action
    }
  }

  /** Operator mode: ONE confirmation before the first step of a batch; the steps then run without asking again. */
  private async confirmBatch(actions: BatchStepAction[], intent: string | undefined): Promise<{ code: string; message: string } | undefined> {
    this.batchOk = false;
    if (!this.gated || this.ownerChat()) return undefined;
    const st = this.driver.getState();
    let origin = "";
    try {
      origin = new URL(st.currentUrl).origin;
    } catch {
      // no origin yet
    }
    const probe = this.driver.modeProbe({ kind: "click", origin, irreversible: false, irreversible_class: "none", state_changing: true });
    if (!probe || probe.decision !== "confirm" || probe.mode !== "operator") return undefined;
    const first = actions.slice(0, 3).map((x) => template(x)).join("; ");
    const label = clip(`${actions.length} steps: ${first}`, 120);
    const step = ++this.stepNo;
    const ctx: StepCtx = { step, kind: "batch", tier: "raw", target_ref: "", label, summary: intent ?? label, secret: false, irreversible: false, before_hash: "", mode: probe.mode, modeRule: probe.rule, modeConfirm: true };
    const digest = actionDigest({ pane_id: this.o.paneId, document_generation: st.documentGeneration, ref: "", kind: "batch", text: JSON.stringify(actions), origin });
    this.cur = ctx;
    let r: ApprovalResponse;
    try {
      r = await this.approve({ pane_id: this.o.paneId, document_generation: st.documentGeneration, ref: "", kind: "batch" as never, irreversible_class: "none" as never, digest, label, origin });
    } finally {
      this.cur = undefined;
      ctx.irreversible = false;
    }
    await ctx.appended;
    if (ctx.eventId) await this.appendUpdate(ctx, r.approved ? "ok" : "denied", "");
    if (r.approved) {
      this.batchOk = true;
      return undefined;
    }
    const code = ctx.approvalError ?? (r.reason === "expired" ? "approval_expired" : r.reason === "timeout" ? "approval_timeout" : "approval_denied");
    return { code, message: r.message ?? `batch ${code}` };
  }

  /** One step; the owner chat turn that asked for it (if any) gets a report of what it did. */
  private async step(a: BatchStepAction, intent: string | undefined, signal: AbortSignal): Promise<StepOutcome> {
    const out = await this.stepRun(a, intent, signal);
    this.lastReport = undefined;
    const turns = this.o.ownerTurns;
    if (turns?.active(this.o.ev.agentId)) {
      const r: ActionReport = {
        pane_id: this.o.paneId,
        step: out.step,
        kind: out.kind,
        ok: out.ok,
        summary: out.summary,
        ...(out.error ? { error: out.error } : {}),
        url: this.driver.getState().currentUrl,
      };
      turns.report(this.o.ev.agentId, r);
      this.lastReport = r;
    }
    return out;
  }

  private async stepRun(a0: BatchStepAction, intent: string | undefined, signal: AbortSignal): Promise<StepOutcome> {
    const step = ++this.stepNo;
    // R25: a click by text becomes a click on a ref, and a stale ref is re-found by role and name before the step runs.
    let a: BatchStepAction = a0;
    let healedNote = "";
    if (a0 && typeof a0 === "object" && a0.kind !== "wait") {
      const rt = await this.driver.resolveTarget(a0, { signal });
      if (!rt.ok) {
        return { ok: false, step, kind: a0.kind ?? "click", summary: `${a0.kind} failed (${rt.error.code})`, error: { code: rt.error.code, message: rt.error.message } };
      }
      a = rt.request as BatchStepAction;
      if (rt.healed) healedNote = ` (ref ${rt.healed.from} was stale; used ${rt.healed.to})`;
    }
    const ctx: StepCtx = {
      step,
      kind: a?.kind ?? "click",
      tier: "ref" in a && a.ref ? "ax" : "raw",
      target_ref: "ref" in a && a.ref ? a.ref : "",
      summary: "",
      secret: false,
      irreversible: false,
      before_hash: "",
    };
    // Geometry and label from the ref, with a live box query: a node that is gone fails the step with stale_ref
    // (never the snapshot-time box, T090 review).
    if (ctx.target_ref) {
      const r = this.driver.refs.resolve(this.driver.getScope(), ctx.target_ref);
      // A ref taken before a navigation (older document generation) or a lease change (e2e008 S03).
      if (!r.ok && r.error === "stale_ref") {
        return { ok: false, step, kind: ctx.kind, summary: `${ctx.kind} failed (stale_ref)`, error: { code: "stale_ref", message: `ref ${ctx.target_ref} was taken before a navigation or a lease change; use the fresh snapshot` } };
      }
      if (r.ok) {
        const b = r.target;
        ctx.secret = b.sensitive;
        ctx.label = clip(b.sensitive ? `${b.role} "Sensitive field"` : `${b.role}${b.name ? ` "${b.name}"` : ""}`, 120) || undefined;
        ctx.box = b.box;
        ctx.point = b.point;
        if (b.backendDOMNodeId) {
          try {
            const bm = await this.o.cdp.send<{ model?: { border?: number[] } }>("DOM.getBoxModel", { backendNodeId: b.backendDOMNodeId }, { signal });
            const q = bm?.model?.border;
            // No usable box (node gone, display:none, no layout): fail closed, never the snapshot-time box.
            if (!q || q.length < 8 || !q.every(Number.isFinite)) throw new Error("no box");
            const xs = [q[0]!, q[2]!, q[4]!, q[6]!];
            const ys = [q[1]!, q[3]!, q[5]!, q[7]!];
            ctx.box = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
            ctx.point = { x: ctx.box.x + ctx.box.w / 2, y: ctx.box.y + ctx.box.h / 2 };
          } catch {
            return { ok: false, step, kind: ctx.kind, summary: `${ctx.kind} failed (stale_ref)`, error: { code: "stale_ref", message: `ref ${ctx.target_ref} points at a node that is gone or has no box; use the fresh snapshot` } };
          }
        }
      }
    } else if ("x" in a && typeof a.x === "number" && typeof a.y === "number") {
      ctx.point = { x: a.x, y: a.y };
    }
    ctx.summary = intent ?? template(a, ctx.label);
    if (a.kind === "type") ctx.text_preview = ctx.secret ? "••••" : clip(a.text ?? "", 80);
    if (a.kind === "scroll") ctx.tier = ctx.target_ref ? "ax" : "raw";

    ctx.before_hash = await this.frame();
    this.cur = ctx;
    let driverReq: BatchStepAction = a;
    if (a?.kind === "navigate") {
      const nav = resolveNavigateUrl(a.url ?? "");
      if (nav.ok && nav.guardUrl !== a.url) {
        ctx.navigateUrl = nav.url;
        driverReq = { ...a, url: nav.guardUrl };
      }
    }
    let res: SingleActionResult;
    try {
      // Non-mutating kinds never reach the gate: ledger them first here.
      if (a.kind === "wait" || (a.kind as string) === "screenshot") {
        // The gate decides these too (read-only: allow); stamp its mode on the first event.
        const p = this.driver.modeProbe({ kind: a.kind, origin: "", irreversible: false, irreversible_class: "none", state_changing: false } as ActInfo);
        if (p) {
          ctx.mode = p.mode;
          ctx.modeRule = p.rule;
        }
        await this.appendFirst(ctx, "ok");
      }
      res = (await this.driver.act(driverReq, { skipSnapshot: true, signal, targetResolved: true })) as SingleActionResult;
    } catch (err) {
      const code = errCode(err) || (err instanceof CdpError ? err.code : "E_INTERNAL");
      res = { ok: false, kind: ctx.kind as never, tier: ctx.tier, target_ref: ctx.target_ref, summary: ctx.summary, secret: ctx.secret, irreversible: ctx.irreversible, irreversible_class: "none", error: { code: code as never, message: String((err as Error)?.message ?? err) } };
    } finally {
      this.cur = undefined;
    }
    await ctx.appended;
    if (!res.ok && res.error.code === "mode_drafted") return this.drafted(ctx, a);
    let screenshot: StepOutcome["screenshot"];
    if (a.kind === "screenshot" as string && res.ok) {
      const shot = (res as { screenshot?: { data: Uint8Array; base64?: string; mimeType?: string } }).screenshot;
      const bytes = shot?.data;
      await this.observed("screenshot", bytes ? `sha256:${createHash("sha256").update(bytes).digest("hex")}` : undefined);
      if (shot?.base64 && shot?.mimeType && (!bytes || bytes.byteLength <= MAX_SCREENSHOT_BYTES) && Buffer.byteLength(shot.base64, "base64") <= MAX_SCREENSHOT_BYTES) {
        screenshot = { media_type: shot.mimeType, base64: shot.base64 };
      }
    }
    let code = res.ok ? undefined : (res.error.code as string);
    if (code && signal.aborted && ctx.approvalError === "controller_paused") code = "controller_paused";
    if (code && ctx.approvalError && code === "approval_denied") code = ctx.approvalError;
    const out: StepOutcome = {
      ok: res.ok,
      step,
      kind: ctx.kind,
      summary: res.ok ? `${a.kind === "screenshot" as string && res.summary ? res.summary : ctx.summary}${healedNote}` : clip(res.summary || ctx.summary, 160),
      before_hash: ctx.before_hash,
      ...(screenshot ? { screenshot } : {}),
      ...(code ? { error: { code, message: code === res.error?.code ? res.error.message : `${code}: ${res.ok ? "" : res.error.message}` } } : {}),
    };
    if (!ctx.eventId) return out; // failed before any page change (BLOCKED, bad ref, ...): nothing ran
    const denied = ctx.approvalState === "denied" || ctx.approvalState === "expired";
    const result: StepResult = res.ok ? "ok" : denied ? "denied" : "failed";
    const after = denied ? "" : await this.frame();
    await this.appendUpdate(ctx, result, after);
    return { ...out, event_id: ctx.eventId, result, after_hash: after, ...(ctx.approvalState ? { approval_state: ctx.approvalState } : {}) };
  }

  /** Advisor mode: the step ran nothing; ledger it as drafted and put ONE recommendation on the minion's ledger. */
  private async drafted(ctx: StepCtx, a: BatchStepAction): Promise<StepOutcome> {
    await this.appendFirst(ctx, "drafted");
    const rec_id = `rec-${ulid()}`;
    const stamp = this.o.ev.stamp ?? {};
    let origin = "";
    try {
      origin = new URL(this.driver.getState().currentUrl).origin;
    } catch {
      // keep empty
    }
    await appendEvent(this.o.api, this.o.ev, "mission_recommendation", {
      rec_id,
      mission_id: stamp.mission_id ?? "",
      task_id: stamp.task_id,
      minion: this.o.minion ?? this.o.ev.agentId,
      pane_id: this.o.paneId,
      kind: a.kind,
      label: ctx.label,
      text: clip(ctx.summary, 200),
      origin,
      source: "pane",
    });
    return {
      ok: false,
      step: ctx.step,
      kind: ctx.kind,
      summary: `${ctx.kind} drafted`,
      event_id: ctx.eventId,
      result: "drafted",
      before_hash: ctx.before_hash,
      error: { code: "mode_drafted", message: `Advisor mode: recommended action ${rec_id} drafted; the owner executes it. Keep observing.` },
    };
  }

  /** pane_observed: what the agent looked at (snapshot or screenshot); the stamp adds mission and task. */
  async observed(kind: "snapshot" | "screenshot", frameHash?: string, nodes?: number): Promise<void> {
    let origin = "";
    try {
      origin = new URL(this.driver.getState().currentUrl).origin;
    } catch {
      // keep empty
    }
    try {
      await appendEvent(this.o.api, this.o.ev, "pane_observed", { pane_id: this.o.paneId, kind, origin, frame_hash: frameHash || undefined, nodes });
    } catch {
      // an observation record never fails the read
    }
  }

  /** The driver's approval hook: runs before any CDP call of an APPROVAL action (design decision 8). */
  private async approve(req: ApprovalRequest): Promise<ApprovalResponse> {
    const ctx = this.cur;
    if (!ctx) return { approved: false, reason: "denied", message: "no step in progress" };
    ctx.irreversible = true;
    // The owner already refused something in this task: refuse at once, raise no new approval card.
    const taskId = this.o.ev.stamp?.task_id;
    if (taskId && this.o.denials?.get(taskId)) {
      ctx.approvalError = OWNER_DENIED_EARLIER;
      return { approved: false, reason: "denied", message: OWNER_REFUSED_MESSAGE };
    }
    const signal = this.abort?.signal;
    const api = this.o.api;
    const waitMs = this.o.approvalWaitMs ?? APPROVAL_WAIT_MS;
    let t: { escalation_id: string; request_id?: string; state: string };
    try {
      t = await api.call("escalate", {
        op: "app.act",
        // confirm: a mode confirmation (spec 012) waits for a human even for class none, which policy permits.
        args: { pane_id: this.o.paneId, step: ctx.step, digest: req.digest, class: req.irreversible_class, label: req.label ?? "", origin: req.origin, ...(ctx.modeConfirm ? { confirm: true } : {}) },
        justification: ctx.summary,
        ttl_s: Math.ceil(waitMs / 1000),
        // Return at once (pending): the "waiting" pane_action and lock overlay must appear when the request is
        // raised, not after the core's default 30 s park; the loop below waits on escalation.status (e2e008 S05).
        wait_ms: 0,
        ...(this.o.ev.sessionId ? { session_id: this.o.ev.sessionId } : {}),
      });
    } catch (err) {
      ctx.approvalError = "approval_denied";
      return { approved: false, reason: "denied", message: `escalate failed: ${String((err as Error)?.message ?? err)}` };
    }
    ctx.approvalId = t.request_id || t.escalation_id;
    const watch = this.o.localDecisions?.watch(ctx.approvalId);
    await this.appendFirst(ctx, "waiting");
    const deadline = Date.now() + waitMs;
    this.notice(ctx, "pending", waitMs, deadline);
    let state = t.state;
    let local: "approve" | "deny" | undefined;
    const stopPoll = new AbortController();
    const onAbort = (): void => stopPoll.abort();
    signal?.addEventListener("abort", onAbort);
    try {
      while (state === "pending") {
        const left = deadline - Date.now();
        if (left <= 0) break;
        if (signal?.aborted) throw new CdpError("aborted", "lease changed");
        const status = api.call<{ state: string }>("escalation.status", { escalation_id: t.escalation_id, wait_ms: Math.min(left, APPROVAL_WAIT_MS) }, { signal: stopPoll.signal });
        const first = await Promise.race([status.then((s) => ({ s })), ...(watch ? [watch.done.then((d) => ({ d }))] : [])]);
        if ("d" in first) {
          // The owner decided on this node: no core round trip (the aux principal may not decide there).
          status.catch(() => {});
          stopPoll.abort();
          local = first.d;
          state = first.d === "approve" ? "approved" : "denied";
          break;
        }
        state = first.s.state;
      }
    } catch (err) {
      if (signal?.aborted || (err instanceof CdpError && err.code === "aborted") || errCode(err) === "aborted") {
        ctx.approvalError = "controller_paused";
        this.notice(ctx, "denied", waitMs, deadline);
        return { approved: false, reason: "denied", message: "lease changed while waiting for approval" };
      }
      state = "pending";
    } finally {
      signal?.removeEventListener("abort", onAbort);
      watch?.stop();
    }
    if (state === "pending") {
      ctx.approvalState = "expired";
      ctx.approvalError = "approval_timeout";
      this.notice(ctx, "timeout", waitMs, deadline);
      return { approved: false, reason: "timeout", message: `no decision within ${Math.round(waitMs / 1000)} s` };
    }
    if (state === "expired") {
      ctx.approvalState = "expired";
      this.notice(ctx, "expired", waitMs, deadline);
      return { approved: false, reason: "expired", message: "approval expired" };
    }
    if (state !== "approved") {
      ctx.approvalState = "denied";
      this.notice(ctx, "denied", waitMs, deadline);
      if (taskId) this.o.denials?.record(taskId, clip(ctx.label ? `${ctx.kind} ${ctx.label}` : ctx.summary, 120));
      return { approved: false, reason: "denied", message: OWNER_REFUSED_MESSAGE };
    }
    if (local === "approve") {
      // Decided by the owner on this node: the core never saw a decision, so there is nothing to consume. The wait is
      // bound to this action (this digest, this step) and ends here, once.
      ctx.approvalState = "approved";
      this.notice(ctx, "approved", waitMs, deadline);
      return { approved: true };
    }
    // Single use, bound to the exact action: the core refuses a second consume or another digest.
    try {
      await api.call("escalation.consume", { escalation_id: t.escalation_id, digest: req.digest });
    } catch (err) {
      const expired = errCode(err) === "E_EXPIRED";
      ctx.approvalState = expired ? "expired" : "denied";
      this.notice(ctx, expired ? "expired" : "denied", waitMs, deadline);
      if (expired) return { approved: false, reason: "expired", message: "approval expired before use" };
      return { approved: false, reason: "denied", message: `approval not usable: ${errCode(err) || String(err)}` };
    }
    ctx.approvalState = "approved";
    this.notice(ctx, "approved", waitMs, deadline);
    return { approved: true };
  }

  private fields(ctx: StepCtx): Record<string, unknown> {
    return {
      pane_id: this.o.paneId,
      tier: ctx.tier,
      target_ref: ctx.target_ref,
      actor: "agent",
      step: ctx.step,
      kind: ctx.kind,
      point: ctx.point,
      box: ctx.box,
      label: ctx.label,
      summary: clip(ctx.summary, 160),
      text_preview: ctx.text_preview,
      secret: ctx.secret,
      irreversible: ctx.irreversible,
      approval_request_id: ctx.approvalId,
      mode: ctx.mode,
      mode_rule: ctx.modeRule,
    };
  }

  /** The step's first pane_action, appended once, before any actuating CDP call. */
  private appendFirst(ctx: StepCtx, result: "ok" | "waiting" | "drafted"): Promise<void> {
    if (!ctx.appended) {
      ctx.appended = (async () => {
        const t_ms = Math.max(0, Math.floor(this.o.clock()));
        const payload = { ...this.fields(ctx), before_hash: ctx.before_hash, after_hash: "", t_ms, result, ...(ctx.before_hash ? { frame_refs: [ctx.before_hash] } : {}) };
        ctx.eventId = await appendEvent(this.o.api, this.o.ev, "pane_action", payload);
        this.overlay({ item: "action", event_id: ctx.eventId, ...payload });
      })();
    }
    return ctx.appended;
  }

  private async appendUpdate(ctx: StepCtx, result: StepResult, after: string): Promise<void> {
    const t_ms = Math.max(0, Math.floor(this.o.clock()));
    const frames = [ctx.before_hash, after].filter(Boolean);
    const payload = {
      ...this.fields(ctx),
      before_hash: ctx.before_hash,
      after_hash: after,
      t_ms,
      result,
      update_of: ctx.eventId,
      ...(ctx.approvalState ? { approval_state: ctx.approvalState } : {}),
      ...(frames.length ? { frame_refs: frames } : {}),
    };
    try {
      await appendEvent(this.o.api, this.o.ev, "pane_action", payload);
    } finally {
      this.overlay({ item: "action_update", event_id: ctx.eventId, step: ctx.step, t_ms, result, ...(ctx.approvalState ? { approval_state: ctx.approvalState } : {}), ...(after ? { after_hash: after } : {}) });
    }
  }

  private overlay(item: OverlayItem): void {
    try {
      this.o.onOverlay?.(item);
    } catch {
      // overlay is a projection; it never fails an action
    }
  }

  /** Page.captureScreenshot JPEG q60, stored with blob.put; "" when no frame could be taken. */
  async frame(): Promise<string> {
    // Right after a navigating click Chromium can refuse a screenshot while the new document paints; retry a few
    // times so the step still gets its after frame (e2e008 S03: after_hash was empty on "Open order 1001").
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        const shot = await this.o.cdp.send<{ data?: string }>("Page.captureScreenshot", { format: "jpeg", quality: 60 }, { timeoutMs: 5_000 });
        if (shot?.data) return await putBlob(this.o.api, new Uint8Array(Buffer.from(shot.data, "base64")), "image/jpeg");
      } catch {
        // retry below
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    return "";
  }

  async freshSnapshot(opts: { full?: boolean } = {}): Promise<SnapshotResult | undefined> {
    try {
      return await this.driver.snapshot({ budget: opts.full ? "full" : "postAction", full: opts.full });
    } catch {
      return undefined;
    }
  }
}

function template(a: BatchStepAction, label?: string): string {
  const on = label ? ` ${label}` : "";
  switch (a.kind) {
    case "click":
      return label ? `Clicked${on}` : `Clicked (${Math.round(a.x ?? 0)}, ${Math.round(a.y ?? 0)})`;
    case "type":
      return `Typed ${(a.text ?? "").length} characters${label ? ` into ${label}` : ""}`;
    case "key":
      return `Pressed ${[...(a.modifiers ?? []), a.key].join("+")}`;
    case "scroll":
      return `Scrolled${a.direction ? ` ${a.direction}` : ""}${on}`;
    case "navigate": {
      let o = "";
      try {
        o = new URL(a.url).origin;
      } catch {
        o = "a page";
      }
      return `Navigated to ${o}`;
    }
    case "select":
      return `Selected an option${label ? ` in ${label}` : ""}`;
    case "wait":
      return "Waited";
    default:
      return String((a as { kind?: string }).kind ?? "action");
  }
}
