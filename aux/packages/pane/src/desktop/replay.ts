// Replay of a `uia` op (R75-8; format: aux/packages/skills/src/ops.ts, spike docs/spikes/r75-uia-spike.md sections 5 and 8).
// The pacing, the read-back check and the one heal are written here for UI Automation: every step settles (default 350 ms,
// the value the spike proved on Calculator), a read verb can carry an `expect`, and a control that is not found, or goes
// stale, is looked for once more in a fresh snapshot (exact name, then a containing name) before the op is called stale.
//
// Safety rules (spike section 5, "Notepad safety rule"):
//  * steps use UIA patterns only, never mouse or keyboard input (the format refuses anything else);
//  * setvalue and close_created touch only the scratch element the op opened itself (a `creates` step; an element whose
//    RuntimeId was not in the window before the op), and setvalue only into an empty value;
//  * a scratch element still open when the op ends or fails is closed again, so no draft is left in the owner's session;
//  * an elevated app is refused with a plain reason, and a password field is never read.

import { locateIn, describeLocator } from "./locate.ts";
import { looksElevated, matchWindow } from "./snapshot.ts";
import {
  ELEVATED_REASON,
  UIA_DEFAULT_SETTLE_MS,
  UIA_MAX_NODES,
  UiaError,
  type UiaLayer,
  type UiaLocator,
  type UiaNode,
  type UiaReadWhat,
  type UiaSnapshot,
  type UiaWindow,
  type UiaWindowQuery,
} from "./types.ts";

export interface UiaStepLike {
  verb: string;
  id?: string;
  name?: string;
  type?: string;
  cls?: string;
  value?: string;
  foreach_char?: string;
  settle?: number;
  as?: string;
  creates?: boolean;
  expect?: string;
}
export interface UiaParamLike {
  type?: "string" | "number" | "integer" | "boolean";
  required?: boolean;
  default?: string | number | boolean;
  enum?: (string | number)[];
}
/** What replay needs of an op (structurally the `AppOp` of @trellis/skills with kind "uia"). */
export interface UiaOpLike {
  name: string;
  description: string;
  params: Record<string, UiaParamLike>;
  slots?: Record<string, UiaParamLike>;
  uia: {
    path?: { controlType?: string; name?: string; automationId?: string; className?: string }[];
    read?: "Name" | "Value" | "Text";
    window?: UiaWindowQuery;
    steps?: UiaStepLike[];
    settle_ms?: number;
    scratch?: { controlType: string };
  };
}

export type UiaRunCode =
  | "op_bad_args"
  | "uia_no_window"
  | "uia_elevated"
  | "uia_stale"
  | "uia_not_supported"
  | "uia_failed"
  | "uia_timeout"
  | "uia_unavailable"
  | "uia_scratch_failed"
  | "uia_target_not_empty"
  | "op_check_failed"
  | "aborted";

export class UiaRunError extends Error {
  readonly code: UiaRunCode;
  readonly step?: number;
  constructor(code: UiaRunCode, message: string, step?: number) {
    super(message);
    this.name = "UiaRunError";
    this.code = code;
    if (step !== undefined) this.step = step;
  }
}

export interface UiaRunDeps {
  layer: UiaLayer;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  maxNodes?: number;
  signal?: AbortSignal;
}

export type UiaRunResult =
  | { ok: true; data: unknown; steps: number; healed: number; ms: number; window: UiaWindow }
  | { ok: false; code: UiaRunCode; message: string; step?: number; ms: number; healed: number };

export const UIA_READ_CAP = 24_000;

interface Plan {
  window: UiaWindowQuery;
  steps: UiaStepLike[];
  settle: number;
  scratch?: { controlType: string };
}

/** The steps an op runs: the `steps` form as it is, the older `path` + `read` form as one read step. */
export function planOf(op: UiaOpLike): Plan {
  const u = op.uia;
  const settle = u.settle_ms ?? UIA_DEFAULT_SETTLE_MS;
  if (u.steps && u.window) return { window: u.window, steps: u.steps, settle, ...(u.scratch ? { scratch: u.scratch } : {}) };
  const path = u.path ?? [];
  const first = path[0];
  const leaf = path[path.length - 1];
  const window: UiaWindowQuery = {};
  if (first?.name) window.name = first.name;
  if (first?.className) window.cls = first.className;
  const verb = `read${(u.read ?? "Name").toLowerCase()}`;
  const step: UiaStepLike = { verb };
  if (leaf?.automationId) step.id = leaf.automationId;
  if (leaf?.name) step.name = leaf.name;
  if (leaf?.controlType) step.type = leaf.controlType;
  if (leaf?.className) step.cls = leaf.className;
  return { window, steps: [step], settle };
}

