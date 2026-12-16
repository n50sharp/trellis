// CDP pane action vocabulary, batch runner, error codes, and ledger metadata.
// Implements docs/spec/05-design.md section 10.3 (pane_action), specs/008-app-control-slice/spec.md
// scenarios 3 & 7 and design decisions 7 & 8, and docs/spec/notes/e16-from-hermes-browser-extension.md.
// Adapted from abundantbeing/hermes-browser-extension@d6ba322 (MIT) (browser-control-executor.mjs).

import type { Box, LeaseState } from "../index.ts";
import { CdpError, type CdpCaller } from "./cdp.ts";
import { resolveKeyPress } from "./keys.ts";
import {
  ACTION_RISK,
  type ActionKind,
  type AppActClass,
  type IrreversibleClass,
  actionDigest,
  classifyAction,
  isSensitiveAct,
} from "./safety.ts";
import { compactText, escapeUntrustedFence, isSensitiveTarget, type TargetMetadata } from "./sensitive.ts";
import {
  type BoundRef,
  normalizeRef,
  type Point,
  type RefScope,
  RefStore,
  type SnapshotResult,
  type CollectedSnapshot,
  captureSnapshot,
  collectSnapshot,
  renderCollected,
} from "./snapshot.ts";

/**
 * Error codes of pane actions returned to the agent (E16-S02; vocabulary adapted from hermes-browser-extension
 * browser-control, MIT, see THIRD_PARTY_NOTICES.md). Core API failures keep the shared E_* enum.
 */
export const PANE_ERROR_CODES = [
  "stale_ref", // ref taken before a navigation or a lease change
  "unknown_ref", // ref never issued for this pane
  "invalid_ref", // malformed ref
  "target_not_found", // click by text: no interactive or clickable element shows that text
  "ambiguous_target", // click by text: more than one element shows that text; the message lists them
  "page_changed", // document changed between snapshot and action
  "navigation_failed",
  "url_blocked", // metadata address, secret in URL, or a host the policy refuses
  "action_blocked", // BLOCKED class: agent typing into a password, payment or one-time-code field
  "mode_drafted", // advisor mode: the act was refused and drafted as a recommendation (spec 012)
  "action_disabled", // target is disabled or not interactable
  "unsupported_action",
  "approval_denied",
  "approval_expired",
  "approval_timeout", // no decision within 120 s
  "controller_paused", // a human took over or A10 paused; a running batch ends
  "controller_busy", // another action or batch is running
  "deadline_expired",
  "snapshot_failed",
  "snapshot_timeout",
  "screenshot_unavailable",
  "pane_closed", // browser exited or the CDP pipe closed
] as const;

export type PaneErrorCode = (typeof PANE_ERROR_CODES)[number];

export function isPaneErrorCode(code: string): code is PaneErrorCode {
  return (PANE_ERROR_CODES as readonly string[]).includes(code);
}

export const DRIVER_ERROR_CODES = [
  ...PANE_ERROR_CODES,
  "domain_changed",
  "stale_document",
  "focus_changed",
  "timeout",
  "invalid_batch",
  "batch_too_large",
  "batch_action_not_allowed",
] as const;

export type DriverErrorCode = (typeof DRIVER_ERROR_CODES)[number];

export const BATCH_MAX_STEPS = 20;

const BATCH_FATAL_CODES = new Set<DriverErrorCode>([
  "approval_denied",
  "approval_expired",
  "approval_timeout",
  "domain_changed",
  "stale_document",
  "focus_changed",
  "controller_paused",
  "pane_closed",
  "timeout",
]);

const MUTATING_KINDS = new Set<ActionKind>(["click", "type", "key", "scroll", "navigate", "select"]);

export interface ClickAction {
  kind: "click";
  ref?: string;
  /** Visible text of the element to click: exact, then case-insensitive equal, then contains. */
  text?: string;
  x?: number;
  y?: number;
  button?: "left" | "middle" | "right";
  clickCount?: number;
  timeoutMs?: number;
}

export interface TypeAction {
  kind: "type";
  ref?: string;
  x?: number;
  y?: number;
  text: string;
  clear?: boolean;
  submit?: boolean;
  timeoutMs?: number;
}

export interface KeyAction {
  kind: "key";
  key: string;
  modifiers?: string[];
  ref?: string;
  timeoutMs?: number;
}

export interface ScrollAction {
  kind: "scroll";
  ref?: string;
  x?: number;
  y?: number;
  dx?: number;
  dy?: number;
  direction?: "up" | "down" | "left" | "right";
  amount?: number;
  timeoutMs?: number;
}

export interface NavigateAction {
  kind: "navigate";
  url: string;
  timeoutMs?: number;
}

export interface SelectAction {
  kind: "select";
  ref: string;
  value?: string;
  label?: string;
  index?: number;
  timeoutMs?: number;
}

export interface WaitAction {
  kind: "wait";
  ms?: number;
  ref?: string;
  selector?: string;
  text?: string;
  load?: boolean;
  timeoutMs?: number;
}

export interface ScreenshotAction {
  kind: "screenshot";
  ref?: string;
  format?: "jpeg" | "png";
  quality?: number;
  fullPage?: boolean;
  timeoutMs?: number;
}

export type BatchStepAction =
  | ClickAction
  | TypeAction
  | KeyAction
  | ScrollAction
  | NavigateAction
  | SelectAction
  | WaitAction;

export interface BatchAction {
  kind: "batch";
  actions: BatchStepAction[];
  stopOnError?: boolean;
  timeoutMs?: number;
}

export type PaneActionRequest = BatchStepAction | ScreenshotAction | BatchAction;

export interface ActionLedgerFields {
  tier: "ax" | "raw";
  point?: Point;
  box?: Box;
  label?: string;
  summary: string;
}

export interface ActionSuccessResult extends ActionLedgerFields {
  ok: true;
  kind: ActionKind;
  target_ref: string;
  secret: boolean;
  irreversible: boolean;
  irreversible_class: AppActClass;
  text_preview?: string;
  scroll?: { dx: number; dy: number };
  url?: string;
  title?: string;
  navigated?: boolean;
  /** The ref was stale; the element was found again by role and name. */
  healed?: { from: string; to: string };
  /** Page size in CSS px, stated on a screenshot so x/y clicks can be aimed. */
  viewport?: { w: number; h: number };
  screenshot?: { data: Uint8Array; base64: string; mimeType: string };
  snapshot?: SnapshotResult;
  snapshot_error?: string;
}

export interface ActionErrorResult extends ActionLedgerFields {
  ok: false;
  kind: ActionKind | "batch";
  target_ref: string;
  secret: boolean;
  irreversible: boolean;
  irreversible_class: AppActClass;
  error: {
    code: DriverErrorCode;
    message: string;
  };
}

export type SingleActionResult = ActionSuccessResult | ActionErrorResult;

