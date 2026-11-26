// Side panel HTTP & permissions helpers (Agent Chat + per-node host permission).

import { type AttachedTabInfo, ExtError, normalizeNodeOrigin } from "./protocol.ts";

export interface AssistChatMessage {
  msg_id: string;
  role: "owner" | "agent";
  text: string;
  at: string;
}

export interface AssistReply {
  msg_id: string;
  say: string;
  patch: Record<string, unknown> | null;
}

export interface PermissionsApiLike {
  contains(perm: { origins: string[] }): Promise<boolean>;
  request(perm: { origins: string[] }): Promise<boolean>;
}

export async function requestNodeHostPermission(
  nodeOrigin: string,
  perms: PermissionsApiLike,
): Promise<boolean> {
  const origin = normalizeNodeOrigin(nodeOrigin);
  const pattern = `${origin}/*`;
  if (await perms.contains({ origins: [pattern] })) return true;
  return perms.request({ origins: [pattern] });
}

function authHeaders(sessionToken?: string): Record<string, string> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (sessionToken) headers.Authorization = `Bearer ${sessionToken}`;
  return headers;
}

export async function fetchAssistHistory(
  opts: { nodeOrigin: string; sessionToken?: string },
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<AssistChatMessage[]> {
  const origin = normalizeNodeOrigin(opts.nodeOrigin);
  const res = await fetchImpl(`${origin}/mission/api/assist?screen=browser`, {
    method: "GET",
    headers: authHeaders(opts.sessionToken),
  });
  const data = (await res.json().catch(() => ({}))) as {
    messages?: AssistChatMessage[];
    error?: { code?: string; message?: string };
  };
  if (!res.ok) {
    throw new ExtError(data.error?.code ?? "E_INTERNAL", data.error?.message ?? `Assist history failed (${res.status})`);
  }
  return Array.isArray(data.messages) ? data.messages : [];
}

export async function sendAssistMessage(
  opts: {
    nodeOrigin: string;
    sessionToken?: string;
    text: string;
    context: {
      attached_tabs: AttachedTabInfo[];
      active_tab: AttachedTabInfo | null;
    };
  },
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<AssistReply> {
  const origin = normalizeNodeOrigin(opts.nodeOrigin);
  const res = await fetchImpl(`${origin}/mission/api/assist`, {
    method: "POST",
    headers: authHeaders(opts.sessionToken),
    body: JSON.stringify({
      screen: "browser",
      text: opts.text,
      context: opts.context,
    }),
  });
  const data = (await res.json().catch(() => ({}))) as AssistReply & {
    error?: { code?: string; message?: string };
  };
  if (!res.ok) {
    throw new ExtError(data.error?.code ?? "E_INTERNAL", data.error?.message ?? `Assist failed (${res.status})`);
  }
  return data;
}
