// Minion side of the owner "Open app..." action: opens a browser pane on the node's own A10 controller
// (the same PaneController.open the mission tasks use through paneAppHost) and answers the overlord.
// Carrier: fleet kind terminal.run with payload {request_id, open_app|close_app}; the answer is terminal.out with
// payload {request_id, open_app_result}. Errors keep the controller's own message so a Windows defect reads plainly.
import os from "node:os";
import { validateAppUrl } from "./url.ts";
import { addOnPaired, browserAppLine, browserMode, tryRealTab } from "./auto.ts";
import { openBrowserApp, type AttachApp } from "./browser_app.ts";

export interface OpenAppPanes {
  /** trellisOnly: an explicit Trellis-browser open; a node controller wrapped with the add-on's tabs must not turn it into a real tab. */
  open(p: { agentId: string; sessionId?: string; url: string; stamp?: Record<string, string>; trellisOnly?: boolean }): Promise<{ pane: { pane_id: string; title?: string; source?: string } }>;
  close(paneId: string, reason: string): Promise<void>;
}

/** What the minion needs of the node's Windows desktop (pane's NodeDesktop.launch); absent on a node that is not Windows. */
export interface OpenAppDesktop {
  launch?(name: string): Promise<{ app: string; window: { handle: string; title: string; pid: number; process: string } }>;
  /**
   * v1.4.0 cu25: closes the window of pane `desktop:<handle>` (pane's NodeDesktop.closeWindow). Throws code E_NOT_ALLOWED for a
   * window Kheira did not open now; answers asks_to_save when the app asks to save first (its window stays open).
   */
  closeWindow?(paneId: string): Promise<{ state: "closed" | "already_closed" | "asks_to_save" }>;
}

export const NOT_WINDOWS_MESSAGE = "Desktop apps are Windows only; this machine is not a Windows machine.";
/** What the owner is told when an app asks to save before it closes (cu25): Kheira never answers that question. */
export const DESKTOP_ASKS_TO_SAVE_MESSAGE = "That app asks to save first, so Kheira left its window open. Save or discard on the machine, then close it.";
export const DESKTOP_PANE_PREFIX = "desktop:";
export const isDesktopPaneId = (id: unknown): boolean => typeof id === "string" && id.startsWith(DESKTOP_PANE_PREFIX);

/** What a started desktop app answers: the pane id, the window, and the query the agent gives desktop_snapshot / desktop_act. */
export interface DesktopOpened {
  pane_id: string;
  title: string;
  desktop_app: string;
  /** The app's own name as the owner is told it (Notepad), for the audit note. */
  app: string;
  window: { title: string; process: string; pid: number };
  window_query: { name: string; process?: string };
  source: "owner_open_app";
}

/** A coded error: the answer keeps `code` and `message` unchanged. */
const coded = (code: string, message: string): Error => Object.assign(new Error(message), { code });

/**
 * Starts a desktop app by plain name on this machine (the signed-in user's session, through the helper). Shared by the
 * fleet minion, the main machine's in-process path and the minion page. A machine with no desktop (Linux, macOS) says so in
 * plain words; any other failure keeps the helper's own code and message.
 */
export async function startDesktopApp(desktop: OpenAppDesktop | null | undefined, name: unknown): Promise<DesktopOpened> {
  const want = typeof name === "string" ? name.trim() : "";
  if (!want) throw coded("E_BAD_REQUEST", "Say which app to start, for example notepad.");
  if (!desktop?.launch) throw coded("E_NOT_SUPPORTED", NOT_WINDOWS_MESSAGE);
  const r = await desktop.launch(want); // throws a UiaError with a plain message and its own code
  const w = r.window;
  const title = w.title && w.title.trim() ? w.title : r.app;
  // a frame host (Calculator's ApplicationFrameHost) is not the app's own process: the title finds that window
  const frame = /^applicationframehost$/i.test(w.process);
  return {
    pane_id: `${DESKTOP_PANE_PREFIX}${w.handle}`,
    title,
    desktop_app: want,
    app: r.app,
    window: { title: w.title, process: w.process, pid: w.pid },
    window_query: { name: title, ...(w.process && !frame ? { process: w.process } : {}) },
    source: "owner_open_app",
  };
}

/**
 * v1.4.0 cu25: closes a desktop window Kheira opened, by its pane id. Shared by the fleet minion, the main machine's in-process
 * path and the minion page. A machine with no desktop says so in plain words; a refusal (a window Kheira did not open) keeps
 * the desktop's own code and message; an app that asks to save is E_ASKS_TO_SAVE and its window stays open.
 */
export async function closeDesktopApp(desktop: OpenAppDesktop | null | undefined, paneId: string): Promise<void> {
  if (!desktop?.closeWindow) throw coded("E_NOT_SUPPORTED", NOT_WINDOWS_MESSAGE);
  const r = await desktop.closeWindow(paneId); // throws E_NOT_ALLOWED or a UiaError with a plain message
  if (r.state === "asks_to_save") throw coded("E_ASKS_TO_SAVE", DESKTOP_ASKS_TO_SAVE_MESSAGE);
}

