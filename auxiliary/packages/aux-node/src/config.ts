// Aux configuration reader and atomic writer for models.toml and agents/<agent>.toml.
// Specification references:
// - docs/spec/05-design.md section 8 (Config files: agents/<agent>.toml)
// - schema/v1/aux-api.json (transport.aux_config, model.list, model.set, bus.hello.result.profile)
// - docs/v1.5.0/ax13-linux-folders.md 5.1, 5.2, 5.9 (the settings folder and auxiliary.toml, or their old names)

import { atomicWriteFileSync } from "@trellis/aux-sdk";
import { resolveMaxOutput, resolveWindow, upgradeLegacyMaxOutput, upgradeLegacyWindow } from "../../agent-runtime/src/model_table.ts";
import fs from "node:fs";
import path from "node:path";

import { CoreError } from "@trellis/aux-sdk";
import { findExistingModelDir } from "@trellis/memory";
import { loadMcpServers } from "./mcp_home.ts";
import { parseTomlSubset, stripInlineComment } from "./toml_subset.ts";

export { parseTomlSubset } from "./toml_subset.ts";

export const DEFAULT_LINUX_AUX_CONFIG = "/etc/trellis/auxiliary";
const OLD_LINUX_AUX_CONFIG = "/etc/trellis/aux";
const AUX_TOML = "auxiliary.toml";
const OLD_AUX_TOML = "aux.toml";
export const AGENT_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export interface ModelCost {
  input?: number;
  output?: number;
  cache_read?: number;
  cache_write?: number;
}

export interface ModelSpec {
  id: string;
  provider: string;
  api: string;
  egress_profile: string;
  base_url?: string;
  context_window: number;
  max_output: number;
  cost: ModelCost;
  capabilities: string[];
  reasoning_effort?: string;
}

export interface AgentCaps {
  turns?: number;
  tool_calls?: number;
  input_tokens?: number;
  wall_s?: number;
}

export interface AgentProfile {
  persona: string;
  role: string;
  model: string;
  fallback: string[];
  toolsets: string[];
  caps: AgentCaps;
}

export interface AgentConfigEntry {
  agent: string;
  profile: AgentProfile;
}

/** What a test gives in place of this machine: the system, its variables, and what is on disk. */
export interface DefaultDirOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  exists?: (p: string) => boolean;
  holdsFile?: (dir: string) => boolean;
}

/** Whether `dir` holds a file, at any depth. A missing folder holds none, and neither does one with only empty folders. */
export function holdsFile(dir: string): boolean {
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    return entries.some((e) => !e.isDirectory()) || entries.some((e) => holdsFile(path.join(dir, e.name)));
  } catch {
    return false;
  }
}

/** transport.aux_config: the argument, env TRELLIS_AUX_CONFIG, else the new folder when it holds a file, else the old one when it exists, else the new one. */
export function resolveAuxConfigDir(override?: string, o: DefaultDirOptions = {}): string {
  const fromArg = override?.trim();
  if (fromArg) return fromArg;

  const env = o.env ?? process.env;
  const fromEnv = env.TRELLIS_AUX_CONFIG?.trim();
  if (fromEnv) return fromEnv;
  const programData = env.ProgramData?.trim() || "C:\\ProgramData";
  const [now, old] =
    (o.platform ?? process.platform) === "win32"
      ? [path.join(programData, "Trellis", "auxconf"), path.join(programData, "Trellis", "config", "aux")]
      : [DEFAULT_LINUX_AUX_CONFIG, OLD_LINUX_AUX_CONFIG];
  return !(o.holdsFile ?? holdsFile)(now) && (o.exists ?? fs.existsSync)(old) ? old : now;
}

export function validateAgentName(agent: string): void {
  if (typeof agent !== "string" || !AGENT_NAME_RE.test(agent)) {
    throw new CoreError({
      code: "E_BAD_REQUEST",
      message: `invalid agent name ${JSON.stringify(agent)}`,
    });
  }
}

function asString(v: unknown, fallback = ""): string {
  return typeof v === "string" ? v : fallback;
}

