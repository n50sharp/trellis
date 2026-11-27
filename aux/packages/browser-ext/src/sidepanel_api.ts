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

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function sessionStorageKey(missionId?: string | null): string {
  return `trellis.assist.session:browser:${missionId || "_"}`;
}

export function getAssistSessionId(storage: StorageLike | null | undefined, missionId?: string | null): string | null {
  if (!storage) return null;
  try {
    const v = storage.getItem(sessionStorageKey(missionId));
    return v && v.trim() ? v.trim() : null;
  } catch {
    return null;
  }
}

export function setAssistSessionId(storage: StorageLike | null | undefined, missionId: string | null | undefined, sessionId: string): void {
  if (!storage || !sessionId.trim()) return;
  try {
    storage.setItem(sessionStorageKey(missionId), sessionId.trim());
  } catch {
    /* ignore storage errors */
  }
}

export async function startNewAssistChat(
  opts: { nodeOrigin: string; sessionToken?: string; missionId?: string | null },
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ supported: true; session_id: string } | { supported: false }> {
  const origin = normalizeNodeOrigin(opts.nodeOrigin);
  const res = await fetchImpl(`${origin}/mission/api/assist/new`, {
    method: "POST",
    headers: authHeaders(opts.sessionToken),
    body: JSON.stringify({ screen: "browser", ...(opts.missionId ? { mission_id: opts.missionId } : {}) }),
  });
  if (res.status === 404 || res.status === 405) return { supported: false };
  const data = (await res.json().catch(() => ({}))) as {
    session_id?: string;
    error?: { code?: string; message?: string };
  };
  if (!res.ok) {
    throw new ExtError(data.error?.code ?? "E_INTERNAL", data.error?.message ?? `New chat failed (${res.status})`);
  }
  return {
    supported: true,
    session_id: typeof data.session_id === "string" && data.session_id.trim() ? data.session_id.trim() : "",
  };
}

export function resetAssistSessionId(storage: StorageLike | null | undefined, missionId?: string | null): string {
  const rand =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID().slice(0, 8)
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const sid = `assist-browser${missionId ? `-${missionId}` : ""}-${rand}`;
  if (storage) {
    try {
      storage.setItem(sessionStorageKey(missionId), sid);
    } catch {
      /* ignore storage errors */
    }
  }
  return sid;
}

/** The side panel's chat history plus the mission the node has selected (attached tabs belong to it). */
export async function fetchAssistView(
  opts: { nodeOrigin: string; sessionToken?: string; missionId?: string | null; sessionId?: string | null },
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ messages: AssistChatMessage[]; mission: AssistMission | null }> {
  const origin = normalizeNodeOrigin(opts.nodeOrigin);
  const qs = new URLSearchParams({ screen: "browser" });
  if (opts.missionId) qs.set("mission_id", opts.missionId);
  if (opts.sessionId) qs.set("session_id", opts.sessionId);
  const res = await fetchImpl(`${origin}/mission/api/assist?${qs.toString()}`, {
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

/**
 * Polls the node's selected mission without passing mission_id (which causes handleAssist to omit mission),
 * and fetches the per-mission session history only when the selected mission actually changes.
 */
export async function pollAssistMission(
  opts: {
    nodeOrigin: string;
    sessionToken?: string;
    currentMission: AssistMission | null;
    storage?: StorageLike | null;
  },
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ mission: AssistMission | null; changed: boolean; messages?: AssistChatMessage[] }> {
  const v = await fetchAssistView(
    { nodeOrigin: opts.nodeOrigin, sessionToken: opts.sessionToken },
    fetchImpl,
  );
  const changed = (v.mission?.id ?? "") !== (opts.currentMission?.id ?? "");
  if (!changed) return { mission: v.mission, changed: false };
  const nextSid = getAssistSessionId(opts.storage, v.mission?.id ?? null);
  if (nextSid) {
    const nextView = await fetchAssistView(
      {
        nodeOrigin: opts.nodeOrigin,
        sessionToken: opts.sessionToken,
        missionId: v.mission?.id ?? null,
        sessionId: nextSid,
      },
      fetchImpl,
    );
    return { mission: v.mission, changed: true, messages: nextView.messages };
  }
  return { mission: v.mission, changed: true, messages: v.messages };
}

export async function sendAssistMessage(
  opts: {
    nodeOrigin: string;
    sessionToken?: string;
    text: string;
    /** The mission the panel shows ("Mission: <name>"); the answer uses that mission's context and history. */
    missionId?: string | null;
    sessionId?: string | null;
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
      ...(opts.sessionId ? { session_id: opts.sessionId } : {}),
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
