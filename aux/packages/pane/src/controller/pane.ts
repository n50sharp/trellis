// A10 pane controller: open, close, list, snapshot, act and the agent's lease yield (architecture A10; spec 008
// design decisions 1, 2, 3, 7, 9; scenarios 1, 3, 6, 8; docs/spec/05-design.md section 3 rows pane_opened,
// pane_closed). open: proc.launch kind pane (the core builds the argv), attach pane.cdp, attach to the page target,
// answer Fetch.authRequired from the proxy with the pane's proxy token, then pane_opened. close: proc.signal kill
// and pane_closed with the reason. The agent never holds the CDP stream; it calls these through @trellis/tools pane.*.
// Ids (docs/spec/05-design.md pane_opened row: pane_id = p-<ulid>): the pane's public id is p-<ulid>, minted here;
// the core's launch_id stays internal (pane.cdp attach, proc.signal kill) and is never handed to the agent.

import { performance } from "node:perf_hooks";
import { CdpClient, type CdpSession } from "../driver/cdp.ts";
import type { ModeGate, PaneActionRequest } from "../driver/actions.ts";
import { MemoryOpStaleStore, OpRunner, type OpInfo, type OpRunResult, type OpStaleStore } from "../driver/op_call.ts";
import type { LeaseReply, LeaseRequest, LeaseState } from "../index.ts";
import { type ActOutcome, type OverlayItem, PaneActor, resolveNavigateUrl } from "./act.ts";
import { type AppOpAnswer, type AppOpRequest, type LearnedOpsNode, appOrigin, nodeLearnedOps, recordOpEvents, sameApp } from "./app_ops.ts";
import { type CoreApi, type EventCtx, PaneControlError, appendEvent, ulid } from "./core.ts";
import { heldReason, Lease, type LeaseChange } from "./lease.ts";
import type { LocalDecisions } from "./local_decisions.ts";
import { OwnerDenials } from "./denials.ts";
import type { ApprovalNotice, OwnerTurns } from "./owner_turns.ts";

export interface OpenParams {
  agentId: string;
  sessionId?: string;
  /** First URL; its origin is the pane's app (design decision 2: origin only goes to the core). */
  url: string;
  viewport?: { w: number; h: number };
  /** Added to every pane_action of this pane (EventCtx.stamp). */
  stamp?: Record<string, string>;
}

export interface PaneInfo {
  pane_id: string;
  agent_id: string;
  app: string;
  url: string;
  lease: { state: LeaseState; holder: string; lease_id?: string };
  opened_at: string;
  next_step: number;
  /** Label of the pane: the open stamp's title (owner Open app), else the app's host. */
  title: string;
  /** Who opened it: the owner's Open app, or a mission task (default). */
  source: "owner_open_app" | "mission_task";
  /** Login that opened it (stamp opened_by), "" when none. */
  opened_by: string;
  /** Which Operation canvas currently shows the pane. */
  in_canvas: "main" | "second" | "none";
  /** Set while the pane's last navigation could not reach its address (the pane stays open to retry). */
  nav_error?: NavError;
}

export interface NavError {
  code: string;
  message: string;
  url: string;
}

export interface Pane {
  id: string;
  agentId: string;
  app: string;
  ev: EventCtx;
  cdp: CdpClient;
  page: CdpSession;
  lease: Lease;
  actor: PaneActor;
  t0: number;
  openedAt: string;
  /** The core's proc.launch id: only for pane.cdp and proc.signal, never the public pane id. */
  launchId: string;
  closed: boolean;
  /** The last navigation failed to reach its address; cleared by the next one that lands. */
  navError?: NavError;
  /** Trust-mode gate the pane was opened under (spec 012); refreshed at every act. */
  modeGate?: ModeGate;
  /** Pane clock: ms since pane_opened (design 10). */
  clock(): number;
}

