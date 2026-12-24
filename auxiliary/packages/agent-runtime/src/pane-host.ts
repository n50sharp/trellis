// Agent pane tools over the core (architecture A10 "Provides"; spec 008).
// The A10 PaneController runs in aux-node, not in this per-agent process. This host implements the @trellis/tools
// PaneToolHost against the core client: pane.open, pane.snapshot, pane.act, pane.lease, pane.list. The core stamps
// agent_id from this process's principal and proxies to the node-local aux pane socket; the controller enforces
// per-agent pane ownership. The agent never holds CDP.
// A tab a mission holds is used only by that
// mission's session. The node tells one agent's sessions apart only here, where each call carries its session id.
// The Overlord chat's helper in a mission's chat acts only on that mission's machine (onMissionMachine below).

import { appLearnTools, isWaitCall, paneTools, ToolError, type DesktopToolHost, type DesktopWindowArg, type AppLearnHost, type AppLearnSessionView, type AppLearnStopView, type PaneActView, type PaneLeaseView, type PaneToolHost, type PaneView, type ToolContext, type ToolSpec } from "@trellis/tools";

import type { ChatMachine } from "../../mission/src/assist/assist.ts";

// The one approval-wait constant lives with the pane controller that holds the action.
import { APPROVAL_HOLD_MS } from "../../pane/src/controller/act.ts";
// The one refusal line for another mission's tab lives with the runner's claim table.
import { tabRefusal } from "../../mission/src/runner/pane_claims.ts";

// The app_op types are not in the @trellis/tools index; pane.ts re-exports them.
import type { AppOpCallView, AppOpHost, AppOpInfoView } from "../../tools/src/pane.ts";

type AgentCanvas = "main" | "canvas2";

/** The core calls the pane host needs (CoreClient in production). */
export interface PaneCore {
  call<R>(method: string, params: Record<string, unknown>, opts: { timeoutMs: number; signal?: AbortSignal }): Promise<R>;
}

/** Wraps a CoreClient (its JSON-RPC invoke) as a PaneCore. */
export function paneCoreFrom(client: unknown): PaneCore {
  const c = client as { invoke?: (m: string, p: Record<string, unknown>, o: { timeoutMs?: number; signal?: AbortSignal }) => Promise<unknown> };
  return {
    async call<R>(method: string, params: Record<string, unknown>, opts: { timeoutMs: number; signal?: AbortSignal }): Promise<R> {
      if (typeof c.invoke !== "function") throw Object.assign(new Error(`core client cannot call ${method}`), { code: "E_UNAVAILABLE" });
      return (await c.invoke.call(client, method, params, opts)) as R;
    },
  };
}

// Slightly above the tool timeouts in @trellis/tools pane.ts so the tool, not the transport, reports a timeout.
// The act call may wait for the owner's OK as long as the machine holds the action (APPROVAL_HOLD_MS, the one constant
// for that wait in the pane controller) plus a margin for the round trips, so it never gives up before the machine does.
const ACT_MARGIN_MS = 30_000;
const TIMEOUT_MS = { open: 65_000, snapshot: 35_000, act: APPROVAL_HOLD_MS + ACT_MARGIN_MS, lease: 15_000, list: 8_000, canvas: 15_000 } as const;

/** Throws when the session may not use the pane. */
type TabGuard = (agentId: string, paneId: string | undefined, sessionId: string | undefined) => Promise<void>;

/**
 * Asks the node's pane list who holds the tab. A list that cannot be read stops nothing here: the node's own holds still
 * apply to the call.
 */
function tabGuard(core: PaneCore): TabGuard {
  return async (agentId, paneId, sessionId) => {
    if (!sessionId || !paneId || paneId === "*") return;
    let holder: unknown;
    try {
      const r = await core.call<{ panes?: Array<{ pane_id: string; session?: unknown }> }>("pane.list", { agent_id: agentId }, { timeoutMs: TIMEOUT_MS.list });
      holder = r?.panes?.find((p) => p.pane_id === paneId)?.session;
    } catch {
      return;
    }
    const line = tabRefusal(holder, sessionId);
    if (line) throw Object.assign(new Error(line), { code: "E_FORBIDDEN" });
  };
}

/** PaneToolHost that reaches the A10 controller on this node through the core. */
export class CorePaneHost implements PaneToolHost {
  private readonly core: PaneCore;
  /** The app_learn tool's host: the same pane socket, the request kind "app_learn" (aux-node panes.ts answers it). */
  readonly appLearn: AppLearnHost;
  /** The learned ops (rung 0): app_op, and pane_act kind read. The node's op runner answers; it uses its own egress. */
  readonly appOps: AppOpHost;
  /**
   * The node's Windows desktop (desktop_snapshot, desktop_act). Set by probePaneHost only when the node answers that it has
   * one (a Windows node); undefined on a Linux node, so the desktop tools are not offered there.
   */
  desktop?: DesktopToolHost;

