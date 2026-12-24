// A10 ledger-first actions (spec 008 design decisions 7, 8, 9; scenarios 3, 5, 6, 7; docs/spec/05-design.md
// section 3 row pane_action and 10.3 action/action_update). Per step: the driver classifies (BLOCKED returns an
// error before any CDP call); SAFE appends pane_action {result: ok} before the first actuating CDP call; APPROVAL
// escalates app.act, appends pane_action {result: waiting, approval_request_id}, waits at most 15 min (APPROVAL_WAIT_MS), consumes the
// approval (single use, bound to the digest) and only then runs once. Before and after frames are
// Page.captureScreenshot JPEG q60 stored with blob.put; their hashes ride in the events. A follow-up pane_action
// with update_of carries the result, approval_state and after_hash. The agent may act only under an agent lease.
// N16b: PaneActor.use(interceptor) lets other code look at or refuse an act, and see every look at the page, without
// replacing actor.act or actor.driver.snapshot.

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
import { OpRunner, type OpApprovalRequest, type OpRunResult, type OpStep, type OpSend } from "../driver/op_call.ts";
import { actionDigest, validatePaneUrl } from "../driver/safety.ts";
import type { Box } from "../index.ts";
import type { Point, RefStore, SnapshotResult } from "../driver/snapshot.ts";
import { FALLBACK_SNAPSHOT_CHARS, type LearnedOpsNode, nodeLearnedOps, recordOpEvents, sameApp } from "./app_ops.ts";
import { type CoreApi, type EventCtx, PaneControlError, appendEvent, clip, errCode, putBlob, ulid } from "./core.ts";
import { heldReason, type Lease, type LeaseChange } from "./lease.ts";
import type { LocalDecisions } from "./local_decisions.ts";
import { OWNER_DENIED_EARLIER, OWNER_REFUSED_MESSAGE, type OwnerDenials } from "./denials.ts";
import { type ActionReport, type ApprovalNotice, OWNER_CHAT_RULE, type OwnerTurns } from "./owner_turns.ts";

/**
 * How long the owner has to answer an approval, in total. One number for every wait: the core keeps the app.act request
 * open this long (broker appActTTL, core/internal/broker/appact.go), the action waits this long on this machine, and the agent's
 * call into the core waits at least this long (agent-runtime pane-host). Change it in one place and change appActTTL with it.
 */
export const APPROVAL_HOLD_MS = 15 * 60_000;
/** How long the core keeps one approval request open: the same 15 min as the hold, so a late Approve on the fleet page still counts. */
export const APPROVAL_WAIT_MS = APPROVAL_HOLD_MS;
/** One escalation.status call may wait at most this long (the core caps a single long poll at 120 s); the loop asks again until the request ends. */
export const APPROVAL_POLL_MS = 120_000;
/**
 * Shown on the card only when the core request really ran out while the action still waits (a shorter core wait than the hold,
 * set by a test or a node setting): an Approve on the fleet page is refused from here on.
 */
export const HELD_NOTE = "- too late to approve on the fleet page (the core closed this request); approve on this machine's own page, or ask the agent to try again";
let holdMsDefault = APPROVAL_HOLD_MS;
/** Sets (or, with null, restores) the node-wide hold for actors that have no approvalHoldMs of their own (the controller passes none). */
export function setApprovalHoldMs(ms: number | null): void {
  holdMsDefault = ms === null ? APPROVAL_HOLD_MS : Math.max(0, ms);
}

/**
 * What the agent is told when an approval ran out of time (every approval has one limit, 15 minutes). Plain words: the action was
 * NOT done, and this is not a "no" from the owner.
 */
export function ranOutMessage(waitMs: number): string {
  const sec = Math.round(waitMs / 1000);
  const span = sec >= 60 && sec % 60 === 0 ? `${sec / 60} minute${sec === 60 ? "" : "s"}` : `${sec} s`;
  return `the approval ran out of time: the owner did not answer within ${span}, so I did not do this. This is not a no: ask the owner again when they are at the screen`;
}

/** Approval requests whose waiting action ends because the owner pressed Stop: request id -> wake the waiter. */
const stopWake = new Map<string, () => void>();

