// The desktop source of the app-driver ladder: learned `uia` ops (rung 0, DesktopOpRunner) and the UIA tree
// snapshot with refs plus act through UIA patterns (rungs 2 and 1, DesktopDriver). Both sit on a UiaLayer, run the node's
// trust-mode gate (the same ActInfo the pane tools use: Apprentice asks for every run, Operator and Supervisor allow a
// read), refuse an elevated app with a plain reason, and record one timeline step with hashes and counts only.
// Prototype rules (Cheng): open by default, no new allow-list of apps; the only refusals are the ones physics gives
// (an elevated app) and the ones the op format gives (no writing into the owner's own documents).
// v1.4.0 cu3 (design 6.1, 13): an act on a control named Delete, Buy, Send, Save, Upload ... (or a control that cannot be named)
// always asks the owner, in every trust mode, one ask per act, and never inside a batch (`batched:true` stops with
// `sensitive_batched`). The words are the web panes' own (driver/safety.ts classifyAction + isSensitiveAct), imported, not copied.

import { createHash } from "node:crypto";
import type { ActInfo, ModeDecision } from "../driver/actions.ts";
import type { OpApprovalRequest } from "../driver/op_call.ts";
import { classifyAction, isSensitiveAct, type AppActClass } from "../driver/safety.ts";
import { locateIn, describeLocator } from "./locate.ts";
import { checkArgs, planOf, runUiaOp, type UiaOpLike, type UiaRunCode } from "./replay.ts";
import { formatSnapshot, looksElevated, matchWindow } from "./snapshot.ts";
import { ELEVATED_REASON, UIA_MAX_NODES, UiaError, type UiaActVerb, type UiaLayer, type UiaLocator, type UiaSnapshot, type UiaWindow, type UiaWindowQuery } from "./types.ts";

export const DESKTOP_APP_PREFIX = "desktop:";
export const isDesktopApp = (app: string): boolean => app.toLowerCase().startsWith(DESKTOP_APP_PREFIX);

const sha = (s: string): string => createHash("sha256").update(s, "utf8").digest("hex");

// --- the sensitive-act check (cu3) ---------------------------------------------------------------------------------------

/** The verbs that press, switch or pick a control: the web `click`. Expand, collapse, focus and setvalue do not activate it. */
const ACTIVATING_VERBS: ReadonlySet<string> = new Set(["invoke", "toggle", "select"]);

export interface SensitiveAct {
  /** Always asked, whatever the trust mode says. */
  sensitive: boolean;
  irreversible_class: AppActClass;
  /** The control's plain name for the owner: its name, else its AutomationId, else "an unnamed control". */
  name: string;
}

const NOT_SENSITIVE: SensitiveAct = { sensitive: false, irreversible_class: "none", name: "" };

/** An AutomationId such as DeleteButton or send_btn read as words, so the classifier's word boundaries see them. */
const asWords = (id: string): string => id.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_.\-]+/g, " ");

/**
 * Is acting on this control one the owner is always asked about? The control's type, Name and AutomationId go through the
 * web panes' classifier (a Delete, Buy, Pay, Send, Accept-terms, Save, Upload or form submit by its words). A control with
 * neither a Name nor an AutomationId cannot be told from a Delete, so it asks too (fail closed).
 */
export function sensitiveAct(verb: string, c: { controlType?: string; name?: string; automationId?: string }): SensitiveAct {
  const name = (c.name ?? "").trim();
  const id = (c.automationId ?? "").trim();
  const plain = name || id || "an unnamed control";
  if (!name && !id) return { sensitive: true, irreversible_class: "submit_unknown_form", name: plain };
  if (!ACTIVATING_VERBS.has(verb)) return { ...NOT_SENSITIVE, name: plain };
  const cls = classifyAction({ kind: "click", target: { role: c.controlType ?? "", name, label: asWords(id) } });
  return isSensitiveAct(cls) ? { sensitive: true, irreversible_class: cls.irreversibleClass, name: plain } : { ...NOT_SENSITIVE, name: plain };
}

