// Browser extension node side (docs/spec/01-prd.md). The owner's own Chrome, with the Trellis
// extension, pairs to this node with a single-use 30-second ticket and opens one session (WebSocket). Every tab the
// owner attaches becomes a pane (pane_id x-<tab_id>-<session>, source browser_ext) the agent reads (snapshot) and
// drives (act) over that session. Prototype, open mode: no gate beyond the trust mode; typing into a password, payment
// or one-time-code field is refused here, and every act is recorded like a pane action (audit + overlay).
// sf2 (K64 fix 4, docs/v1.3.0/k64-card-safety-holes.md section 5): a Delete, Buy, Pay, Send, Accept-terms, Save, Upload or form
// submit by its target's words, and Enter that submits a non-search field, asks the owner first (option approve) on the same
// wire as the terminal and the pane; the words are the ref's role and name from the tab's last snapshot (targetsOf), the
// verdict is pane/src/driver/safety.ts classifyAction + isSensitiveAct (sf1). R73: a plain click, an x/y click, a scroll or a read never asks.
import { randomBytes, randomUUID } from "node:crypto";

import { hashToken, type PairingRecord, type PairingStore } from "./pairing_store.ts";
import type { WsConn } from "./ws.ts";
import { TabHolds, type PaneSession } from "./holds.ts";
import { resolveReleaseVersion } from "../web/version.ts";
import { createLogger, type Logger } from "../../../aux-sdk/src/log.ts";
import { classifyAction, isSensitiveAct, type SafetyClassification } from "../../../pane/src/driver/safety.ts";
import type { TargetMetadata } from "../../../pane/src/driver/sensitive.ts";

export const TICKET_TTL_MS = 30_000;
/** A pairing ends only when the owner unpairs or after this long with no connection (it was 12 hours and lived in memory only). */
export const SESSION_IDLE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** How often a busy session's "last seen" is written to disk (a restart then loses at most this much of it). */
const PERSIST_EVERY_MS = 60 * 60 * 1000;
export const REQUEST_TIMEOUT_MS = 30_000;
/** How long openTab waits for the extension of a just-started browser to connect. */
export const OPEN_TAB_WAIT_MS = 45_000;
export const OPEN_TAB_NOT_CONNECTED = "Started your browser, but the Kheira browser add-on did not connect. Install it and pair it once (Menu > Connect my browser), then try again.";
/** The browser was started on the address (the page is open) but the add-on never connected, so Kheira cannot use that tab. */
export const OPEN_TAB_ADDRESS_NOT_CONNECTED = "The page is open in your browser, but the Kheira browser add-on did not connect, so Kheira cannot use it yet. Check that the add-on is installed and paired (Menu > Connect my browser), then try again.";
export const OPEN_TAB_TOO_OLD = "Update the Kheira browser add-on (reload it) to use Open in my real browser.";
/** What a request to an out-of-date add-on says when it does not answer (instead of "did not answer"). */
export const EXT_OUT_OF_DATE = "The browser add-on is out of date: update it";
export const SNAPSHOT_BUDGET = 6000;

export interface ExtStatusSummary {
  connected?: boolean;
  browser?: string;
  ext_version?: string;
  current_ext_version?: string;
  download?: string;
}

/** Plain browser name and possessive for update messages. */
export function extBrowserLabel(browser: string | undefined): { name: string; possessive: string } {
  const raw = (browser ?? "").trim();
  if (/\bedge\b/i.test(raw)) return { name: "Edge", possessive: "Edge's" };
  if (/\bchrome\b/i.test(raw)) return { name: "Chrome", possessive: "Chrome's" };
  if (raw) return { name: raw, possessive: `${raw}'s` };
  return { name: "browser", possessive: "your browser's" };
}

let registeredBrowserStatus: (() => ExtStatusSummary | null | undefined) | null = null;

/** Registers the active node's browser-ext status supplier so createAssist reads it without wiring in aux-node. */
export function registerBrowserStatusSupplier(fn: (() => ExtStatusSummary | null | undefined) | null): void {
  registeredBrowserStatus = fn;
}

/** Reads the registered node browser-ext status supplier, or null when none is registered. */
export function getRegisteredBrowserStatus(): ExtStatusSummary | null {
  return registeredBrowserStatus ? (registeredBrowserStatus() ?? null) : null;
}

/** Plain one-line notice when a connected add-on is older than Kheira; null when equal, newer, or disconnected. */
export function extUpdateMessage(status: ExtStatusSummary | null | undefined, includeUrl = false): string | null {
  if (!status?.connected) return null;
  const ext = (status.ext_version ?? "").trim();
  const cur = (status.current_ext_version ?? "").trim();
  if (!ext || !cur || !versionOlder(ext, cur)) return null;
  const { name, possessive } = extBrowserLabel(status.browser);
  const base = `Your ${name} add-on is ${ext}, Kheira is ${cur}: open ${possessive} extensions page and press Reload on the Kheira add-on, or get the new one here`;
  if (!includeUrl) return base;
  const dl = (status.download ?? "").trim() || "/get/trellis-browser-ext.zip";
  return `${base} (${dl})`;
}

/** true when `v` is a dotted version older than `current` (a missing or odd version is not compared). */
function versionOlder(v: string | undefined, current: string): boolean {
  const a = (v ?? "").trim().replace(/^v/i, "").split(".").map((n) => Number.parseInt(n, 10));
  if (a.length === 0 || a.some((n) => !Number.isFinite(n))) return false;
  const b = current.split(".").map((n) => Number.parseInt(n, 10));
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x < y;
  }
  return false;
}
/** At most 2 frames a second reach the canvas (the extension caps itself; the node enforces it too). */
const FRAME_MIN_GAP_MS = 500;
const FRAME_MAX_BYTES = 1_500_000;
const TICKET_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const PAIR_FAIL_LIMIT = 10;
const PAIR_FAIL_WINDOW_MS = 60_000;

export class BrowserExtError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "BrowserExtError";
    this.code = code;
  }
}

export interface ExtMission {
  id: string;
  name: string;
}

export interface ExtTab {
  tab_id: string;
  title: string;
  url: string;
}

export interface ExtPaneView {
  pane_id: string;
  app: string;
  url: string;
  title: string;
  source: "browser_ext";
  /** The mission this tab belongs to (the one selected on the Operation page when it was attached, re-stamped on a switch); absent = no mission. */
  mission_id?: string;
  mission_name?: string;
  opened_by: string;
  opened_at: string;
  in_canvas: "main" | "second" | "none";
  lease: { state: "agent" | "human" | "paused"; holder: string; lease_id?: string };
  next_step: number;
  /** The version and browser the add-on this tab came through said in its hello (the canvas says when it is older than Kheira). */
  ext_version?: string;
  ext_browser?: string;
  /** The one session (mission, chat session, exploring run) that holds this tab now; absent = free. */
  session?: PaneSession;
  /** That session in plain words (session.label), the name the canvas labels the tab with. */
  session_name?: string;
}

export interface ExtActView {
  ok: boolean;
  step: number;
  kind: string;
  summary: string;
  result?: string;
  event_id?: string;
  error?: { code: string; message: string };
  steps?: ExtActView[];
  snapshot?: { text: string };
}

export type ExtPaneEvent =
  | { type: "attached"; pane: ExtPaneView }
  | { type: "updated"; pane: ExtPaneView }
  | { type: "detached"; pane_id: string; reason: string };

export interface ExtActionItem {
  event_id: string;
  step: number;
  actor: string;
  kind: string;
  tier: "ax";
  label?: string;
  summary: string;
  text_preview?: string;
  secret: boolean;
  irreversible: boolean;
  result: "ok" | "failed" | "waiting" | "denied";
}

/** What the owner is asked before a sensitive act on an add-on tab (sf2); built on tools owner_ask.ts askOwnerToRun by the node. */
export interface ExtApproveRequest {
  pane_id: string;
  agent_id: string;
  /** The act: click, type, select or key. */
  kind: string;
  /** The target in a few words, e.g. button "Delete". */
  label: string;
  /** The irreversible class (pane safety.ts): pay, delete, send, accept_terms or submit_unknown_form. */
  class: string;
  origin: string;
  /** What the chat says, in plain words. */
  summary: string;
  signal?: AbortSignal;
}
export type ExtApprove = (req: ExtApproveRequest) => Promise<{ approved: boolean; message?: string }>;

/** A ref's role and name as the tab's last snapshot gave them (browser-ext snapshot.ts formatElementLine and refs[]). */
interface ExtTarget {
  role: string;
  name: string;
}

