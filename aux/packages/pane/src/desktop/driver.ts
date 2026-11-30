// The desktop source of the app-driver ladder (R75-8): learned `uia` ops (rung 0, DesktopOpRunner) and the UIA tree
// snapshot with refs plus act through UIA patterns (rungs 2 and 1, DesktopDriver). Both sit on a UiaLayer, run the node's
// trust-mode gate (the same ActInfo the pane tools use: Apprentice asks for every run, Operator and Supervisor allow a
// read), refuse an elevated app with a plain reason, and record one timeline step with hashes and counts only.
// Prototype rules (Cheng): open by default, no new allow-list of apps; the only refusals are the ones physics gives
// (an elevated app) and the ones the op format gives (no writing into the owner's own documents).

import { createHash } from "node:crypto";
import type { ActInfo, ModeDecision } from "../driver/actions.ts";
import type { OpApprovalRequest } from "../driver/op_call.ts";
import { locateIn, describeLocator } from "./locate.ts";
import { checkArgs, planOf, runUiaOp, type UiaOpLike, type UiaRunCode } from "./replay.ts";
import { formatSnapshot, looksElevated, matchWindow } from "./snapshot.ts";
import { ELEVATED_REASON, UIA_MAX_NODES, UiaError, type UiaActVerb, type UiaLayer, type UiaLocator, type UiaSnapshot, type UiaWindow, type UiaWindowQuery } from "./types.ts";

export const DESKTOP_APP_PREFIX = "desktop:";
export const isDesktopApp = (app: string): boolean => app.toLowerCase().startsWith(DESKTOP_APP_PREFIX);

const sha = (s: string): string => createHash("sha256").update(s, "utf8").digest("hex");

export interface DesktopStep {
  kind: "op" | "desktop";
  tier: "UIA";
  at: string;
  agent_id: string;
  app: string;
  op?: string;
  action?: string;
  result: "ok" | "failed" | "drafted" | "denied";
  code?: string;
  ms: number;
  healed?: number;
  args_sha256?: string;
  result_sha256?: string;
  rule?: string;
  summary: string;
}

export interface DesktopDeps {
  /** The UIA layer (the user-session helper). undefined: this node has no desktop in reach. */
  layer(): UiaLayer | undefined | Promise<UiaLayer | undefined>;
  /** The trust-mode gate (driver.modeProbe or any function with the same answer). */
  gate?: (info: ActInfo) => ModeDecision | null;
  approve?: (req: OpApprovalRequest) => Promise<{ approved: boolean; message?: string }>;
  record?: (step: DesktopStep) => void | Promise<void>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const NO_DESKTOP = "this node has no Windows desktop session to drive (the UI Automation helper is not running in the owner's session)";

async function emit(d: DesktopDeps, s: DesktopStep): Promise<void> {
  try {
    await d.record?.(s);
  } catch {
    // a broken recorder must not turn a finished read into a failure
  }
}

/** The gate and the approval. Returns the refusal, or the rule that allowed it. */
async function allow(d: DesktopDeps, info: ActInfo, who: Omit<OpApprovalRequest, "rule" | "mode" | "summary"> & { summary: string }): Promise<{ ok: true; rule?: string } | { ok: false; code: "mode_drafted" | "approval_denied"; message: string; rule: string }> {
  const verdict = d.gate?.(info) ?? null;
  if (verdict?.decision === "draft") return { ok: false, code: "mode_drafted", message: `Drafted, not run (${verdict.rule}).`, rule: verdict.rule };
  if (verdict?.decision === "confirm") {
    const q: OpApprovalRequest = { ...who, rule: verdict.rule, ...(verdict.mode ? { mode: verdict.mode } : {}), summary: who.summary };
    const a = d.approve ? await d.approve(q).catch((e: unknown) => ({ approved: false, message: (e as Error)?.message })) : { approved: false, message: "no approval handler" };
    if (!a.approved) return { ok: false, code: "approval_denied", message: `The owner did not approve ${who.summary}${a.message ? `: ${a.message}` : ""}`, rule: verdict.rule };
  }
  return { ok: true, ...(verdict ? { rule: verdict.rule } : {}) };
}

// --- learned ops ---------------------------------------------------------------------------------------------------------

export interface DesktopOpRunnerDeps extends DesktopDeps {
  /** The learned uia ops of a desktop app (the app-driver skill's `read_ops`). */
  ops(app: string): readonly UiaOpLike[];
}
export interface DesktopOpInfo {
  name: string;
  kind: "uia";
  description: string;
  auth: "pane-profile";
  params: Record<string, { type?: string; description?: string; required?: boolean; default?: string | number | boolean; enum?: (string | number)[] }>;
}
export type DesktopOpCode = UiaRunCode | "op_not_found" | "op_unavailable" | "mode_drafted" | "approval_denied";
export type DesktopOpResult =
  | { ok: true; tagged: { trust: "untrusted"; source: "app-op"; op: string; kind: "uia"; data: unknown }; step: DesktopStep }
  | { ok: false; code: DesktopOpCode; message: string; step?: DesktopStep };

/** Does the op change anything on screen (a scratch tab, a value)? Then the trust gate sees it as a change. */
function opChanges(op: UiaOpLike): boolean {
  return planOf(op).steps.some((s) => s.verb === "setvalue" || s.verb === "toggle" || s.creates);
}

export class DesktopOpRunner {
  private readonly d: DesktopOpRunnerDeps;
  constructor(d: DesktopOpRunnerDeps) {
    this.d = d;
  }