/** Checks and fills the arguments against params and slots. */
export function checkArgs(op: Pick<UiaOpLike, "params" | "slots">, args: Record<string, unknown>): Record<string, string | number | boolean> {
  const decl = { ...op.params, ...(op.slots ?? {}) };
  const out: Record<string, string | number | boolean> = {};
  for (const [k, p] of Object.entries(decl)) {
    let v = args[k];
    if (v === undefined || v === null || v === "") v = p.default;
    if (v === undefined) {
      if (p.required) throw new UiaRunError("op_bad_args", `missing argument ${k}`);
      continue;
    }
    if (p.type === "integer" || p.type === "number") {
      const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
      if (!Number.isFinite(n) || (p.type === "integer" && !Number.isInteger(n))) throw new UiaRunError("op_bad_args", `argument ${k} must be ${p.type === "integer" ? "a whole number" : "a number"}`);
      v = n;
    } else if (p.type === "boolean") {
      if (typeof v !== "boolean") throw new UiaRunError("op_bad_args", `argument ${k} must be true or false`);
    } else if (typeof v !== "string" && typeof v !== "number" && typeof v !== "boolean") {
      throw new UiaRunError("op_bad_args", `argument ${k} must be text`);
    }
    if (p.enum && !p.enum.includes(v as string | number)) throw new UiaRunError("op_bad_args", `argument ${k} must be one of ${p.enum.join(", ")}`);
    out[k] = v as string | number | boolean;
  }
  return out;
}

const fill = (s: string | undefined, args: Record<string, string | number | boolean>): string | undefined =>
  s === undefined ? undefined : s.replace(/\{\{\s*([A-Za-z_][\w-]*)\s*\}\}/g, (_m, k: string) => String(args[k] ?? ""));

/** foreach_char expanded, {{slot}} filled. */
export function expandSteps(steps: readonly UiaStepLike[], args: Record<string, string | number | boolean>): UiaStepLike[] {
  const out: UiaStepLike[] = [];
  const one = (st: UiaStepLike, c?: string): UiaStepLike => {
    const sub = (s: string | undefined) => {
      const f = fill(s, args);
      return f === undefined ? undefined : c === undefined ? f : f.split("{c}").join(c);
    };
    const r: UiaStepLike = { verb: st.verb };
    for (const k of ["id", "name", "type", "cls", "value", "expect"] as const) {
      const v = sub(st[k]);
      if (v !== undefined) r[k] = v;
    }
    for (const k of ["settle", "as", "creates"] as const) if (st[k] !== undefined) (r as Record<string, unknown>)[k] = st[k];
    return r;
  };
  for (const st of steps) {
    if (st.foreach_char) for (const c of Array.from(String(args[st.foreach_char] ?? ""))) out.push(one(st, c));
    else out.push(one(st));
  }
  return out;
}

const READ_VERBS: Record<string, UiaReadWhat> = { readname: "Name", readvalue: "Value", readtext: "Text" };
const ACT_VERBS = new Set(["invoke", "toggle", "select", "expand", "collapse", "focus", "setvalue"]);

const defaultSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const loc = (s: UiaStepLike): UiaLocator => ({ ...(s.id ? { id: s.id } : {}), ...(s.name ? { name: s.name } : {}), ...(s.type ? { type: s.type } : {}), ...(s.cls ? { cls: s.cls } : {}) });

function asRunError(e: unknown, step?: number): UiaRunError {
  if (e instanceof UiaRunError) return e;
  if (e instanceof UiaError) return new UiaRunError(e.code, e.message, step);
  return new UiaRunError("uia_failed", (e as Error)?.message ?? String(e), step);
}

/** Runs one uia op on the desktop. Never throws: a failure comes back with a code and a plain message. */
export async function runUiaOp(deps: UiaRunDeps, op: UiaOpLike, rawArgs: Record<string, unknown> = {}): Promise<UiaRunResult> {
  const now = deps.now ?? Date.now;
  const t0 = now();
  let healed = 0;
  let stepNo: number | undefined;
  try {
    const args = checkArgs(op, rawArgs);
    const plan = planOf(op);
    const steps = expandSteps(plan.steps, args);
    const data = await run(deps, plan, steps, (n) => (healed += n), (i) => (stepNo = i));
    return { ok: true, data: data.value, steps: steps.length, healed, ms: now() - t0, window: data.window };
  } catch (e) {
    const err = asRunError(e, stepNo);
    return { ok: false, code: err.code, message: err.message, ...(err.step !== undefined ? { step: err.step } : {}), ms: now() - t0, healed };
  }
}