export interface BrowserExtLearnHandler {
  status(paneId: string): Promise<Record<string, unknown>> | Record<string, unknown>;
  startApi(paneId: string, appName?: string): Promise<Record<string, unknown>>;
  stopApi(paneId: string): Promise<Record<string, unknown>>;
  startRec(paneId: string, name: string, appName?: string): Promise<Record<string, unknown>>;
  stopRec(paneId: string, save?: boolean): Promise<Record<string, unknown>>;
  decideApproval(id: string, decision: "approve" | "deny"): boolean;
}

export interface BrowserExtOptions {
  nodeId: string | (() => string);
  /** The mission selected on this node now (Operation page picker); null/absent = none. Read when a tab attaches (late-bindable: bindMission). */
  mission?: () => ExtMission | null;
  /** The mission an agent's running task belongs to (the mission runner); undefined = none (late-bindable: bindMission). */
  missionOfAgent?: (agentId: string) => string | undefined;
  ticketTtlMs?: number;
  requestTimeoutMs?: number;
  /** How long navigate waits for the tab's address to reach the asked site. */
  navigateWaitMs?: number;
  /** Where pairings are kept so they survive a restart (pairing_store.ts). Absent = memory only, as before. */
  store?: PairingStore;
  now?: () => number;
  /** Records one act like a pane_action (ledger.append); resolves with the event id. */
  audit?: (agentId: string, payload: Record<string, unknown>) => Promise<string | undefined>;
  onFrame?: (paneId: string, frame: { jpeg: Uint8Array; w: number; h: number; step: number }) => void;
  onPane?: (ev: ExtPaneEvent) => void;
  onAction?: (paneId: string, item: ExtActionItem) => void;
  onError?: (err: unknown) => void;
  log?: Pick<Logger, "info">;
  /** The node's state folder; the release version is read the same way GET /mission/api/version reads it. */
  stateDir?: string;
  /**
   * Asks the owner before a Delete, Buy, Send, Save or Upload (isSensitiveAct); the act reaches the add-on only on approve.
   * Absent = such an act is refused (fail closed); every other act runs as before.
   */
  approve?: ExtApprove;
}

interface Pending {
  paneId: string;
  resolve: (v: Record<string, unknown>) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface NetCaptureObserver {
  onCall: (call: Record<string, unknown>) => void;
  onClosed: () => void;
}

interface WatchMeObserver {
  onEvent: (event: Record<string, unknown>) => void;
  onClosed: () => void;
}

interface Session {
  id: string;
  /** The session secret the add-on holds; "" for a pairing loaded from the store until the add-on presents it. */
  token: string;
  /** SHA-256 of the token: what the store keeps. */
  hash: string;
  /** When the browser was last connected or active, and the end of the pairing (last seen + 7 days). */
  lastSeen: number;
  expiresAt: number;
  /** Extension id (chrome-extension://<extId>) that paired, when known. */
  extId?: string;
  ws?: WsConn;
  browser?: string;
  extVersion?: string;
  /** What the extension said it answers (hello.caps); an older one says nothing. */
  caps?: Set<string>;
  tabs: Map<string, ExtTab & { openedAt: string; step: number; sensitive: Set<string>; targets?: Map<string, ExtTarget>; focusRef?: string; lastFrame: number; mission?: ExtMission; viewport?: { w: number; h: number } }>;
  pending: Map<string, Pending>;
  netCaptures: Map<string, NetCaptureObserver>;
  watchMe: Map<string, WatchMeObserver>;
  openByQueue?: Array<{ by: "owner" | "agent" | "mission"; used: boolean }>;
}

const norm = (t: string): string => t.toUpperCase().replace(/[^A-Z0-9]/g, "");
/** One spelling for refs: "e29", "@e29", "[e29]" and "[@e29]" are the same ref, kept as "e29". */
export const normRef = (v: unknown): string => (typeof v === "string" ? v.trim().replace(/^\[\s*/, "").replace(/\s*\]$/, "").replace(/^@\s*/, "").toLowerCase() : "");
const str = (v: unknown, max = 2048): string => (typeof v === "string" ? v.slice(0, max) : "");

function appOf(url: string): string {
  try {
    return new URL(url).hostname || "browser tab";
  } catch {
    return "browser tab";
  }
}
function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
}
function safeOrigin(url: string): string {
  try {
    const o = new URL(url).origin;
    return o === "null" ? "" : o;
  } catch {
    return "";
  }
}
function closedByFor(reason: string): "owner tab close" | "agent" | "api" | "restart" {
  if (reason === "detached" || reason === "disconnected") return "owner tab close";
  if (reason === "node stopping") return "restart";
  return "api";
}

