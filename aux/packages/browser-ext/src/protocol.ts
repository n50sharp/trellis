// Shared wire contract and input/URL helpers for @trellis/browser-ext.
// Implements docs/spec/01-prd.md E16-S18 and docs/spec/notes/e16-from-hermes-browser-extension.md.

export type ExtErrorCode =
  | "stale_ref"
  | "approval_denied"
  | "timeout"
  | "detached"
  | "E_BAD_REQUEST"
  | "E_EXPIRED"
  | "E_UNAUTHENTICATED"
  | "E_INTERNAL";

export class ExtError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export interface AttachedTabInfo {
  tab_id: number;
  title: string;
  url: string;
}

export interface PairResult {
  session_token: string;
  node_id: string;
  expires_at: string;
  node_origin: string;
}

export type BrowserActionKind = "click" | "type" | "key" | "scroll" | "navigate" | "select";

export interface BrowserAction {
  kind: BrowserActionKind;
  ref?: string;
  /** click: the visible text of the element to click (exact, then case-insensitive equal, then contains). */
  text?: string;
  /** click: a point in CSS pixels of the page, for menus drawn on a canvas. */
  x?: number;
  y?: number;
  key?: string;
  direction?: "up" | "down" | "left" | "right";
  url?: string;
  value?: string;
}

export interface SnapshotRequestMsg {
  type: "snapshot";
  req_id: string;
  tab_id: number;
  budget?: number | "turn" | "postAction" | "snapshot" | "full";
}

export interface ActRequestMsg {
  type: "act";
  req_id: string;
  tab_id: number;
  action: BrowserAction;
}

/** D36: a one-off picture of the tab at the given JPEG quality (the overlord picture; the live screencast is not touched). */
export interface ShotRequestMsg {
  type: "shot";
  req_id: string;
  tab_id: number;
  quality: number;
}

export type NodeToExtMsg = SnapshotRequestMsg | ActRequestMsg | ShotRequestMsg;

export type ExtToNodeMsg =
  /** caps: what this extension answers beyond snapshot/act ("shot" = D36 one-off picture on request). An older one sends none. */
  | { type: "hello"; ext_version: string; browser: string; caps?: string[] }
  | { type: "tab_attached"; tab: AttachedTabInfo }
  | { type: "tab_detached"; tab_id: number }
  | { type: "snapshot_result"; req_id: string; ok: boolean; result?: unknown; error?: { code: string; message: string } }
  | { type: "act_result"; req_id: string; ok: boolean; result?: unknown; error?: { code: string; message: string } }
  | { type: "shot_result"; req_id: string; ok: boolean; result?: { jpeg_b64: string; w: number; h: number }; error?: { code: string; message: string } }
  | { type: "frame"; tab_id: number; jpeg_b64: string; w: number; h: number };

export function isLoopbackHost(hostish: string): boolean {
  return /^(\w+:\/\/)?(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/.*)?$/i.test(hostish.trim());
}

export function normalizeNodeOrigin(raw: string): string {
  let trimmed = raw.trim();
  if (!trimmed) throw new ExtError("E_BAD_REQUEST", "Node address is required");
  if (!trimmed.includes("://")) {
    // Loopback is local-only so it stays http; every other (Tailscale) address is https (R35/R36).
    trimmed = `${isLoopbackHost(trimmed) ? "http" : "https"}://${trimmed}`;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ExtError("E_BAD_REQUEST", `Invalid node URL: ${trimmed}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ExtError("E_BAD_REQUEST", `Node URL must use http or https: ${parsed.protocol}`);
  }
  return parsed.origin;
}

/**
 * Parses either two separate fields (node address + ticket) or a single pasted line containing both
 * (e.g. "https://ryzen:4443 tkt_123", "tkt_123 | https://ryzen:4443", or JSON {"node","ticket"}).
 */
export function parseConnectInput(nodeOrCombined: string, ticketInput = ""): { nodeOrigin: string; ticket: string } {
  const rawNode = nodeOrCombined.trim();
  let rawTicket = ticketInput.trim();

  if (!rawNode && !rawTicket) {
    throw new ExtError("E_BAD_REQUEST", "Node address and ticket are required");
  }

  if (!rawTicket && rawNode.startsWith("{")) {
    try {
      const obj = JSON.parse(rawNode) as Record<string, unknown>;
      const nodeVal = typeof obj.node === "string" ? obj.node : typeof obj.node_url === "string" ? obj.node_url : "";
      const tktVal = typeof obj.ticket === "string" ? obj.ticket : "";
      if (nodeVal && tktVal) {
        return { nodeOrigin: normalizeNodeOrigin(nodeVal), ticket: tktVal.trim() };
      }
    } catch {
      /* fall through to token splitting */
    }
  }

  if (!rawTicket) {
    const tokens = rawNode
      .split(/[\s|,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const urlIdx = tokens.findIndex((t) => /^https?:\/\//i.test(t));
    if (urlIdx >= 0 && tokens.length >= 2) {
      const urlTok = tokens[urlIdx];
      const otherTok = tokens.find((_, i) => i !== urlIdx) ?? "";
      return { nodeOrigin: normalizeNodeOrigin(urlTok), ticket: otherTok };
    }
  }

  const nodeOrigin = normalizeNodeOrigin(rawNode);
  if (!rawTicket) {
    throw new ExtError("E_BAD_REQUEST", "Pairing ticket is required");
  }
  return { nodeOrigin, ticket: rawTicket };
}

export function buildSessionWsUrl(nodeOrigin: string): string {
  const origin = normalizeNodeOrigin(nodeOrigin);
  const wsOrigin = origin.replace(/^https:/i, "wss:").replace(/^http:/i, "ws:");
  return `${wsOrigin}/mission/api/browser/session`;
}

const METADATA_HOSTS = new Set([
  "169.254.169.254",
  "metadata.google.internal",
  "metadata.goog",
  "100.100.100.200",
]);

/** Validates navigation URLs: allows http/https only and blocks cloud-metadata hosts. */
export function validateNavUrl(rawUrl: string): string {
  const trimmed = String(rawUrl ?? "").trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ExtError("E_BAD_REQUEST", `Invalid navigation URL: ${trimmed}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ExtError("approval_denied", `Blocked navigation protocol: ${parsed.protocol}`);
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (METADATA_HOSTS.has(host) || host.startsWith("169.254.")) {
    throw new ExtError("approval_denied", `Blocked cloud metadata address: ${host}`);
  }
  return parsed.toString();
}
