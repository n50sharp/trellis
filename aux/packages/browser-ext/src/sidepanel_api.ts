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

export interface ExtLearnApproval {
  id: string;
  what: string;
  state: string;
}

export interface ExtLearnStatus {
  attached: boolean;
  pane_id?: string;
  mode: string | null;
  cap_ms?: number;
  api: {
    learning: boolean;
    session: { id: string; started_at: string; ends_at: string; calls: number; seen: number } | null;
  };
  rec: {
    recording: boolean;
    session: { id: string; name: string; started_at: string; steps: number; secrets: number } | null;
    ends_at?: string;
  };
  approvals: ExtLearnApproval[];
}

function fmtMmSs(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function formatLearnTimer(startedAtIso: string, endsAtIso?: string, capMs = 10 * 60 * 1000, nowMs = Date.now()): string {
  const start = Date.parse(startedAtIso);
  const end = endsAtIso ? Date.parse(endsAtIso) : start + capMs;
  if (!Number.isFinite(start)) return "";
  const elapsed = Math.max(0, nowMs - start);
  const cap = Number.isFinite(end) ? Math.max(0, end - start) : capMs;
  return `${fmtMmSs(Math.min(elapsed, cap))} / ${fmtMmSs(cap)}`;
}

async function learnJson<T>(
  url: string,
  init: RequestInit,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<T> {
  const res = await fetchImpl(url, init);
  const data = (await res.json().catch(() => ({}))) as T & { error?: { code?: string; message?: string } };
  if (!res.ok) {
    throw new ExtError(data.error?.code ?? "E_INTERNAL", data.error?.message ?? `Request failed (${res.status})`);
  }
  return data;
}

export async function fetchLearnStatus(
  opts: { nodeOrigin: string; sessionToken?: string; tabId: number },
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<ExtLearnStatus> {
  const origin = normalizeNodeOrigin(opts.nodeOrigin);
  return learnJson<ExtLearnStatus>(
    `${origin}/mission/api/browser/learn/status?tab_id=${encodeURIComponent(String(opts.tabId))}`,
    { method: "GET", headers: authHeaders(opts.sessionToken) },
    fetchImpl,
  );
}

export async function startLearnApi(
  opts: { nodeOrigin: string; sessionToken?: string; tabId: number; appName?: string },
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<Record<string, unknown>> {
  const origin = normalizeNodeOrigin(opts.nodeOrigin);
  return learnJson(
    `${origin}/mission/api/browser/learn/api/start`,
    {
      method: "POST",
      headers: authHeaders(opts.sessionToken),
      body: JSON.stringify({ tab_id: opts.tabId, ...(opts.appName ? { app_name: opts.appName } : {}) }),
    },
    fetchImpl,
  );
}

export async function stopLearnApi(
  opts: { nodeOrigin: string; sessionToken?: string; tabId: number },
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<Record<string, unknown>> {
  const origin = normalizeNodeOrigin(opts.nodeOrigin);
  return learnJson(
    `${origin}/mission/api/browser/learn/api/stop`,
    { method: "POST", headers: authHeaders(opts.sessionToken), body: JSON.stringify({ tab_id: opts.tabId }) },
    fetchImpl,
  );
}

export async function startLearnRec(
  opts: { nodeOrigin: string; sessionToken?: string; tabId: number; name: string; appName?: string },
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<Record<string, unknown>> {
  const origin = normalizeNodeOrigin(opts.nodeOrigin);
  return learnJson(
    `${origin}/mission/api/browser/learn/rec/start`,
    {
      method: "POST",
      headers: authHeaders(opts.sessionToken),
      body: JSON.stringify({ tab_id: opts.tabId, name: opts.name, ...(opts.appName ? { app_name: opts.appName } : {}) }),
    },
    fetchImpl,
  );
}

export async function stopLearnRec(
  opts: { nodeOrigin: string; sessionToken?: string; tabId: number; save?: boolean },
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<Record<string, unknown>> {
  const origin = normalizeNodeOrigin(opts.nodeOrigin);
  return learnJson(
    `${origin}/mission/api/browser/learn/rec/stop`,
    {
      method: "POST",
      headers: authHeaders(opts.sessionToken),
      body: JSON.stringify({ tab_id: opts.tabId, ...(opts.save === false ? { save: false } : {}) }),
    },
    fetchImpl,
  );
}

export async function decideLearnApproval(
  opts: { nodeOrigin: string; sessionToken?: string; id: string; decision: "approve" | "deny" },
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ ok: boolean }> {
  const origin = normalizeNodeOrigin(opts.nodeOrigin);
  return learnJson(
    `${origin}/mission/api/browser/learn/approve`,
    {
      method: "POST",
      headers: authHeaders(opts.sessionToken),
      body: JSON.stringify({ id: opts.id, decision: opts.decision }),
    },
    fetchImpl,
  );
}

export const WATCH_LEARN_CAP_MS = 10 * 60 * 1000;

function errMessage(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

export function formatWatchLearnTimer(
  status: ExtLearnStatus | null | undefined,
  nowMs = Date.now(),
): string {
  if (!status) return "";
  const capMs = status.cap_ms ?? WATCH_LEARN_CAP_MS;
  const recOn = Boolean(status.rec.recording && status.rec.session);
  const apiOn = Boolean(status.api.learning && status.api.session);
  if (!recOn && !apiOn) return "";

  const startedAt = recOn ? status.rec.session!.started_at : status.api.session!.started_at;
  const endsAt = recOn ? status.rec.ends_at : status.api.session!.ends_at;
  const elapsed = formatLearnTimer(startedAt, endsAt, capMs, nowMs);
  const parts: string[] = [];
  if (elapsed) parts.push(elapsed);
  if (recOn && status.rec.session) {
    const n = status.rec.session.steps;
    parts.push(`${n} step${n === 1 ? "" : "s"}`);
  }
  if (apiOn && status.api.session) {
    const n = status.api.session.calls;
    parts.push(`${n} call${n === 1 ? "" : "s"}`);
  }
  return parts.join(" · ");
}

export function isLearnCapReached(
  status: ExtLearnStatus | null | undefined,
  nowMs = Date.now(),
): boolean {
  if (!status) return false;
  const capMs = status.cap_ms ?? WATCH_LEARN_CAP_MS;
  const check = (startedAt?: string, endsAt?: string): boolean => {
    if (!startedAt) return false;
    const start = Date.parse(startedAt);
    const end = endsAt ? Date.parse(endsAt) : start + capMs;
    return Number.isFinite(end) && nowMs >= end;
  };
  if (status.rec.recording && status.rec.session && check(status.rec.session.started_at, status.rec.ends_at)) {
    return true;
  }
  if (status.api.learning && status.api.session && check(status.api.session.started_at, status.api.session.ends_at)) {
    return true;
  }
  return false;
}

type WatchStartResponse = {
  rec: { session: ExtRecSession; ends_at?: string } | null;
  api: { session: ExtApiSession } | null;
  rec_error?: string;
  api_error?: string;
};

export async function startWatchLearn(
  opts: { nodeOrigin: string; sessionToken?: string; tabId: number; name: string; appName?: string },
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ recOk: boolean; apiOk: boolean; message: string; error: string }> {
  const name = opts.name.trim();
  if (!name) {
    throw new ExtError("E_BAD_REQUEST", "Enter a skill name first.");
  }
  const origin = normalizeNodeOrigin(opts.nodeOrigin);
  try {
    const res = (await learnJson(
      `${origin}/mission/api/browser/learn/watch/start`,
      {
        method: "POST",
        headers: authHeaders(opts.sessionToken),
        body: JSON.stringify({
          tab_id: opts.tabId,
          name,
          ...(opts.appName ? { app_name: opts.appName } : {}),
        }),
      },
      fetchImpl,
    )) as WatchStartResponse;
    const recOk = Boolean(res.rec);
    const apiOk = Boolean(res.api);
    if (recOk && apiOk) {
      return {
        recOk: true,
        apiOk: true,
        message: "Watching and learning this tab. Do the steps in Chrome, then click Stop.",
        error: "",
      };
    }
    if (recOk) {
      return {
        recOk: true,
        apiOk: false,
        message: "Watching this tab. Do the steps in Chrome, then click Stop.",
        error: `Data capture could not start: ${res.api_error ?? "Unknown error"}`,
      };
    }
    if (apiOk) {
      return {
        recOk: false,
        apiOk: true,
        message: "Capturing this app's data calls. Use the app, then click Stop.",
        error: `Watch could not start: ${res.rec_error ?? "Unknown error"}`,
      };
    }
    return {
      recOk: false,
      apiOk: false,
      message: "",
      error: res.rec_error ?? res.api_error ?? "Unknown error",
    };
  } catch (err) {
    return {
      recOk: false,
      apiOk: false,
      message: "",
      error: errMessage(err),
    };
  }
}

export async function stopWatchLearn(
  opts: { nodeOrigin: string; sessionToken?: string; tabId: number; recOn: boolean; apiOn: boolean },
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ recStopped: boolean; apiStopped: boolean; message: string; error: string }> {
  const tasks: Array<Promise<Record<string, unknown>>> = [];
  const wantRec = opts.recOn;
  const wantApi = opts.apiOn;
  if (wantRec) tasks.push(stopLearnRec(opts, fetchImpl));
  if (wantApi) tasks.push(stopLearnApi(opts, fetchImpl));
  if (tasks.length === 0) {
    return { recStopped: false, apiStopped: false, message: "", error: "" };
  }
  const results = await Promise.allSettled(tasks);
  let idx = 0;
  const recResult = wantRec ? results[idx++] : undefined;
  const apiResult = wantApi ? results[idx++] : undefined;

  const recStopped = recResult?.status === "fulfilled";
  const apiStopped = apiResult?.status === "fulfilled";
  const msgs: string[] = [];
  const errs: string[] = [];

  if (recResult?.status === "fulfilled") {
    const sk = recResult.value.skill as { title?: string } | undefined;
    if (sk?.title) msgs.push(`Saved "${sk.title}".`);
  } else if (recResult?.status === "rejected") {
    errs.push(errMessage(recResult.reason));
  }

  if (apiResult?.status === "fulfilled") {
    const m = apiResult.value.message;
    if (typeof m === "string" && m) msgs.push(m);
  } else if (apiResult?.status === "rejected") {
    errs.push(errMessage(apiResult.reason));
  }

  return {
    recStopped,
    apiStopped,
    message: msgs.join(" ") || (recStopped || apiStopped ? "Watch/Learn stopped." : ""),
    error: errs.join("; "),
  };
}
