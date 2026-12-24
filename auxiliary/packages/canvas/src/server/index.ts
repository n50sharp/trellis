// @trellis/canvas server: HTTP server on the overlord aux canvas socket serving static/,
// GET /api/panes, GET /api/<node>/<pane>/steps, and GET /<node>/<pane>/stream
// (specs/008-app-control-slice design decisions 4, 5, 11; docs/spec/05-design.md 10.7).
// mountMissionRoutes: spec 009 wave-0 hook (specs/009-missions/tasks.md O9d) for the /mission/ routes.

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { sendStaticFile } from "../../../mission/src/web/static_send.ts";
import { PaneOverlayCache } from "./cache.ts";
import { isWindowsPipePath, resolveCanvasSocketPath, resolveCoreEndpoint } from "./config.ts";
import { SocketCoreBridge } from "./core-bridge.ts";
import { ViewerRegistry } from "./stream.ts";
import type {
  CanvasLogger,
  CanvasServerHandle,
  CanvasServerOptions,
  CoreBridge,
  LiveMessage,
  WatchProfile,
} from "./types.ts";

export { resolveCanvasSocketPath, resolveAuxConfigDir, resolveCoreEndpoint } from "./config.ts";
export { PaneOverlayCache } from "./cache.ts";
export { SocketCoreBridge, canonicalJson } from "./core-bridge.ts";
export { FrameQueue, ViewerRegistry, generateUlid } from "./stream.ts";
export type {
  CanvasLogger,
  CanvasServerHandle,
  CanvasServerOptions,
  CoreBridge,
  FleetNodeInfo,
  FleetStatusResult,
  LeaseInfo,
  LeaseState,
  LiveHeader,
  LiveMessage,
  LiveWatchPayload,
  PaneActionStep,
  PaneSummary,
  PendingApprovalSummary,
  WatchProfile,
} from "./types.ts";

/** A mounted /mission/ handler: resolves true when it answered the request (see CanvasServerHandle.mountMission). */
export type MissionRequestHandler = (req: http.IncomingMessage, res: http.ServerResponse) => Promise<boolean> | boolean;

const DEFAULT_WATCH_INTERVAL_MS = 5_000;
const DEFAULT_WATCH_TTL_MS = 15_000;
const DEFAULT_UNKNOWN_PANE_GRACE_MS = 600;
const DEFAULT_RECONNECT_MS = 500;
const DEFAULT_STATIC_DIR = path.resolve(fileURLToPath(new URL("../../static", import.meta.url)));

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".woff2": "font/woff2",
};

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const raw = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(raw);
}

function normalizeCanvasPath(pathname: string): string {
  // Support both stripped paths (/, /api/panes, /<node>/<pane>/stream) and /canvas-prefixed paths.
  if (pathname === "/canvas" || pathname === "/canvas/") {
    return "/";
  }
  if (pathname.startsWith("/canvas/")) {
    return pathname.slice("/canvas".length);
  }
  return pathname;
}

function serveStaticFile(staticDir: string, reqPath: string, req: http.IncomingMessage, res: http.ServerResponse): void {
  const rel = reqPath === "/" ? "index.html" : reqPath.replace(/^\/+/, "");
  if (!rel || rel.includes("\0")) {
    sendJson(res, 404, { error: { code: "E_NOT_FOUND", message: "not found" } });
    return;
  }
  const resolvedRoot = path.resolve(staticDir);
  const resolvedTarget = path.resolve(resolvedRoot, rel);
  if (resolvedTarget !== resolvedRoot && !resolvedTarget.startsWith(resolvedRoot + path.sep)) {
    sendJson(res, 403, { error: { code: "E_FORBIDDEN", message: "forbidden" } });
    return;
  }

  let st: fs.Stats;
  try {
    st = fs.statSync(resolvedTarget);
  } catch {
    sendJson(res, 404, { error: { code: "E_NOT_FOUND", message: "not found" } });
    return;
  }
  if (!st.isFile()) {
    sendJson(res, 404, { error: { code: "E_NOT_FOUND", message: "not found" } });
    return;
  }

  const ext = path.extname(resolvedTarget).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
  // ETag/304 and gzip live in mission/src/web/static_send.ts.
  if (!sendStaticFile(req, res, resolvedTarget, contentType)) {
    sendJson(res, 404, { error: { code: "E_NOT_FOUND", message: "not found" } });
  }
}

function parseWatchProfile(raw: string | null, fallback: WatchProfile): WatchProfile {
  if (raw === "full" || raw === "phone" || raw === "thumb") return raw;
  return fallback;
}

function prepareUnixSocket(socketPath: string): void {
  if (isWindowsPipePath(socketPath)) return;
  const dir = path.dirname(socketPath);
  fs.mkdirSync(dir, { recursive: true });
  try {
    fs.chmodSync(dir, 0o700);
  } catch {
    // Directory may be owned by root/tmp; ignore if chmod not permitted.
  }
  try {
    const st = fs.lstatSync(socketPath);
    if (st.isSocket()) {
      fs.unlinkSync(socketPath);
    }
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      throw err;
    }
  }
}

