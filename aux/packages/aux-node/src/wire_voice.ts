// R77 (v0.11.2): the overlord's voice route. The owner's overlord page talks to THIS machine's voice engine (speech stays
// on the node whose page was opened); only text crosses the fleet, as before. Specification references:
// - CHANGELOG.md R77; mission/src/voice/server.ts (the route itself), mission/src/voice/protocol.ts (the frames).
//
// Two mounts, because the overlord has two servers:
//  - HTTP (/mission/api/voice/status, /mission/api/voice/assets/<name>): `http()` goes into the missions chain
//    (missions.ts http(), like wireTailOverlord) that the canvas server serves under /mission/.
//  - WebSocket (/mission/api/voice): the canvas server mounts ONE upgrade handler (panes.ts: browser extension first); it
//    then offers the request to `overlordVoiceUpgrade`, which reaches whichever wireVoiceOverlord is live in this process.
// Who may use it: the front door adds the trellis-login header for a signed-in owner, the same check as the other
// overlord routes (wire_ui_overlord.ts). No login -> E_UNAUTHENTICATED (socket) or 401 (HTTP).
import type http from "node:http";
import type { Duplex } from "node:stream";
import { createVoiceServer, type VoiceServer, type VoiceServerOptions } from "../../mission/src/voice/server.ts";

export type Disposer = () => void | Promise<void>;

export interface VoiceOverlordDeps extends Omit<VoiceServerOptions, "authorize"> {}

export interface VoiceOverlordHandle extends Disposer {
  http(req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean>;
  upgrade(req: http.IncomingMessage, socket: Duplex, head?: Buffer): boolean;
}

/** The owner check of the overlord routes: the trellis-login header the front door adds. */
export function hasOwnerLogin(req: http.IncomingMessage): boolean {
  const raw = req.headers["trellis-login"];
  return typeof raw === "string" && raw.trim() !== "";
}

let live: VoiceServer | null = null;

export function wireVoiceOverlord(deps: VoiceOverlordDeps = {}): VoiceOverlordHandle {
  const server = createVoiceServer({ ...deps, authorize: hasOwnerLogin });
  live = server;
  const dispose = (async () => {
    if (live === server) live = null;
    await server.close();
  }) as VoiceOverlordHandle;
  dispose.http = (req, res) => server.http(req, res);
  dispose.upgrade = (req, socket, head) => server.upgrade(req, socket, head);
  return dispose;
}

/**
 * The canvas server's upgrade chain calls this after the browser extension passed on the request. False when the path is
 * not /mission/api/voice or no overlord voice route is wired in this process (then the socket is destroyed by the chain).
 */
export function overlordVoiceUpgrade(req: http.IncomingMessage, socket: Duplex, head?: Buffer): boolean {
  return live ? live.upgrade(req, socket, head) : false;
}
