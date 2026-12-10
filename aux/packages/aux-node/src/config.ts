// Aux configuration reader and atomic writer for models.toml and agents/<agent>.toml.
// Specification references:
// - docs/spec/05-design.md section 8 (Config files: agents/<agent>.toml)
// - schema/v1/aux-api.json (transport.aux_config, model.list, model.set, bus.hello.result.profile)

import { atomicWriteFileSync } from "@trellis/aux-sdk";
import { resolveMaxOutput, resolveWindow, upgradeLegacyMaxOutput, upgradeLegacyWindow } from "../../agent-runtime/src/model_table.ts";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { CoreError } from "@trellis/aux-sdk";
import { findExistingModelDir } from "@trellis/memory";
import { loadMcpServers } from "./mcp_home.ts";

export const DEFAULT_LINUX_AUX_CONFIG = "/etc/trellis/aux";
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

export function resolveAuxConfigDir(override?: string): string {
  const fromArg = override?.trim();
  if (fromArg) return fromArg;

  const fromEnv = process.env.TRELLIS_AUX_CONFIG?.trim();
  if (fromEnv) return fromEnv;

  if (process.platform === "win32") {
    const programData = process.env.ProgramData?.trim() || "C:\\ProgramData";
    return path.join(programData, "Trellis", "config", "aux");
  }
  return DEFAULT_LINUX_AUX_CONFIG;
}

export function validateAgentName(agent: string): void {
  if (typeof agent !== "string" || !AGENT_NAME_RE.test(agent)) {
    throw new CoreError({
      code: "E_BAD_REQUEST",
      message: `invalid agent name ${JSON.stringify(agent)}`,
    });
  }
}

type TomlValue = string | number | boolean | string[];

function stripInlineComment(raw: string): string {
  let inBasic = false;
  let inLiteral = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inBasic) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inBasic = false;
      }
      continue;
    }
    if (inLiteral) {
      if (ch === "'") {
        inLiteral = false;
      }
      continue;
    }
    if (ch === '"') {
      inBasic = true;
    } else if (ch === "'") {
      inLiteral = true;
    } else if (ch === "#") {
      return raw.slice(0, i);
    }
  }
  return raw;
}

function unescapeBasicString(body: string): string {
  let out = "";
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch !== "\\") {
      out += ch;
      continue;
    }
    i++;
    if (i >= body.length) {
      throw new Error("unterminated escape sequence in TOML string");
    }
    const esc = body[i];
    switch (esc) {
      case '"':
        out += '"';
        break;
      case "\\":
        out += "\\";
        break;
      case "n":
        out += "\n";
        break;
      case "r":
        out += "\r";
        break;
      case "t":
        out += "\t";
        break;
      case "b":
        out += "\b";
        break;
      case "f":
        out += "\f";
        break;
      case "u": {
        const hex = body.slice(i + 1, i + 5);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
          throw new Error(`invalid \\u escape: ${hex}`);
        }
        out += String.fromCharCode(parseInt(hex, 16));
        i += 4;
        break;
      }
      case "U": {
        const hex = body.slice(i + 1, i + 9);
        if (!/^[0-9a-fA-F]{8}$/.test(hex)) {
          throw new Error(`invalid \\U escape: ${hex}`);
        }
        out += String.fromCodePoint(parseInt(hex, 16));
        i += 8;
        break;
      }
      case "\n":
      case "\r":
        while (i + 1 < body.length && (body[i + 1] === " " || body[i + 1] === "\t" || body[i + 1] === "\r" || body[i + 1] === "\n")) {
          i++;
        }
        break;
      default:
        throw new Error(`unsupported TOML escape \\${esc}`);
    }
  }
  return out;
}

