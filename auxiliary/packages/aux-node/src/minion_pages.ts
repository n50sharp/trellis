// Minion page server (spec 015 minion flow; docs/ux/v112/r198-spec.md section 1 "Minion page"). A person sitting at a minion opens
// http://127.0.0.1:4480/mission/ and gets Welcome (no team step) -> Join the overlord -> the minion Operation page.
// LOOPBACK ONLY: the server binds 127.0.0.1 and nothing else, so no port opens on the tailnet or the LAN
// (the loopback-only test keeps holding). Other owner access still goes through the overlord's page.
// Host and Origin are checked so a web page in the person's browser cannot drive the loopback API (DNS rebinding, CSRF).
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { MISSION_STATIC_DIR } from "../../mission/src/index.ts";
import { dedupePanesById } from "../../mission/src/canvasstate/index.ts";
import { type ExtPaneView } from "../../mission/src/browserext/service.ts";
import { agentPaneHere } from "./pane_canvas.ts";
import { createMinionUi, type MinionUiDeps, type MinionUi } from "../../mission/src/minionui/index.ts";
import { handleChatApprovalHttp, type ChatApprovals } from "../../mission/src/assist/index.ts";
import { addOnPaired, browserAppLine, browserMode, tryRealTab } from "../../mission/src/openapp/auto.ts";
import { openBrowserApp, type AttachApp } from "../../mission/src/openapp/browser_app.ts";
import { validateAppUrl } from "../../mission/src/openapp/url.ts";
import { resolveReleaseVersion, type VersionInfo, type VersionResolverOptions } from "../../mission/src/web/version.ts";
import { sendStaticFile } from "../../mission/src/web/static_send.ts";
import { tryLoadAuxToml, type AuxToml } from "./config.ts";
import { nodeLearnHttp } from "./wire_learn.ts";
import { nodeMemoryHttp } from "../../mission/src/memory/memory_http.ts";
import { DESKTOP_APPS_API, nodeDesktopAppsHttp } from "./desktop_apps_http.ts";
import { createTailnetIdentity } from "./tailnet.ts";
import { createVoiceServer } from "../../mission/src/voice/server.ts";
import { createLogger, type Logger } from "../../aux-sdk/src/log.ts";

export const MINION_PAGES_HOST = "127.0.0.1";
export const DEFAULT_MINION_PAGES_PORT = 4480;

