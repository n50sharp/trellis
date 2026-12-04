// Shared types for the @trellis/canvas overlord HTTP server (specs/008-app-control-slice
// design decisions 4, 5, 11; docs/spec/05-design.md sections 10.1-10.7).

import type { PaneOverlayCache } from "./cache.ts";

export type WatchProfile = "full" | "phone" | "thumb";
export type LeaseState = "agent" | "human" | "paused";

export interface LeaseInfo {
  state: LeaseState;
  holder: string;
  lease_id?: string;
  paused_from?: "agent" | "human";
  event_id?: string;
  t_ms?: number;
}

export interface LiveHeader {
  v?: number;
  realm?: string;
  epoch?: number;
  sender?: string;
  kind: string;
  origin?: string;
  pane_id: string;
  seq?: number;
  ts?: string;
  corr_id?: string | null;
  ttl_s?: number;
  body_type?: string;
  body_len?: number;
  body_sha256?: string;
  // live.frame fields (design 10.2)
  t_ms?: number;
  cdp_ts?: number;
  profile?: WatchProfile;
  source?: "cdp" | "desktop";
  w?: number;
  h?: number;
  css_w?: number;
  css_h?: number;
  scale?: number;
  scroll_x?: number;
  scroll_y?: number;
  quality?: number;
  step?: number;
  masked?: number;
  lease?: LeaseInfo;
  [key: string]: unknown;
}

export interface LiveMessage {
  subject?: string;
  from: string;
  header: LiveHeader;
  body: Uint8Array;
  jsonBody?: Record<string, unknown> | null;
}

export interface LiveWatchPayload {
  viewer_id: string;
  pane_id: string;
  profile: WatchProfile;
  until: string;
  stats?: {
    last_seq?: number;
    behind?: number;
    decode_ms?: number;
    rtt_ms?: number;
  };
}

export interface FleetNodeInfo {
  node_id: string;
  host?: string;
  os?: string;
  state?: string;
}

export interface FleetStatusResult {
  role?: string;
  node_id?: string;
  nodes?: FleetNodeInfo[];
}

export interface PaneActionStep {
  event_id: string;
  pane_id: string;
  step: number;
  t_ms: number;
  actor: string;
  kind: string;
  tier: string;
  point?: { x: number; y: number };
  box?: { x: number; y: number; w: number; h: number };
  label?: string;
  summary: string;
  text_preview?: string;
  chars?: number;
  secret: boolean;
  irreversible: boolean;
  approval_request_id?: string;
  approval_state?: "pending" | "approved" | "denied" | "expired";
  after_hash?: string;
  result: "ok" | "failed" | "waiting" | "denied";
  scroll?: { dx: number; dy: number };
  origin?: string;
  class?: string;
  expires_at?: string;
  update_of?: string;
}

export interface PendingApprovalSummary {
  approval_request_id: string;
  event_id: string;
  step: number;
  kind: string;
  summary: string;
  label?: string;
  origin?: string;
  class: string;
  t_ms: number;
  received_at: string;
  expires_at: string;
}

export interface PaneSummary {
  node_id: string;
  node_name: string;
  pane_id: string;
  lease: LeaseInfo;
  title?: string;
  origin?: string;
  step: number;
  w?: number;
  h?: number;
  css_w?: number;
  css_h?: number;
  last_t_ms?: number;
  last_seq?: number;
  updated_at: string;
  pending_approval: PendingApprovalSummary | null;
  /** The pane's last navigation could not reach its address (overlay nav_error); cleared by nav_ok. */
  nav_error?: { code: string; message: string; url: string };
}

export interface CoreBridge {
  fleetStatus(signal?: AbortSignal): Promise<FleetStatusResult>;
  publishWatch(nodeId: string, payload: LiveWatchPayload): Promise<boolean>;
  subscribeLive(
    kinds: string[],
    onMessage: (msg: LiveMessage) => void,
    onDisconnect: (err?: Error) => void,
  ): Promise<{ close(): void }>;
}

export type CanvasLogger = (
  level: "info" | "warn" | "error",
  msg: string,
  fields?: Record<string, unknown>,
) => void;

export interface CanvasServerOptions {
  /** Core API Unix socket path or Windows named pipe. */
  coreEndpoint?: string;
  /** Canvas HTTP server Unix socket path or Windows pipe (overrides aux config). */
  socketPath?: string;
  /** Optional TCP listen address (for local test/dev harnesses). */
  tcpListen?: { host?: string; port: number };
  /** Aux config directory containing aux.toml. */
  configDir?: string;
  /** Static assets directory (defaults to ../../static). */
  staticDir?: string;
  /** live.watch renewal interval in ms (default 5000). */
  watchIntervalMs?: number;
  /** live.watch until horizon in ms (default 15000). */
  watchTtlMs?: number;
  /** D66: how long a stream for a pane nobody has heard of waits for a first frame or overlay before it ends with pane_closed (default 600). */
  unknownPaneGraceMs?: number;
  /** Default watch profile when query param omitted (default "full"). */
  defaultProfile?: WatchProfile;
  /** Maximum cached steps per pane (default 1000). */
  maxStepsPerPane?: number;
  /** Reconnect delay for live.subscribe on core disconnect in ms (default 500). */
  reconnectDelayMs?: number;
  /**
   * D92: this canvas carries ONE machine's panes (a minion's own page). The node part of a stream address is then not matched to a
   * node name (the page may say the real node id or 'local'); frames are matched to the pane.
   */
  singleNode?: boolean;
  /** Optional logger. */
  log?: CanvasLogger;
  /** Optional injected core bridge (primarily for tests). */
  core?: CoreBridge;
}

export interface CanvasServerHandle {
  readonly socketPath: string;
  readonly address: string;
  readonly cache: PaneOverlayCache;
  close(): Promise<void>;
}
