// R76 (v0.11.2) JEV fast decisions (card jevcore; docs/fast-decisions.md). Owner's words (CHANGELOG R76): "once there
// is already a skill in doing some tasks, JEV model can help to select and execute it without much delay".
//
// JEV (TypeSafe "jev-latest", an outside cloud service) answers typed questions only: a choice among options with
// probabilities and a confidence, or the probability of yes. It never writes text. This module:
//   - sends only skill/op names, their one-line descriptions and the owner's words after the privacy gate
//     (fast_privacy.ts): a sensitive string means no call at all; images are never sent;
//   - goes out through the core egress exactly like lane.ts (makeCoreFetch(socket, "jev", "model") with the
//     placeholder key; the core puts the real key in), so agents and aux keep no direct network;
//   - replaces a DECISION, never an approval: the caller still runs the same tool, principal, trust mode and approvals;
//   - on any doubt, error or timeout answers {fallback: reason} and the caller takes today's big-model path.
// It never throws. One `fast_decision` audit event per decision (ids, numbers and a hash; never the text sent).
import { atomicWriteJsonSync } from "@trellis/aux-sdk";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { classify } from "@earendil-works/pi-ai/api/typesafe-system-one";
import { OPENCODE_CLASSIFIER_MODELS } from "@earendil-works/pi-ai/providers/opencode.models";
import { OPENROUTER_CLASSIFIER_MODELS } from "@earendil-works/pi-ai/providers/openrouter.models";
import { TYPESAFE_CLASSIFIER_MODELS } from "@earendil-works/pi-ai/providers/typesafe.models";
import { gateStrings } from "./fast_privacy.ts";
import { PLACEHOLDER_API_KEY } from "./fetch.ts";

export type FastUse = "route" | "monitor" | "slot";
export type FastMode = "off" | "shadow" | "on";
export type FastProvider = "typesafe" | "openrouter" | "zen";

export interface FastSettings {
  mode: FastMode;
  /** "reduced": a later card may let JEV read reduced page text; "off" (default) means names and owner's words only. */
  readings: "off" | "reduced";
  provider: FastProvider;
  daily_cap_usd: number;
}

export const DEFAULT_FAST_SETTINGS: Readonly<FastSettings> = Object.freeze({
  mode: "off",
  readings: "off",
  provider: "typesafe",
  daily_cap_usd: 0.5,
});

/** The settings file name inside the aux state dir. */
export const FAST_SETTINGS_FILE = "fast.json";
export const FAST_TODAY_FILE = "fast_today.json";
/** Settings are re-read at most this often. */
export const FAST_SETTINGS_TTL_MS = 5000;
/** US$ per million input tokens (the measured JEV price). */
export const FAST_USD_PER_MTOK = 0.042;
/** The top-two probability gap a pick must have. */
export const FAST_MIN_MARGIN = 0.15;
export const FAST_DEFAULT_FLOOR = 0.85;
/** Confidence floor per jev major.minor (read through floorFor). A version that is not listed is not trusted: the call falls back. */
export const FAST_FLOORS: Readonly<Record<string, number>> = Object.freeze({
  "jev-latest": 0.85,
  "jev-1.13": 0.85,
  "jev-1.14": 0.85,
});
const SERVED_JEV = /^jev-(\d+)\.(\d+)(?:\.\d+)?(?:-free)?$/;

/**
 * v1.1.0 J1: the floor for a SERVED model id. api.typesafe.ai reports "jev-1.14.0" (patch part), Zen "jev-1.13-free",
 * the catalog "typesafe/..." or "~typesafe/...": drop the provider prefix, then look up "jev-<major>.<minor>".
 * Ported from Hermes plugins/hermes-jev/jevkit/policy.py version_of()/drifted(): versions compare on the parts both
 * name, so jev-1.13-free matches jev-1.13.0. A major.minor that is not listed answers undefined (caller falls back).
 */