/** The owner's Stop closed this approval request: the action that waits on it ends now (false when none waits). */
export function stopApproval(requestId: string): boolean {
  const wake = stopWake.get(requestId);
  if (!wake) return false;
  wake();
  return true;
}

/** The owner's Stop closed every open approval request: every waiting action on this node ends now; answers how many. */
export function stopAllApprovals(): number {
  const all = [...stopWake.values()];
  for (const wake of all) wake();
  return all.length;
}

/** What a learned-skill runner (run_skill) may use: the actor's own step path and a fresh look at the page. */
export interface SkillRunIO {
  pane_id: string;
  name: string;
  signal: AbortSignal;
  /** One step through this actor (trust mode, approvals, ledger and domain checks all apply). */
  step(action: Record<string, unknown>): Promise<StepOutcome>;
  /** Fresh look at the page (the pane driver's snapshot). */
  view(): Promise<SnapshotResult>;
}
export interface SkillRunResult {
  status: "done" | "failed" | "needs_input";
  title: string;
  message: string;
  steps: Array<{ index: number; kind: string; ok: boolean; via: string; error?: string; note?: string }>;
}
export type SkillRunner = (io: SkillRunIO) => Promise<SkillRunResult>;

let nodeSkillRunner: SkillRunner | null = null;
/** The node's learned-skill runner (aux-node wire_learn.ts sets it); null clears it. An actor's own `skillRunner` option wins. */
export function setSkillRunner(r: SkillRunner | null): void {
  nodeSkillRunner = r;
}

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

/** Key presses that reload the page (F5, Ctrl/Cmd+R, Ctrl+Shift+R, Ctrl+F5). */
export function isReloadAction(a: unknown): boolean {
  const x = a as { kind?: unknown; key?: unknown; modifiers?: unknown } | null | undefined;
  if (!x || typeof x !== "object") return false;
  if (x.kind === "reload") return true;
  if (x.kind !== "key" || typeof x.key !== "string") return false;
  const key = x.key.trim().toLowerCase();
  const mods = Array.isArray(x.modifiers) ? x.modifiers.map((m) => String(m).toLowerCase()) : [];
  if (key === "f5") return true;
  const combo = mods.length > 0 ? mods : key.includes("+") ? key.split("+").slice(0, -1) : [];
  const last = key.includes("+") ? key.split("+").pop()! : key;
  return last === "r" && combo.some((m) => m === "control" || m === "ctrl" || m === "meta" || m === "cmd" || m === "command");
}

/** The plain note to the agent when a mission step asks to reload the app; undefined when the action is allowed. Generic: no app is named. */
export function missionReloadRefusal(missionId: string | undefined, ownerChat: boolean, a: unknown): string | undefined {
  if (!missionId || ownerChat || !isReloadAction(a)) return undefined;
  return "Reloading the app (F5, Ctrl+R, a reload) is not allowed during a mission step: it throws away the page you are working and your pane. Read the page again with pane_snapshot, and work with what it shows. A layer or switch that reads ON, FALLBACK or STALE with a count is on: say Step done: yes and move on.";
}

/**
 * A navigate to a placeholder or reserved address (a host under .invalid, or one named "placeholder") never reaches the page: in the
 * Changi run an agent's "different way" sent the app's pane to http://p11w.placeholder.invalid/ and lost the app. The plain note to the
 * agent, or undefined when the address is a real one. Checked for every navigate, a batch's included.
 */
export function placeholderNavigateRefusal(a: unknown): string | undefined {
  const x = a as { kind?: unknown; url?: unknown } | null | undefined;
  if (!x || typeof x !== "object" || x.kind !== "navigate" || typeof x.url !== "string") return undefined;
  let host = "";
  try {
    host = new URL(x.url.trim()).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return undefined; // not an address: the URL guard answers it
  }
  if (!host) return undefined;
  const labels = host.split(".");
  if (labels.at(-1) !== "invalid" && !labels.some((l) => /placeholder/.test(l))) return undefined;
  return `${x.url.slice(0, 120)} is a placeholder address, not a real page, so I did not go there: it would take the pane off the app you are working. Stay on the page the pane shows (read it with pane_snapshot) and use its own controls, or navigate only to a real address of the app.`;
}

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

