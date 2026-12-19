// The overlord's agents get the pane toolset (pane_open, pane_snapshot, pane_act, pane_lease,
// pane_list) so the main machine's agent can read and drive apps, like a minion's agent already can.
// The agents/*.toml files are owner config, so this only ever ADDS what is missing: an existing file keeps every
// other setting and gets "pane" appended to its toolsets; a missing assist or worker profile is written once.
// The chat helper's fixed rules (PLAIN_REPLY, PANE_HELP,
// HANDOFF_HELP) live here and go ONCE into the overlord-assist system prompt (persona), a stable prefix the provider can
// cache; assist.ts then sends only what changed each turn. An installed profile is upgraded in place (model line kept).
import { atomicWriteFileSync } from "@trellis/aux-sdk";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import {
  DEFAULT_MAX_CALLS_PER_TURN,
  matchStaleModel,
  resolveWindow,
  scaledTurnInputCap,
  upgradeLegacyMaxOutput,
  upgradeLegacyWindow,
} from "../../agent-runtime/src/model_table.ts";
import type { CatalogModel } from "./models_catalog.ts";
import { defaultToolsetsLine } from "./skills_home.ts";
import { PLAIN_REPLY } from "../../mission/src/chat/plain_reply.ts";
import { CANVAS_APP_RULE } from "../../mission/src/runner/canvas_rule.ts";

export const PANE_TOOLSET = "pane";
export const ASSIST_PROFILE = "overlord-assist";
export const WORKER_PROFILE = "worker";
/** The mission planning turn. It answers from the prompt with JSON and has no tools that touch files, the shell or code. */
export const PLANNER_PROFILE = "overlord-plan";
export const PLANNER_TOOLSETS: readonly string[] = Object.freeze(["memory", "history"]);
/** Agent Chat's own tools. It never gets files, terminal or web: the chat must not write files on its own. */
export const ASSIST_TOOLSETS: readonly string[] = Object.freeze(["memory", "history", "pane", "skills", "notes", "vision", "fleet"]);
const ASSIST_FORBIDDEN = ["files", "terminal", "code_exec", "delegate", "restart"];
/** Toolsets an older start gave the assist profile that plain chat never uses (todo list, web fetch, clarify, disk
 * clean-up): each tool schema rides in every request, so they are dropped from an installed file too. */
const ASSIST_PLAIN_CHAT_DROP = ["planning", "web", "interaction", "cleanup"];
const PLANNER_FORBIDDEN = [...ASSIST_FORBIDDEN, PANE_TOOLSET];

const PANE_TOOLS_SENTENCE = "You read and drive the apps open on this machine with your pane tools.";
/** What the persona said before CC6, when the chat answered pane steps as JSON; upgradeAssistPersona swaps it for PANE_TOOLS_SENTENCE. */
const JSON_PANE_SENTENCE = "You read and drive the apps open on this machine with the pane_act field of the JSON answer the prompt asks for.";
/** What the persona says about its tools (the part after "what to do next."). */
const ASSIST_TOOLS_WORDS = `${PANE_TOOLS_SENTENCE} You have no file or terminal tools: never write files. Say what you did, and only what a step really did.`;
export const ASSIST_PERSONA =
  "You are the Kheira assistant on the main machine. Answer briefly and in plain words about the screen the owner is on: " +
  `what to fill in, what a button does, what to do next. ${ASSIST_TOOLS_WORDS}`;
/** k62c (docs/v1.3.2/k62d-reply-style.md E6): the sentence of the T211 default persona that denies every tool; it contradicts the pane tools. */
const NO_TOOLS_SENTENCE = "You have no tools; never claim to have changed anything.";
/** The whole T211 default persona; an installed profile that still has it word for word gets ASSIST_PERSONA instead. */
const SETUP_PERSONA_T211 =
  "You are the Trellis setup assistant. Answer briefly and in plain words about the screen the owner is on: " +
  `what to fill in, what a button does, what to do next. ${NO_TOOLS_SENTENCE}`;