export interface BatchStepResult extends ActionLedgerFields {
  index: number;
  kind: ActionKind;
  ok: boolean;
  error?: { code: DriverErrorCode; message: string };
}

export interface BatchActionResult extends ActionLedgerFields {
  ok: boolean;
  kind: "batch";
  status: "completed" | "completed_with_errors" | "stopped";
  stopped_reason?: DriverErrorCode;
  steps: BatchStepResult[];
  completed: number;
  remaining: number;
  navigated: boolean;
  snapshot?: SnapshotResult;
  snapshot_error?: string;
  error?: { code: DriverErrorCode; message: string };
}

export type PaneActionResult = SingleActionResult | BatchActionResult;

export interface DriverPageState {
  paneId: string;
  leaseId: string;
  leaseState: LeaseState;
  frameId: string;
  documentGeneration: number;
  currentUrl: string;
  focused?: TargetMetadata;
  hasUnsavedContent?: boolean;
}

export interface ApprovalRequest {
  pane_id: string;
  document_generation: number;
  ref: string;
  kind: ActionKind;
  irreversible_class: IrreversibleClass;
  digest: string;
  label?: string;
  origin: string;
  text_sha256?: string;
}

export type ApprovalResponse =
  | { approved: true }
  | { approved: false; reason?: "denied" | "expired" | "timeout"; message?: string };

export interface ActionExecutionOptions {
  expectedDocumentGeneration?: number;
  skipSnapshot?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** The caller already ran resolveTarget (text click, stale-ref heal) for this request. */
  targetResolved?: boolean;
}

export type ResolvedTarget =
  | { ok: true; request: BatchStepAction | ScreenshotAction; healed?: { from: string; to: string } }
  | { ok: false; error: { code: DriverErrorCode; message: string } };

/** Trust-mode hook (spec 012, tasks.md Contracts). */
export interface ActInfo {
  kind: ActionKind;
  label?: string;
  origin: string;
  irreversible: boolean;
  irreversible_class: AppActClass;
  state_changing: boolean;
  batch_index?: number;
  mission_id?: string;
  task_id?: string;
}
export interface ModeDecision {
  decision: "allow" | "confirm" | "draft";
  rule: string;
  /** The mode that decided (advisor, operator, supervisor); absent when no mode is set. */
  mode?: string;
}
export type ModeGate = (act: ActInfo) => ModeDecision;

export interface PaneDriverOptions {
  cdp: CdpCaller & {
    waitForEvent?: (
      method: string,
      options?: { timeoutMs?: number; signal?: AbortSignal; predicate?: (p: Record<string, unknown>) => boolean },
    ) => Promise<Record<string, unknown>>;
  };
  refs?: RefStore;
  paneId: string;
  leaseId: string;
  leaseState?: LeaseState;
  frameId?: string;
  documentGeneration?: number;
  currentUrl?: string;
  defaultTimeoutMs?: number;
  getPageState?: () => Promise<Partial<DriverPageState>> | Partial<DriverPageState>;
  onApproval?: (req: ApprovalRequest) => Promise<ApprovalResponse>;
  /** Trust-mode gate: called after classifyAction for every act (spec 012). */
  modeGate?: ModeGate;
}

const DEFAULT_TIMEOUT_MS = 15_000;

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

function formatLabel(target?: { role?: string; name?: string; sensitive?: boolean }): string | undefined {
  if (!target) return undefined;
  const role = compactText(target.role, 40);
  const name = target.sensitive ? "Sensitive field" : escapeUntrustedFence(compactText(target.name, 70));
  const raw = [role, name ? `"${name}"` : ""].filter(Boolean).join(" ");
  return raw ? raw.slice(0, 120) : undefined;
}

function boundSummary(text: string): string {
  return compactText(escapeUntrustedFence(text), 160);
}

function boxCenter(box: Box): Point {
  return {
    x: Math.round((box.x + box.w / 2) * 100) / 100,
    y: Math.round((box.y + box.h / 2) * 100) / 100,
  };
}

function sameFocus(a?: TargetMetadata, b?: TargetMetadata): boolean {
  if (!a || !b) return false;
  if (a.identity && b.identity && a.identity !== b.identity) return false;
  const fields: Array<keyof TargetMetadata> = ["role", "name", "inputType", "autocomplete"];
  for (const f of fields) {
    if (compactText(a[f], 200) !== compactText(b[f], 200)) return false;
  }
  return Boolean(a.inFrame) === Boolean(b.inFrame);
}

function normalizeScrollDelta(action: ScrollAction): { dx: number; dy: number } {
  if (Number.isFinite(action.dx) || Number.isFinite(action.dy)) {
    return { dx: Number(action.dx) || 0, dy: Number(action.dy) || 0 };
  }
  const amount = Number.isFinite(action.amount) ? Math.abs(Number(action.amount)) : 400;
  switch (action.direction) {
    case "up":
      return { dx: 0, dy: -amount };
    case "down":
      return { dx: 0, dy: amount };
    case "left":
      return { dx: -amount, dy: 0 };
    case "right":
      return { dx: amount, dy: 0 };
    default:
      return { dx: 0, dy: amount };
  }
}

function mapCdpError(err: unknown): { code: DriverErrorCode; message: string } {
  if (err instanceof CdpError) {
    if (err.code === "timeout") {
      return { code: "timeout", message: `${err.message} Snapshot before repeating.` };
    }
    if (err.code === "pane_closed") {
      return { code: "pane_closed", message: err.message };
    }
    if (err.code === "aborted") {
      return { code: "controller_paused", message: err.message };
    }
    return { code: "navigation_failed", message: err.message };
  }
  const msg = err instanceof Error ? err.message : String(err);
  return { code: "snapshot_failed", message: msg };
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new CdpError("aborted", "Wait aborted."));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, Math.max(0, ms));
    const onAbort = () => {
      clearTimeout(timer);
      reject(new CdpError("aborted", "Wait aborted."));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function parseAttributes(attrs?: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!Array.isArray(attrs)) return out;
  for (let i = 0; i + 1 < attrs.length; i += 2) {
    const k = String(attrs[i] ?? "").toLowerCase();
    const v = String(attrs[i + 1] ?? "");
    if (k) out[k] = v;
  }
  return out;
}

function quadToBox(quad: number[]): Box | null {
  if (!Array.isArray(quad) || quad.length < 8) return null;
  const xs = [quad[0]!, quad[2]!, quad[4]!, quad[6]!];
  const ys = [quad[1]!, quad[3]!, quad[5]!, quad[7]!];
  if (!xs.every(Number.isFinite) || !ys.every(Number.isFinite)) return null;
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  return {
    x: Math.round(minX * 100) / 100,
    y: Math.round(minY * 100) / 100,
    w: Math.round((maxX - minX) * 100) / 100,
    h: Math.round((maxY - minY) * 100) / 100,
  };
}

/**
 * CDP pane driver executing the action vocabulary (click, type, key, scroll, navigate, select, wait, screenshot, batch)
 * with ref verification, safety classification, approval gates, and ledger metadata.
 */