function asNumber(v: unknown, fallback = 0): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function asOptionalNumber(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function asStringArray(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.filter((item): item is string => typeof item === "string");
}

/**
 * A model's window and max output by the lookup order explicit models.toml value > built-in table > safe
 * default (the live /v1/models value is written into models.toml by Welcome, so it arrives here as the explicit one).
 * A hand-typed old preset (128000 / 200000, Claude output 4096) for a model the table knows is bigger counts as an old
 * preset and is upgraded; `ensureOverlordAgentProfiles` writes that to disk with a note in the audit file.
 */
export function modelLimits(
  id: string,
  window: number,
  maxOutput: number,
  opts?: { pinned?: boolean; live?: { context_window?: number; max_output?: number } },
): { context_window: number; max_output: number } {
  const w = window > 0
    ? (upgradeLegacyWindow(id, window, { pinned: opts?.pinned, live: opts?.live?.context_window }) ?? window)
    : resolveWindow({ id, live: opts?.live?.context_window });
  const o = maxOutput > 0
    ? (upgradeLegacyMaxOutput(id, maxOutput, { pinned: opts?.pinned, live: opts?.live?.max_output }) ?? maxOutput)
    : resolveMaxOutput({ id, live: opts?.live?.max_output });
  return { context_window: w, max_output: o };
}

export function loadModelsCatalog(configDir: string): ModelSpec[] {
  const modelsPath = path.join(configDir, "models.toml");
  let raw: string;
  try {
    raw = fs.readFileSync(modelsPath, "utf8");
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return [];
    }
    throw err;
  }

  const parsed = parseTomlSubset(raw);
  const modelSection = parsed.model;
  if (!modelSection || typeof modelSection !== "object" || Array.isArray(modelSection)) {
    return [];
  }

  const models: ModelSpec[] = [];
  for (const [id, entry] of Object.entries(modelSection as Record<string, unknown>)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const obj = entry as Record<string, unknown>;
    const nestedCost =
      obj.cost && typeof obj.cost === "object" && !Array.isArray(obj.cost)
        ? (obj.cost as Record<string, unknown>)
        : undefined;
    const cost: ModelCost = {};
    const costInput = asOptionalNumber(obj.cost_input ?? nestedCost?.input);
    const costOutput = asOptionalNumber(obj.cost_output ?? nestedCost?.output);
    const costCacheRead = asOptionalNumber(obj.cost_cache_read ?? nestedCost?.cache_read);
    const costCacheWrite = asOptionalNumber(obj.cost_cache_write ?? nestedCost?.cache_write);
    if (costInput !== undefined) cost.input = costInput;
    if (costOutput !== undefined) cost.output = costOutput;
    if (costCacheRead !== undefined) cost.cache_read = costCacheRead;
    if (costCacheWrite !== undefined) cost.cache_write = costCacheWrite;
    const spec: ModelSpec = {
      id,
      provider: asString(obj.provider),
      api: asString(obj.api),
      egress_profile: asString(obj.egress_profile),
      ...modelLimits(id, asNumber(obj.context_window, 0), asNumber(obj.max_output, 0), { pinned: obj.pinned === true }),
      cost,
      capabilities: asStringArray(obj.capabilities),
    };
    if (typeof obj.base_url === "string" && obj.base_url.length > 0) {
      spec.base_url = obj.base_url;
    }
    if (typeof obj.reasoning_effort === "string") spec.reasoning_effort = obj.reasoning_effort;
    models.push(spec);
  }
  return models;
}

function parseProfileObject(parsed: Record<string, unknown>): AgentProfile {
  const rawCaps =
    parsed.caps && typeof parsed.caps === "object" && !Array.isArray(parsed.caps)
      ? (parsed.caps as Record<string, unknown>)
      : {};
  const caps: AgentCaps = {};
  if (typeof rawCaps.turns === "number") caps.turns = rawCaps.turns;
  if (typeof rawCaps.tool_calls === "number") caps.tool_calls = rawCaps.tool_calls;
  if (typeof rawCaps.input_tokens === "number") caps.input_tokens = rawCaps.input_tokens;
  if (typeof rawCaps.wall_s === "number") caps.wall_s = rawCaps.wall_s;

  return {
    persona: asString(parsed.persona),
    role: asString(parsed.role),
    model: asString(parsed.model),
    fallback: asStringArray(parsed.fallback),
    toolsets: asStringArray(parsed.toolsets),
    caps,
  };
}