const SENSITIVE = /pass(word|wd|code)|\bpin\b|card[ -]?(number|no)|credit card|cc-(number|csc|exp)|cvv|cvc|security code|one[- ]time|\botp\b|2fa|verification code|autocomplete=["']?(cc-|one-time)/i;

/** Refs of fields the agent must never type into (password, payment, one-time code), from the snapshot text and refs. */
export function sensitiveRefs(text: string, refs?: unknown): Set<string> {
  const out = new Set<string>();
  for (const line of text.split("\n")) {
    // Strip value "..." inside the trailing (...) flags group so field text never trips SENSITIVE on non-sensitive fields.
    const head = line.replace(/\s+\((?:[^")]|"(?:[^"\\]|\\.)*")*\)\s*$/, (flags) =>
      flags.replace(/\bvalue\s+"(?:[^"\\]|\\.)*"/g, ""),
    );
    const m = /(?:^|[^A-Za-z0-9])@?(e\d+)\b/.exec(head);
    if (m && SENSITIVE.test(head) && /\b(textbox|input|field|password|combobox|spinbutton|searchbox|edit)\b/i.test(head)) out.add(m[1]!);
  }
  const entries: Array<[string, unknown]> = Array.isArray(refs)
    ? refs.flatMap((r) => (r && typeof r === "object" && typeof (r as { ref?: unknown }).ref === "string" ? [[normRef((r as { ref: string }).ref), r] as [string, unknown]] : []))
    : refs && typeof refs === "object"
      ? Object.entries(refs as Record<string, unknown>).map(([k, v]): [string, unknown] => [normRef(k), v])
      : [];
  for (const [ref, meta] of entries) {
    const m = (meta ?? {}) as Record<string, unknown>;
    const blob = [m.type, m.name, m.label, m.autocomplete, m.role].map((x) => (typeof x === "string" ? x : "")).join(" ");
    if (m.sensitive === true || m.type === "password" || SENSITIVE.test(blob)) out.add(ref);
  }
  return out;
}

/**
 * Role and name per ref from a snapshot: the text lines (`[e7] button "Delete" (focused)`, as browser-ext formatElementLine
 * writes them; an older unquoted `[e1] button Save` too) and the refs list ({ref, role, name}), which wins when it says more.
 */
export function targetsOf(text: string, refs?: unknown): Map<string, ExtTarget> {
  const out = new Map<string, ExtTarget>();
  for (const line of text.split("\n")) {
    const m = /^\s*(?:-\s*)?\[@?(e\d+)\]\s+([A-Za-z][\w-]*)\s*(.*)$/.exec(line);
    if (!m) continue;
    const rest = m[3]!;
    const q = /^"((?:[^"\\]|\\.)*)"/.exec(rest);
    const name = q ? q[1]!.replace(/\\(.)/g, "$1") : rest.replace(/\s*\((?:[^")]|"(?:[^"\\]|\\.)*")*\)\s*$/, "").trim();
    out.set(m[1]!.toLowerCase(), { role: m[2]!, name: name.slice(0, 200) });
  }
  const list: unknown[] = Array.isArray(refs) ? refs : refs && typeof refs === "object" ? Object.entries(refs as Record<string, unknown>).map(([ref, v]) => ({ ...(v as object), ref })) : [];
  for (const r of list) {
    if (!r || typeof r !== "object") continue;
    const o = r as Record<string, unknown>;
    const ref = normRef(o.ref);
    if (!ref) continue;
    const had = out.get(ref);
    const role = str(o.role, 40) || had?.role || "";
    const name = str(o.name, 200) || str(o.label, 200) || had?.name || "";
    out.set(ref, { role, name });
  }
  return out;
}

const targetWords = (t: ExtTarget): string => (t.name ? `${t.role} "${t.name}"` : t.role).trim();

export class BrowserExtService {
  private readonly o: BrowserExtOptions;
  private readonly tickets = new Map<string, number>(); // normalized ticket -> expires at
  private readonly sessions = new Map<string, Session>(); // token -> session
  /** Pairings read from the store whose token has not been presented since this start (hash -> session). */
  private readonly dormant = new Map<string, Session>();
  private lastPersist = 0;
  private liveTimer: ReturnType<typeof setInterval> | undefined;
  private failures: number[] = [];
  private canvas: { main: string | null; second: string | null } = { main: null, second: null };
  private now: () => number;
  private learn: BrowserExtLearnHandler | null = null;
  /** openTab calls waiting for an extension session with open_tab to say hello. */
  private readonly waiters = new Set<() => void>();
  private readonly statusSupplier = (): ExtStatusSummary => this.status();
  /** Which session holds each pane of this node (the attached tabs and Kheira's own panes): one session per tab. */
  readonly holds: TabHolds;
  private readonly log: Pick<Logger, "info">;
  /** The running release version (same source as GET /mission/api/version); "" until the first read finishes. */
  private releaseVersion = "";

  constructor(opts: BrowserExtOptions) {
    this.o = opts;
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? createLogger();
    this.holds = new TabHolds({ now: () => this.now() });
    void resolveReleaseVersion({ stateDir: opts.stateDir })
      .then((v) => { this.releaseVersion = v.version || ""; })
      .catch(() => {});
    registerBrowserStatusSupplier(this.statusSupplier);
    if (opts.store) {
      try {
        const t = this.now();
        let dropped = false;
        for (const r of opts.store.load()) {
          if (r.last_seen + SESSION_IDLE_TTL_MS <= t) {
            dropped = true; // 7 days with no connection: the pairing has ended
            continue;
          }
          this.dormant.set(r.hash, this.newSession(r.sid, "", r.hash, r.last_seen, r.ext_id));
        }
        if (dropped) this.persist();
      } catch (e) {
        opts.onError?.(e);
      }
      // a browser that stays connected for days must not look idle to the next start: renew the connected ones now and then
      this.liveTimer = setInterval(() => this.renewConnected(), PERSIST_EVERY_MS / 2);
      this.liveTimer.unref?.();
    }
  }

  private newSession(id: string, token: string, hash: string, lastSeen: number, extId?: string): Session {
    return { id, token, hash, lastSeen, expiresAt: lastSeen + SESSION_IDLE_TTL_MS, ...(extId ? { extId } : {}), tabs: new Map(), pending: new Map(), netCaptures: new Map(), watchMe: new Map() };
  }

  /** Writes every pairing (live and dormant) to the store; a failure is reported and the pairing carries on in memory. */
  private persist(): void {
    const store = this.o.store;
    if (!store) return;
    this.lastPersist = this.now();
    const rows: PairingRecord[] = [...this.sessions.values(), ...this.dormant.values()].map((s) => ({
      sid: s.id,
      hash: s.hash,
      last_seen: s.lastSeen,
      ...(s.extId ? { ext_id: s.extId } : {}),
    }));
    try {
      store.save(rows);
    } catch (e) {
      this.o.onError?.(e);
    }
  }

  /** The browser was seen now: the pairing is good for 7 more days. Written to disk at most once an hour unless `force`. */
  private touch(s: Session, force = false): void {
    const t = this.now();
    s.lastSeen = t;
    s.expiresAt = t + SESSION_IDLE_TTL_MS;
    if (force || t - this.lastPersist >= PERSIST_EVERY_MS) this.persist();
  }

  private renewConnected(): void {
    let any = false;
    for (const s of this.sessions.values()) if (s.ws && !s.ws.closed) (this.touch(s), (any = true));
    if (any) this.persist();
  }

  /** The session of a token: a live one, or a pairing from the store that this token is the secret of (then it becomes live). */
  private sessionFor(token: string): Session | undefined {
    const live = this.sessions.get(token);
    if (live) return live;
    if (!token || this.dormant.size === 0) return undefined;
    const h = hashToken(token);
    const d = this.dormant.get(h);
    if (!d) return undefined;
    this.dormant.delete(h);
    d.token = token;
    this.sessions.set(token, d);
    return d;
  }

  get nodeId(): string {
    return typeof this.o.nodeId === "function" ? this.o.nodeId() : this.o.nodeId;
  }

  /** A single-use ticket, valid 30 s. */
  issueTicket(): { ticket: string; expires_at: string; ttl_s: number } {
    const ttl = this.o.ticketTtlMs ?? TICKET_TTL_MS;
    for (const [t, exp] of this.tickets) if (exp <= this.now()) this.tickets.delete(t);
    const bytes = randomBytes(8);
    let raw = "";
    for (const b of bytes) raw += TICKET_ALPHABET[b % TICKET_ALPHABET.length];
    const expires = this.now() + ttl;
    this.tickets.set(raw, expires);
    return { ticket: `${raw.slice(0, 4)}-${raw.slice(4)}`, expires_at: new Date(expires).toISOString(), ttl_s: Math.round(ttl / 1000) };
  }

  /** Spends a ticket and opens a session token for the WebSocket. */
  pair(ticket: unknown, extId?: string): { session_token: string; node_id: string; expires_at: string } {
    const t = this.now();
    this.failures = this.failures.filter((x) => t - x < PAIR_FAIL_WINDOW_MS);
    if (this.failures.length >= PAIR_FAIL_LIMIT) throw new BrowserExtError("E_UNAVAILABLE", "too many wrong tickets; wait a minute and try again");
    const key = typeof ticket === "string" ? norm(ticket) : "";
    const exp = key ? this.tickets.get(key) : undefined;
    if (key) this.tickets.delete(key); // single use, even when it has expired
    if (exp === undefined || exp <= t) {
      this.failures.push(t);
      throw new BrowserExtError("E_UNAUTHENTICATED", "the ticket is wrong, used or older than 30 seconds; show a new one");
    }
    this.pruneExpired();
    const token = randomBytes(24).toString("base64url");
    const normExtId = typeof extId === "string" && extId.trim() ? extId.trim().toLowerCase() : undefined;
    const s = this.newSession(randomUUID().replace(/-/g, "").slice(0, 6), token, hashToken(token), t, normExtId);
    this.sessions.set(token, s);
    this.persist();
    return { session_token: token, node_id: this.nodeId, expires_at: new Date(s.expiresAt).toISOString() };
  }

  /** True when `origin` is a chrome-extension:// origin and matches a paired extension id (or no id is recorded yet). */
  isExtensionOriginAllowed(origin: string): boolean {
    let host = "";
    try {
      const u = new URL(origin);
      if (u.protocol !== "chrome-extension:" || !u.hostname) return false;
      host = u.hostname.toLowerCase();
    } catch {
      return false;
    }
    const allowed = new Set<string>();
    for (const s of this.sessions.values()) if (s.extId) allowed.add(s.extId);
    for (const s of this.dormant.values()) if (s.extId) allowed.add(s.extId);
    return allowed.size === 0 || allowed.has(host);
  }

  /** True when the token names a live, unconnected session (the upgrade then goes ahead). */
  canConnect(token: string): boolean {
    const s = this.sessionFor(token);
    return !!s && !s.ws && s.expiresAt > this.now();
  }

  /** Binds the WebSocket to the session. One session per pairing: it ends when the socket closes. */
  connect(token: string, ws: WsConn): void {
    const s = this.sessionFor(token);
    if (!s || s.ws || s.expiresAt <= this.now()) {
      ws.close(1008, "no session");
      return;
    }
    s.ws = ws;
    this.touch(s, true);
    ws.onMessage((text) => {
      if (s.ws === ws) this.onMessage(s, text);
    });
    // A closed socket ends the tabs but not the pairing: the extension reconnects with the same saved token (a browser
    // restart, a network blip) until the token's own expiry, so "pair once" holds and Open in my real browser can wait for it.
    ws.onClose(() => {
      if (s.ws === ws) this.endSession(s, "disconnected", true);
    });
  }

  private paneId(s: Session, tabId: string): string {
    return `x-${tabId}-${s.id}`;
  }

  private view(s: Session, tabId: string): ExtPaneView {
    const t = s.tabs.get(tabId)!;
    const pid = this.paneId(s, tabId);
    return {
      pane_id: pid,
      app: appOf(t.url),
      url: t.url,
      title: t.title || appOf(t.url),
      source: "browser_ext",
      ...(t.mission ? { mission_id: t.mission.id, mission_name: t.mission.name } : {}),
      opened_by: "owner",
      opened_at: t.openedAt,
      in_canvas: this.canvas.main === pid ? "main" : this.canvas.second === pid ? "second" : "none",
      lease: this.holds.leaseOf(pid),
      next_step: t.step,
      ...(s.extVersion ? { ext_version: s.extVersion } : {}),
      ...(s.browser ? { ext_browser: s.browser } : {}),
      ...(this.holds.holderOf(pid) ? { session: this.holds.holderOf(pid)!, session_name: this.holds.holderOf(pid)!.label } : {}),
    };
  }

  private onMessage(s: Session, text: string): void {
    let m: Record<string, unknown>;
    try {
      const v = JSON.parse(text) as unknown;
      if (!v || typeof v !== "object" || Array.isArray(v)) return;
      m = v as Record<string, unknown>;
    } catch {
      return;
    }
    this.touch(s);
    switch (m.type) {
      case "unpair":
        // The owner unpaired in the add-on: this pairing ends here too
        this.endSession(s, "unpaired");
        return;
      case "hello":
        s.browser = str(m.browser, 80);
        s.extVersion = str(m.ext_version, 40);
        s.caps = new Set(Array.isArray(m.caps) ? m.caps.slice(0, 20).map((c) => str(c, 40)) : []);
        this.log.info("browser add-on connected", {
          ...(s.browser ? { browser: s.browser } : {}),
          ...(s.extVersion ? { ext_version: s.extVersion } : {}),
          tabs: s.tabs.size,
        });
        this.wakeWaiters();
        return;
      case "tab_attached": {
        const tab = (m.tab ?? {}) as Record<string, unknown>;
        const id = tab.tab_id === undefined || tab.tab_id === null ? "" : String(tab.tab_id).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32);
        if (!id) return;
        const known = s.tabs.get(id);
        const title = str(tab.title, 300);
        const url = str(tab.url);
        if (known) {
          known.title = title || known.title;
          if (url && url !== known.url) this.pageChanged(known);
          known.url = url || known.url;
          this.o.onPane?.({ type: "updated", pane: this.view(s, id) });
          this.wakeWaiters();
          return;
        }
        const mission = this.o.mission?.() ?? null;
        s.tabs.set(id, { tab_id: id, title, url, openedAt: new Date(this.now()).toISOString(), step: 1, sensitive: new Set(), lastFrame: 0, ...(mission ? { mission } : {}) });
        const pendingOpen = s.openByQueue?.shift();
        if (pendingOpen) pendingOpen.used = true;
        this.log.info("pane opened", {
          pane_id: this.paneId(s, id),
          source: "browser_ext",
          opened_by: pendingOpen?.by ?? "attached",
          origin: safeOrigin(url),
        });
        this.o.onPane?.({ type: "attached", pane: this.view(s, id) });
        this.wakeWaiters();
        return;
      }
      case "tab_detached": {
        const id = String(m.tab_id ?? "");
        if (!s.tabs.has(id)) return;
        this.dropTab(s, id, "detached");
        return;
      }
      case "snapshot_result":
      case "act_result":
      case "shot_result":
      case "open_tab_result":
      case "attach_tab_result":
      case "learn_api_start_result":
      case "learn_api_stop_result":
      case "learn_rec_start_result":
      case "learn_rec_stop_result": {
        const p = s.pending.get(String(m.req_id ?? ""));
        if (!p) return;
        s.pending.delete(String(m.req_id));
        clearTimeout(p.timer);
        if (m.ok === true) p.resolve(m);
        else {
          const e = (m.error ?? {}) as Record<string, unknown>;
          p.reject(new BrowserExtError(str(e.code, 40) || "E_INTERNAL", str(e.message, 500) || "the browser extension reported an error"));
        }
        return;
      }
      case "learn_api_call": {
        const id = String(m.tab_id ?? "");
        const obs = s.netCaptures.get(id);
        if (obs && m.call && typeof m.call === "object" && !Array.isArray(m.call)) {
          try {
            obs.onCall(m.call as Record<string, unknown>);
          } catch {
            /* observer error must not kill session */
          }
        }
        return;
      }
      case "learn_rec_event": {
        const id = String(m.tab_id ?? "");
        const obs = s.watchMe.get(id);
        if (obs && m.event && typeof m.event === "object" && !Array.isArray(m.event)) {
          try {
            obs.onEvent(m.event as Record<string, unknown>);
          } catch {
            /* observer error must not kill session */
          }
        }
        return;
      }
      case "frame": {
        const id = String(m.tab_id ?? "");
        const tab = s.tabs.get(id);
        if (!tab || typeof m.jpeg_b64 !== "string" || !this.o.onFrame) return;
        const t = this.now();
        if (t - tab.lastFrame < FRAME_MIN_GAP_MS) return;
        const jpeg = Buffer.from(m.jpeg_b64, "base64");
        if (jpeg.length === 0 || jpeg.length > FRAME_MAX_BYTES) return;
        tab.lastFrame = t;
        this.o.onFrame(this.paneId(s, id), { jpeg, w: Number(m.w) || 0, h: Number(m.h) || 0, step: tab.step - 1 });
        return;
      }
      default:
        return;
    }
  }

  private dropTab(s: Session, tabId: string, reason: string): void {
    const pid = this.paneId(s, tabId);
    const tab = s.tabs.get(tabId);
    s.tabs.delete(tabId);
    if (tab) {
      this.log.info("pane closed", {
        pane_id: pid,
        source: "browser_ext",
        closed_by: closedByFor(reason),
        origin: safeOrigin(tab.url),
      });
    }
    const netObs = s.netCaptures.get(tabId);
    if (netObs) {
      s.netCaptures.delete(tabId);
      try {
        netObs.onClosed();
      } catch {
        /* ignore */
      }
    }
    const recObs = s.watchMe.get(tabId);
    if (recObs) {
      s.watchMe.delete(tabId);
      try {
        recObs.onClosed();
      } catch {
        /* ignore */
      }
    }
    for (const [rid, p] of s.pending) {
      if (p.paneId === pid) {
        clearTimeout(p.timer);
        s.pending.delete(rid);
        p.reject(new BrowserExtError("detached", "the owner detached this tab"));
      }
    }
    if (this.canvas.main === pid) this.canvas.main = null;
    if (this.canvas.second === pid) this.canvas.second = null;
    this.o.onPane?.({ type: "detached", pane_id: pid, reason });
    this.wakeWaiters();
  }

  private wakeWaiters(): void {
    for (const w of [...this.waiters]) w();
  }

  /** Ends a session's tabs and requests. `resumable`: the socket is gone but the pairing stays (until its expiry) for a reconnect. */
  private endSession(s: Session, reason: string, resumable = false): void {
    if (this.sessions.get(s.token) !== s) return;
    const wasConnected = Boolean(s.ws);
    const browser = s.browser;
    const extVersion = s.extVersion;
    const tabs = s.tabs.size;
    if (!resumable) this.sessions.delete(s.token);
    // A closed connection counts as the last time the browser was seen; a pairing that never connected keeps its old time
    if (resumable && s.ws) this.touch(s, true);
    else if (!resumable) this.persist();
    for (const id of [...s.tabs.keys()]) this.dropTab(s, id, reason);
    for (const id of [...s.netCaptures.keys()]) s.netCaptures.delete(id);
    for (const id of [...s.watchMe.keys()]) s.watchMe.delete(id);
    for (const p of s.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new BrowserExtError("detached", "the browser disconnected"));
    }
    s.pending.clear();
    const ws = s.ws;
    if (resumable) {
      s.ws = undefined;
      delete s.caps;
      delete s.browser;
      delete s.extVersion;
    } else {
      s.ws = undefined;
    }
    if (wasConnected) {
      this.log.info("browser add-on disconnected", {
        reason,
        ...(browser ? { browser } : {}),
        ...(extVersion ? { ext_version: extVersion } : {}),
        tabs,
      });
    }
    if (ws && !ws.closed) ws.close(1000, reason);
  }

  /** Forgets pairings past their expiry (7 days with no connection). */
  private pruneExpired(): void {
    const t = this.now();
    let gone = false;
    for (const s of [...this.sessions.values()]) if (s.expiresAt <= t && !s.ws) (this.sessions.delete(s.token), (gone = true));
    for (const [h, s] of [...this.dormant]) if (s.expiresAt <= t) (this.dormant.delete(h), (gone = true));
    if (gone) this.persist();
  }

  /**
   * The owner unpairs: every pairing ends (connected browsers are let go), the store is cleared, and the old session
   * tokens are refused from now on. Returns how many pairings ended.
   */
  unpair(): number {
    const live = [...this.sessions.values()];
    const n = live.length + this.dormant.size;
    this.dormant.clear();
    for (const s of live) this.endSession(s, "unpaired");
    this.persist();
    return n;
  }

  list(): ExtPaneView[] {
    const out: ExtPaneView[] = [];
    for (const s of this.sessions.values()) for (const id of s.tabs.keys()) out.push(this.view(s, id));
    return out;
  }

  /** Late binding: main.ts starts the panes before the services that know the selected mission and the mission runner exist. */
  bindMission(b: { selected?: () => ExtMission | null; ofAgent?: (agentId: string) => string | undefined }): void {
    if (b.selected) this.o.mission = b.selected;
    if (b.ofAgent) this.o.missionOfAgent = b.ofAgent;
  }

  /** The mission of the agent's running task (undefined when it runs for none). */
  missionOfAgent(agentId: string): string | undefined {
    return this.o.missionOfAgent?.(agentId);
  }

  /** The mission selected now (what a new tab joins); null when none. */
  currentMission(): ExtMission | null {
    return this.o.mission?.() ?? null;
  }

  /**
   * The owner selected another mission on the Operation page: every attached tab moves to it (or to none). One audit
   * row per moved tab ("tab moved to mission <name>"). Returns how many tabs moved.
   * a tab another live session holds (another mission, a chat session, an exploring run) is never moved: it stays with that
   * session until it ends (step start and the timer only move free tabs and the mission's own). `byOwner` (the owner's own pick
   * on the Operation page) moves it anyway and ends that hold: the owner may always.
   */
  async setMission(next: ExtMission | null, opts: { byOwner?: boolean } = {}): Promise<number> {
    let moved = 0;
    for (const s of this.sessions.values()) {
      for (const [id, t] of s.tabs) {
        const holder = this.holds.holderOf(this.paneId(s, id));
        if (holder && !(next && holder.kind === "mission" && holder.id === next.id)) {
          if (!opts.byOwner) continue;
          this.holds.release(this.paneId(s, id));
        }
        if ((t.mission?.id ?? "") === (next?.id ?? "")) {
          if (t.mission && next && t.mission.name !== next.name) t.mission = next;
          continue;
        }
        if (next) t.mission = next;
        else delete t.mission;
        moved++;
        const pid = this.paneId(s, id);
        this.o.onPane?.({ type: "updated", pane: this.view(s, id) });
        try {
          await this.o.audit?.("owner", {
            pane_id: pid,
            actor: "owner",
            kind: "tab_moved",
            summary: next ? `tab moved to mission ${next.name}` : "tab left its mission",
            source: "browser_ext",
            tab_id: id,
            url: t.url,
            title: t.title,
            ...(next ? { mission_id: next.id } : {}),
            result: "ok",
          });
        } catch (e) {
          this.o.onError?.(e);
        }
      }
    }
    return moved;
  }

  /** Tabs an agent of `missionId` may use: those of its mission. An agent with no mission (undefined) sees every tab, as before. */
  listFor(missionId: string | undefined): ExtPaneView[] {
    const all = this.list();
    return missionId === undefined ? all : all.filter((p) => p.mission_id === missionId);
  }

  has(paneId: string): boolean {
    return paneId.startsWith("x-") && this.find(paneId) !== null;
  }

  /** True for any id shaped like an extension pane (also one that was detached: it answers `detached`). */
  isExtId(paneId: string): boolean {
    return /^x-[A-Za-z0-9_-]+-[0-9a-f]{6}$/.test(paneId);
  }

  private find(paneId: string): { s: Session; tabId: string } | null {
    for (const s of this.sessions.values()) {
      for (const id of s.tabs.keys()) if (this.paneId(s, id) === paneId) return { s, tabId: id };
    }
    return null;
  }

  /**
   * Lets go of a pane that was attached to the wrong window: the browser is asked to detach the tab (no answer awaited) and
   * the pane is dropped here at once, so nothing is listed or usable. False when there is no such pane.
   */
  releasePane(paneId: string): boolean {
    const f = this.find(paneId);
    if (!f) return false;
    const ws = f.s.ws;
    if (ws && !ws.closed) {
      try {
        ws.send(JSON.stringify({ type: "detach_tab", tab_id: tabIdOut(f.tabId) }));
      } catch {
        /* the pane is dropped here anyway */
      }
    }
    this.dropTab(f.s, f.tabId, "released");
    return true;
  }

  /** The Operation page reports which pane each canvas shows. */
  setCanvas(slots: { main?: string | null; second?: string | null }): void {
    this.canvas = { main: slots.main ?? null, second: slots.second ?? null };
  }

  /** The release version this Kheira runs; "" when it is not known yet (no notice is shown then). */
  private currentExtVersion(): string {
    return this.releaseVersion.trim();
  }

  status(): { connected: boolean; browser?: string; ext_version?: string; current_ext_version: string; tabs: ExtPaneView[] } {
    let browser: string | undefined;
    let ext: string | undefined;
    let connected = false;
    for (const s of this.sessions.values()) {
      if (!s.ws) continue;
      connected = true;
      // With two add-ons connected the OLDEST one is named (a current second add-on hid the Ryzen 1.0.14 one)
      if (s.extVersion && (!ext || versionOlder(s.extVersion, ext))) {
        ext = s.extVersion;
        browser = s.browser || browser;
      } else if (!browser) browser = s.browser || browser;
    }
    return { connected, ...(browser ? { browser } : {}), ...(ext ? { ext_version: ext } : {}), current_ext_version: this.currentExtVersion(), tabs: this.list() };
  }

  private request(s: Session, paneId: string, msg: Record<string, unknown>): Promise<Record<string, unknown>> {
    const ws = s.ws;
    if (!ws || ws.closed) return Promise.reject(new BrowserExtError("detached", "the browser is not connected"));
    const reqId = randomUUID().slice(0, 12);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        s.pending.delete(reqId);
        // An add-on that is out of date (it said hello without open_tab, or with an older version) is told to update
        const cur = this.currentExtVersion();
        const old = !s.caps?.has("open_tab") || (cur ? versionOlder(s.extVersion, cur) : false);
        reject(new BrowserExtError("timeout", old ? EXT_OUT_OF_DATE : `the browser did not answer in ${Math.round((this.o.requestTimeoutMs ?? REQUEST_TIMEOUT_MS) / 1000)} s`));
      }, this.o.requestTimeoutMs ?? REQUEST_TIMEOUT_MS);
      timer.unref?.();
      s.pending.set(reqId, { paneId, resolve, reject, timer });
      if (!ws.send(JSON.stringify({ ...msg, req_id: reqId }))) {
        clearTimeout(timer);
        s.pending.delete(reqId);
        reject(new BrowserExtError("detached", "the browser is not connected"));
      }
    });
  }

  private target(paneId: string): { s: Session; tabId: string } {
    const f = this.find(paneId);
    if (!f) throw new BrowserExtError("detached", `${paneId} is not attached any more (the owner detached the tab or closed the browser)`);
    return f;
  }

  /** true when the browser attached to this pane says it answers a one-off picture request (an older extension does not). */
  canShot(paneId: string): boolean {
    return this.find(paneId)?.s.caps?.has("shot") === true;
  }

  /**
   * One picture of the tab at the given JPEG quality, asked of the extension on demand (the overlord picture:
   * the live screencast is a different, bigger frame). Not an act: no ledger row, no lease.
   */
  async shot(paneId: string, quality: number): Promise<{ jpeg: Uint8Array; w: number; h: number }> {
    const { s, tabId } = this.target(paneId);
    const m = await this.request(s, paneId, { type: "shot", tab_id: tabIdOut(tabId), quality });
    const r = m.result && typeof m.result === "object" ? (m.result as Record<string, unknown>) : {};
    const b64 = typeof r.jpeg_b64 === "string" ? r.jpeg_b64 : "";
    const jpeg = Buffer.from(b64, "base64");
    if (jpeg.length === 0) throw new BrowserExtError("E_INTERNAL", "the browser sent an empty picture");
    return { jpeg, w: Number(r.w) || 0, h: Number(r.h) || 0 };
  }

  /**
   * true when this machine's add-on has been paired and the pairing is still good (a session that has not expired),
   * whether or not the browser is connected right now. A pairing survives a node restart (it is kept in the store) and ends
   * only when the owner unpairs or after 7 days with no connection. Open app's auto choice reads this.
   */
  isPaired(): boolean {
    const t = this.now();
    for (const s of this.sessions.values()) if (s.expiresAt > t || (s.ws && !s.ws.closed)) return true;
    for (const s of this.dormant.values()) if (s.expiresAt > t) return true;
    return false;
  }

  /** The newest connected session whose extension said it can open a tab on request. */
  private openSession(): Session | undefined {
    let found: Session | undefined;
    for (const s of this.sessions.values()) if (s.ws && !s.ws.closed && s.caps?.has("open_tab")) found = s;
    return found;
  }

  /** True when a connected extension has said hello without open_tab (an older one that needs a reload). */
  private hasOldExtension(): boolean {
    for (const s of this.sessions.values()) if (s.ws && !s.ws.closed && s.caps && !s.caps.has("open_tab")) return true;
    return false;
  }

  private waitForOpenSession(ms: number): Promise<Session | undefined> {
    const now = this.openSession();
    if (now) return Promise.resolve(now);
    return new Promise((resolve) => {
      const done = (s: Session | undefined): void => {
        clearTimeout(timer);
        this.waiters.delete(check);
        resolve(s);
      };
      const check = (): void => {
        const s = this.openSession();
        if (s) done(s);
      };
      const timer = setTimeout(() => done(undefined), ms);
      timer.unref?.();
      this.waiters.add(check);
    });
  }

  /** Waits until an attached tab's address reaches `askedOrigin` (via tab_attached), or times out / detaches. */
  private waitForTabOrigin(
    s: Session,
    tabId: string,
    askedOrigin: string,
    ms: number,
    signal?: AbortSignal,
  ): Promise<"reached" | "detached" | "cancelled" | "timeout"> {
    if (signal?.aborted) return Promise.resolve("cancelled");
    const cur = s.tabs.get(tabId);
    if (!cur) return Promise.resolve("detached");
    if (originOf(cur.url) === askedOrigin) return Promise.resolve("reached");
    return new Promise((resolve) => {
      const done = (r: "reached" | "detached" | "cancelled" | "timeout"): void => {
        clearTimeout(timer);
        this.waiters.delete(check);
        signal?.removeEventListener("abort", onAbort);
        resolve(r);
      };
      const onAbort = (): void => done("cancelled");
      const check = (): void => {
        const t = s.tabs.get(tabId);
        if (!t) done("detached");
        else if (originOf(t.url) === askedOrigin) done("reached");
      };
      const timer = setTimeout(() => done("timeout"), Math.max(0, ms));
      timer.unref?.();
      signal?.addEventListener("abort", onAbort, { once: true });
      this.waiters.add(check);
    });
  }

  /**
   * Opens `rawUrl` in a normal tab of the owner's real browser and attaches it; returns the new pane. A connected
   * extension with the open_tab capability is asked at once. With none, `launchBrowser(url)` starts the machine's browser and
   * this waits (waitMs, 45 s) for the extension to connect. Only http and https are opened.
   * a launcher that starts the browser ON the address says so (`started_on_address`): the page is then already open, so
   * when the extension connects it is asked to attach THAT tab (attach_tab, found by its address) instead of opening a second
   * one; an extension without attach_tab, or one that finds no such tab, gets open_tab as before. If the extension never
   * connects, the page stays open and the answer says the add-on did not connect.
   */
  async openTab(
    rawUrl: string,
    opts: { launchBrowser?: (url: string) => Promise<void | { started_on_address?: boolean }>; waitMs?: number; openedBy?: "owner" | "agent" | "mission" } = {},
  ): Promise<ExtPaneView> {
    let url: string;
    try {
      const u = new URL(String(rawUrl ?? "").trim());
      if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("protocol");
      url = u.toString();
    } catch {
      throw new BrowserExtError("E_BAD_REQUEST", "Only web addresses that start with http:// or https:// can be opened in your browser.");
    }
    this.pruneExpired();
    let s = this.openSession();
    let onAddress = false;
    if (!s) {
      if (this.hasOldExtension()) throw new BrowserExtError("E_UNAVAILABLE", OPEN_TAB_TOO_OLD);
      if (opts.launchBrowser) {
        try {
          const started = await opts.launchBrowser(url);
          onAddress = started?.started_on_address === true;
        } catch (e) {
          if (e instanceof BrowserExtError) throw e;
          throw new BrowserExtError("E_UNAVAILABLE", e instanceof Error && e.message ? e.message : "Could not start the browser on this machine.");
        }
      }
      s = await this.waitForOpenSession(opts.waitMs ?? OPEN_TAB_WAIT_MS);
      if (!s) throw new BrowserExtError("E_UNAVAILABLE", this.hasOldExtension() ? OPEN_TAB_TOO_OLD : onAddress ? OPEN_TAB_ADDRESS_NOT_CONNECTED : OPEN_TAB_NOT_CONNECTED);
    }
    const openToken = { by: opts.openedBy ?? ("owner" as const), used: false };
    (s.openByQueue ??= []).push(openToken);
    try {
      let m: Record<string, unknown> | undefined;
      if (onAddress && s.caps?.has("attach_tab")) {
        try {
          m = await this.request(s, "", { type: "attach_tab", url });
        } catch (e) {
          // the tab is not there (the owner closed it, the page went elsewhere): open it the old way; any other failure is the answer
          const code = e instanceof BrowserExtError ? e.code : "";
          if (code !== "E_NOT_FOUND" && code !== "E_BAD_REQUEST") throw e;
        }
      }
      m ??= await this.request(s, "", { type: "open_tab", url });
      const tab = (m.tab ?? {}) as Record<string, unknown>;
      const id = tab.tab_id === undefined || tab.tab_id === null ? "" : String(tab.tab_id).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32);
      if (!id) throw new BrowserExtError("E_INTERNAL", "the browser opened the tab but did not say which one");
      // the extension reports tab_attached before the result; a missing one is filled from the result itself
      if (!s.tabs.has(id)) this.onMessage(s, JSON.stringify({ type: "tab_attached", tab }));
      if (!s.tabs.has(id)) throw new BrowserExtError("detached", "the browser closed the tab before it could be used");
      return this.view(s, id);
    } finally {
      if (!openToken.used && s.openByQueue) {
        const idx = s.openByQueue.indexOf(openToken);
        if (idx >= 0) s.openByQueue.splice(idx, 1);
      }
    }
  }

  /** Starts CDP Network capture on an attached tab for Learn API. */
  async startNetCapture(
    paneId: string,
    origin: string,
    onCall: (call: Record<string, unknown>) => void,
    onClosed: () => void,
  ): Promise<void> {
    const { s, tabId } = this.target(paneId);
    s.netCaptures.set(tabId, { onCall, onClosed });
    try {
      await this.request(s, paneId, { type: "learn_api_start", tab_id: tabIdOut(tabId), origin });
    } catch (err) {
      s.netCaptures.delete(tabId);
      throw err;
    }
  }

  /** Stops CDP Network capture on an attached tab; returns null if already detached. */
  async stopNetCapture(paneId: string): Promise<Record<string, unknown> | null> {
    const f = this.find(paneId);
    if (!f) return null;
    f.s.netCaptures.delete(f.tabId);
    const m = await this.request(f.s, paneId, { type: "learn_api_stop", tab_id: tabIdOut(f.tabId) });
    return m.result && typeof m.result === "object" ? (m.result as Record<string, unknown>) : null;
  }

  /** Starts Watch me page listener on an attached tab. */
  async startWatchMe(
    paneId: string,
    onEvent: (event: Record<string, unknown>) => void,
    onClosed: () => void,
  ): Promise<void> {
    const { s, tabId } = this.target(paneId);
    s.watchMe.set(tabId, { onEvent, onClosed });
    try {
      await this.request(s, paneId, { type: "learn_rec_start", tab_id: tabIdOut(tabId) });
    } catch (err) {
      s.watchMe.delete(tabId);
      throw err;
    }
  }

  /** Stops Watch me page listener on an attached tab. */
  async stopWatchMe(paneId: string): Promise<void> {
    const f = this.find(paneId);
    if (!f) return;
    f.s.watchMe.delete(f.tabId);
    await this.request(f.s, paneId, { type: "learn_rec_stop", tab_id: tabIdOut(f.tabId) });
  }

  /** Reads the tab: text with refs for act. */
  async snapshot(paneId: string, opts: { full?: boolean } = {}): Promise<{ text: string; url: string; title: string }> {
    const { s, tabId } = this.target(paneId);
    const m = await this.request(s, paneId, { type: "snapshot", tab_id: tabIdOut(tabId), budget: opts.full ? SNAPSHOT_BUDGET * 4 : SNAPSHOT_BUDGET });
    const r = m.result;
    const o = r && typeof r === "object" && !Array.isArray(r) ? (r as Record<string, unknown>) : {};
    const text = typeof r === "string" ? r : str(o.text, 400_000) || str(o.snapshot, 400_000);
    const tab = s.tabs.get(tabId);
    if (tab) {
      if (str(o.url) && str(o.url) !== tab.url) this.pageChanged(tab);
      if (str(o.url)) tab.url = str(o.url);
      if (str(o.title, 300)) tab.title = str(o.title, 300);
      tab.sensitive = sensitiveRefs(text, o.refs);
      tab.targets = targetsOf(text, o.refs);
      const vp = /Viewport: (\d+)x(\d+) CSS px/.exec(text);
      if (vp) tab.viewport = { w: Number(vp[1]), h: Number(vp[2]) };
    }
    return { text, url: tab?.url ?? "", title: tab?.title ?? "" };
  }

  async applyLease(req: {
    pane_id: string;
    op: string;
    login?: string;
    role?: string;
    note?: string;
    lease_id?: string;
  }): Promise<
    | { ok: true; state: "agent" | "human" | "paused"; holder: string; lease_id: string; since: string; event_id: string }
    | { ok: false; error: "E_NOT_FOUND" }
  > {
    if (!this.isExtId(req.pane_id)) return { ok: false, error: "E_NOT_FOUND" };
    try {
      this.target(req.pane_id);
    } catch {
      return { ok: false, error: "E_NOT_FOUND" };
    }
    const nowMs = this.now();
    const since = new Date(nowMs).toISOString();
    const event_id = `ext-evt-${nowMs}`;
    const holder = req.login?.trim() || "owner";
    if (req.op === "take_over" || req.op === "resume_human") {
      const lease_id = `ext-lease-${nowMs}`;
      const entry = this.holds.setOwnerHold(req.pane_id, "human", holder, lease_id);
      return { ok: true, state: "human", holder: entry.holder, lease_id, since: entry.since, event_id };
    }
    if (req.op === "pause") {
      const lease_id = req.lease_id || `ext-lease-${nowMs}`;
      const entry = this.holds.setOwnerHold(req.pane_id, "paused", holder, lease_id);
      return { ok: true, state: "paused", holder: entry.holder, lease_id, since: entry.since, event_id };
    }
    this.holds.clearOwnerHold(req.pane_id, req.note);
    return { ok: true, state: "agent", holder: "agent", lease_id: req.lease_id || `ext-lease-${nowMs}`, since, event_id };
  }

  /** One action (or a batch) on the tab, answered from the extension and recorded. */
  async act(paneId: string, agentId: string, request: Record<string, unknown>, opts: { intent?: string; signal?: AbortSignal } = {}): Promise<ExtActView> {
    const { s, tabId } = this.target(paneId);
    const kind = str(request.kind, 20);
    if (kind === "batch") {
      const list = Array.isArray(request.actions) ? (request.actions as Array<Record<string, unknown>>).slice(0, 20) : [];
      const steps: ExtActView[] = [];
      for (const a of list) {
        const r = await this.act(paneId, agentId, a, opts).catch((e) => failView(0, str(a.kind, 20), e));
        steps.push(r);
        if (!r.ok) break;
      }
      const last = steps[steps.length - 1];
      const bad = steps.find((x) => !x.ok);
      return { ok: !bad, step: last?.step ?? 0, kind: "batch", summary: `batch: ${steps.filter((x) => x.ok).length} of ${list.length} steps done`, steps, ...(bad?.error ? { error: bad.error } : {}) };
    }
    const tab = s.tabs.get(tabId)!;
    const step = tab.step++;
    const url = tab.url;
    const secretTarget = (kind === "type" || kind === "select") && typeof request.ref === "string" && tab.sensitive.has(normRef(request.ref));
    const label = typeof request.ref === "string" ? normRef(request.ref) : typeof request.text === "string" && kind === "click" ? `text "${request.text.slice(0, 60)}"` : "";
    const summary = summarize(kind, request);
    const sensitive = sensitiveAsk(tab, kind, request, url);
    let ok = false;
    let result = "failed";
    let error: { code: string; message: string } | undefined;
    let snapshot: { text: string } | undefined;
    let outSummary = summary;
    try {
      if (this.holds.isOwnerHeld(paneId)) {
        throw new BrowserExtError("E_PAUSED", "This is a tab of your own browser: use it directly; the agent is paused");
      }
      if (opts.signal?.aborted) throw new BrowserExtError("timeout", "the request was cancelled");
      if (secretTarget) throw new BrowserExtError("E_FORBIDDEN", "refused: the agent never types into a password, payment or one-time-code field; ask the owner to type it");
      if (kind === "wait") {
        await sleep(Math.min(Math.max(Number(request.ms) || 1000, 0), 30_000));
        ok = true;
        result = "ok";
      } else if (kind === "screenshot") {
        ok = true;
        result = "ok";
        outSummary = `screenshot: the canvas shows the tab live; use pane_snapshot to read it${tab.viewport ? `. The page is ${tab.viewport.w}x${tab.viewport.h} CSS px; x and y clicks use these units` : ""}`;
      } else {
        // before toExtAction: a sensitive act reaches the add-on only after the owner said yes (sf2)
        if (sensitive) await this.askOwner(paneId, agentId, kind, sensitive, url, opts.signal);
        const action = toExtAction(kind, request);
        if (!action) throw new BrowserExtError("E_BAD_REQUEST", `unknown action kind ${kind || "(none)"}`);
        let askedOrigin = "";
        if (kind === "navigate") {
          const rawUrl = String(action.url ?? "");
          if (!/^https?:\/\//i.test(rawUrl)) throw new BrowserExtError("E_BAD_REQUEST", "navigate needs an http or https address");
          askedOrigin = originOf(rawUrl);
          if (!askedOrigin) throw new BrowserExtError("E_BAD_REQUEST", "navigate needs an http or https address");
        }
        const m = await this.request(s, paneId, { type: "act", tab_id: tabIdOut(tabId), action });
        const r = m.result;
        const o = r && typeof r === "object" && !Array.isArray(r) ? (r as Record<string, unknown>) : {};
        if (typeof r === "string" && r) outSummary = `${summary}: ${r.slice(0, 160)}`;
        else if (str(o.summary, 200)) outSummary = `${summary}: ${str(o.summary, 200)}`;
        const snap = str(o.snapshot, 400_000) || str(o.text, 400_000);
        // the ref the next bare key goes to (a typed-in or clicked field); unknown after a text or x/y click
        if (kind === "click" || kind === "type" || kind === "select") tab.focusRef = typeof request.ref === "string" ? normRef(request.ref) : undefined;
        // On navigate, an echoed act_result.url without a snapshot is not proof the tab moved; wait for tab_attached to reach the asked site.
        if ((kind !== "navigate" || snap) && str(o.url)) {
          if (str(o.url) !== tab.url) this.pageChanged(tab);
          tab.url = str(o.url);
        }
        if (snap) {
          snapshot = { text: snap };
          tab.sensitive = sensitiveRefs(snap, o.refs);
          tab.targets = targetsOf(snap, o.refs);
        }
        if (str(o.title, 300)) tab.title = str(o.title, 300);
        if (kind === "navigate") {
          const waitMs = this.o.navigateWaitMs ?? Math.min(this.o.requestTimeoutMs ?? REQUEST_TIMEOUT_MS, 5000);
          const reached = await this.waitForTabOrigin(s, tabId, askedOrigin, waitMs, opts.signal);
          if (reached === "cancelled") throw new BrowserExtError("timeout", "the request was cancelled");
          if (reached === "detached") throw new BrowserExtError("detached", "the owner detached this tab");
          if (reached !== "reached") {
            throw new BrowserExtError(
              "timeout",
              tab.url ? `the page did not open (${askedOrigin}; the tab is still on ${tab.url})` : `the page did not open (${askedOrigin})`,
            );
          }
        }
        ok = true;
        result = "ok";
        if (request.submit === true && kind === "type") await this.request(s, paneId, { type: "act", tab_id: tabIdOut(tabId), action: { kind: "key", key: "Enter" } });
        if (kind === "navigate" || kind === "click") tab.sensitive = new Set(); // refs expire on a page change
        if (kind === "navigate") this.pageChanged(tab);
      }
    } catch (e) {
      const be = e as { code?: unknown; message?: unknown };
      const code = typeof be.code === "string" ? be.code : "E_INTERNAL";
      // A socket error word (EPIPE, ECONNRESET) never reaches the agent or the owner as it is: it says what happened in plain words
      const raw = typeof be.message === "string" ? be.message : String(e);
      let msg = /\b(EPIPE|ECONNRESET|ECONNABORTED|socket hang up)\b/i.test(raw)
        ? "the link to the browser dropped while this ran; the page may or may not have changed, so read it again before the next step"
        : raw;
      const mismatch = msg !== EXT_OUT_OF_DATE
        ? extUpdateMessage({ connected: true, browser: s.browser, ext_version: s.extVersion, current_ext_version: this.currentExtVersion() })
        : null;
      if (mismatch) msg = `${msg}\n${mismatch}`;
      error = { code, message: msg };
      result = code === "E_FORBIDDEN" || code === "approval_denied" ? "denied" : "failed";
    }
    const handbackNote = ok ? this.holds.consumeNote(paneId) : undefined;
    if (handbackNote) outSummary = `[Owner note: ${handbackNote}] ${outSummary}`;
    const view: ExtActView = { ok, step, kind, summary: outSummary, result, ...(error ? { error } : {}), ...(snapshot ? { snapshot } : {}) };
    // The record of the act (actor, tab url, action, result): a failed append never hides the act's own answer.
    const payload = {
      pane_id: paneId,
      step,
      t_ms: Math.max(0, this.now() - Date.parse(tab.openedAt)),
      actor: "agent",
      kind,
      tier: "ax",
      ...(label ? { label } : {}),
      summary: outSummary.slice(0, 200),
      ...(kind === "type" && typeof request.text === "string" ? { text_preview: secretTarget ? "••••" : request.text.slice(0, 80), chars: request.text.length } : {}),
      secret: secretTarget,
      irreversible: Boolean(sensitive),
      origin: originOf(url),
      url,
      title: tab.title,
      tab_id: tabId,
      source: "browser_ext",
      result,
      ...(opts.intent ? { intent: opts.intent.slice(0, 120) } : {}),
      ...(error ? { error_code: error.code, error: error.message.slice(0, 300) } : {}),
    };
    try {
      const id = await this.o.audit?.(agentId, payload);
      if (id) {
        view.event_id = id;
        this.o.onAction?.(paneId, {
          event_id: id,
          step,
          actor: "agent",
          kind,
          tier: "ax",
          ...(label ? { label } : {}),
          summary: outSummary,
          ...(payload.text_preview !== undefined ? { text_preview: payload.text_preview } : {}),
          secret: secretTarget,
          irreversible: Boolean(sensitive),
          result: result as ExtActionItem["result"],
        });
      }
    } catch (e) {
      this.o.onError?.(e);
    }
    return view;
  }

  /** A new page: the refs of the last snapshot name other elements now, and the focused field is gone. */
  private pageChanged(tab: { targets?: Map<string, ExtTarget>; focusRef?: string }): void {
    tab.targets = undefined;
    tab.focusRef = undefined;
  }

  /** Asks the owner about one sensitive act; throws (result denied, nothing sent) unless the owner approves. */
  private async askOwner(paneId: string, agentId: string, kind: string, a: SensitiveAsk, url: string, signal?: AbortSignal): Promise<void> {
    if (!this.o.approve) {
      throw new BrowserExtError("E_FORBIDDEN", `refused: ${a.summary} needs the owner's OK first, and this node cannot ask for it; nothing was done`);
    }
    let answer: { approved: boolean; message?: string };
    try {
      answer = await this.o.approve({ pane_id: paneId, agent_id: agentId, kind, label: a.label, class: a.c.irreversibleClass, origin: originOf(url), summary: a.summary, ...(signal ? { signal } : {}) });
    } catch (e) {
      answer = { approved: false, message: `could not ask the owner (${e instanceof Error ? e.message : String(e)})` };
    }
    if (!answer.approved) throw new BrowserExtError("approval_denied", `not done: ${answer.message || "the owner did not approve it"}`);
    if (signal?.aborted) throw new BrowserExtError("timeout", "the request was cancelled");
    if (this.holds.isOwnerHeld(paneId)) throw new BrowserExtError("E_PAUSED", "This is a tab of your own browser: use it directly; the agent is paused");
  }

  /** late-binds the node's learn wiring so /mission/api/browser/learn/* routes work from the side panel. */
  setLearnHandler(h: BrowserExtLearnHandler | null): void {
    this.learn = h;
  }

  learnHandler(): BrowserExtLearnHandler | null {
    return this.learn;
  }

  /** Ends every session (node shutdown). */
  close(): void {
    if (registeredBrowserStatus === this.statusSupplier) registeredBrowserStatus = null;
    if (this.liveTimer) clearInterval(this.liveTimer);
    // Stopping Kheira (a restart or an update) is not an unpair: the pairings stay in the store
    for (const s of [...this.sessions.values()]) this.endSession(s, "node stopping", true);
    this.tickets.clear();
  }
}

