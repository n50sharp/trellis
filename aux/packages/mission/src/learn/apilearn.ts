// Learn API session (R75-2, docs/research/api-anything-proposal.md sections 3.2 and 3.3; Cheng 30 Nov: "Build with api-anything").
// Inside Apprentice mode (R73) the owner asks Agent Chat "learn this app's API". This service runs that session on a pane:
//   - refused outside Apprentice (the mode id is "advisor"); the answer says what to do;
//   - ONE approval card ("Record this app's data calls on <app>, <machine>, for up to 10 minutes ..."), approved on the machine
//     that carries it out (the run-approvals path of R73);
//   - while the session is on, the pane's existing CDP pipe captures same-site XHR / fetch / GraphQL JSON calls (the capture
//     itself is pane/src/driver/netcapture.ts, injected as a port so this module stays free of CDP);
//   - the raw, masked capture goes to the blob store (kept 7 days); the ledger gets learn_api_started, learn_api_capture
//     (counts and hashes, no bodies) and learn_api_stopped;
//   - 10-minute cap; Stop ends it (the owner, the cap, a closed pane, or the node / fleet Stop through stopAll);
//   - each captured call is linked to the R72 "Watch me" step the owner took just before it, by time.
// Writes (POST / PUT / PATCH / DELETE that is not a GraphQL query) are captured and flagged; R75 never saves them as ops.

import { createHash } from "node:crypto";
import { looksLikeAddress } from "./app_name.ts";
import { LearnError, type LearnedApp } from "./types.ts";

/** The mode id the ledger keeps for Apprentice (modes.ts: "advisor" is read "Apprentice"). */
export const APPRENTICE_MODE = "advisor";
export const API_LEARN_CAP_MS = 10 * 60 * 1000;
/** The raw capture is kept this long (for audit and re-learn), then purged. */
export const API_CAPTURE_KEEP_MS = 7 * 24 * 3600 * 1000;
/**
 * R142: the refusal says plainly what the owner can do instead (the agent passes it on in Agent Chat): exploring and use source code
 * need no mode; or switch to Apprentice.
 */
export const NEEDS_APPRENTICE_MESSAGE =
  "Watching you and learning an app's API need Apprentice mode. Without it I can still learn an app: say \"explore <app>\" and I explore it myself, or \"use source code <folder>\" and I learn it from its code. Or switch to Apprentice on the overlord and ask again.";

/** A captured call as this module needs it (pane/src/driver/netcapture.ts CapturedCall, structurally). */
export interface ApiCall {
  n: number;
  t: number;
  method: string;
  url: string;
  host: string;
  path: string;
  write: boolean;
  status: number;
  graphql?: { operation?: string; query_kind?: string };
  request: { body_sha256?: string };
  response: { sha256: string; bytes: number };
  [k: string]: unknown;
}

export interface ApiCaptureSummary {
  origin: string;
  started_at: number;
  stopped_at: number;
  seen: number;
  dropped: Record<string, number>;
  calls: ApiCall[];
}

export interface ApiCaptureHandle {
  stop(): Promise<ApiCaptureSummary>;
  counts(): { seen: number; kept: number; dropped: Record<string, number>; writes: number };
}

export interface ApiStepRef {
  index: number;
  kind: string;
  /** Epoch ms when the owner's step was recorded. */
  at: number;
  /** R75-3: what the owner typed in a "type" step (never a secret; a secret field has none). Only used to find the arguments of an op; not stored in the capture. */
  text?: string;
  /** R75-3: the step in plain words ("Click button \"Search\""), saved with the learned ops. */
  words?: string;
}

export interface ApiLearnApproval {
  pane_id: string;
  app: LearnedApp;
  /** The card text, in plain words. */
  what: string;
  minutes: number;
  signal?: AbortSignal;
}