export function loadAgentProfile(configDir: string, agent: string): AgentProfile | null {
  validateAgentName(agent);
  const filePath = path.join(configDir, "agents", `${agent}.toml`);
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw err;
  }
  return parseProfileObject(parseTomlSubset(raw));
}

export function listAgentProfiles(configDir: string): AgentConfigEntry[] {
  const agentsDir = path.join(configDir, "agents");
  let entries: string[];
  try {
    entries = fs.readdirSync(agentsDir);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return [];
    }
    throw err;
  }

  const out: AgentConfigEntry[] = [];
  for (const name of entries.sort()) {
    if (!name.endsWith(".toml")) continue;
    const agent = name.slice(0, -5);
    if (!AGENT_NAME_RE.test(agent)) continue;
    const profile = loadAgentProfile(configDir, agent);
    if (profile) {
      out.push({ agent, profile });
    }
  }
  return out;
}

const TOP_LEVEL_MODEL_LINE_RE =
  /^([ \t]*model[ \t]*=[ \t]*)(?:"(?:\\.|[^"\\])*"|'[^']*')([ \t]*(?:#.*)?)$/;

/**
 * Atomically rewrites only the top-level `model = "..."` line of `agents/<agent>.toml`
 * via temp-file write + rename, preserving all other lines, comments, and line endings byte-for-byte.
 */
export function rewriteAgentModel(configDir: string, agent: string, model: string): void {
  validateAgentName(agent);
  if (typeof model !== "string" || model.trim().length === 0) {
    throw new CoreError({
      code: "E_BAD_REQUEST",
      message: "model must be a non-empty string",
    });
  }

  const agentsDir = path.join(configDir, "agents");
  const filePath = path.join(agentsDir, `${agent}.toml`);
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      throw new CoreError({
        code: "E_NOT_FOUND",
        message: `agent profile ${agent} not found`,
      });
    }
    throw err;
  }

  // Split preserving exact line endings (\r\n vs \n).
  const tokens = raw.match(/[^\r\n]*(?:\r\n|\n|$)/g) ?? [];
  let inTable = false;
  let replaced = false;
  let firstTableIdx = -1;
  let defaultEol = raw.includes("\r\n") ? "\r\n" : "\n";

  const outTokens: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok === "") continue;

    let content = tok;
    let eol = "";
    if (tok.endsWith("\r\n")) {
      content = tok.slice(0, -2);
      eol = "\r\n";
    } else if (tok.endsWith("\n")) {
      content = tok.slice(0, -1);
      eol = "\n";
    }

    const stripped = stripInlineComment(content).trim();
    if (stripped.startsWith("[")) {
      if (firstTableIdx === -1) {
        firstTableIdx = outTokens.length;
      }
      inTable = true;
    } else if (!inTable && !replaced) {
      const m = TOP_LEVEL_MODEL_LINE_RE.exec(content);
      if (m) {
        outTokens.push(`${m[1]}${JSON.stringify(model)}${m[2]}${eol}`);
        replaced = true;
        continue;
      }
    }
    outTokens.push(tok);
  }

  if (!replaced) {
    const inserted = `model = ${JSON.stringify(model)}${defaultEol}`;
    if (firstTableIdx !== -1) {
      outTokens.splice(firstTableIdx, 0, inserted);
    } else {
      if (outTokens.length > 0 && !outTokens[outTokens.length - 1].endsWith("\n")) {
        outTokens[outTokens.length - 1] += defaultEol;
      }
      outTokens.push(inserted);
    }
  }

  const nextContent = outTokens.join("");
  try {
    atomicWriteFileSync(filePath, nextContent, { mode: 0o644 }); // R162: retried rename on Windows EPERM, temp never left
  } catch (err: unknown) {
    throw err;
  }
}

// --- auxiliary.toml [memory] / [lanes.<name>], context.toml, agent skills[] / [notes] ---
// Specification references:
// - docs/spec/05-design.md section 8 (auxiliary.toml lanes.<name>.model, context.toml defaults, agents/<agent>.toml skills[])
// - schema/v1/aux-api.json transport.aux_state.memory_config and bus bus.hello result.profile
// - docs/spec/01-prd.md E06-S07 (background model lanes), E02-S01 (note budgets), E08 (context)