  private readonly guard: TabGuard | undefined;

  /** claims: refuse another mission's tab (one more pane.list per call that names a session); probePaneHost turns it on. */
  constructor(core: PaneCore, opts: { claims?: boolean } = {}) {
    this.core = core;
    this.guard = opts.claims ? tabGuard(core) : undefined;
    this.appLearn = new CoreAppLearnHost(core);
    this.appOps = new CoreAppOpHost(core, this.guard);
  }

  open(p: { agentId: string; sessionId?: string; url: string; viewport?: { w: number; h: number }; canvas?: AgentCanvas }): Promise<{ pane: PaneView; snapshot?: string }> {
    return this.core.call("pane.open", { agent_id: p.agentId, ...(p.canvas ? { canvas: p.canvas } : {}), ...(p.sessionId ? { session_id: p.sessionId } : {}), url: p.url, ...(p.viewport ? { viewport: p.viewport } : {}) }, { timeoutMs: TIMEOUT_MS.open });
  }

  // pane.snapshot carries no chat session id (the core's fixed pane.snapshot params); a read claims no tab anyway
  async snapshot(paneId: string, agentId: string, opts: { full?: boolean; sessionId?: string } = {}): Promise<{ text: string; url: string; note?: string }> {
    if (this.guard) await this.guard(agentId, paneId, opts.sessionId);
    return this.core.call("pane.snapshot", { agent_id: agentId, pane_id: paneId, ...(opts.full ? { full: true } : {}) }, { timeoutMs: TIMEOUT_MS.snapshot });
  }

  async act(paneId: string, agentId: string, request: Record<string, unknown>, opts: { intent?: string; signal?: AbortSignal; sessionId?: string } = {}): Promise<PaneActView> {
    // a picture only (the vision tool, a finding's frame) changes nothing in the tab, as on the node
    if (this.guard && request["kind"] !== "screenshot") await this.guard(agentId, paneId, opts.sessionId);
    // The chat session id rides inside the request (the core forwards it as it is; its pane.act params are fixed), so
    // the node holds a tab for this chat session, not for every chat of the agent. aux-node panes.ts takes it out before the act.
    const req = opts.sessionId && request["session_id"] === undefined ? { ...request, session_id: opts.sessionId } : request;
    return this.core.call(
      "pane.act",
      { agent_id: agentId, pane_id: paneId, request: req, ...(opts.intent ? { intent: opts.intent } : {}) },
      { timeoutMs: TIMEOUT_MS.act, ...(opts.signal ? { signal: opts.signal } : {}) },
    );
  }

  yieldLease(paneId: string, agentId: string, reason?: string): Promise<PaneLeaseView> {
    return this.core.call("pane.lease", { agent_id: agentId, pane_id: paneId, op: "yield", ...(reason ? { reason } : {}) }, { timeoutMs: TIMEOUT_MS.lease });
  }

  canvasShow(paneId: string, agentId: string, canvas: AgentCanvas): Promise<{ pane_id: string; canvas: AgentCanvas }> {
    return this.core.call("pane.canvas_show", { agent_id: agentId, pane_id: paneId, canvas }, { timeoutMs: TIMEOUT_MS.canvas });
  }

  async list(agentId: string): Promise<PaneView[]> {
    const r = await this.core.call<{ panes?: PaneView[] }>("pane.list", { agent_id: agentId }, { timeoutMs: TIMEOUT_MS.list });
    return Array.isArray(r?.panes) ? r.panes : [];
  }
}

// The explore-an-app shapes, read off the tool's host (the package index exports the host, not each view)
type AppLearnWatchRequest = NonNullable<Parameters<AppLearnHost["start"]>[0]["watch"]>;
type AppLearnWatchView = NonNullable<Awaited<ReturnType<AppLearnHost["start"]>>["watch"]>;
type AppLearnSaveView = Awaited<ReturnType<NonNullable<AppLearnHost["save"]>>>;

/**
 * app_learn over the core: pane.act with {kind:"app_learn", action}. The node answers from its learn service (Apprentice only, one
 * approval card), so start waits for the owner's decision (up to the pane.act timeout) and a refusal arrives as E_NEEDS_APPRENTICE.
 */