export interface ControllerOptions {
  api: CoreApi;
  /** Overlay items (live loop, T094 publishes them); lease changes come as {item: "lease"}. */
  onOverlay?(paneId: string, item: OverlayItem | Record<string, unknown>): void;
  approvalWaitMs?: number;
  /** Owner chat turns (Agent Chat): an action the owner asked for there passes the trust-mode gate. */
  ownerTurns?: OwnerTurns;
  /** An approval an agent waits on, and how it ended: Agent Chat shows it with Approve / Deny. */
  onApprovalNotice?(agentId: string, notice: ApprovalNotice): void;
  /** Decisions the owner makes on this node (a minion's own Agent Chat page): they release a waiting action at once. */
  localDecisions?: LocalDecisions;
  /** The minion id for mission_recommendation.minion; defaults to the agent id. */
  minion?: string;
  idleMs?: number;
  /** Proxy auth username; the core tunnel accepts the token as the password (or as the username). */
  proxyUser?: string;
  /** R75-4: the node's learned ops (rung 0 of the driver ladder); default: the node's (setNodeLearnedOps). */
  learnedOps?: LearnedOpsNode;
}

const PROXY_USER = "pane";
/** Longest Pane.open waits for Page.loadEventFired before the first snapshot. */
const LOAD_WAIT_MS = 10_000;

export class PaneController {
  private readonly o: ControllerOptions;
  private readonly panes = new Map<string, Pane>();
  private modeGate: ModeGate | null = null;
  /** agent + session -> the mission task running in that session (set when its stamped pane opens, dropped when the task ends). */
  private readonly taskSessions = new Map<string, { task_id: string; mission_id?: string }>();
  private canvas: { main?: string; second?: string } = {};
  /** Owner denials per mission task: after one Deny the task's later gated actions are refused without a card. */
  private readonly denials = new OwnerDenials();
  /** R75-5: which learned ops stopped working, for every pane of this node (the node's own store when it gave one). */
  private readonly ownStale: OpStaleStore = new MemoryOpStaleStore();
  private paneless: OpRunner | undefined;
  private panelessFor: object | null | undefined;

  constructor(o: ControllerOptions) {
    this.o = o;
  }

  /** Stores the trust-mode gate: panes opened after this call get it, open panes at their next act (spec 012). */
  setModeGate(gate: ModeGate | null): void {
    this.modeGate = gate;
  }

  /** Records which pane each Operation canvas shows (pane.canvas); pane.list answers it as in_canvas. */
  setCanvas(slots: { main?: string | null; second?: string | null }): void {
    this.canvas = { ...(slots.main ? { main: slots.main } : {}), ...(slots.second ? { second: slots.second } : {}) };
  }

  get(paneId: string): Pane | undefined {
    return this.panes.get(paneId);
  }

  /** The pane of `agentId`, or E_NOT_FOUND (an agent never sees another agent's pane). */
  own(paneId: string, agentId: string): Pane {
    const p = this.panes.get(paneId);
    if (!p || p.closed || p.agentId !== agentId) throw new PaneControlError("E_NOT_FOUND", `no open pane ${paneId}`);
    return p;
  }