/** "minilm" = the real MiniLM model (meaning-based search), "hash" = test-only feature hashing, "off" = keyword only. */
export type EmbedderMode = "hash" | "minilm" | "off";
export const LANE_NAMES = ["compaction", "curation", "search"] as const;
export type LaneName = (typeof LANE_NAMES)[number];

export interface LaneConfig {
  /** Empty when auxiliary.toml does not name a model; the bus profile fills in the agent model. */
  model: string;
  fallback: string[];
  /** True when auxiliary.toml gave a fallback list for this lane. */
  fallbackSet: boolean;
}

export interface AuxConfig {
  memory: { embedder: EmbedderMode };
  lanes: Record<LaneName, LaneConfig>;
}

export interface ContextConfig {
  budget_ratio: number;
  budget_cap: number;
  tail_floor: number;
  retrieval: { k: number; max_tokens: number };
  tool_result_blob_tokens: number;
  handover: { daily: string };
}

export const DEFAULT_CONTEXT: ContextConfig = Object.freeze({
  budget_ratio: 0.7,
  budget_cap: 1_000_000_000,
  tail_floor: 20000,
  retrieval: Object.freeze({ k: 5, max_tokens: 3000 }),
  tool_result_blob_tokens: 8000,
  handover: Object.freeze({ daily: "03:00" }),
}) as ContextConfig;

// x3 (was 2200 / 1375). A stored value that is exactly the old default is raised to the new one on load.
export const DEFAULT_NOTES = Object.freeze({ memory_chars: 6600, user_chars: 4125 });
const OLD_NOTES = Object.freeze({ memory_chars: 2200, user_chars: 1375 });

function raiseOldNotes(v: number, key: "memory_chars" | "user_chars"): number {
  return v === OLD_NOTES[key] ? DEFAULT_NOTES[key] : v;
}

export interface BusProfile extends AgentProfile {
  skills: string[];
  notes: { memory_chars: number; user_chars: number };
  context: Omit<ContextConfig, "handover">;
  lanes: Record<LaneName, { model: string; fallback: string[] }>;
  /** [learning] in agents/<agent>.toml, present only when the file has it. Absent = the runtime defaults (review and curator on). */
  learning?: { review: boolean; min_tool_calls: number; curator: boolean };
}

const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