export interface ApiLearnPorts {
  /** The mode of the mission this node serves; undefined when none is known. */
  mode(): string | undefined;
  /** Label of this machine for the card ("effibit01", "this machine"). */
  machine?(): string;
  /** Label and origin of the app in the pane, or null when no such pane. */
  app(paneId: string): { name: string; origin: string } | null;
  /** One approval, decided on this machine. Resolves when the owner decides; rejects/resolves approved:false on abort. */
  approve(req: ApiLearnApproval): Promise<{ approved: boolean; message?: string }>;
  /** Starts the Network capture on the pane's existing pipe. `onClosed` fires when the pane goes away. */
  openCapture(p: { pane_id: string; origin: string; anyMode?: boolean; onApprovedOrigin?: (origin: string) => void; onCall: (c: ApiCall) => void; onClosed: () => void }): Promise<ApiCaptureHandle>;
  /**
   * v1.0.12 (card t_13f3b8df item 3): a quick look that the pane/tab answers, asked BEFORE the card (the capture itself opens only after the
   * owner's yes). Rejects when it cannot be captured (no card is asked then). `late` is for a tab that has not answered yet: it resolves
   * to the error if the look fails while the card is open (the card is withdrawn and the reason said), else to undefined.
   * Without this port the capture itself is opened before the card.
   */
  probe?(p: { pane_id: string; origin: string }): Promise<void | { late?: Promise<Error | undefined> }>;
  /** Stores the raw masked capture (blob store); keeps it 7 days. */
  saveCapture(id: string, doc: unknown): Promise<{ ref: string; sha256: string; bytes: number; expires_at: string }>;
  /** Ledger events learn_api_started / _capture / _stopped. Best effort: a failure never ends the session. */
  audit(kind: "learn_api_started" | "learn_api_capture" | "learn_api_stopped", payload: Record<string, unknown>): void | Promise<void>;
  /** The owner's Watch-me steps on this pane so far (R72 recording), oldest first; [] when none. */
  steps?(paneId: string): ApiStepRef[];
}

/** What a stopped session hands to the op synthesis (R75-3). Calls carry their masked bodies; never sent to the agent or the ledger. */
export interface ApiStoppedEvent {
  session: ApiLearnSession;
  reason: ApiStopReason;
  calls: ApiCall[];
  steps: ApiStepRef[];
  capture: { ref: string; sha256: string; expires_at: string } | null;
  /** R117: true when this capture ran as part of an explore session. */
  explore?: boolean;
  /** R117: outside public feed origins approved by the owner during this session. */
  approvedOrigins?: string[];
}

/** The synthesis hook (set by the node wiring): answers one plain sentence for the owner, or nothing. */
export type ApiSynthesizer = (e: ApiStoppedEvent) => Promise<{
  message: string;
  review_id?: string;
  kept?: Array<{ name: string; title: string; control?: string }>;
  opsTotal?: number;
} | void>;

export interface ApiLearnDeps {
  ports: ApiLearnPorts;
  now?: () => number;
  newId?: () => string;
  capMs?: number;
  /** Timer for the 10-minute cap; returns the way to cancel it. */
  timer?: (fn: () => void, ms: number) => () => void;
}

export type ApiLearnState = "learning" | "stopped";
export type ApiStopReason = "owner" | "cap" | "pane_closed" | "node_stop";

export interface ApiLearnSession {
  id: string;
  pane_id: string;
  app: LearnedApp;
  state: ApiLearnState;
  started_at: string;
  /** When the 10-minute cap ends it. */
  ends_at: string;
  seen: number;
  calls: number;
  writes: number;
  dropped: Record<string, number>;
}

export interface ApiEndpoint {
  method: string;
  host: string;
  path: string;
  count: number;
  write: boolean;
  /** Index of the Watch-me step the first call followed, when there is one. */
  step?: number;
}