  async open(params: OpenParams): Promise<{ pane: PaneInfo; snapshot?: string }> {
    const v = resolveNavigateUrl(params.url);
    if (!v.ok) throw new PaneControlError("url_blocked", `cannot open ${params.url}: ${v.reason}`);
    const api = this.o.api;
    const launch = await api.call<{ launch_id: string; proxy_token?: string }>("proc.launch", {
      kind: "pane",
      owner_agent: params.agentId,
      app_origin: v.origin,
      viewport: params.viewport ?? { w: 1280, h: 720 },
    });
    const launchId = launch.launch_id;
    const id = `p-${ulid()}`;
    let cdp: CdpClient | undefined;
    try {
      cdp = new CdpClient(await api.openStream("pane.cdp", { pane_id: launchId }));
      const page = await attachPage(cdp);
      await proxyAuth(page, this.o.proxyUser ?? PROXY_USER, launch.proxy_token);
      await page.send("Page.enable").catch(() => {});
      // A mission task's pane carries the task stamp (mission_id, task_id) and its turn's session. A pane the agent opens
      // itself (pane_open) in that turn has no stamp, so the trust-mode gate could not find the mission's mode and let its
      // clicks through unasked: it inherits the stamp of the task running in its session (never an owner-opened pane).
      let stamp = params.stamp ? { ...params.stamp } : undefined;
      const sk = params.sessionId ? `${params.agentId}\0${params.sessionId}` : "";
      if (sk && stamp?.task_id && stamp.source !== "owner_open_app") this.taskSessions.set(sk, { task_id: stamp.task_id, ...(stamp.mission_id ? { mission_id: stamp.mission_id } : {}) });
      else if (sk && !stamp?.task_id && stamp?.source !== "owner_open_app") {
        const t = this.taskSessions.get(sk);
        if (t) stamp = { ...(stamp ?? {}), task_id: t.task_id, ...(t.mission_id ? { mission_id: t.mission_id } : {}) };
      }
      const ev: EventCtx = { agentId: params.agentId, sessionId: params.sessionId, ...(stamp ? { stamp } : {}) };
      const t0 = performance.now();
      const lease = new Lease({ paneId: id, idleMs: this.o.idleMs, record: (payload) => appendEvent(api, ev, "lease_change", payload) });
      const pane: Pane = {
        id,
        agentId: params.agentId,
        app: v.origin,
        ev,
        cdp,
        page,
        lease,
        t0,
        openedAt: new Date().toISOString(),
        launchId,
        closed: false,
        ...(this.modeGate ? { modeGate: this.modeGate } : {}),
        clock: () => performance.now() - t0,
        actor: undefined as unknown as PaneActor,
      };
      pane.actor = new PaneActor({
        api,
        ev,
        paneId: id,
        cdp: page,
        lease,
        currentUrl: v.url,
        clock: pane.clock,
        approvalWaitMs: this.o.approvalWaitMs,
        ...(this.o.ownerTurns ? { ownerTurns: this.o.ownerTurns } : {}),
        ...(this.o.onApprovalNotice ? { onApprovalNotice: (n: ApprovalNotice) => this.o.onApprovalNotice?.(params.agentId, n) } : {}),
        ...(this.o.localDecisions ? { localDecisions: this.o.localDecisions } : {}),
        denials: this.denials,
        ops: this.opsNode(),
        ...(this.o.minion ? { minion: this.o.minion } : {}),
        ...(this.modeGate ? { modeGate: this.modeGate } : {}),
        onOverlay: (item) => this.o.onOverlay?.(id, item),
      });
      lease.onChange((c: LeaseChange) => this.o.onOverlay?.(id, { item: "lease", t_ms: Math.floor(pane.clock()), state: c.state, holder: c.holder, lease_id: c.leaseId, event_id: c.eventId }));
      // A navigation the page made by itself (a link, a redirect) invalidates refs like an agent navigate.
      page.on("Page.frameNavigated", (p) => {
        const f = p.frame as { parentId?: string; url?: string; unreachableUrl?: string } | undefined;
        if (!f || f.parentId || !f.url) return;
        // Chrome shows its own error page (chrome-error://) and names the address it could not load in unreachableUrl.
        if (f.unreachableUrl || f.url.startsWith("chrome-error:")) {
          this.failNav(pane, f.unreachableUrl || now0(pane), undefined);
          return;
        }
        if (pane.navError) this.clearNav(pane);
        const now = pane.actor.driver.getState().currentUrl;
        if (normUrl(f.url) !== normUrl(now)) pane.actor.driver.notifyNavigation(f.url);
      });
      cdp.onClose(() => void this.exitReason().then((r) => this.close(id, r)).catch(() => {}));
      this.panes.set(id, pane);
      // the owner opened it into a canvas: that slot now shows this pane (the stamp carries the slot; operate.mjs does not report picks)
      const slot = params.stamp?.in_canvas;
      if (slot === "main" || slot === "second") this.canvas = { ...this.canvas, [slot]: id };
      await appendEvent(api, ev, "pane_opened", { pane_id: id, agent_id: params.agentId, app: v.origin, source: "cdp" });
      // Page.navigate answers {errorText} when the address could not be reached (name not resolved, refused...). It used to be
      // swallowed here with .catch(() => {}), which left a blank white pane and an open that claimed success.
      let navFailure: string | undefined;
      // Wait for the page to load before the first snapshot (listener armed before navigate so a fast load is not missed).
      const loaded = page.waitForEvent("Page.loadEventFired", { timeoutMs: LOAD_WAIT_MS });
      loaded.catch(() => {});
      const nav = await page.send<{ errorText?: string }>("Page.navigate", { url: v.url }, { timeoutMs: 15_000 }).catch((e: unknown) => {
        navFailure = /time/i.test(String((e as Error)?.message)) ? "net::ERR_TIMED_OUT" : "net::ERR_FAILED";
        return undefined;
      });
      const errorText = nav?.errorText ?? navFailure;
      if (errorText) {
        void loaded.catch(() => {});
        const e = this.failNav(pane, v.url, errorText);
        e.paneId = id;
        throw e;
      }
      await loaded.catch(() => {}); // cap LOAD_WAIT_MS: a page that never finishes still gets its snapshot
      const snap = await pane.actor.freshSnapshot();
      return { pane: this.info(pane), ...(snap ? { snapshot: snap.text } : {}) };
    } catch (err) {
      if (!this.panes.has(id)) {
        cdp?.close();
        await api.call("proc.signal", { launch_id: launchId, signal: "kill" }).catch(() => {});
      }
      throw err;
    }
  }