function readTomlFile(filePath: string, readFile?: (p: string) => string): Record<string, unknown> | null {
  let raw: string;
  try {
    raw = readFile ? readFile(filePath) : fs.readFileSync(filePath, "utf8");
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
  return parseTomlSubset(raw);
}

function table(v: unknown): Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function configError(file: string, message: string): CoreError {
  return new CoreError({ code: "E_BAD_REQUEST", message: `${file}: ${message}` });
}

function positive(file: string, key: string, v: unknown, fallback: number, opts: { int?: boolean; max?: number } = {}): number {
  if (v === undefined) return fallback;
  if (typeof v !== "number" || !Number.isFinite(v) || v <= 0 || (opts.int === true && !Number.isInteger(v))) {
    throw configError(file, `${key} must be a positive ${opts.int === true ? "integer" : "number"}`);
  }
  if (opts.max !== undefined && v > opts.max) throw configError(file, `${key} must be at most ${opts.max}`);
  return v;
}

export interface AuxConfigDeps {
  /** Whether the MiniLM model files are present (default: memory's findExistingModelDir). */
  modelPresent?: () => boolean;
  /** Optional file reader (tests: counting reader). */
  readFile?: (filePath: string) => string;
}

/** One typed view of every section in auxiliary.toml, read and decoded once at node start. */
export interface AuxToml {
  memory: { embedder: EmbedderMode };
  lanes: Record<LaneName, LaneConfig>;
  notify: NotifyConfig;
  changes: ChangesConfig;
  trust: TrustConfig;
  tail: TailConfig;
  background: { settle_s?: number; cpu_pct?: number };
  fleet: { agent?: string };
  mission: { enabled?: boolean; apps: string[] };
  minion_pages: {
    enabled: boolean;
    port: number;
    tailnet: boolean;
    page_url?: unknown;
  };
  skills: { share: boolean };
}

/** `http(s)://host[:port]` of a URL, or null. */
export function originOfHttpUrl(u: string): string | null {
  try {
    const url = new URL(u);
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin : null;
  } catch {
    return null;
  }
}

function decodeAuxMemoryAndLanes(parsed: Record<string, unknown>, file: string, deps: AuxConfigDeps): AuxConfig {
  const mem = table(parsed.memory);
  let embedder: EmbedderMode;
  if (mem.embedder !== undefined) {
    if (mem.embedder !== "hash" && mem.embedder !== "minilm" && mem.embedder !== "off") {
      throw configError(file, `memory.embedder must be "minilm", "hash" or "off", got ${JSON.stringify(mem.embedder)}`);
    }
    embedder = mem.embedder;
  } else {
    let present = false;
    try {
      present = deps.modelPresent ? deps.modelPresent() : findExistingModelDir() !== null;
    } catch {
      present = false;
    }
    embedder = present ? "minilm" : "hash";
  }
  const lanesRaw = table(parsed.lanes);
  const lanes = {} as Record<LaneName, LaneConfig>;
  for (const name of LANE_NAMES) {
    const l = table(lanesRaw[name]);
    if (l.model !== undefined && typeof l.model !== "string") throw configError(file, `lanes.${name}.model must be a string`);
    if (l.fallback !== undefined && !Array.isArray(l.fallback)) {
      throw configError(file, `lanes.${name}.fallback must be an array of strings`);
    }
    lanes[name] = {
      model: typeof l.model === "string" ? l.model.trim() : "",
      fallback: asStringArray(l.fallback),
      fallbackSet: l.fallback !== undefined,
    };
  }
  return { memory: { embedder }, lanes };
}

/**
 * auxiliary.toml: [memory] embedder ("minilm", "hash", "off") and [lanes.compaction|curation|search] model, fallback[].
 * Without an `embedder` key the default is "minilm" when its model file is present, else "hash".
 * A "minilm" that cannot load at start falls back to "hash" with a logged warning (memory.ts / selectEmbedder).
 */
export function loadAuxConfig(configDir: string, deps: AuxConfigDeps = {}): AuxConfig {
  const { memory, lanes } = loadAuxToml(configDir, deps);
  return { memory, lanes };
}

/** context.toml with design section 8 defaults for every absent key. */
export function loadContextConfig(configDir: string): ContextConfig {
  const f = "context.toml";
  const parsed = readTomlFile(path.join(configDir, f)) ?? {};
  const retrieval = table(parsed.retrieval);
  const handover = table(parsed.handover);
  const ratio = positive(f, "budget_ratio", parsed.budget_ratio, DEFAULT_CONTEXT.budget_ratio, { max: 1 });
  let daily = DEFAULT_CONTEXT.handover.daily;
  if (handover.daily !== undefined) {
    if (typeof handover.daily !== "string" || !HHMM_RE.test(handover.daily)) {
      throw configError(f, `handover.daily must be "HH:MM" (24 h local time), got ${JSON.stringify(handover.daily)}`);
    }
    daily = handover.daily;
  }
  return {
    budget_ratio: ratio,
    budget_cap: positive(f, "budget_cap", parsed.budget_cap, DEFAULT_CONTEXT.budget_cap, { int: true }),
    tail_floor: positive(f, "tail_floor", parsed.tail_floor, DEFAULT_CONTEXT.tail_floor, { int: true }),
    retrieval: {
      k: positive(f, "retrieval.k", retrieval.k, DEFAULT_CONTEXT.retrieval.k, { int: true }),
      max_tokens: positive(f, "retrieval.max_tokens", retrieval.max_tokens, DEFAULT_CONTEXT.retrieval.max_tokens, { int: true }),
    },
    tool_result_blob_tokens: positive(
      f,
      "tool_result_blob_tokens",
      parsed.tool_result_blob_tokens,
      DEFAULT_CONTEXT.tool_result_blob_tokens,
      { int: true },
    ),
    handover: { daily },
  };
}

/**
 * The bus.hello profile: agents/<agent>.toml (existing fields unchanged) plus skills[], notes, context (from
 * context.toml) and lanes (from auxiliary.toml; a lane without a model uses the agent model and, unless the lane names
 * its own fallback list, the agent fallback list).
 */
export function loadBusProfile(configDir: string, agent: string): BusProfile | null {
  const base = loadAgentProfile(configDir, agent);
  if (base === null) return null;
  const parsed = readTomlFile(path.join(configDir, "agents", `${agent}.toml`)) ?? {};
  const f = `agents/${agent}.toml`;
  if (parsed.skills !== undefined && !Array.isArray(parsed.skills)) throw configError(f, "skills must be an array of strings");
  const notes = table(parsed.notes);
  const ctx = loadContextConfig(configDir);
  const aux = loadAuxConfig(configDir);
  const lanes = {} as BusProfile["lanes"];
  for (const name of LANE_NAMES) {
    const l = aux.lanes[name];
    if (l.model !== "") {
      lanes[name] = { model: l.model, fallback: [...l.fallback] };
    } else {
      lanes[name] = { model: base.model, fallback: l.fallbackSet ? [...l.fallback] : [...base.fallback] };
    }
  }
  const { handover: _handover, ...context } = ctx;
  const mcp = loadMcpServers(configDir); // R24 C1: <config>/mcp.toml; problems are logged once at node start (prepareMcpHome)
  const learning = table(parsed.learning);
  for (const k of ["review", "curator"] as const) {
    if (learning[k] !== undefined && typeof learning[k] !== "boolean") throw configError(f, `learning.${k} must be true or false`);
  }
  return {
    ...base,
    ...(parsed.learning !== undefined
      ? {
          learning: {
            review: learning.review !== false,
            min_tool_calls: positive(f, "learning.min_tool_calls", learning.min_tool_calls, 3, { int: true }),
            curator: learning.curator !== false,
          },
        }
      : {}),
    ...(mcp.servers.length ? { mcp_servers: mcp.servers } : {}),
    skills: asStringArray(parsed.skills),
    notes: {
      memory_chars: raiseOldNotes(positive(f, "notes.memory_chars", notes.memory_chars, DEFAULT_NOTES.memory_chars, { int: true }), "memory_chars"),
      user_chars: raiseOldNotes(positive(f, "notes.user_chars", notes.user_chars, DEFAULT_NOTES.user_chars, { int: true }), "user_chars"),
    },
    context: { ...context, retrieval: { ...context.retrieval } },
    lanes,
  };
}

/** One `[[notify.rules]]` entry (spec 011 tasks.md 'Node config'). */
export interface NotifyRule {
  kind?: "approval" | "alert" | "change" | "stopped";
  severity_min?: "low" | "medium" | "high";
  channel: "dashboard" | "telegram" | "none";
}

export interface NotifyConfig {
  link_base: string;
  quiet_start: string;
  quiet_end: string;
  tz: string;
  rules: NotifyRule[];
  telegram: { token_file: string; chat_id: string };
}

export interface ChangesConfig {
  opt_out: string[];
}

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const posNum = (v: unknown, d: number): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : d);