/** The canvas handle plus the /mission/ mount point (aux-node mounts the missions chain and the mission web router here). */
export interface MissionMountableCanvasHandle extends CanvasServerHandle {
  mountMission(handler: MissionRequestHandler | null): void;
  /** WebSocket upgrades (the browser extension session, /mission/api/browser/session); the handler returns true when it took the socket. */
  mountUpgrade(handler: UpgradeHandler | null): void;
}

export type UpgradeHandler = (req: http.IncomingMessage, socket: import("node:stream").Duplex, head: Buffer) => boolean;

export interface CanvasRoutes {
  readonly cache: PaneOverlayCache;
  /** Answers one GET/HEAD canvas request (static page, /api/panes, steps, stream); always true. */
  handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean>;
  close(): void;
}

/**
 * The canvas routes without a listener. startCanvasServer serves them on the overlord socket; a minion's loopback
 * page server mounts the same routes, fed by its own core's live frames.
 */
export function createCanvasRoutes(options: CanvasServerOptions = {}): CanvasRoutes {
  const staticDir = options.staticDir ?? DEFAULT_STATIC_DIR;
  const watchIntervalMs = options.watchIntervalMs ?? DEFAULT_WATCH_INTERVAL_MS;
  const watchTtlMs = options.watchTtlMs ?? DEFAULT_WATCH_TTL_MS;
  const unknownPaneGraceMs = options.unknownPaneGraceMs ?? DEFAULT_UNKNOWN_PANE_GRACE_MS;
  const defaultProfile = options.defaultProfile ?? "full";
  const reconnectDelayMs = options.reconnectDelayMs ?? DEFAULT_RECONNECT_MS;
  const log: CanvasLogger = options.log ?? (() => {});

  const core: CoreBridge =
    options.core ?? new SocketCoreBridge(resolveCoreEndpoint(options.coreEndpoint));
  const cache = new PaneOverlayCache({ maxStepsPerPane: options.maxStepsPerPane });
  const viewers = new ViewerRegistry();

  let closing = false;
  let liveSubHandle: { close(): void } | null = null;
  let reconnectTimer: NodeJS.Timeout | null = null;

  const onLiveMessage = (msg: LiveMessage): void => {
    cache.ingest(msg);
    viewers.broadcast(msg);
  };

  const connectLiveSubscribe = async (): Promise<void> => {
    if (closing) return;
    try {
      const handle = await core.subscribeLive(
        ["frame", "overlay", "withheld"],
        onLiveMessage,
        (err) => {
          liveSubHandle = null;
          if (!closing) {
            log("warn", "live.subscribe disconnected", {
              error: err ? err.message : "eof",
            });
            scheduleReconnect();
          }
        },
      );
      if (closing) {
        handle.close();
        return;
      }
      liveSubHandle = handle;
    } catch (err) {
      if (!closing) {
        log("warn", "live.subscribe connect failed", {
          error: err instanceof Error ? err.message : String(err),
        });
        scheduleReconnect();
      }
    }
  };

  const scheduleReconnect = (): void => {
    if (closing || reconnectTimer !== null) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void connectLiveSubscribe();
    }, reconnectDelayMs);
    reconnectTimer.unref?.();
  };

  void connectLiveSubscribe();


  // A minion's page canvas holds this machine's panes only, so the node part of an address is not a key there: the page may
  // say the real node id or 'local' (when the id could not be read for a moment). The node the cache holds the pane under is used for the lookups, and frames are matched to the pane.
  const canonicalNode = (given: string, paneId: string): string => {
    if (!options.singleNode) return given;
    return cache.nodeOfPane(paneId) ?? given;
  };

  const handle = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> => {
      const parsedUrl = new URL(req.url || "/", "http://canvas.local");
      const pathname = normalizeCanvasPath(parsedUrl.pathname);

      if (pathname === "/api/panes") {
        try {
          const status = await core.fleetStatus(AbortSignal.timeout(1500));
          cache.setFleetNodes(status.nodes);
        } catch {
          // Best-effort refresh; keep cached node names when core/fleet is unreachable.
        }
        // Trust Trellis-Login only as display text (set by the overlord core front door).
        const rawLogin = req.headers["trellis-login"];
        const login =
          typeof rawLogin === "string" && rawLogin.trim().length > 0 ? rawLogin.trim() : null;
        sendJson(res, 200, {
          login,
          panes: cache.listPanes(),
        });
        return true;
      }

      const stepsMatch = /^\/api\/([^/]+)\/([^/]+)\/steps$/.exec(pathname);
      if (stepsMatch) {
        const paneId = decodeURIComponent(stepsMatch[2]);
        const nodeId = canonicalNode(decodeURIComponent(stepsMatch[1]), paneId);
        sendJson(res, 200, {
          node_id: nodeId,
          pane_id: paneId,
          steps: cache.getSteps(nodeId, paneId),
        });
        return true;
      }

      const streamMatch = /^\/([^/]+)\/([^/]+)\/stream$/.exec(pathname);
      if (streamMatch && streamMatch[1] !== "api" && streamMatch[1] !== "lib") {
        const paneId = decodeURIComponent(streamMatch[2]);
        const nodeId = canonicalNode(decodeURIComponent(streamMatch[1]), paneId);
        const profile = parseWatchProfile(parsedUrl.searchParams.get("profile"), defaultProfile);
        // A pane that was closed answers at once; a browser holds only 6 connections to the site.
        if (cache.isClosed(nodeId, paneId)) {
          sendJson(res, 404, { error: { code: "E_PANE_CLOSED", message: "This app was closed" } });
          return true;
        }
        viewers.openStream({
          nodeId,
          paneId,
          profile,
          req,
          res,
          core,
          watchIntervalMs,
          watchTtlMs,
          latestFrame: () => cache.lastFrame(nodeId, paneId),
          ...(options.singleNode ? { anyNode: true } : {}),
          knownPane: () => cache.hasPane(nodeId, paneId),
          unknownPaneGraceMs,
          onError: (err) => log("warn", "live.watch failed", { node_id: nodeId, pane_id: paneId, error: err.message }),
        });
        return true;
      }

      serveStaticFile(staticDir, pathname, req, res);
      return true;
  };

  const close = (): void => {
    closing = true;
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (liveSubHandle) {
      liveSubHandle.close();
      liveSubHandle = null;
    }
    viewers.closeAll();
  };

  return { cache, handle, close };
}