function parseTableHeaderPath(headerBody: string): string[] {
  const parts: string[] = [];
  let i = 0;
  const s = headerBody.trim();
  if (!s) {
    throw new Error("empty TOML table header");
  }
  while (i < s.length) {
    while (i < s.length && (s[i] === " " || s[i] === "\t")) i++;
    if (i >= s.length) break;

    const ch = s[i];
    if (ch === '"') {
      let end = i + 1;
      let esc = false;
      while (end < s.length) {
        if (esc) esc = false;
        else if (s[end] === "\\") esc = true;
        else if (s[end] === '"') break;
        end++;
      }
      if (end >= s.length) throw new Error("unterminated quoted table key");
      parts.push(unescapeBasicString(s.slice(i + 1, end)));
      i = end + 1;
    } else if (ch === "'") {
      const end = s.indexOf("'", i + 1);
      if (end === -1) throw new Error("unterminated literal table key");
      parts.push(s.slice(i + 1, end));
      i = end + 1;
    } else {
      let end = i;
      while (end < s.length && /[A-Za-z0-9_-]/.test(s[end])) end++;
      if (end === i) throw new Error(`unexpected character in TOML table header: ${s[i]}`);
      parts.push(s.slice(i, end));
      i = end;
    }

    while (i < s.length && (s[i] === " " || s[i] === "\t")) i++;
    if (i < s.length) {
      if (s[i] !== ".") {
        throw new Error(`expected '.' in TOML table header near ${s.slice(i)}`);
      }
      i++;
      if (i >= s.length) {
        throw new Error("trailing '.' in TOML table header");
      }
    }
  }
  return parts;
}

function findAssignmentEquals(line: string): number {
  const ch = line[0];
  if (ch === '"' || ch === "'") {
    let i = 1;
    let esc = false;
    while (i < line.length) {
      if (ch === '"' && esc) esc = false;
      else if (ch === '"' && line[i] === "\\") esc = true;
      else if (line[i] === ch) {
        const rest = line.slice(i + 1).trimStart();
        if (!rest.startsWith("=")) return -1;
        return line.indexOf("=", i + 1);
      }
      i++;
    }
    return -1;
  }
  return line.indexOf("=");
}

function parseKeyToken(rawKey: string): string {
  const k = rawKey.trim();
  if (k.startsWith('"') && k.endsWith('"') && k.length >= 2) {
    return unescapeBasicString(k.slice(1, -1));
  }
  if (k.startsWith("'") && k.endsWith("'") && k.length >= 2) {
    return k.slice(1, -1);
  }
  if (!/^[A-Za-z0-9_-]+$/.test(k)) {
    throw new Error(`invalid TOML key: ${rawKey}`);
  }
  return k;
}

function parseStringArray(raw: string): string[] {
  const items: string[] = [];
  let i = 1; // after '['
  while (i < raw.length) {
    while (i < raw.length && (raw[i] === " " || raw[i] === "\t" || raw[i] === "\r" || raw[i] === "\n")) {
      i++;
    }
    if (i < raw.length && raw[i] === "#") {
      const nl = raw.indexOf("\n", i);
      if (nl === -1) break;
      i = nl + 1;
      continue;
    }
    if (i >= raw.length) throw new Error("unterminated TOML array");
    if (raw[i] === "]") {
      const trailing = stripInlineComment(raw.slice(i + 1)).trim();
      if (trailing.length > 0) {
        throw new Error(`unexpected trailing tokens after array: ${trailing}`);
      }
      return items;
    }

    const q = raw[i];
    if (q !== '"' && q !== "'") {
      throw new Error(`expected string element in TOML array near ${raw.slice(i, i + 16)}`);
    }

    let val: string;
    if (q === '"') {
      let end = i + 1;
      let esc = false;
      while (end < raw.length) {
        if (esc) esc = false;
        else if (raw[end] === "\\") esc = true;
        else if (raw[end] === '"') break;
        end++;
      }
      if (end >= raw.length) throw new Error("unterminated string in TOML array");
      val = unescapeBasicString(raw.slice(i + 1, end));
      i = end + 1;
    } else {
      const end = raw.indexOf("'", i + 1);
      if (end === -1) throw new Error("unterminated literal string in TOML array");
      val = raw.slice(i + 1, end);
      i = end + 1;
    }
    items.push(val);

    while (i < raw.length && (raw[i] === " " || raw[i] === "\t" || raw[i] === "\r" || raw[i] === "\n")) {
      i++;
    }
    if (i < raw.length && raw[i] === "#") {
      const nl = raw.indexOf("\n", i);
      if (nl === -1) throw new Error("unterminated TOML array");
      i = nl + 1;
      while (i < raw.length && (raw[i] === " " || raw[i] === "\t" || raw[i] === "\r" || raw[i] === "\n")) {
        i++;
      }
    }
    if (i < raw.length && raw[i] === ",") {
      i++;
      continue;
    }
    if (i < raw.length && raw[i] === "]") {
      continue;
    }
    throw new Error(`expected ',' or ']' in TOML array near ${raw.slice(i, i + 16)}`);
  }
  throw new Error("unterminated TOML array");
}