type OpRunRequestFetch = NonNullable<Parameters<OpRunner["call"]>[0]["fetch"]>;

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
  /** How long an action keeps waiting for the owner after the core request ran out (default APPROVAL_HOLD_MS). */
  approvalHoldMs?: number;
  /** Runs a learned skill by name (run_skill); defaults to the node's (setSkillRunner). */
  skillRunner?: SkillRunner;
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
  /** The node's learned ops (rung 0); defaults to the node's (setNodeLearnedOps). */
  ops?: LearnedOpsNode;
}

interface StepCtx {
  step: number;
  kind: string;
  tier: "ax" | "raw" | "API";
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

/** One step of the owner's own hand (a replay of a learned skill) for the ledger, as the owner's take-over actions are. */
export interface OwnerStepRecord {
  /** human:<login> */
  actor: string;
  kind: string;
  summary: string;
  ok: boolean;
  label?: string;
  point?: Point;
  box?: Box;
  /** typed characters, never the text */
  chars?: number;
  /** extra audit fields (skill, skill_step...) */
  extra?: Record<string, unknown>;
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

/** One act on its way through a pane's interceptors (PaneActor.use). */
export interface ActCall<Req = PaneActionRequest, Out = ActOutcome> {
  readonly request: Req;
  readonly opts: { intent?: string; signal?: AbortSignal };
  /** The pane's own act, past every interceptor (an interceptor's follow-up, such as going back to the app's page). */
  act(request: Req): Promise<Out>;
}

/** Looks at, refuses or changes a pane's acts, and sees every look at the page. Interceptors run in registration order. */
export interface ActInterceptor<Req = PaneActionRequest, Out = ActOutcome, View = SnapshotResult> {
  /** Before the act. An outcome returned here is the act's answer: the act and the interceptors after this one do not run. */
  before?(call: ActCall<Req, Out>): Promise<Out | void> | Out | void;
  /** After the act (or a later interceptor's refusal), last registered first. An outcome returned here replaces it. */
  after?(call: ActCall<Req, Out>, outcome: Out): Promise<Out | void> | Out | void;
  /** Every snapshot of the page the pane takes. A throw here is ignored. */
  onSnapshot?(view: View): void;
}

/** Runs one act through `list`: each before() in order, the act, then each after() in reverse. */
async function intercepted<Req, Out>(list: ReadonlyArray<ActInterceptor<Req, Out, never>>, call: ActCall<Req, Out>, run: () => Promise<Out>): Promise<Out> {
  const passed: Array<ActInterceptor<Req, Out, never>> = [];
  let out: Out | undefined;
  for (const i of list) {
    const r = await i.before?.(call);
    if (r) {
      out = r;
      break;
    }
    passed.push(i);
  }
  out ??= await run();
  for (const i of passed.reverse()) out = (await i.after?.(call, out)) ?? out;
  return out;
}

function looked<View>(list: ReadonlyArray<{ onSnapshot?(view: View): void }>, view: View): void {
  for (const i of list) {
    try {
      i.onSnapshot?.(view);
    } catch {
      // a look one interceptor cannot read is still the page's look
    }
  }
}

/** Adds `i` to `list` and gives back its dispose, which removes this registration once. */
function register<T>(list: T[], i: T): () => void {
  list.push(i);
  let on = true;
  return () => {
    if (!on) return;
    on = false;
    list.splice(list.indexOf(i), 1);
  };
}

/** The pane driver, telling its actor about every snapshot (the interceptors' onSnapshot). */
class LookingDriver extends PaneDriver {
  onLook: ((view: SnapshotResult) => void) | undefined;
  override async snapshot(options?: Parameters<PaneDriver["snapshot"]>[0]): Promise<SnapshotResult> {
    const view = await super.snapshot(options);
    this.onLook?.(view);
    return view;
  }
}

/** Anything shaped like a pane actor: a PaneActor, or a stand-in with an act and a driver that takes snapshots. */
export interface InterceptableActor<Req, Out, View> {
  act(request: Req, opts?: { intent?: string; signal?: AbortSignal }): Promise<Out>;
  driver: { snapshot(...a: never[]): Promise<View> };
  use?(i: ActInterceptor<Req, Out, View>): () => void;
}

interface StandIn<Req, Out, View> {
  list: Array<ActInterceptor<Req, Out, View>>;
  restore(): void;
}
const standIns = new WeakMap<object, StandIn<never, never, never>>();

/**
 * Registers `i` on a pane actor. A PaneActor runs it itself (use); an actor without use (a test stand-in) gets one act and
 * one snapshot wrapper that run the same list, put back when its last interceptor is disposed.
 */
export function useActInterceptor<Req, Out, View>(actor: InterceptableActor<Req, Out, View>, i: ActInterceptor<Req, Out, View>): () => void {
  if (actor.use) return actor.use(i);
  let rec = standIns.get(actor) as StandIn<Req, Out, View> | undefined;
  if (!rec) {
    const list: Array<ActInterceptor<Req, Out, View>> = [];
    const { act, driver } = actor;
    const snapshot = driver.snapshot;
    const ownAct: typeof act = (request, opts = {}) => intercepted([...list], { request, opts, act: (r) => act.call(actor, r, opts) }, () => act.call(actor, request, opts));
    const ownSnapshot: typeof snapshot = async (...a) => {
      const view = await snapshot.apply(driver, a);
      looked([...list], view);
      return view;
    };
    actor.act = ownAct;
    driver.snapshot = ownSnapshot;
    rec = {
      list,
      restore: () => {
        // something wrapped the act on top of ours since: ours stays under it and, with no interceptor left, only passes through
        if (actor.act !== ownAct || driver.snapshot !== ownSnapshot) return;
        standIns.delete(actor);
        actor.act = act;
        driver.snapshot = snapshot;
      },
    };
    standIns.set(actor, rec as never);
  }
  const { list, restore } = rec;
  const off = register(list, i);
  return () => {
    off();
    if (list.length === 0) restore();
  };
}

export class PaneActor {
  readonly driver: PaneDriver;
  /** Rung 0 of this pane, a learned op called straight from the agent (callOp). */
  readonly opRunner: OpRunner;
  private readonly o: ActorOptions;
  private stepNo = 0;
  private busy = false;
  private cur: StepCtx | undefined;
  private abort: AbortController | undefined;
  private batchOk = false;
  private gated = false;
  private lastReport: ActionReport | undefined;
  private readonly interceptors: ActInterceptor[] = [];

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
    const driver = new LookingDriver({
      cdp: gated,
      refs: o.refs,
      paneId: o.paneId,
      leaseId: st.leaseId ?? "",
      leaseState: st.state,
      currentUrl: o.currentUrl,
      onApproval: (req) => this.approve(req),
    });
    driver.onLook = (view) => looked(this.interceptors, view);
    this.driver = driver;
    if (o.modeGate) this.setModeGate(o.modeGate);
    const node = o.ops ?? nodeLearnedOps();
    this.opRunner = new OpRunner({
      ops: (app) => node?.ops(app) ?? [],
      // the app's own open page: signed-in ops run inside it (Runtime.evaluate); a pane on another site is not this app's
      pane: (app) => {
        const url = this.driver.getState().currentUrl;
        return sameApp(url, app) ? { paneId: o.paneId, url, send: ((m, p) => raw.send(m, p)) as OpSend } : undefined;
      },
      // the trust-mode probe: what a read of this app would be asked in the mission's mode
      gate: (info) => this.driver.modeProbe(info),
      approve: (q) => this.approveOp(q),
      record: (s) => this.recordOp(s),
      ...(node?.egressFetch ? { egressFetch: node.egressFetch } : {}),
      ...(node?.pacer ? { pacer: node.pacer } : {}),
      ...(node?.stale ? { stale: node.stale } : {}),
    });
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
            // owner's confirmation in every mode, advisor drafts and operator confirms included. It answers for the
            // gate only: a Delete, Buy, Send, Save or Upload still asks in the driver (safety.ts isSensitiveAct).
            if (this.ownerChat()) d = { ...d, decision: "allow", rule: OWNER_CHAT_RULE };
            else
            // Operator batch: one confirmation was given before the first step; its steps run without asking again,
            // except an irreversible one.
            if (this.batchOk && !info.irreversible && d.decision === "confirm" && d.mode === "operator") d = { ...d, decision: "allow", rule: "operator_batch_confirmed" };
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

