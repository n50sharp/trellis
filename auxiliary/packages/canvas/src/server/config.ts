// Canvas socket and aux config resolution (specs/008-app-control-slice; docs/spec/05-design.md section 8).

import fs from "node:fs";
import path from "node:path";

export const DEFAULT_LINUX_AUX_CONFIG = "/etc/trellis/aux";
export const DEFAULT_LINUX_CANVAS_SOCKET = "/run/trellis/aux/canvas.sock";
export const DEFAULT_WINDOWS_CANVAS_PIPE = "\\\\.\\pipe\\trellis-canvas";
export const DEFAULT_LINUX_CORE_SOCKET = "/run/trellis/core/aux.sock";
export const DEFAULT_WINDOWS_CORE_PIPE = "\\\\.\\pipe\\trellis-core-aux";

const WINDOWS_PIPE_RE = /^\\\\[.?]\\pipe\\[^\\]+/;

export function isWindowsPipePath(p: string): boolean {
  return WINDOWS_PIPE_RE.test(p);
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

/**
 * Read `[canvas] socket = "..."` (or top-level `canvas_socket = "..."`) from `<configDir>/aux.toml`.
 */
export function readCanvasSocketFromAuxConfig(configDir: string): string | undefined {
  const filePath = path.join(configDir, "aux.toml");
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }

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
 * 3. `aux.toml` `[canvas].socket` (or `canvas_socket`) in `configDir`
 * 4. Platform default (`/run/trellis/aux/canvas.sock` or `\\.\pipe\trellis-canvas`)
 */
export function resolveCanvasSocketPath(opts: { socketPath?: string; configDir?: string } = {}): string {
  const explicit = opts.socketPath?.trim();
  if (explicit) return explicit;

  const fromEnv = process.env.TRELLIS_CANVAS_SOCKET?.trim();
  if (fromEnv) return fromEnv;

  const configDir = resolveAuxConfigDir(opts.configDir);
  const fromConfig = readCanvasSocketFromAuxConfig(configDir);
  if (fromConfig) return fromConfig;

  return process.platform === "win32" ? DEFAULT_WINDOWS_CANVAS_PIPE : DEFAULT_LINUX_CANVAS_SOCKET;
}