  /** Marks the pane failed, tells the canvas (overlay nav_error) and returns the error for the open answer. */
  private failNav(pane: Pane, url: string, errorText: string | undefined): PaneControlError {
    const message = netErrorMessage(this.o.minion ?? pane.agentId, url, errorText);
    pane.navError = { code: "E_UNREACHABLE", message, url };
    this.o.onOverlay?.(pane.id, { item: "nav_error", t_ms: Math.floor(pane.clock()), code: "E_UNREACHABLE", message, url });
    return new PaneControlError("E_UNREACHABLE", message);
  }

  private clearNav(pane: Pane): void {
    delete pane.navError;
    this.o.onOverlay?.(pane.id, { item: "nav_ok", t_ms: Math.floor(pane.clock()) });
  }

  /** Why a pane's browser went away on its own: "stop" while an emergency stop is in force (the core killed it,
   * e2e008 S08), otherwise "exited". */
  private async exitReason(): Promise<string> {
    try {
      const st = await this.o.api.call<{ local?: boolean; fleet?: boolean }>("stop.status", {});
      return st?.local || st?.fleet ? "stop" : "exited";
    } catch {
      return "exited";
    }
  }

  /** Kills the browser and writes pane_closed {reason} (reason "stop" for emergency stop, scenario 8). */
  async close(paneId: string, reason: string): Promise<void> {
    const p = this.panes.get(paneId);
    if (!p || p.closed) return;
    p.closed = true;
    p.lease.close();
    this.panes.delete(paneId);
    p.cdp.close();
    await this.o.api.call("proc.signal", { launch_id: p.launchId, signal: "kill" }).catch(() => {});
    await appendEvent(this.o.api, p.ev, "pane_closed", { pane_id: p.id, agent_id: p.agentId, app: p.app, source: "cdp", reason });
  }

  /** The action the owner refused in this task (one Deny covers the task), if any. */
  ownerDenied(taskId: string): string | undefined {
    return this.denials.get(taskId)?.action;
  }

  isOpen(paneId: string): boolean {
    const p = this.panes.get(paneId);
    return !!p && !p.closed;
  }

