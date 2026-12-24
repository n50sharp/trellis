// Canvas socket and aux config resolution (specs/008-app-control-slice; docs/spec/05-design.md section 8;
// docs/v1.5.0/ax13-linux-folders.md 5.2 and 5.9 for the settings folder and auxiliary.toml, or their old names).

import fs from "node:fs";
import path from "node:path";

export const DEFAULT_LINUX_AUX_CONFIG = "/etc/trellis/auxiliary";
const OLD_LINUX_AUX_CONFIG = "/etc/trellis/aux";
export const DEFAULT_LINUX_CANVAS_SOCKET = "/run/trellis/auxiliary/canvas.sock";
export const DEFAULT_WINDOWS_CANVAS_PIPE = "\\\\.\\pipe\\trellis-canvas";
export const DEFAULT_LINUX_CORE_SOCKET = "/run/trellis/core/aux.sock";
export const DEFAULT_WINDOWS_CORE_PIPE = "\\\\.\\pipe\\trellis-core-aux";

const WINDOWS_PIPE_RE = /^\\\\[.?]\\pipe\\[^\\]+/;

export function isWindowsPipePath(p: string): boolean {
  return WINDOWS_PIPE_RE.test(p);
}

/** What a test gives in place of this machine: the system, its variables, and what is on disk. */
export interface DefaultDirOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  exists?: (p: string) => boolean;
  holdsFile?: (dir: string) => boolean;
}

/** Whether `dir` holds a file, at any depth. A missing folder holds none, and neither does one with only empty folders. */
function holdsFile(dir: string): boolean {
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    return entries.some((e) => !e.isDirectory()) || entries.some((e) => holdsFile(path.join(dir, e.name)));
  } catch {
    return false;
  }
}

/** The argument, env TRELLIS_AUX_CONFIG, else the new folder when it holds a file, else the old one when it exists, else the new one. */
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

export function resolveCoreEndpoint(override?: string): string {
  const fromArg = override?.trim();
  if (fromArg) return fromArg;

  const fromEnv = process.env.TRELLIS_CORE_SOCKET?.trim();
  if (fromEnv) return fromEnv;

  return process.platform === "win32" ? DEFAULT_WINDOWS_CORE_PIPE : DEFAULT_LINUX_CORE_SOCKET;
}

function unquoteTomlString(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length < 2) return null;
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      return JSON.parse(trimmed) as string;
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1);
  }
  return null;
}

function stripTomlComment(line: string): string {
  let inDouble = false;
  let inSingle = false;
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inDouble) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inDouble = false;
      }
      continue;
    }
    if (inSingle) {
      if (ch === "'") inSingle = false;
      continue;
    }
    if (ch === '"') inDouble = true;
    else if (ch === "'") inSingle = true;
    else if (ch === "#") return line.slice(0, i);
  }
  return line;
}

function readIfThere(file: string): string | undefined {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
}

/**
 * Read `[canvas] socket = "..."` (or top-level `canvas_socket = "..."`) from `<configDir>/auxiliary.toml`,
 * else from the old `<configDir>/aux.toml`.
 */
export function readCanvasSocketFromAuxConfig(configDir: string): string | undefined {
  const raw = readIfThere(path.join(configDir, "auxiliary.toml")) ?? readIfThere(path.join(configDir, "aux.toml"));
  if (raw === undefined) return undefined;

  let section = "";
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = stripTomlComment(rawLine).trim();
    if (!line) continue;
    if (line.startsWith("[") && line.endsWith("]")) {
      section = line.slice(1, -1).trim();
      continue;
    }
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    const val = unquoteTomlString(line.slice(eq + 1));
    if (val === null) continue;
    if (section === "canvas" && key === "socket" && val.trim()) {
      return val.trim();
    }
    if (section === "" && key === "canvas_socket" && val.trim()) {
      return val.trim();
    }
  }
  return undefined;
}

/**
 * Resolve the overlord aux canvas socket path:
 * 1. Explicit option `socketPath`
 * 2. `TRELLIS_CANVAS_SOCKET` env var
 * 3. `auxiliary.toml` `[canvas].socket` (or `canvas_socket`) in `configDir`
 * 4. `canvas.sock` in `socketDir`, the folder of the aux socket (Linux only; docs/v1.5.0/ax13-linux-folders.md 5.3)
 * 5. Platform default (`/run/trellis/auxiliary/canvas.sock` or `\\.\pipe\trellis-canvas`)
 */
export function resolveCanvasSocketPath(opts: { socketPath?: string; configDir?: string; socketDir?: string } = {}): string {
  const explicit = opts.socketPath?.trim();
  if (explicit) return explicit;

  const fromEnv = process.env.TRELLIS_CANVAS_SOCKET?.trim();
  if (fromEnv) return fromEnv;

  const configDir = resolveAuxConfigDir(opts.configDir);
  const fromConfig = readCanvasSocketFromAuxConfig(configDir);
  if (fromConfig) return fromConfig;

  if (process.platform === "win32") return DEFAULT_WINDOWS_CANVAS_PIPE;
  return opts.socketDir ? path.join(opts.socketDir, "canvas.sock") : DEFAULT_LINUX_CANVAS_SOCKET;
}