  handles(app: string): boolean {
    return isDesktopApp(app);
  }

  list(app: string): DesktopOpInfo[] {
    return this.d.ops(app).map((o) => ({ name: o.name, kind: "uia" as const, description: o.description, auth: "pane-profile" as const, params: { ...o.params, ...(o.slots ?? {}) } }));
  }

  /** The shape the app_op tool's host takes (@trellis/tools AppOpHost, structurally), so a node can compose it with the pane host. */
  asAppOpHost(): {
    handles(app: string): boolean;
    list(app: string, agentId: string): DesktopOpInfo[];
    call(req: { agentId: string; app: string; op: string; args: Record<string, unknown>; signal?: AbortSignal }): Promise<
      { ok: true; tagged: { trust: "untrusted"; source: "app-op"; op: string; kind: "uia"; data: unknown }; step: { tier: string; ms: number } } | { ok: false; code: string; message: string; step: { tier: string } }
    >;
  } {
    return {
      handles: (app) => this.handles(app),
      list: (app) => this.list(app),
      call: async (req) => {
        const r = await this.call({ agentId: req.agentId, app: req.app, op: req.op, args: req.args, ...(req.signal ? { signal: req.signal } : {}) });
        return r.ok ? { ok: true, tagged: r.tagged, step: { tier: "UIA", ms: r.step.ms } } : { ok: false, code: r.code, message: r.message, step: { tier: "UIA" } };
      },
    };
  }