export class CoreAppLearnHost implements AppLearnHost {
  private readonly core: PaneCore;

  constructor(core: PaneCore) {
    this.core = core;
  }

  private call<R>(agentId: string, paneId: string | undefined, request: Record<string, unknown>, signal?: AbortSignal): Promise<R> {
    // pane_id "*" = the agent's own session (stop / status without a pane)
    return this.core.call<R>("pane.act", { agent_id: agentId, pane_id: paneId || "*", request: { kind: "app_learn", ...request } }, { timeoutMs: TIMEOUT_MS.act, ...(signal ? { signal } : {}) });
  }

  /**
   * What the tool adds to a plain start / stop (explore, minutes, a skill name, keep) rides in app_name as "wl1:" + JSON: the
   * core and the node's pane socket pass only action, pane_id and app_name through. The node (aux-node wire_learn.ts) unpacks it.
   */
  private static hint(h: Record<string, unknown>): string {
    return `wl1:${JSON.stringify(h)}`;
  }

  start(p: { agentId: string; pane_id: string; app_name?: string; watch?: AppLearnWatchRequest; signal?: AbortSignal }): Promise<AppLearnSessionView & { watch?: AppLearnWatchView }> {
    const appName = p.watch
      ? CoreAppLearnHost.hint({ ...(p.watch.explore ? { explore: true } : {}), ...(p.watch.minutes !== undefined ? { minutes: p.watch.minutes } : {}), ...(p.watch.skill_name ? { skill: p.watch.skill_name } : {}), ...(p.app_name ? { app: p.app_name } : {}) })
      : p.app_name;
    return this.call(p.agentId, p.pane_id, { action: "start", ...(appName ? { app_name: appName } : {}) }, p.signal);
  }

  save(p: { agentId: string; pane_id?: string; skill_name: string }): Promise<AppLearnSaveView> {
    return this.call(p.agentId, p.pane_id, { action: "stop", app_name: CoreAppLearnHost.hint({ keep: true, skill: p.skill_name }) });
  }

  stop(p: { agentId: string; pane_id?: string; skill_name?: string; save?: boolean }): Promise<AppLearnStopView> {
    const extra = { ...(p.skill_name ? { skill: p.skill_name } : {}), ...(p.save === false ? { save: false } : {}) };
    return this.call(p.agentId, p.pane_id, { action: "stop", ...(Object.keys(extra).length ? { app_name: CoreAppLearnHost.hint(extra) } : {}) });
  }

  status(p: { agentId: string; pane_id?: string }): ReturnType<AppLearnHost["status"]> {
    return this.call(p.agentId, p.pane_id, { action: "status" });
  }
}

/**
 * app_op over the core: pane.act with {kind:"app_op", action, app, ...}. The core forwards only its fixed pane.* methods,
 * and pane.act is the one that carries a request of any kind (app_learn rides it too), so a `pane.op` method is not needed on the
 * core. The node's op runner does the rest: it runs a signed-in op inside the agent's open pane on the app, sends a public op
 * through its own core egress (the call's `fetch` is a function and stays here), asks the owner when the trust mode says so, and
 * records one timeline step with tier "API". A call can wait for that approval, so it has the pane.act timeout.
 */
export class CoreAppOpHost implements AppOpHost {
  private readonly core: PaneCore;
  private readonly guard: TabGuard | undefined;

  constructor(core: PaneCore, guard?: TabGuard) {
    this.core = core;
    this.guard = guard;
  }

  private ask<R>(agentId: string, paneId: string | undefined, request: Record<string, unknown>, signal?: AbortSignal, timeoutMs: number = TIMEOUT_MS.act): Promise<R> {
    // pane_id "*" = no pane named: the node finds the agent's pane on the app
    return this.core.call<R>("pane.act", { agent_id: agentId, pane_id: paneId || "*", request: { kind: "app_op", ...request } }, { timeoutMs, ...(signal ? { signal } : {}) });
  }

  async list(app: string, agentId: string): Promise<AppOpInfoView[]> {
    const r = await this.ask<AppOpInfoView[] | null>(agentId, undefined, { action: "list", app }, undefined, TIMEOUT_MS.list);
    return Array.isArray(r) ? r : [];
  }

  async match(app: string, text: string, agentId: string): Promise<{ name: string } | undefined> {
    const r = await this.ask<{ name?: unknown } | null>(agentId, undefined, { action: "match", app, text }, undefined, TIMEOUT_MS.list);
    return r && typeof r.name === "string" ? { name: r.name } : undefined;
  }