function tabIdOut(id: string): number | string {
  return /^\d+$/.test(id) ? Number(id) : id;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => {
    const t = setTimeout(r, ms);
    t.unref?.();
  });
}

function summarize(kind: string, r: Record<string, unknown>): string {
  const ref = typeof r.ref === "string" ? ` ${normRef(r.ref)}` : "";
  if (kind === "click" && !ref && typeof r.text === "string" && r.text) return `click text ${JSON.stringify(r.text.slice(0, 60))}`;
  if (kind === "click" && !ref && typeof r.x === "number" && typeof r.y === "number") return `click at (${Math.round(r.x)}, ${Math.round(r.y)})`;
  if (kind === "type") return `type${ref} ${JSON.stringify(String(r.text ?? "").slice(0, 40))}`;
  if (kind === "navigate") return `navigate ${str(r.url, 200)}`;
  if (kind === "key") return `key ${str(r.key, 40)}`;
  if (kind === "scroll") return `scroll ${str(r.direction, 10) || "down"}`;
  if (kind === "select") return `select${ref} ${JSON.stringify(String(r.value ?? r.label ?? r.text ?? "").slice(0, 40))}`;
  return `${kind}${ref}`;
}

function failView(step: number, kind: string, e: unknown): ExtActView {
  const o = e as { code?: unknown; message?: unknown };
  return { ok: false, step, kind, summary: kind, result: "failed", error: { code: typeof o.code === "string" ? o.code : "E_INTERNAL", message: typeof o.message === "string" ? o.message : String(e) } };
}