const THEME_DIR = path.resolve(fileURLToPath(new URL("../../canvas/static/theme", import.meta.url)));
const EXT_ZIP_FILE = path.resolve(fileURLToPath(new URL("../../browser-ext/dist/trellis-browser-ext.zip", import.meta.url)));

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
  "operate-shell.css": "operate-shell.css", // the rules both Operation pages share, linked before their own sheet
  "browser-connect.mjs": "browser-connect.mjs", // "Connect my browser": minion-operate.mjs imports it
  "mission-list.mjs": "mission-list.mjs", // the mission list keys and the needs-you chip: minion-operate.mjs imports it
  "canvas-source-list.mjs": "canvas-source-list.mjs", // the canvas "Showing" list: minion-operate.mjs imports it
  "flow-nav.mjs": "flow-nav.mjs", // replaced by the minion bar (MINION_UI_FILES): Welcome, Join, Operation
  "flow-nav.css": "flow-nav.css",
  "assist-panel.mjs": "assist-panel.mjs",
  "talk-control.mjs": "talk-control.mjs", // V13Q: assist-panel.mjs imports createTalk from it
  "talk-to.mjs": "talk-to.mjs", // R198-0: assist-panel.mjs imports it (the "Talk to" pull-down)
  "chat-cards.mjs": "chat-cards.mjs", // R198-0: assist-panel.mjs and talk-to.mjs import it (the chat's cards)
  "chat-render.mjs": "chat-render.mjs", // chat-cards.mjs imports it (agent replies drawn as markdown)
  "chat-render-purify.mjs": "chat-render-purify.mjs", // chat-render.mjs imports it (DOMPurify)
  "assist-status.mjs": "assist-status.mjs", // K17: assist-panel.mjs imports it (the live \"what the agent waits on\" line); a forgotten file is a 404 on the minion page
  "voice.mjs": "voice.mjs", // R77: Agent Chat Talk button (browser VAD + voice socket)
  "voice-player.mjs": "voice-player.mjs", // R77: imported by voice.mjs
  "voice-echo.mjs": "voice-echo.mjs", // V13P: imported by voice.mjs
  "voice.css": "voice.css", // R77: voice button & status styles
  "pane-label.mjs": "pane-label.mjs", // D49: shared pane picker labels
  "canvas-slots.mjs": "canvas-slots.mjs", // R180: the agent's pane / "agent is here" (minion-operate.mjs and pane-label.mjs import it)
  "ext-update.mjs": "ext-update.mjs", // R180: the canvas notice for a tab whose add-on is older than Kheira
  "open-app.mjs": "open-app.mjs", // the Open app... widget of the overlord Operation page, on a local adapter
  "learn.mjs": "learn.mjs", // D41: "Watch me" (learn by watching) on the minion Operation page; minion-operate.mjs imports it
  "learn.css": "learn.css", // its styles (learn.mjs loads them next to itself; a file missing here is a 404 on the page, lesson v0.10.14)
  "memory.mjs": "memory.mjs", // v1.1.0 C10: Memory tab on the minion Operation page; minion-operate.mjs imports it
  "memory.css": "memory.css", // its styles (memory.mjs loads them next to itself; a missing entry here is a 404 on the page)
  "assist-panel.css": "assist-panel.css",
  "chat.css": "chat.css", // R198-E: assist-panel.mjs loads it next to itself (ensureCss(doc, "chat.css")); it was a 404 on the minion page
  "version-label.mjs": "version-label.mjs",
  "restart.mjs": "restart.mjs",
  "loading.mjs": "loading.mjs",
  "loading.css": "loading.css", // loading.mjs loads it next to itself: it was a 404 on the minion page
  "startup.mjs": "startup.mjs",
  "startup.css": "startup.css",
  "background.css": "background.css",
  "img/startup.jpg": "img/startup.jpg",
  // Every new file a minion page loads is listed here, or it is a 404 on the page.
  "page-kit.mjs": "page-kit.mjs", // the shared DOM builder, stylesheet link and navigate the page modules import
  "stop.mjs": "stop.mjs", // the minion Stop (this machine only): minion-operate.mjs imports createStopController
  "stop.css": "stop.css", // its button, stopped banner and Resume question
  "mode.mjs": "mode.mjs", // the read-only mode chip: minion-operate.mjs imports the mode names
  "mode.css": "mode.css", // .mode-chip
  "chat.mjs": "chat.mjs", // mode.mjs imports it
  "shared-es.mjs": "shared-es.mjs", // chat.mjs, mode.mjs and terminal.mjs import it
  "terminal.mjs": "terminal.mjs", // the terminal as a canvas source (card b)
  "terminal.css": "terminal.css", // its styles when Terminal is shown as a canvas source (R198-D)
  "context-meter.mjs": "context-meter.mjs", // D5: minion-operate.html loads it (#context-meter under Agent Chat); it was a 404 here
  "floating.mjs": "floating.mjs", // pre-added for floating mode (card g; until that file exists this is a 404 like any missing file)
  "floating.css": "floating.css",
};

/** The names this server serves under /mission/static/ (tests prove every file the minion pages load is among them). */
export const MINION_STATIC_NAMES: readonly string[] = Object.freeze(Object.keys(PAGES));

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
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".woff2": "font/woff2",
  ".zip": "application/zip",
};

export interface MinionPagesConfig {
  enabled: boolean;
  port: number;
}

/** `[minion_pages] enabled, port` in aux.toml; default enabled on port 4480. */
export function loadMinionPagesConfig(configDir: string | undefined, auxToml?: AuxToml): MinionPagesConfig {
  const mp = (auxToml ?? tryLoadAuxToml(configDir))?.minion_pages;
  return mp ? { enabled: mp.enabled, port: mp.port } : { enabled: true, port: DEFAULT_MINION_PAGES_PORT };
}

/** One pane open on this machine, as the minion page lists it. */
export interface MinionPaneRow {
  pane_id: string;
  title: string;
  url: string;
  /** Who opened it: the owner here, the overlord's Open app, or a mission task. */
  opened_by: "owner" | "overlord" | "mission";
  opened_at: string;
  mission_id?: string;
  lease: { state: "agent" | "human" | "paused"; holder: string; lease_id?: string };
  nav_error?: { code: string; message: string; url: string };
}