  async call(r: { agentId: string; app: string; op: string; args?: Record<string, unknown>; signal?: AbortSignal }): Promise<DesktopOpResult> {
    const now = this.d.now ?? Date.now;
    const t0 = now();
    const ops = this.d.ops(r.app);
    const op = ops.find((o) => o.name === r.op);
    if (!op) {
      const names = ops.map((o) => o.name);
      return { ok: false, code: "op_not_found", message: names.length ? `${r.app} has no op "${r.op}". Its ops: ${names.join(", ")}` : `${r.app} has no learned ops. Use desktop_snapshot and desktop_act` };
    }
    const args = r.args ?? {};
    const base = { kind: "op" as const, tier: "UIA" as const, agent_id: r.agentId, app: r.app, op: op.name, args_sha256: sha(JSON.stringify(args)) };
    const fail = async (code: DesktopOpCode, message: string, over: Partial<DesktopStep> = {}): Promise<DesktopOpResult> => {
      const s: DesktopStep = { ...base, at: new Date().toISOString(), result: code === "mode_drafted" ? "drafted" : code === "approval_denied" ? "denied" : "failed", code, ms: now() - t0, summary: `UIA ${op.name}: ${code}`, ...over };
      await emit(this.d, s);
      return { ok: false, code, message, step: s };
    };

    // bad arguments first: no approval card for a call that cannot run
    try {
      checkArgs(op, args);
    } catch (e) {
      return fail("op_bad_args", (e as Error).message);
    }
    const layer = await this.d.layer();
    if (!layer) return fail("op_unavailable", NO_DESKTOP);

    const info: ActInfo = { kind: "page_tool", label: `op:${op.name}`, origin: `${DESKTOP_APP_PREFIX}${r.app.slice(DESKTOP_APP_PREFIX.length)}`, irreversible: false, irreversible_class: "none", state_changing: opChanges(op) };
    const g = await allow(this.d, info, {
      agent_id: r.agentId,
      app: r.app,
      op: op.name,
      description: op.description,
      host: r.app,
      origin: info.origin,
      arg_names: Object.keys(args),
      summary: `Run learned op ${op.name} on ${r.app} (Windows desktop): ${op.description}`,
    });
    if (!g.ok) return fail(g.code, g.message, { rule: g.rule });

    const res = await runUiaOp({ layer, ...(this.d.sleep ? { sleep: this.d.sleep } : {}), ...(this.d.now ? { now: this.d.now } : {}), ...(r.signal ? { signal: r.signal } : {}) }, op, args);
    if (!res.ok) return fail(res.code, res.message, { ms: res.ms, healed: res.healed, ...(g.rule ? { rule: g.rule } : {}) });
    const s: DesktopStep = { ...base, at: new Date().toISOString(), result: "ok", ms: res.ms, healed: res.healed, result_sha256: sha(JSON.stringify(res.data ?? null)), ...(g.rule ? { rule: g.rule } : {}), summary: `UIA ${op.name}` };
    await emit(this.d, s);
    return { ok: true, tagged: { trust: "untrusted", source: "app-op", op: op.name, kind: "uia", data: res.data }, step: s };
  }
}

// --- rung 2 and 1: snapshot and act ---------------------------------------------------------------------------------------

export interface DesktopSnapshotResult {
  text: string;
  window: UiaWindow;
  nodes: number;
  truncated: boolean;
}

export class DesktopDriver {
  private readonly d: DesktopDeps;
  /** The last snapshot per window handle: refs (e1..) in an act call point into it. */
  private readonly last = new Map<string, UiaSnapshot>();
  constructor(d: DesktopDeps) {
    this.d = d;
  }

  private async layer(): Promise<UiaLayer> {
    const l = await this.d.layer();
    if (!l) throw new UiaError("uia_unavailable", NO_DESKTOP);
    return l;
  }

  /** The open windows of the owner's desktop (titles are the owner's: shown redacted unless the owner's own request asks). */
  async windows(q: UiaWindowQuery = {}): Promise<UiaWindow[]> {
    return matchWindow(await (await this.layer()).windows(), q);
  }

  private async pick(layer: UiaLayer, q: UiaWindowQuery): Promise<UiaWindow> {
    const win = matchWindow(await layer.windows(), q)[0];
    if (!win) throw new UiaError("uia_no_window", `no open window matches ${JSON.stringify(q)}. Open the app first`);
    const el = await layer.isElevated?.(win).catch(() => undefined);
    if (el === true) throw new UiaError("uia_elevated", `${win.process || win.className}: ${ELEVATED_REASON}`);
    return win;
  }

  /** A UIA tree snapshot with refs (rung 2). Owner content (titles, tabs, status bar) is redacted unless `redact: false`. */
  async snapshot(q: UiaWindowQuery, o: { redact?: boolean; maxNodes?: number } = {}): Promise<DesktopSnapshotResult> {
    const layer = await this.layer();
    const win = await this.pick(layer, q);
    const snap = await layer.snapshot(win, { maxNodes: o.maxNodes ?? UIA_MAX_NODES });
    if ((await layer.isElevated?.(win).catch(() => undefined)) === undefined && looksElevated(snap)) throw new UiaError("uia_elevated", `${win.process || win.className}: ${ELEVATED_REASON} (the window shows no named controls)`);
    this.last.set(win.handle, snap);
    return { text: formatSnapshot(snap, { redact: o.redact !== false }), window: win, nodes: snap.nodes.length, truncated: snap.truncated };
  }