export interface ApiLearnResult {
  session: ApiLearnSession;
  reason: ApiStopReason;
  duration_ms: number;
  endpoints: ApiEndpoint[];
  linked: number;
  capture: { ref: string; sha256: string; expires_at: string } | null;
  warning?: string;
  message: string;
  /** R75-3: the review card the ops were put on (Agent Chat); absent when nothing was reviewed. */
  review_id?: string;
  /** R117: tested-working read ops saved during an explore session. */
  kept?: Array<{ name: string; title: string; control?: string }>;
  opsTotal?: number;
}

interface Live {
  /** D104: no name was given, so the app's name follows the page's title as it is when the capture ends */
  autoName?: boolean;
  explore?: boolean;
  approvedOrigins: Set<string>;
  info: ApiLearnSession;
  handle: ApiCaptureHandle;
  cancelTimer: () => void;
  startedMs: number;
  links: Map<number, { index: number; kind: string; at: number }>;
  /** R117: first step that triggered a read endpoint, so timer-driven polls stay linked to the control that turned them on. */
  firstLinkByEndpoint: Map<string, { index: number; kind: string; at: number }>;
  /** R117: captured calls seen in this live session (used to wire ObjectiveSurface.read during explore). */
  liveCalls: ApiCall[];
  flushed: number;
  batch: ApiCall[];
  /** The last non-empty Watch-me timeline seen (the recording may already be over when the session stops). */
  lastSteps: ApiStepRef[];
  /** D97 (D96 review): times the capture is held (the skill's test run replays the app: its own calls are not the owner's) */
  holds: Array<{ from: number; to?: number }>;
  /** v1.0.12: calls (by their number) the capture saw while the approval card was open: never kept, never counted */
  early: Set<number>;
  ending?: Promise<ApiLearnResult>;
}

/** D97: was the capture held when this call was made? */
function heldAt(l: { holds: Array<{ from: number; to?: number }> }, t: number): boolean {
  return l.holds.some((h) => t >= h.from && (h.to === undefined || t < h.to));
}

const sha = (s: string): string => createHash("sha256").update(s, "utf8").digest("hex");
const BATCH = 20;
/** How long a stop waits for the op check before it answers (the check goes on and the card still arrives). */
const SYNTH_WAIT_MS = 45_000;

function defaultTimer(fn: () => void, ms: number): () => void {
  const t = setTimeout(fn, ms);
  t.unref?.();
  return () => clearTimeout(t);
}

/** v1.0.12: what to do when the app cannot be looked at (said before any card is asked). */
export const CANNOT_START_HINT = "I did not ask for your approval and nothing was recorded: reload the app (or attach its tab again in the Kheira add-on), then try again";
/** v1.0.12: the same, when the capture failed after the owner's yes (the card was answered). */
export const FAILED_AFTER_YES_HINT = "Nothing was recorded: reload the app (or attach its tab again in the Kheira add-on), then try again";

/** v1.0.12: an error's words for the owner, without a trailing full stop (they are put inside a sentence). */
function plainWhy(e: unknown): string {
  return ((e instanceof Error ? e.message : String(e)) || "it did not answer").replace(/[.\s]+$/, "");
}

/** The card the owner approves (proposal 3.3 step 2). */
export function approvalText(app: string, machine: string, minutes: number): string {
  return `Record this app's data calls on ${app}, ${machine}, for up to ${minutes} minutes. Records the request addresses, their shape and sample answers, with secrets removed. Stop any time.`;
}

/**
 * R152: the step a call belongs to: the last step started at or before the call. A read poll of an endpoint that was already linked keeps that
 * link (the layer's timer goes on polling after the click that turned it on), unless the call came right after typing.
 */
function linkCall(
  links: Map<number, { index: number; kind: string; at: number }>,
  firstByEndpoint: Map<string, { index: number; kind: string; at: number }>,
  c: ApiCall,
  steps: readonly ApiStepRef[],
): void {
  let hit: ApiStepRef | undefined;
  for (const s of steps) if (s.at <= c.t && (!hit || s.at >= hit.at)) hit = s;
  const epKey = `${c.method} ${c.host}${c.path}`;
  const isReadPoll = !c.write && (c.method === "GET" || c.method === "HEAD");
  const first = firstByEndpoint.get(epKey);
  if (isReadPoll && first && hit?.kind !== "type") {
    links.set(c.n, first);
  } else if (hit) {
    const link = { index: hit.index, kind: hit.kind, at: hit.at };
    links.set(c.n, link);
    if (isReadPoll && !first) firstByEndpoint.set(epKey, link);
  }
}