/** The pane rules of the chat helper (one copy: the overlord-assist system prompt, or the message when an old profile lacks it). */
export const PANE_HELP =
  "You can read and drive the apps open on screen with your pane tools: pane_list lists the open panes, pane_snapshot reads one, pane_act clicks, types, " +
  "presses keys, scrolls or navigates in it, pane_open opens an app. Call them in this turn; the owner sees each step. You can do this; never say you cannot. " +
  "A pane on another machine is that machine's agent's work, never yours. Rules: " +
  "(1) To tell the owner what is on screen, read the pane with pane_snapshot first, then name the app and quote the visible text from what came back. " +
  "(2) A click or typing needs a ref from a read: read first, then act with that ref. " +
  "(3) After you click or type, read the page again if the result does not show it, and tell the owner what the page now shows (for a search: the title of the first result). " +
  "(4) Never answer with only a promise such as I will search: do the step in this same turn. " +
  "(5) When the request is done, say in plain words what you did and saw. Never type passwords. " +
  "(6) Never say an action is done unless a step in this turn ran and the screen shows the result. If a step failed or none ran, say so plainly. " +
  "(7) To put an app on the owner's screen, say the real path: the Open app button in the header of Main canvas or of Canvas 2 (it is not in the Menu), type the address and press Open; " +
  "the app then shows in that canvas and in both app pickers. Never invent other menu items or buttons. pane_open takes canvas main (Main canvas) or canvas2 (Canvas 2) and opens the app straight there, and canvas_show shows an already open pane in a canvas; both are recorded in the ledger. " +
  "Without those tools, give the owner those Open app steps instead of saying you cannot. " +
  `(8) ${CANVAS_APP_RULE}`;

/** A step or the objective that names a machine's agent is handed to that agent with the take_work tool; the tool waits for its answer. */
export const HANDOFF_HELP =
  "A step or objective that names a machine's agent (\"ask effibit01 agent to ...\", \"@effibit01 ...\") belongs to THAT machine's agent. Hand it over with the take_work tool: " +
  "machine (its name), instruction (one plain line: what the steps are for) and steps. Make ONE take_work per machine (D48): put every step of that machine in steps, in the owner's order, with a clean-up step last. " +
  "Never hand one step at a time and never hand the same machine a second job: it runs its steps as one ordered task. " +
  "Never do such a step yourself: no pane_open and no pane_act on this machine for it. " +
  "take_work waits: it returns the machine agent's full answer, and the owner sees that answer in the chat; then go on with the steps of the next machine, or tell the owner what happened. " +
  "Steps that name no machine you do yourself.";

const ASSIST_RULES_TEXT = [PLAIN_REPLY, PANE_HELP, HANDOFF_HELP].join("\n\n");
const ASSIST_RULES_HEAD = "Kheira chat rules (r200-";
/** The rules block of the assist system prompt. Its id changes with the words, so an older block is found and replaced. */
export const ASSIST_RULES_BLOCK =
  `${ASSIST_RULES_HEAD}${createHash("sha256").update(ASSIST_RULES_TEXT).digest("hex").slice(0, 8)}): they hold for every chat turn whose message says you are the overlord assistant. ` +
  "Hand a step over with take_work only when the message lists the machines of this fleet.\n\n" +
  ASSIST_RULES_TEXT;
/** The overlord-assist persona as written to a new profile: the short persona, then the rules block. */
export const ASSIST_SYSTEM_PERSONA = `${ASSIST_PERSONA}\n\n${ASSIST_RULES_BLOCK}`;

export const PLANNER_PERSONA =
  "You are the Kheira mission planner. You are given a mission and the online machines in the message. Answer with ONE JSON plan object only, " +
  "no prose, no code fence. You have no file, terminal or code tools: never call a tool to plan.";

export const WORKER_PERSONA =
  "You are a Kheira worker on the main machine. Do the task you are given in the app named in it, with the pane tools: " +
  "pane_open or pane_list to find the page, pane_snapshot to read it, pane_act to click, type, press keys or scroll.";