const FIELD_ROLES = new Set(["textbox", "searchbox", "combobox", "spinbutton"]);

function isFocusableField(t: TargetMetadata | undefined): t is TargetMetadata {
  if (!t) return false;
  const role = (t.role ?? "").toLowerCase();
  const tag = (t.tagName ?? "").toLowerCase();
  return FIELD_ROLES.has(role) || tag === "input" || tag === "textarea" || Boolean(t.sensitive);
}

export class PaneDriver {
  readonly cdp: PaneDriverOptions["cdp"];
  readonly refs: RefStore;
  private state: DriverPageState;
  private readonly defaultTimeoutMs: number;
  private readonly getPageStateHook?: PaneDriverOptions["getPageState"];
  private readonly onApproval?: PaneDriverOptions["onApproval"];
  private modeGate?: ModeGate;
  /** The page read in flight (one for a viewport read, one for a full read); a read asked meanwhile shares it. */
  private readonly reading = new Map<"view" | "full", Promise<CollectedSnapshot>>();

  /** Asks the gate about a made-up act (the operator batch confirmation); null when there is no gate. */
  modeProbe(info: ActInfo): ModeDecision | null {
    return this.modeGate ? this.modeGate(info) : null;
  }

  /** Sets or clears the trust-mode gate; it applies from the next act. */
  setModeGate(gate: ModeGate | null): void {
    this.modeGate = gate ?? undefined;
  }

  constructor(options: PaneDriverOptions) {
    this.cdp = options.cdp;
    this.refs = options.refs ?? new RefStore();
    this.state = {
      paneId: options.paneId,
      leaseId: options.leaseId,
      leaseState: options.leaseState ?? "agent",
      frameId: options.frameId ?? "main",
      documentGeneration: options.documentGeneration ?? 1,
      currentUrl: options.currentUrl ?? "",
    };
    this.defaultTimeoutMs = Math.max(1, Math.floor(options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS));
    this.getPageStateHook = options.getPageState;
    this.onApproval = options.onApproval;
    this.modeGate = options.modeGate;
  }

  getState(): DriverPageState {
    return { ...this.state };
  }

  getScope(): RefScope {
    return {
      paneId: this.state.paneId,
      leaseId: this.state.leaseId,
      frameId: this.state.frameId,
      documentGeneration: this.state.documentGeneration,
    };
  }

  setLease(leaseState: LeaseState, leaseId: string): void {
    const changed = leaseId !== this.state.leaseId || leaseState !== this.state.leaseState;
    this.state.leaseState = leaseState;
    this.state.leaseId = leaseId;
    if (changed) {
      this.refs.invalidatePane(this.state.paneId);
    }
  }

  notifyNavigation(newUrl: string): void {
    this.state.currentUrl = newUrl;
    this.state.focused = undefined;
    this.state.documentGeneration += 1;
    this.refs.invalidatePane(this.state.paneId);
  }

  /**
   * Reads asked at the same time (the agent's pane_snapshot, the step check's look, a finding's page text) share one page read instead of
   * queueing on a busy page; each gets it rendered at its own budget. A read with its own abort signal is not shared.
   */
  async snapshot(options: { budget?: "turn" | "postAction" | "snapshot" | "full"; full?: boolean; timeoutMs?: number; signal?: AbortSignal } = {}): Promise<SnapshotResult> {
    const full = options.full === true;
    const key = full ? "full" : "view";
    const read = async (): Promise<CollectedSnapshot> => {
      await this.syncState();
      return collectSnapshot({
        cdp: this.cdp,
        scope: this.getScope(),
        full,
        url: this.state.currentUrl || undefined,
        timeoutMs: options.timeoutMs ?? this.defaultTimeoutMs,
        signal: options.signal,
      });
    };
    let shared = options.signal ? undefined : this.reading.get(key);
    if (!shared) {
      shared = read();
      if (!options.signal) {
        const mine = shared;
        this.reading.set(key, mine);
        const done = (): void => {
          if (this.reading.get(key) === mine) this.reading.delete(key);
        };
        mine.then(done, done);
      }
    }
    const collected = await shared;
    return renderCollected(collected, { refs: this.refs, scope: this.getScope(), budget: options.budget, full });
  }

  async act(request: PaneActionRequest, options: ActionExecutionOptions = {}): Promise<PaneActionResult> {
    if (!request || typeof request !== "object") {
      return {
        ok: false,
        kind: "click",
        tier: "raw",
        target_ref: "",
        secret: false,
        irreversible: false,
        irreversible_class: "none",
        summary: "Invalid action request",
        error: { code: "unsupported_action", message: "Action request must be an object." },
      };
    }

    if (request.kind === "batch") {
      return this.runBatch(request, options);
    }
    return this.runSingle(request, options);
  }

  /** The page node a ref is bound to (for a hit test that must know the target by its node, not its text); undefined when the ref is unknown or stale. */
  backendNodeOf(ref: string): number | undefined {
    const r = this.refs.resolve(this.getScope(), ref);
    return r.ok ? r.target.backendDOMNodeId : undefined;
  }

  private async syncState(): Promise<DriverPageState> {
    if (this.getPageStateHook) {
      const patch = await this.getPageStateHook();
      if (patch) {
        if (patch.leaseId && patch.leaseId !== this.state.leaseId) {
          this.refs.invalidatePane(this.state.paneId);
        }
        if (patch.documentGeneration !== undefined && patch.documentGeneration !== this.state.documentGeneration) {
          this.refs.invalidatePane(this.state.paneId);
        }
        this.state = { ...this.state, ...patch };
      }
    }
    return this.state;
  }

  private async probeNodeAtPoint(point: Point, timeoutMs: number, signal?: AbortSignal): Promise<TargetMetadata | undefined> {
    try {
      const loc = await this.cdp.send<{ backendNodeId?: number }>(
        "DOM.getNodeForLocation",
        { x: Math.round(point.x), y: Math.round(point.y) },
        { timeoutMs, signal },
      );
      if (!loc?.backendNodeId) return undefined;
      const desc = await this.cdp
        .send<{ node?: { nodeName?: string; attributes?: string[] } }>(
          "DOM.describeNode",
          { backendNodeId: loc.backendNodeId },
          { timeoutMs, signal },
        )
        .catch(() => null);
      if (!desc?.node) return undefined;
      const attrs = parseAttributes(desc.node.attributes);
      return {
        tagName: desc.node.nodeName?.toLowerCase(),
        role: attrs.role || (desc.node.nodeName?.toLowerCase() === "button" ? "button" : undefined),
        name: attrs["aria-label"] || attrs.value || attrs.name,
        inputType: attrs.type,
        autocomplete: attrs.autocomplete,
        placeholder: attrs.placeholder,
        formAction: attrs.formaction,
      };
    } catch {
      return undefined;
    }
  }