function parseScalarValue(raw: string): TomlValue {
  const v = raw.trim();
  if (v === "true") return true;
  if (v === "false") return false;

  if (v.startsWith('"')) {
    let end = 1;
    let esc = false;
    while (end < v.length) {
      if (esc) esc = false;
      else if (v[end] === "\\") esc = true;
      else if (v[end] === '"') break;
      end++;
    }
    if (end >= v.length) throw new Error("unterminated basic string");
    if (v.slice(end + 1).trim().length > 0) {
      throw new Error(`unexpected trailing content after string: ${v.slice(end + 1)}`);
    }
    return unescapeBasicString(v.slice(1, end));
  }

  if (v.startsWith("'")) {
    const end = v.indexOf("'", 1);
    if (end === -1) throw new Error("unterminated literal string");
    if (v.slice(end + 1).trim().length > 0) {
      throw new Error(`unexpected trailing content after literal string: ${v.slice(end + 1)}`);
    }
    return v.slice(1, end);
  }

  if (v.startsWith("[")) {
    return parseStringArray(v);
  }

  const numClean = v.replace(/_/g, "");
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(numClean)) {
    const num = Number(numClean);
    if (!Number.isFinite(num)) {
      throw new Error(`non-finite number: ${v}`);
    }
    return num;
  }

  throw new Error(`unsupported TOML value: ${v}`);
}

function isArrayBalanced(text: string): boolean {
  let depth = 0;
  let inBasic = false;
  let inLiteral = false;
  let esc = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inBasic) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inBasic = false;
      continue;
    }
    if (inLiteral) {
      if (ch === "'") inLiteral = false;
      continue;
    }
    if (ch === '"') inBasic = true;
    else if (ch === "'") inLiteral = true;
    else if (ch === "#") {
      const nl = text.indexOf("\n", i);
      if (nl === -1) break;
      i = nl;
    } else if (ch === "[") depth++;
    else if (ch === "]") {
      depth--;
      if (depth === 0) return true;
    }
  }
  return false;
}

/**
 * Parses a small TOML subset (strings, numbers, bools, string arrays, and [table] headers).
 */
