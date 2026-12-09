// Registers the MCP servers of the owner's mcp.toml on an agent's tool registry (card t_5bd8cd61; K4 OSV preflight
// ported from Hermes v1.0 tools/mcp/transport.py _query_osv, _osv_classify_entry). The node puts the servers
// (secrets already resolved) in the bus.hello profile as `mcp_servers`; the agent runtime connects after construction,
// so a slow or dead server never delays the first turn, and registers each tool as it appears. The registry lists tools
// per model call, so tools that arrive later are offered from the next call on.

import path from "node:path";
import { scanText } from "@trellis/skills";
import {
  connectMcpServers,
  type McpConnection,
  type McpDescriptionScanner,
  type McpFetch,
  type McpServerConfig,
  type Registry,
} from "@trellis/tools";

export interface McpRuntimeHandle {
  /** Resolves when every server has answered or been skipped. */
  ready: Promise<McpConnection | null>;
  close(): Promise<void>;
}

export interface OsvCacheEntry {
  verdict: string | null;
  softExpiry: number;
  hardExpiry: number;
  isError: boolean;
}

export interface McpRuntimeOptions {
  fetch?: McpFetch;
  osvFetch?: McpFetch;
  osvEndpoint?: string;
  osvTimeoutMs?: number;
  osvCache?: Map<string, OsvCacheEntry>;
  scan?: McpDescriptionScanner;
  /** One call per skipped server (never holds env or header values). */
  onWarn?(msg: string): void;
  lazyThreshold?: number;
}

const OSV_TIMEOUT_MS = 3_000;
const OSV_PINNED_SOFT_TTL_MS = 86_400_000;
const OSV_PINNED_HARD_TTL_MS = 172_800_000;
const OSV_UNPINNED_SOFT_TTL_MS = 3_600_000;
const OSV_UNPINNED_HARD_TTL_MS = 21_600_000;
const OSV_MALWARE_TTL_MS = 86_400_000;
const OSV_ERROR_NEGATIVE_TTL_MS = 60_000;

const ECOSYSTEM_BY_COMMAND: Record<string, string> = {
  npx: "npm",
  "npx.cmd": "npm",
  uvx: "PyPI",
  "uvx.cmd": "PyPI",
  "uvx.exe": "PyPI",
  pipx: "PyPI",
  "pipx.exe": "PyPI",
};

function parseNpmPackage(token: string): { name: string; version?: string } {
  if (token.startsWith("@")) {
    const m = /^(@[^/]+\/[^@]+)(?:@(.+))?$/.exec(token);
    return m ? { name: m[1]!, version: m[2] } : { name: token };
  }
  if (token.includes("@")) {
    const idx = token.lastIndexOf("@");
    const name = token.slice(0, idx);
    const version = token.slice(idx + 1);
    return { name, version: version && version !== "latest" ? version : undefined };
  }
  return { name: token };
}

function parsePypiPackage(token: string): { name: string; version?: string } {
  const m = /^([a-zA-Z0-9._-]+)(?:\[[^\]]*\])?(?:==(.+))?$/.exec(token);
  return m ? { name: m[1]!, version: m[2] } : { name: token };
}

export function extractOsvPackage(cfg: McpServerConfig): { ecosystem: string; name: string; version?: string } | null {
  if (!cfg.command) return null;
  const base = path.basename(cfg.command).toLowerCase();
  const ecosystem = ECOSYSTEM_BY_COMMAND[base];
  if (!ecosystem) return null;
  let pkgToken: string | undefined;
  let takeNext = false;
  for (const arg of cfg.args ?? []) {
    if (typeof arg !== "string") continue;
    if (takeNext) {
      pkgToken = arg;
      break;
    }
    if (arg === "--package" || arg === "-p") {
      takeNext = true;
      continue;
    }
    if (arg.startsWith("--package=")) {
      pkgToken = arg.slice("--package=".length);
      break;
    }
    if (!arg.startsWith("-")) {
      pkgToken = arg;
      break;
    }
  }
  if (!pkgToken) return null;
  const parsed = ecosystem === "npm" ? parseNpmPackage(pkgToken) : parsePypiPackage(pkgToken);
  return parsed.name ? { ecosystem, ...parsed } : null;
}

/** Port of Hermes tools/mcp/transport.py _osv_classify_entry. */
export function osvClassifyEntry(entry: OsvCacheEntry | undefined, now: number): "fresh" | "swr" | "miss" {
  if (!entry) return "miss";
  if (now < entry.softExpiry) return "fresh";
  if (entry.verdict === null && !entry.isError && now < entry.hardExpiry) return "swr";
  return "miss";
}

function osvTtl(verdict: string | null, isError: boolean, pinned: boolean): { soft: number; hard: number } {
  if (isError) return { soft: OSV_ERROR_NEGATIVE_TTL_MS, hard: OSV_ERROR_NEGATIVE_TTL_MS };
  if (verdict !== null) return { soft: OSV_MALWARE_TTL_MS, hard: OSV_MALWARE_TTL_MS };
  return pinned
    ? { soft: OSV_PINNED_SOFT_TTL_MS, hard: OSV_PINNED_HARD_TTL_MS }
    : { soft: OSV_UNPINNED_SOFT_TTL_MS, hard: OSV_UNPINNED_HARD_TTL_MS };
}