  async call(req: Parameters<AppOpHost["call"]>[0]): Promise<AppOpCallView> {
    if (this.guard) await this.guard(req.agentId, req.paneId, req.sessionId);
    // batched (cu3; code mode, cu14b) rides along unchanged: the node's desktop op runner stops a sensitive op inside a batch
    return this.ask<AppOpCallView>(req.agentId, req.paneId, { action: "call", app: req.app, op: req.op, args: req.args, ...(req.sessionId ? { session_id: req.sessionId } : {}), ...(req.batched ? { batched: true } : {}) }, req.signal);
  }
}

/**
 * The desktop tools over the core: pane.act with {kind:"desktop", action}, answered by aux-node's desktop (panes.ts
 * desktopRpc). `status` says whether this node has a Windows desktop; snapshot and act carry the window to look at and the control to
 * act on. The owner's trust mode and approval card run on the node, so an act can wait for the owner (the pane.act timeout).
 * v1.4.0 cu7: a computer_use model's snapshot asks for the picture (`picture: true`) and gets it back with the boxes; its act carries
 * the pointer/key fields (point, to, text, key, dy, dx), route, capture_after and batched, each only when given.
 */
export class CoreDesktopHost implements DesktopToolHost {
  private readonly core: PaneCore;

  constructor(core: PaneCore) {
    this.core = core;
  }

  private ask<R>(agentId: string, request: Record<string, unknown>, timeoutMs: number, signal?: AbortSignal): Promise<R> {
    // pane_id "*": a desktop call names no pane
    return this.core.call<R>("pane.act", { agent_id: agentId, pane_id: "*", request: { kind: "desktop", ...request } }, { timeoutMs, ...(signal ? { signal } : {}) });
  }

  async available(agentId: string): Promise<boolean> {
    const r = await this.ask<{ available?: unknown } | null>(agentId, { action: "status" }, TIMEOUT_MS.list);
    return r?.available === true;
  }

  async snapshot(window: DesktopWindowArg, o: { redact?: boolean; agentId?: string; picture?: boolean } = {}): ReturnType<DesktopToolHost["snapshot"]> {
    // redact is never sent: the node always hides the owner's titles and tabs from an agent
    const r = await this.ask<{ ok: boolean; text?: string; nodes?: number; truncated?: boolean; code?: string; message?: string; picture?: { jpeg?: unknown; w?: unknown; h?: unknown }; rects?: unknown }>(o.agentId ?? "agent", { action: "snapshot", window, ...(o.picture ? { picture: true } : {}) }, TIMEOUT_MS.snapshot);
    if (!r?.ok) throw Object.assign(new Error(r?.message ?? "desktop snapshot failed"), { code: r?.code ?? "uia_failed" });
    const out = { text: r.text ?? "", nodes: r.nodes ?? 0, truncated: r.truncated === true };
    const p = r.picture;
    if (!o.picture || !p || typeof p.jpeg !== "string" || typeof p.w !== "number" || typeof p.h !== "number") return out;
    const rects = r.rects && typeof r.rects === "object" && !Array.isArray(r.rects) ? (r.rects as Record<string, { x: number; y: number; w: number; h: number }>) : {};
    return { ...out, picture: { jpeg: p.jpeg, w: p.w, h: p.h }, rects };
  }

  act(req: Parameters<DesktopToolHost["act"]>[0]): ReturnType<DesktopToolHost["act"]> {
    const request = {
      action: "act",
      window: req.window,
      verb: req.verb,
      ...(req.ref ? { ref: req.ref } : {}),
      ...(req.locator ? { locator: req.locator } : {}),
      ...(req.value !== undefined ? { value: req.value } : {}),
      ...(req.point ? { point: req.point } : {}),
      ...(req.to ? { to: req.to } : {}),
      ...(req.text !== undefined ? { text: req.text } : {}),
      ...(req.key ? { key: req.key } : {}),
      ...(req.dy ? { dy: req.dy } : {}),
      ...(req.dx ? { dx: req.dx } : {}),
      ...(req.route ? { route: req.route } : {}),
      ...(req.batched ? { batched: true } : {}),
      ...(req.captureAfter ? { capture_after: true } : {}),
    };
    return this.ask(req.agentId, request, TIMEOUT_MS.act, req.signal);
  }
}

