// Side panel HTTP & permissions helpers (Agent Chat + per-node host permission).

import { type AttachedTabInfo, ExtError, normalizeNodeOrigin } from "./protocol.ts";

export interface AssistChatMessage {
  msg_id: string;
  role: "owner" | "agent";
  text: string;
  at: string;
}

export interface AssistMission {
  id: string;
  name?: string;
}

export interface AssistReply {
  msg_id: string;
  say: string;
  patch: Record<string, unknown> | null;
  mission?: AssistMission | null;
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
  return (await fetchAssistView(opts, fetchImpl)).messages;
}

/** The side panel's chat history plus the mission the node has selected (attached tabs belong to it). */
export async function fetchAssistView(
  opts: { nodeOrigin: string; sessionToken?: string },
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ messages: AssistChatMessage[]; mission: AssistMission | null }> {
  const origin = normalizeNodeOrigin(opts.nodeOrigin);
  const res = await fetchImpl(`${origin}/mission/api/assist?screen=browser`, {
    method: "GET",
    headers: authHeaders(opts.sessionToken),
  });
  const data = (await res.json().catch(() => ({}))) as {
    messages?: AssistChatMessage[];
    mission?: AssistMission | null;
    error?: { code?: string; message?: string };
  };
  if (!res.ok) {
    throw new ExtError(data.error?.code ?? "E_INTERNAL", data.error?.message ?? `Assist history failed (${res.status})`);
  }
  return {
    messages: Array.isArray(data.messages) ? data.messages : [],
    mission: data.mission && typeof data.mission.id === "string" && data.mission.id ? data.mission : null,
  };
}

export async function sendAssistMessage(
  opts: {
    nodeOrigin: string;
    sessionToken?: string;
    text: string;
    /** The mission the panel shows ("Mission: <name>"); the answer uses that mission's context and history. */
    missionId?: string | null;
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
      ...(opts.missionId ? { mission_id: opts.missionId } : {}),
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

/** "Mission: <name>" or "No mission selected" (the line under the connection status). */
export function missionLabel(m: AssistMission | null | undefined): string {
  return m?.id ? `Mission: ${m.name || m.id}` : "No mission selected";
}
