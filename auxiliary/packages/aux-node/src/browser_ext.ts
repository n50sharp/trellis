// Browser extension on this node (docs/spec/01-prd.md E16-S18). Wires the mission/browserext service to
// the node: attached tabs become panes in the pane tools (list, snapshot, act answered over the extension session),
// their screencast frames and nav items go to the canvas through live.publish like any pane, every act is a
// pane_action in the ledger, and the HTTP routes and WebSocket upgrade are what panes.ts / minion pages mount.
import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  BrowserExtService,
  createBrowserExtHttp,
  type BrowserExtHttp,
  type ExtPaneEvent,
  type ExtPaneView,
} from "../../mission/src/browserext/index.ts";
import { OPEN_TAB_ADDRESS_NOT_CONNECTED, OPEN_TAB_NOT_CONNECTED, OPEN_TAB_WAIT_MS, type ExtApprove } from "../../mission/src/browserext/service.ts";
import { createFilePairingStore, PAIRING_FILE, type PairingStore } from "../../mission/src/browserext/pairing_store.ts";
import { APP_WINDOW_HOST, appWindowMarker, noAnswerNote, notSetUpNote } from "../../mission/src/openapp/auto.ts";
import { canonicalJson } from "../../pane/src/driver/safety.ts";
import { placeholderNavigateRefusal } from "../../pane/src/controller/act.ts";
import type { OwnerTurns } from "../../pane/src/controller/owner_turns.ts";
import { fenceUntrustedPageText } from "../../pane/src/driver/sensitive.ts";
import { OverlayPublisher, type SerialPublisher } from "../../pane/src/live/index.ts";
import { SHOT_MAX_CHARS, SHOT_QUALITIES } from "./fleet_panes.ts";
import { resolveAuxStateDir } from "./memory.ts";
import { askOwnerToRun, type OwnerAskDeps } from "../../tools/src/owner_ask.ts";
import type { AgentControl } from "./agent_control.ts";

/** The part of the core client the wiring uses (the pane CoreApi: ledger.append). */
export interface BrowserExtCore {
  call<T = unknown>(method: string, params?: unknown): Promise<T>;
}

export interface BrowserExtWiring {
  service: BrowserExtService;
  http: BrowserExtHttp;
  /** The pane controller (or null when the node has no CDP) with the extension's panes merged in. */
  panes<T extends object>(base: T | null): T;
  /** A picture of an attached tab that fits the fleet limit, asked of the extension at stepped quality (40/25/12)
   * like a CDP pane; "waiting" = attached but no picture yet; undefined = no such tab. */
  shot(paneId: string): Promise<{ jpeg: Uint8Array } | "waiting" | undefined>;
  /**
   * opens the address in a normal tab of this machine's real browser and attaches it through the Trellis browser add-on.
   * With no add-on connected the browser is started first (Edge, then Chrome, in the owner's desktop session) and the add-on is
   * waited for. Throws a BrowserExtError with a plain message. The overlord's own node and a minion share this one object
   * (nodeBrowserExt()), so the Open app routes of both reach it.
   */
  openTab(url: string, opts?: { waitMs?: number }): Promise<ExtPaneView>;
  /** True when this machine's browser add-on was paired and the pairing is still good (connected or not). Open app's auto choice. */
  paired(): boolean;
  /**
   * Attaches the add-on to the app window an installed Edge/Chrome app (`msedge --app-id=<id>`) opened after `since` (ms,
   * this machine's clock; the caller started the app just before). Starts no browser. Waits up to `waitMs` for the add-on to
   * connect. Throws a BrowserExtError with a plain message when it cannot (not connected, no such window, too old an add-on).
   */
  attachApp(o: { since: number; appId?: string; startUrl?: string; waitMs?: number }): Promise<ExtPaneView>;
  /** Lets go of a pane attached to the wrong app window (the browser detaches the tab; the pane is dropped). */
  releasePane(paneId: string): Promise<void>;
}

/** What startRealBrowser needs of the node's desktop (pane NodeDesktop.launch). */
export interface BrowserLauncherDesktop {
  launch?(name: string, opts?: { args?: string[] }): Promise<unknown>;
}

const NO_DESKTOP_BROWSER = "No desktop browser on this machine";

/** The fields of the agent's own pane_open; anything more (a stamp, mission, desktop command) is another caller's open. */
const PLAIN_OPEN_FIELDS = new Set(["agentId", "agent_id", "sessionId", "url", "viewport", "canvas", "real_browser", "stamp"]);

/** The canvas slot an agent's pane_open asked for: the tool's `canvas`, or the `stamp.in_canvas` the pane.open RPC turns it into (main | second). */
function askedCanvas(p: { canvas?: unknown; stamp?: unknown }): "main" | "canvas2" | undefined {
  if (p.canvas === "main" || p.canvas === "canvas2") return p.canvas;
  const slot = p.stamp && typeof p.stamp === "object" ? (p.stamp as { in_canvas?: unknown }).in_canvas : undefined;
  return slot === "main" ? "main" : slot === "second" || slot === "canvas2" ? "canvas2" : undefined;
}

const MISSION_STAMP_FIELDS = new Set(["mission_id", "task_id", "in_canvas"]);

function isMissionStamp(stamp: unknown): boolean {
  if (!stamp || typeof stamp !== "object" || Array.isArray(stamp)) return false;
  const s = stamp as { mission_id?: unknown; task_id?: unknown };
  return (typeof s.mission_id === "string" || typeof s.task_id === "string") &&
    Object.keys(stamp).every((k) => MISSION_STAMP_FIELDS.has(k));
}

/** A stamp that only says which canvas slot to show the page in, or a mission task's open, follows the agent's plain-open rule; any other stamp is another caller's. */
function plainStamp(stamp: unknown): boolean {
  if (stamp === undefined) return true;
  if (!stamp || typeof stamp !== "object" || Array.isArray(stamp)) return false;
  if (isMissionStamp(stamp)) return true;
  return Object.keys(stamp).every((k) => k === "in_canvas");
}

