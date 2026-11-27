// Card t_9ecd4077: the overlord's agents get the pane toolset (pane_open, pane_snapshot, pane_act, pane_lease,
// pane_list) so the main machine's agent can read and drive apps, like a minion's agent already can.
// The agents/*.toml files are owner config, so this only ever ADDS what is missing: an existing file keeps every
// other setting and gets "pane" appended to its toolsets; a missing assist or worker profile is written once.
import fs from "node:fs";
import path from "node:path";

import { upgradeLegacyMaxOutput, upgradeLegacyWindow } from "../../agent-runtime/src/model_table.ts";
import { defaultToolsetsLine } from "./skills_home.ts";

export const PANE_TOOLSET = "pane";
export const ASSIST_PROFILE = "overlord-assist";
export const WORKER_PROFILE = "worker";

export const ASSIST_PERSONA =
  "You are the Trellis assistant on the main machine. Answer briefly and in plain words about the screen the owner is on: " +
  "what to fill in, what a button does, what to do next. You can read and drive the apps open on this machine with the pane tools " +
  "(pane_list, pane_snapshot, pane_act, pane_open): read a page with pane_snapshot, then click or type by ref. Say what you did.";

export const WORKER_PERSONA =
  "You are a Trellis worker on the main machine. Do the task you are given in the app named in it, with the pane tools: " +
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

function writeAtomic(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

export interface EnsureResult {
  /** profile names written or changed */
  changed: string[];
  /** v0.10.2 A1b: one line per old preset upgraded (also appended to audit/config-upgrades.jsonl) */
  notes: string[];
}

const LEGACY_CONTEXT_LINES = [/^[ \t]*budget_ratio[ \t]*=[ \t]*0?\.45[ \t]*(#.*)?\n/m, /^[ \t]*budget_cap[ \t]*=[ \t]*120[_]?000[ \t]*(#.*)?\n/m];

/**
 * v0.10.2 A1b: the 0.45 / 120000 working-budget values the old setup wrote are old presets: dropped, so the profile
 * takes the new defaults (70% of the model's real window, no cap). Any other value is the owner's and stays.
 */
export function dropLegacyContextPreset(text: string): string {
  let out = text;
  for (const re of LEGACY_CONTEXT_LINES) out = out.replace(re, "");
  return out;
}

/**
 * models.toml: a hand-typed window (128000 / 200000) or Claude output cap (4096) for a model the built-in table knows is
 * bigger is an old Welcome preset and is rewritten to the table's value. Returns the new text and one note per change.
 */
export function upgradeModelsText(text: string): { text: string; notes: string[] } {
  const notes: string[] = [];
  const lines = text.split("\n");
  let id = "";
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const head = /^\s*\[model\.(?:"([^"]+)"|([^\]\s]+))\]\s*$/.exec(line);
    if (head) { id = head[1] ?? head[2] ?? ""; continue; }
    if (/^\s*\[/.test(line)) { id = ""; continue; }
    if (!id) continue;
    const m = /^(\s*(context_window|max_output)\s*=\s*)(\d+)(\s*(?:#.*)?)$/.exec(line);
    if (!m) continue;
    const cur = Number(m[3]);
    const next = m[2] === "context_window" ? upgradeLegacyWindow(id, cur) : upgradeLegacyMaxOutput(id, cur);
    if (next === undefined) continue;
    lines[i] = `${m[1]}${next}${m[4]}`;
    notes.push(`models.toml ${id}: ${m[2]} ${cur} was an old preset; the model table says ${next}`);
  }
  return { text: lines.join("\n"), notes };
}

function appendAudit(configDir: string, notes: string[]): void {
  if (notes.length === 0) return;
  const file = path.join(configDir, "audit", "config-upgrades.jsonl");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const ts = new Date().toISOString();
  fs.appendFileSync(file, notes.map((note) => JSON.stringify({ ts, kind: "model_table_upgrade", note })).join("\n") + "\n");
}

/**
 * Runs on every overlord start. overlord.toml and overlord-assist.toml (when they exist) gain the pane toolset;
 * overlord-assist.toml and worker.toml are created when missing (the planner's model is copied). Safe to repeat.
 */
export function ensureOverlordAgentProfiles(configDir: string): EnsureResult {
  const dir = path.join(configDir, "agents");
  const changed: string[] = [];
  const notes: string[] = [];
  const overlordText = readText(path.join(dir, "overlord.toml"));
  const model = overlordText ? (/^\s*model\s*=\s*"([^"]*)"/m.exec(overlordText)?.[1] ?? "") : "";
  const modelLine = model ? [`model = ${JSON.stringify(model)}`] : [];

  const migrate = (name: string, text: string | null): void => {
    if (text === null) return;
    let next = withToolset(text, PANE_TOOLSET);
    const noLegacy = dropLegacyContextPreset(next);
    if (noLegacy !== next) {
      notes.push(`agents/${name}.toml: budget_ratio 0.45 / budget_cap 120000 were old presets; the profile now takes the 70%-of-window defaults`);
      next = noLegacy;
    }
    if (next !== text) {
      writeAtomic(path.join(dir, `${name}.toml`), next);
      changed.push(name);
    }
  };
  migrate("overlord", overlordText);

  const create = (name: string, lines: string[]): void => {
    const file = path.join(dir, `${name}.toml`);
    const text = readText(file);
    if (text === null) {
      writeAtomic(file, lines.join("\n") + "\n");
      changed.push(name);
    } else migrate(name, text);
  };
  create(ASSIST_PROFILE, [`persona = ${JSON.stringify(ASSIST_PERSONA)}`, `role = "assistant"`, ...modelLine, defaultToolsetsLine()]);
  // a worker without a model would only fail its first turn: write it once the planner has one
  if (model || readText(path.join(dir, `${WORKER_PROFILE}.toml`)) !== null) {
    create(WORKER_PROFILE, [`persona = ${JSON.stringify(WORKER_PERSONA)}`, `role = "worker"`, ...modelLine, defaultToolsetsLine()]);
  }

  const modelsFile = path.join(configDir, "models.toml");
  const modelsText = readText(modelsFile);
  if (modelsText !== null) {
    const up = upgradeModelsText(modelsText);
    if (up.notes.length > 0) {
      writeAtomic(`${modelsFile}.bak-${new Date().toISOString().replace(/[:.]/g, "-")}`, modelsText);
      writeAtomic(modelsFile, up.text);
      changed.push("models");
      notes.push(...up.notes);
    }
  }
  try { appendAudit(configDir, notes); } catch { /* the audit note is best effort; the upgrade itself is done */ }
  return { changed, notes };
}
