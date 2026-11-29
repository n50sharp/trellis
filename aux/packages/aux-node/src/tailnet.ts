// Tailnet identity and serve helpers for minion remote access (R52).
// Reads `tailscale status --json` (Self.DNSName, Self.TailscaleIPs) with a long-lived cache,
// and publishes `http://127.0.0.1:<port>` via `tailscale serve --bg --https=<port>` at start.
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { parseTomlSubset } from "./config.ts";
import { isValidPageUrl } from "./fleet_status.ts";

export interface TailnetIdentity {
  dnsName?: string;
  ips: string[];
}

export interface TailnetIdentityCache {
  get(): Promise<TailnetIdentity>;
  hosts(port: number): Promise<Set<string>>;
}

const DEFAULT_CACHE_MS = 5 * 60_000;
const CLI_TIMEOUT_MS = 3_000;

export function resolveTailscaleBin(opts?: {
  platform?: string;
  env?: NodeJS.ProcessEnv;
  exists?: (p: string) => boolean;
}): string {
  const platform = opts?.platform ?? process.platform;
  if (platform !== "win32") return "tailscale";
  const env = opts?.env ?? process.env;
  const exists = opts?.exists ?? fs.existsSync;
  const candidates = [
    env.ProgramFiles ? path.win32.join(env.ProgramFiles, "Tailscale", "tailscale.exe") : "",
    env.ProgramW6432 ? path.win32.join(env.ProgramW6432, "Tailscale", "tailscale.exe") : "",
    "C:\\Program Files\\Tailscale\\tailscale.exe",
  ].filter(Boolean);
  for (const p of candidates) {
    if (exists(p)) return p;
  }
  return "tailscale.exe";
}

export function parseTailscaleStatus(raw: string): TailnetIdentity {
  try {
    const parsed = JSON.parse(raw) as { Self?: { DNSName?: unknown; TailscaleIPs?: unknown } } | null;
    const self = parsed?.Self;
    const rawDns = typeof self?.DNSName === "string" ? self.DNSName.trim().replace(/\.+$/, "").toLowerCase() : "";
    const ips = Array.isArray(self?.TailscaleIPs)
      ? self.TailscaleIPs.filter((x): x is string => typeof x === "string" && x.trim() !== "").map((x) => x.trim().toLowerCase())
      : [];
    return { ...(rawDns ? { dnsName: rawDns } : {}), ips };
  } catch {
    return { ips: [] };
  }
}

export function execTailscale(
  bin: string,
  args: string[],
  timeoutMs = CLI_TIMEOUT_MS,
): Promise<{ ok: boolean; stdout: string; missing?: boolean; error?: string }> {
  return new Promise((resolve) => {
    execFile(bin, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout, stderr) => {
      if (!err) {
        resolve({ ok: true, stdout: typeof stdout === "string" ? stdout : "" });
        return;
      }
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        resolve({ ok: false, stdout: "", missing: true });
        return;
      }
      const msg = (typeof stderr === "string" && stderr.trim()) || err.message || String(err);
      resolve({ ok: false, stdout: "", error: msg });
    });
  });
}

async function defaultReadStatus(): Promise<string | null> {
  const res = await execTailscale(resolveTailscaleBin(), ["status", "--json"]);
  return res.ok ? res.stdout : null;
}

export function createTailnetIdentity(opts?: {
  cacheMs?: number;
  now?: () => number;
  readStatus?: () => Promise<string | null>;
}): TailnetIdentityCache {
  const cacheMs = opts?.cacheMs ?? DEFAULT_CACHE_MS;
  const now = opts?.now ?? Date.now;
  const readStatus = opts?.readStatus ?? defaultReadStatus;
  let cached: TailnetIdentity = { ips: [] };
  let lastAt = -Infinity;
  let inflight: Promise<TailnetIdentity> | null = null;

  const get = async (): Promise<TailnetIdentity> => {
    if (now() - lastAt < cacheMs) return cached;
    inflight ??= readStatus()
      .then((raw) => {
        cached = raw ? parseTailscaleStatus(raw) : { ips: [] };
        lastAt = now();
        return cached;
      })
      .catch(() => {
        lastAt = now();
        return cached;
      })
      .finally(() => {
        inflight = null;
      });
    return inflight;
  };

  const hosts = async (port: number): Promise<Set<string>> => {
    const id = await get();
    const out = new Set<string>();
    if (id.dnsName) {
      out.add(id.dnsName);
      out.add(`${id.dnsName}:${port}`);
    }
    for (const ip of id.ips) {
      if (ip.includes(":")) {
        out.add(`[${ip}]`);
        out.add(`[${ip}]:${port}`);
        out.add(ip);
      } else {
        out.add(ip);
        out.add(`${ip}:${port}`);
      }
    }
    return out;
  };

  return { get, hosts };
}

