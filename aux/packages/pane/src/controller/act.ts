// A10 ledger-first actions (spec 008 design decisions 7, 8, 9; scenarios 3, 5, 6, 7; docs/spec/05-design.md
// section 3 row pane_action and 10.3 action/action_update). Per step: the driver classifies (BLOCKED returns an
// error before any CDP call); SAFE appends pane_action {result: ok} before the first actuating CDP call; APPROVAL
// escalates app.act, appends pane_action {result: waiting, approval_request_id}, waits at most 120 s, consumes the
// approval (single use, bound to the digest) and only then runs once. Before and after frames are
// Page.captureScreenshot JPEG q60 stored with blob.put; their hashes ride in the events. A follow-up pane_action
// with update_of carries the result, approval_state and after_hash. The agent may act only under an agent lease.

import { CdpError, type CdpCaller } from "../driver/cdp.ts";
import {
  BATCH_MAX_STEPS,
  type ApprovalRequest,
  type ApprovalResponse,
  type BatchStepAction,
  type PaneActionRequest,
  PaneDriver,
  type SingleActionResult,
} from "../driver/actions.ts";
import { validatePaneUrl } from "../driver/safety.ts";
import type { Box } from "../index.ts";
import type { Point, RefStore, SnapshotResult } from "../driver/snapshot.ts";
import { type CoreApi, type EventCtx, PaneControlError, appendEvent, clip, errCode, putBlob } from "./core.ts";
import type { Lease, LeaseChange } from "./lease.ts";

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

export type StepResult = "ok" | "failed" | "waiting" | "denied";
export type ApprovalState = "pending" | "approved" | "denied" | "expired";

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
  onOverlay?(item: OverlayItem): void;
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
    // A lease change invalidates every agent ref and ends a running action or batch (design decision 7).
    o.lease.onChange((c: LeaseChange) => {
      this.driver.setLease(c.state, c.leaseId);
      this.abort?.abort();
    });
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
        if (snap) out.snapshot = snap;
      }
      return out;
    } finally {
      opts.signal?.removeEventListener("abort", onOuter);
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
      if (snap) out.snapshot = snap;
    }
    return out;
  }

  private async step(a: BatchStepAction, intent: string | undefined, signal: AbortSignal): Promise<StepOutcome> {
    const step = ++this.stepNo;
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
      if (a.kind === "wait" || (a.kind as string) === "screenshot") await this.appendFirst(ctx, "ok");
      res = (await this.driver.act(driverReq, { skipSnapshot: true, signal })) as SingleActionResult;
    } catch (err) {
      const code = errCode(err) || (err instanceof CdpError ? err.code : "E_INTERNAL");
      res = { ok: false, kind: ctx.kind as never, tier: ctx.tier, target_ref: ctx.target_ref, summary: ctx.summary, secret: ctx.secret, irreversible: ctx.irreversible, irreversible_class: "none", error: { code: code as never, message: String((err as Error)?.message ?? err) } };
    } finally {
      this.cur = undefined;
    }
    await ctx.appended;
    let code = res.ok ? undefined : (res.error.code as string);
    if (code && signal.aborted && ctx.approvalError === "controller_paused") code = "controller_paused";
    if (code && ctx.approvalError && code === "approval_denied") code = ctx.approvalError;
    const out: StepOutcome = {
      ok: res.ok,
      step,
      kind: ctx.kind,
      summary: res.ok ? ctx.summary : clip(res.summary || ctx.summary, 160),
      before_hash: ctx.before_hash,
      ...(code ? { error: { code, message: code === res.error?.code ? res.error.message : `${code}: ${res.ok ? "" : res.error.message}` } } : {}),
    };
    if (!ctx.eventId) return out; // failed before any page change (BLOCKED, bad ref, ...): nothing ran
    const denied = ctx.approvalState === "denied" || ctx.approvalState === "expired";
    const result: StepResult = res.ok ? "ok" : denied ? "denied" : "failed";
    const after = denied ? "" : await this.frame();
    await this.appendUpdate(ctx, result, after);
    return { ...out, event_id: ctx.eventId, result, after_hash: after, ...(ctx.approvalState ? { approval_state: ctx.approvalState } : {}) };
  }

  /** The driver's approval hook: runs before any CDP call of an APPROVAL action (design decision 8). */
  private async approve(req: ApprovalRequest): Promise<ApprovalResponse> {
    const ctx = this.cur;
    if (!ctx) return { approved: false, reason: "denied", message: "no step in progress" };
    ctx.irreversible = true;
    const signal = this.abort?.signal;
    const api = this.o.api;
    const waitMs = this.o.approvalWaitMs ?? APPROVAL_WAIT_MS;
    let t: { escalation_id: string; request_id?: string; state: string };
    try {
      t = await api.call("escalate", {
        op: "app.act",
        args: { pane_id: this.o.paneId, step: ctx.step, digest: req.digest, class: req.irreversible_class, label: req.label ?? "", origin: req.origin },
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
    await this.appendFirst(ctx, "waiting");
    const deadline = Date.now() + waitMs;
    let state = t.state;
    try {
      while (state === "pending") {
        const left = deadline - Date.now();
        if (left <= 0) break;
        if (signal?.aborted) throw new CdpError("aborted", "lease changed");
        const s = await api.call<{ state: string }>("escalation.status", { escalation_id: t.escalation_id, wait_ms: Math.min(left, APPROVAL_WAIT_MS) }, { signal });
        state = s.state;
      }
    } catch (err) {
      if (signal?.aborted || (err instanceof CdpError && err.code === "aborted") || errCode(err) === "aborted") {
        ctx.approvalError = "controller_paused";
        return { approved: false, reason: "denied", message: "lease changed while waiting for approval" };
      }
      state = "pending";
    }
    if (state === "pending") {
      ctx.approvalState = "expired";
      ctx.approvalError = "approval_timeout";
      return { approved: false, reason: "timeout", message: `no decision within ${Math.round(waitMs / 1000)} s` };
    }
    if (state === "expired") {
      ctx.approvalState = "expired";
      return { approved: false, reason: "expired", message: "approval expired" };
    }
    if (state !== "approved") {
      ctx.approvalState = "denied";
      return { approved: false, reason: "denied", message: `approval ${state}` };
    }
    // Single use, bound to the exact action: the core refuses a second consume or another digest.
    try {
      await api.call("escalation.consume", { escalation_id: t.escalation_id, digest: req.digest });
    } catch (err) {
      const expired = errCode(err) === "E_EXPIRED";
      ctx.approvalState = expired ? "expired" : "denied";
      if (expired) return { approved: false, reason: "expired", message: "approval expired before use" };
      return { approved: false, reason: "denied", message: `approval not usable: ${errCode(err) || String(err)}` };
    }
    ctx.approvalState = "approved";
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
    };
  }

  /** The step's first pane_action, appended once, before any actuating CDP call. */
  private appendFirst(ctx: StepCtx, result: "ok" | "waiting"): Promise<void> {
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