export function parseTomlSubset(input: string): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  let currentTable: Record<string, unknown> = root;
  const lines = input.split(/\r?\n/);

  for (let idx = 0; idx < lines.length; idx++) {
    const rawLine = lines[idx];
    const noComment = stripInlineComment(rawLine).trim();
    if (!noComment) {
      continue;
    }

    if (noComment.startsWith("[")) {
      if (!noComment.endsWith("]")) {
        throw new Error(`line ${idx + 1}: unterminated table header`);
      }
      const pathParts = parseTableHeaderPath(noComment.slice(1, -1));
      let target: Record<string, unknown> = root;
      for (const part of pathParts) {
        const existing = target[part];
        if (existing === undefined) {
          const child: Record<string, unknown> = {};
          target[part] = child;
          target = child;
        } else if (existing !== null && typeof existing === "object" && !Array.isArray(existing)) {
          target = existing as Record<string, unknown>;
        } else {
          throw new Error(`line ${idx + 1}: key ${part} is not a table`);
        }
      }
      currentTable = target;
      continue;
    }

    const eqIdx = findAssignmentEquals(noComment);
    if (eqIdx === -1) {
      throw new Error(`line ${idx + 1}: expected key = value`);
    }

    const key = parseKeyToken(noComment.slice(0, eqIdx));
    let valPart = rawLine.slice(rawLine.indexOf("=") + 1);
    const trimmedVal = valPart.trimStart();

    let value: TomlValue;
    if (trimmedVal.startsWith('"""') || trimmedVal.startsWith("'''")) {
      const delim = trimmedVal.slice(0, 3);
      let acc = trimmedVal.slice(3);
      // Per TOML spec, a newline immediately following the opening delimiter is trimmed.
      if (acc.startsWith("\r\n")) acc = acc.slice(2);
      else if (acc.startsWith("\n")) acc = acc.slice(1);

      let closeIdx = acc.indexOf(delim);
      while (closeIdx === -1) {
        idx++;
        if (idx >= lines.length) {
          throw new Error(`unterminated multiline string for key ${key}`);
        }
        acc += (acc.length > 0 ? "\n" : "") + lines[idx];
        closeIdx = acc.indexOf(delim);
      }
      const body = acc.slice(0, closeIdx);
      const after = stripInlineComment(acc.slice(closeIdx + 3)).trim();
      if (after.length > 0) {
        throw new Error(`line ${idx + 1}: unexpected trailing content after multiline string`);
      }
      value = delim === '"""' ? unescapeBasicString(body) : body;
    } else if (trimmedVal.startsWith("[")) {
      let acc = trimmedVal;
      while (!isArrayBalanced(acc)) {
        idx++;
        if (idx >= lines.length) {
          throw new Error(`unterminated array for key ${key}`);
        }
        acc += "\n" + lines[idx];
      }
      value = parseStringArray(acc);
    } else {
      value = parseScalarValue(stripInlineComment(valPart));
    }

    currentTable[key] = value;
  }

  return root;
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
 * v0.10.2 A1b: a model's window and max output by the lookup order explicit models.toml value > built-in table > safe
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

// --- Sprint 4 (T033): aux.toml [memory] / [lanes.<name>], context.toml, agent skills[] / [notes] ---
// Specification references:
// - docs/spec/05-design.md section 8 (aux.toml lanes.<name>.model, context.toml defaults, agents/<agent>.toml skills[])
// - schema/v1/aux-api.json transport.aux_state.memory_config and bus bus.hello result.profile
// - docs/spec/01-prd.md E06-S07 (background model lanes), E02-S01 (note budgets), E08 (context)

/** "minilm" = the real MiniLM model (meaning-based search), "hash" = test-only feature hashing, "off" = keyword only. */
export type EmbedderMode = "hash" | "minilm" | "off";
export const LANE_NAMES = ["compaction", "curation", "search"] as const;
export type LaneName = (typeof LANE_NAMES)[number];

export interface LaneConfig {
  /** Empty when aux.toml does not name a model; the bus profile fills in the agent model. */
  model: string;
  fallback: string[];
  /** True when aux.toml gave a fallback list for this lane. */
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

// R182: x3 (was 2200 / 1375). A stored value that is exactly the old default is raised to the new one on load.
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
  /** B2: [learning] in agents/<agent>.toml, present only when the file has it. Absent = the runtime defaults (review and curator on). */
  learning?: { review: boolean; min_tool_calls: number; curator: boolean };
}

const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

function readTomlFile(filePath: string): Record<string, unknown> | null {
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, "utf8");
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
}

/**
 * aux.toml: [memory] embedder ("minilm", "hash", "off") and [lanes.compaction|curation|search] model, fallback[].
 * B2 (v0.10.2): without an `embedder` key the default is "minilm" when its model file is present, else "hash".
 * A "minilm" that cannot load at start falls back to "hash" with a logged warning (memory.ts / selectEmbedder).
 */
