// Connection to the trellis-aux local API (aux.v1) and core.v1 admin endpoint for the `trellis` CLI.
// Specification references:
// - schema/v1/aux-api.json transport.aux_socket (Linux /run/trellis/auxiliary/aux.sock, until 1.4.7 /run/trellis/aux/aux.sock;
//   Windows \\.\pipe\trellis-aux; env TRELLIS_AUX_SOCKET override)
// - docs/v1.5.0/ax13-linux-folders.md L3 and 5.7
// - docs/spec/05-design.md section 2.1 (admin endpoint: Linux /run/trellis/core/admin.sock,
//   Windows \\.\pipe\trellis-core-admin; env TRELLIS_ADMIN_SOCKET override; JSON-RPC 2.0, LF framing)
//   via @trellis/aux-sdk JsonRpcPeer

import fs from "node:fs";
import net from "node:net";

import { JsonRpcPeer } from "@trellis/aux-sdk";

export const DEFAULT_LINUX_AUX_SOCKET = "/run/trellis/auxiliary/aux.sock";
const OLD_LINUX_AUX_SOCKET = "/run/trellis/aux/aux.sock";
export const DEFAULT_WINDOWS_AUX_PIPE = "\\\\.\\pipe\\trellis-aux";

export const DEFAULT_LINUX_ADMIN_SOCKET = "/run/trellis/core/admin.sock";
export const DEFAULT_WINDOWS_ADMIN_PIPE = "\\\\.\\pipe\\trellis-core-admin";

/** Exit code when the CLI cannot reach trellis-aux at all. */
export const EXIT_CONNECT = 3;

export const NOT_RUNNING_MESSAGE = "trellis-aux is not running or you are not root/Administrator";
export const ADMIN_FORBIDDEN_MESSAGE = "the admin endpoint needs root/Administrator (sudo trellis ...)";

export function resolveAuxSocket(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  exists: (p: string) => boolean = fs.existsSync,
): string {
  const fromEnv = env.TRELLIS_AUX_SOCKET?.trim();
  if (fromEnv) return fromEnv;
  if (platform === "win32") return DEFAULT_WINDOWS_AUX_PIPE;
  // A machine with the old starter still serves the old folder
  return !exists(DEFAULT_LINUX_AUX_SOCKET) && exists(OLD_LINUX_AUX_SOCKET) ? OLD_LINUX_AUX_SOCKET : DEFAULT_LINUX_AUX_SOCKET;
}

export function resolveAdminEndpoint(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  const fromEnv = env.TRELLIS_ADMIN_SOCKET?.trim();
  if (fromEnv) return fromEnv;
  return platform === "win32" ? DEFAULT_WINDOWS_ADMIN_PIPE : DEFAULT_LINUX_ADMIN_SOCKET;
}

/** Raised when the aux socket or pipe cannot be opened (missing, refused, or access denied). */
export class AuxConnectError extends Error {
  readonly endpoint: string;
  readonly osCode: string | undefined;

  constructor(endpoint: string, cause: unknown) {
    const osCode = (cause as NodeJS.ErrnoException | undefined)?.code;
    super(
      `cannot connect to ${endpoint}: ${NOT_RUNNING_MESSAGE}` + (osCode ? ` (${osCode})` : ""),
      { cause },
    );
    this.name = "AuxConnectError";
    this.endpoint = endpoint;
    this.osCode = osCode;
  }
}

/** Raised when the core admin socket or pipe cannot be opened (missing, refused, or access denied). */
export class AdminConnectError extends Error {
  readonly endpoint: string;
  readonly osCode: string | undefined;

  constructor(endpoint: string, cause: unknown) {
    const osCode = (cause as NodeJS.ErrnoException | undefined)?.code;
    super(
      `cannot connect to ${endpoint}: ${ADMIN_FORBIDDEN_MESSAGE}` + (osCode ? ` (${osCode})` : ""),
      { cause },
    );
    this.name = "AdminConnectError";
    this.endpoint = endpoint;
    this.osCode = osCode;
  }
}

async function connectPeer(
  endpoint: string,
  wrapError: (endpoint: string, err: unknown) => Error,
): Promise<JsonRpcPeer> {
  const socket = await new Promise<net.Socket>((resolve, reject) => {
    const s = net.createConnection({ path: endpoint });
    const onError = (err: Error): void => {
      s.destroy();
      reject(wrapError(endpoint, err));
    };
    s.once("error", onError);
    s.once("connect", () => {
      s.removeListener("error", onError);
      resolve(s);
    });
  });
  return new JsonRpcPeer(socket);
}

export async function connectAux(endpoint: string = resolveAuxSocket()): Promise<JsonRpcPeer> {
  return connectPeer(endpoint, (ep, err) => new AuxConnectError(ep, err));
}

export async function connectAdmin(endpoint: string = resolveAdminEndpoint()): Promise<JsonRpcPeer> {
  return connectPeer(endpoint, (ep, err) => new AdminConnectError(ep, err));
}
