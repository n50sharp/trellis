// D108f (Kheira v1.0.7): small pure helpers of the bench's --agent run: where the model key comes from, keeping it out of every
// line we print, the token count with its cap, and which model to use. No browser, no network, no aux import.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** The most model tokens one run may use (the agent's turns only; Kheira's own pass and the test runs use none). */
export const DEFAULT_TOKEN_CAP = 400_000;

/** The first non-empty line of a key file, as the demo scripts read it: bare, or NOUS_API_KEY=<key>, with or without quotes. "" when missing or empty. */
export function readKeyFile(path) {
  try {
    if (!path || !existsSync(path)) return "";
    const line = readFileSync(path, "utf8")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l !== "");
    if (!line) return "";
    return line.replace(/^(?:NOUS_API_KEY|EXPLORE_AGENT_KEY)\s*=\s*/, "").replace(/^"(.*)"$/, "$1").trim();
  } catch {
    return "";
  }
}

const set = (v) => (typeof v === "string" && v.trim() !== "" ? v.trim() : "");

/**
 * The model key for the agent's turns. The same place Kheira's demo nodes load it from (the Nous key file of the demo folder), or
 * the environment of this run. Never read from, or written to, the bench's results or logs.
 */
export function resolveAgentKey({ env = process.env, keyFile, home = homedir() } = {}) {
  const fromEnv = set(env.EXPLORE_AGENT_KEY);
  if (fromEnv) return { key: fromEnv, source: "EXPLORE_AGENT_KEY" };
  const fromGiven = readKeyFile(keyFile);
  if (fromGiven) return { key: fromGiven, source: "--agent-key-file" };
  const nous = set(env.NOUS_API_KEY);
  if (nous) return { key: nous, source: "NOUS_API_KEY" };
  const fromDemo = readKeyFile(join(home, "trellis-demo", "secrets", "nous.key"));
  if (fromDemo) return { key: fromDemo, source: "nous.key" };
  return { key: "", source: "" };
}

/** The text with every copy of the key hidden (the key never reaches a log line, a result file or a screen). */
export function scrub(text, key) {
  if (typeof text !== "string" || !key) return text;
  return text.split(key).join("[key hidden]");
}

export function agentNeedsKeyMessage() {
  return "--agent needs a model key and none was found: set EXPLORE_AGENT_KEY, or put the key in the demo folder's secrets/nous.key, or name a file with --agent-key-file (the key is only used for the run and is never written to the results or logs)";
}

/** Counts the model tokens the agent used, and says when the cap is reached. */
export class TokenMeter {
  #cap;
  #u = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  #total = 0;
  constructor(cap = DEFAULT_TOKEN_CAP) {
    this.#cap = cap;
  }
  add(usage) {
    if (!usage || typeof usage !== "object") return;
    const n = (v) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
    this.#u.input += n(usage.input);
    this.#u.output += n(usage.output);
    this.#u.cacheRead += n(usage.cacheRead);
    this.#u.cacheWrite += n(usage.cacheWrite);
    this.#total += n(usage.totalTokens) || n(usage.input) + n(usage.output) + n(usage.cacheRead) + n(usage.cacheWrite);
  }
  get total() {
    return this.#total;
  }
  get cap() {
    return this.#cap;
  }
  get exceeded() {
    return this.#total >= this.#cap;
  }
  summary() {
    return { ...this.#u, total: this.#total, cap: this.#cap, capHit: this.exceeded };
  }
}

const ZERO_COST = { input: 0, output: 0, cache_read: 0, cache_write: 0 };

/** The provider and model of the agent's turns, from the provider presets a Kheira node offers (default: the preset marked default and its first model). */
export function pickModel(presets, { provider, model } = {}) {
  const list = Array.isArray(presets) ? presets : [];
  const p = provider ? list.find((x) => x.id === provider) : (list.find((x) => x.default) ?? list[0]);
  if (!p) throw new Error(provider ? `no model provider named "${provider}" (known: ${list.map((x) => x.id).join(", ") || "none"})` : "no model provider is set up");
  const known = model ? p.models?.find((m) => m.id === model) : p.models?.[0];
  const id = model || known?.id;
  if (!id) throw new Error(`the provider "${p.id}" has no model to start with: name one with --agent-model`);
  return {
    provider: p.id,
    base_url: p.base_url,
    api: p.api,
    key_header: p.key_header,
    key_scheme: p.key_scheme,
    model: id,
    context_window: known?.context_window ?? 131072,
    max_output: known?.max_output ?? 8192,
    cost: known?.cost ?? { ...ZERO_COST },
  };
}