interface SensitiveAsk {
  c: SafetyClassification;
  label: string;
  summary: string;
}

/**
 * The same verdict a Trellis pane act gets (pane safety.ts classifyAction, isSensitiveAct), on the ref's role and name from the
 * tab's last snapshot; a click by text is judged by its words; a bare key by the field last typed into or clicked. Null = no ask.
 */
function sensitiveAsk(tab: { targets?: Map<string, ExtTarget>; focusRef?: string }, kind: string, r: Record<string, unknown>, url: string): SensitiveAsk | null {
  if (kind !== "click" && kind !== "type" && kind !== "select" && kind !== "key") return null;
  const ref = typeof r.ref === "string" ? normRef(r.ref) : "";
  const byText = kind === "click" && !ref && typeof r.text === "string" ? r.text.trim().slice(0, 200) : "";
  const known = ref ? tab.targets?.get(ref) : undefined;
  const focus = kind === "key" && tab.focusRef ? tab.targets?.get(tab.focusRef) : undefined;
  const meta = (t: ExtTarget | undefined): TargetMetadata | undefined => (t ? { role: t.role, name: t.name } : undefined);
  const target = meta(known) ?? (byText ? { name: byText } : undefined);
  const c = classifyAction({
    kind,
    ...(target ? { target } : {}),
    ...(kind === "key" ? { key: str(r.key, 40), ...(Array.isArray(r.modifiers) ? { modifiers: r.modifiers.map(String) } : {}), ...(focus ? { focused: meta(focus) } : {}) } : {}),
    ...(kind === "type" ? { text: str(r.text, 4000), submit: r.submit === true } : {}),
    ...(kind === "select" ? { value: str(r.value, 500) || str(r.label, 500) || str(r.text, 500) } : {}),
    ...(kind === "click" && !ref && !byText && typeof r.x === "number" ? { coordinate: true } : {}),
  });
  if (!isSensitiveAct(c)) return null;
  const what = known ? targetWords(known) : byText ? `"${byText.slice(0, 80)}"` : ref || "the page";
  const on = appOf(url);
  const quote = (v: string): string => JSON.stringify(v.slice(0, 40));
  if (kind === "key") {
    const field = focus ? targetWords(focus) : "the page";
    return { c, label: `${str(r.key, 40)} in ${field}`, summary: `Press ${str(r.key, 40)} in ${field} on ${on}`.slice(0, 160) };
  }
  const summary =
    kind === "click"
      ? `Click ${what} on ${on}`
      : kind === "type"
        ? `Type ${quote(str(r.text, 4000))} in ${what}${r.submit === true ? " and press Enter" : ""} on ${on}`
        : `Choose ${quote(str(r.value, 500) || str(r.label, 500) || str(r.text, 500))} in ${what} on ${on}`;
  return { c, label: what, summary: summary.slice(0, 160) };
}

