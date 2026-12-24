// Release version resolution for GET /mission/api/version (docs/spec/05-design.md 2.2, 9).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { CoreClient } from "@trellis/aux-sdk";

export interface VersionBuildInfo {
  core_version: string;
  aux_version: string;
  source: "core.hello" | "release.state" | "aux.manifest" | "none";
}

export interface VersionInfo {
  version: string;
  build: VersionBuildInfo;
}

export interface VersionResolverOptions {
  /** Override core.hello for tests. */
  hello?: () => Promise<{ core_version?: string; aux_version?: string }>;
  /** Core socket/pipe override; pass null to skip core.hello. */
  coreEndpoint?: string | null;
  /** Node state dir; used to locate the release state (readReleaseStateVersion). */
  stateDir?: string;
  /** Override aux bundle manifest.json path. */
  manifestPath?: string;
}

const DEFAULT_LINUX_CORE_SOCKET = "/run/trellis/core/aux.sock";
const DEFAULT_WINDOWS_CORE_PIPE = "\\\\.\\pipe\\trellis-core-aux";
const AUX_MANIFEST_CANDIDATES = [
  "../../../../manifest.json",
  "../../../../../manifest.json",
] as const;

/** Resolves the aux bundle manifest.json from either repo (packages/) or bundle (node_modules/@trellis/) layout. */
export function defaultAuxManifestPath(baseUrl: string | URL = import.meta.url): string {
  for (const rel of AUX_MANIFEST_CANDIDATES) {
    const candidate = path.resolve(fileURLToPath(new URL(rel, baseUrl)));
    if (fs.existsSync(candidate)) return candidate;
  }
  return path.resolve(fileURLToPath(new URL(AUX_MANIFEST_CANDIDATES[0], baseUrl)));
}

function normalizeVersion(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw.trim().replace(/^v(?=\d)/i, "");
}

function defaultCoreEndpoint(): string {
  const fromEnv = process.env.TRELLIS_CORE_SOCKET?.trim();
  if (fromEnv) return fromEnv;
  return process.platform === "win32" ? DEFAULT_WINDOWS_CORE_PIPE : DEFAULT_LINUX_CORE_SOCKET;
}

async function queryCoreHello(
  opts: VersionResolverOptions,
): Promise<{ core_version?: string; aux_version?: string } | null> {
  if (opts.hello) {
    try {
      return await opts.hello();
    } catch {
      return null;
    }
  }
  if (opts.coreEndpoint === null) return null;
  const endpoint = opts.coreEndpoint?.trim() || defaultCoreEndpoint();
  if (process.platform !== "win32" && !fs.existsSync(endpoint)) {
    return null;
  }
  const client = new CoreClient({ endpoint, clientVersion: "0.0.0", defaultTimeoutMs: 800 });
  try {
    return await client.hello({ api: ["core.v1"] }, { timeoutMs: 800 });
  } catch {
    return null;
  } finally {
    await client.close().catch(() => {});
  }
}

/**
 * The active slot's version in the release state: auxiliary/state.json beside the state folder, else the old aux/state.json,
 * else state.json itself beside it (on Linux the state folder is inside the slots folder: docs/v1.5.0/ax13-linux-folders.md L2).
 */
function readReleaseStateVersion(stateDir: string | undefined): string {
  if (!stateDir) return "";
  const parent = path.dirname(path.resolve(stateDir));
  const stateFile = ["auxiliary", "aux", "."].map((d) => path.join(parent, d, "state.json")).find((f) => fs.existsSync(f));
  if (!stateFile) return "";
  try {
    const raw = JSON.parse(fs.readFileSync(stateFile, "utf8")) as {
      current?: string;
      slots?: Record<string, { version?: string }>;
    };
    const slot = typeof raw.current === "string" ? raw.slots?.[raw.current] : undefined;
    return normalizeVersion(slot?.version);
  } catch {
    return "";
  }
}

function readAuxManifestVersion(manifestPath: string): string {
  try {
    const raw = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
      kind?: string;
      version?: string;
    };
    if (raw.kind !== "aux") return "";
    return normalizeVersion(raw.version);
  } catch {
    return "";
  }
}

/**
 * Resolves the running Trellis release version from core.hello, release state
 * (readReleaseStateVersion), or the aux bundle manifest.json.
 */
export async function resolveReleaseVersion(opts: VersionResolverOptions = {}): Promise<VersionInfo> {
  const hello = await queryCoreHello(opts);
  const coreVer = normalizeVersion(hello?.core_version);
  const auxVer = normalizeVersion(hello?.aux_version);

  if (auxVer && auxVer !== "dev") {
    return {
      version: auxVer,
      build: { core_version: coreVer, aux_version: auxVer, source: "core.hello" },
    };
  }
  if (coreVer && coreVer !== "dev") {
    return {
      version: coreVer,
      build: { core_version: coreVer, aux_version: auxVer, source: "core.hello" },
    };
  }

  const stateVer = readReleaseStateVersion(opts.stateDir);
  if (stateVer) {
    return {
      version: stateVer,
      build: { core_version: coreVer, aux_version: stateVer, source: "release.state" },
    };
  }

  const manifestVer = readAuxManifestVersion(opts.manifestPath ?? defaultAuxManifestPath());
  if (manifestVer) {
    return {
      version: manifestVer,
      build: { core_version: coreVer, aux_version: manifestVer, source: "aux.manifest" },
    };
  }

  return {
    version: "",
    build: { core_version: coreVer || "dev", aux_version: "", source: "none" },
  };
}