/** `[backup] schedule`: empty is the daily 03:00 default, "off" (any case) or `false` turns the schedule off (bk1b). */
function backupSchedule(v: unknown): string {
  if (v === false) return "off";
  const s = str(v);
  return s.toLowerCase() === "off" ? "off" : s || "daily 03:00";
}

function decodeNotify(parsed: Record<string, unknown>): NotifyConfig {
  const n = table(parsed.notify);
  const tg = table(n.telegram);
  const rules = (Array.isArray(n.rules) ? n.rules : [])
    .map(table)
    .filter((r) => typeof r.channel === "string")
    .map((r) => ({ ...(typeof r.kind === "string" ? { kind: r.kind } : {}), ...(typeof r.severity_min === "string" ? { severity_min: r.severity_min } : {}), channel: r.channel })) as NotifyRule[];
  return { link_base: str(n.link_base), quiet_start: str(n.quiet_start), quiet_end: str(n.quiet_end), tz: str(n.tz), rules, telegram: { token_file: str(tg.token_file), chat_id: str(tg.chat_id) } };
}

/** `[notify]` of auxiliary.toml; every key optional, defaults off (no rules, no telegram). */
export const loadNotifyConfig = (configDir: string | undefined): NotifyConfig => loadAuxToml(configDir).notify;

/** `[changes]` of auxiliary.toml: opt_out lists skill names this node never adopts from fleet memory. */
export const loadChangesConfig = (configDir: string | undefined): ChangesConfig => loadAuxToml(configDir).changes;