/** Whether this call does something in a pane ("act") or opens one ("open"); undefined for a look. */
function paneDoing(tool: string, args: Record<string, unknown>): "act" | "open" | undefined {
  switch (tool) {
    case "pane_open":
      return "open";
    case "pane_act": {
      if (args["kind"] === "snapshot" || args["kind"] === "screenshot") return undefined;
      // kind wait with other steps in actions runs those steps as a batch
      const steps = Array.isArray(args["actions"]) ? (args["actions"] as Array<{ kind?: unknown }>) : [];
      return isWaitCall(tool, args) && steps.every((s) => s.kind === "wait") ? undefined : "act";
    }
    case "run_skill":
    case "desktop_act":
      return "act";
    case "app_op":
      return args["op"] ? "act" : undefined;
    case "app_learn":
      return args["action"] === "start" ? "act" : undefined;
    default:
      return undefined;
  }
}

/** Why the helper may not do this in the chat it is answering, or undefined. The node knows which machine the chat's mission works on. */
async function machineRefusal(ctx: ToolContext, doing: "act" | "open"): Promise<string | undefined> {
  if (ctx.agentId !== "overlord-assist" || !ctx.core?.busRequest) return undefined;
  let answer: { machine?: ChatMachine | null } | null;
  try {
    answer = (await ctx.core.busRequest("fleet.take_work", { session_id: ctx.sessionId, chat_machine: true })) as typeof answer;
  } catch {
    throw new ToolError("E_UNAVAILABLE", "I could not check which machine this chat's mission works on, so nothing was done in a pane. Try again.");
  }
  const m = answer?.machine;
  // on the mission's own machine a page may still be opened when no tab could be read: that is how the chat gets one
  if (!m || (m.here && (!m.cannot_see || doing === "open"))) return undefined;
  return m.cannot_see ? `refused: ${m.cannot_see}` : `refused: that pane is on ${m.node}, not on ${m.name}, the machine of this mission.`;
}

/**
 * `spec`, refused before it runs when it would act on another machine than the chat's mission works on. A desktop tool's
 * computer_use variant (cu7, the same tool for a computer_use model) gets the same guard.
 */
function onMissionMachine(spec: ToolSpec): ToolSpec {
  const guarded = (s: ToolSpec): ToolSpec => ({
    ...s,
    async run(args, ctx, signal) {
      const doing = paneDoing(s.name, args as Record<string, unknown>);
      const line = doing ? await machineRefusal(ctx, doing) : undefined;
      if (line) throw new ToolError("E_FORBIDDEN", line);
      return s.run(args, ctx, signal);
    },
  });
  const { computerUse, ...plain } = spec;
  return computerUse ? Object.assign(guarded(plain), { computerUse: guarded(computerUse) }) : guarded(plain);
}

/** The app_learn tool when the node's pane host can learn an app's API (the core-backed host); none otherwise. */
export function agentAppLearnTools(host: PaneToolHost | undefined): ToolSpec[] {
  const learn = (host as { appLearn?: AppLearnHost } | undefined)?.appLearn;
  return learn ? appLearnTools(() => learn).map(onMissionMachine) : [];
}

/**
 * Probes once whether this node has panes: pane.list answers → a host; a non-retryable answer (panes disabled,
 * old core without pane.*) → undefined. A retryable E_UNAVAILABLE ([pane] enabled but aux-node's pane socket is
 * not up yet) is retried a few times so an agent started together with aux-node still gets its pane tools.
 */
export async function probePaneHost(core: PaneCore, agentId: string, opts: { attempts?: number; delayMs?: number } = {}): Promise<CorePaneHost | undefined> {
  const attempts = Math.max(1, opts.attempts ?? 40);
  const delayMs = opts.delayMs ?? 500;
  for (let i = 0; i < attempts; i++) {
    try {
      await core.call("pane.list", { agent_id: agentId }, { timeoutMs: TIMEOUT_MS.list });
      const host = new CorePaneHost(core, { claims: true });
      // One more question, once: has this node a Windows desktop? Any failure (an older node, a Linux node) means no.
      const desk = new CoreDesktopHost(core);
      if (await desk.available(agentId).catch(() => false)) host.desktop = desk;
      return host;
    } catch (e) {
      const err = e as { code?: unknown; retryable?: unknown };
      const retry = err?.code === "E_UNAVAILABLE" && err.retryable !== false;
      if (!retry || i === attempts - 1) {
        console.error(`[trellis-agent] pane tools off: pane.list failed after ${i + 1} try(s): ${(e as Error)?.message ?? e}`);
        return undefined;
      }
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  return undefined;
}

/** The pane tools to register (with the desktop tools when the node has a Windows desktop): all of them when the node has panes, none otherwise. */
export function agentPaneTools(host: PaneToolHost | undefined): ToolSpec[] {
  return host ? paneTools(() => host).map(onMissionMachine) : [];
}