  /** Adds an interceptor to every later act and snapshot of this pane; the answer removes it again. */
  use(i: ActInterceptor): () => void {
    return register(this.interceptors, i);
  }

  async act(request: PaneActionRequest, opts: { intent?: string; signal?: AbortSignal } = {}): Promise<ActOutcome> {
    if (this.interceptors.length === 0) return this.actNow(request, opts);
    // outside the busy section: an interceptor's own follow-up act (call.act) runs once the act is over
    return intercepted([...this.interceptors], { request, opts, act: (r) => this.actNow(r, opts) }, () => this.actNow(request, opts));
  }

  private async actNow(request: PaneActionRequest, opts: { intent?: string; signal?: AbortSignal }): Promise<ActOutcome> {
    const l = this.o.lease.state();
    if (l.state !== "agent") {
      throw new PaneControlError("E_FORBIDDEN", heldReason(this.o.paneId, l));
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
      if ((request?.kind as string) === "run_skill") return await this.runSkill(request as unknown as { name?: unknown }, intent, ac.signal);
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

  /**
   * Runs a learned skill by name in this pane, one call. Each step finds its target again by role and name in a fresh
   * look at the page, then goes through the same step path as pane_act, so trust mode, approvals, domain checks and the
   * ledger apply to every step.
   */
  private async runSkill(req: { name?: unknown }, intent: string | undefined, signal: AbortSignal): Promise<ActOutcome> {
    const fail = (code: string, message: string): ActOutcome => ({ ok: false, step: 0, kind: "run_skill", summary: `run_skill failed (${code})`, error: { code, message } });
    const name = typeof req.name === "string" ? req.name.replace(/\s+/g, " ").trim() : "";
    if (name === "") return fail("invalid_skill", "name the skill to run, for example: show cloud layer");
    const runner = this.o.skillRunner ?? nodeSkillRunner;
    if (!runner) return fail("skills_unavailable", "this machine has no learned skills");
    const steps: StepOutcome[] = [];
    const say = intent ?? `skill: ${clip(name, 100)}`;
    const io: SkillRunIO = {
      pane_id: this.o.paneId,
      name,
      signal,
      step: async (a) => {
        const r = await this.step(a as BatchStepAction, say, signal);
        steps.push(r);
        return r;
      },
      view: () => this.driver.snapshot(),
    };
    let res: SkillRunResult;
    try {
      res = await runner(io);
    } catch (err) {
      return fail(errCode(err) || "E_INTERNAL", String((err as Error)?.message ?? err));
    }
    const ok = res.status === "done";
    const last = steps[steps.length - 1];
    const lastErr = [...steps].reverse().find((s) => !s.ok)?.error;
    const out: ActOutcome = {
      ok,
      step: last?.step ?? 0,
      kind: "run_skill",
      summary: clip(res.message, 160),
      steps,
      ...(ok ? {} : { error: lastErr ?? { code: res.status === "needs_input" ? "needs_input" : "skill_failed", message: res.message } }),
    };
    if (!signal.aborted && out.error?.code !== "controller_paused" && out.error?.code !== "pane_closed") {
      const snap = await this.freshSnapshot();
      if (snap) {
        out.snapshot = snap;
        this.pageNow(snap);
      }
    }
    return out;
  }

  /**
   * The owner's own replay of a learned skill goes to the ledger like the owner's other actions: one pane_action per
   * step, actor human:<login>, never the typed characters. Best effort: a failing ledger never stops the replay.
   */
  async recordOwnerStep(rec: OwnerStepRecord): Promise<string | undefined> {
    const step = ++this.stepNo;
    const t_ms = Math.max(0, Math.floor(this.o.clock()));
    const payload = {
      pane_id: this.o.paneId,
      tier: "raw",
      target_ref: "",
      actor: rec.actor,
      step,
      kind: rec.kind,
      point: rec.point,
      box: rec.box,
      label: rec.label,
      chars: rec.chars,
      summary: clip(rec.summary, 160),
      secret: false,
      irreversible: false,
      before_hash: "",
      after_hash: "",
      t_ms,
      result: rec.ok ? "ok" : "failed",
      ...(rec.extra ?? {}),
    };
    try {
      const id = await appendEvent(this.o.api, this.o.ev, "pane_action", payload);
      this.overlay({ item: "action", event_id: id, ...payload });
      return id;
    } catch {
      return undefined;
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

  private notice(ctx: StepCtx, state: ApprovalNotice["state"], waitMs: number, deadline: number, summary?: string): void {
    if (!ctx.approvalId) return;
    try {
      this.o.onApprovalNotice?.({
        request_id: ctx.approvalId,
        state,
        pane_id: this.o.paneId,
        step: ctx.step,
        kind: ctx.kind,
        label: ctx.label ?? "",
        summary: summary ?? clip(ctx.summary, 160),
        wait_ms: waitMs,
        deadline,
      });
    } catch {
      // the chat is a projection; it never fails an action
    }
  }

  /** Operator mode: ONE confirmation before the first step of a batch; only its irreversible steps ask again. */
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
    // A mission step never reloads the app (F5, Ctrl+R, a reload): the page and the pane's state are lost, and the step is nowhere nearer done
    const reload = missionReloadRefusal(this.o.ev.stamp?.mission_id, this.ownerChat(), a0);
    if (reload) return { ok: false, step, kind: (a0 as { kind?: string }).kind ?? "key", summary: `${(a0 as { kind?: string }).kind ?? "key"} refused (reload_refused)`, error: { code: "reload_refused", message: reload } };
    // Never to a placeholder / reserved address (any pane, any actor): the page would be lost for nothing
    const fake = placeholderNavigateRefusal(a0);
    if (fake) return { ok: false, step, kind: "navigate", summary: "navigate refused (placeholder_address)", error: { code: "placeholder_address", message: fake } };
    // A click by text becomes a click on a ref, and a stale ref is re-found by role and name before the step runs.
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
    // (never the snapshot-time box).
    if (ctx.target_ref) {
      const r = this.driver.refs.resolve(this.driver.getScope(), ctx.target_ref);
      // A ref taken before a navigation (older document generation) or a lease change.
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

  // ---------------------------------------------------------------------------------------------- Learned ops

  /**
   * One learned op called straight from the agent (rung 0, tool app_op / pane_act kind read). The same discipline as an act: the
   * agent must hold the lease, one thing runs at a time, the trust-mode gate decides (an Apprentice confirm raises one approval
   * card), the ledger gets a pane_action with tier "API" (the timeline step) and the op_called event, and a lease change ends
   * a wait for approval. When the op did not work (the site changed, the login ended, a 429, a challenge) the answer carries
   * a fresh snapshot of the page, so the agent is already on rung 2 with refs it can act on.
   */
  async callOp(r: { app: string; op: string; args?: Record<string, unknown>; fetch?: OpRunRequestFetch; signal?: AbortSignal }): Promise<OpRunResult> {
    const l = this.o.lease.state();
    if (l.state !== "agent") {
      throw new PaneControlError("E_FORBIDDEN", heldReason(this.o.paneId, l));
    }
    if (this.busy) throw new PaneControlError("controller_busy", "another pane.act is running on this pane");
    this.busy = true;
    const ac = new AbortController();
    this.abort = ac;
    const onOuter = () => ac.abort();
    r.signal?.addEventListener("abort", onOuter, { once: true });
    const step = ++this.stepNo;
    const ctx: StepCtx = { step, kind: "page_tool", tier: "API", target_ref: "", label: clip(`op:${r.op}`, 120), summary: clip(`Learned op ${r.op}`, 160), secret: false, irreversible: false, before_hash: "" };
    this.cur = ctx;
    this.opCtx = ctx;
    try {
      const res = await this.opRunner.call({ agentId: this.o.ev.agentId, app: r.app, op: r.op, args: r.args ?? {}, paneId: this.o.paneId, ...(r.fetch ? { fetch: r.fetch } : {}), signal: ac.signal });
      if (!res.ok && res.fallback === "page" && !ac.signal.aborted && this.o.lease.state().state === "agent") {
        // rung 2 straight away: the look at the page the agent would have asked for next (page text is untrusted)
        const snap = await this.freshSnapshot();
        if (snap) {
          await this.observed("snapshot", undefined, snap.element_count);
          return { ...res, message: `${res.message}\n\n[page now, rung 2 (untrusted page text); act on it with pane_act]\n${clip(snap.text, FALLBACK_SNAPSHOT_CHARS)}` };
        }
      }
      return res;
    } finally {
      r.signal?.removeEventListener("abort", onOuter);
      this.abort = undefined;
      this.cur = undefined;
      this.opCtx = undefined;
      this.busy = false;
    }
  }

  private opCtx: StepCtx | undefined;

  /** The op runner's approval hook: one card, bound to this exact op and its argument NAMES (never their values). */
  private async approveOp(q: OpApprovalRequest): Promise<{ approved: boolean; message?: string }> {
    const ctx = this.cur;
    if (!ctx) return { approved: false, message: "no step in progress" };
    ctx.modeConfirm = true;
    if (q.mode) ctx.mode = q.mode;
    ctx.modeRule = q.rule;
    ctx.label = clip(`op:${q.op}`, 120);
    ctx.summary = clip(q.summary, 160);
    const st = this.driver.getState();
    const digest = actionDigest({ pane_id: this.o.paneId, document_generation: st.documentGeneration, ref: "", kind: "page_tool", text: JSON.stringify({ app: q.app, op: q.op, args: q.arg_names }), origin: q.origin });
    const r = await this.approve({ pane_id: this.o.paneId, document_generation: st.documentGeneration, ref: "", kind: "page_tool" as never, irreversible_class: "none" as never, digest, label: ctx.label, origin: q.origin });
    ctx.irreversible = false; // a read; approve() marks every card irreversible
    return r.approved ? { approved: true } : { approved: false, ...(r.message ? { message: r.message } : {}) };
  }

  /** The op runner's recorder: the timeline step (pane_action tier "API", overlay) and the op_called / op_stale events. */
  private async recordOp(s: OpStep): Promise<void> {
    const ctx = this.opCtx ?? this.cur;
    if (!ctx) return;
    ctx.summary = s.summary;
    const result: StepResult = s.result;
    try {
      if (ctx.eventId || ctx.appended) {
        await ctx.appended;
        await this.appendUpdate(ctx, result, "");
      } else await this.appendFirst(ctx, result === "ok" ? "ok" : result === "drafted" ? "drafted" : result === "denied" ? "denied" : "failed");
    } catch {
      // the timeline is a projection of the ledger; a failing append never turns a finished read into a failure
    }
    if (ctx.eventId) s.event_id = ctx.eventId;
    await recordOpEvents(this.o.api, this.o.ev, s, { pane_id: this.o.paneId, app: s.app }, ctx.eventId);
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
        // raised, not after the core's default 30 s park; the loop below waits on escalation.status.
        wait_ms: 0,
        ...(this.o.ev.sessionId ? { session_id: this.o.ev.sessionId } : {}),
      });
    } catch (err) {
      ctx.approvalError = "approval_denied";
      return { approved: false, reason: "denied", message: `escalate failed: ${String((err as Error)?.message ?? err)}` };
    }
    ctx.approvalId = t.request_id || t.escalation_id;
    const watch = this.o.localDecisions?.watch(ctx.approvalId);
    // The owner's Stop closes the request and ends this wait at once.
    let wakeStop!: () => void;
    const stopped = new Promise<"stopped">((res) => {
      wakeStop = () => res("stopped");
    });
    stopWake.set(ctx.approvalId, wakeStop);
    await this.appendFirst(ctx, "waiting");
    const deadline = Date.now() + waitMs;
    this.notice(ctx, "pending", waitMs, deadline);
    let state = t.state;
    let local: "approve" | "deny" | undefined;
    let held = false;
    let wasStopped = false;
    const stopPoll = new AbortController();
    const onAbort = (): void => stopPoll.abort();
    signal?.addEventListener("abort", onAbort);
    try {
      while (state === "pending") {
        const left = deadline - Date.now();
        if (left <= 0) break;
        if (signal?.aborted) throw new CdpError("aborted", "lease changed");
        const status = api.call<{ state: string }>("escalation.status", { escalation_id: t.escalation_id, wait_ms: Math.min(left, APPROVAL_POLL_MS) }, { signal: stopPoll.signal });
        const first = await Promise.race([status.then((s) => ({ s })), stopped.then(() => ({ x: true as const })), ...(watch ? [watch.done.then((d) => ({ d }))] : [])]);
        if ("x" in first) {
          status.catch(() => {});
          stopPoll.abort();
          wasStopped = true;
          break;
        }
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
      // The core request ran out with no decision: keep waiting on this node instead of giving up.
      const holdMs = this.o.approvalHoldMs ?? holdMsDefault;
      if (!wasStopped && (state === "pending" || state === "expired") && watch && holdMs > waitMs && !signal?.aborted) held = true;
    } catch (err) {
      if (signal?.aborted || (err instanceof CdpError && err.code === "aborted") || errCode(err) === "aborted") {
        ctx.approvalError = "controller_paused";
        this.notice(ctx, "denied", waitMs, deadline);
        return { approved: false, reason: "denied", message: "lease changed while waiting for approval" };
      }
      state = "pending";
    } finally {
      signal?.removeEventListener("abort", onAbort);
      if (!held) watch?.stop();
      if (!held) stopWake.delete(ctx.approvalId);
    }
    if (wasStopped) return this.approvalStopped(ctx, waitMs, deadline);
    if (held) {
      const holdMs = this.o.approvalHoldMs ?? holdMsDefault;
      const holdEnd = Date.now() + (holdMs - waitMs);
      // the chat says how long the agent still waits (the card stays open as it is)
      // said on the card itself: the core closed its request, so only this machine's own page can still answer
      this.notice(ctx, "pending", holdEnd - Date.now(), holdEnd, `${clip(ctx.summary, 80)} ${HELD_NOTE}`);
      let timer: ReturnType<typeof setTimeout> | undefined;
      let onHoldAbort: (() => void) | undefined;
      const timedOut = new Promise<"timeout">((res) => {
        timer = setTimeout(() => res("timeout"), Math.max(0, holdEnd - Date.now()));
      });
      const aborted = new Promise<"aborted">((res) => {
        onHoldAbort = () => res("aborted");
        if (signal?.aborted) res("aborted");
        else signal?.addEventListener("abort", onHoldAbort, { once: true });
      });
      let h: { d: "approve" | "deny" } | "stopped" | "timeout" | "aborted";
      try {
        h = await Promise.race([watch!.done.then((d) => ({ d })), stopped, timedOut, aborted]);
      } finally {
        if (timer) clearTimeout(timer);
        if (onHoldAbort) signal?.removeEventListener("abort", onHoldAbort);
        watch!.stop();
        stopWake.delete(ctx.approvalId);
      }
      if (h === "stopped") return this.approvalStopped(ctx, waitMs, deadline);
      if (h === "aborted") {
        ctx.approvalError = "controller_paused";
        this.notice(ctx, "denied", waitMs, deadline);
        return { approved: false, reason: "denied", message: "lease changed while waiting for approval" };
      }
      if (typeof h === "object") {
        local = h.d;
        state = h.d === "approve" ? "approved" : "denied";
      }
      // "timeout": the hold ran out too; state stays pending / expired and the checks below give up as before
    }
    if (state === "pending") {
      ctx.approvalState = "expired";
      ctx.approvalError = "approval_timeout";
      this.notice(ctx, "timeout", waitMs, deadline);
      return { approved: false, reason: "timeout", message: ranOutMessage(held ? Math.max(waitMs, this.o.approvalHoldMs ?? holdMsDefault) : waitMs) };
    }
    if (state === "expired") {
      ctx.approvalState = "expired";
      this.notice(ctx, "expired", waitMs, deadline);
      return { approved: false, reason: "expired", message: ranOutMessage(held ? Math.max(waitMs, this.o.approvalHoldMs ?? holdMsDefault) : waitMs) };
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

  /** The owner pressed Stop while this action waited for an approval: the request is closed, nothing runs, no denial is recorded. */
  private approvalStopped(ctx: StepCtx, waitMs: number, deadline: number): ApprovalResponse {
    ctx.approvalState = "denied";
    ctx.approvalError = "approval_stopped";
    this.notice(ctx, "denied", waitMs, deadline);
    return { approved: false, reason: "denied", message: "the owner stopped the run, so this was not done" };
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
  private appendFirst(ctx: StepCtx, result: "ok" | "waiting" | "drafted" | "failed" | "denied"): Promise<void> {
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
    // times so the step still gets its after frame (after_hash was empty on "Open order 1001").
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
