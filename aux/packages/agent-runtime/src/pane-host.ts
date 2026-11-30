// Agent pane tools over the core (architecture A10 "Provides"; spec 008 card T093 item 4; defect card t_5ed8bddd).
// The A10 PaneController runs in aux-node, not in this per-agent process. This host implements the @trellis/tools
// PaneToolHost against the core client: pane.open, pane.snapshot, pane.act, pane.lease, pane.list. The core stamps
// agent_id from this process's principal and proxies to the node-local aux pane socket; the controller enforces
// per-agent pane ownership. The agent never holds CDP.

import { appLearnTools, paneTools, type AppLearnHost, type AppLearnSessionView, type AppLearnStopView, type PaneActView, type PaneLeaseView, type PaneToolHost, type PaneView, type ToolSpec } from "@trellis/tools";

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
const TIMEOUT_MS = { open: 65_000, snapshot: 35_000, act: 185_000, lease: 15_000, list: 8_000, canvas: 15_000 } as const;

/** PaneToolHost that reaches the A10 controller on this node through the core. */
export class CorePaneHost implements PaneToolHost {
  private readonly core: PaneCore;
  /** R75-2: the app_learn tool's host: the same pane socket, the request kind "app_learn" (aux-node panes.ts answers it). */
  readonly appLearn: AppLearnHost;

  constructor(core: PaneCore) {
    this.core = core;
    this.appLearn = new CoreAppLearnHost(core);
  }

  open(p: { agentId: string; sessionId?: string; url: string; viewport?: { w: number; h: number }; canvas?: AgentCanvas }): Promise<{ pane: PaneView; snapshot?: string }> {
    return this.core.call("pane.open", { agent_id: p.agentId, ...(p.canvas ? { canvas: p.canvas } : {}), ...(p.sessionId ? { session_id: p.sessionId } : {}), url: p.url, ...(p.viewport ? { viewport: p.viewport } : {}) }, { timeoutMs: TIMEOUT_MS.open });
  }

  snapshot(paneId: string, agentId: string, opts: { full?: boolean } = {}): Promise<{ text: string; url: string; note?: string }> {
    return this.core.call("pane.snapshot", { agent_id: agentId, pane_id: paneId, ...(opts.full ? { full: true } : {}) }, { timeoutMs: TIMEOUT_MS.snapshot });
  }

  act(paneId: string, agentId: string, request: Record<string, unknown>, opts: { intent?: string; signal?: AbortSignal } = {}): Promise<PaneActView> {
    return this.core.call(
      "pane.act",
      { agent_id: agentId, pane_id: paneId, request, ...(opts.intent ? { intent: opts.intent } : {}) },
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

  start(p: { agentId: string; pane_id: string; app_name?: string; signal?: AbortSignal }): Promise<AppLearnSessionView> {
    return this.call(p.agentId, p.pane_id, { action: "start", ...(p.app_name ? { app_name: p.app_name } : {}) }, p.signal);
  }

  stop(p: { agentId: string; pane_id?: string }): Promise<AppLearnStopView> {
    return this.call(p.agentId, p.pane_id, { action: "stop" });
  }

  status(p: { agentId: string; pane_id?: string }): Promise<{ learning: boolean; sessions: AppLearnSessionView[] }> {
    return this.call(p.agentId, p.pane_id, { action: "status" });
  }
}

/** The app_learn tool when the node's pane host can learn an app's API (the core-backed host); none otherwise. */
export function agentAppLearnTools(host: PaneToolHost | undefined): ToolSpec[] {
  const learn = (host as { appLearn?: AppLearnHost } | undefined)?.appLearn;
  return learn ? appLearnTools(() => learn) : [];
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
      return new CorePaneHost(core);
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

/** The pane tools to register: all six when the node has panes, none otherwise. */
export function agentPaneTools(host: PaneToolHost | undefined): ToolSpec[] {
  return host ? paneTools(() => host) : [];
}