  /** Closes the open panes stamped with `taskId` (a mission task ended); owner-opened panes (source owner_open_app) stay. */
  async closeForTask(taskId: string, reason: string): Promise<string[]> {
    this.denials.clear(taskId);
    for (const [k, t] of this.taskSessions) if (t.task_id === taskId) this.taskSessions.delete(k);
    const mine = [...this.panes.values()].filter((p) => p.ev.stamp?.task_id === taskId && p.ev.stamp?.source !== "owner_open_app");
    // A pane the agent opened itself with its pane_open tool carries no task stamp but the session of the turn that
    // opened it, the session the task's own pane was opened for: it ends with the task too (live check 27 Nov: one
    // such pane stayed open after every mission). Owner-opened panes and other tasks' panes are never touched.
    const turns = new Set(mine.filter((p) => p.ev.sessionId).map((p) => `${p.agentId}\0${p.ev.sessionId}`));
    const strays = [...this.panes.values()].filter((p) => !mine.includes(p) && !p.ev.stamp?.task_id && p.ev.stamp?.source !== "owner_open_app" && !!p.ev.sessionId && turns.has(`${p.agentId}\0${p.ev.sessionId}`));
    const ids = [...mine, ...strays].map((p) => p.id);
    for (const id of ids) await this.close(id, reason);
    return ids;
  }

  async closeAll(reason: string): Promise<void> {
    for (const id of [...this.panes.keys()]) await this.close(id, reason);
  }

  list(agentId?: string): PaneInfo[] {
    return [...this.panes.values()].filter((p) => !agentId || p.agentId === agentId).map((p) => this.info(p));
  }

  /** Snapshot for the agent; after a hand back it carries the owner's note once (lease table, human to agent). */
  // R180 review (4): opts.sessionId (the agent's chat session) is read by the one-session-per-tab gate in front of this controller
  // (mission/src/browserext/scope.ts); the controller itself does not use it
  async snapshot(paneId: string, agentId: string, opts: { full?: boolean; sessionId?: string } = {}): Promise<{ text: string; url: string; note?: string; lease: PaneInfo["lease"] }> {
    const p = this.own(paneId, agentId);
    const l = p.lease.state();
    if (l.state !== "agent") {
      throw new PaneControlError("E_FORBIDDEN", heldReason(paneId, l));
    }
    const snap = await p.actor.freshSnapshot(opts);
    if (!snap) throw new PaneControlError("snapshot_failed", "could not take a snapshot; try again");
    const note = p.lease.takeNote();
    await p.actor.observed("snapshot", undefined, snap.element_count);
    return { text: snap.text, url: snap.url, ...(note ? { note } : {}), lease: this.info(p).lease };
  }

  async act(paneId: string, agentId: string, request: PaneActionRequest, opts: { intent?: string; signal?: AbortSignal; sessionId?: string } = {}): Promise<ActOutcome> {
    const p = this.own(paneId, agentId);
    this.syncGate(p);
    return p.actor.act(request, opts);
  }

  /** An open pane takes the node's current trust-mode gate at its next act (spec 012). */
  private syncGate(p: Pane): void {
    if ((p.modeGate ?? null) !== this.modeGate) {
      p.modeGate = this.modeGate ?? undefined;
      p.actor.setModeGate(this.modeGate);
    }
  }

  // ---------------------------------------------------------------------------------------------- R75-4: learned ops

  /** The node's ops, with this controller's own stale store when the node gave none (so every pane agrees on what is stale). */
  private opsNode(): LearnedOpsNode {
    const n = this.o.learnedOps ?? nodeLearnedOps();
    if (!n) return { ops: () => [], stale: this.ownStale };
    if (n.stale) return n;
    return {
      ops: (app) => n.ops(app),
      ...(n.refresh ? { refresh: () => n.refresh!() } : {}),
      ...(n.egressFetch ? { egressFetch: n.egressFetch } : {}),
      ...(n.pacer ? { pacer: n.pacer } : {}),
      stale: this.ownStale,
    };
  }

