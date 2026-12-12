// Watch me on the desktop (on Windows apps, spike docs/spikes/r75-uia-spike.md section 4 and 8). The owner uses a
// Windows app; the UI Automation helper raises events (Invoke, Value, Selection, Toggle, ExpandCollapse, TextChanged, Focus,
// and a lot of Name changes). This recorder turns them into steps, and synthesizeUiaOp turns steps into a `uia` op for the
// app-driver skill (the op format and its save-time refusals are in @trellis/skills ops.ts, injected here as `validate`).
//
// What the spike found, and what is done about it:
//   * 70 % of the events are Name changes (switching a tab renames every tab and status label): dropped, except the last
//     one on a named result control (Calculator's CalculatorResults), which becomes the op's read;
//   * Value events come once per keystroke: coalesced per control, the last value wins;
//   * a real click and a programmatic Invoke raise the same event, so one recorder serves both;
//   * several events share one millisecond, so order inside a burst is not reliable: arrival order is kept, never sorted;
//   * steps are keyed by AutomationId first; a name is kept only when there is no id, and never for the owner's own content
//     (a TabItem or ListItem name is a file name or a document title);
//   * a password field's value is never kept, not even in memory, and text that looks like a secret is dropped like in the Watch me recorder.
// Slot detection is by value: what the owner typed (or the digits they pressed) is matched against the sample values the
// owner or the agent names ("the number I added"), like the Watch me typed-value matching in the proposal (section 3.3).
// Written for this card: no API-Anything code is used here (its code is about HTTP capture and op JSON, not UIA).

import { secretText } from "./redact.ts";

/** One UIA event as the helper sends it (@trellis/pane desktop UiaEvent, structurally). */
export interface UiaRecEvent {
  t: number;
  kind: "invoke" | "value" | "select" | "toggle" | "expand" | "textchanged" | "focus" | "name";
  controlType: string;
  automationId: string;
  name: string;
  className: string;
  runtimeId?: string;
  value?: string;
  password?: boolean;
}

export type UiaLearnStep =
  | { verb: "invoke" | "toggle" | "expand" | "select"; id?: string; name?: string; type: string; creates?: boolean; at: number }
  | { verb: "setvalue"; id?: string; name?: string; type: string; value?: string; secret?: boolean; chars: number; at: number };

export interface UiaRecording {
  steps: UiaLearnStep[];
  /** The last Name change on a named result control, when there was one. */
  result?: { id: string; type: string; name: string };
  /** The control type of the element the owner's own action opened (a tab, a window), when one was seen. */
  scratch?: string;
  dropped: { name: number; focus: number; textchanged: number; owner_content: number; secrets: number };
}

/** Controls whose names are the owner's own content. */
const OWNER_CONTENT = new Set(["tabitem", "listitem", "dataitem"]);
export const MAX_UIA_STEPS = 60;
/** An Invoke followed by a Select of a new tab or window within this many ms opened it. */
const CREATE_WINDOW_MS = 1500;

/** The control, not the element: a new tab brings a new Document element (new RuntimeId) that is still the same editor. */
const keyOf = (e: UiaRecEvent): string => (e.automationId ? `id|${e.automationId}` : `${e.controlType}|${e.className}|${e.name}`);
/** Value events this soon after a tab or item switch are the app swapping content in, not the owner typing. */
const SWAP_QUIET_MS = 800;

export class UiaRecorder {
  readonly steps: UiaLearnStep[] = [];
  /** Epoch ms of each kept step (parallel to steps); the learn session links captured data to steps by it. */
  readonly times: number[] = [];
  private pending: { key: string; e: UiaRecEvent; chars: number; secret: boolean } | undefined;
  private result: UiaRecording["result"];
  private readonly dropped: UiaRecording["dropped"] = { name: 0, focus: 0, textchanged: 0, owner_content: 0, secrets: 0 };
  /** Names of owner items seen before the recording moved on: a select of a not-yet-seen TabItem right after an invoke is a new one. */
  private readonly seenOwner = new Set<string>();
  private lastInvoke: { index: number; at: number } | undefined;
  /** When the app last swapped content (a select of a tab or item, or a creating Invoke). */
  private lastSwap = -Infinity;
  /** Text the owner typed: a Name change that repeats it (a tab title follows its first line) is not a result. */
  private readonly typed: string[] = [];
  /** The control type of the element the owner's own action opened (a tab, a window), once one was seen. */
  scratchType: string | undefined;

  /** Primes the names of the tabs that were open before recording started, so a restored tab is never taken for a new one. */
  prime(names: Iterable<string>): void {
    for (const n of names) this.seenOwner.add(n);
  }