/** The pane tool request as the extension's action vocabulary (contract: click, type, key, scroll, navigate, select). */
function toExtAction(kind: string, r: Record<string, unknown>): Record<string, unknown> | null {
  const ref: { ref?: string } = typeof r.ref === "string" ? { ref: normRef(r.ref) } : {};
  const text = kind === "click" && !ref.ref && typeof r.text === "string" && r.text.trim() ? { text: str(r.text, 200) } : {};
  const xy = typeof r.x === "number" && typeof r.y === "number" ? { x: r.x, y: r.y } : {};
  switch (kind) {
    case "click":
      return { kind, ...ref, ...text, ...xy };
    case "type":
      return { kind, ...ref, text: str(r.text, 4000), ...(r.clear === true ? { clear: true } : {}) };
    case "key":
      return { kind, key: str(r.key, 40), ...(Array.isArray(r.modifiers) ? { modifiers: r.modifiers } : {}) };
    case "scroll":
      return { kind, direction: str(r.direction, 10) || "down", ...(typeof r.amount === "number" ? { amount: r.amount } : {}), ...ref };
    case "navigate":
      return { kind, url: str(r.url) };
    case "select":
      return { kind, ...ref, text: str(r.value, 500) || str(r.label, 500) || str(r.text, 500) };
    default:
      return null;
  }
}
