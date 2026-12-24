// The desktop source of the app-driver ladder: learned `uia` ops (rung 0, DesktopOpRunner) and the UIA tree
// snapshot with refs plus act through UIA patterns (rungs 2 and 1, DesktopDriver). Both sit on a UiaLayer, run the node's
// trust-mode gate (the same ActInfo the pane tools use) and record one timeline step with hashes and counts only.
// v1.4.0 cu40 (Cheng 22 Dec 2026: "when i using there is no need to ask for permission"): no act asks the owner, in or outside a
// program: not the first use of an app, not route foreground, not Save, Send, Delete, Buy, Enter or an unnamed spot. What stays:
// the fixed refusals (consent.ts windowRefusal: elevated app, UAC prompt, shells and system tools, Kheira's own windows), the op
// format's (no writing into the owner's own documents), password fields, and the trust-mode gate (a draft stays a draft).
// v1.4.0 cu3 (design 6.1, 13): every act is classed (Delete, Buy, Send, Save, Upload ..., or a control that cannot be named) with
// the web panes' own words (driver/safety.ts classifyAction + isSensitiveAct), imported, not copied. Since cu40 the class only
// goes to the gate and to the audit row (sensitive_class), so the owner can see afterwards what was done.

// v1.4.0 cu7 (design 4, 5, 6.1; 13 cu7): the snapshot also gives ONE picture of the window and every element's box in picture
// pixels (the point space of desktop_act), and act takes pointer and key verbs (click, double_click, right_click, type, key,
// scroll, drag) at a picture point or a ref, over cu6a's background input or (route foreground) the real mouse and keyboard: the driver
// asks the helper for system input (SendInput) on every foreground act, so a window that ignores window messages takes it too. A
// point act needs a picture taken after the last act on that window (else `screenshot_required`). The last act per window is kept
// for the canvas.
// v1.4.0 cu27 (docs/v1.4.0/cu26-hermes-vs-kheira-computer-use.md option A, Hermes's target rule): snapshot and act work on one
// exact window. The snapshot's first line gives the window handle; window {handle} matches only that window, and a query that
// matches more than one window acts on none and answers uia_ambiguous_window with their handles (pick()).
// v1.4.0 cu45 (docs/v1.4.0/cu45/README.md): an app's open dialog (Save As, Open) is on the window list with its owner's handle, so it
// can be named by title, class or handle. It does not make a query for its app ambiguous, and an act on the one drops the other's picture.

import { createHash } from "node:crypto";
import type { ActInfo, ModeDecision } from "../driver/actions.ts";
import { resolveKeyPress } from "../driver/keys.ts";
import type { OpApprovalRequest } from "../driver/op_call.ts";
import { classifyAction, isSensitiveAct, type AppActClass } from "../driver/safety.ts";
import { appIdentity, type IdentifyingLayer, type RefusalCode, windowRefusal } from "./consent.ts";
import { locateIn, describeLocator } from "./locate.ts";
import { checkArgs, planOf, runUiaOp, type UiaOpLike, type UiaRunCode } from "./replay.ts";
import { formatSnapshot, looksElevated, matchWindow } from "./snapshot.ts";
import { ELEVATED_REASON, UIA_MAX_NODES, UIA_SHOT_MAX_W, UiaError, type UiaActVerb, type UiaInputLevel, type UiaInputResult, type UiaInputRoute, type UiaInputTarget, type UiaLayer, type UiaLocator, type UiaNode, type UiaRect, type UiaSnapshot, type UiaWindow, type UiaWindowQuery } from "./types.ts";

export const DESKTOP_APP_PREFIX = "desktop:";
export const isDesktopApp = (app: string): boolean => app.toLowerCase().startsWith(DESKTOP_APP_PREFIX);

const sha = (s: string): string => createHash("sha256").update(s, "utf8").digest("hex");
const shaBytes = (b: Buffer): string => createHash("sha256").update(b).digest("hex");

/** cu11: cu8's verified process identity (aumid:... or exe:...), omitted when the helper does not report one. */
async function resolveAppId(layer: UiaLayer, win: UiaWindow): Promise<string | undefined> {
  const info = await (layer as IdentifyingLayer).appInfo?.(win).catch(() => undefined);
  return appIdentity(info, win)?.app_id;
}

// --- the class of an act (cu3) -------------------------------------------------------------------------------------------

/** The verbs that press, switch or pick a control: the web `click`. Expand, collapse, focus and setvalue do not activate it. */
const ACTIVATING_VERBS: ReadonlySet<string> = new Set(["invoke", "toggle", "select"]);

/** An AutomationId such as DeleteButton or send_btn read as words, so the classifier's word boundaries see them. */
const asWords = (id: string): string => id.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_.\-]+/g, " ");

const classOf = (c: ReturnType<typeof classifyAction>): AppActClass => (isSensitiveAct(c) ? c.irreversibleClass : "none");

/**
 * The class of acting on this control, "none" for a plain one. The control's type, Name and AutomationId go through the web
 * panes' classifier (a Delete, Buy, Pay, Send, Accept-terms, Save, Upload or form submit by its words). A control with neither a
 * Name nor an AutomationId cannot be told from a Delete, so it is recorded as submit_unknown_form.
 */
