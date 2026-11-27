// Minion page server (card T218; spec 015 minion flow). A person sitting at a minion opens
// http://127.0.0.1:4480/mission/ and gets Welcome (no team step) -> Join the overlord -> the minion Operation page.
// LOOPBACK ONLY: the server binds 127.0.0.1 and nothing else, so no port opens on the tailnet or the LAN
// (e2e006 S08 keeps holding). Other owner access still goes through the overlord's page.
// Host and Origin are checked so a web page in the person's browser cannot drive the loopback API (DNS rebinding, CSRF).
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { MISSION_STATIC_DIR } from "../../mission/src/index.ts";
import { createMinionUi, type MinionUiDeps, type MinionUi } from "../../mission/src/minionui/index.ts";
import { handleChatApprovalHttp, type ChatApprovals } from "../../mission/src/assist/index.ts";
import { parseTomlSubset } from "./config.ts";

export const MINION_PAGES_HOST = "127.0.0.1";
export const DEFAULT_MINION_PAGES_PORT = 4480;

const THEME_DIR = path.resolve(fileURLToPath(new URL("../../canvas/static/theme", import.meta.url)));

/** What a minion serves from the mission static dir, by requested name -> file on disk. Nothing else is reachable. */
const PAGES: Record<string, string> = {
  "welcome.html": "welcome.html",
  "welcome.css": "welcome.css",
  "welcome.mjs": "welcome.mjs",
  "join.html": "join.html",
  "join.css": "join.css",
  "join.mjs": "join.mjs",
  "operate.html": "minion-operate.html", // the minion view sits behind the shared page name
  "operate.css": "minion-operate.css",
  "operate.mjs": "minion-operate.mjs",
  "minion-operate.html": "minion-operate.html",
  "minion-operate.css": "minion-operate.css",
  "minion-operate.mjs": "minion-operate.mjs",
  "flow-nav.mjs": "flow-nav.mjs", // replaced by the minion bar (MINION_UI_FILES): Welcome, Join, Operation
  "flow-nav.css": "flow-nav.css",
  "assist-panel.mjs": "assist-panel.mjs",
  "assist-panel.css": "assist-panel.css",
};

/** Files that come from the minionui source dir instead of the shared static dir. */
const MINION_UI_DIR = path.resolve(fileURLToPath(new URL("../../mission/src/minionui", import.meta.url)));
const MINION_UI_FILES = new Set(["flow-nav.mjs"]);

const STEP_PAGE: Record<string, string> = {
  welcome: "/mission/static/welcome.html",
  join: "/mission/static/join.html",
  operate: "/mission/static/operate.html",
};

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};

export interface MinionPagesConfig {
  enabled: boolean;
  port: number;
}

/** `[minion_pages] enabled, port` in aux.toml; default enabled on port 4480. */
export function loadMinionPagesConfig(configDir: string | undefined): MinionPagesConfig {
  const cfg: MinionPagesConfig = { enabled: true, port: DEFAULT_MINION_PAGES_PORT };
  if (!configDir) return cfg;
  let table: Record<string, unknown> | undefined;
  try {
    table = parseTomlSubset(fs.readFileSync(path.join(configDir, "aux.toml"), "utf8")).minion_pages as Record<string, unknown> | undefined;
  } catch {
    return cfg;
  }
  if (!table || typeof table !== "object") return cfg;
  if (typeof table.enabled === "boolean") cfg.enabled = table.enabled;
  if (typeof table.port === "number" && Number.isInteger(table.port) && table.port >= 0 && table.port <= 65535) cfg.port = table.port;
  return cfg;
}

export interface MinionPagesOptions extends MinionUiDeps {
  /** TCP port on 127.0.0.1 (0 picks a free one). Default 4480. */
  port?: number;
  staticDir?: string;
  themeDir?: string;
  /** Approve / Deny of Agent Chat: POST /mission/api/assist/approval (Host and Origin are checked above it). */
  approvals?: ChatApprovals;
  /** Browser extension routes (/mission/api/browser/*) and its WebSocket session (card t_67ea0d28). */
  browserExt?: import("../../mission/src/browserext/index.ts").BrowserExtHttp;
  onError?: (err: unknown) => void;
}

export interface MinionPagesHandle {
  host: string;
  port: number;
  url: string;
  address: { address: string; port: number };
  ui: MinionUi;
  close(): Promise<void>;
}

function redirect(res: http.ServerResponse, to: string): void {
  res.writeHead(302, { Location: to, "Cache-Control": "no-store" });
  res.end();
}

function plain(res: http.ServerResponse, status: number, code: string, message: string): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify({ error: { code, message } }));
}