export function floorFor(model: string | undefined): number | undefined {
  if (typeof model !== "string") return undefined;
  const name = model.replace(/^~?typesafe\//, "");
  if (Object.hasOwn(FAST_FLOORS, name)) return FAST_FLOORS[name];
  const v = SERVED_JEV.exec(name);
  if (!v) return undefined;
  const key = `jev-${Number(v[1])}.${Number(v[2])}`;
  return Object.hasOwn(FAST_FLOORS, key) ? FAST_FLOORS[key] : undefined;
}
const TIMEOUT_MS: Record<FastUse, number> = { route: 1500, slot: 1500, monitor: 3000 };
/** The vendored client builds <base>/systemone; this host is never dialled, egressPath keeps only the path. */
const EGRESS_BASE = "https://jev.trellis.invalid/";

type FastModel = Parameters<typeof classify>[0];

function pickModel(provider: FastProvider): FastModel {
  const m: unknown =
    provider === "openrouter"
      ? (OPENROUTER_CLASSIFIER_MODELS as Record<string, unknown>)["~typesafe/jev-latest"]
      : provider === "zen"
        ? (OPENCODE_CLASSIFIER_MODELS as Record<string, unknown>)["jev-1.13"]
        : (TYPESAFE_CLASSIFIER_MODELS as Record<string, unknown>)["jev-latest"];
  return { ...(m as object), baseUrl: EGRESS_BASE } as FastModel;
}

// ---------------------------------------------------------------------------------------------------- settings

function parseSettings(raw: unknown): FastSettings {
  const d = DEFAULT_FAST_SETTINGS;
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const cap = o["daily_cap_usd"];
  return {
    mode: o["mode"] === "off" || o["mode"] === "shadow" || o["mode"] === "on" ? o["mode"] : d.mode,
    readings: o["readings"] === "off" || o["readings"] === "reduced" ? o["readings"] : d.readings,
    provider: o["provider"] === "typesafe" || o["provider"] === "openrouter" || o["provider"] === "zen" ? o["provider"] : d.provider,
    daily_cap_usd: typeof cap === "number" && Number.isFinite(cap) && cap > 0 ? cap : d.daily_cap_usd,
  };
}

export interface FastSettingsReaderOptions {
  /** Full path of fast.json (<aux state dir>/fast.json). */
  file: string;
  now?: () => number;
}

/** Reads fast.json, at most once every 5 s. A missing or broken file means the defaults (mode off). */
export function createFastSettingsReader(o: FastSettingsReaderOptions): { get(): FastSettings } {
  const now = o.now ?? Date.now;
  let last = Number.NEGATIVE_INFINITY;
  let cached: FastSettings = { ...DEFAULT_FAST_SETTINGS };
  return {
    get() {
      const t = now();
      if (t - last < FAST_SETTINGS_TTL_MS) return { ...cached };
      last = t;
      try {
        cached = parseSettings(JSON.parse(readFileSync(o.file, "utf8")));
      } catch {
        cached = { ...DEFAULT_FAST_SETTINGS };
      }
      return { ...cached };
    },
  };
}

// ------------------------------------------------------------------------------------------------ today numbers

export interface FastToday {
  /** Local date, YYYY-MM-DD. */
  day: string;
  /** Answers that passed every check (outcome acted or shadow). */
  decisions: number;
  /** Calls to JEV made today. */
  calls: number;
  /** Decisions that took the big-model path instead (any reason except mode off). */
  fellBack: number;
  /** Average round trip of the calls made, ms. */
  avgMs: number;
  costUsd: number;
}

interface TodayRaw {
  day: string;
  decisions: number;
  calls: number;
  fellBack: number;
  totalMs: number;
  costUsd: number;
}

function dayKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function viewToday(t: TodayRaw): FastToday {
  return { day: t.day, decisions: t.decisions, calls: t.calls, fellBack: t.fellBack, avgMs: t.calls ? Math.round(t.totalMs / t.calls) : 0, costUsd: t.costUsd };
}

/** Reads the today counters file for jevui/jevact (a missing, broken or yesterday's file reads as zeros). */
export function readFastToday(file: string, now: () => number = Date.now): FastToday {
  const day = dayKey(now());
  try {
    const j = JSON.parse(readFileSync(file, "utf8")) as Partial<TodayRaw>;
    if (j.day === day) {
      const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);
      return viewToday({ day, decisions: n(j.decisions), calls: n(j.calls), fellBack: n(j.fellBack), totalMs: n(j.totalMs), costUsd: n(j.costUsd) });
    }
  } catch {
    /* zeros */
  }
  return viewToday({ day, decisions: 0, calls: 0, fellBack: 0, totalMs: 0, costUsd: 0 });
}