async function run(
  deps: UiaRunDeps,
  plan: Plan,
  steps: UiaStepLike[],
  addHealed: (n: number) => void,
  setStep: (i: number) => void,
): Promise<{ value: unknown; window: UiaWindow }> {
  const { layer } = deps;
  const sleep = deps.sleep ?? defaultSleep;
  const maxNodes = deps.maxNodes ?? UIA_MAX_NODES;
  const wait = async (ms: number) => {
    if (deps.signal?.aborted) throw new UiaRunError("aborted", "stopped by the caller");
    if (ms > 0) await sleep(ms);
  };

  const wins = matchWindow(await layer.windows(), plan.window);
  const win = wins[0];
  if (!win) throw new UiaRunError("uia_no_window", `the window (${Object.entries(plan.window).map(([k, v]) => `${k}: ${v}`).join(", ")}) is not open on this desktop. Open the app first`);
  const appName = win.process || win.className || "the app";
  const elevated = await layer.isElevated?.(win).catch(() => undefined);
  if (elevated === true) throw new UiaRunError("uia_elevated", `${appName}: ${ELEVATED_REASON}`);

  let snap: UiaSnapshot = await layer.snapshot(win, { maxNodes });
  if (elevated === undefined && looksElevated(snap)) throw new UiaRunError("uia_elevated", `${appName}: ${ELEVATED_REASON} (the window shows no named controls)`);
  const before = new Set(snap.nodes.map((n) => n.runtimeId));
  const resnap = async (): Promise<UiaSnapshot> => (snap = await layer.snapshot(win, { maxNodes }));

  let scratch: UiaNode | undefined;
  const reads: { key: string; value: string }[] = [];
  try {
    for (let i = 0; i < steps.length; i++) {
      const st = steps[i]!;
      setStep(i);
      const settle = st.settle ?? plan.settle;
      if (st.verb === "wait") {
        await wait(st.settle ?? plan.settle);
        continue;
      }
      if (st.verb === "close_created") {
        if (!scratch) throw new UiaRunError("uia_scratch_failed", "close_created has nothing to close: this op has not opened anything of its own", i);
        await layer.closeCreated(win, scratch.runtimeId).catch((e) => {
          throw asRunError(e, i);
        });
        scratch = undefined;
        await wait(settle);
        resnap().catch(() => undefined);
        continue;
      }
      const want = loc(st);
      let hit = locateIn(snap.nodes, want, false);
      if (!hit) {
        await resnap();
        hit = locateIn(snap.nodes, want, true);
        if (hit) addHealed(1);
      }
      if (!hit) throw new UiaRunError("uia_stale", `control not found: ${describeLocator(want)}. The app changed since this op was learned; use the desktop snapshot and act on it`, i);

      /** Runs `fn` on the node; a stale element is looked for once more in a fresh snapshot, by name. */
      const withHeal = async <T,>(fn: (n: UiaNode) => Promise<T>, node: UiaNode): Promise<T> => {
        try {
          return await fn(node);
        } catch (e) {
          if (!(e instanceof UiaError) || e.code !== "uia_stale") throw asRunError(e, i);
          await resnap();
          const again = locateIn(snap.nodes, want, true);
          if (!again) throw new UiaRunError("uia_stale", `control gone: ${describeLocator(want)}`, i);
          addHealed(1);
          try {
            return await fn(again.node);
          } catch (e2) {
            throw asRunError(e2, i);
          }
        }
      };

      const read = READ_VERBS[st.verb];
      if (read) {
        if (hit.node.password) throw new UiaRunError("uia_not_supported", "a password field is never read", i);
        const value = await withHeal(async (n) => (await layer.read(win, n.runtimeId, read)).slice(0, UIA_READ_CAP), hit.node);
        if (st.expect !== undefined && !value.includes(st.expect)) throw new UiaRunError("op_check_failed", `read-back check failed: expected "${st.expect}" in ${describeLocator(want)}, got "${value.slice(0, 80)}"`, i);
        reads.push({ key: st.as ?? `r${i}`, value });
        await wait(settle);
        continue;
      }
      if (!ACT_VERBS.has(st.verb)) throw new UiaRunError("uia_failed", `unknown step verb ${st.verb}`, i);

      if (st.verb === "setvalue") {
        if (!scratch) throw new UiaRunError("uia_scratch_failed", "setvalue refused: this op has not opened a scratch element of its own, and it never writes into the owner's document", i);
        if (hit.node.password) throw new UiaRunError("uia_not_supported", "a password field is never written", i);
        const current = await layer.read(win, hit.node.runtimeId, "Value");
        if (current !== "") throw new UiaRunError("uia_target_not_empty", "setvalue refused: the target already holds text, and an op never overwrites it", i);
      }
      await withHeal((n) => layer.act(win, n.runtimeId, st.verb as Parameters<UiaLayer["act"]>[2], st.value), hit.node);
      await wait(settle);

      if (st.creates) {
        await resnap();
        const kind = (plan.scratch?.controlType ?? "").toLowerCase();
        const fresh = snap.nodes.filter((n) => !before.has(n.runtimeId) && n.controlType.toLowerCase() === kind);
        if (fresh.length !== 1) throw new UiaRunError("uia_scratch_failed", `expected exactly one new ${plan.scratch?.controlType ?? "element"} after opening it, found ${fresh.length}; nothing was written`, i);
        if (fresh[0]!.selected === false) throw new UiaRunError("uia_scratch_failed", `the new ${fresh[0]!.controlType} is not the selected one; nothing was written`, i);
        scratch = fresh[0];
      }

    }
  } finally {
    // never leave a scratch tab behind in the owner's session
    if (scratch) await layer.closeCreated(win, scratch.runtimeId).catch(() => undefined);
  }
  const value = reads.length === 0 ? { done: true, steps: steps.length } : reads.length === 1 ? reads[0]!.value : Object.fromEntries(reads.map((r) => [r.key, r.value]));
  return { value, window: win };
}