/** Returns `text` with `tool` in its top-level `toolsets = [...]`; adds the line when there is none. Unchanged when present. */
export function withToolset(text: string, tool: string): string {
  const re = /^([ \t]*toolsets[ \t]*=[ \t]*)\[([^\]]*)\]/m;
  const m = re.exec(text);
  if (m) {
    const items = m[2]!.split(",").map((s) => s.trim()).filter(Boolean);
    if (items.some((s) => s.replace(/^["']|["']$/g, "") === tool)) return text;
    items.push(JSON.stringify(tool));
    return text.replace(re, `${m[1]}[${items.join(", ")}]`);
  }
  const line = `toolsets = [${JSON.stringify(tool)}]\n`;
  const header = /^\[/m.exec(text); // a key written after a [table] header would land in that table
  if (header) return `${text.slice(0, header.index)}${line}${text.slice(header.index)}`;
  return `${text}${text === "" || text.endsWith("\n") ? "" : "\n"}${line}`;
}

function readText(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/**
 * The assist profile keeps only the chat's tools. files and terminal are removed whenever found (the older setup
 * and upgradeOldToolsets gave it all defaults), and `toolsets_locked = true` keeps upgradeOldToolsets from adding them back.
 */
export function restrictAssistToolsets(text: string, safe: readonly string[] = ASSIST_TOOLSETS, forbidden: readonly string[] = ASSIST_FORBIDDEN): string {
  let next = text;
  const re = /^([ \t]*toolsets[ \t]*=[ \t]*)\[([^\]]*)\]/m;
  const m = re.exec(next);
  if (m) {
    const items = m[2]!.split(",").map((x) => x.trim()).filter(Boolean);
    const kept = items.filter((x) => !forbidden.includes(x.replace(/^["']|["']$/g, "")));
    if (kept.length !== items.length) next = next.replace(re, `${m[1]}[${kept.join(", ")}]`);
  }
  if (!/^[ \t]*toolsets[ \t]*=/m.test(next)) {
    // no toolsets line at all: the agent would take the full defaults, so give it the chat's own tools
    const line = `toolsets = [${safe.map((t) => JSON.stringify(t)).join(", ")}]\n`;
    const header = /^\[/m.exec(next);
    next = header ? `${next.slice(0, header.index)}${line}${next.slice(header.index)}` : `${next}${next === "" || next.endsWith("\n") ? "" : "\n"}${line}`;
  }
  if (!/^[ \t]*toolsets_locked[ \t]*=/m.test(next)) {
    const header = /^\[/m.exec(next);
    const line = "toolsets_locked = true\n";
    next = header ? `${next.slice(0, header.index)}${line}${next.slice(header.index)}` : `${next}${next === "" || next.endsWith("\n") ? "" : "\n"}${line}`;
  }
  return next;
}

/** The top-level persona string of a profile text; value null when it is not a one-line TOML string we can read. */
function personaOf(text: string): { at: number; len: number; prefix: string; value: string | null } | null {
  const top = text.slice(0, /^\[/m.exec(text)?.index ?? text.length); // a key after a [table] header is that table's
  const m = /^([ \t]*persona[ \t]*=[ \t]*)(.*)$/m.exec(top);
  if (!m) return null;
  const raw = m[2]!.trim();
  let value: string | null = null;
  if (raw.startsWith('"""') || raw.startsWith("'''")) value = null; // multi-line: the owner's own TOML, never rewritten
  else if (raw.startsWith('"')) {
    const q = /^"((?:[^"\\]|\\.)*)"/.exec(raw);
    try {
      value = q ? (JSON.parse(`"${q[1]}"`) as string) : null;
    } catch {
      value = null; // a TOML-only escape (\U...): leave it alone
    }
  } else if (raw.startsWith("'")) {
    const end = raw.indexOf("'", 1);
    value = end > 0 ? raw.slice(1, end) : null;
  }
  return { at: m.index, len: m[0].length, prefix: m[1]!, value };
}

/**
 * The assist profile's persona carries the current rules block once. The owner's own persona words are kept in
 * front of it; an older rules block is replaced. A persona we cannot read (multi-line TOML) is left as it is: the chat
 * then keeps sending the rules in each message (assistRulesInProfile is false). Other lines (model, caps) never change.
 */
export function upgradeAssistPersona(text: string): string {
  const p = personaOf(text);
  if (!p) return `persona = ${JSON.stringify(ASSIST_SYSTEM_PERSONA)}\n${text}`; // first line: a top-level key, before any [table]
  if (p.value === null) return text;
  const cut = p.value.startsWith(ASSIST_RULES_HEAD) ? 0 : p.value.indexOf(`\n\n${ASSIST_RULES_HEAD}`);
  const own = (cut >= 0 ? p.value.slice(0, cut) : p.value).trimEnd();
  // the persona line of an installed profile is kept, except sentences older versions wrote: the JSON-answer one (CC6: pane
  // tools now) and the T211 "no tools" one (k62c). The whole T211 default becomes the current default.
  const base =
    !own || own === SETUP_PERSONA_T211
      ? ASSIST_PERSONA
      : own.replace(JSON_PANE_SENTENCE, PANE_TOOLS_SENTENCE).replace(NO_TOOLS_SENTENCE, ASSIST_TOOLS_WORDS);
  if (base === own && p.value.includes(ASSIST_RULES_BLOCK)) return text; // current head and rules: nothing to do
  return `${text.slice(0, p.at)}${p.prefix}${JSON.stringify(`${base}\n\n${ASSIST_RULES_BLOCK}`)}${text.slice(p.at + p.len)}`;
}

const STEP_RULES_HEAD = "Kheira step rules (k62h-";
const STEP_RULES_TEXT = [WORKER_PERSONA, PANE_HELP].join("\n\n");
/** k62h: what a mission step on the main machine needs in its system prompt (it runs on agent overlord, not on worker). One copy of the words: WORKER_PERSONA and PANE_HELP. */
export const STEP_RULES_BLOCK = `${STEP_RULES_HEAD}${createHash("sha256").update(STEP_RULES_TEXT).digest("hex").slice(0, 8)}): they hold for every mission step you run on this machine.\n\n${STEP_RULES_TEXT}`;

/**
 * k62h (docs/v1.3.2/k62a-reply-compare.md E1): the overlord profile's persona carries the step rules block once. The
 * owner's own persona words stay in front of it; an older block is replaced. Same shape as upgradeAssistPersona; a persona
 * we cannot read (multi-line TOML) is left alone. Other lines (role, model, toolsets) never change.
 */
export function upgradeOverlordPersona(text: string): string {
  const p = personaOf(text);
  if (!p) return `persona = ${JSON.stringify(STEP_RULES_BLOCK)}\n${text}`;
  if (p.value === null || p.value.includes(STEP_RULES_BLOCK)) return text;
  const cut = p.value.startsWith(STEP_RULES_HEAD) ? 0 : p.value.indexOf(`\n\n${STEP_RULES_HEAD}`);
  const own = (cut >= 0 ? p.value.slice(0, cut) : p.value).trimEnd();
  return `${text.slice(0, p.at)}${p.prefix}${JSON.stringify(own ? `${own}\n\n${STEP_RULES_BLOCK}` : STEP_RULES_BLOCK)}${text.slice(p.at + p.len)}`;
}

/** True when `<configDir>/agents/overlord-assist.toml` holds the current rules block in its persona (system prompt). */
export function assistRulesInProfile(configDir: string): boolean {
  const text = readText(path.join(configDir, "agents", `${ASSIST_PROFILE}.toml`));
  const value = text === null ? null : (personaOf(text)?.value ?? null);
  return value !== null && value.includes(ASSIST_RULES_BLOCK);
}

let ensuredConfigDir: string | undefined;
/** The config dir ensureOverlordAgentProfiles last brought up to date in this process (the overlord's agents read it). */
export function assistRulesConfigDir(): string | undefined {
  return ensuredConfigDir;
}

export interface EnsureOptions {
  stateDir?: string;
  liveModels?: Record<string, readonly CatalogModel[]>;
}

export interface EnsureResult {
  /** profile names written or changed */
  changed: string[];
  /** One line per old preset or stale model upgraded (also appended to audit/config-upgrades.jsonl) */
  notes: string[];
}

const LEGACY_CONTEXT_LINES = [/^[ \t]*budget_ratio[ \t]*=[ \t]*0?\.45[ \t]*(#.*)?\n/m, /^[ \t]*budget_cap[ \t]*=[ \t]*120[_]?000[ \t]*(#.*)?\n/m];

/**
 * The 0.45 / 120000 working-budget values the old setup wrote are old presets: dropped, so the profile
 * takes the new defaults (70% of the model's real window, no cap). Any other value is the owner's and stays.
 */
export function dropLegacyContextPreset(text: string): string {
  let out = text;
  for (const re of LEGACY_CONTEXT_LINES) out = out.replace(re, "");
  return out;
}

export type LiveLimitsLookup = (id: string, provider: string) => { context_window?: number; max_output?: number } | undefined;

/**
 * models.toml: a window or max_output smaller than the known value (live /v1/models or built-in table) is an old
 * setup value and is rewritten to the known value, unless the section has `pinned = true`. Returns the new text and
 * one note per change.
 */
export function upgradeModelsText(text: string, opts?: { liveFor?: LiveLimitsLookup }): { text: string; notes: string[] } {
  const notes: string[] = [];
  const lines = text.split("\n");
  const modelHeadRe = /^\s*\[model\.(?:"([^"]+)"|([^\]\s]+))\]\s*$/;

  // First pass: collect section metadata (pinned, provider) so field order in TOML does not matter.
  const sections: Array<{ id: string; start: number; end: number; pinned: boolean; provider: string }> = [];
  let cur: { id: string; start: number; pinned: boolean; provider: string } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const head = modelHeadRe.exec(line);
    if (head) {
      if (cur) sections.push({ ...cur, end: i });
      cur = { id: head[1] ?? head[2] ?? "", start: i + 1, pinned: false, provider: "" };
      continue;
    }
    if (/^\s*\[/.test(line)) {
      if (cur) { sections.push({ ...cur, end: i }); cur = null; }
      continue;
    }
    if (!cur) continue;
    if (/^\s*pinned\s*=\s*true(?:\s*(?:#.*)?)?$/.test(line)) cur.pinned = true;
    const prov = /^\s*(?:egress_profile|provider)\s*=\s*"([^"]+)"/.exec(line);
    if (prov && !cur.provider) cur.provider = prov[1]!;
  }
  if (cur) sections.push({ ...cur, end: lines.length });

  for (const sec of sections) {
    if (sec.pinned) continue;
    const live = opts?.liveFor?.(sec.id, sec.provider);
    for (let i = sec.start; i < sec.end; i++) {
      const m = /^(\s*(context_window|max_output)\s*=\s*)(\d+)(\s*(?:#.*)?)$/.exec(lines[i]!);
      if (!m) continue;
      const curVal = Number(m[3]);
      const next =
        m[2] === "context_window"
          ? upgradeLegacyWindow(sec.id, curVal, { live: live?.context_window })
          : upgradeLegacyMaxOutput(sec.id, curVal, { live: live?.max_output });
      if (next === undefined) continue;
      lines[i] = `${m[1]}${next}${m[4]}`;
      notes.push(`models.toml ${sec.id}: ${m[2]} ${curVal} was smaller than known ${next}; raised to ${next}`);
    }
  }
  return { text: lines.join("\n"), notes };
}

function appendAudit(configDir: string, entries: Array<{ kind: string; note: string }>): void {
  if (entries.length === 0) return;
  const file = path.join(configDir, "audit", "config-upgrades.jsonl");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const ts = new Date().toISOString();
  fs.appendFileSync(file, entries.map((e) => JSON.stringify({ ts, kind: e.kind, note: e.note })).join("\n") + "\n");
}

function readCachedLiveModels(stateDir?: string): Record<string, readonly CatalogModel[]> {
  if (!stateDir) return {};
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(stateDir, "models_catalog.json"), "utf8")) as Record<string, { models?: CatalogModel[] }>;
    const out: Record<string, readonly CatalogModel[]> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (v && Array.isArray(v.models) && v.models.length > 0) out[k] = v.models;
    }
    return out;
  } catch {
    return {};
  }
}

function modelProviderInToml(modelsText: string, modelId: string): string {
  const lines = modelsText.split("\n");
  const header = `[model.${JSON.stringify(modelId)}]`;
  const bare = `[model.${modelId}]`;
  let inSec = false;
  for (const line of lines) {
    const t = line.trim();
    if (t.startsWith("[")) { inSec = t === header || t === bare; continue; }
    if (!inSec) continue;
    const m = /^\s*(?:egress_profile|provider)\s*=\s*"([^"]+)"/.exec(line);
    if (m) return m[1]!;
  }
  return "";
}

function modelWindowInToml(modelsText: string, modelId: string): number {
  const lines = modelsText.split("\n");
  const header = `[model.${JSON.stringify(modelId)}]`;
  const bare = `[model.${modelId}]`;
  let inSec = false;
  for (const line of lines) {
    const t = line.trim();
    if (t.startsWith("[")) { inSec = t === header || t === bare; continue; }
    if (!inSec) continue;
    const m = /^\s*context_window\s*=\s*(\d+)/.exec(line);
    if (m) return Number(m[1]);
  }
  return 0;
}

function cloneModelSection(modelsText: string, oldId: string, newId: string, live?: CatalogModel): string | null {
  const newHeader = `[model.${JSON.stringify(newId)}]`;
  const newBare = `[model.${newId}]`;
  const lines = modelsText.split("\n");
  if (lines.some((l) => l.trim() === newHeader || l.trim() === newBare)) return null;
  const oldHeader = `[model.${JSON.stringify(oldId)}]`;
  const oldBare = `[model.${oldId}]`;
  const secLines: string[] = [];
  let inOld = false;
  for (const line of lines) {
    const t = line.trim();
    if (t.startsWith("[")) {
      if (inOld) break;
      inOld = t === oldHeader || t === oldBare;
      if (inOld) secLines.push(newHeader);
      continue;
    }
    if (inOld) secLines.push(line);
  }
  if (secLines.length === 0) return null;
  const body = secLines.join("\n").replace(/\n+$/, "");
  const { text: upgraded } = upgradeModelsText(body, live ? { liveFor: () => live } : undefined);
  return `${modelsText.replace(/\n+$/, "")}\n\n${upgraded}\n`;
}

function upgradeAgentCapsInputTokens(text: string, window: number): { text: string; note?: string } {
  const lines = text.split("\n");
  let inCaps = false;
  let pinned = false;
  let turns = DEFAULT_MAX_CALLS_PER_TURN;
  let inputIdx = -1;
  let inputVal = 0;
  let inputMatch: RegExpExecArray | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const t = line.trim();
    if (t.startsWith("[")) { inCaps = t === "[caps]"; continue; }
    if (/^\s*pinned\s*=\s*true(?:\s*(?:#.*)?)?$/.test(line)) { pinned = true; continue; }
    if (!inCaps) continue;
    const tm = /^\s*turns\s*=\s*(\d+)/.exec(line);
    if (tm) turns = Math.max(1, Number(tm[1]));
    const im = /^(\s*input_tokens\s*=\s*)(\d+)(\s*(?:#.*)?)$/.exec(line);
    if (im) { inputIdx = i; inputVal = Number(im[2]); inputMatch = im; }
  }
  if (pinned || inputIdx === -1 || !inputMatch) return { text };
  const scaled = scaledTurnInputCap(window, turns);
  if (inputVal >= scaled) return { text };
  lines[inputIdx] = `${inputMatch[1]}${scaled}${inputMatch[3]}`;
  return {
    text: lines.join("\n"),
    note: `caps.input_tokens ${inputVal} was smaller than 70% scaled cap ${scaled}; raised to ${scaled}`,
  };
}

function rewriteModelLine(text: string, nextModel: string): string {
  const re = /^([ \t]*model[ \t]*=[ \t]*)"[^"]*"([ \t]*(?:#.*)?)$/m;
  if (re.test(text)) return text.replace(re, `$1${JSON.stringify(nextModel)}$2`);
  return text;
}

/**
 * Runs on every overlord start (and when a live model list loads).
 * - Maps stale agent profile model names to a loosely matching live model id (never crossing families).
 * - overlord.toml and overlord-assist.toml (when they exist) gain the pane toolset, overlord-assist.toml alone also
 *   the fleet toolset (take_work: hand work to a machine's agent); overlord-assist.toml and
 *   worker.toml are created when missing (the planner's model is copied).
 * - Upgrades models.toml windows / max_output and agent caps.input_tokens that are smaller than known values
 *   (unless `pinned = true`), backing up models.toml and appending audit/config-upgrades.jsonl.
 */
export function ensureOverlordAgentProfiles(configDir: string, opts: EnsureOptions = {}): EnsureResult {
  const dir = path.join(configDir, "agents");
  const changed: string[] = [];
  const auditEntries: Array<{ kind: string; note: string }> = [];
  const liveModels = opts.liveModels ?? readCachedLiveModels(opts.stateDir);
  const liveFor: LiveLimitsLookup = (id, provider) => {
    const list = provider ? liveModels[provider] : Object.values(liveModels).find((l) => l.some((m) => m.id === id));
    const found = list?.find((m) => m.id === id);
    return found ? { context_window: found.context_window, max_output: found.max_output } : undefined;
  };

  const modelsFile = path.join(configDir, "models.toml");
  let modelsText = readText(modelsFile);

  // 1. Stale model name mapping across existing agent profiles when a live list is available.
  const allLiveEntries = Object.entries(liveModels).filter(([, list]) => list.length > 0);
  if (allLiveEntries.length > 0 && fs.existsSync(dir)) {
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".toml")).sort()) {
      const name = file.slice(0, -5);
      const full = path.join(dir, file);
      const text = readText(full);
      if (text === null) continue;
      const curModel = /^\s*model\s*=\s*"([^"]*)"/m.exec(text)?.[1] ?? "";
      if (!curModel) continue;
      const prov = modelsText ? modelProviderInToml(modelsText, curModel) : "";
      const candidates = prov && liveModels[prov] ? [[prov, liveModels[prov]!] as const] : allLiveEntries;
      if (candidates.some(([, list]) => list.some((m) => m.id === curModel))) continue;
      let mapped: { provider: string; model: CatalogModel } | undefined;
      for (const [p, list] of candidates) {
        const hit = matchStaleModel(curModel, list);
        if (hit) { mapped = { provider: p, model: hit }; break; }
      }
      if (!mapped) continue;
      atomicWriteFileSync(full, rewriteModelLine(text, mapped.model.id));
      if (!changed.includes(name)) changed.push(name);
      auditEntries.push({
        kind: "model_name_mapped",
        note: `agents/${name}.toml: stale model ${JSON.stringify(curModel)} mapped to ${JSON.stringify(mapped.model.id)}`,
      });
      if (modelsText !== null) {
        const cloned = cloneModelSection(modelsText, curModel, mapped.model.id, mapped.model);
        if (cloned !== null) {
          modelsText = cloned;
          atomicWriteFileSync(modelsFile, modelsText);
          if (!changed.includes("models")) changed.push("models");
        }
      }
    }
  }

  const overlordText = readText(path.join(dir, "overlord.toml"));
  const model = overlordText ? (/^\s*model\s*=\s*"([^"]*)"/m.exec(overlordText)?.[1] ?? "") : "";
  const modelLine = model ? [`model = ${JSON.stringify(model)}`] : [];

  const migrate = (name: string, text: string | null): void => {
    if (text === null) return;
    let next = name === PLANNER_PROFILE ? text : withToolset(text, PANE_TOOLSET); // the planner has no pane tools
    if (name === ASSIST_PROFILE) next = upgradeAssistPersona(restrictAssistToolsets(withToolset(withToolset(next, "vision"), "fleet"), ASSIST_TOOLSETS, [...ASSIST_FORBIDDEN, ...ASSIST_PLAIN_CHAT_DROP]));
    if (name === "overlord") next = upgradeOverlordPersona(next);
    if (name === PLANNER_PROFILE) next = restrictAssistToolsets(next, PLANNER_TOOLSETS, PLANNER_FORBIDDEN);
    const noLegacy = dropLegacyContextPreset(next);
    if (noLegacy !== next) {
      auditEntries.push({
        kind: "model_table_upgrade",
        note: `agents/${name}.toml: budget_ratio 0.45 / budget_cap 120000 were old presets; the profile now takes the 70%-of-window defaults`,
      });
      next = noLegacy;
    }
    if (next !== text) {
      atomicWriteFileSync(path.join(dir, `${name}.toml`), next);
      if (!changed.includes(name)) changed.push(name);
    }
  };
  migrate("overlord", overlordText);

  const create = (name: string, lines: string[]): void => {
    const file = path.join(dir, `${name}.toml`);
    const text = readText(file);
    if (text === null) {
      atomicWriteFileSync(file, lines.join("\n") + "\n");
      if (!changed.includes(name)) changed.push(name);
    } else migrate(name, text);
  };
  create(ASSIST_PROFILE, [`persona = ${JSON.stringify(ASSIST_SYSTEM_PERSONA)}`, `role = "assistant"`, ...modelLine, `toolsets = [${ASSIST_TOOLSETS.map((t) => JSON.stringify(t)).join(", ")}]`, "toolsets_locked = true"]);
  create(PLANNER_PROFILE, [`persona = ${JSON.stringify(PLANNER_PERSONA)}`, `role = "planner"`, ...modelLine, `toolsets = [${PLANNER_TOOLSETS.map((t) => JSON.stringify(t)).join(", ")}]`, "toolsets_locked = true"]);
  // the welcome page only rewrites the model of overlord/overlord-assist/worker: keep the planner on the overlord's model on every start
  const planFile = path.join(dir, `${PLANNER_PROFILE}.toml`);
  const planText = readText(planFile);
  if (planText !== null && model) {
    const synced = /^\s*model\s*=.*$/m.test(planText) ? planText.replace(/^\s*model\s*=.*$/m, `model = ${JSON.stringify(model)}`) : planText.replace(/^(role\s*=.*)$/m, `$1\nmodel = ${JSON.stringify(model)}`);
    if (synced !== planText) {
      atomicWriteFileSync(planFile, synced);
      if (!changed.includes(PLANNER_PROFILE)) changed.push(PLANNER_PROFILE);
    }
  }
  // a worker without a model would only fail its first turn: write it once the planner has one
  if (model || readText(path.join(dir, `${WORKER_PROFILE}.toml`)) !== null) {
    create(WORKER_PROFILE, [`persona = ${JSON.stringify(WORKER_PERSONA)}`, `role = "worker"`, ...modelLine, defaultToolsetsLine()]);
  }

  if (modelsText !== null) {
    const up = upgradeModelsText(modelsText, { liveFor });
    if (up.notes.length > 0) {
      atomicWriteFileSync(`${modelsFile}.bak-${new Date().toISOString().replace(/[:.]/g, "-")}`, modelsText);
      atomicWriteFileSync(modelsFile, up.text);
      modelsText = up.text;
      if (!changed.includes("models")) changed.push("models");
      for (const note of up.notes) auditEntries.push({ kind: "model_table_upgrade", note });
    }
  }

  // Upgrade caps.input_tokens in agent profiles when smaller than the 70% scaled cap for their model.
  if (fs.existsSync(dir)) {
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".toml")).sort()) {
      const name = file.slice(0, -5);
      const full = path.join(dir, file);
      const text = readText(full);
      if (text === null) continue;
      const agentModel = /^\s*model\s*=\s*"([^"]*)"/m.exec(text)?.[1] ?? "";
      if (!agentModel) continue;
      const prov = modelsText ? modelProviderInToml(modelsText, agentModel) : "";
      const tomlWin = modelsText ? modelWindowInToml(modelsText, agentModel) : 0;
      const liveWin = liveFor(agentModel, prov)?.context_window;
      const win = tomlWin > 0 ? tomlWin : resolveWindow({ id: agentModel, live: liveWin });
      const upCaps = upgradeAgentCapsInputTokens(text, win);
      if (upCaps.note) {
        atomicWriteFileSync(full, upCaps.text);
        if (!changed.includes(name)) changed.push(name);
        auditEntries.push({ kind: "model_table_upgrade", note: `agents/${name}.toml: ${upCaps.note}` });
      }
    }
  }

  try { appendAudit(configDir, auditEntries); } catch { /* the audit note is best effort; the upgrade itself is done */ }
  ensuredConfigDir = configDir;
  return { changed, notes: auditEntries.map((e) => e.note) };
}