// ------------------------------------------------------------------------------------------------------ decider

export interface FastOption {
  /** A skill or op id (what the router would run). Letters, digits and _ . : / ~ + - only. */
  id: string;
  /** One line about it. */
  description: string;
}

export interface FastIds {
  mission_id?: string;
  task_id?: string;
  job_id?: string;
}

export interface FastChooseInput {
  use: FastUse;
  /** What JEV may see besides the options: the owner's words, names. Never page text, tool output or secrets. */
  state: Record<string, unknown>;
  options: readonly FastOption[];
  question: string;
  ids?: FastIds;
}

export interface FastYesNoInput {
  use: FastUse;
  state: Record<string, unknown>;
  question: string;
  ids?: FastIds;
}

export interface FastChoice {
  pick: string;
  confidence: number;
  margin: number;
  model: string;
  ms: number;
  /** "shadow": watch only, the caller must not act on it. */
  mode: "shadow" | "on";
}
export interface FastYesNo {
  p: number;
  model: string;
  ms: number;
  mode: "shadow" | "on";
}
export interface FastFallback {
  fallback: string;
}

export interface FastDeciderDeps {
  /** makeCoreFetch(coreSocket, "jev", "model"). */
  fetch: typeof fetch;
  /** The current settings (use createFastSettingsReader(...).get). */
  settings: () => FastSettings;
  /** Writes one audit event. A core that refuses the kind is probed once, then skipped quietly. */
  append: (kind: string, payload: Record<string, unknown>) => unknown | Promise<unknown>;
  now?: () => number;
  /** Where the today counters are kept so the cap survives a restart and the UI can read them. Optional. */
  todayFile?: string;
}

export interface FastDecider {
  choose(input: FastChooseInput): Promise<FastChoice | FastFallback>;
  yesno(input: FastYesNoInput): Promise<FastYesNo | FastFallback>;
  today(): FastToday;
}

const OPTION_ID = /^[A-Za-z0-9_.:/~+-]{1,128}$/;
const MAX_OPTIONS = 255;
const NONE = "none";

interface CallInfo {
  ms: number;
  tokens: number;
  costUsd: number;
  model: string;
  called: boolean;
}

type Raw = { ok: true; answers: Record<string, any>; info: CallInfo } | { ok: false; reason: string; info: CallInfo };

function mapStrings(v: unknown, f: (s: string) => string): unknown {
  if (typeof v === "string") return f(v);
  if (Array.isArray(v)) return v.map((x) => mapStrings(x, f));
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) out[f(k)] = mapStrings(x, f);
    return out;
  }
  return v;
}

function collectStrings(v: unknown, out: string[]): void {
  if (typeof v === "string") out.push(v);
  else if (Array.isArray(v)) for (const x of v) collectStrings(x, out);
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) (out.push(k), collectStrings(x, out));
}

function isoStateHash(state: unknown): string {
  return createHash("sha256").update(JSON.stringify(state)).digest("hex");
}