  feed(e: UiaRecEvent): void {
    switch (e.kind) {
      case "focus":
        this.dropped.focus++;
        return;
      case "textchanged":
        this.dropped.textchanged++;
        return;
      case "name":
        // the one useful Name signal: a named Text control (Calculator's CalculatorResults) after the owner did something.
        // Never the owner's own content (a tab title) and never text the owner just typed (Notepad's tab title follows it).
        if (e.automationId && /^text$/i.test(e.controlType) && this.steps.length > 0 && !this.seenOwner.has(e.name) && !this.typed.some((t) => t !== "" && (e.name.includes(t) || t.includes(e.name)))) this.result = { id: e.automationId, type: e.controlType, name: e.name };
        else this.dropped.name++;
        return;
      case "value":
        this.value(e);
        return;
      case "invoke":
      case "toggle":
      case "expand":
        this.flush();
        this.push({ verb: e.kind, ...this.locator(e), type: e.controlType, at: e.t } as UiaLearnStep);
        if (e.kind === "invoke") {
          this.lastInvoke = { index: this.steps.length - 1, at: e.t };
          this.lastSwap = e.t; // an Invoke may open a tab: the content swap that follows is not typing
        }
        return;
      case "select":
        this.flush();
        this.select(e);
        return;
    }
  }

  /** Locator parts for a step: id first; a name only when there is no id and the control is not the owner's content. */
  private locator(e: UiaRecEvent): { id?: string; name?: string } {
    if (e.automationId) return { id: e.automationId };
    if (e.name && !OWNER_CONTENT.has(e.controlType.toLowerCase())) return { name: e.name.slice(0, 200) };
    return {};
  }

  private select(e: UiaRecEvent): void {
    if (OWNER_CONTENT.has(e.controlType.toLowerCase())) this.lastSwap = e.t;
    const owner = OWNER_CONTENT.has(e.controlType.toLowerCase());
    const li = this.lastInvoke;
    if (owner && li && e.t - li.at <= CREATE_WINDOW_MS && !this.seenOwner.has(e.name)) {
      // the Invoke just before opened this tab / item: that Invoke creates the scratch element
      const prev = this.steps[li.index];
      if (prev && prev.verb === "invoke") prev.creates = true;
      this.scratchType = e.controlType;
      this.seenOwner.add(e.name);
      return;
    }
    if (owner) {
      this.seenOwner.add(e.name);
      this.dropped.owner_content++; // moving between the owner's own tabs or items is not part of an op
      return;
    }
    this.push({ verb: "select", ...this.locator(e), type: e.controlType, at: e.t });
  }

  private value(e: UiaRecEvent): void {
    if (e.t - this.lastSwap < SWAP_QUIET_MS) {
      this.dropped.owner_content++;
      return;
    }
    const k = keyOf(e);
    if (this.pending && this.pending.key !== k) this.flush();
    const secret = e.password === true || e.value === undefined || secretText(e.value);
    if (secret) this.dropped.secrets++;
    // a password's value is never kept, not even until the step is made
    this.pending = { key: k, e: secret ? { ...e, value: undefined } : e, chars: Array.from(e.value ?? "").length, secret };
  }

  private flush(): void {
    const p = this.pending;
    if (!p) return;
    this.pending = undefined;
    const e = p.e;
    if (p.secret) this.push({ verb: "setvalue", ...this.locator(e), type: e.controlType, secret: true, chars: p.chars, at: e.t });
    else this.push({ verb: "setvalue", ...this.locator(e), type: e.controlType, value: e.value ?? "", chars: p.chars, at: e.t });
  }

  private push(step: UiaLearnStep): void {
    if (this.steps.length >= MAX_UIA_STEPS) return;
    this.steps.push(step);
    this.times.push(step.at);
  }

  finish(): UiaRecording {
    this.flush();
    const typedSomething = this.steps.some((x) => x.verb === "setvalue");
    return { steps: this.steps.slice(), ...(this.result && !typedSomething ? { result: this.result } : {}), ...(this.scratchType ? { scratch: this.scratchType } : {}), dropped: { ...this.dropped } };
  }
}

// --- synthesis -----------------------------------------------------------------------------------------------------------

export interface UiaSlotHint {
  /** The argument name ("text", "a"). */
  param: string;
  /** What the owner did with this value while recording ("replayed op 42", 120). */
  sample: string | number;
  description?: string;
}

export interface UiaSynthOptions {
  /** Op name (the file name): lower-case letters, digits, _ and -. */
  name: string;
  description: string;
  /** The window the owner worked in. Matched by class first (a title is the owner's document name). */
  window: { cls?: string; name?: string; process?: string };
  slots?: UiaSlotHint[];
  /** The session this was learned in (provenance). */
  session?: string;
  settle_ms?: number;
}

export interface UiaCandidate {
  ok: true;
  /** The raw op, ready for validateAppOp and the skill proposal. */
  op: Record<string, unknown>;
  /** An example of how to call it, built from the recording. */
  example_args: Record<string, string | number>;
  notes: string[];
}
export type UiaCandidateResult = UiaCandidate | { ok: false; reason: string; code?: string };

const typeOf = (v: string | number): "integer" | "number" | "string" => (typeof v === "number" ? (Number.isInteger(v) ? "integer" : "number") : "string");

interface StepOut {
  verb: string;
  id?: string;
  name?: string;
  type?: string;
  value?: string;
  foreach_char?: string;
  creates?: boolean;
  as?: string;
}