/** Port of Hermes tools/mcp/transport.py _query_osv: checks OSV for MAL-* malware advisories. */
export async function queryOsv(
  pkg: { ecosystem: string; name: string; version?: string },
  o: Pick<McpRuntimeOptions, "osvFetch" | "fetch" | "osvEndpoint" | "osvTimeoutMs"> = {},
): Promise<string | null> {
  const fetchFn = o.osvFetch ?? o.fetch ?? (globalThis.fetch as unknown as McpFetch | undefined);
  if (!fetchFn) throw new Error("no fetch available for OSV check");
  const endpoint = o.osvEndpoint ?? process.env.OSV_ENDPOINT ?? "https://api.osv.dev/v1/query";
  const timeoutMs = o.osvTimeoutMs ?? OSV_TIMEOUT_MS;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(new Error("OSV check timeout")), timeoutMs);
  try {
    const payload: Record<string, unknown> = { package: { name: pkg.name, ecosystem: pkg.ecosystem } };
    if (pkg.version) payload.version = pkg.version;
    const res = await fetchFn(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": "kheira-osv-check/1.0" },
      body: JSON.stringify(payload),
      signal: ac.signal,
    });
    if (res.status >= 400) throw new Error(`OSV HTTP ${res.status}`);
    const body = JSON.parse(await res.text()) as { vulns?: Array<{ id?: string; summary?: string }> };
    const malware = (body.vulns ?? []).filter((v) => typeof v.id === "string" && v.id.startsWith("MAL-"));
    if (!malware.length) return null;
    const ids = malware.slice(0, 3).map((m) => m.id).join(", ");
    const summaries = malware.slice(0, 3).map((m) => (m.summary ?? m.id ?? "").slice(0, 100)).join("; ");
    return `BLOCKED: Package '${pkg.name}' (${pkg.ecosystem}) has known malware advisories: ${ids}. Details: ${summaries}`;
  } finally {
    clearTimeout(timer);
  }
}

async function checkServerOsv(cfg: McpServerConfig, o: McpRuntimeOptions, cache: Map<string, OsvCacheEntry>): Promise<boolean> {
  const pkg = extractOsvPackage(cfg);
  if (!pkg) return true;
  const key = `${pkg.ecosystem}\0${pkg.name}\0${pkg.version ?? ""}`;
  const now = Date.now();
  const cached = cache.get(key);
  const state = osvClassifyEntry(cached, now);
  if (state === "fresh" && cached) {
    if (cached.verdict) {
      o.onWarn?.(`mcp server "${cfg.name}" blocked by OSV: ${cached.verdict}`);
      return false;
    }
    return true;
  }
  const runCheck = async () => {
    const verdict = await queryOsv(pkg, o);
    const t = osvTtl(verdict, false, Boolean(pkg.version));
    const ts = Date.now();
    cache.set(key, { verdict, softExpiry: ts + t.soft, hardExpiry: ts + t.hard, isError: false });
    return verdict;
  };
  if (state === "swr") {
    void runCheck().catch(() => {});
    return true;
  }
  try {
    const verdict = await runCheck();
    if (verdict) {
      o.onWarn?.(`mcp server "${cfg.name}" blocked by OSV: ${verdict}`);
      return false;
    }
    return true;
  } catch (e) {
    const t = osvTtl(null, true, Boolean(pkg.version));
    const ts = Date.now();
    cache.set(key, { verdict: null, softExpiry: ts + t.soft, hardExpiry: ts + t.hard, isError: true });
    o.onWarn?.(`mcp server "${cfg.name}" OSV check unreachable (${e instanceof Error ? e.message : String(e)}); starting anyway`);
    return true; // fail open
  }
}

const defaultOsvCache = new Map<string, OsvCacheEntry>();

export function startMcp(registry: Registry, servers: readonly McpServerConfig[] | undefined, o: McpRuntimeOptions = {}): McpRuntimeHandle {
  if (!servers || servers.length === 0) return { ready: Promise.resolve(null), close: async () => {} };
  let conn: McpConnection | null = null;
  let closed = false;
  const cache = o.osvCache ?? (o.osvFetch ? new Map<string, OsvCacheEntry>() : defaultOsvCache);
  const ready = (async () => {
    const allowed: McpServerConfig[] = [];
    for (const cfg of servers) {
      if (await checkServerOsv(cfg, o, cache)) allowed.push(cfg);
    }
    if (closed || allowed.length === 0) return null;
    return connectMcpServers(allowed, {
      fetch: o.fetch,
      onWarn: o.onWarn,
      lazyThreshold: o.lazyThreshold,
      scan: o.scan ?? scanText,
    });
  })()
    .then(async (c) => {
      if (closed) {
        await c.close();
        return null;
      }
      conn = c;
      for (const spec of c.specs) {
        try {
          registry.register(spec);
        } catch {
          try {
            // a server schema the validator cannot compile: offer the tool with a free-form argument object
            registry.register({ ...spec, schema: { type: "object", additionalProperties: true } });
          } catch (e) {
            o.onWarn?.(`mcp tool ${spec.name} skipped: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
      }
      return c;
    })
    .catch((e) => {
      o.onWarn?.(`mcp start failed: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    });
  return {
    ready,
    async close() {
      closed = true;
      await conn?.close();
    },
  };
}