  /**
   * Rung 0 for an agent: list the learned ops of an app, pick the one a plain-words read fits, or call one. A signed-in op runs
   * inside the agent's open pane on the app (this controller finds it; `paneId` names it); a public op needs no pane. The
   * request carries no function: the node's own egress path is used for public ops.
   */
  async appOp(req: AppOpRequest): Promise<OpInfo[] | { name: string } | null | AppOpAnswer> {
    const node = this.opsNode();
    await node.refresh?.().catch(() => {});
    const app = appOrigin(req.app);
    if (req.action === "list") return this.oplessRunner().list(app);
    if (req.action === "match") {
      const hit = req.text ? this.oplessRunner().match(app, req.text) : undefined;
      return hit ? { name: hit.name } : null;
    }
    const opName = req.op ?? "";
    const pane = this.opPane(req.agentId, app, req.paneId, opName);
    if (pane) this.syncGate(pane);
    const res: OpRunResult = pane
      ? await pane.actor.callOp({ app, op: opName, args: req.args ?? {}, ...(req.fetch ? { fetch: req.fetch } : {}), ...(req.signal ? { signal: req.signal } : {}) })
      : await this.oplessRunner().call({ agentId: req.agentId, app, op: opName, args: req.args ?? {}, ...(req.fetch ? { fetch: req.fetch } : {}), ...(req.signal ? { signal: req.signal } : {}) });
    if (res.ok) return { ok: true, tagged: res.tagged, step: { tier: "API", ...(res.step.via ? { via: res.step.via } : {}), ms: res.step.ms, ...(res.step.event_id ? { event_id: res.step.event_id } : {}) } };
    return { ok: false, code: res.code, message: res.message, step: { tier: "API", ...(res.step?.event_id ? { event_id: res.step.event_id } : {}) } };
  }

  /** The pane an op call runs in: the named one, else the agent's pane on the app, else (public op) any pane of the agent to raise a card from. */
  private opPane(agentId: string, app: string, paneId: string | undefined, opName: string): Pane | undefined {
    if (paneId && paneId !== "*") return this.own(paneId, agentId);
    const mine = [...this.panes.values()].filter((p) => p.agentId === agentId && !p.closed);
    const prefer = (ps: Pane[]): Pane | undefined => ps.find((p) => p.lease.state().state === "agent") ?? ps[0];
    const onApp = prefer(mine.filter((p) => sameApp(p.app, app)));
    if (onApp) return onApp;
    const op = this.opsNode().ops(app).find((o) => o.name === opName);
    return op && op.auth === "none" ? prefer(mine) : undefined;
  }

  /** A runner with no pane: lists and matches, and runs a public op for an agent that has no pane (no card can be raised there). */
  private oplessRunner(): OpRunner {
    const source = this.o.learnedOps ?? nodeLearnedOps();
    if (!this.paneless || this.panelessFor !== source) {
      this.panelessFor = source;
      const node = () => this.opsNode();
      this.paneless = new OpRunner({
        ops: (app) => node().ops(app),
        pane: () => undefined,
        gate: (info) => (this.modeGate ? this.modeGate(info) : null),
        record: async (s) => {
          // no pane to stamp: the agent's own events only
          await recordOpEvents(this.o.api, { agentId: s.agent_id }, s, { app: s.app });
        },
        ...(node().egressFetch ? { egressFetch: node().egressFetch! } : {}),
        ...(node().pacer ? { pacer: node().pacer! } : {}),
        stale: node().stale ?? this.ownStale,
      });
    }
    return this.paneless;
  }

  /** Agent side of pane.lease: yield to paused only (architecture A10). */
  async yieldLease(paneId: string, agentId: string, reason = "agent_yield"): Promise<PaneInfo["lease"]> {
    const p = this.own(paneId, agentId);
    if (p.lease.state().state === "agent") await p.lease.yieldToPaused("agent", reason);
    return this.info(p).lease;
  }

  /** A core-verified live.lease request (design 10.5); the reply goes back with live.reply. */
  async applyLease(req: LeaseRequest): Promise<LeaseReply> {
    const p = this.panes.get(req?.pane_id);
    if (!p || p.closed) return { ok: false, error: "E_NOT_FOUND" };
    return p.lease.apply(req);
  }