export interface OpenAppMinionDeps {
  panes: () => OpenAppPanes | null | undefined;
  /** This node's desktop (Windows only); a getter because it starts with the pane service. */
  desktop?: () => OpenAppDesktop | null | undefined;
  /** Opens a web address in this machine's real browser via BrowserExtService.openTab. */
  openTab?: (url: string, opts?: { waitMs?: number }) => Promise<{ pane_id: string; url?: string; title?: string; source?: string; opened_by?: string }>;
  /** Attaches the add-on to the app window that opened after a browser app (--app-id) was started (default: the node's browser extension wiring). */
  attachApp?: AttachApp;
  /** Lets go of a pane attached to the wrong app window (default: the node's browser extension wiring). */
  releasePane?: (paneId: string) => Promise<unknown>;
  /** true when this machine's browser add-on was paired (default: the node's browser extension wiring). */
  isPaired?: () => boolean | null;
  /** Test hook, the cut-off for the whole auto attempt (default AUTO_OPEN_TAB_TOTAL_MS). */
  autoTotalMs?: number;
  /** This machine's name for the notes the owner reads (default: the host name). */
  machine?: () => string;
  agent: () => Promise<string | undefined>;
  send: (kind: string, payload: Record<string, unknown>) => Promise<unknown>;
  onError: (err: unknown) => void;
}

export interface OpenAppMinion {
  /** true when the payload was an open_app/close_app request (handled here, not a terminal command) */
  handles(payload: unknown): boolean;
  handle(payload: unknown): Promise<void>;
}

