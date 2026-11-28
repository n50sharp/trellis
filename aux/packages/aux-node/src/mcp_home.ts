// R24 C1 (card t_5bd8cd61): the owner's MCP servers. <config>/mcp.toml lists them; the node reads the file, resolves
// secret references from the vault and puts the servers in each agent's bus.hello profile (`mcp_servers`); the agent
// runtime connects (agent-runtime/src/mcp_runtime.ts) and offers their tools as mcp__<server>__<tool>.
//
//   [servers.git]                       # stdio
//   command = "uvx"
//   args = ["mcp-server-git"]
//   [servers.git.env]
//   GITHUB_TOKEN = "${vault:github_token}"
//
//   [servers.docs]                      # http (streamable) or sse
//   url = "https://docs.example/mcp"
//   [servers.docs.headers]
//   Authorization = "Bearer ${vault:docs_token}"
//
// A value may hold `${vault:NAME}` anywhere; it is replaced by the secret NAME. The secret value is only ever in the
// profile sent to the agent and in the server's environment / headers: never in a log, error or ledger payload. A
// server whose secret cannot be resolved, or whose entry is malformed, is skipped with one message (not the whole file).

import fs from "node:fs";
import path from "node:path";
import type { McpServerConfig } from "../../tools/src/mcp.ts";
import { parseTomlSubset } from "./config.ts";

export interface LoadedMcp {
  servers: McpServerConfig[];
  /** One text per skipped server or unreadable file; never holds a secret value. */
  errors: string[];
}

/** Looks a vault secret up by name; undefined when it does not exist. */
export type SecretResolver = (name: string) => string | undefined;

const REF = /\$\{vault:([A-Za-z0-9_.-]{1,128})\}/g;

/**
 * Default resolver: the node's environment, `TRELLIS_VAULT_<NAME>` (name upper-cased, non-alphanumerics as `_`), which
 * is how the service manager hands unsealed vault entries to the node. The core has no call that returns a secret
 * value to the aux, so a deployment that wants another source passes its own resolver to `loadMcpServers`.
 */
export const envSecretResolver: SecretResolver = (name) => {
  const v = process.env[`TRELLIS_VAULT_${name.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`];
  return v === undefined || v === "" ? undefined : v;
};

export function mcpTomlPath(configDir: string): string {
  return path.join(configDir, "mcp.toml");
}

function substitute(v: string, resolve: SecretResolver, missing: Set<string>): string {
  return v.replace(REF, (_m, name: string) => {
    const s = resolve(name);
    if (s === undefined) {
      missing.add(name);
      return "";
    }
    return s;
  });
}

function strMap(v: unknown, what: string, resolve: SecretResolver, missing: Set<string>): Record<string, string> | undefined {
  if (v === undefined) return undefined;
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error(`${what} must be a table of strings`);
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (typeof val !== "string") throw new Error(`${what}.${k} must be a string`);
    out[k] = substitute(val, resolve, missing);
  }
  return out;
}

/** Parses the `servers` of an already parsed mcp.toml. Pure; the secret resolver is the only outside input. */
export function parseMcpServers(parsed: Record<string, unknown>, resolve: SecretResolver): LoadedMcp {
  const servers: McpServerConfig[] = [];
  const errors: string[] = [];
  const table = parsed.servers;
  if (table === undefined) return { servers, errors };
  if (!table || typeof table !== "object" || Array.isArray(table)) return { servers, errors: ["mcp.toml: servers must be tables like [servers.name]"] };
  for (const [name, raw] of Object.entries(table as Record<string, unknown>)) {
    try {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("must be a table");
      const t = raw as Record<string, unknown>;
      if (t.enabled === false) continue;
      const missing = new Set<string>();
      const cfg: McpServerConfig = { name };
      if (typeof t.command === "string" && t.command) {
        cfg.command = t.command;
        cfg.transport = "stdio";
        if (t.args !== undefined) {
          if (!Array.isArray(t.args) || t.args.some((a) => typeof a !== "string")) throw new Error("args must be an array of strings");
          cfg.args = (t.args as string[]).map((a) => substitute(a, resolve, missing));
        }
        const env = strMap(t.env, "env", resolve, missing);
        if (env) cfg.env = env;
        if (typeof t.cwd === "string") cfg.cwd = t.cwd;
      } else if (typeof t.url === "string" && t.url) {
        if (!/^https?:\/\//i.test(t.url)) throw new Error("url must be http or https");
        cfg.url = t.url;
        cfg.transport = t.transport === "sse" ? "sse" : "http";
        const headers = strMap(t.headers, "headers", resolve, missing);
        if (headers) cfg.headers = headers;
      } else {
        throw new Error("needs `command` (stdio) or `url` (http / sse)");
      }
      if (typeof t.connect_timeout_ms === "number" && t.connect_timeout_ms > 0) cfg.connect_timeout_ms = t.connect_timeout_ms;
      if (missing.size) throw new Error(`secret ${[...missing].map((n) => `"${n}"`).join(", ")} not found in the vault`);
      servers.push(cfg);
    } catch (e) {
      errors.push(`mcp server "${name}" skipped: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return { servers, errors };
}

/** Reads <configDir>/mcp.toml. A missing file is no servers; an unreadable one is one error and no servers. Never throws. */
export function loadMcpServers(configDir: string | undefined, resolve: SecretResolver = envSecretResolver): LoadedMcp {
  if (!configDir) return { servers: [], errors: [] };
  let text: string;
  try {
    text = fs.readFileSync(mcpTomlPath(configDir), "utf8");
  } catch {
    return { servers: [], errors: [] };
  }
  try {
    return parseMcpServers(parseTomlSubset(text), resolve);
  } catch (e) {
    return { servers: [], errors: [`mcp.toml unreadable: ${e instanceof Error ? e.message : String(e)}`] };
  }
}

/**
 * At node start: reads mcp.toml once and reports each problem once through `onError` (never a secret value).
 * Returns the servers that will be offered, for the start-up log line.
 */
export function prepareMcpHome(configDir: string | undefined, onError: (err: unknown) => void, resolve?: SecretResolver): McpServerConfig[] {
  const r = loadMcpServers(configDir, resolve);
  for (const e of r.errors) onError(new Error(e));
  return r.servers;
}