// --- the built-in profile of the background agent (docs/78-v110-design.md 6.2, 6.7) ---

export const BACKGROUND_PROFILE = "background";
/** Design 6.2: memory, notes and skills only; no chat input, no persona of its own beyond this line. */
export const BACKGROUND_TOOLSETS: readonly string[] = Object.freeze(["memory", "notes", "skills"]);
export const BACKGROUND_PERSONA =
  "You are Kheira's background helper on this machine. You run one queued job at a time while nobody works on the machine: " +
  "reviews, skill care and handovers. You never chat with the owner and stop at once when told to.";

/**
 * Writes agents/background.toml once (overlord and minion alike) with the model of the node's main agent (overlord.toml,
 * else the first profile that names a model). An existing file is the owner's: only its label line is kept current.
 * Returns true when the file was written.
 */
export function ensureBackgroundProfile(configDir: string, opts: { machine?: string } = {}): boolean {
  const dir = path.join(configDir, "agents");
  const file = path.join(dir, `${BACKGROUND_PROFILE}.toml`);
  const existing = readText(file);
  const label = `label = ${JSON.stringify(`Background work · ${opts.machine ?? "this machine"}`)}`;
  if (existing !== null) {
    const next = /^\s*label\s*=.*$/m.test(existing) ? existing.replace(/^\s*label\s*=.*$/m, label) : existing.replace(/^(role\s*=.*)$/m, `$1\n${label}`);
    if (next === existing) return false;
    atomicWriteFileSync(file, next);
    return true;
  }
  const modelOf = (text: string | null): string => (text ? (/^\s*model\s*=\s*"([^"]*)"/m.exec(text)?.[1] ?? "") : "");
  let model = modelOf(readText(path.join(dir, "overlord.toml")));
  if (!model && fs.existsSync(dir)) {
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".toml")).sort()) {
      model = modelOf(readText(path.join(dir, f)));
      if (model) break;
    }
  }
  fs.mkdirSync(dir, { recursive: true });
  atomicWriteFileSync(
    file,
    [
      `persona = ${JSON.stringify(BACKGROUND_PERSONA)}`,
      `role = "background"`,
      label,
      ...(model ? [`model = ${JSON.stringify(model)}`] : []),
      `toolsets = [${BACKGROUND_TOOLSETS.map((t) => JSON.stringify(t)).join(", ")}]`,
      "toolsets_locked = true",
      "",
      "[learning]",
      "review = false",
      "curator = false",
      "",
    ].join("\n"),
  );
  return true;
}