/** The answer of a batched sensitive act: plain words for the owner and for the program that stops here. */
const batchedStop = (name: string): string => `${name === "an unnamed control" ? name : `"${name}"`} needs the owner's yes every time, so it cannot run inside a batch. The program stops here; ask for this one act on its own.`;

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
async function allow(d: DesktopDeps, info: ActInfo, who: Omit<OpApprovalRequest, "rule" | "mode" | "summary"> & { summary: string }, sensitive = false): Promise<{ ok: true; rule?: string } | { ok: false; code: "mode_drafted" | "approval_denied"; message: string; rule: string }> {
  const verdict = d.gate?.(info) ?? null;
  if (verdict?.decision === "draft") return { ok: false, code: "mode_drafted", message: `Drafted, not run (${verdict.rule}).`, rule: verdict.rule };
  // The gate adds asks, but never drops a sensitive act's ask (the web panes' rule, actions.ts needsApproval): one ask per act.
  if (sensitive || verdict?.decision === "confirm") {
    const rule = verdict?.rule ?? "sensitive-act";
    const q: OpApprovalRequest = { ...who, rule, ...(verdict?.mode ? { mode: verdict.mode } : {}), summary: who.summary };
    const a = d.approve ? await d.approve(q).catch((e: unknown) => ({ approved: false, message: (e as Error)?.message })) : { approved: false, message: "no approval handler" };
    if (!a.approved) return { ok: false, code: "approval_denied", message: `The owner did not approve ${who.summary}${a.message ? `: ${a.message}` : ""}`, rule };
  }
  return { ok: true, ...(verdict ? { rule: verdict.rule } : sensitive ? { rule: "sensitive-act" } : {}) };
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
export type DesktopOpCode = UiaRunCode | "op_not_found" | "op_unavailable" | "mode_drafted" | "approval_denied" | "sensitive_batched";
export type DesktopOpResult =
  | { ok: true; tagged: { trust: "untrusted"; source: "app-op"; op: string; kind: "uia"; data: unknown }; step: DesktopStep }
  | { ok: false; code: DesktopOpCode; message: string; step?: DesktopStep };

/** Does the op change anything on screen (a scratch tab, a value)? Then the trust gate sees it as a change. */
function opChanges(op: UiaOpLike): boolean {
  return planOf(op).steps.some((s) => s.verb === "setvalue" || s.verb === "toggle" || s.creates);
}

/** The first step of the op that presses a sensitive (or unnameable) control, if any. */
function opSensitivity(op: UiaOpLike): SensitiveAct {
  for (const st of planOf(op).steps) {
    if (!ACTIVATING_VERBS.has(st.verb)) continue; // only the verbs that press a control; a read or a setvalue does not
    const sa = sensitiveAct(st.verb, { ...(st.type ? { controlType: st.type } : {}), ...(st.name ? { name: st.name } : {}), ...(st.id ? { automationId: st.id } : {}) });
    if (sa.sensitive) return sa;
  }
  return NOT_SENSITIVE;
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
    call(req: { agentId: string; app: string; op: string; args: Record<string, unknown>; batched?: boolean; signal?: AbortSignal }): Promise<
      { ok: true; tagged: { trust: "untrusted"; source: "app-op"; op: string; kind: "uia"; data: unknown }; step: { tier: string; ms: number } } | { ok: false; code: string; message: string; step: { tier: string } }
    >;
  } {
    return {
      handles: (app) => this.handles(app),
      list: (app) => this.list(app),
      call: async (req) => {
        const r = await this.call({ agentId: req.agentId, app: req.app, op: req.op, args: req.args, ...(req.batched ? { batched: true } : {}), ...(req.signal ? { signal: req.signal } : {}) });
        return r.ok ? { ok: true, tagged: r.tagged, step: { tier: "UIA", ms: r.step.ms } } : { ok: false, code: r.code, message: r.message, step: { tier: "UIA" } };
      },
    };
  }

  async call(r: { agentId: string; app: string; op: string; args?: Record<string, unknown>; batched?: boolean; signal?: AbortSignal }): Promise<DesktopOpResult> {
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

    const sens = opSensitivity(op);
    if (sens.sensitive && r.batched) return fail("sensitive_batched", batchedStop(sens.name)); // nothing sent, nothing asked
    const info: ActInfo = { kind: "page_tool", label: `op:${op.name}`, origin: `${DESKTOP_APP_PREFIX}${r.app.slice(DESKTOP_APP_PREFIX.length)}`, irreversible: sens.sensitive, irreversible_class: sens.irreversible_class, state_changing: opChanges(op) };
    const g = await allow(this.d, info, {
      agent_id: r.agentId,
      app: r.app,
      op: op.name,
      description: op.description,
      host: r.app,
      origin: info.origin,
      arg_names: Object.keys(args),
      summary: `Run learned op ${op.name} on ${r.app} (Windows desktop): ${op.description}`,
    }, sens.sensitive);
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
  async act(req: { agentId: string; window: UiaWindowQuery; verb: UiaActVerb; ref?: string; locator?: UiaLocator; value?: string; batched?: boolean }): Promise<{ ok: true; step: DesktopStep } | { ok: false; code: string; message: string; step?: DesktopStep }> {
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
      const sens = sensitiveAct(req.verb, node);
      if (sens.sensitive && req.batched) return await stop("sensitive_batched", batchedStop(sens.name)); // nothing sent, nothing asked
      const info: ActInfo = { kind: "page_tool", label: `uia:${req.verb} ${node.controlType} ${node.name || node.automationId}`.slice(0, 120), origin: base.app, irreversible: sens.sensitive, irreversible_class: sens.irreversible_class, state_changing: true };
      const g = await allow(this.d, info, {
        agent_id: req.agentId,
        app: base.app,
        op: `${req.verb} ${node.controlType}`,
        description: `${req.verb} on ${node.controlType} ${node.name ? `"${node.name}"` : node.automationId}`,
        host: base.app,
        origin: base.app,
        arg_names: req.value !== undefined ? ["value"] : [],
        summary: `${req.verb} ${node.controlType} ${node.name ? `"${node.name}" ` : ""}on ${win.process || win.className} (Windows desktop)`,
      }, sens.sensitive);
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