  private info(p: Pane): PaneInfo {
    const l = p.lease.state();
    const stamp = p.ev.stamp ?? {};
    return {
      pane_id: p.id,
      agent_id: p.agentId,
      app: p.app,
      url: p.actor.driver.getState().currentUrl,
      lease: { state: l.state, holder: l.holder, ...(l.leaseId ? { lease_id: l.leaseId } : {}) },
      opened_at: p.openedAt,
      next_step: p.actor.nextStep,
      title: stamp.title?.trim() || hostOf(p.app),
      source: stamp.source === "owner_open_app" ? "owner_open_app" : "mission_task",
      opened_by: stamp.opened_by ?? "",
      in_canvas: this.canvas.main === p.id ? "main" : this.canvas.second === p.id ? "second" : "none",
      ...(p.navError ? { nav_error: { ...p.navError } } : {}),
    };
  }
}

function hostOf(origin: string): string {
  try {
    return new URL(origin).host || origin;
  } catch {
    return origin;
  }
}

function normUrl(u: string): string {
  try {
    return new URL(u).href;
  } catch {
    return u;
  }
}

/** The pipe is the browser endpoint: attach (flattened) to the page target, creating one when none exists. */
async function attachPage(cdp: CdpClient): Promise<CdpSession> {
  const t = await cdp.send<{ targetInfos?: Array<{ targetId: string; type: string }> }>("Target.getTargets");
  let targetId = t.targetInfos?.find((x) => x.type === "page")?.targetId;
  if (!targetId) targetId = (await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank" })).targetId;
  const a = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
  return cdp.session(a.sessionId);
}

/** Answers the core tunnel's proxy challenge with the pane token (design decision 3); other challenges are cancelled. */
async function proxyAuth(page: CdpSession, user: string, token?: string): Promise<void> {
  if (!token) return;
  page.on("Fetch.requestPaused", (p) => {
    void page.send("Fetch.continueRequest", { requestId: p.requestId }).catch(() => {});
  });
  page.on("Fetch.authRequired", (p) => {
    const source = (p.authChallenge as { source?: string } | undefined)?.source;
    const authChallengeResponse = source === "Proxy" ? { response: "ProvideCredentials", username: user, password: token } : { response: "CancelAuth" };
    void page.send("Fetch.continueWithAuth", { requestId: p.requestId, authChallengeResponse }).catch(() => {});
  });
  await page.send("Fetch.enable", { handleAuthRequests: true, patterns: [{ urlPattern: "*" }] });
}

function now0(pane: Pane): string {
  return pane.actor.driver.getState().currentUrl;
}

const NET_REASONS: Record<string, string> = {
  ERR_NAME_NOT_RESOLVED: "the name does not resolve on that machine",
  ERR_CONNECTION_REFUSED: "the connection was refused; nothing is listening there",
  ERR_ADDRESS_UNREACHABLE: "the address is unreachable from that machine",
  ERR_CONNECTION_TIMED_OUT: "it did not answer in time",
  ERR_TIMED_OUT: "it did not answer in time",
  ERR_INTERNET_DISCONNECTED: "that machine has no network connection",
  ERR_NETWORK_CHANGED: "the network changed while loading",
  ERR_CONNECTION_RESET: "the connection was reset",
  ERR_CONNECTION_CLOSED: "the connection was closed",
};

/** "<machine> could not reach <host:port> (<reason>)": plain words for a Chrome net error text. */
export function netErrorMessage(machine: string, url: string, errorText: string | undefined): string {
  let host = url;
  try {
    host = new URL(url).host || url;
  } catch { /* keep the raw text */ }
  const code = (errorText ?? "").replace(/^net::/, "");
  const reason = NET_REASONS[code] ?? (code ? `the browser reported ${code}` : "the browser could not load the page");
  return `${machine} could not reach ${host} (${reason})`;
}