  /**
   * Acts on one control through a UIA pattern (rung 1: invoke, select, toggle, expand, collapse, focus, setvalue). The control
   * is a ref from the last snapshot of that window or a locator. This is the screen path: the owner's trust mode decides
   * (Apprentice asks for every act); there is no mouse or keyboard input.
   */
  async act(req: { agentId: string; window: UiaWindowQuery; verb: UiaActVerb; ref?: string; locator?: UiaLocator; value?: string }): Promise<{ ok: true; step: DesktopStep } | { ok: false; code: string; message: string; step?: DesktopStep }> {
    const now = this.d.now ?? Date.now;
    const t0 = now();
    const base = { kind: "desktop" as const, tier: "UIA" as const, agent_id: req.agentId, app: `${DESKTOP_APP_PREFIX}${req.window.process ?? req.window.cls ?? req.window.name ?? "window"}`, action: req.verb };
    const stop = async (code: string, message: string, rule?: string): Promise<{ ok: false; code: string; message: string; step: DesktopStep }> => {
      const s: DesktopStep = { ...base, at: new Date().toISOString(), result: code === "mode_drafted" ? "drafted" : code === "approval_denied" ? "denied" : "failed", code, ms: now() - t0, ...(rule ? { rule } : {}), summary: `UIA ${req.verb}: ${code}` };
      await emit(this.d, s);
      return { ok: false, code, message, step: s };
    };
    try {
      const layer = await this.layer();
      const win = await this.pick(layer, req.window);
      let snap = this.last.get(win.handle);
      let node = req.ref ? snap?.nodes.find((n) => n.ref === req.ref) : snap && req.locator ? locateIn(snap.nodes, req.locator, false)?.node : undefined;
      if (!node && req.locator) {
        snap = await layer.snapshot(win, { maxNodes: UIA_MAX_NODES });
        this.last.set(win.handle, snap);
        node = locateIn(snap.nodes, req.locator, true)?.node;
      }
      if (!node) return await stop("uia_stale", req.ref ? `ref ${req.ref} is not in the last snapshot of this window; take a new desktop_snapshot` : `control not found: ${describeLocator(req.locator ?? {})}`);
      if (node.password && req.verb === "setvalue") return await stop("uia_not_supported", "a password field is never written by an agent; the owner types it");
      const info: ActInfo = { kind: "page_tool", label: `uia:${req.verb} ${node.controlType} ${node.name || node.automationId}`.slice(0, 120), origin: base.app, irreversible: false, irreversible_class: "none", state_changing: true };
      const g = await allow(this.d, info, {
        agent_id: req.agentId,
        app: base.app,
        op: `${req.verb} ${node.controlType}`,
        description: `${req.verb} on ${node.controlType} ${node.name ? `"${node.name}"` : node.automationId}`,
        host: base.app,
        origin: base.app,
        arg_names: req.value !== undefined ? ["value"] : [],
        summary: `${req.verb} ${node.controlType} ${node.name ? `"${node.name}" ` : ""}on ${win.process || win.className} (Windows desktop)`,
      });
      if (!g.ok) return await stop(g.code, g.message, g.rule);
      await layer.act(win, node.runtimeId, req.verb, req.value);
      await (this.d.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms))))(350);
      this.last.delete(win.handle); // the tree moved on; refs of the old snapshot are no longer trusted
      const s: DesktopStep = { ...base, at: new Date().toISOString(), result: "ok", ms: now() - t0, ...(g.rule ? { rule: g.rule } : {}), summary: `UIA ${req.verb} ${node.controlType}` };
      await emit(this.d, s);
      return { ok: true, step: s };
    } catch (e) {
      if (e instanceof UiaError) return await stop(e.code, e.message);
      return await stop("uia_failed", (e as Error)?.message ?? String(e));
    }
  }
}