/**
 * Turns a recording into one `uia` op: window, steps keyed by AutomationId, slots found by value (typed text, or a run of
 * digit-button Invokes that spell a sample number), a read of the result control, and for a scratch tab the read-back and
 * the close, so replaying it leaves nothing behind. `validate` is the save-time gate (validateAppOp over the raw op).
 */
export function synthesizeUiaOp(rec: UiaRecording, o: UiaSynthOptions, validate: (raw: unknown) => { ok: true } | { ok: false; code?: string; reason: string }): UiaCandidateResult {
  const notes: string[] = [];
  if (rec.steps.length === 0) return { ok: false, reason: "nothing to save: no clicks or typing were seen in the app" };
  if (rec.steps.some((s) => s.verb === "setvalue" && s.secret)) return { ok: false, reason: "a password or secret was typed in this recording; an op never holds one, so nothing was saved" };

  let steps: StepOut[] = rec.steps.map((s) => {
    const r: StepOut = { verb: s.verb };
    if (s.id) r.id = s.id;
    if (s.name) r.name = s.name;
    if (s.type) r.type = s.type;
    if (s.verb === "setvalue") r.value = s.value ?? "";
    if (s.verb !== "setvalue" && s.creates) r.creates = true;
    return r;
  });
  const params: Record<string, Record<string, unknown>> = {};
  const example: Record<string, string | number> = {};

  for (const h of o.slots ?? []) {
    const sample = String(h.sample);
    if (sample === "") continue;
    let used = false;
    // typed text: the whole value, or a part of it
    steps = steps.map((s) => {
      if (s.verb === "setvalue" && s.value !== undefined && s.value.includes(sample)) {
        used = true;
        return { ...s, value: s.value.split(sample).join(`{{${h.param}}}`) };
      }
      return s;
    });
    // a run of Invokes that spell the sample, one per character (Calculator's num7Button, num5Button...)
    const folded = foldCharRun(steps, sample, h.param);
    if (folded) {
      steps = folded;
      used = true;
    }
    if (used) {
      params[h.param] = { type: typeOf(h.sample), required: true, ...(h.description ? { description: h.description } : {}), example: h.sample };
      example[h.param] = h.sample;
    } else notes.push(`the value of ${h.param} (${sample}) was not seen in the recording, so ${h.param} is not an argument`);
  }

  const scratchType = steps.some((s) => s.creates) ? (rec.scratch ?? "TabItem") : undefined;
  const typed = steps.find((s) => s.verb === "setvalue");
  if (typed && !scratchType) {
    return { ok: false, reason: "the owner typed into a field of an app that was already open with their own content; an op never writes into the owner's own document. Only text typed into a new tab or window the op opens itself is saved" };
  }
  if (scratchType && typed) {
    // read back what was typed, then close the scratch element again
    steps.push({ verb: "readvalue", ...(typed.id ? { id: typed.id } : {}), ...(typed.name ? { name: typed.name } : {}), type: typed.type ?? "Document", as: "value" });
    steps.push({ verb: "close_created" });
  } else if (scratchType) {
    steps.push({ verb: "close_created" });
  }
  if (rec.result) steps.push({ verb: "readname", id: rec.result.id, type: rec.result.type, as: "result" });
  if (!steps.some((s) => s.verb.startsWith("read"))) notes.push("the op has no read step: it only acts. Add what it should read, or use it as a screen path");

  const uia: Record<string, unknown> = { window: { ...o.window }, settle_ms: o.settle_ms ?? 350, steps };
  if (scratchType) uia["scratch"] = { controlType: scratchType };
  const raw: Record<string, unknown> = {
    kind: "uia",
    name: o.name,
    description: o.description,
    readOnly: true,
    auth: "pane-profile",
    params,
    uia,
    checks: [],
    ...(o.session ? { provenance: { learn_session: o.session } } : {}),
    ...(Object.keys(example).length ? { example: { args: example } } : {}),
  };
  const v = validate(raw);
  if (!v.ok) return { ok: false, reason: v.reason, ...(v.code ? { code: v.code } : {}) };
  return { ok: true, op: raw, example_args: example, notes };
}

/** Finds a run of consecutive Invokes that spell `sample` one character each and folds it into one foreach_char step. */
function foldCharRun(steps: StepOut[], sample: string, param: string): StepOut[] | null {
  const chars = Array.from(sample);
  if (chars.length === 0) return null;
  for (let i = 0; i + chars.length <= steps.length; i++) {
    const first = steps[i]!;
    if (first.verb !== "invoke" || !first.id) continue;
    const c0 = chars[0]!;
    const at = first.id.indexOf(c0);
    if (at < 0) continue;
    const template = (id: string) => id.slice(0, at) + "{c}" + id.slice(at + c0.length);
    const tpl = template(first.id);
    let ok = true;
    for (let j = 0; j < chars.length; j++) {
      const s = steps[i + j]!;
      if (s.verb !== "invoke" || !s.id || s.id !== tpl.split("{c}").join(chars[j]!)) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    const folded: StepOut = { verb: "invoke", foreach_char: param, id: tpl, ...(first.type ? { type: first.type } : {}) };
    return [...steps.slice(0, i), folded, ...steps.slice(i + chars.length)];
  }
  return null;
}