export function buildServeArgs(port: number): string[] {
  return ["serve", "--bg", `--https=${port}`, `http://127.0.0.1:${port}`];
}

export function isTailnetServeEnabled(configDir?: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const rawEnv = env.TRELLIS_MINION_TAILNET?.trim().toLowerCase();
  if (rawEnv === "0" || rawEnv === "false" || rawEnv === "off") return false;
  if (!configDir) return true;
  try {
    const table = parseTomlSubset(fs.readFileSync(path.join(configDir, "aux.toml"), "utf8")).minion_pages as
      | Record<string, unknown>
      | undefined;
    if (!table || typeof table !== "object") return true;
    if (table.tailnet === false || table.tailnet_serve === false || table.tailscale_serve === false) return false;
  } catch {
    /* no aux.toml */
  }
  return true;
}

/** Configured public page URL: env TRELLIS_MINION_PAGE_URL wins over aux.toml [minion_pages] page_url (D30). */
export function readConfiguredPageUrl(
  configDir: string | undefined,
  env: NodeJS.ProcessEnv,
  onWarn?: (msg: string) => void,
): string | undefined {
  let raw: unknown = env.TRELLIS_MINION_PAGE_URL?.trim() || undefined;
  let source = "TRELLIS_MINION_PAGE_URL";
  if (raw === undefined && configDir) {
    try {
      const table = parseTomlSubset(fs.readFileSync(path.join(configDir, "aux.toml"), "utf8")).minion_pages as
        | Record<string, unknown>
        | undefined;
      if (table && typeof table === "object" && table.page_url !== undefined) {
        raw = table.page_url;
        source = "aux.toml [minion_pages] page_url";
      }
    } catch {
      /* no aux.toml */
    }
  }
  if (raw === undefined || raw === "") return undefined;
  if (!isValidPageUrl(raw)) {
    onWarn?.(`ignoring invalid ${source}; it must be an http(s) URL such as https://host.tailnet.ts.net:4480/mission/`);
    return undefined;
  }
  return raw.trim();
}

export async function publishMinionPage(opts: {
  port: number;
  configDir?: string;
  env?: NodeJS.ProcessEnv;
  exec?: (bin: string, args: string[]) => Promise<{ ok: boolean; missing?: boolean; error?: string }>;
  readStatus?: () => Promise<string | null>;
  onWarn?: (msg: string) => void;
}): Promise<{ served: boolean; url?: string; configured?: boolean }> {
  const configured = readConfiguredPageUrl(opts.configDir, opts.env ?? process.env, opts.onWarn);
  if (configured) return { served: false, url: configured, configured: true };
  if (!isTailnetServeEnabled(opts.configDir, opts.env)) return { served: false };
  const bin = resolveTailscaleBin({ env: opts.env });
  const run = opts.exec ?? ((b, args) => execTailscale(b, args, 8_000));
  const res = await run(bin, buildServeArgs(opts.port));
  if (!res.ok) {
    if (!res.missing) {
      opts.onWarn?.(`tailscale serve failed; minion page stays local-only: ${res.error ?? "unknown error"}`);
    }
    return { served: false };
  }
  const raw = await (opts.readStatus ?? defaultReadStatus)().catch(() => null);
  const id = raw ? parseTailscaleStatus(raw) : { ips: [] };
  if (!id.dnsName) {
    opts.onWarn?.(
      "tailscale serve ok but no DNS name could be read, so the Team page gets no Open Trellis link; set [minion_pages] page_url = \"https://<host>.<tailnet>.ts.net:<port>/mission/\" in aux.toml (or TRELLIS_MINION_PAGE_URL)",
    );
    return { served: true };
  }
  return { served: true, url: `https://${id.dnsName}:${opts.port}/mission/` };
}