/** `socketDir` is a hint for the socket's folder: `socketPath`, the variable and the settings file win over it. */
export async function startCanvasServer(options: CanvasServerOptions & { socketDir?: string } = {}): Promise<MissionMountableCanvasHandle> {
  const socketPath = resolveCanvasSocketPath({
    socketPath: options.socketPath,
    configDir: options.configDir,
    socketDir: options.socketDir,
  });
  const log: CanvasLogger = options.log ?? (() => {});
  const routes = createCanvasRoutes(options);
  const cache = routes.cache;
  let closing = false;
  let missionHandler: MissionRequestHandler | null = null;

  const server = http.createServer(async (req, res) => {
    try {
      // Mounted /mission/ handlers (ops, kanban, chat, judge, web router) go first; canvas routes stay GET-only.
      if (missionHandler && (await missionHandler(req, res))) return;
      if (req.method !== "GET" && req.method !== "HEAD") {
        sendJson(res, 405, { error: { code: "E_BAD_REQUEST", message: "method not allowed" } });
        return;
      }
      await routes.handle(req, res);
    } catch (err) {
      log("error", "canvas request failed", {
        error: err instanceof Error ? err.message : String(err),
      });
      if (!res.headersSent) {
        sendJson(res, 500, { error: { code: "E_INTERNAL", message: "internal error" } });
      } else if (!res.destroyed) {
        res.destroy();
      }
    }
  });

  function mountMission(handler: MissionRequestHandler | null): void {
    missionHandler = handler;
  }

  let upgradeHandler: UpgradeHandler | null = null;
  function mountUpgrade(handler: UpgradeHandler | null): void {
    upgradeHandler = handler;
  }
  server.on("upgrade", (req, socket, head) => {
    try {
      if (upgradeHandler && upgradeHandler(req, socket, head)) return;
    } catch (err) {
      log("error", "upgrade failed", { error: err instanceof Error ? err.message : String(err) });
    }
    socket.destroy();
  });

  async function closeServer(): Promise<void> {
    if (closing) return;
    closing = true;
    routes.close();
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (!options.tcpListen && !isWindowsPipePath(socketPath)) {
      try {
        fs.unlinkSync(socketPath);
      } catch {
        // ignore if already removed
      }
    }
  }

  if (options.tcpListen) {
    const host = options.tcpListen.host ?? "127.0.0.1";
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(options.tcpListen!.port, host, () => {
        server.removeListener("error", reject);
        resolve();
      });
    });
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : options.tcpListen.port;
    const address = `http://${host}:${port}`;
    return {
      socketPath,
      address,
      cache,
      mountMission,
      mountUpgrade,
      close: closeServer,
    };
  }

  prepareUnixSocket(socketPath);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => {
      server.removeListener("error", reject);
      if (!isWindowsPipePath(socketPath)) {
        try {
          fs.chmodSync(socketPath, 0o600);
        } catch (err) {
          reject(err);
          return;
        }
      }
      resolve();
    });
  });

  return {
    socketPath,
    address: socketPath,
    cache,
    mountMission,
    mountUpgrade,
    close: closeServer,
  };
}