  private async resolveBoxForRef(bound: BoundRef, timeoutMs: number, signal?: AbortSignal): Promise<{ box?: Box; point?: Point; stale?: boolean }> {
    if (bound.backendDOMNodeId) {
      try {
        const bm = await this.cdp.send<{ model?: { border?: number[]; content?: number[] } }>(
          "DOM.getBoxModel",
          { backendNodeId: bound.backendDOMNodeId },
          { timeoutMs, signal },
        );
        const quad = bm?.model?.border ?? bm?.model?.content;
        const box = quad ? quadToBox(quad) : null;
        if (box) return { box, point: boxCenter(box) };
        // The node answered but has no usable box (display:none, detached layout): fail closed, the
        // snapshot-time box may no longer be where the node is.
        return { stale: true };
      } catch (err) {
        // The live box query errored: the node is gone (or the call was cut). Never fall back to the
        // snapshot-time box, a click could land at old coordinates.
        if (err instanceof CdpError && err.code !== "protocol_error") throw err;
        return { stale: true };
      }
    }
    if (bound.box) {
      return { box: bound.box, point: bound.point ?? boxCenter(bound.box) };
    }
    return { point: bound.point };
  }

  /**
   * Turns a click-by-text request into a click on a ref, and re-finds a stale ref by its role, name and nearest
   * heading. Both take a fresh snapshot; the fresh snapshot never clicks anything itself. A heal that is not
   * exactly one match is a stale_ref carrying an excerpt of the fresh snapshot so the agent can pick.
   */
  async resolveTarget(request: BatchStepAction | ScreenshotAction, o: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<ResolvedTarget> {
    const timeoutMs = Math.max(1, Math.floor(o.timeoutMs ?? this.defaultTimeoutMs));
    const fresh = async (): Promise<SnapshotResult> => {
      await this.syncState();
      return captureSnapshot({ cdp: this.cdp, refs: this.refs, scope: this.getScope(), budget: "snapshot", url: this.state.currentUrl || undefined, timeoutMs, signal: o.signal });
    };
    const fail = (code: DriverErrorCode, message: string): ResolvedTarget => ({ ok: false, error: { code, message } });
    const label = (r: { ref: string; role: string; name: string }) => `${r.ref} ${r.role}${r.name ? ` "${compactText(r.name, 80)}"` : ""}`;

    const hasCoords = "x" in request && "y" in request && typeof request.x === "number" && typeof request.y === "number";
    if (request.kind === "click" && typeof request.text === "string" && request.text.trim() && request.ref === undefined && !hasCoords) {
      const want = compactText(request.text, 200);
      try {
        await fresh();
      } catch (err) {
        const m = mapCdpError(err);
        return fail(m.code, m.message);
      }
      const all = this.refs.list(this.getScope()).filter((r) => !r.sensitive);
      const lower = want.toLowerCase();
      const tiers = [
        all.filter((r) => compactText(r.name, 300) === want),
        all.filter((r) => compactText(r.name, 300).toLowerCase() === lower),
        all.filter((r) => compactText(r.name, 300).toLowerCase().includes(lower)),
      ];
      const hits = tiers.find((t) => t.length > 0) ?? [];
      if (hits.length === 0) {
        return fail("target_not_found", `No interactive or clickable element shows "${want}". Elements now: ${all.slice(0, 12).map(label).join("; ") || "(none)"}`);
      }
      if (hits.length > 1) {
        return fail("ambiguous_target", `"${want}" matches ${hits.length} elements: ${hits.slice(0, 12).map(label).join("; ")}. Click one by ref.`);
      }
      const { text: _text, ...rest } = request;
      return { ok: true, request: { ...rest, ref: hits[0]!.ref } };
    }

    const healable = request.kind === "click" || request.kind === "type" || request.kind === "select" || request.kind === "scroll" || request.kind === "screenshot";
    if (!healable || !("ref" in request) || request.ref === undefined) return { ok: true, request };

    const resolved = this.refs.resolve(this.getScope(), request.ref);
    let old: BoundRef | undefined;
    if (!resolved.ok) {
      if (resolved.error !== "stale_ref") return { ok: true, request };
      old = this.refs.lookupBound(this.state.paneId, request.ref) ?? undefined;
    } else {
      // The ref is current, but its node may be gone since (the page re-rendered without a navigation).
      try {
        const geom = await this.resolveBoxForRef(resolved.target, timeoutMs, o.signal);
        if (!geom.stale) return { ok: true, request };
      } catch {
        return { ok: true, request };
      }
      old = resolved.target;
    }
    if (!old) return { ok: true, request };

    let snap: SnapshotResult;
    try {
      snap = await fresh();
    } catch (err) {
      const m = mapCdpError(err);
      return fail(m.code, m.message);
    }
    const oldName = compactText(old.name, 300);
    let cands = old.sensitive || !oldName ? [] : this.refs.list(this.getScope()).filter((r) => !r.sensitive && r.role === old!.role && compactText(r.name, 300) === oldName);
    if (cands.length > 1 && old.heading) {
      const near = cands.filter((r) => r.heading === old!.heading);
      if (near.length >= 1) cands = near;
    }
    if (cands.length === 1) {
      const to = cands[0]!.ref;
      return { ok: true, request: { ...request, ref: to }, healed: { from: normalizeRef(request.ref), to } };
    }
    const why = cands.length === 0 ? "no element has that role and name now" : `${cands.length} elements have that role and name now (${cands.slice(0, 8).map(label).join("; ")})`;
    return fail("stale_ref", `Ref ${normalizeRef(request.ref)} (${old.role}${oldName ? ` "${compactText(oldName, 80)}"` : ""}) is stale and ${why}. Pick a ref from this fresh snapshot:\n${snap.text.slice(0, 2500)}`);
  }

  private async runSingle(request: BatchStepAction | ScreenshotAction, options: ActionExecutionOptions): Promise<SingleActionResult> {
    await this.syncState();
    const timeoutMs = Math.max(1, Math.floor(request.timeoutMs ?? options.timeoutMs ?? this.defaultTimeoutMs));
    const kind = request.kind;

    const fail = (
      code: DriverErrorCode,
      message: string,
      meta: Partial<ActionLedgerFields> & {
        tier?: "ax" | "raw";
        target_ref?: string;
        secret?: boolean;
        irreversible?: boolean;
        irreversible_class?: AppActClass;
      } = {},
    ): ActionErrorResult => ({
      ok: false,
      kind,
      tier: meta.tier ?? ("ref" in request && request.ref ? "ax" : "raw"),
      target_ref: meta.target_ref ?? ("ref" in request && request.ref ? request.ref : ""),
      point: meta.point,
      box: meta.box,
      label: meta.label,
      summary: boundSummary(meta.summary ?? `${kind} failed (${code})`),
      secret: meta.secret ?? false,
      irreversible: meta.irreversible ?? false,
      irreversible_class: meta.irreversible_class ?? "none",
      error: { code, message },
    });

    if (this.state.leaseState !== "agent") {
      return fail("controller_paused", `Pane lease is currently ${this.state.leaseState}; agent cannot act.`);
    }
    if (
      options.expectedDocumentGeneration !== undefined &&
      options.expectedDocumentGeneration !== this.state.documentGeneration
    ) {
      return fail(
        "stale_document",
        `Expected document generation ${options.expectedDocumentGeneration}, current is ${this.state.documentGeneration}.`,
      );
    }

    const beforeDocGen = this.state.documentGeneration;
    const beforeOrigin = originOf(this.state.currentUrl);
    let tier: "ax" | "raw" = "raw";
    let targetRef = "";
    let bound: BoundRef | undefined;
    let point: Point | undefined;
    let box: Box | undefined;
    let label: string | undefined;
    let targetMeta: TargetMetadata | undefined;

    let healed: { from: string; to: string } | undefined;
    if (!options.targetResolved) {
      const rt = await this.resolveTarget(request, { timeoutMs, signal: options.signal });
      if (!rt.ok) return fail(rt.error.code, rt.error.message);
      request = rt.request;
      healed = rt.healed;
    }

    if ("ref" in request && request.ref !== undefined) {
      targetRef = normalizeRef(request.ref);
      tier = "ax";
      const resolved = this.refs.resolve(this.getScope(), targetRef);
      if (!resolved.ok) {
        return fail(resolved.error, `Ref ${request.ref} is not valid (${resolved.error}).`, { tier, target_ref: targetRef });
      }
      bound = resolved.target;
      label = formatLabel(bound);
      targetMeta = {
        role: bound.role,
        name: bound.name,
        inputType: bound.inputType,
        autocomplete: bound.autocomplete,
        placeholder: bound.placeholder,
        formAction: bound.formAction,
        sensitive: bound.sensitive,
      };
      let geom: { box?: Box; point?: Point; stale?: boolean };
      try {
        geom = await this.resolveBoxForRef(bound, timeoutMs, options.signal);
      } catch (err) {
        const mapped = mapCdpError(err);
        return fail(mapped.code, mapped.message, { tier, target_ref: targetRef, label });
      }
      if (geom.stale) {
        return fail("stale_ref", `Ref ${request.ref} points at a node that is gone; take a fresh snapshot.`, { tier, target_ref: targetRef, label });
      }
      box = geom.box;
      point = geom.point;

      if (bound.disabled) {
        return fail("action_disabled", `Target ${request.ref} is disabled.`, {
          tier,
          target_ref: targetRef,
          point,
          box,
          label,
        });
      }
    } else if (kind === "click" || kind === "type" || kind === "scroll") {
      const hasCoords =
        "x" in request &&
        "y" in request &&
        typeof request.x === "number" &&
        Number.isFinite(request.x) &&
        typeof request.y === "number" &&
        Number.isFinite(request.y);
      if (hasCoords) {
        point = { x: request.x!, y: request.y! };
        if (kind === "click" || kind === "type") {
          targetMeta = await this.probeNodeAtPoint(point, timeoutMs, options.signal);
          if (targetMeta) label = formatLabel({ ...targetMeta, sensitive: isSensitiveTarget(targetMeta) });
        }
      } else if (kind === "click" || kind === "type") {
        return fail("invalid_ref", `${kind} requires a target ref or viewport coordinates (x, y).`);
      }
    }

    if (kind === "select" && !bound) {
      return fail("invalid_ref", "select requires a target ref.");
    }

    // Focus context for `key`
    const beforeFocus = kind === "key" ? targetMeta ?? this.state.focused : undefined;
    const textForClassify = kind === "type" ? request.text : undefined;
    const classification = classifyAction({
      kind,
      target: targetMeta,
      focused: beforeFocus,
      text: textForClassify,
      submit: kind === "type" ? Boolean(request.submit) : undefined,
      coordinate: tier === "raw" && (kind === "click" || kind === "type"),
      value: kind === "select" ? request.value ?? request.label : undefined,
      url: kind === "navigate" ? request.url : undefined,
      currentUrl: this.state.currentUrl,
      key: kind === "key" ? request.key : undefined,
      modifiers: kind === "key" ? request.modifiers : undefined,
      hasUnsavedContent: this.state.hasUnsavedContent,
    });

    const isSecret = Boolean(targetMeta && isSensitiveTarget(targetMeta)) || classification.reason.startsWith("sensitive-");
    const isIrreversible = classification.risk === ACTION_RISK.APPROVAL;

    if (classification.risk === ACTION_RISK.BLOCKED) {
      return fail(
        classification.errorCode ?? "action_blocked",
        classification.message ?? `Action blocked (${classification.reason}).`,
        {
          tier,
          target_ref: targetRef,
          point,
          box,
          label,
          secret: isSecret,
          summary: `${kind} blocked (${classification.reason})`,
        },
      );
    }

    // Trust-mode gate (spec 012): BLOCKED has returned above and stays blocked in every mode.
    let needsApproval = classification.risk === ACTION_RISK.APPROVAL;
    if (this.modeGate) {
      // SOP labels are globs on the target's accessible name (spec 012 tasks.md), not the display label
      // (role "name"); a sensitive target's name is never handed out.
      const accName = targetMeta && !targetMeta.sensitive && !isSensitiveTarget(targetMeta) ? compactText(targetMeta.name, 120) : "";
      const info: ActInfo = {
        kind,
        ...(accName ? { label: accName } : {}),
        origin: beforeOrigin || originOf(this.state.currentUrl),
        irreversible: isIrreversible,
        irreversible_class: classification.irreversibleClass,
        state_changing: kind !== "scroll" && kind !== "wait" && (kind as string) !== "screenshot",
      };
      const verdict = this.modeGate(info);
      if (verdict.decision === "draft") {
        return fail("mode_drafted", `Drafted, not run (${verdict.rule}).`, {
          tier,
          target_ref: targetRef,
          point,
          box,
          label,
          secret: isSecret,
          summary: `${kind} drafted`,
        });
      }
      // The gate adds asks and drops the classifier's doubt asks (R73), but never a sensitive act's ask.
      needsApproval = isSensitiveAct(classification) || verdict.decision === "confirm";
    }

    if (needsApproval) {
      const irrClass = (isIrreversible
        ? classification.irreversibleClass === "none"
          ? "submit_unknown_form"
          : classification.irreversibleClass
        : "none") as IrreversibleClass;
      const approvalText = kind === "type" ? request.text : undefined;
      const digest = actionDigest({
        pane_id: this.state.paneId,
        document_generation: beforeDocGen,
        ref: targetRef || (point ? `raw:${point.x},${point.y}` : ""),
        kind,
        ...(approvalText !== undefined ? { text: approvalText } : {}),
        origin: beforeOrigin || this.state.currentUrl,
      });

      if (!this.onApproval) {
        return fail("approval_denied", "Irreversible action requires approval, but no approval handler is configured.", {
          tier,
          target_ref: targetRef,
          point,
          box,
          label,
          secret: isSecret,
          irreversible: isIrreversible,
          irreversible_class: irrClass,
          summary: `${kind} denied (no approval handler)`,
        });
      }

      const decision = await this.onApproval({
        pane_id: this.state.paneId,
        document_generation: beforeDocGen,
        ref: targetRef,
        kind,
        irreversible_class: irrClass,
        digest,
        label,
        origin: beforeOrigin || this.state.currentUrl,
      });

      if (!decision.approved) {
        const errCode: DriverErrorCode =
          decision.reason === "expired"
            ? "approval_expired"
            : decision.reason === "timeout"
              ? "approval_timeout"
              : "approval_denied";
        return fail(errCode, decision.message ?? `Approval ${decision.reason ?? "denied"}.`, {
          tier,
          target_ref: targetRef,
          point,
          box,
          label,
          secret: isSecret,
          irreversible: isIrreversible,
          irreversible_class: irrClass,
          summary: `${kind} ${errCode}`,
        });
      }

      // Re-verify state after waiting for approval
      await this.syncState();
      if (this.state.leaseState !== "agent") {
        return fail("controller_paused", "Lease changed while waiting for approval.", {
          tier,
          target_ref: targetRef,
          point,
          box,
          label,
          irreversible: isIrreversible,
          irreversible_class: irrClass,
        });
      }
      const afterOrigin = originOf(this.state.currentUrl);
      if (beforeOrigin && afterOrigin && beforeOrigin !== afterOrigin) {
        return fail("domain_changed", `Page origin changed from ${beforeOrigin} to ${afterOrigin} while waiting for approval.`, {
          tier,
          target_ref: targetRef,
          point,
          box,
          label,
          irreversible: isIrreversible,
          irreversible_class: irrClass,
        });
      }
      if (this.state.documentGeneration !== beforeDocGen) {
        return fail("stale_document", "Document changed while waiting for approval.", {
          tier,
          target_ref: targetRef,
          point,
          box,
          label,
          irreversible: isIrreversible,
          irreversible_class: irrClass,
        });
      }
      if (kind === "key" && beforeFocus && !sameFocus(beforeFocus, this.state.focused)) {
        return fail("focus_changed", "Keyboard focus changed while waiting for approval.", {
          tier,
          target_ref: targetRef,
          point,
          box,
          label,
          irreversible: isIrreversible,
          irreversible_class: irrClass,
        });
      }
    }

    // Execute CDP command(s)
    const callOpts = { timeoutMs, signal: options.signal };
    let summary = "";
    let textPreview: string | undefined;
    let scrollDelta: { dx: number; dy: number } | undefined;
    let navigated = false;
    let landedUrl: string | undefined;
    let landedTitle: string | undefined;
    let screenshotOut: ActionSuccessResult["screenshot"];
    let viewportOut: { w: number; h: number } | undefined;

    try {
      if (kind === "click") {
        if (!point) {
          return fail("invalid_ref", "Target element has no clickable viewport point.", { tier, target_ref: targetRef, box, label });
        }
        const button = request.button ?? "left";
        const clickCount = Math.max(1, Math.floor(request.clickCount ?? 1));
        if (bound?.backendDOMNodeId) {
          await this.cdp.send("DOM.scrollIntoViewIfNeeded", { backendNodeId: bound.backendDOMNodeId }, callOpts).catch(() => {});
        }
        await this.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y, button: "none" }, callOpts);
        await this.cdp.send(
          "Input.dispatchMouseEvent",
          { type: "mousePressed", x: point.x, y: point.y, button, clickCount },
          callOpts,
        );
        await this.cdp.send(
          "Input.dispatchMouseEvent",
          { type: "mouseReleased", x: point.x, y: point.y, button, clickCount },
          callOpts,
        );
        summary = label ? `Clicked ${label}` : `Clicked (${Math.round(point.x)}, ${Math.round(point.y)})`;
        // Only a form field is assumed to keep focus; anything else leaves focus unknown, so a
        // following editing key needs approval instead of bypassing the sensitive-field rule.
        this.state.focused = isFocusableField(targetMeta) ? targetMeta : undefined;
      } else if (kind === "type") {
        if (bound?.backendDOMNodeId) {
          await this.cdp.send("DOM.focus", { backendNodeId: bound.backendDOMNodeId }, callOpts).catch(async () => {
            if (point) {
              await this.cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: point.x, y: point.y, button: "left", clickCount: 1 }, callOpts);
              await this.cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: point.x, y: point.y, button: "left", clickCount: 1 }, callOpts);
            }
          });
        } else if (point) {
          await this.cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: point.x, y: point.y, button: "left", clickCount: 1 }, callOpts);
          await this.cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: point.x, y: point.y, button: "left", clickCount: 1 }, callOpts);
        }
        if (request.clear) {
          await this.cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", modifiers: 2 }, callOpts);
          await this.cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", modifiers: 2 }, callOpts);
          await this.cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 }, callOpts);
          await this.cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 }, callOpts);
        }
        await this.cdp.send("Input.insertText", { text: request.text }, callOpts);
        if (request.submit) {
          await this.cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" }, callOpts);
          await this.cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 }, callOpts);
        }
        this.state.focused = isFocusableField(targetMeta) ? targetMeta : undefined;
        textPreview = isSecret ? "••••" : escapeUntrustedFence(compactText(request.text, 80));
        summary = label ? `Typed ${request.text.length} chars into ${label}` : `Typed ${request.text.length} chars`;
      } else if (kind === "key") {
        const resolved = resolveKeyPress({ key: request.key, modifiers: request.modifiers });
        if (bound?.backendDOMNodeId) {
          await this.cdp.send("DOM.focus", { backendNodeId: bound.backendDOMNodeId }, callOpts).catch(() => {});
        }
        const { key, code, windowsVirtualKeyCode, text } = resolved.descriptor;
        await this.cdp.send(
          "Input.dispatchKeyEvent",
          {
            type: "keyDown",
            key,
            code,
            modifiers: resolved.mask,
            ...(windowsVirtualKeyCode !== undefined ? { windowsVirtualKeyCode } : {}),
            ...(text !== undefined ? { text } : {}),
          },
          callOpts,
        );
        await this.cdp.send(
          "Input.dispatchKeyEvent",
          {
            type: "keyUp",
            key,
            code,
            modifiers: resolved.mask,
            ...(windowsVirtualKeyCode !== undefined ? { windowsVirtualKeyCode } : {}),
          },
          callOpts,
        );
        if (bound) this.state.focused = targetMeta;
        if (resolved.descriptor.key === "Tab") this.state.focused = undefined;
        summary = `Pressed ${[...resolved.modifiers, resolved.descriptor.key === " " ? "Space" : resolved.descriptor.key].join("+")}`;
      } else if (kind === "scroll") {
        scrollDelta = normalizeScrollDelta(request);
        const scrollPoint = point ?? { x: 100, y: 100 };
        point = scrollPoint;
        await this.cdp.send(
          "Input.dispatchMouseEvent",
          {
            type: "mouseWheel",
            x: scrollPoint.x,
            y: scrollPoint.y,
            deltaX: scrollDelta.dx,
            deltaY: scrollDelta.dy,
          },
          callOpts,
        );
        summary = `Scrolled (${scrollDelta.dx}, ${scrollDelta.dy})`;
      } else if (kind === "navigate") {
        const navAc = new AbortController();
        const onOuterAbort = () => navAc.abort();
        options.signal?.addEventListener("abort", onOuterAbort, { once: true });
        const loadPromise = this.cdp.waitForEvent
          ? this.cdp.waitForEvent("Page.loadEventFired", { timeoutMs, signal: navAc.signal })
          : null;
        loadPromise?.catch(() => {});
        try {
          const navRes = await this.cdp.send<{ frameId?: string; loaderId?: string; errorText?: string }>(
            "Page.navigate",
            { url: request.url },
            callOpts,
          );
          if (navRes?.errorText) {
            navAc.abort();
            return fail("navigation_failed", `Navigation failed: ${navRes.errorText}`, {
              tier: "raw",
              summary: `Navigate failed: ${navRes.errorText}`,
            });
          }
          // Page.navigate answers without a loaderId for a same-document move (a hash-only change): no new document loads, so
          // Page.loadEventFired never comes and waiting for it only ran into the 15 s timeout.
          const sameDocument = !navRes?.loaderId;
          if (loadPromise && !sameDocument) {
            await loadPromise.catch((err: unknown) => {
              if (
                err instanceof CdpError &&
                (err.code === "timeout" || err.code === "pane_closed" || (err.code === "aborted" && options.signal?.aborted))
              ) {
                throw err;
              }
            });
          }
        } finally {
          navAc.abort();
          options.signal?.removeEventListener("abort", onOuterAbort);
        }
        this.notifyNavigation(request.url);
        navigated = true;
        landedUrl = request.url;
        summary = `Navigated to ${originOf(request.url) || request.url}`;
      } else if (kind === "select") {
        if (!bound?.backendDOMNodeId) {
          return fail("unsupported_action", "select target must have a backendDOMNodeId.", { tier, target_ref: targetRef, point, box, label });
        }
        const resolvedNode = await this.cdp.send<{ object?: { objectId?: string } }>(
          "DOM.resolveNode",
          { backendNodeId: bound.backendDOMNodeId },
          callOpts,
        );
        const objectId = resolvedNode?.object?.objectId;
        if (!objectId) {
          return fail("stale_ref", `Could not resolve select element ${targetRef}.`, { tier, target_ref: targetRef, point, box, label });
        }
        await this.cdp.send(
          "Runtime.callFunctionOn",
          {
            objectId,
            functionDeclaration: `function(val, lbl, idx) {
              const opts = Array.from(this.options || []);
              let match = -1;
              if (typeof idx === 'number' && idx >= 0 && idx < opts.length) match = idx;
              else if (val !== undefined) match = opts.findIndex((o) => o.value === val);
              else if (lbl !== undefined) match = opts.findIndex((o) => o.text.trim() === lbl);
              if (match < 0) return { ok: false };
              this.selectedIndex = match;
              this.dispatchEvent(new Event('input', { bubbles: true }));
              this.dispatchEvent(new Event('change', { bubbles: true }));
              return { ok: true, value: opts[match].value };
            }`,
            arguments: [
              { value: request.value },
              { value: request.label },
              { value: request.index },
            ],
            returnByValue: true,
          },
          callOpts,
        );
        const chosen = request.label ?? request.value ?? (request.index !== undefined ? `#${request.index}` : "");
        summary = label ? `Selected "${chosen}" in ${label}` : `Selected "${chosen}"`;
      } else if (kind === "wait") {
        if (request.load) {
          if (this.cdp.waitForEvent) {
            await this.cdp.waitForEvent("Page.loadEventFired", { timeoutMs, signal: options.signal });
          }
          summary = "Waited for page load";
        } else if (request.text || request.ref) {
          const deadline = Date.now() + timeoutMs;
          let matched = false;
          while (Date.now() <= deadline) {
            const snap = await captureSnapshot({
              cdp: this.cdp,
              refs: this.refs,
              scope: this.getScope(),
              budget: "turn",
              timeoutMs: Math.max(50, deadline - Date.now()),
              signal: options.signal,
            });
            const hasText = request.text ? snap.text.includes(request.text) : true;
            const hasRef = request.ref ? snap.refs.some((r) => r.ref === request.ref) : true;
            if (hasText && hasRef) {
              matched = true;
              break;
            }
            const remaining = deadline - Date.now();
            if (remaining <= 0) break;
            await delay(Math.min(50, remaining), options.signal);
          }
          if (!matched) {
            return fail("timeout", `Wait condition timed out after ${timeoutMs}ms.`, { tier, target_ref: targetRef, point, box, label });
          }
          summary = request.text ? `Waited for text "${request.text}"` : `Waited for ref ${request.ref}`;
        } else {
          const waitMs = Math.max(0, Math.min(timeoutMs, request.ms ?? 100));
          await delay(waitMs, options.signal);
          summary = `Waited ${waitMs}ms`;
        }
      } else if (kind === "screenshot") {
        const format = request.format ?? "jpeg";
        const quality = format === "jpeg" ? (request.quality ?? 70) : undefined;
        const shot = await this.cdp.send<{ data?: string }>(
          "Page.captureScreenshot",
          {
            format,
            ...(quality !== undefined ? { quality } : {}),
            ...(box ? { clip: { x: box.x, y: box.y, width: box.w, height: box.h, scale: 1 } } : {}),
          },
          callOpts,
        );
        if (!shot?.data) {
          return fail("screenshot_unavailable", "Page.captureScreenshot returned no image data.", { tier, target_ref: targetRef, point, box, label });
        }
        const bytes = new Uint8Array(Buffer.from(shot.data, "base64"));
        screenshotOut = {
          data: bytes,
          base64: shot.data,
          mimeType: format === "png" ? "image/png" : "image/jpeg",
        };
        summary = label ? `Captured screenshot of ${label}` : "Captured screenshot";
        if (!box) {
          const lm = await this.cdp
            .send<{ cssLayoutViewport?: { clientWidth?: number; clientHeight?: number }; layoutViewport?: { clientWidth?: number; clientHeight?: number } }>("Page.getLayoutMetrics", {}, callOpts)
            .catch(() => null);
          const v = lm?.cssLayoutViewport ?? lm?.layoutViewport;
          if (Number(v?.clientWidth) > 0 && Number(v?.clientHeight) > 0) {
            viewportOut = { w: Number(v!.clientWidth), h: Number(v!.clientHeight) };
            summary = `${summary} (page is ${viewportOut.w}x${viewportOut.h} CSS px; x and y clicks use these units)`;
          }
        }
      }
    } catch (err) {
      const mapped = mapCdpError(err);
      return fail(mapped.code, mapped.message, {
        tier,
        target_ref: targetRef,
        point,
        box,
        label,
        secret: isSecret,
        irreversible: isIrreversible,
        irreversible_class: classification.irreversibleClass,
      });
    }

    let snapshot: SnapshotResult | undefined;
    let snapshotError: string | undefined;
    if (!options.skipSnapshot && MUTATING_KINDS.has(kind)) {
      try {
        snapshot = await captureSnapshot({
          cdp: this.cdp,
          refs: this.refs,
          scope: this.getScope(),
          budget: "postAction",
          url: landedUrl ?? (this.state.currentUrl || undefined),
          timeoutMs,
          signal: options.signal,
        });
        landedUrl = snapshot.url || landedUrl;
        landedTitle = snapshot.title || landedTitle;
      } catch (err) {
        snapshotError = err instanceof CdpError ? err.code : "snapshot_failed";
      }
    }

    return {
      ok: true,
      kind,
      tier,
      target_ref: targetRef,
      point,
      box,
      label,
      summary: boundSummary(healed ? `${summary} (ref ${healed.from} was stale; used ${healed.to})` : summary),
      secret: isSecret,
      irreversible: isIrreversible,
      irreversible_class: classification.irreversibleClass,
      ...(textPreview !== undefined ? { text_preview: textPreview } : {}),
      ...(scrollDelta ? { scroll: scrollDelta } : {}),
      ...(landedUrl ? { url: landedUrl } : {}),
      ...(landedTitle ? { title: landedTitle } : {}),
      ...(navigated ? { navigated } : {}),
      ...(screenshotOut ? { screenshot: screenshotOut } : {}),
      ...(viewportOut ? { viewport: viewportOut } : {}),
      ...(healed ? { healed } : {}),
      ...(snapshot ? { snapshot } : {}),
      ...(snapshotError ? { snapshot_error: snapshotError } : {}),
    };
  }

  private async runBatch(request: BatchAction, options: ActionExecutionOptions): Promise<BatchActionResult> {
    const actions = request.actions;
    const stopOnError = request.stopOnError !== false;

    const batchError = (code: DriverErrorCode, message: string): BatchActionResult => ({
      ok: false,
      kind: "batch",
      tier: "raw",
      summary: boundSummary(`Batch rejected (${code})`),
      status: "stopped",
      stopped_reason: code,
      steps: [],
      completed: 0,
      remaining: Array.isArray(actions) ? actions.length : 0,
      navigated: false,
      error: { code, message },
    });

    if (!Array.isArray(actions) || actions.length === 0) {
      return batchError("invalid_batch", "Batch requires a non-empty actions array.");
    }
    if (actions.length > BATCH_MAX_STEPS) {
      return batchError("batch_too_large", `Batch allows at most ${BATCH_MAX_STEPS} steps (got ${actions.length}).`);
    }
    for (let i = 0; i < actions.length; i += 1) {
      const step = actions[i] as unknown as { kind?: string };
      if (!step || typeof step !== "object" || step.kind === "batch" || step.kind === "screenshot") {
        return batchError(
          "batch_action_not_allowed",
          `Step ${i + 1} (${step?.kind ?? "unknown"}) is not allowed inside a batch.`,
        );
      }
    }

    await this.syncState();
    let expectedGen = options.expectedDocumentGeneration ?? this.state.documentGeneration;
    if (this.state.leaseState !== "agent") {
      return batchError("controller_paused", `Pane lease is ${this.state.leaseState}; cannot run batch.`);
    }
    if (expectedGen !== this.state.documentGeneration) {
      return batchError("stale_document", "Document generation changed before batch started.");
    }

    const steps: BatchStepResult[] = [];
    let completed = 0;
    let navigated = false;
    let failed = false;
    let stoppedReason: DriverErrorCode | undefined;

    for (let i = 0; i < actions.length; i += 1) {
      if (i > 0) {
        await this.syncState();
        if (this.state.leaseState !== "agent") {
          stoppedReason = "controller_paused";
          break;
        }
        if (this.state.documentGeneration !== expectedGen) {
          stoppedReason = "stale_document";
          break;
        }
      }

      const stepReq = actions[i]!;
      const outcome = await this.runSingle(stepReq, {
        expectedDocumentGeneration: expectedGen,
        skipSnapshot: true,
        signal: options.signal,
        timeoutMs: request.timeoutMs ?? options.timeoutMs,
      });

      if (outcome.ok) {
        completed += 1;
        steps.push({
          index: i,
          kind: outcome.kind,
          ok: true,
          tier: outcome.tier,
          point: outcome.point,
          box: outcome.box,
          label: outcome.label,
          summary: outcome.summary,
        });
        if (outcome.navigated) {
          navigated = true;
          expectedGen = this.state.documentGeneration;
        }
      } else {
        failed = true;
        steps.push({
          index: i,
          kind: stepReq.kind,
          ok: false,
          tier: outcome.tier,
          point: outcome.point,
          box: outcome.box,
          label: outcome.label,
          summary: outcome.summary,
          error: outcome.error,
        });
        if (stopOnError || BATCH_FATAL_CODES.has(outcome.error.code)) {
          stoppedReason = outcome.error.code;
          break;
        }
      }
    }

    let snapshot: SnapshotResult | undefined;
    let snapshotError: string | undefined;
    if (stoppedReason !== "controller_paused" && stoppedReason !== "pane_closed") {
      try {
        snapshot = await captureSnapshot({
          cdp: this.cdp,
          refs: this.refs,
          scope: this.getScope(),
          budget: "postAction",
          url: this.state.currentUrl || undefined,
          timeoutMs: request.timeoutMs ?? options.timeoutMs ?? this.defaultTimeoutMs,
          signal: options.signal,
        });
      } catch (err) {
        snapshotError = err instanceof CdpError ? err.code : "snapshot_failed";
      }
    }

    const status: BatchActionResult["status"] = stoppedReason
      ? "stopped"
      : failed
        ? "completed_with_errors"
        : "completed";

    return {
      ok: !stoppedReason && !failed,
      kind: "batch",
      tier: steps[steps.length - 1]?.tier ?? "raw",
      summary: boundSummary(`Batch ${status}: ${completed}/${actions.length} steps`),
      status,
      ...(stoppedReason ? { stopped_reason: stoppedReason } : {}),
      steps,
      completed,
      remaining: actions.length - steps.length,
      navigated,
      ...(snapshot ? { snapshot } : {}),
      ...(snapshotError ? { snapshot_error: snapshotError } : {}),
      ...(stoppedReason ? { error: { code: stoppedReason, message: `Batch stopped: ${stoppedReason}` } } : {}),
    };
  }
}