export function sensitiveAct(verb: string, c: { controlType?: string; name?: string; automationId?: string }): AppActClass {
  const name = (c.name ?? "").trim();
  const id = (c.automationId ?? "").trim();
  if (!name && !id) return "submit_unknown_form";
  if (!ACTIVATING_VERBS.has(verb)) return "none";
  return classOf(classifyAction({ kind: "click", target: { role: c.controlType ?? "", name, label: asWords(id) } }));
}

/** A control as the web classifier reads it (its type as the role, its AutomationId as words). */
const asTarget = (n: UiaNode) => ({ role: n.controlType, name: n.name, label: asWords(n.automationId) });

/**
 * cu7: the class of a key. ctrl+s and alt+s (Save, Send) by their letters; Enter, ctrl+enter and any Enter that submits through
 * the web classifier (Enter in a search box is "none"). `focus` is the control the key goes to, when the agent named one; with
 * none the focus is unknown and an Enter counts as a submit.
 */
export function sensitiveKey(key: string, focus?: UiaNode): AppActClass {
  let r: ReturnType<typeof resolveKeyPress>;
  try {
    r = resolveKeyPress({ key });
  } catch {
    return "submit_unknown_form"; // a key we cannot read
  }
  const mods = new Set(r.modifiers);
  if ((mods.has("ctrl") || mods.has("alt")) && r.keyName === "s") return "submit_unknown_form";
  return classOf(classifyAction({ kind: "key", key, ...(focus ? { focused: asTarget(focus), target: asTarget(focus) } : {}) }));
}

// --- cu7 verbs ------------------------------------------------------------------------------------------------------------

/** The pointer and key verbs (cu6a's background input, cu6b's system input); the UIA pattern verbs stay as they were. */
export type DesktopInputVerb = "click" | "double_click" | "right_click" | "type" | "key" | "scroll" | "drag";
export type DesktopActVerb = UiaActVerb | DesktopInputVerb;
const INPUT_VERBS: ReadonlySet<string> = new Set<DesktopInputVerb>(["click", "double_click", "right_click", "type", "key", "scroll", "drag"]);
export const isInputVerb = (v: string): v is DesktopInputVerb => INPUT_VERBS.has(v);
/** background: UIA pattern or window messages (cu6a). foreground: the window brought to the front, then SendInput, the real mouse and keyboard (cu6b level 1). */
export type DesktopRoute = "background" | "foreground";
/** A point in PICTURE pixels: the picture the last desktop_snapshot (or capture_after) of that window gave. */
export interface DesktopPoint {
  x: number;
  y: number;
}
/** One picture of a window, as the model sees it (base64 JPEG). */
export interface DesktopPicture {
  jpeg: string;
  w: number;
  h: number;
}
/**
 * What an act's answer says, like Hermes's computer_use `verdict`: delivered (Windows took it; not proof the app reacted),
 * route_refused (the window ignores background input; route foreground may reach it), screenshot_required, denied (a window
 * Kheira never touches, or a no in a trust mode that confirms), drafted, failed.
 */
export type DesktopVerdict = "delivered" | "outcome_unknown" | "route_refused" | "screenshot_required" | "denied" | "drafted" | "failed";
const verdictOf = (code: string): DesktopVerdict =>
  code === "uia_outcome_unknown" ? "outcome_unknown" : code === "background_unavailable" ? "route_refused" : code === "screenshot_required" ? "screenshot_required" : code === "approval_denied" || code === "app_refused" ? "denied" : code === "mode_drafted" ? "drafted" : "failed";

/** The last act on a window, for the canvas overlay (cu9 reads it): where (window pixels from the frame's top-left), what, when. */
export interface DesktopLastAct {
  window: string;
  verb: DesktopActVerb;
  /** The point the input went to, window pixels. */
  point?: DesktopPoint;
  /** The box of the control acted on (or under the point), window pixels. */
  rect?: UiaRect;
  /** Plain words for the owner: `click on Button "OK"`. */
  label: string;
  at: string;
}

/** How a window's last picture maps onto the window: picture pixels x scale = window pixels. */
interface PictureMap {
  w: number;
  h: number;
  scale: number;
  /** The window's size when the picture was taken (absent when the helper gave no box for it). */
  winW?: number;
  winH?: number;
  /** cu11: sha256 hex of the decoded JPEG bytes, used for before_shot_sha256 / after_shot_sha256. */
  sha256: string;
}

const root = (s: UiaSnapshot): UiaNode | undefined => s.nodes.find((n) => n.depth === 0);

/** The deepest, then smallest, named-or-not control (not the window itself) whose box holds the window point. */
function nodeAt(s: UiaSnapshot, p: DesktopPoint): UiaNode | undefined {
  const r = root(s)?.rect;
  if (!r) return undefined;
  const sx = r.x + p.x;
  const sy = r.y + p.y;
  let best: UiaNode | undefined;
  for (const n of s.nodes) {
    if (n.depth === 0 || n.offscreen || !n.rect || n.rect.w <= 0 || n.rect.h <= 0) continue;
    if (sx < n.rect.x || sy < n.rect.y || sx >= n.rect.x + n.rect.w || sy >= n.rect.y + n.rect.h) continue;
    if (!best || n.depth > best.depth || (n.depth === best.depth && n.rect.w * n.rect.h < best.rect!.w * best.rect!.h)) best = n;
  }
  return best;
}