export function createOpenAppMinion(d: OpenAppMinionDeps): OpenAppMinion {
  const seen = new Set<string>();
  const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
  return {
    handles(payload) {
      const p = obj(payload);
      return !!p && (obj(p.open_app) !== null || obj(p.close_app) !== null);
    },
    async handle(payload) {
      const p = obj(payload);
      if (!p || typeof p.request_id !== "string" || p.request_id === "") return;
      const request_id = p.request_id;
      if (seen.has(request_id)) return; // a redelivered request opens one pane
      seen.add(request_id);
      // The core validates every fleet payload: terminal.out requires request_id, exit_code, output, truncated and decision
      // (payloads/terminal.out.json). The answer proper rides in open_app_result; the rest is the schema's envelope.
      const reply = (open_app_result: Record<string, unknown>): Promise<unknown> => {
        const err = open_app_result.error as { message?: unknown } | undefined;
        return d.send("terminal.out", {
          request_id,
          exit_code: err ? 1 : 0,
          output: "",
          truncated: false,
          decision: err ? "stopped" : "permit",
          ...(err && typeof err.message === "string" ? { error: err.message } : {}),
          open_app_result,
        }).catch(d.onError);
      };
      const fail = (code: string, message: string): Promise<unknown> => reply({ error: { code, message } });
      try {
        const open0 = obj(p.open_app);
        // A program line that starts a known browser with one web address is that web address (the overlord already sends it as url)
        const appLine = open0 && open0.desktop_app !== undefined ? browserAppLine(open0.desktop_app) : null;
        const lineUrl = appLine?.url ?? null;
        // An installed browser app (--app-id, no address) always opens in the real browser with the add-on, whatever the box says
        if (open0 && appLine && lineUrl === null) {
          const line = String(open0.desktop_app);
          const ext = () => import("../../../aux-node/src/browser_ext.ts").then((m) => m.nodeBrowserExt()).catch(() => null);
          return void (await reply(await openBrowserApp({
            start: () => startDesktopApp(d.desktop?.(), line).then((r) => ({ ...r })),
            appId: appLine.appId,
            // The app's start address, when the request carries one (a second way to tell its window)
            startUrl: typeof open0.url === "string" && /^https?:\/\//i.test(open0.url.trim()) ? open0.url.trim() : null,
            detach: d.releasePane ?? (async (paneId) => (await ext())?.releasePane(paneId)),
            paired: async () => (d.isPaired ? d.isPaired() : ((await ext())?.paired() ?? false)),
            attach: d.attachApp ?? (async (o) => ((await ext())?.attachApp ?? (() => Promise.reject(new Error("no browser extension service"))))(o)),
            machine: (d.machine ?? os.hostname)(),
            ...(typeof open0.by === "string" ? { by: open0.by } : {}),
          })));
        }
        // A desktop app has no address and needs no browser pane controller
        if (open0 && open0.desktop_app !== undefined && lineUrl === null) {
          return void (await reply({ ...(await startDesktopApp(d.desktop?.(), open0.desktop_app)) }));
        }
        // real_browser true = the owner's real browser via BrowserExtService.openTab (needs no CDP pane controller, no
        // fallback); false = Kheira's own browser; nothing said = the real browser when the add-on is paired and answers.
        // A browser line with an address (--app=URL or a bare address) is a browser app: always the real browser here
        let note: string | undefined;
        const mode = lineUrl !== null ? "real" : browserMode(open0?.real_browser);
        if (open0 && mode !== "own") {
          const v = validateAppUrl(lineUrl ?? open0.url);
          if (!v.ok) return void (await fail("E_BAD_REQUEST", v.message));
          const openTab = async (opts?: { waitMs: number }) => {
            const tabOpener = d.openTab ?? await import("../../../aux-node/src/browser_ext.ts").then((m) => {
              const ext = m.nodeBrowserExt();
              return ext ? (u: string, o?: { waitMs?: number }) => ext.openTab(u, o) : null;
            }).catch(() => null);
            if (!tabOpener) throw coded("E_UNAVAILABLE", "this machine has no browser extension service");
            return tabOpener(v.value.url, opts);
          };
          let opened: Awaited<ReturnType<typeof openTab>> | undefined;
          if (mode === "real") opened = await openTab();
          else ({ opened, note } = await tryRealTab({ paired: await addOnPaired(d.isPaired), machine: (d.machine ?? os.hostname)(), open: openTab, totalMs: d.autoTotalMs }));
          if (opened) {
            const fallbackTitle = typeof open0.title === "string" && open0.title.trim() ? open0.title.trim() : v.value.host;
            const finalTitle = typeof opened.title === "string" && opened.title.trim() ? opened.title.trim() : fallbackTitle;
            return void (await reply({
              pane_id: opened.pane_id,
              url: opened.url || v.value.url,
              title: finalTitle,
              source: opened.source || "browser_ext",
              opened_in: "real_browser",
              ...(typeof open0.by === "string" ? { opened_by: open0.by } : opened.opened_by ? { opened_by: opened.opened_by } : {}),
            }));
          }
        }
        const close0 = obj(p.close_app);
        if (close0 && isDesktopPaneId(close0.pane_id)) {
          await closeDesktopApp(d.desktop?.(), close0.pane_id as string);
          return void (await reply({ pane_id: close0.pane_id as string }));
        }
        const panes = d.panes();
        if (!panes) return void (await fail("E_UNAVAILABLE", "this machine has no browser pane controller"));
        const open = obj(p.open_app);
        if (open) {
          const v = validateAppUrl(lineUrl ?? open.url); // never trust the overlord's check alone
          if (!v.ok) return void (await fail("E_BAD_REQUEST", v.message));
          const agentId = await d.agent();
          if (!agentId) return void (await fail("E_UNAVAILABLE", "no agent on this machine"));
          const title = typeof open.title === "string" && open.title.trim() ? open.title.trim() : v.value.host;
          const stamp: Record<string, string> = {
            source: "owner_open_app",
            url: v.value.url,
            title,
          };
          if (typeof open.mission_id === "string") stamp.mission_id = open.mission_id;
          if (typeof open.by === "string") stamp.opened_by = open.by;
          if (open.canvas === "main" || open.canvas === "second") stamp.in_canvas = open.canvas;
          // This path is always Kheira's own browser (asked for, or auto could not use the real one), so say so explicitly
          const hasExt = (await addOnPaired(d.isPaired)) !== null;
          const opened = await panes.open({ agentId, url: v.value.url, stamp, trellisOnly: true });
          // opened_in says what really happened: a controller that still handed back an add-on tab (x-... / browser_ext) is the real browser
          const realTab = opened.pane.source === "browser_ext" || /^x-\d+-/.test(opened.pane.pane_id);
          const finalTitle = typeof opened.pane.title === "string" && opened.pane.title.trim() ? opened.pane.title : title;
          return void (await reply({
            pane_id: opened.pane.pane_id,
            url: v.value.url,
            title: finalTitle,
            source: "owner_open_app",
            ...(!hasExt && !realTab ? {} : { opened_in: realTab ? "real_browser" : "trellis_browser" }),
            ...(stamp.opened_by ? { opened_by: stamp.opened_by } : {}),
            ...(note ? { note } : {}),
          }));
        }
        const close = obj(p.close_app);
        if (close && typeof close.pane_id === "string" && close.pane_id) {
          await panes.close(close.pane_id, "owner_close");
          return void (await reply({ pane_id: close.pane_id }));
        }
        await fail("E_BAD_REQUEST", "unknown request");
      } catch (err) {
        const code = err && typeof err === "object" && typeof (err as { code?: unknown }).code === "string" ? (err as { code: string }).code : "E_OPEN_FAILED";
        // an unreachable address leaves the pane open (the owner may fix the network and retry): name it so the canvas can show it
        const kept = err && typeof err === "object" && typeof (err as { paneId?: unknown }).paneId === "string" ? (err as { paneId: string }).paneId : "";
        await reply({ error: { code, message: err instanceof Error ? err.message : String(err), ...(kept ? { pane_id: kept } : {}) } });
      }
    },
  };
}