/** Plain message when the paired browser add-on is not connected (Edge is not running or closed). */
export function edgeNotRunningText(machine: string, app?: string): string {
  const m = machine.trim() || os.hostname();
  const a = app?.trim();
  const target = !a || /^the app$/i.test(a) ? "the app" : /^the\s+/i.test(a) ? a : `the ${a}`;
  return `Edge is not running on ${m}: open Edge and ${target} tab, then ask again`;
}

function isAddonNotConnectedError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return (
    err.message === OPEN_TAB_ADDRESS_NOT_CONNECTED ||
    err.message === OPEN_TAB_NOT_CONNECTED ||
    err.message === "the browser is not connected" ||
    err.message === "the browser disconnected"
  );
}

const RECONNECT_WINDOW_MS = 60_000;
const ADDON_RECONNECTING_TEXT = "The Kheira add-on is reconnecting (it was just updated). Try again in a minute.";

/** The plain refusal when the add-on could not open the page in the owner's Edge. Never starts with "Done". */
function notOpenedText(url: string, err: unknown): string {
  if (err instanceof Error && (err.message.startsWith("Edge is not running on ") || err.message === ADDON_RECONNECTING_TEXT)) return err.message;
  if (isAddonNotConnectedError(err)) return edgeNotRunningText(os.hostname());
  let site = url;
  try {
    site = new URL(url).host;
  } catch {
    /* keep the address as given */
  }
  const why = (err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").trim().replace(/[.\s]+$/, "");
  return `The Kheira browser add-on could not open ${site} in your Edge${why ? ` (${why})` : ""}. Nothing was opened, so there is no page to show.`;
}
const REAL_BROWSERS = ["Microsoft Edge", "Google Chrome"] as const;

/** Where each real browser's program file lives on Windows (checked in this order), for starting it on an address. */
function browserPrograms(env: Record<string, string | undefined>): Array<{ name: (typeof REAL_BROWSERS)[number]; paths: string[] }> {
  const pf86 = env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
  const pf = env.ProgramFiles || "C:\\Program Files";
  const local = env.LOCALAPPDATA;
  return [
    { name: "Microsoft Edge", paths: [`${pf86}\\Microsoft\\Edge\\Application\\msedge.exe`, `${pf}\\Microsoft\\Edge\\Application\\msedge.exe`] },
    { name: "Google Chrome", paths: [`${pf}\\Google\\Chrome\\Application\\chrome.exe`, `${pf86}\\Google\\Chrome\\Application\\chrome.exe`, ...(local ? [`${local}\\Google\\Chrome\\Application\\chrome.exe`] : [])] },
  ];
}

export interface StartRealBrowserOptions {
  /** The address to start the browser ON (as its start argument), so there is never an empty start page. */
  url?: string;
  /** Test seams: the OS, its environment and the file check (defaults: this process). */
  platform?: string;
  env?: Record<string, string | undefined>;
  exists?: (path: string) => boolean;
}

/**
 * starts this machine's real browser in the owner's desktop session through the desktop launcher: the
 * Start-menu name "Microsoft Edge", else "Google Chrome". A machine with no desktop (the Linux minion container) or with
 * neither browser answers "No desktop browser on this machine"; any other launcher failure keeps its own plain message.
 * A browser that started but showed no window in time counts as started (the add-on connects on its own).
 * With an address (web addresses only), on Windows, the browser's program file is started with the address as its start
 * argument (Edge first, then Chrome), so the page opens at once and the add-on attaches that tab; `onAddress` says it worked.
 * When no program file is found or none starts, it falls back to starting by name (onAddress false: the start page, as before).
 */
export async function startRealBrowser(desktop: BrowserLauncherDesktop | null | undefined, opts: StartRealBrowserOptions = {}): Promise<{ onAddress: boolean }> {
  const launch = desktop?.launch;
  if (!launch) throw new Error(NO_DESKTOP_BROWSER);
  const url = opts.url;
  if (url && /^https?:\/\//i.test(url) && !/["\u0000-\u001f]/.test(url) && (opts.platform ?? process.platform) === "win32") {
    const exists = opts.exists ?? ((p: string) => existsSync(p));
    for (const b of browserPrograms(opts.env ?? process.env)) {
      for (const exe of b.paths) {
        if (!exists(exe)) continue;
        try {
          await launch.call(desktop, `"${exe}"`, { args: [url] });
          return { onAddress: true };
        } catch (err) {
          if ((err as { code?: string } | null)?.code === "uia_no_window") return { onAddress: true };
          // this program did not start: try the next one, then the by-name way
        }
      }
    }
  }
  const errors: Array<Error & { code?: string }> = [];
  for (const name of REAL_BROWSERS) {
    try {
      await launch.call(desktop, name);
      return { onAddress: false };
    } catch (err) {
      const e = (err instanceof Error ? err : new Error(String(err))) as Error & { code?: string };
      if (e.code === "uia_no_window") return { onAddress: false };
      errors.push(e);
    }
  }
  if (errors.every((e) => e.code === "uia_failed")) throw new Error(NO_DESKTOP_BROWSER);
  const real = errors.find((e) => e.code !== "uia_failed") ?? errors[errors.length - 1]!;
  throw new Error(real.message || NO_DESKTOP_BROWSER);
}

// Exploring runs on the tab the owner attached in the add-on. Two hooks for that, kept here because every agent action
// on an attached tab, and every pane_open of an agent, goes through this file's pane proxy (BrowserExtWiring.panes):
//  - wrapExtAct: while an exploring session runs on a tab, its guard and its step recording wrap that tab's pane_act, the way
//    wire_learn.ts wraps a Kheira pane's actor (hookActor). Several wires of one node share the registry (one process, one node).
//  - setPaneOpenGuard: while an exploring session runs for an agent, that agent's pane_open is refused with a plain reason, so it
//    cannot open a hidden copy of the app and explore there out of the owner's sight.
export interface ExtActCall {
  paneId: string;
  agentId: string;
  request: Record<string, unknown>;
  opts: { intent?: string; signal?: AbortSignal } | undefined;
  /** Runs the act on the tab (the request as given, or another one such as a navigate back). */
  run(request?: Record<string, unknown>): Promise<unknown>;
}
export type ExtActWrap = (call: ExtActCall) => Promise<unknown>;
const extActWraps = new Map<string, ExtActWrap>();
/** The act kinds that can change the page: the host reads the page after one (not after wait or screenshot). */
const PAGE_CHANGING_KINDS: ReadonlySet<string> = new Set(["click", "type", "key", "scroll", "select", "navigate", "batch"]);
const extSnapshotTaps = new Map<string, (text: string, url: string) => void>();
/**
 * Wraps the pane_act of one attached tab until the returned function is called. A second wrap on the same tab replaces the first.
 * `onSnapshot` hears each page text the agent reads of that tab (pane_snapshot), so the guard judges the page the agent's refs belong to.
 */
export function wrapExtAct(paneId: string, wrap: ExtActWrap, onSnapshot?: (text: string, url: string) => void): () => void {
  extActWraps.set(paneId, wrap);
  if (onSnapshot) extSnapshotTaps.set(paneId, onSnapshot);
  return () => {
    if (extActWraps.get(paneId) === wrap) {
      extActWraps.delete(paneId);
      extSnapshotTaps.delete(paneId);
    }
  };
}
/** The wrap of a tab, if its pane_act is wrapped now. */
export function extActWrapFor(paneId: string): ExtActWrap | undefined {
  return extActWraps.get(paneId);
}

let paneOpenGuard: ((agentId: string) => string | undefined) | null = null;
/** The reason an agent may not open a pane now (a plain sentence), or undefined. Null removes the guard. */
export function setPaneOpenGuard(guard: ((agentId: string) => string | undefined) | null): void {
  paneOpenGuard = guard;
}
/** Throws the guard's refusal (code E_FORBIDDEN) for this agent, if there is one. */
export function assertPaneOpenAllowed(agentId: unknown): void {
  const why = typeof agentId === "string" && agentId ? paneOpenGuard?.(agentId) : undefined;
  if (why) throw Object.assign(new Error(why), { code: "E_FORBIDDEN" });
}

/** The node's browser extension, for the fleet pane_op path (list + screenshot work with no CDP pane controller). Set by main.ts. */
let nodeExt: BrowserExtWiring | null = null;
export function setNodeBrowserExt(w: BrowserExtWiring | null): void {
  nodeExt = w;
}
export function nodeBrowserExt(): BrowserExtWiring | null {
  return nodeExt;
}

export interface BrowserExtWiringOptions {
  nodeId: () => string;
  core: BrowserExtCore;
  publisher: SerialPublisher;
  onError?: (err: unknown) => void;
  /** Agent control's owner turns: an act on an add-on tab is reported to the owner's chat turn that asked for it. */
  ownerTurns?: Pick<OwnerTurns, "report">;
  requestTimeoutMs?: number;
  /** This node's desktop, to start the real browser (default: panes.ts nodeDesktop; tests pass a fake). */
  desktop?: () => BrowserLauncherDesktop | null | undefined;
  /** How long openTab waits for the add-on of a just-started browser to connect (default 45 s). */
  openTabWaitMs?: number;
  /**
   * The node's state folder (default: the aux state dir, resolveAuxStateDir). The add-on's pairing is kept in
   * <stateDir>/browser-pairing.json (a hash of the session secret, owner-only), so a restart or an update does not unpair it.
   */
  stateDir?: string;
  /** Where the pairing is kept (default: the file above; tests pass a memory store). */
  pairingStore?: PairingStore;
  /** Test seam: the OS, environment and file check startRealBrowser uses to find the browser's program file. */
  launchEnv?: Pick<StartRealBrowserOptions, "platform" | "env" | "exists">;
  /** The longest an AGENT's pane_open waits for the real browser's add-on before it falls back to the Trellis pane (default 8 s). */
  agentOpenWaitMs?: number;
  /** The longest an act waits for its ledger row (default 10 s); the act's own answer is never held back by the record. */
  ledgerTimeoutMs?: number;
  /** While the link to the core is down, a screencast frame is sent only this often as a probe (default 2 s). */
  linkProbeMs?: number;
  /** A tab that sent no picture for this long (a node that just restarted, a page that did not change) is asked of the add-on for a one-off picture (default 2.5 s). */
  liveQuietMs?: number;
  /** How often the quiet tabs are looked for (default 1 s). */
  liveCheckMs?: number;
  /** Test seam: the clock the add-on service uses (default Date.now); the service lets a tab's picture through every 500 ms of it. */
  now?: () => number;
  /** Optional external reconnecting state (e.g. from createAddonLink in panes.ts). */
  isReconnecting?: () => boolean;
  /** Asks the owner before a Delete, Buy, Send, Save or Upload on an add-on tab (sf2; panes.ts passes extOwnerApprove). Absent = refused. */
  approve?: ExtApprove;
}

/**
 * The owner's OK for a sensitive act on an add-on tab (sf2, K64 fix 4): the same wire as the terminal and the Windows desktop
 * (tools owner_ask.ts askOwnerToRun: a core escalation the Agent Chat shows with Approve / Deny), named by the tab's pane id,
 * the act's class and the page's origin. A decision made on this node (a minion page) ends the wait at once.
 */
export function extOwnerApprove(o: {
  call: OwnerAskDeps["call"];
  agentControl?: Pick<AgentControl, "onApprovalNotice" | "localDecisions"> | undefined;
  waitMs?: number;
}): ExtApprove {
  return (req) =>
    askOwnerToRun(
      {
        call: o.call,
        ...(o.waitMs ? { waitMs: o.waitMs } : {}),
        ...(o.agentControl
          ? {
              notice: (n) => o.agentControl!.onApprovalNotice(req.agent_id, n as never),
              watch: (id: string) => o.agentControl!.localDecisions.watch(id),
            }
          : {}),
      },
      {
        command: req.label,
        agentId: req.agent_id,
        workspace: "browser",
        pane_id: req.pane_id,
        kind: req.kind,
        class: req.class,
        origin: req.origin,
        summary: req.summary,
        ...(req.signal ? { signal: req.signal } : {}),
      },
    );
}

/** The core takes 512 KiB of body at most (the service lets 1.5 MB through); a picture over this stays with the page of this machine. */
const CORE_FRAME_MAX_BYTES = 480 * 1024;
/** This many publishes in a row that fail on the connection itself are a drop of the link; one lost picture is not. */
const LINK_DOWN_AFTER = 3;

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

export function createBrowserExt(o: BrowserExtWiringOptions): BrowserExtWiring {
  const t0 = performance.now();
  const clock = (): number => performance.now() - t0;
  const now = o.now ?? Date.now;
  let wasConnected = false;
  let disconnectedAt: number | undefined;
  // Frames, nav items and action items all go to the core through one link. A failure of that link (EPIPE and the like) is said ONCE
  // when it goes down and ONCE when it is back, never one line per frame (about 20 a minute on effibit01). While it is down a frame is
  // only tried as a probe every linkProbeMs, so a dead link is not hammered.
  let linkDown = false;
  let lastTry = 0;
  const probeMs = o.linkProbeMs ?? 2000;
  let failedInARow = 0;
  const linkFailed = (what: string, err: unknown): void => {
    // The core ANSWERED with a 4xx (a picture or item it did not take): the link works, so this is not a failure of the link
    if (/live\.publish failed \(4\d\d\)/.test(err instanceof Error ? err.message : String(err))) {
      linkWorked();
      return;
    }
    // The next picture follows within a second; one lost on a connection the core closed is no drop of the link
    if (++failedInARow < LINK_DOWN_AFTER || linkDown) return;
    linkDown = true;
    o.onError?.(new Error(`browser extension: the link to Kheira on this machine is down (${what}: ${err instanceof Error ? err.message : String(err)}); the canvas stops updating until it recovers`));
  };
  const linkWorked = (): void => {
    failedInARow = 0;
    if (!linkDown) return;
    linkDown = false;
    o.onError?.(new Error("browser extension: the link to Kheira on this machine is back; the canvas updates again"));
  };
  const framesInFlight = new Set<string>(); // panes whose last picture the core has not answered yet
  const linkPublisher = {
    publish: (fields: Parameters<SerialPublisher["publish"]>[0], body: Uint8Array) =>
      o.publisher.publish(fields, body).then(
        (r) => (linkWorked(), r),
        (err: unknown) => {
          linkFailed(fields.kind.replace(/^live\./, ""), err);
          throw err;
        },
      ),
  } as unknown as SerialPublisher;
  const fail = (_what: string) => (_err: unknown): void => {
    /* already counted by the link note above: one line down, one line back */
  };
  // Hands a frame to the local viewers (the tap of the publisher) without the core: used while the link to the core is down.
  const localFrame = (fields: Parameters<SerialPublisher["publish"]>[0], body: Uint8Array): void => {
    try {
      o.publisher.tap?.({ ...fields, v: 1, origin: "aux", ts: new Date().toISOString(), corr_id: null, body_len: body.byteLength } as never, body);
    } catch {
      /* a broken local viewer never stops the add-on */
    }
  };
  const overlay = (paneId: string): OverlayPublisher => new OverlayPublisher({ publisher: linkPublisher, paneId, paneClock: clock });
  const bare = (paneId: string, item: Record<string, unknown>): Promise<unknown> =>
    linkPublisher.publish({ kind: "live.overlay", pane_id: paneId, body_type: "application/json" }, Buffer.from(canonicalJson({ ...item, t_ms: Math.round(clock()) }), "utf8"));

  // The newest picture of each tab, and the newest one small enough for the fleet (a big one is skipped, not re-encoded)
  const frames = new Map<string, { last: Uint8Array; fit?: Uint8Array }>();
  // When each tab's last picture came (and the step it carried), and when the quiet-tab check may ask it again
  const lastFrameAt = new Map<string, number>();
  const lastStep = new Map<string, number>();
  const nextAskAt = new Map<string, number>();
  const quietMs = o.liveQuietMs ?? 2500;
  const fits = (j: Uint8Array): boolean => Math.ceil(j.length / 3) * 4 <= SHOT_MAX_CHARS;

  const onPane = (ev: ExtPaneEvent): void => {
    syncConnectionState();
    if (ev.type === "detached") {
      frames.delete(ev.pane_id);
      lastFrameAt.delete(ev.pane_id);
      lastStep.delete(ev.pane_id);
      nextAskAt.delete(ev.pane_id);
      void bare(ev.pane_id, { item: "pane_closed" }).catch(fail("pane_closed"));
      return;
    }
    // nav gives the canvas the tab's title and origin (the pickers show the title)
    void bare(ev.pane.pane_id, { item: "nav", title: ev.pane.title, origin: originOf(ev.pane.url), url: ev.pane.url }).catch(fail("nav"));
  };

  // One picture to the core: held back while the last one is unanswered or the link is down (the page gets it locally)
  const toCore = (paneId: string, fields: Parameters<SerialPublisher["publish"]>[0], jpeg: Uint8Array): void => {
    if (framesInFlight.has(paneId)) {
      // The core has not answered the last picture yet (slow, or silent): this one goes to the page only, so the page's
      // canvas never waits on the core, and the serial publisher does not queue pictures behind a stuck one
      localFrame(fields, jpeg);
      return;
    }
    if (linkDown) {
      const t = Date.now();
      if (t - lastTry < probeMs) {
        // The link to the core is down, but the page of this machine does not need the core: it still gets the picture
        // (the publisher's tap is what feeds the page's canvas; a frame sent to the core would have passed it on the way)
        localFrame(fields, jpeg);
        return; // one frame in a while finds out whether the link is back
      }
      lastTry = t;
    }
    framesInFlight.add(paneId);
    void linkPublisher
      .publish(fields, jpeg)
      .catch(fail("frame"))
      .finally(() => {
        framesInFlight.delete(paneId);
      });
  };
  // A picture that is still too big for the core is asked of the add-on again, small (the screencast and the tab are left alone)
  const reshooting = new Set<string>();
  const reshoot = async (paneId: string, fields: Parameters<SerialPublisher["publish"]>[0], big: Uint8Array): Promise<void> => {
    for (const quality of SHOT_QUALITIES) {
      try {
        const r = await service.shot(paneId, quality);
        if (r.jpeg.byteLength <= CORE_FRAME_MAX_BYTES) {
          const prev = frames.get(paneId);
          frames.set(paneId, { last: r.jpeg, ...(fits(r.jpeg) ? { fit: r.jpeg } : prev?.fit ? { fit: prev.fit } : {}) });
          toCore(paneId, { ...fields, ...(r.w > 0 && r.h > 0 ? { w: r.w, h: r.h, css_w: r.w, css_h: r.h } : {}) }, r.jpeg);
          return;
        }
      } catch {
        break; // a closed tab, an add-on that cannot answer, a timeout
      }
    }
    localFrame(fields, big); // nothing smaller came: the page of this machine still gets the picture
  };

  // One picture of a tab on its way to the page and the core; from the add-on's screencast or, when the screencast is quiet, a one-off picture
  const deliver = (paneId: string, f: { jpeg: Uint8Array; w: number; h: number; step: number }): void => {
    lastStep.set(paneId, Math.max(0, f.step));
    const prev = frames.get(paneId);
    frames.set(paneId, { last: f.jpeg, ...(fits(f.jpeg) ? { fit: f.jpeg } : prev?.fit ? { fit: prev.fit } : {}) });
    const fields = {
      kind: "live.frame" as const,
      pane_id: paneId,
      body_type: "image/jpeg" as const,
      t_ms: Math.round(clock()),
      profile: "full",
      source: "cdp",
      w: f.w,
      h: f.h,
      css_w: f.w,
      css_h: f.h,
      scale: 1,
      scroll_x: 0,
      scroll_y: 0,
      quality: 70,
      step: Math.max(0, f.step),
      masked: 0,
      lease: { state: "agent", holder: "agent" },
    };
    // A picture over the core's cap never goes to the core (it answers 400 early and closes the connection while the body is still
    // being written: the "read EPIPE" and the link "down" every few minutes).
    // The add-on shrinks its pictures to fit, so this is only the last resort (an older add-on, a failed shrink): ask the add-on for
    // a small one-off picture and send that, so the overlord's picture still updates. Only when it cannot is the big one kept on the page.
    if (f.jpeg.byteLength > CORE_FRAME_MAX_BYTES) {
      if (!reshooting.has(paneId) && service.canShot(paneId)) {
        reshooting.add(paneId);
        void reshoot(paneId, fields, f.jpeg).finally(() => reshooting.delete(paneId));
      } else {
        localFrame(fields, f.jpeg);
      }
      return;
    }
    toCore(paneId, fields, f.jpeg);
  };

  const service = new BrowserExtService({
    nodeId: o.nodeId,
    store: o.pairingStore ?? createFilePairingStore(path.join(resolveAuxStateDir(o.stateDir), PAIRING_FILE)),
    ...(o.stateDir ? { stateDir: o.stateDir } : {}),
    ...(o.requestTimeoutMs ? { requestTimeoutMs: o.requestTimeoutMs } : {}),
    ...(o.now ? { now: o.now } : {}),
    ...(o.approve ? { approve: o.approve } : {}),
    // one pane_action per act, like the pane controller writes (ledger.append, kind pane_action)
    // The record never holds the act: a core that does not answer in ledgerTimeoutMs ends the wait (the act's own answer stands)
    audit: async (agentId, payload) => {
      const waitMs = o.ledgerTimeoutMs ?? 10_000;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const r = await Promise.race([
          o.core.call<Array<{ event_id?: string }>>("ledger.append", {
            events: [{ agent_id: agentId, kind: "pane_action", sensitivity: "internal", payload }],
          }),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error(`the core did not answer the action record in ${Math.round(waitMs / 1000)} s`)), waitMs);
            timer.unref?.();
          }),
        ]);
        return Array.isArray(r) ? r[0]?.event_id : undefined;
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
    onFrame: (paneId, f) => {
      lastFrameAt.set(paneId, Date.now());
      nextAskAt.delete(paneId);
      deliver(paneId, f);
    },
    onPane,
    onAction: (paneId, item) => {
      void overlay(paneId).action(item).catch(fail("action"));
    },
    ...(o.onError ? { onError: o.onError } : {}),
  });

  // After a node restart the add-on reconnects and lists its tabs again, but a tab whose screencast says nothing (a page that
  // did not change, a tab the browser does not paint, an add-on whose picture feed did not come back) stayed at one picture for good, and the
  // overlord kept the old one. A tab with no picture for liveQuietMs is asked of the add-on for a one-off picture (the add-on re-encodes its
  // newest screencast frame; the tab is never asked to draw again) and that goes out like a screencast frame. A tab that stays quiet is
  // asked again after four times as long, so a page that really did not change costs a small picture every 10 s, not every 2.5 s.
  const seenAt = new Map<string, number>();
  const asking = new Set<string>();
  const askQuiet = async (paneId: string): Promise<void> => {
    asking.add(paneId);
    const askedAt = Date.now();
    try {
      for (const quality of SHOT_QUALITIES) {
        const r = await service.shot(paneId, quality);
        if (r.jpeg.byteLength > CORE_FRAME_MAX_BYTES) continue;
        const now = Date.now();
        if (!service.list().some((p) => p.pane_id === paneId)) return;
        // a screencast frame that came while the add-on was answering is newer than this picture
        if ((lastFrameAt.get(paneId) ?? 0) > askedAt) return;
        lastFrameAt.set(paneId, now);
        deliver(paneId, { jpeg: r.jpeg, w: r.w, h: r.h, step: lastStep.get(paneId) ?? 0 });
        return;
      }
    } catch {
      /* a closed tab, an add-on that cannot answer, a timeout: asked again later */
    } finally {
      asking.delete(paneId);
    }
  };
  const quietTimer = setInterval(() => {
    const now = Date.now();
    const live = service.list();
    for (const id of [...seenAt.keys()]) if (!live.some((p) => p.pane_id === id)) (seenAt.delete(id), lastFrameAt.delete(id), nextAskAt.delete(id), lastStep.delete(id));
    for (const p of live) {
      const id = p.pane_id;
      if (!seenAt.has(id)) seenAt.set(id, now);
      if (asking.has(id) || reshooting.has(id) || !service.canShot(id)) continue;
      const due = nextAskAt.get(id) ?? Math.max(lastFrameAt.get(id) ?? 0, seenAt.get(id) ?? now) + quietMs;
      if (now < due) continue;
      nextAskAt.set(id, now + quietMs * 4);
      void askQuiet(id);
    }
  }, o.liveCheckMs ?? 1000);
  quietTimer.unref?.();
  const closeService = service.close.bind(service);
  service.close = (): void => {
    clearInterval(quietTimer);
    closeService();
  };

  type Panes = {
    open?: (p: Record<string, unknown>) => Promise<unknown>;
    list?: (agentId?: string) => unknown[];
    snapshot?: (paneId: string, agentId: string, opts?: { full?: boolean }) => Promise<unknown>;
    act?: (paneId: string, agentId: string, request: Record<string, unknown>, opts?: { intent?: string; signal?: AbortSignal }) => Promise<unknown>;
    yieldLease?: (paneId: string, agentId: string, reason?: string) => Promise<unknown>;
    applyLease?: (req: { pane_id: string; op: string; login?: string; role?: string; note?: string; lease_id?: string }) => Promise<unknown>;
    close?: (paneId: string, reason?: string) => Promise<void>;
    setCanvas?: (slots: { main?: string | null; second?: string | null }) => void;
  };
  /** One read of an add-on tab for the agent: the page text fenced as outside data, shown to the tab's guard tap. */
  const readTab = async (paneId: string, opts?: { full?: boolean }) => {
    const r = await service.snapshot(paneId, opts);
    extSnapshotTaps.get(paneId)?.(r.text, r.url);
    return { text: fenceUntrustedPageText(r.text), url: r.url, title: r.title };
  };
  /** One act on an add-on tab, with the page read after it. */
  const actOnTab = async (paneId: string, agentId: string, request: Record<string, unknown>, opts?: { intent?: string; signal?: AbortSignal }): Promise<Awaited<ReturnType<typeof service.act>>> => {
    // An add-on tab is never sent to a placeholder / reserved address either (a batch's navigate steps included)
    const steps = request && (request as { kind?: unknown }).kind === "batch" && Array.isArray((request as { actions?: unknown }).actions) ? ((request as { actions: unknown[] }).actions) : [request];
    const fake = steps.map((a) => placeholderNavigateRefusal(a)).find(Boolean);
    if (fake) return { ok: false, step: 0, kind: "navigate", summary: "navigate refused (placeholder_address)", error: { code: "placeholder_address", message: fake } };
    const wrap = extActWraps.get(paneId);
    const r = wrap
      ? ((await wrap({ paneId, agentId, request, opts, run: (req) => service.act(paneId, agentId, req ?? request, opts) })) as Awaited<ReturnType<typeof service.act>>)
      : await service.act(paneId, agentId, request, opts);
    if (r.snapshot) return { ...r, snapshot: { text: fenceUntrustedPageText(r.snapshot.text) } };
    // The add-on answers an act without the page after it; one read says what the act changed (or that nothing happened), like every other pane.
    // A read that fails leaves the act's own answer as it is.
    if (r.ok && !PAGE_CHANGING_KINDS.has(String(request.kind))) return r;
    const look = await readTab(paneId).catch(() => undefined);
    return look ? { ...r, snapshot: look } : r;
  };
  const syncConnectionState = (): void => {
    if (service.status().connected) {
      wasConnected = true;
      disconnectedAt = undefined;
    } else if (wasConnected && disconnectedAt === undefined) {
      disconnectedAt = now();
    }
  };
  const isReconnecting = (): boolean => {
    syncConnectionState();
    if (service.status().connected) return false;
    if (o.isReconnecting?.()) return true;
    return wasConnected && disconnectedAt !== undefined && now() - disconnectedAt < RECONNECT_WINDOW_MS;
  };
  const unavailable = (what: string) => {
    if (service.isPaired() && !service.status().connected) {
      return Object.assign(new Error(isReconnecting() ? ADDON_RECONNECTING_TEXT : edgeNotRunningText(os.hostname())), { code: "E_UNAVAILABLE" });
    }
    return Object.assign(new Error(`${what}: no browser pane controller on this node`), { code: "E_UNAVAILABLE" });
  };
  const asEdgeNotRunning = (err: unknown, app?: string, reconnecting = false): Error | undefined => {
    if (!service.isPaired() || service.status().connected) return undefined;
    if (!(err instanceof Error)) return undefined;
    const code = (err as { code?: unknown }).code;
    if (isAddonNotConnectedError(err) || code === "E_UNAVAILABLE" || code === "detached") {
      if (reconnecting || isReconnecting()) {
        return Object.assign(new Error(ADDON_RECONNECTING_TEXT), { code: "E_UNAVAILABLE" });
      }
      return Object.assign(new Error(edgeNotRunningText(os.hostname(), app)), { code: "E_UNAVAILABLE" });
    }
    return undefined;
  };

  // opts.waitMs: a caller that must answer within a deadline (a minion answering the overlord's open-app ask) waits less
  const openRealTab = async (url: string, opts: { waitMs?: number; reconnecting?: boolean } = {}): Promise<ExtPaneView> => {
    try {
      return await service.openTab(url, {
        launchBrowser: async (address) => {
          // lazy: panes.ts imports this file, so its nodeDesktop is read at call time
          const desktop = o.desktop ? o.desktop() : (await import("./panes.ts")).nodeDesktop();
          // The browser starts ON the address, so the owner never sees an empty page while the add-on wakes
          const r = await startRealBrowser(desktop, { url: address, ...(o.launchEnv ?? {}) });
          return r.onAddress ? { started_on_address: true } : undefined;
        },
        ...(opts.waitMs ? { waitMs: opts.waitMs } : o.openTabWaitMs ? { waitMs: o.openTabWaitMs } : {}),
      });
    } catch (err) {
      throw asEdgeNotRunning(err, undefined, opts.reconnecting) ?? err;
    }
  };

  // The add-on is handed a marker address that means "attach the app window opened since then" (it never opens a tab for it)
  const attachApp = async (a: { since: number; appId?: string; startUrl?: string; waitMs?: number }): Promise<ExtPaneView> => {
    let pane: ExtPaneView;
    try {
      pane = await service.openTab(appWindowMarker(a.since, a.appId, a.startUrl), {
        // the app is already started: no browser to start; with no add-on connected yet, wait for it (then attach_tab is used)
        launchBrowser: async () => ({ started_on_address: true }),
        ...(a.waitMs ? { waitMs: a.waitMs } : o.openTabWaitMs ? { waitMs: o.openTabWaitMs } : {}),
      });
    } catch (err) {
      throw asEdgeNotRunning(err) ?? err;
    }
    let host = "";
    try {
      host = new URL(pane.url).hostname;
    } catch {
      /* no address: not the marker */
    }
    if (host === APP_WINDOW_HOST) throw Object.assign(new Error("The Kheira browser add-on on this machine is older and cannot attach an app window; update the add-on."), { code: "E_UNAVAILABLE" });
    return pane;
  };

  return {
    service,
    http: createBrowserExtHttp(service),
    paired: () => service.isPaired(),
    openTab: openRealTab,
    attachApp,
    async releasePane(paneId) {
      service.releasePane(paneId);
    },
    async shot(paneId) {
      if (!service.list().some((p) => p.pane_id === paneId)) return undefined;
      // The live screencast frame (JPEG q60, 1280x800) is 110k-175k chars on a real page, over the fleet limit, so ask
      // the extension for a one-off picture and step the quality down until it fits (the screencast is left alone)
      let asked: unknown;
      // an older extension (no "shot" in its hello) is not asked: the plain behaviour stays (a fitting live frame, else waiting)
      if (!service.canShot(paneId)) {
        const f = frames.get(paneId);
        const jpeg = f && (fits(f.last) ? f.last : f.fit);
        return jpeg ? { jpeg } : "waiting";
      }
      for (const quality of SHOT_QUALITIES) {
        try {
          const r = await service.shot(paneId, quality);
          if (fits(r.jpeg)) return { jpeg: r.jpeg };
        } catch (err) {
          asked = err; // an older extension that cannot answer, a closed tab, a timeout: use a screencast frame if one fits
          break;
        }
      }
      const f = frames.get(paneId);
      const jpeg = f && (fits(f.last) ? f.last : f.fit);
      if (jpeg) return { jpeg };
      if (asked && !f) throw asked;
      throw Object.assign(new Error("E_UNAVAILABLE: the picture is too large to send"), { code: "E_UNAVAILABLE" });
    },
    panes<T extends object>(base: T | null): T {
      const b = (base ?? {}) as Panes;
      // The opener the base had when it was wrapped. If anything later puts a function on the base that calls this proxy's open
      // again (wire_learn's guard did, through the merged object), the second entry goes to this one instead of round again.
      const origOpen = typeof b.open === "function" ? b.open : undefined;
      const inOpen = new AsyncLocalStorage<true>();
      const openBase = (rest: Record<string, unknown>): Promise<unknown> => {
        if (inOpen.getStore()) {
          if (!origOpen) throw unavailable("pane_open");
          return origOpen.call(b, rest);
        }
        return inOpen.run(true, () => b.open!(rest));
      };
      const own: Panes = {
        // The agent's pane_open opens web addresses in Trellis's own browser by default; the real browser only when
        // real_browser is explicitly true.
        // An explicit Trellis-browser open (trellisOnly) skips the real browser even if real_browser is true; the marker
        // is not handed on.
        open: async (p) => {
          assertPaneOpenAllowed(p.agentId ?? p.agent_id);
          if (p.trellisOnly === true) {
            if (!b.open) throw unavailable("pane_open");
            const { trellisOnly: _own, real_browser: _rb, ...rest } = p;
            return openBase(rest);
          }
          const url = typeof p.url === "string" ? p.url.trim() : "";
          let note = "";
          const web = /^https?:\/\//i.test(url);
          // While the add-on is paired, an agent's plain "open this page" opens a NEW tab in the owner's Edge (it used to open a
          // hidden Trellis pane the owner could not see, or the agent navigated an attached tab away). real_browser false asks for Kheira's own
          // browser; an open that carries more than the plain fields (a stamp, a mission, a desktop command) is not the agent's page open.
          const plain = Object.keys(p).every((k) => PLAIN_OPEN_FIELDS.has(k)) && plainStamp((p as { stamp?: unknown }).stamp);
          const missionOpen = isMissionStamp((p as { stamp?: unknown }).stamp);
          const canvas = askedCanvas(p as { canvas?: unknown; stamp?: unknown });
          const implicitReal = web && plain && p.real_browser === undefined && service.isPaired();
          if ((p.real_browser === true && web) || implicitReal) {
            const machine = os.hostname();
            if (service.isPaired()) {
              try {
                const reconnecting = isReconnecting();
                const waitMs = reconnecting
                  ? (o.openTabWaitMs ?? OPEN_TAB_WAIT_MS)
                  : Math.min(o.openTabWaitMs ?? OPEN_TAB_WAIT_MS, o.agentOpenWaitMs ?? 8_000);
                // An agent waits for the add-on only a short while, then the Trellis pane opens with a plain note
                const v = await openRealTab(url, { waitMs, reconnecting });
                // Only a tab that is really listed is an open page
                if (!service.list().some((x) => x.pane_id === v.pane_id)) throw new Error("the tab closed again straight away");
                if (canvas === "main") service.setCanvas({ main: v.pane_id });
                else if (canvas === "canvas2") service.setCanvas({ second: v.pane_id });
                const snap = await service.snapshot(v.pane_id).then((r) => fenceUntrustedPageText(r.text), () => undefined);
                return {
                  pane: {
                    ...v,
                    ...(p.stamp !== undefined ? { stamp: p.stamp } : {}),
                    in_canvas: canvas === "main" ? "main" : canvas === "canvas2" ? "second" : v.in_canvas,
                  },
                  ...(snap ? { snapshot: snap } : {}),
                };
              } catch (err) {
                if ((err as { code?: unknown } | null)?.code === "E_BAD_REQUEST" || (!b.open && (!implicitReal || missionOpen))) throw err;
                // The owner did not ask for Kheira's own browser, so a page that could not open in their Edge is not opened somewhere else
                // and called done: the answer says plainly that nothing was opened (except mission opens, which fall back to Kheira's own pane).
                if (implicitReal && !missionOpen) throw Object.assign(new Error(notOpenedText(url, err)), { code: "E_UNAVAILABLE" });
                note = noAnswerNote(machine);
              }
            } else if (b.open) note = notSetUpNote(machine);
          }
          if (!b.open) throw unavailable("pane_open");
          const { real_browser: _rb, ...rest } = p;
          const r = (await openBase(rest)) as { snapshot?: string };
          return note ? { ...r, snapshot: r.snapshot ? `${note}\n\n${r.snapshot}` : note } : r;
        },
        list: (agentId) => (syncConnectionState(), [...(b.list ? b.list(agentId) : []), ...service.list()]),
        async snapshot(paneId, agentId, opts) {
          if (!service.isExtId(paneId)) {
            if (!b.snapshot) throw unavailable("pane_snapshot");
            return b.snapshot(paneId, agentId, opts);
          }
          return readTab(paneId, opts);
        },
        async act(paneId, agentId, request, opts) {
          if (!service.isExtId(paneId)) {
            if (!b.act) throw unavailable("pane_act");
            return b.act(paneId, agentId, request, opts);
          }
          const r = await actOnTab(paneId, agentId, request, opts);
          // K31: the owner's chat turn that asked for this act is told what it did (the pane controller does the same for Trellis panes)
          for (const st of r.steps ?? [r]) o.ownerTurns?.report(agentId, { pane_id: paneId, step: st.step, kind: st.kind, ok: st.ok, summary: st.summary, ...(st.error ? { error: st.error } : {}) });
          return r;
        },
        async yieldLease(paneId, agentId, reason) {
          if (!service.isExtId(paneId)) {
            if (!b.yieldLease) throw unavailable("pane_lease");
            return b.yieldLease(paneId, agentId, reason);
          }
          throw Object.assign(new Error("a tab the owner attached cannot be yielded; the owner detaches it in the extension"), { code: "E_FORBIDDEN" });
        },
        async applyLease(req) {
          if (!service.isExtId(req.pane_id)) {
            if (!b.applyLease) throw unavailable("pane_lease");
            return b.applyLease(req);
          }
          return service.applyLease(req);
        },
        // Close app on an add-on tab asks the add-on to drop it (releasePane): the add-on closes tabs it opened itself and only detaches owner-attached tabs.
        async close(paneId, reason) {
          if (service.isExtId(paneId)) {
            service.releasePane(paneId);
            return;
          }
          if (b.close) return b.close(paneId, reason);
        },
        setCanvas(slots) {
          service.setCanvas(slots);
          b.setCanvas?.(slots);
        },
      };
      // Code that replaces one of these methods on the merged object (ctl.open = guarded, and delete ctl.open to undo it) must
      // change what a caller of the proxy gets, and must NOT land on the base: there it would sit under this proxy's own open, which
      // calls it, and the guard's "call the old open" would call this proxy again, forever (Maximum call stack size exceeded).
      const overrides = new Map<PropertyKey, unknown>();
      const isOwn = (p: PropertyKey): boolean => Object.prototype.hasOwnProperty.call(own, p);
      return new Proxy((base ?? {}) as object, {
        get(t, p) {
          if (overrides.has(p)) return overrides.get(p);
          if (isOwn(p)) return (own as Record<PropertyKey, unknown>)[p];
          const v = Reflect.get(t, p, t);
          return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(t) : v;
        },
        set(t, p, v) {
          if (isOwn(p)) {
            overrides.set(p, v);
            return true;
          }
          return Reflect.set(t, p, v);
        },
        deleteProperty(t, p) {
          if (isOwn(p)) {
            overrides.delete(p);
            return true;
          }
          return Reflect.deleteProperty(t, p);
        },
      }) as T;
    },
  };
}