/** `[mission]` trust settings of auxiliary.toml (spec 012): default_mode and default_sops. */
export interface TrustConfig {
  default_mode: "advisor" | "operator" | "supervisor";
  default_sops: string[];
}

export const loadTrustConfig = (configDir: string | undefined): TrustConfig => loadAuxToml(configDir).trust;

/** `[backup]`, `[updates]` and `[telemetry]` of auxiliary.toml (spec 013 tasks.md 'Node config'). */
export interface TailConfig {
  backup: { target: string; schedule: string; keep: number };
  updates: { dir: string; drain_s: number };
  telemetry: { otlp_endpoint: string; keep_h: number };
}

export const loadTailConfig = (configDir: string | undefined): TailConfig => loadAuxToml(configDir).tail;

/** The settings file in `configDir`: auxiliary.toml, else the old aux.toml. `file` is the one that was read, for error texts. */
function readAuxToml(configDir: string, readFile?: (p: string) => string): { file: string; parsed: Record<string, unknown> } {
  for (const file of [AUX_TOML, OLD_AUX_TOML]) {
    const parsed = readTomlFile(path.join(configDir, file), readFile);
    if (parsed) return { file, parsed };
  }
  return { file: AUX_TOML, parsed: {} };
}

/** Reads and decodes every section of auxiliary.toml once, returning defaults for any absent key or missing file. */
export function loadAuxToml(configDir: string | undefined, deps: AuxConfigDeps = {}): AuxToml {
  const { file, parsed } = configDir ? readAuxToml(configDir, deps.readFile) : { file: AUX_TOML, parsed: {} };
  const { memory, lanes } = decodeAuxMemoryAndLanes(parsed, file, deps);
  const m = table(parsed.mission);
  const mode = str(m.default_mode);
  const b = table(parsed.backup);
  const u = table(parsed.updates);
  const t = table(parsed.telemetry);
  const bg = table(parsed.background);
  const f = table(parsed.fleet);
  const mp = table(parsed.minion_pages);
  return {
    memory,
    lanes,
    notify: decodeNotify(parsed),
    changes: { opt_out: asStringArray(table(parsed.changes).opt_out) },
    trust: { default_mode: mode === "advisor" || mode === "supervisor" ? mode : "operator", default_sops: asStringArray(m.default_sops) },
    tail: {
      backup: { target: str(b.target), schedule: backupSchedule(b.schedule), keep: posNum(b.keep, 7) },
      updates: { dir: str(u.dir), drain_s: posNum(u.drain_s, 600) },
      telemetry: { otlp_endpoint: str(t.otlp_endpoint), keep_h: posNum(t.keep_h, 24) },
    },
    background: {
      ...(typeof bg.settle_s === "number" && Number.isFinite(bg.settle_s) && bg.settle_s >= 0 ? { settle_s: bg.settle_s } : {}),
      ...(typeof bg.cpu_pct === "number" && Number.isFinite(bg.cpu_pct) && bg.cpu_pct > 0 && bg.cpu_pct <= 100 ? { cpu_pct: bg.cpu_pct } : {}),
    },
    fleet: typeof f.agent === "string" && f.agent !== "" ? { agent: f.agent } : {},
    mission: {
      ...(typeof m.enabled === "boolean" ? { enabled: m.enabled } : {}),
      apps: Array.isArray(m.apps) ? m.apps.flatMap((a) => (typeof a === "string" ? (originOfHttpUrl(a) ?? []) : [])) : [],
    },
    minion_pages: {
      enabled: typeof mp.enabled === "boolean" ? mp.enabled : true,
      port: typeof mp.port === "number" && Number.isInteger(mp.port) && mp.port >= 0 && mp.port <= 65535 ? mp.port : 4480,
      tailnet: mp.tailnet !== false && mp.tailnet_serve !== false && mp.tailscale_serve !== false,
      ...(mp.page_url !== undefined ? { page_url: mp.page_url } : {}),
    },
    skills: { share: table(parsed.skills).share !== false },
  };
}

/** Reads auxiliary.toml when configDir is set, returning null if absent or unparseable. */
export function tryLoadAuxToml(configDir: string | undefined): AuxToml | null {
  if (!configDir) return null;
  try {
    return loadAuxToml(configDir);
  } catch {
    return null;
  }
}