/** A control's box relative to the window's frame (window pixels), when both boxes are known. */
function inWindow(s: UiaSnapshot | undefined, n: UiaNode | undefined): UiaRect | undefined {
  const r = s && root(s)?.rect;
  return r && n?.rect ? { x: n.rect.x - r.x, y: n.rect.y - r.y, w: n.rect.w, h: n.rect.h } : undefined;
}

/** A control in plain words, for the canvas label and the words of a trust-mode ask. */
/** A mouse click on this control does something by itself (a button, a check box, a link), so it is no way to give it the focus. */
const pressedByClick = (n: UiaNode | undefined): boolean => n !== undefined && (n.controlType === "Button" || n.className === "Button" /* cu45: a dialog's classic Save button is read as a Pane */ || n.patterns.includes("Invoke") || n.patterns.includes("Toggle"));
const plainOf = (n: UiaNode | undefined): string => (!n ? "an unnamed spot" : n.name ? `${n.controlType} "${n.name}"` : n.automationId ? `${n.controlType} ${n.automationId}` : `an unnamed ${n.controlType}`);

export interface DesktopStep {
  kind: "op" | "desktop";
  tier: "UIA";
  at: string;
  agent_id: string;
  app: string;
  op?: string;
  action?: string;
  /** v1.4.0 cu11 (design 6.5): audit fields on desktop steps (hashes and counts only, never typed text). */
  app_id?: string;
  verb?: DesktopActVerb;
  route?: UiaInputRoute | DesktopRoute;
  level?: UiaInputLevel;
  point?: DesktopPoint;
  ref?: string;
  target_type?: string;
  target_name_sha256?: string;
  sensitive_class?: AppActClass;
  approval_ticket_id?: string;
  before_shot_sha256?: string;
  after_shot_sha256?: string;
  chars?: number;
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
  approve?: (req: OpApprovalRequest) => Promise<{ approved: boolean; message?: string; ticket_id?: string; request_id?: string }>;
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

/** The trust-mode gate: a draft stops the act, only a mode that confirms asks. Returns the refusal, or the rule that allowed it. */
async function allow(d: DesktopDeps, info: ActInfo, who: Omit<OpApprovalRequest, "rule" | "mode">): Promise<{ ok: true; rule?: string; approval_ticket_id?: string } | { ok: false; code: "mode_drafted" | "approval_denied"; message: string; rule: string; approval_ticket_id?: string }> {
  const verdict = d.gate?.(info);
  if (!verdict) return { ok: true };
  const { rule, mode } = verdict;
  if (verdict.decision === "draft") return { ok: false, code: "mode_drafted", message: `Drafted, not run (${rule}).`, rule };
  if (verdict.decision !== "confirm") return { ok: true, rule };
  const q: OpApprovalRequest = { ...who, rule, ...(mode ? { mode } : {}) };
  const a = d.approve ? await d.approve(q).catch((e: unknown) => ({ approved: false, message: (e as Error)?.message })) : { approved: false, message: "no approval handler" };
  const ticket = a.ticket_id ?? a.request_id;
  const approval = ticket ? { approval_ticket_id: ticket } : {};
  return a.approved ? { ok: true, rule, ...approval } : { ok: false, code: "approval_denied", message: `The owner did not approve ${who.summary}${a.message ? `: ${a.message}` : ""}`, rule, ...approval };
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
export type DesktopOpCode = UiaRunCode | RefusalCode | "op_not_found" | "op_unavailable" | "mode_drafted" | "approval_denied" | "uia_outcome_unknown";
export type DesktopOpResult =
  | { ok: true; tagged: { trust: "untrusted"; source: "app-op"; op: string; kind: "uia"; data: unknown }; step: DesktopStep }
  | { ok: false; code: DesktopOpCode; message: string; step?: DesktopStep };

/** Does the op change anything on screen (a scratch tab, a value)? Then the trust gate sees it as a change. */
function opChanges(op: UiaOpLike): boolean {
  return planOf(op).steps.some((s) => s.verb === "setvalue" || s.verb === "toggle" || s.creates);
}

/** The class of the first step of the op that presses a sensitive (or unnameable) control, "none" without one. */
function opClass(op: UiaOpLike): AppActClass {
  for (const st of planOf(op).steps) {
    if (!ACTIVATING_VERBS.has(st.verb)) continue; // only the verbs that press a control; a read or a setvalue does not
    const cls = sensitiveAct(st.verb, { ...(st.type ? { controlType: st.type } : {}), ...(st.name ? { name: st.name } : {}), ...(st.id ? { automationId: st.id } : {}) });
    if (cls !== "none") return cls;
  }
  return "none";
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
    const audit: Partial<DesktopStep> = {};
    const fail = async (code: DesktopOpCode, message: string, over: Partial<DesktopStep> = {}): Promise<DesktopOpResult> => {
      const s: DesktopStep = { ...base, ...audit, at: new Date().toISOString(), result: code === "mode_drafted" ? "drafted" : code === "approval_denied" ? "denied" : "failed", code, ms: now() - t0, summary: `UIA ${op.name}: ${code}`, ...over };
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

    const cls = opClass(op);
    audit.sensitive_class = cls;
    // an op is an act on its app's window; with none open there is nothing to check, and the run answers uia_no_window
    const win = matchWindow(await layer.windows(), planOf(op).window)[0];
    if (win) {
      const appId = await resolveAppId(layer, win);
      if (appId) audit.app_id = appId;
      const no = await windowRefusal(layer, win);
      if (no) return fail(no.code, no.message, { rule: "fixed-refusal" });
    }
    const info: ActInfo = { kind: "page_tool", label: `op:${op.name}`, origin: `${DESKTOP_APP_PREFIX}${r.app.slice(DESKTOP_APP_PREFIX.length)}`, irreversible: cls !== "none", irreversible_class: cls, state_changing: opChanges(op) };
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
    if (g.approval_ticket_id) audit.approval_ticket_id = g.approval_ticket_id;
    if (!g.ok) return fail(g.code, g.message, { rule: g.rule });

    const res = await runUiaOp({ layer, ...(this.d.sleep ? { sleep: this.d.sleep } : {}), ...(this.d.now ? { now: this.d.now } : {}), ...(r.signal ? { signal: r.signal } : {}) }, op, args);
    if (!res.ok) return fail(res.code, res.message, { ms: res.ms, healed: res.healed, ...(g.rule ? { rule: g.rule } : {}) });
    const s: DesktopStep = { ...base, ...audit, route: "uia_pattern", level: 4, at: new Date().toISOString(), result: "ok", ms: res.ms, healed: res.healed, result_sha256: sha(JSON.stringify(res.data ?? null)), ...(g.rule ? { rule: g.rule } : {}), summary: `UIA ${op.name}` };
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
  /** cu7, only when asked (`picture: true`): one picture of the window. Absent when the helper cannot take pictures. */
  picture?: DesktopPicture;
  /** cu7, with the picture: every control's box by ref, in picture pixels (the window itself left out). */
  rects?: Record<string, UiaRect>;
}

export interface DesktopActRequest {
  agentId: string;
  window: UiaWindowQuery;
  verb: DesktopActVerb;
  ref?: string;
  locator?: UiaLocator;
  /** setvalue's text. */
  value?: string;
  /** cu7: where a pointer verb lands (or `type` / `key` aims), picture pixels of the window's last picture. */
  point?: DesktopPoint;
  /** cu7: drag's end, picture pixels. */
  to?: DesktopPoint;
  /** cu7: the text `type` sends. */
  text?: string;
  /** cu7: the key `key` presses: "Enter", "ctrl+a", "shift+Tab". */
  key?: string;
  /** cu7: scroll's wheel notches: dy > 0 down, dx > 0 right. */
  dy?: number;
  dx?: number;
  /** cu7: background (default) or foreground (the window in front, the real mouse and keyboard; type and key at a spot click it first). */
  route?: DesktopRoute;
  /** cu7: answer with a fresh picture of the window after the act (only then: pictures cost tokens). */
  captureAfter?: boolean;
  signal?: AbortSignal;
}

export type DesktopActResult =
  | { ok: true; verdict: "delivered"; step: DesktopStep; route?: UiaInputResult["route"]; via?: string; focusChanged?: boolean; focusWarning?: string; picture?: DesktopPicture }
  | { ok: false; verdict: DesktopVerdict; code: string; message: string; step?: DesktopStep };

const SCREENSHOT_REQUIRED = "the window may have changed since your last picture of it (an act ran, or it was resized); take desktop_snapshot again and give the point on the new picture";

export class DesktopDriver {
  private readonly d: DesktopDeps;
  /** The last snapshot per window handle: refs (e1..) in an act call point into it. */
  private readonly last = new Map<string, UiaSnapshot>();
  /** cu7: the last picture per window handle; gone once an act may have changed the window. */
  private readonly pics = new Map<string, PictureMap>();
  /** cu7: the last act per window handle (the canvas overlay, cu9). */
  private readonly acts = new Map<string, DesktopLastAct>();
  /** cu45: dialog handle to the handle of the window that owns it, as last listed. */
  private readonly owners = new Map<string, string>();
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

  /** cu7: the last act on a window (by handle), for the canvas overlay. */
  lastAct(handle: string): DesktopLastAct | undefined {
    const a = this.acts.get(handle);
    return a ? { ...a } : undefined;
  }

  /** cu27 (Hermes's target rule): exactly one window, never the first of several; the model names one by its handle. */
  private async pick(layer: UiaLayer, q: UiaWindowQuery): Promise<UiaWindow> {
    const open = await layer.windows();
    for (const w of open) {
      if (w.owner) this.owners.set(w.handle, w.owner);
      else this.owners.delete(w.handle);
    }
    const found = matchWindow(open, q);
    const wins = found.filter((w) => !this.ownersOf(w.handle).some((o) => found.some((x) => x.handle === o))); // cu45: an app and its own dialog are one match, the app
    if (wins.length > 1) {
      const which = wins.map((w) => `handle ${w.handle} (${w.process || w.className}, pid ${w.pid}${w.owner ? `, a dialog of window ${w.owner}` : ""})`).join(", ");
      throw new UiaError("uia_ambiguous_window", `${wins.length} windows match ${JSON.stringify(q)}; give window {handle} for the one you mean: ${which}. Window titles are hidden. Nothing was done.`);
    }
    const win = wins[0];
    if (!win) throw new UiaError("uia_no_window", `no open window matches ${JSON.stringify(q)}. Open the app first`);
    const el = await layer.isElevated?.(win).catch(() => undefined);
    if (el === true) throw new UiaError("uia_elevated", `${win.process || win.className}: ${ELEVATED_REASON}`);
    return win;
  }

  /** cu45: the windows that own this one, nearest first (none for an app's main window). */
  private ownersOf(handle: string): string[] {
    const up: string[] = [];
    for (let o = this.owners.get(handle); o && !up.includes(o); o = this.owners.get(o)) up.push(o);
    return up;
  }

  /** After an act the refs and the picture of that window no longer hold; cu45: nor do those of its dialogs or of the window that owns it. */
  private moved(win: UiaWindow): void {
    const appOf = (h: string): string => this.ownersOf(h).at(-1) ?? h;
    const app = appOf(win.handle);
    for (const kept of [this.last, this.pics]) for (const h of [...kept.keys()]) if (appOf(h) === app) kept.delete(h);
  }

  /**
   * A picture of the window and how it maps onto the window, kept as the window's current picture. The window's box comes from
   * `snap` (UIA gives screen pixels); a window without one maps 1:1 only when the picture was not scaled down.
   */
  private async picture(layer: UiaLayer, win: UiaWindow, snap: UiaSnapshot): Promise<{ pic: DesktopPicture; map: PictureMap } | undefined> {
    if (!layer.capture) return undefined;
    const shot = await layer.capture(win, { maxW: UIA_SHOT_MAX_W });
    const box = root(snap)?.rect;
    const scale = box && box.w > 0 ? box.w / shot.w : shot.w < UIA_SHOT_MAX_W ? 1 : NaN;
    const map: PictureMap = { w: shot.w, h: shot.h, scale, ...(box ? { winW: box.w, winH: box.h } : {}), sha256: shaBytes(Buffer.from(shot.jpeg, "base64")) };
    this.pics.set(win.handle, map);
    return { pic: { jpeg: shot.jpeg, w: shot.w, h: shot.h }, map };
  }

  /**
   * A UIA tree snapshot with refs (rung 2). Owner content (titles, tabs, status bar) is redacted unless `redact: false`.
   * cu7: `picture: true` adds one picture of the window and the controls' boxes in picture pixels.
   */
  async snapshot(q: UiaWindowQuery, o: { redact?: boolean; maxNodes?: number; picture?: boolean } = {}): Promise<DesktopSnapshotResult> {
    const layer = await this.layer();
    const win = await this.pick(layer, q);
    const snap = await layer.snapshot(win, { maxNodes: o.maxNodes ?? UIA_MAX_NODES });
    if ((await layer.isElevated?.(win).catch(() => undefined)) === undefined && looksElevated(snap)) throw new UiaError("uia_elevated", `${win.process || win.className}: ${ELEVATED_REASON} (the window shows no named controls)`);
    this.last.set(win.handle, snap);
    const out: DesktopSnapshotResult = { text: formatSnapshot(snap, { redact: o.redact !== false }), window: win, nodes: snap.nodes.length, truncated: snap.truncated };
    if (!o.picture) return out;
    const p = await this.picture(layer, win, snap);
    if (!p) return out;
    const rects: Record<string, UiaRect> = {};
    if (Number.isFinite(p.map.scale)) {
      for (const n of snap.nodes) {
        const r = n.depth === 0 || n.offscreen ? undefined : inWindow(snap, n);
        if (!r || r.w <= 0 || r.h <= 0) continue;
        const k = p.map.scale;
        const box = { x: Math.round(r.x / k), y: Math.round(r.y / k), w: Math.max(1, Math.round(r.w / k)), h: Math.max(1, Math.round(r.h / k)) };
        if (box.x >= p.map.w || box.y >= p.map.h || box.x + box.w <= 0 || box.y + box.h <= 0) continue; // not in the picture
        rects[n.ref] = box;
      }
    }
    return { ...out, picture: p.pic, rects };
  }

  /**
   * Acts on one control through a UIA pattern (rung 1: invoke, select, toggle, expand, collapse, focus, setvalue), or (cu7)
   * sends background pointer and key input (click, double_click, right_click, type, key, scroll, drag) at a picture point or a
   * ref. The control is a ref from the last snapshot of that window or a locator. The fixed refusals come first, then the
   * trust-mode gate; a sensitive control or key is not asked about, only recorded with its class (cu40).
   */
  async act(req: DesktopActRequest): Promise<DesktopActResult> {
    const now = this.d.now ?? Date.now;
    const t0 = now();
    const base = { kind: "desktop" as const, tier: "UIA" as const, agent_id: req.agentId, app: `${DESKTOP_APP_PREFIX}${req.window.process ?? req.window.cls ?? req.window.name ?? "window"}`, action: req.verb };
    const audit: Partial<DesktopStep> = {
      verb: req.verb,
      ...(req.route ? { route: req.route } : {}),
      ...(req.ref ? { ref: req.ref } : {}),
      ...(req.verb === "type" && typeof req.text === "string" ? { chars: req.text.length } : {}),
      ...(req.verb === "setvalue" && typeof req.value === "string" ? { chars: req.value.length } : {}),
    };
    const stop = async (code: string, message: string, rule?: string): Promise<DesktopActResult> => {
      const s: DesktopStep = { ...base, ...audit, at: new Date().toISOString(), result: code === "mode_drafted" ? "drafted" : code === "approval_denied" ? "denied" : "failed", code, ms: now() - t0, ...(rule ? { rule } : {}), summary: `UIA ${req.verb}: ${code}` };
      await emit(this.d, s);
      return { ok: false, verdict: verdictOf(code), code, message, step: s };
    };
    let win: UiaWindow | undefined;
    try {
      if (req.route === "foreground" && !isInputVerb(req.verb)) return await stop("uia_not_supported", `route foreground is for the pointer and key verbs (click, type, key ...); ${req.verb} goes through its UIA pattern, use route background`);
      const layer = await this.layer();
      win = await this.pick(layer, req.window);
      if (!req.window.process && !req.window.cls && !req.window.name) base.app = `${DESKTOP_APP_PREFIX}${win.process || win.className}`; // cu27: named by handle only
      const appId = await resolveAppId(layer, win);
      if (appId) audit.app_id = appId;
      const beforeShot = this.pics.get(win.handle)?.sha256;
      if (beforeShot) audit.before_shot_sha256 = beforeShot;
      const no = await windowRefusal(layer, win);
      if (no) return await stop(no.code, no.message, "fixed-refusal");
      if (isInputVerb(req.verb)) return await this.input(layer, win, req, base, audit, stop);
      let snap = this.last.get(win.handle);
      let node = req.ref ? snap?.nodes.find((n) => n.ref === req.ref) : snap && req.locator ? locateIn(snap.nodes, req.locator, false)?.node : undefined;
      if (!node && req.locator) {
        snap = await layer.snapshot(win, { maxNodes: UIA_MAX_NODES });
        this.last.set(win.handle, snap);
        node = locateIn(snap.nodes, req.locator, true)?.node;
      }
      if (!node) return await stop("uia_stale", req.ref ? `ref ${req.ref} is not in the last snapshot of this window; take a new desktop_snapshot` : `control not found: ${describeLocator(req.locator ?? {})}`);
      audit.target_type = node.controlType;
      audit.target_name_sha256 = sha(node.name);
      if (node.password && req.verb === "setvalue") return await stop("uia_not_supported", "a password field is never written by an agent; the owner types it");
      const cls = sensitiveAct(req.verb, node);
      audit.sensitive_class = cls;
      const info: ActInfo = { kind: "page_tool", label: `uia:${req.verb} ${node.controlType} ${node.name || node.automationId}`.slice(0, 120), origin: base.app, irreversible: cls !== "none", irreversible_class: cls, state_changing: true };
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
      if (g.approval_ticket_id) audit.approval_ticket_id = g.approval_ticket_id;
      if (!g.ok) return await stop(g.code, g.message, g.rule);
      await layer.act(win, node.runtimeId, req.verb as UiaActVerb, req.value).catch((e: unknown) => {
        // cu45: a File name box of a Save As or Open window offers no Value pattern; say which way does work
        if (req.verb === "setvalue" && e instanceof UiaError && e.code === "uia_not_supported" && !node.patterns.includes("Value")) throw new UiaError("background_unavailable", `${e.message}, so its text cannot be set directly. Click the box with route foreground, then type the text with route foreground and no ref`);
        throw e;
      });
      return await this.done(layer, win, req, base, audit, t0, g.rule, { label: `${req.verb} on ${plainOf(node)}`, rect: inWindow(snap, node) });
    } catch (e) {
      if (e instanceof UiaError) {
        if (e.code === "uia_outcome_unknown" && win) this.moved(win);
        return await stop(e.code, e.message);
      }
      return await stop("uia_failed", (e as Error)?.message ?? String(e));
    }
  }

  /** After a delivered act: settle, drop the window's refs and picture (it moved on), keep the last act, take the picture if asked. */
  private async done(
    layer: UiaLayer,
    win: UiaWindow,
    req: DesktopActRequest,
    base: Omit<DesktopStep, "at" | "result" | "ms" | "summary">,
    audit: Partial<DesktopStep>,
    t0: number,
    rule: string | undefined,
    where: { label: string; point?: DesktopPoint; rect?: UiaRect | undefined },
    input?: UiaInputResult,
  ): Promise<DesktopActResult> {
    const now = this.d.now ?? Date.now;
    await (this.d.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms))))(350);
    this.moved(win); // the tree moved on: refs of the old snapshot are no longer trusted, and a point needs a new picture
    const at = new Date().toISOString();
    this.acts.set(win.handle, { window: win.handle, verb: req.verb, ...(where.point ? { point: where.point } : {}), ...(where.rect ? { rect: where.rect } : {}), label: where.label, at });
    let picture: DesktopPicture | undefined;
    let afterShotSha: string | undefined;
    if (req.captureAfter) {
      // the picture's map needs the window's box: one more UIA look, not shown (its refs would not match the agent's)
      const p = await this.picture(layer, win, await layer.snapshot(win, { maxNodes: 1, maxDepth: 0 })).catch(() => undefined);
      picture = p?.pic;
      afterShotSha = p?.map.sha256;
    }
    const s: DesktopStep = {
      ...base,
      ...audit,
      route: input ? input.route : "uia_pattern",
      level: input ? input.level : 4,
      ...(where.point ? { point: { x: where.point.x, y: where.point.y } } : {}),
      ...(afterShotSha ? { after_shot_sha256: afterShotSha } : {}),
      at,
      result: "ok",
      ms: now() - t0,
      ...(rule ? { rule } : {}),
      summary: `UIA ${req.verb}${input ? ` (${input.route})` : ""}`,
    } as DesktopStep;
    await emit(this.d, s);
    return { ok: true, verdict: "delivered", step: s, ...(input ? { route: input.route, via: input.via, focusChanged: input.focusChanged, ...(input.focusWarning ? { focusWarning: input.focusWarning } : {}) } : {}), ...(picture ? { picture } : {}) };
  }