/** The local pane controller as the page uses it: no core round trip for list, open, close, lease and input. */
export interface MinionPaneHost {
  list(): MinionPaneRow[];
  /** A web address, or a desktop app by name: then the answer is the desktop one (no url; the window and the query for desktop_snapshot). */
  open(input: { url?: string; title?: string; desktop_app?: unknown; by?: string }): Promise<{ pane_id: string; url?: string; title: string; [k: string]: unknown }>;
  close(paneId: string): Promise<void>;
  lease(paneId: string, body: Record<string, unknown>): Promise<{ ok: true; [k: string]: unknown } | { ok: false; error: string; holder?: string }>;
  input(paneId: string, leaseId: string, body: Record<string, unknown>): Promise<{ ok: true; events: number } | { ok: false; reason: string }>;
}

export interface MinionPagesOptions extends MinionUiDeps {
  /** The canvas box: the node's pane host, the canvas routes (static page, frames) and this node's id. */
  panesHost?: MinionPaneHost;
  canvas?: import("../../canvas/src/server/index.ts").CanvasRoutes;
  nodeId?: () => Promise<string>;
  /** TCP port on 127.0.0.1 (0 picks a free one). Default 4480. */
  port?: number;
  staticDir?: string;
  themeDir?: string;
  /** Approve / Deny of Agent Chat: POST /mission/api/assist/approval (Host and Origin are checked above it). */
  approvals?: ChatApprovals;
  /** The owner's Stop (AgentControl.stopAll): closes every open approval request and ends every action waiting on one; answers how many it closed. */
  stopAll?: () => number;
  /** The learn-by-watching routes (/mission/api/learn/*) of this node; default: the node's own (wire_learn.ts nodeLearnHttp). */
  learn?: { handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> } | null;
  /** The Memory routes (/mission/api/memory/*) of this node; default: the node's own (memory_http.ts nodeMemoryHttp). */
  memory?: { handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> } | null;
  /** Browser extension routes (/mission/api/browser/*) and its WebSocket session. */
  browserExt?: import("../../mission/src/browserext/index.ts").BrowserExtHttp;
  /** open a web address in this machine's real browser via BrowserExtService.openTab (defaults to nodeBrowserExt()?.openTab). */
  openTab?: (url: string, opts?: { waitMs?: number }) => Promise<{ pane_id: string; url: string; title: string; source?: string; opened_by?: string }>;
  /** Attaches the add-on to the app window an installed browser app (--app-id) opened (defaults to nodeBrowserExt()?.attachApp). */
  attachApp?: AttachApp;
  /** Lets go of a pane attached to the wrong app window (defaults to nodeBrowserExt()?.releasePane). */
  releasePane?: (paneId: string) => Promise<unknown>;
  /** Whether this machine's browser add-on is paired (defaults to nodeBrowserExt()?.paired() ?? null; null = no extension service). */
  isPaired?: () => boolean | null;
  /** machine name for fallback notes (defaults to os.hostname()). */
  machineName?: () => string;
  /** auto-mode total deadline in ms (defaults to AUTO_OPEN_TAB_TOTAL_MS). */
  autoTotalMs?: number;
  /** This machine's voice route (/mission/api/voice: socket, status, browser files); default: one on the node's voice pack folder. */
  voice?: import("../../mission/src/voice/server.ts").VoiceServer;
  /** Release version resolver override for GET /mission/api/version (tests). */
  version?: VersionResolverOptions | (() => Promise<VersionInfo> | VersionInfo);
  /** Override path to trellis-browser-ext.zip for tests. */
  extZipPath?: string;
  /** Restart route handler (GET/POST /ops/restart). */
  restart?: (req: http.IncomingMessage, res: http.ServerResponse) => Promise<boolean>;
  /** Override `tailscale status --json` reader for Host validation (tests). */
  tailnetStatus?: () => Promise<string | null>;
  onError?: (err: unknown) => void;
  log?: Pick<Logger, "info">;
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

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

async function readJson(req: http.IncomingMessage, max = 16 * 1024): Promise<Record<string, unknown> | null> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of req) {
    n += (c as Buffer).length;
    if (n > max) return null;
    chunks.push(c as Buffer);
  }
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