export function loadAuxConfig(configDir: string, deps: AuxConfigDeps = {}): AuxConfig {
  const parsed = readTomlFile(path.join(configDir, "aux.toml")) ?? {};
  const mem = table(parsed.memory);
  let embedder: EmbedderMode;
  if (mem.embedder !== undefined) {
    if (mem.embedder !== "hash" && mem.embedder !== "minilm" && mem.embedder !== "off") {
      throw configError("aux.toml", `memory.embedder must be "minilm", "hash" or "off", got ${JSON.stringify(mem.embedder)}`);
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
    if (l.model !== undefined && typeof l.model !== "string") throw configError("aux.toml", `lanes.${name}.model must be a string`);
    if (l.fallback !== undefined && !Array.isArray(l.fallback)) {
      throw configError("aux.toml", `lanes.${name}.fallback must be an array of strings`);
    }
    lanes[name] = {
      model: typeof l.model === "string" ? l.model.trim() : "",
      fallback: asStringArray(l.fallback),
      fallbackSet: l.fallback !== undefined,
    };
  }
  return { memory: { embedder }, lanes };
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
 * context.toml) and lanes (from aux.toml; a lane without a model uses the agent model and, unless the lane names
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

/** `[notify]` of aux.toml; every key optional, defaults off (no rules, no telegram). */
export function loadNotifyConfig(configDir: string | undefined): NotifyConfig {
  const parsed = configDir ? (readTomlFile(path.join(configDir, "aux.toml")) ?? {}) : {};
  const n = table(parsed.notify);
  const tg = table(n.telegram);
  const rules = (Array.isArray(n.rules) ? n.rules : []).map((r) => table(r)).filter((r) => typeof r.channel === "string").map((r) => ({
    ...(typeof r.kind === "string" ? { kind: r.kind } : {}),
    ...(typeof r.severity_min === "string" ? { severity_min: r.severity_min } : {}),
    channel: r.channel,
  })) as NotifyRule[];
  return {
    link_base: str(n.link_base),
    quiet_start: str(n.quiet_start),
    quiet_end: str(n.quiet_end),
    tz: str(n.tz),
    rules,
    telegram: { token_file: str(tg.token_file), chat_id: str(tg.chat_id) },
  };
}

/** `[changes]` of aux.toml: opt_out lists skill names this node never adopts from fleet memory. */
export function loadChangesConfig(configDir: string | undefined): ChangesConfig {
  const parsed = configDir ? (readTomlFile(path.join(configDir, "aux.toml")) ?? {}) : {};
  return { opt_out: asStringArray(table(parsed.changes).opt_out) };
}

/** `[mission]` trust settings of aux.toml (spec 012): default_mode and default_sops. */
export interface TrustConfig {
  default_mode: "advisor" | "operator" | "supervisor";
  default_sops: string[];
}

export function loadTrustConfig(configDir: string | undefined): TrustConfig {
  const parsed = configDir ? (readTomlFile(path.join(configDir, "aux.toml")) ?? {}) : {};
  const m = table(parsed.mission);
  const mode = str(m.default_mode);
  return {
    default_mode: mode === "advisor" || mode === "supervisor" ? mode : "operator",
    default_sops: asStringArray(m.default_sops),
  };
}

/** `[backup]`, `[updates]` and `[telemetry]` of aux.toml (spec 013 tasks.md 'Node config'). */
export interface TailConfig {
  backup: { target: string; schedule: string; keep: number };
  updates: { dir: string; drain_s: number };
  telemetry: { otlp_endpoint: string; keep_h: number };
}

export function loadTailConfig(configDir: string | undefined): TailConfig {
  const parsed = configDir ? (readTomlFile(path.join(configDir, "aux.toml")) ?? {}) : {};
  const b = table(parsed.backup);
  const u = table(parsed.updates);
  const t = table(parsed.telemetry);
  const pos = (v: unknown, d: number): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : d);
  return {
    backup: { target: str(b.target), schedule: str(b.schedule) || "daily 03:00", keep: pos(b.keep, 7) },
    updates: { dir: str(u.dir), drain_s: pos(u.drain_s, 600) },
    telemetry: { otlp_endpoint: str(t.otlp_endpoint), keep_h: pos(t.keep_h, 24) },
  };
}