  /** cu7: one pointer or key verb, through cu6a's background input or (route foreground) cu6b's system input. */
  private async input(
    layer: UiaLayer,
    win: UiaWindow,
    req: DesktopActRequest,
    base: Omit<DesktopStep, "at" | "result" | "ms" | "summary">,
    audit: Partial<DesktopStep>,
    stop: (code: string, message: string, rule?: string) => Promise<DesktopActResult>,
  ): Promise<DesktopActResult> {
    const t0 = (this.d.now ?? Date.now)();
    const verb = req.verb as DesktopInputVerb;
    const can: Record<DesktopInputVerb, keyof UiaLayer> = { click: "click", double_click: "doubleClick", right_click: "rightClick", type: "typeText", key: "key", scroll: "scroll", drag: "drag" };
    if (typeof layer[can[verb]] !== "function") return stop("uia_not_supported", "this machine's desktop helper cannot send pointer or key input (it needs the newer helper)");

    // Where: a ref of the last snapshot, or a point on the window's current picture (mapped to window pixels).
    let snap: UiaSnapshot | undefined;
    const toWindow = async (p: DesktopPoint): Promise<DesktopPoint | DesktopActResult> => {
      const map = this.pics.get(win.handle);
      if (!map) return stop("screenshot_required", SCREENSHOT_REQUIRED);
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || p.x < 0 || p.y < 0 || p.x >= map.w || p.y >= map.h) return stop("uia_outside_window", `the point ${p.x},${p.y} is outside the picture (${map.w} x ${map.h})`);
      if (!Number.isFinite(map.scale)) return stop("uia_not_supported", "the helper gave no size for this window, so a point on its picture cannot be placed; act on a ref instead");
      // one fresh look (not shown): the control under the point is classified as it is now, and a resized window is caught
      snap ??= await layer.snapshot(win, { maxNodes: UIA_MAX_NODES });
      const box = root(snap)?.rect;
      if (box && map.winW !== undefined && (box.w !== map.winW || box.h !== map.winH)) {
        this.pics.delete(win.handle);
        return stop("screenshot_required", SCREENSHOT_REQUIRED);
      }
      return { x: Math.round(p.x * map.scale), y: Math.round(p.y * map.scale) };
    };
    type Spot = { at: UiaInputTarget; node: UiaNode | undefined; point?: DesktopPoint; rect?: UiaRect };
    const spot = async (p: DesktopPoint | undefined, ref: string | undefined): Promise<Spot | DesktopActResult | undefined> => {
      if (ref) {
        const last = this.last.get(win.handle);
        const n = last?.nodes.find((x) => x.ref === ref);
        if (!n) return stop("uia_stale", `ref ${ref} is not in the last snapshot of this window; take a new desktop_snapshot`);
        return { at: { runtimeId: n.runtimeId }, node: n, rect: inWindow(last, n) };
      }
      if (!p) return undefined;
      const w = await toWindow(p);
      if ("ok" in w) return w;
      const n = nodeAt(snap!, w);
      return { at: w, node: n, point: w, rect: inWindow(snap, n) };
    };
    const isResult = (x: unknown): x is DesktopActResult => typeof x === "object" && x !== null && "ok" in x;