export function createFastDecider(deps: FastDeciderDeps): FastDecider {
  const now = deps.now ?? Date.now;
  const unknownKinds = new Set<string>();
  let today: TodayRaw = loadToday();

  function loadToday(): TodayRaw {
    const v = deps.todayFile ? readFastToday(deps.todayFile, now) : undefined;
    const day = dayKey(now());
    return v && v.day === day ? { day, decisions: v.decisions, calls: v.calls, fellBack: v.fellBack, totalMs: v.avgMs * v.calls, costUsd: v.costUsd } : { day, decisions: 0, calls: 0, fellBack: 0, totalMs: 0, costUsd: 0 };
  }

  function rollDay(): void {
    if (today.day !== dayKey(now())) today = { day: dayKey(now()), decisions: 0, calls: 0, fellBack: 0, totalMs: 0, costUsd: 0 };
  }

  function saveToday(): void {
    if (!deps.todayFile) return;
    try {
      atomicWriteJsonSync(deps.todayFile, today);
    } catch {
      /* the counters are a convenience; the in-memory numbers still hold */
    }
  }

  async function audit(payload: Record<string, unknown>): Promise<void> {
    if (unknownKinds.has("fast_decision")) return;
    try {
      await deps.append("fast_decision", payload);
    } catch (err) {
      const code = String((err as { code?: unknown })?.code ?? "");
      if ((code === "E_BAD_REQUEST" || code === "E_INVALID" || code === "E_VALIDATION") && /kind/i.test(String((err as Error)?.message ?? ""))) {
        unknownKinds.add("fast_decision");
      }
    }
  }

  /** Writes the counters and the audit event for one finished decision. */
  async function finish(
    mode: FastMode,
    use: FastUse,
    ids: FastIds | undefined,
    stateHash: string,
    info: CallInfo,
    r: { decided: string; confidence: number; margin: number; floor: number; fallback?: string },
  ): Promise<void> {
    rollDay();
    const answered = r.fallback === undefined;
    if (answered) today.decisions++;
    else today.fellBack++;
    if (info.called) {
      today.calls++;
      today.totalMs += info.ms;
      today.costUsd += info.costUsd;
    }
    saveToday();
    await audit({
      use,
      decided: r.decided,
      confidence: r.confidence,
      margin: r.margin,
      floor: r.floor,
      jev_model: info.model,
      latency_ms: info.ms,
      input_tokens: info.tokens,
      cost_usd: info.costUsd,
      outcome: !answered ? "fell_back" : mode === "shadow" ? "shadow" : "acted",
      ...(r.fallback !== undefined ? { fallback_reason: r.fallback } : {}),
      state_sha256: stateHash,
      ...(ids?.mission_id ? { mission_id: ids.mission_id } : {}),
      ...(ids?.task_id ? { task_id: ids.task_id } : {}),
      ...(ids?.job_id ? { job_id: ids.job_id } : {}),
    });
  }

  /** One System One round trip with the use's timeout. Never throws. */
  async function ask(settings: FastSettings, use: FastUse, state: Record<string, unknown>, questions: Record<string, unknown>, chars: number): Promise<Raw> {
    const model = pickModel(settings.provider);
    const started = now();
    const ac = new AbortController();
    let timedOut = false;
    let seenModel: string | undefined;
    let status = 0;
    const wrapped = (async (input: string | URL | Request, init?: RequestInit) => {
      const res = await deps.fetch(input, init);
      status = res.status;
      try {
        const j = (await res.clone().json()) as { model?: unknown };
        if (typeof j?.model === "string") seenModel = j.model;
      } catch {
        /* not json: classify reports it */
      }
      return res;
    }) as typeof fetch;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => {
        timedOut = true;
        ac.abort();
        resolve("timeout");
      }, TIMEOUT_MS[use]);
    });
    const info = (usageTokens?: number): CallInfo => {
      const tokens = usageTokens ?? Math.ceil(chars / 4);
      return { ms: Math.max(0, now() - started), tokens, costUsd: (tokens * FAST_USD_PER_MTOK) / 1e6, model: seenModel ?? model.id, called: true };
    };
    try {
      const call = classify(model, { state: state as never, questions: questions as never }, { apiKey: PLACEHOLDER_API_KEY, fetch: wrapped as never, maxRetries: 0, signal: ac.signal, timeoutMs: TIMEOUT_MS[use] });
      call.catch(() => {});
      const res = await Promise.race([call, timeout]);
      if (res === "timeout" || timedOut) return { ok: false, reason: "timeout", info: info() };
      const usage = res.usage?.input;
      if (res.stopReason !== "stop") {
        const reason = status >= 200 && status < 300 ? "malformed" : status === 429 ? "rate_limited" : status >= 500 ? "server_error" : status === 401 || status === 403 ? "no_key" : /timed? ?out/i.test(res.errorMessage ?? "") ? "timeout" : "error";
        return { ok: false, reason, info: info(status ? usage : undefined) };
      }
      return { ok: true, answers: res.answers as Record<string, any>, info: info(usage) };
    } catch {
      return { ok: false, reason: timedOut ? "timeout" : "error", info: info() };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** The common front half: mode, privacy gate, cap. Returns the cleaned state or a fallback. */
  async function front(
    use: FastUse,
    ids: FastIds | undefined,
    texts: string[],
    state: Record<string, unknown>,
  ): Promise<{ fallback: string; settings?: FastSettings } | { settings: FastSettings; clean: Record<string, unknown>; hash: string; floorModel: string }> {
    const settings = deps.settings();
    if (settings.mode === "off") return { fallback: "off" };
    const all = [...texts];
    collectStrings(state, all);
    const clean = mapStrings(state, (s) => gateStrings([s]).texts?.[0] ?? "[masked]") as Record<string, unknown>;
    const hash = isoStateHash(clean);
    const idle: CallInfo = { ms: 0, tokens: 0, costUsd: 0, model: pickModel(settings.provider).id, called: false };
    if (!gateStrings(all).ok) {
      await finish(settings.mode, use, ids, hash, idle, { decided: NONE, confidence: 0, margin: 0, floor: FAST_DEFAULT_FLOOR, fallback: "sensitive" });
      return { fallback: "sensitive" };
    }
    rollDay();
    if (today.costUsd >= settings.daily_cap_usd) {
      await finish(settings.mode, use, ids, hash, idle, { decided: NONE, confidence: 0, margin: 0, floor: FAST_DEFAULT_FLOOR, fallback: "cap" });
      return { fallback: "cap" };
    }
    return { settings, clean, hash, floorModel: idle.model };
  }

  async function chooseInner(q: FastChooseInput): Promise<FastChoice | FastFallback> {
    const mode0 = deps.settings().mode;
    if (mode0 === "off") return { fallback: "off" };
    const ids = new Set<string>();
    const opts = q.options;
    if (!Array.isArray(opts) || opts.length < 1 || opts.length > MAX_OPTIONS - 1 || typeof q.question !== "string" || !q.question.trim()) return { fallback: "bad_request" };
    for (const o of opts) {
      if (!o || typeof o.id !== "string" || !OPTION_ID.test(o.id) || o.id === NONE || ids.has(o.id) || typeof o.description !== "string") return { fallback: "bad_request" };
      ids.add(o.id);
    }
    const f = await front(q.use, q.ids, [q.question, ...opts.map((o) => o.id), ...opts.map((o) => o.description)], q.state ?? {});
    if ("fallback" in f) return { fallback: f.fallback };
    const { settings, clean, hash } = f;
    const gated = gateStrings([q.question, ...opts.map((o) => o.description)]);
    const [question, ...descs] = gated.ok ? gated.texts : [];
    if (opts.some((o) => gateStrings([o.id]).texts?.[0] !== o.id)) {
      await finish(settings.mode, q.use, q.ids, hash, { ms: 0, tokens: 0, costUsd: 0, model: f.floorModel, called: false }, { decided: NONE, confidence: 0, margin: 0, floor: FAST_DEFAULT_FLOOR, fallback: "sensitive" });
      return { fallback: "sensitive" };
    }
    const criteria: Record<string, string> = {};
    opts.forEach((o, i) => (criteria[o.id] = descs[i] ?? ""));
    criteria[NONE] = "None of the above fits; leave it to the full agent.";
    const questions = { pick: { type: "choice", instructions: question, criteria } };
    const chars = JSON.stringify(clean).length + JSON.stringify(questions).length;
    const raw = await ask(settings, q.use, clean, questions, chars);
    const fail = async (reason: string, info: CallInfo, d: { confidence?: number; margin?: number; floor?: number } = {}): Promise<FastFallback> => {
      await finish(settings.mode, q.use, q.ids, hash, info, { decided: NONE, confidence: d.confidence ?? 0, margin: d.margin ?? 0, floor: d.floor ?? FAST_DEFAULT_FLOOR, fallback: reason });
      return { fallback: reason };
    };
    if (!raw.ok) return fail(raw.reason, raw.info);
    const a = raw.answers["pick"];
    const probs = a?.probabilities;
    const keys = probs && typeof probs === "object" ? Object.keys(probs) : [];
    const known = new Set([...ids, NONE]);
    if (!a || a.type !== "choice" || typeof a.choice !== "string" || keys.length !== known.size || !keys.every((k) => known.has(k)) || !known.has(a.choice)) return fail("malformed", raw.info);
    const sorted = Object.values(probs as Record<string, number>).sort((x, y) => y - x);
    if (!sorted.every((n) => typeof n === "number" && Number.isFinite(n)) || (probs as Record<string, number>)[a.choice]! < sorted[0]! - 1e-9) return fail("malformed", raw.info);
    const confidence = a.confidence as number;
    const margin = sorted[0]! - (sorted[1] ?? 0);
    const floor = floorFor(raw.info.model);
    if (floor === undefined) return fail("unknown_model", raw.info, { confidence, margin });
    if (a.choice === NONE) return fail("none", raw.info, { confidence, margin, floor });
    if (confidence < floor) return fail("low_confidence", raw.info, { confidence, margin, floor });
    if (margin < FAST_MIN_MARGIN) return fail("small_margin", raw.info, { confidence, margin, floor });
    await finish(settings.mode, q.use, q.ids, hash, raw.info, { decided: a.choice, confidence, margin, floor });
    return { pick: a.choice, confidence, margin, model: raw.info.model, ms: raw.info.ms, mode: settings.mode === "shadow" ? "shadow" : "on" };
  }

  async function yesnoInner(q: FastYesNoInput): Promise<FastYesNo | FastFallback> {
    if (deps.settings().mode === "off") return { fallback: "off" };
    if (typeof q.question !== "string" || !q.question.trim()) return { fallback: "bad_request" };
    const f = await front(q.use, q.ids, [q.question], q.state ?? {});
    if ("fallback" in f) return { fallback: f.fallback };
    const { settings, clean, hash } = f;
    const question = gateStrings([q.question]).texts?.[0] ?? "";
    const questions = { yes: { type: "bool", instructions: question, criteria: { true: "Yes.", false: "No." } } };
    const raw = await ask(settings, q.use, clean, questions, JSON.stringify(clean).length + JSON.stringify(questions).length);
    if (!raw.ok) {
      await finish(settings.mode, q.use, q.ids, hash, raw.info, { decided: "rule", confidence: 0, margin: 0, floor: FAST_DEFAULT_FLOOR, fallback: raw.reason });
      return { fallback: raw.reason };
    }
    const a = raw.answers["yes"];
    const p = a?.type === "bool" ? a.probability : undefined;
    if (typeof p !== "number" || !Number.isFinite(p) || p < 0 || p > 1) {
      await finish(settings.mode, q.use, q.ids, hash, raw.info, { decided: "rule", confidence: 0, margin: 0, floor: FAST_DEFAULT_FLOOR, fallback: "malformed" });
      return { fallback: "malformed" };
    }
    await finish(settings.mode, q.use, q.ids, hash, raw.info, { decided: "rule", confidence: Math.max(p, 1 - p), margin: Math.abs(2 * p - 1), floor: floorFor(raw.info.model) ?? FAST_DEFAULT_FLOOR });
    return { p, model: raw.info.model, ms: raw.info.ms, mode: settings.mode === "shadow" ? "shadow" : "on" };
  }

  return {
    async choose(input) {
      try {
        return await chooseInner(input);
      } catch {
        return { fallback: "error" };
      }
    },
    async yesno(input) {
      try {
        return await yesnoInner(input);
      } catch {
        return { fallback: "error" };
      }
    },
    today() {
      rollDay();
      return viewToday(today);
    },
  };
}