export class ApiLearnService {
  private readonly live = new Map<string, Live>();
  private readonly starting = new Set<string>();
  private readonly deps: ApiLearnDeps;
  private seq = 0;
  private synth: ApiSynthesizer | null = null;

  constructor(deps: ApiLearnDeps) {
    this.deps = deps;
  }

  /** R75-3: after a session ends (the owner, the cap or a closed app; not the node's Stop) the calls go to the op synthesis. */
  setSynthesizer(fn: ApiSynthesizer | null): void {
    this.synth = fn;
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** Records one ledger event. Best effort: a failure (a ledger that is down) never ends or fails the session. */
  private async audit(kind: Parameters<ApiLearnPorts["audit"]>[0], payload: Record<string, unknown>): Promise<void> {
    try {
      await this.deps.ports.audit(kind, payload);
    } catch {
      // the ledger is a record, not a gate
    }
  }

  /** Starts a session on a pane. Apprentice only; one approval; capture on the pane's existing pipe. */
  async start(p: { pane_id: unknown; app_name?: unknown; signal?: AbortSignal; /** D73: an exploring session (the owner asked and approves; the guard allows only looking around) works in every mode */ anyMode?: boolean }): Promise<ApiLearnSession> {
    const ports = this.deps.ports;
    const paneId = typeof p.pane_id === "string" ? p.pane_id.trim() : "";
    if (!paneId) throw new LearnError("E_BAD_REQUEST", "pane_id is required: say which open app to learn");
    if (p.anyMode !== true && ports.mode() !== APPRENTICE_MODE) throw new LearnError("E_NEEDS_APPRENTICE", NEEDS_APPRENTICE_MESSAGE);
    const found = ports.app(paneId);
    if (!found) throw new LearnError("E_NOT_FOUND", "that pane is not open here");
    if (this.liveForPane(paneId) || this.starting.has(paneId)) throw new LearnError("E_CONFLICT", "already learning this app's API; stop that one first");
    const given = typeof p.app_name === "string" ? p.app_name.replace(/\s+/g, " ").trim().slice(0, 60) : "";
    const custom = looksLikeAddress(given) ? "" : given; // D104: an address is not a name
    let origin = found.origin;
    try {
      origin = new URL(found.origin).origin;
    } catch {
      // keep what the pane says
    }
    const app: LearnedApp = { name: custom || found.name || origin, origin };
    const capMs = this.deps.capMs ?? API_LEARN_CAP_MS;
    const minutes = Math.max(1, Math.round(capMs / 60_000));
    this.starting.add(paneId);
    let handle: ApiCaptureHandle | undefined;
    let kept = false;
    try {
      const rec: { live?: Live; closed?: boolean; early: Set<number> } = { early: new Set() };
      // v1.0.12 (card t_13f3b8df item 3): a pane or tab that cannot be captured (Ryzen's attached tab that answered nothing: "the browser
      // did not answer in 30 s") is said plainly and costs no card; before, the card came first, the capture failed after the owner's yes,
      // and every retry asked a new card. With a probe port the quick look comes first and the capture opens after the yes (nothing is
      // listened to while the card is open); without one the capture itself opens first, calls seen while the card is open are dropped
      // (rec.live is unset until the owner approves), and a "no" closes it again: nothing is kept without the owner's yes.
      const open = (hint: string): Promise<ApiCaptureHandle> =>
        ports
          .openCapture({
            pane_id: paneId,
            origin: app.origin,
            ...(p.anyMode === true ? { anyMode: true } : {}),
            onApprovedOrigin: (orig) => rec.live?.approvedOrigins.add(orig),
            onCall: (c) => {
              if (!rec.live) rec.early.add(c.n);
              this.onCall(rec.live, c);
            },
            onClosed: () => {
              rec.closed = true;
              if (rec.live) void this.endLive(rec.live, "pane_closed").catch(() => {});
            },
          })
          .catch((e: unknown) => {
            throw new LearnError("E_NOT_FOUND", `cannot look at the app's network: ${plainWhy(e)}. ${hint}`);
          });
      let lateWhy: string | undefined;
      let cardSignal = p.signal;
      if (ports.probe) {
        const looked = await ports.probe({ pane_id: paneId, origin: app.origin }).catch((e: unknown) => {
          throw new LearnError("E_NOT_FOUND", `cannot look at the app's network: ${plainWhy(e)}. ${CANNOT_START_HINT}`);
        });
        const late = looked && typeof looked === "object" ? looked.late : undefined;
        if (late) {
          // the tab did not answer yet: the card is asked, and withdrawn if the look fails while it is open
          const withdraw = new AbortController();
          void late.then((e) => {
            if (!e) return;
            lateWhy = plainWhy(e);
            withdraw.abort();
          });
          cardSignal = p.signal ? AbortSignal.any([p.signal, withdraw.signal]) : withdraw.signal;
        }
      } else {
        handle = await open(CANNOT_START_HINT);
      }
      const machine = ports.machine?.() || "this machine";
      const ans = await ports.approve({ pane_id: paneId, app, what: approvalText(app.name, machine, minutes), minutes, ...(cardSignal ? { signal: cardSignal } : {}) });
      if (lateWhy !== undefined) throw new LearnError("E_NOT_FOUND", `cannot look at the app's network: ${lateWhy}. I withdrew the approval request and nothing was recorded: reload the app (or attach its tab again in the Kheira add-on), then try again`);
      if (!ans.approved) throw new LearnError("E_DENIED", ans.message || "the owner did not approve learning this app's API; nothing was recorded");
      if (p.anyMode !== true && ports.mode() !== APPRENTICE_MODE) throw new LearnError("E_NEEDS_APPRENTICE", NEEDS_APPRENTICE_MESSAGE); // the owner switched mode while the card was open
      handle ??= await open(FAILED_AFTER_YES_HINT);
      if (rec.closed) throw new LearnError("E_NOT_FOUND", "the app was closed while the approval card was open; nothing was recorded");
      const id = this.deps.newId?.() ?? `la-${this.now().toString(36)}-${(++this.seq).toString(36)}`;
      const startedMs = this.now();
      const links = new Map<number, { index: number; kind: string; at: number }>();
      const info: ApiLearnSession = { id, pane_id: paneId, app, state: "learning", started_at: new Date(startedMs).toISOString(), ends_at: new Date(startedMs + capMs).toISOString(), seen: 0, calls: 0, writes: 0, dropped: {} };
      const live: Live = { autoName: custom === "", explore: p.anyMode === true, approvedOrigins: new Set(), info, handle, cancelTimer: () => {}, startedMs, links, firstLinkByEndpoint: new Map(), liveCalls: [], flushed: 0, batch: [], lastSteps: [], holds: [], early: rec.early };
      rec.live = live;
      this.live.set(id, live);
      live.cancelTimer = (this.deps.timer ?? defaultTimer)(() => void this.endLive(live, "cap").catch(() => {}), capMs);
      kept = true;
      await this.audit("learn_api_started", { session_id: id, pane_id: paneId, app: app.origin, cap_s: Math.round(capMs / 1000), mode: ports.mode() });
      return this.view(live);
    } finally {
      this.starting.delete(paneId);
      if (!kept && handle) await handle.stop().catch(() => undefined);
    }
  }

  private liveForPane(paneId: string): Live | undefined {
    for (const l of this.live.values()) if (l.info.pane_id === paneId && l.info.state === "learning") return l;
    return undefined;
  }

  private resolve(idOrPane: unknown): Live {
    const key = typeof idOrPane === "string" ? idOrPane.trim() : "";
    if (key) {
      const l = this.live.get(key) ?? this.liveForPane(key);
      if (!l) throw new LearnError("E_NOT_FOUND", "no API learning is running there");
      return l;
    }
    const all = [...this.live.values()].filter((l) => l.info.state === "learning");
    if (all.length === 1) return all[0]!;
    if (all.length === 0) throw new LearnError("E_NOT_FOUND", "no API learning is running");
    throw new LearnError("E_BAD_REQUEST", `more than one app is being learned: name the pane (${all.map((l) => l.info.pane_id).join(", ")})`);
  }

  /**
   * R152: links every call of the session again from the steps recorded NOW. A step's time is the start of its act, and the page's request goes
   * out during the act, so with the whole timeline the call finds its own step (what onCall saw at the time was only the steps recorded before it).
   */
  private relink(l: Live, steps: readonly ApiStepRef[]): void {
    if (steps.length === 0) return;
    const links = new Map<number, { index: number; kind: string; at: number }>();
    const first = new Map<string, { index: number; kind: string; at: number }>();
    for (const c of [...l.liveCalls].sort((a, b) => a.t - b.t || a.n - b.n)) linkCall(links, first, c, steps);
    l.links = links;
    l.firstLinkByEndpoint = first;
  }

  /** R117: snapshot of calls and steps captured so far on a live pane (for ObjectiveSurface.read during explore). */
  snapshot(paneId: string): { app: LearnedApp; calls: Array<ApiCall & { step: { index: number; kind: string; at: number } | null }>; steps: ApiStepRef[] } | null {
    const l = this.liveForPane(paneId);
    if (!l) return null;
    const steps = this.deps.ports.steps?.(l.info.pane_id) ?? l.lastSteps;
    this.relink(l, steps);
    return {
      app: l.info.app,
      calls: l.liveCalls.map((c) => ({ ...c, step: l.links.get(c.n) ?? null })),
      steps,
    };
  }

  private view(l: Live): ApiLearnSession {
    const c = l.handle.counts();
    const early = l.early.size;
    return { ...l.info, seen: Math.max(0, c.seen - early), calls: Math.max(0, c.kept - early), writes: c.writes, dropped: c.dropped };
  }

  private onCall(l: Live | undefined, c: ApiCall): void {
    if (!l) return;
    if (l.holds.length && heldAt(l, c.t)) return; // D97: the test run's own calls
    l.liveCalls.push(c);
    // link to the Watch-me step the owner took just before this call, keeping timer-driven read polls linked to the control that turned them on.
    // R152: this is a first guess only. A step is recorded after its act returns, so a call the page sent DURING the click finds no step yet (or the
    // one before); the links are worked out again from the whole timeline when the calls are read (relink).
    try {
      const steps = this.deps.ports.steps?.(l.info.pane_id) ?? [];
      if (steps.length) l.lastSteps = steps;
      linkCall(l.links, l.firstLinkByEndpoint, c, steps);
    } catch {
      // a recording that is gone links nothing
    }
    l.batch.push(c);
    if (l.batch.length >= BATCH) void this.flush(l);
  }

  /** One learn_api_capture event: counts and hashes, never a body, an address path or a value. */
  private flush(l: Live): Promise<void> {
    if (l.batch.length === 0) return Promise.resolve();
    const calls = l.batch.splice(0);
    l.flushed += calls.length;
    return this.audit("learn_api_capture", {
      session_id: l.info.id,
      pane_id: l.info.pane_id,
      count: calls.length,
      total: l.flushed,
      calls: calls.map((c) => ({
        n: c.n,
        endpoint_sha256: sha(`${c.method} ${c.host}${c.path}`),
        status: c.status,
        write: c.write,
        ...(c.request.body_sha256 ? { req_sha256: c.request.body_sha256 } : {}),
        res_sha256: c.response.sha256,
        bytes: c.response.bytes,
      })),
    });
  }

  status(idOrPane?: unknown): { learning: boolean; sessions: ApiLearnSession[] } {
    const key = typeof idOrPane === "string" ? idOrPane.trim() : "";
    const all = [...this.live.values()].filter((l) => l.info.state === "learning");
    const pick = key ? all.filter((l) => l.info.id === key || l.info.pane_id === key) : all;
    return { learning: pick.length > 0, sessions: pick.map((l) => this.view(l)) };
  }

  /**
   * D97 (D96 review): holds the data-call capture of a pane while the skill's test run replays the app: calls the app makes during the
   * hold are not kept (not in the capture, not linked to a step). Call the returned function to let the capture go on. No capture on
   * that pane: nothing to hold, and the returned function does nothing.
   */
  hold(idOrPane: string): () => void {
    const l = this.live.get(idOrPane) ?? this.liveForPane(idOrPane);
    if (!l || l.info.state !== "learning") return () => {};
    const w: { from: number; to?: number } = { from: this.now() };
    l.holds.push(w);
    return () => {
      if (w.to === undefined) w.to = this.now();
    };
  }

  /** Stop: ends the capture, stores the raw masked capture, records learn_api_stopped. */
  async stop(idOrPane?: unknown, reason: ApiStopReason = "owner"): Promise<ApiLearnResult> {
    return this.endLive(this.resolve(idOrPane), reason);
  }

  /** The node's or the fleet's Stop: ends every running session (nothing is saved but the audit capture). */
  async stopAll(reason: ApiStopReason = "node_stop"): Promise<number> {
    const all = [...this.live.values()].filter((l) => l.info.state === "learning");
    await Promise.allSettled(all.map((l) => this.endLive(l, reason)));
    return all.length;
  }

  private endLive(l: Live, reason: ApiStopReason): Promise<ApiLearnResult> {
    if (!l.ending) l.ending = this.finish(l, reason);
    return l.ending;
  }

  private async finish(l: Live, reason: ApiStopReason): Promise<ApiLearnResult> {
    l.cancelTimer();
    l.info.state = "stopped";
    let sum: ApiCaptureSummary;
    try {
      sum = await l.handle.stop();
    } catch (e) {
      sum = { origin: l.info.app.origin, started_at: l.startedMs, stopped_at: this.now(), seen: 0, dropped: {}, calls: [] };
      await this.audit("learn_api_stopped", { session_id: l.info.id, pane_id: l.info.pane_id, reason, error: (e as Error).message });
    }
    this.live.delete(l.info.id);
    if (l.autoName) {
      // D104 (B8): a title that arrived after the capture began names the app now
      const now = this.deps.ports.app(l.info.pane_id);
      let nowOrigin = "";
      try {
        nowOrigin = now ? new URL(now.origin).origin : "";
      } catch {
        nowOrigin = now?.origin ?? "";
      }
      if (now?.name && nowOrigin === l.info.app.origin) l.info.app = { ...l.info.app, name: now.name };
    }
    await this.flush(l);
    const calls = sum.calls.filter((c) => !l.early.has(c.n) && !(l.holds.length && heldAt(l, c.t)));
    const writes = calls.filter((c) => c.write).length;
    const dur = Math.max(0, sum.stopped_at - l.startedMs);
    const seenNow = Math.max(0, sum.seen - l.early.size);
    l.info.seen = seenNow;
    l.info.calls = calls.length;
    l.info.writes = writes;
    l.info.dropped = sum.dropped;

    const stepRefs = (() => {
      try {
        const now = this.deps.ports.steps?.(l.info.pane_id) ?? [];
        return now.length ? now : l.lastSteps;
      } catch {
        return l.lastSteps;
      }
    })();
    const steps = stepRefs.map((s) => ({ index: s.index, kind: s.kind, at: s.at }));
    this.relink(l, stepRefs);
    const linkedCalls = calls.map((c) => ({ ...c, step: l.links.get(c.n) ?? null }));
    const doc = {
      v: 1,
      kind: "learn_api_capture",
      session_id: l.info.id,
      app: l.info.app,
      reason,
      started_at: sum.started_at,
      stopped_at: sum.stopped_at,
      seen: seenNow,
      dropped: sum.dropped,
      steps,
      calls: linkedCalls,
    };
    let capture: ApiLearnResult["capture"] = null;
    let warning: string | undefined;
    try {
      const put = await this.deps.ports.saveCapture(l.info.id, doc);
      capture = { ref: put.ref, sha256: put.sha256, expires_at: put.expires_at };
    } catch (e) {
      warning = `the capture could not be stored (${(e as Error).message}); only the counts were recorded`;
    }
    await this.audit("learn_api_stopped", {
      session_id: l.info.id,
      pane_id: l.info.pane_id,
      app: l.info.app.origin,
      reason,
      duration_ms: dur,
      seen: seenNow,
      calls: calls.length,
      writes,
      dropped: sum.dropped,
      linked: l.links.size,
      ...(capture ? { capture_ref: capture.ref, capture_sha256: capture.sha256, expires_at: capture.expires_at } : { capture_ref: null }),
    });

    const by = new Map<string, ApiEndpoint>();
    for (const c of calls) {
      const key = `${c.method} ${c.host}${c.path}`;
      const e = by.get(key);
      const link = l.links.get(c.n);
      if (e) {
        e.count++;
        if (e.step === undefined && link) e.step = link.index;
      } else by.set(key, { method: c.method, host: c.host, path: c.path, count: 1, write: c.write, ...(link ? { step: link.index } : {}) });
    }
    const why = reason === "cap" ? "the 10-minute limit was reached" : reason === "pane_closed" ? "the app was closed" : reason === "node_stop" ? "Stop was pressed" : "you stopped it";
    const message = `Stopped learning ${l.info.app.name}'s API (${why}): ${calls.length} data call${calls.length === 1 ? "" : "s"} captured${writes ? `, ${writes} that change something (seen, not saved)` : ""}, ${seenNow - calls.length} other request${seenNow - calls.length === 1 ? "" : "s"} dropped.`;
    const result: ApiLearnResult = { session: this.view2(l), reason, duration_ms: dur, endpoints: [...by.values()], linked: l.links.size, capture, ...(warning ? { warning } : {}), message };
    // R75-3: candidate ops, one check each, one review card. A node Stop saves nothing (proposal 3.6: "nothing saved"); a
    // failure here never fails the stop. The wait is bounded: a slow check goes on in the background and the card shows up.
    if (this.synth && reason !== "node_stop" && calls.length > 0) {
      const approvedOrigins = [...l.approvedOrigins];
      const run = Promise.resolve(this.synth({
        session: this.view2(l),
        reason,
        calls: linkedCalls,
        steps: stepRefs,
        capture,
        ...(l.explore ? { explore: true } : {}),
        ...(approvedOrigins.length > 0 ? { approvedOrigins } : {}),
      }));
      const note = await Promise.race([
        run.catch(() => undefined),
        new Promise<"late">((resolve) => {
          const t = setTimeout(() => resolve("late"), SYNTH_WAIT_MS);
          t.unref?.();
          void run.finally(() => clearTimeout(t)).catch(() => {});
        }),
      ]);
      if (note === "late") result.message += " I am still trying out what I found; the card will show up in the chat when it is ready.";
      else if (note) {
        result.message += ` ${note.message}`;
        if (note.review_id) result.review_id = note.review_id;
        if (note.kept) result.kept = note.kept;
        if (note.opsTotal !== undefined) result.opsTotal = note.opsTotal;
      }
    }
    return result;
  }

  private view2(l: Live): ApiLearnSession {
    return { ...l.info };
  }
}