    const from = await spot(req.point, req.ref);
    if (isResult(from)) return from;
    if (from?.point) audit.point = { x: from.point.x, y: from.point.y };
    if (from?.node) {
      audit.target_type = from.node.controlType;
      audit.target_name_sha256 = sha(from.node.name);
    }
    let to: Spot | DesktopActResult | undefined;
    if (verb === "drag") {
      to = await spot(req.to, undefined);
      if (isResult(to)) return to;
    }
    const needsSpot = verb === "click" || verb === "double_click" || verb === "right_click" || verb === "scroll" || verb === "drag";
    if (needsSpot && !from) return stop("uia_not_supported", `${verb} needs a point on the window's picture or a ref`);
    if (verb === "drag" && !to) return stop("uia_not_supported", "drag needs a point to end at (to)");
    if (verb === "type" && !req.text) return stop("uia_not_supported", "type needs the text to send");
    if (verb === "key" && !req.key) return stop("uia_not_supported", "key needs the key to press");
    if ((verb === "type" || verb === "key") && from?.node?.password) return stop("uia_not_supported", "a password field is never written by an agent; the owner types it");
    // System typing goes to the control that has the focus (helper.ts routeFields), so a spot is clicked first. Not a button: that would press it.
    const front = req.route === "foreground";
    const clickFirst = front && (verb === "type" || verb === "key") ? from : undefined;
    if (clickFirst && pressedByClick(clickFirst.node)) return stop("uia_not_supported", `route foreground clicks the spot before it sends ${verb}, and a click there would press it (${plainOf(clickFirst.node)}); nothing was sent. Send click to press it, or ${verb} without a ref or point for the control that has the focus`);