function sendFile(file: string, method: string, res: http.ServerResponse): void {
  let data: Buffer;
  try {
    data = fs.readFileSync(file);
  } catch {
    plain(res, 404, "E_NOT_FOUND", "not found");
    return;
  }
  res.writeHead(200, {
    "Content-Type": MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream",
    "Content-Length": String(data.byteLength),
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(method === "HEAD" ? undefined : data);
}

function sendUnder(root: string, rel: string, method: string, res: http.ServerResponse): void {
  const base = path.resolve(root);
  const target = path.resolve(base, rel);
  if (rel.includes("\0") || !target.startsWith(base + path.sep) || !fs.existsSync(target) || !fs.statSync(target).isFile()) {
    plain(res, 404, "E_NOT_FOUND", "not found");
    return;
  }
  sendFile(target, method, res);
}

export async function startMinionPages(opts: MinionPagesOptions): Promise<MinionPagesHandle> {
  const ui = createMinionUi(opts);
  const staticDir = opts.staticDir ?? MISSION_STATIC_DIR;
  const themeDir = opts.themeDir ?? THEME_DIR;
  const onError = opts.onError ?? (() => {});
  let boundPort = 0;

  const hostOk = (req: http.IncomingMessage): boolean => {
    const h = (req.headers.host ?? "").toLowerCase();
    return h === `127.0.0.1:${boundPort}` || h === `localhost:${boundPort}`;
  };
  const originOk = (req: http.IncomingMessage): boolean => {
    const o = req.headers.origin;
    if (o === undefined) return true;
    try {
      return new URL(o).host.toLowerCase() === (req.headers.host ?? "").toLowerCase();
    } catch {
      return false;
    }
  };

  const route = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    if (!hostOk(req)) return plain(res, 403, "E_FORBIDDEN", "this page answers on 127.0.0.1 only");
    const method = req.method ?? "GET";
    const pathname = new URL(req.url ?? "/", "http://x").pathname;
    // The extension's pairing call comes from chrome-extension://..., not from this page: the single-use ticket guards it.
    if (opts.browserExt && pathname === "/mission/api/browser/pair" && (await opts.browserExt.handle(req, res))) return;
    if (method !== "GET" && method !== "HEAD" && !originOk(req)) return plain(res, 403, "E_FORBIDDEN", "cross-origin request refused");

    if (pathname === "/" || pathname === "/mission" || pathname === "/mission/" || pathname === "/mission/index.html") {
      const flow = await ui.flow();
      return redirect(res, STEP_PAGE[flow.step] ?? STEP_PAGE.welcome!);
    }
    if (opts.browserExt && (await opts.browserExt.handle(req, res))) return;
    if (opts.approvals && (await handleChatApprovalHttp(opts.approvals, req, res))) return;
    if (await ui.handle(req, res)) return;
    if (method !== "GET" && method !== "HEAD") return plain(res, 405, "E_BAD_REQUEST", "method not allowed");

    const sub = pathname.startsWith("/mission/static/") ? pathname.slice("/mission/static/".length) : pathname.startsWith("/mission/") ? pathname.slice("/mission/".length) : null;
    if (sub === null) return plain(res, 404, "E_NOT_FOUND", "not found");
    if (sub.startsWith("theme/")) return sendUnder(themeDir, sub.slice("theme/".length), method, res);
    if (sub === "operate.html" || sub === "minion-operate.html") {
      // Before setup is complete the Operation page forwards to the current step page.
      const flow = await ui.flow();
      if (!flow.setup_complete) return redirect(res, STEP_PAGE[flow.step] ?? STEP_PAGE.welcome!);
    }
    const file = Object.prototype.hasOwnProperty.call(PAGES, sub) ? PAGES[sub] : undefined;
    if (file) return sendFile(path.join(MINION_UI_FILES.has(file) ? MINION_UI_DIR : staticDir, file), method, res);
    // An overlord-only page (mission setup, team) is not on a minion: send the person to where they belong.
    if (sub.endsWith(".html")) return redirect(res, "/mission/");
    return plain(res, 404, "E_NOT_FOUND", "not found");
  };

  const server = http.createServer((req, res) => {
    route(req, res).catch((err) => {
      onError(err);
      if (!res.headersSent) plain(res, 500, "E_INTERNAL", "internal error");
      else res.destroy();
    });
  });
  server.on("upgrade", (req, socket, head) => {
    // The extension dials 127.0.0.1 from the owner's own Chrome on this machine; the Host check stays, Origin is the extension's.
    if (hostOk(req) && opts.browserExt?.upgrade(req, socket, head)) return;
    socket.destroy();
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port ?? DEFAULT_MINION_PAGES_PORT, MINION_PAGES_HOST, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  const addr = server.address() as { address: string; port: number };
  boundPort = addr.port;
  return {
    host: MINION_PAGES_HOST,
    port: boundPort,
    url: `http://${MINION_PAGES_HOST}:${boundPort}/mission/`,
    address: addr,
    ui,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}