// ETag/304 and gzip live in mission/src/web/static_send.ts.
function sendFile(file: string, req: http.IncomingMessage, res: http.ServerResponse): void {
  if (!sendStaticFile(req, res, file, MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream")) {
    plain(res, 404, "E_NOT_FOUND", "not found");
  }
}

function sendUnder(root: string, rel: string, req: http.IncomingMessage, res: http.ServerResponse): void {
  const base = path.resolve(root);
  const target = path.resolve(base, rel);
  if (rel.includes("\0") || !target.startsWith(base + path.sep) || !fs.existsSync(target) || !fs.statSync(target).isFile()) {
    plain(res, 404, "E_NOT_FOUND", "not found");
    return;
  }
  sendFile(target, req, res);
}

function isBrowserExtAllowedPath(pathname: string): boolean {
  return (
    pathname.startsWith("/mission/api/browser/") ||
    pathname === "/mission/api/assist" ||
    pathname.startsWith("/mission/api/assist/") ||
    // V13R: Talk in the side panel. Exact paths: the add-on bundles the voice files, so /voice/assets/* stays closed.
    pathname === "/mission/api/voice" ||
    pathname === "/mission/api/voice/status"
  );
}

function isChromeExtensionOrigin(origin: string | undefined): boolean {
  if (!origin) return false;
  try {
    const u = new URL(origin);
    return u.protocol === "chrome-extension:" && u.hostname !== "";
  } catch {
    return false;
  }
}

function safeOrigin(url: unknown): string {
  if (typeof url !== "string" || !url) return "";
  try {
    const o = new URL(url).origin;
    return o === "null" ? "" : o;
  } catch {
    return "";
  }
}

/** What a failed open or close answers: a bad request is 400, a thing this machine cannot do is 501, anything else 502. */
function errorStatus(code: string): number {
  return code === "E_BAD_REQUEST" ? 400 : code === "E_NOT_SUPPORTED" ? 501 : 502;
}

function sendOpError(res: http.ServerResponse, err: unknown): void {
  const o = err as { code?: unknown; message?: unknown; paneId?: unknown };
  const code = typeof o?.code === "string" ? o.code : "E_OPEN_FAILED";
  sendJson(res, errorStatus(code), { error: { code, message: typeof o?.message === "string" ? o.message : String(err), ...(typeof o?.paneId === "string" ? { pane_id: o.paneId } : {}) } });
}

export async function startMinionPages(opts: MinionPagesOptions): Promise<MinionPagesHandle> {
  const log = opts.log ?? createLogger();
  const voice = opts.voice ?? createVoiceServer({ ...(opts.onError ? { onError: opts.onError } : {}) });
  const ui = createMinionUi({ ...opts, voice });
  const staticDir = opts.staticDir ?? MISSION_STATIC_DIR;
  const themeDir = opts.themeDir ?? THEME_DIR;
  const extZipPath = opts.extZipPath ?? EXT_ZIP_FILE;
  const onError = opts.onError ?? (() => {});
  let boundPort = 0;
  // The minion page's picker names this machine and the pane its agent works on; its canvas compares the add-on's
  // version with the one this Kheira runs (the same value /mission/api/version answers with), and says nothing at all
  // until that version is known.
  let releaseVersion: Promise<string> | null = null;
  const releaseVersionNow = (): Promise<string> => {
    releaseVersion ??= (async () => {
      const info = typeof opts.version === "function"
        ? await opts.version()
        : await resolveReleaseVersion({ stateDir: opts.stateDir, ...opts.version });
      return info.version || "";
    })().catch(() => "");
    return releaseVersion;
  };
  const minionPaneExtras = async (): Promise<{ node_name: string; agent_pane?: string; ext_current: string }> => {
    let node_name = "";
    try { node_name = (opts.machineName ?? os.hostname)(); } catch { /* no name: the page shows none */ }
    const here = agentPaneHere();
    return { node_name, ...(here ? { agent_pane: here } : {}), ext_current: await releaseVersionNow() };
  };
  // This machine's own Stop (null = not stopped); see the /ops/stop routes below
  let stopState: { at: string; by: string; closed: number } | null = null;
  const stopAnswer = (): Record<string, unknown> => ({ stopped: stopState !== null, local: true, scope: "machine", ...(stopState ?? {}) });
  const tailnet = createTailnetIdentity(opts.tailnetStatus ? { readStatus: opts.tailnetStatus } : undefined);

  // A group on a local network keeps this page on the machine: tailscale is not even asked for its names, also when
  // it is installed (docs/v1.5.0/ax20-tailscale-optional.md D7). A group's kind does not change while it runs, so the
  // first answer of the core is kept; while the core has not answered, the group is treated as a Tailscale one.
  let localKind: boolean | undefined;
  const localGroup = async (): Promise<boolean> => {
    localKind ??= await opts.join().then((j) => j.network === "local", () => undefined);
    return localKind === true;
  };
  const hostOk = async (req: http.IncomingMessage): Promise<boolean> => {
    const h = (req.headers.host ?? "").toLowerCase();
    if (!h) return false;
    if (h === `127.0.0.1:${boundPort}` || h === `localhost:${boundPort}`) return true;
    if (await localGroup()) return false;
    return (await tailnet.hosts(boundPort)).has(h);
  };
  const originOk = (req: http.IncomingMessage, pathname: string): boolean => {
    const o = req.headers.origin;
    if (o === undefined) return true;
    if (isBrowserExtAllowedPath(pathname) && isChromeExtensionOrigin(o)) {
      return opts.browserExt?.isExtensionOriginAllowed ? opts.browserExt.isExtensionOriginAllowed(o) : true;
    }
    try {
      return new URL(o).host.toLowerCase() === (req.headers.host ?? "").toLowerCase();
    } catch {
      return false;
    }
  };

  /** Pane list, Open app / Close app, and the canvas (page, frames, lease, input) of this machine's own panes. */
  const openRealTab = async (targetUrl: string, wait?: { waitMs: number }) => {
    const opener = opts.openTab ?? (await import("./browser_ext.ts").then((m) => {
      const ext = m.nodeBrowserExt();
      return ext ? (u: string, o?: { waitMs?: number }) => ext.openTab(u, o) : null;
    }).catch(() => null));
    if (!opener) {
      throw Object.assign(new Error("this machine has no browser extension service"), { code: "E_UNAVAILABLE" });
    }
    return opener(targetUrl, wait);
  };
  const sendRealTab = async (out: Awaited<ReturnType<typeof openRealTab>>, body: Record<string, unknown>, res: http.ServerResponse): Promise<void> => {
    const nodeId = (await opts.nodeId?.().catch(() => "")) || "local";
    const title = typeof out.title === "string" && out.title.trim() ? out.title.trim() : typeof body.title === "string" && body.title.trim() ? body.title.trim() : out.url;
    sendJson(res, 200, {
      pane_id: out.pane_id,
      url: out.url,
      title,
      node_id: nodeId,
      source: out.source || "browser_ext",
      opened_in: "real_browser",
      opened_by: out.opened_by || opts.login?.() || "owner",
    });
  };

  /** open-app handler (real_browser: true -> real browser, false -> Kheira's own, absent -> real when the add-on is paired and answers). */
  const handleMinionOpenApp = async (body: Record<string, unknown>, res: http.ServerResponse, host?: MinionPaneHost): Promise<boolean> => {
    const nodeId = (await opts.nodeId?.().catch(() => "")) || "local";
    const appLine = body.desktop_app !== undefined && body.desktop_app !== null ? browserAppLine(body.desktop_app) : null;
    const lineUrl = appLine?.url ?? null;
    if (body.desktop_app !== undefined && body.desktop_app !== null && lineUrl === null) {
      if (!host) return false;
      // An installed browser app (--app-id, no address) always opens in the real browser with the add-on, whatever the box says
      if (appLine) {
        const ext = (): Promise<import("./browser_ext.ts").BrowserExtWiring | null> => import("./browser_ext.ts").then((m) => m.nodeBrowserExt()).catch(() => null);
        const out = await openBrowserApp({
          start: () => host.open({ desktop_app: body.desktop_app, by: opts.login?.() || "owner" }).then((r) => ({ ...r })),
          appId: appLine.appId,
          // The app's start address, when the request carries one (a second way to tell its window)
          startUrl: typeof body.url === "string" && /^https?:\/\//i.test(body.url.trim()) ? body.url.trim() : null,
          detach: opts.releasePane ?? (async (paneId) => (await ext())?.releasePane(paneId)),
          paired: async () => (opts.isPaired ? opts.isPaired() === true : ((await ext())?.paired() ?? false)),
          attach: opts.attachApp ?? (async (o) => {
            const e = await ext();
            if (!e) throw new Error("this machine has no browser extension service");
            return e.attachApp(o);
          }),
          machine: (opts.machineName ?? os.hostname)(),
          by: "owner",
        });
        if (out.opened_in !== "real_browser" && typeof out.pane_id === "string" && out.pane_id) {
          log.info("pane opened", { pane_id: out.pane_id, source: "kheira", opened_by: "owner", origin: safeOrigin(typeof body.url === "string" ? body.url : out.url) });
        }
        sendJson(res, 200, { ...out, node_id: nodeId, source: out.opened_in === "real_browser" ? "browser_ext" : "owner_open_app", opened_by: "owner" });
        return true;
      }
      const out = await host.open({ desktop_app: body.desktop_app, by: opts.login?.() || "owner" });
      log.info("pane opened", { pane_id: out.pane_id, source: "kheira", opened_by: "owner", origin: safeOrigin(out.url) });
      sendJson(res, 200, { ...out, node_id: nodeId, source: "owner_open_app", opened_by: "owner" });
      return true;
    }
    const rawUrl = lineUrl ?? body.url;
    // A browser line with an address is a browser app: always the real browser (else Kheira cannot reach it); a plain address follows the request
    const mode = lineUrl !== null ? "real" : browserMode(body.real_browser);
    let targetUrl = String(rawUrl ?? "");
    if (mode !== "own") {
      const v = validateAppUrl(rawUrl);
      if (!v.ok) throw Object.assign(new Error(v.message), { code: "E_BAD_REQUEST" });
      targetUrl = v.value.url;
    }
    if (mode === "real") {
      await sendRealTab(await openRealTab(targetUrl), body, res);
      return true;
    }
    let note: string | undefined;
    if (mode === "auto") {
      const auto = await tryRealTab({ paired: await addOnPaired(opts.isPaired), machine: (opts.machineName ?? os.hostname)(), open: (o) => openRealTab(targetUrl, o), totalMs: opts.autoTotalMs });
      if (auto.opened) {
        await sendRealTab(auto.opened, body, res);
        return true;
      }
      note = auto.note;
    }
    if (!host) {
      if (note) throw Object.assign(new Error(note), { code: "E_UNAVAILABLE" });
      return false;
    }
    const out = await host.open({ url: targetUrl, ...(typeof body.title === "string" ? { title: body.title } : {}) });
    log.info("pane opened", { pane_id: out.pane_id, source: "kheira", opened_by: "owner", origin: safeOrigin(out.url ?? targetUrl) });
    sendJson(res, 200, {
      ...out,
      node_id: nodeId,
      source: "owner_open_app",
      opened_by: "owner",
      opened_in: "trellis_browser",
      ...(note ? { note } : {}),
    });
    return true;
  };

  // The pane host counts only together with the canvas box (the page's own panes need both).
  const host = opts.panesHost && opts.canvas ? opts.panesHost : undefined;
  const thisNode = async (): Promise<string> => (await opts.nodeId?.().catch(() => "")) || "local";

  /** One route table for the minion API: [method, path, handler]; a handler answers and returns true, or returns false to let the request go on. */
  type RouteHandler = (req: http.IncomingMessage, res: http.ServerResponse) => Promise<boolean>;
  const apiRoutes: Array<[string, string, RouteHandler]> = [
    ["GET", "/mission/api/minion/panes", async (_req, res) => {
      if (!host && !opts.browserExt) return false;
      const nodeId = await thisNode();
      const withNode = <T extends object>(rows: readonly T[]) => rows.map((p) => ({ ...p, node_id: nodeId }));
      const panes = dedupePanesById([...withNode(opts.browserExt?.list?.() ?? []), ...withNode(host?.list() ?? [])]);
      sendJson(res, 200, { node_id: nodeId, ...(await minionPaneExtras()), panes });
      return true;
    }],
    ["POST", "/mission/api/minion/open-app", async (req, res) => {
      const body = await readJson(req);
      if (!body) return plain(res, 400, "E_BAD_REQUEST", "bad request body"), true;
      try {
        return await handleMinionOpenApp(body, res, host);
      } catch (err) {
        sendOpError(res, err);
        return true;
      }
    }],
    ["POST", "/mission/api/minion/close-app", async (req, res) => {
      if (!host) return false;
      const body = await readJson(req);
      if (!body || typeof body.pane_id !== "string") return plain(res, 400, "E_BAD_REQUEST", "pane_id is required"), true;
      try {
        const existing = host.list().find((p) => p.pane_id === body.pane_id);
        await host.close(body.pane_id);
        log.info("pane closed", { pane_id: body.pane_id, source: "kheira", closed_by: "api", origin: safeOrigin(existing?.url) });
        sendJson(res, 200, { pane_id: body.pane_id });
      } catch (err) {
        sendOpError(res, err);
      }
      return true;
    }],
  ];

  /** The canvas (page, frames, lease, input) of this machine's own panes; only with a pane host and the canvas box. */
  const canvasRoute = async (req: http.IncomingMessage, res: http.ServerResponse, method: string, pathname: string): Promise<boolean> => {
    if (!host || !opts.canvas) return false;
    if (pathname !== "/canvas" && !pathname.startsWith("/canvas/")) return false;
    const sub = pathname.slice("/canvas".length);
    if (method === "POST") {
      const m = /^\/([^/]+)\/([^/]+)\/(lease|input)$/.exec(sub);
      if (!m) return plain(res, 404, "E_NOT_FOUND", "not found"), true;
      const paneId = decodeURIComponent(m[2]!);
      const body = await readJson(req);
      if (!body) return plain(res, 400, "E_BAD_REQUEST", "bad request body"), true;
      if (m[3] === "lease") {
        const out = await host.lease(paneId, body);
        sendJson(res, out.ok ? 200 : out.error === "E_NOT_FOUND" ? 404 : 409, out);
        return true;
      }
      const leaseId = new URL(req.url ?? "/", "http://x").searchParams.get("lease_id") ?? "";
      const out = await host.input(paneId, leaseId, body);
      if (out.ok) sendJson(res, 200, out);
      else sendJson(res, 409, { error: "E_CONFLICT", message: `input dropped: ${out.reason}` });
      return true;
    }
    if (method !== "GET" && method !== "HEAD") return false;
    if (sub === "/api/panes") {
      // The local controller is the source of truth: a pane shows here even before its first frame reached the cache.
      const nodeId = await thisNode();
      const known = new Map(opts.canvas.cache.listPanes().map((p) => [p.pane_id, p]));
      const row = (r: MinionPaneRow | ExtPaneView, extra: object): Record<string, unknown> & { pane_id: string; source?: unknown } => ({
        ...(known.get(r.pane_id) ?? { step: 0, pending_approval: null, updated_at: r.opened_at || new Date().toISOString() }),
        node_id: nodeId, node_name: "This machine", pane_id: r.pane_id, ...extra, lease: r.lease, title: r.title, origin: r.url,
      });
      const panes = dedupePanesById([
        ...(opts.browserExt?.list?.() ?? []).map((r) => row(r, { source: r.source })),
        ...host.list().map((r) => row(r, {})),
      ]);
      sendJson(res, 200, { login: "owner", panes });
      return true;
    }
    return opts.canvas.handle(req, res);
  };

  const route = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    if (!(await hostOk(req))) {
      const where = (await localGroup()) ? "opens on this machine only (127.0.0.1)" : "answers on 127.0.0.1 or this node's tailnet host only";
      return plain(res, 403, "E_FORBIDDEN", `this page ${where}`);
    }
    const method = req.method ?? "GET";
    const pathname = new URL(req.url ?? "/", "http://x").pathname;
    if (!originOk(req, pathname)) return plain(res, 403, "E_FORBIDDEN", "cross-origin request refused");

    if (pathname === "/" || pathname === "/mission" || pathname === "/mission/" || pathname === "/mission/index.html") {
      const flow = await ui.flow();
      return redirect(res, STEP_PAGE[flow.step] ?? STEP_PAGE.welcome!);
    }
    if (pathname === "/get/trellis-browser-ext.zip" && (method === "GET" || method === "HEAD")) {
      return sendFile(extZipPath, req, res);
    }
    if (pathname === "/mission/api/version") {
      if (method !== "GET" && method !== "HEAD") return plain(res, 405, "E_BAD_REQUEST", "method not allowed");
      const info = typeof opts.version === "function" ? await opts.version() : await resolveReleaseVersion({ stateDir: opts.stateDir, ...opts.version });
      return sendJson(res, 200, info);
    }
    if (opts.browserExt && (await opts.browserExt.handle(req, res))) return;
    const apiRoute = apiRoutes.find(([m, p]) => m === method && p === pathname);
    if (apiRoute && (await apiRoute[2](req, res))) return;
    if (await canvasRoute(req, res, method, pathname)) return;
    // D41: "Watch me" on the minion page: record, list, replay and rename the owner's learned skills of THIS machine's panes.
    // Host and Origin were checked above, like for every route here.
    if (pathname === "/mission/api/learn" || pathname.startsWith("/mission/api/learn/")) {
      const learn = opts.learn === undefined ? nodeLearnHttp() : opts.learn;
      if (learn && (await learn.handle(req, res))) return;
    }
    // The Memory page's GET rows of THIS machine (the same routes as the overlord's; no POST route exists: owner edits
    // go through the agent in chat). Host and Origin were checked above, like for every route here.
    if (pathname === "/mission/api/memory" || pathname.startsWith("/mission/api/memory/")) {
      const memory = opts.memory === undefined ? nodeMemoryHttp() : opts.memory;
      if (memory && (await memory.handle(req, res))) return;
    }
    // v1.4.0 cu8e: the apps Kheira may always use on THIS machine, with Ask again (GET the list, POST forget; no route adds an app).
    // Host and Origin were checked above, like for every route here: a page of another site cannot forget an app.
    if (pathname === DESKTOP_APPS_API || pathname.startsWith(`${DESKTOP_APPS_API}/`)) {
      if (await nodeDesktopAppsHttp().handle(req, res)) return;
    }
    // The owner's Stop on this machine closes every approval request still open in the chat and ends every action that waits
    // on one (AgentControl.stopAll: a pane action ends with approval_stopped, a terminal OK watcher hears a Deny). `stopAll` is
    // AgentControl.stopAll; without it the chat's own cancelAll does the same work. A route in `restart` may answer /ops/stop itself:
    // the Stop then takes effect only when that answer is 2xx. Host and Origin were checked above, like for every route here.
    // The page's Stop acts on THIS machine only. What it does is the stop work above (no core stop: the core's fleet stop is the
    // overlord's); the page shows "Stopped on this machine" until Resume, so GET answers that state and DELETE clears it.
    const stopNow = (): number => {
      const closed = opts.stopAll ? opts.stopAll() : (opts.approvals?.cancelAll() ?? 0);
      stopState = { at: new Date().toISOString(), by: opts.login?.() || "owner", closed };
      return closed;
    };
    const stopsHere = pathname === "/ops/stop" && method === "POST" && Boolean(opts.stopAll || opts.approvals);
    if (opts.approvals && (await handleChatApprovalHttp(opts.approvals, req, res))) return;
    if (opts.restart && (await opts.restart(req, res))) {
      if (stopsHere && res.statusCode >= 200 && res.statusCode < 300) stopNow();
      return;
    }
    if (stopsHere) {
      // D42: nothing else answered POST /ops/stop: answer it here, so the owner's Stop on this machine really closes the approvals.
      const closed = stopNow();
      return sendJson(res, 200, { ...stopAnswer(), closed });
    }
    if (pathname === "/ops/stop" && method === "GET") return sendJson(res, 200, stopAnswer());
    if (pathname === "/ops/stop" && method === "DELETE") {
      stopState = null;
      return sendJson(res, 200, stopAnswer());
    }
    const sub = pathname.startsWith("/mission/static/") ? pathname.slice("/mission/static/".length) : pathname.startsWith("/mission/") ? pathname.slice("/mission/".length) : null;
    if ((method === "GET" || method === "HEAD") && (sub === "operate.html" || sub === "minion-operate.html")) {
      // Before setup is complete the Operation page forwards to the current step page. this server sends the page itself, as
      // written: the minion page has no Terminal card (ui.ts would add one to a page without it).
      const flow = await ui.flow();
      if (!flow.setup_complete) return redirect(res, STEP_PAGE[flow.step] ?? STEP_PAGE.welcome!);
      return sendFile(path.join(staticDir, "minion-operate.html"), req, res);
    }
    if (await ui.handle(req, res)) return;
    if (method !== "GET" && method !== "HEAD") return plain(res, 405, "E_BAD_REQUEST", "method not allowed");

    if (sub === null) return plain(res, 404, "E_NOT_FOUND", "not found");
    if (sub.startsWith("theme/")) return sendUnder(themeDir, sub.slice("theme/".length), req, res);
    const file = Object.prototype.hasOwnProperty.call(PAGES, sub) ? PAGES[sub] : undefined;
    if (file) return sendFile(path.join(MINION_UI_FILES.has(file) ? MINION_UI_DIR : staticDir, file), req, res);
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
    // The extension dials 127.0.0.1 from the owner's own Chrome on this machine; Host and chrome-extension Origin are checked.
    const pathname = new URL(req.url ?? "/", "http://x").pathname;
    void (async () => {
      // Host and Origin first, then the browser extension, then voice (the page's own socket, same Origin rule)
      if ((await hostOk(req)) && originOk(req, pathname) && (opts.browserExt?.upgrade(req, socket, head) || voice.upgrade(req, socket, head))) return;
      socket.destroy();
    })();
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
        server.close(() => {
          // A voice route handed in by the caller is the caller's to close; the one made here ends with the page server
          if (opts.voice) resolve();
          else void voice.close().finally(resolve);
        });
      }),
  };
}