    // The act's class, for the gate and the audit row. A pointer act with no named control under it is submit_unknown_form.
    const named = (v: string, s: Spot | undefined): AppActClass => sensitiveAct(v, s?.node ?? {});
    let cls: AppActClass;
    if (verb === "click" || verb === "double_click") cls = named("invoke", from);
    else if (verb === "right_click" || verb === "scroll") cls = named("focus", from);
    else if (verb === "drag") {
      const start = named("focus", from);
      cls = start !== "none" ? start : named("invoke", to as Spot);
    } else if (verb === "key") cls = sensitiveKey(req.key!, from?.node);
    else cls = /[\r\n]/.test(req.text!) ? sensitiveKey("Enter", from?.node) : from ? named("setvalue", from) : "none"; // a new line submits like Enter
    if (clickFirst && cls === "none") cls = named("invoke", clickFirst);
    audit.sensitive_class = cls;

    const where = from?.point ? ` at ${from.point.x},${from.point.y}` : "";
    const target = verb === "key" ? `the key ${req.key}` : verb === "type" ? `${req.text!.length} characters` : `${plainOf(from?.node)}${where}`;
    const words = verb === "key" ? `press ${target}` : verb === "type" ? `type ${target}${from ? ` into ${plainOf(from.node)}${where}` : ""}` : verb === "drag" ? `drag from ${target} to ${plainOf((to as Spot).node)}` : `${verb.replace("_", " ")} on ${target}`;
    const info: ActInfo = { kind: "page_tool", label: `input:${words}`.slice(0, 120), origin: base.app, irreversible: cls !== "none", irreversible_class: cls, state_changing: true };
    const g = await allow(this.d, info, {
      agent_id: req.agentId,
      app: base.app,
      op: `${verb}`,
      description: words,
      host: base.app,
      origin: base.app,
      arg_names: verb === "type" ? ["text"] : verb === "key" ? ["key"] : [],
      summary: `${words} in ${win.process || win.className} (Windows desktop)`,
    });
    if (g.approval_ticket_id) audit.approval_ticket_id = g.approval_ticket_id;
    if (!g.ok) return stop(g.code, g.message, g.rule);

