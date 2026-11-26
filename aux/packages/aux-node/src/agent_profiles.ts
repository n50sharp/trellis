// Card t_9ecd4077: the overlord's agents get the pane toolset (pane_open, pane_snapshot, pane_act, pane_lease,
// pane_list) so the main machine's agent can read and drive apps, like a minion's agent already can.
// The agents/*.toml files are owner config, so this only ever ADDS what is missing: an existing file keeps every
// other setting and gets "pane" appended to its toolsets; a missing assist or worker profile is written once.
import fs from "node:fs";
import path from "node:path";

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
}

/**
 * Runs on every overlord start. overlord.toml and overlord-assist.toml (when they exist) gain the pane toolset;
 * overlord-assist.toml and worker.toml are created when missing (the planner's model is copied). Safe to repeat.
 */
export function ensureOverlordAgentProfiles(configDir: string): EnsureResult {
  const dir = path.join(configDir, "agents");
  const changed: string[] = [];
  const overlordText = readText(path.join(dir, "overlord.toml"));
  const model = overlordText ? (/^\s*model\s*=\s*"([^"]*)"/m.exec(overlordText)?.[1] ?? "") : "";
  const modelLine = model ? [`model = ${JSON.stringify(model)}`] : [];

  const migrate = (name: string, text: string | null): void => {
    if (text === null) return;
    const next = withToolset(text, PANE_TOOLSET);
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
  create(ASSIST_PROFILE, [`persona = ${JSON.stringify(ASSIST_PERSONA)}`, `role = "assistant"`, ...modelLine, `toolsets = ["memory", "history", "pane"]`]);
  // a worker without a model would only fail its first turn: write it once the planner has one
  if (model || readText(path.join(dir, `${WORKER_PROFILE}.toml`)) !== null) {
    create(WORKER_PROFILE, [`persona = ${JSON.stringify(WORKER_PERSONA)}`, `role = "worker"`, ...modelLine, `toolsets = ["memory", "history", "pane"]`]);
  }
  return { changed };
}