    const o = { ...(req.signal ? { signal: req.signal } : {}), ...(front ? { route: "foreground" as const, system: true } : {}) };
    const at = from && !clickFirst ? { at: from.at } : {};
    if (clickFirst) {
      await layer.click!(win, clickFirst.at, o);
      this.moved(win); // the click may have changed the window, whatever becomes of the typing
    }
    let r: UiaInputResult;
    if (verb === "click") r = await layer.click!(win, from!.at, o);
    else if (verb === "double_click") r = await layer.doubleClick!(win, from!.at, o);
    else if (verb === "right_click") r = await layer.rightClick!(win, from!.at, o);
    else if (verb === "scroll") r = await layer.scroll!(win, from!.at, { ...(req.dy ? { dy: req.dy } : {}), ...(req.dx ? { dx: req.dx } : {}) }, o);
    else if (verb === "drag") r = await layer.drag!(win, from!.at, (to as Spot).at, o);
    else {
      try {
        r = verb === "type" ? await layer.typeText!(win, req.text!, { ...o, ...at }) : await layer.key!(win, req.key!, { ...o, ...at });
      } catch (e) {
        if (clickFirst && e instanceof UiaError) {
          throw new UiaError(
            e.code,
            e.code === "uia_outcome_unknown"
              ? `the spot was clicked, and the outcome of the ${verb} after it is unknown: ${e.message}`
              : `the spot was clicked, but the ${verb} after it did not go through: ${e.message}`,
          );
        }
        throw e;
      }
    }
    return this.done(layer, win, req, base, audit, t0, g.rule, { label: words, ...(from?.point ? { point: from.point } : {}), rect: from?.rect }, r);
  }
}
