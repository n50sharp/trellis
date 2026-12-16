// Side panel HTTP & permissions helpers (Agent Chat + per-node host permission).

import { type AttachedTabInfo, ExtError, normalizeNodeOrigin } from "./protocol.ts";

/** The approval of a chat message (the node's assist/approvals.ts ChatApproval, the fields the panel reads). */
export interface ChatApprovalInfo {
  request_id: string;
  state: string;
  summary?: string;
  label?: string;
  late?: boolean;
  /** Closed by Stop (state "cancelled"). */
  stopped?: boolean;
  decided_by?: string;
  decided_at?: string;
  expires_at?: string;
}

export interface AssistChatMessage {
  msg_id: string;
  role: "owner" | "agent";
  text: string;
  at: string;
  /** Set on an approval the agent waits on; the chat draws Approve and Deny inside it. */
  approval?: ChatApprovalInfo;
  /** A /btw question or its answer: drawn as a side note. */
  side?: boolean;
  /** What the agent did to give this answer, step by step; the panel folds it into one "N steps" line. */
  steps?: ChatStepLine[];
  /** A line of the selected mission's own chat (a step starts, an action and its outcome, a result). */
  mission_line?: boolean;
  /** The owner's question waits on the node for the answer before it (drawn "waiting"). */
  queued?: boolean;
  /** The owner's question never reached the agent (why, in plain words: "too many waiting"). */
  notSent?: string;
}

/** One plain line of what the agent is doing (the node's assist/steps.ts ChatStep). */
export interface ChatStepLine {
  kind?: string;
  text: string;
  ok?: boolean;
  at?: string;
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
  /** The steps the agent took for this answer. */
  steps?: ChatStepLine[];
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

export function authHeaders(sessionToken?: string): Record<string, string> {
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

/**
 * New chat for the side panel. Whatever the node answers, the panel gets a fresh session id (kept in the add-on's storage, sent
 * with every message and every history read), so the old chat's messages cannot come back. When the node could not save its side of
 * New chat (on Windows the sessions file hit EPERM and the node answered 500) the id is made here and `saved` is false; the raw
 * error is not passed on. `supported: false` means the node has no New chat at all (the panel hides the button).
 */
export async function startNewChatSession(
  opts: { nodeOrigin: string; sessionToken?: string; missionId?: string | null; storage?: StorageLike | null },
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ supported: false } | { supported: true; session_id: string; saved: boolean }> {
  try {
    const res = await startNewAssistChat(opts, fetchImpl);
    if (!res.supported) return { supported: false };
    if (res.session_id) {
      setAssistSessionId(opts.storage, opts.missionId, res.session_id);
      return { supported: true, session_id: res.session_id, saved: true };
    }
  } catch {
    /* the node could not start it: the id is made here */
  }
  return { supported: true, session_id: resetAssistSessionId(opts.storage, opts.missionId), saved: false };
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
): Promise<{ messages: AssistChatMessage[]; mission: AssistMission | null; working: boolean; live?: boolean; session_id?: string; steps?: ChatStepLine[] }> {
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
    working?: boolean;
    live?: boolean;
    session_id?: string;
    steps?: ChatStepLine[];
    error?: { code?: string; message?: string };
  };
  if (!res.ok) {
    throw new ExtError(data.error?.code ?? "E_INTERNAL", data.error?.message ?? `Assist history failed (${res.status})`);
  }
  return {
    ...(Array.isArray(data.steps) && data.steps.length ? { steps: data.steps } : {}),
    messages: Array.isArray(data.messages) ? data.messages : [],
    mission: data.mission && typeof data.mission.id === "string" && data.mission.id ? data.mission : null,
    working: data.working === true,
    ...(data.live === true ? { live: true } : {}),
    ...(typeof data.session_id === "string" && data.session_id ? { session_id: data.session_id } : {}),
  };
}

/**
 * The reply being written in the panel's chat: the route the pages' Agent Chat reads. `say` is the whole text so far and comes
 * only when there is something newer than `since`. null: this node has no such route.
 */
export async function fetchAssistPartial(
  opts: { nodeOrigin: string; sessionToken?: string; missionId?: string | null; sessionId?: string | null; since: number },
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ active: boolean; seq: number; say?: string } | null> {
  const origin = normalizeNodeOrigin(opts.nodeOrigin);
  const qs = new URLSearchParams({ screen: "browser", since: String(opts.since) });
  if (opts.missionId) qs.set("mission_id", opts.missionId);
  if (opts.sessionId) qs.set("session_id", opts.sessionId);
  const res = await fetchImpl(`${origin}/mission/api/assist/partial?${qs.toString()}`, {
    method: "GET",
    headers: authHeaders(opts.sessionToken),
  });
  if (res.status === 404 || res.status === 405) return null;
  if (!res.ok) throw new ExtError("E_INTERNAL", `Assist partial failed (${res.status})`);
  return (await res.json()) as { active: boolean; seq: number; say?: string };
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
): Promise<{ mission: AssistMission | null; changed: boolean; messages?: AssistChatMessage[]; view: { messages: AssistChatMessage[]; working: boolean; live?: boolean; session_id?: string; steps?: ChatStepLine[] } }> {
  const v = await fetchAssistView(
    { nodeOrigin: opts.nodeOrigin, sessionToken: opts.sessionToken },
    fetchImpl,
  );
  // The same read tells the chat which approvals wait and whether the agent works
  const view = { messages: v.messages, working: v.working, ...(v.live ? { live: true } : {}), ...(v.session_id ? { session_id: v.session_id } : {}), ...(v.steps ? { steps: v.steps } : {}) };
  const changed = (v.mission?.id ?? "") !== (opts.currentMission?.id ?? "");
  if (!changed) return { mission: v.mission, changed: false, view };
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
    return { mission: v.mission, changed: true, messages: nextView.messages, view };
  }
  return { mission: v.mission, changed: true, messages: v.messages, view };
}

// ---- Chat commands /new, /stop, /steer and /btw ----

export type ChatCommandName = "new" | "stop" | "steer" | "btw" | "verbose";

/** The four commands with one plain line each: what typing "/" in the chat box lists. */
export const CHAT_COMMANDS: ReadonlyArray<{ name: ChatCommandName; usage: string; line: string }> = [
  { name: "new", usage: "/new", line: "Start a fresh chat (same as New chat)." },
  { name: "stop", usage: "/stop", line: "End the running turn and close its open approvals." },
  { name: "steer", usage: "/steer <text>", line: "Add guidance to the running turn without stopping it." },
  { name: "btw", usage: "/btw <question>", line: "Ask a short side question; the running task is not touched." },
  { name: "verbose", usage: "/verbose on|off", line: "Show or hide the agent's step-by-step lines while it works." },
];

/** {name, arg} for "/stop" or "/steer use the blue one"; null for plain text and for an unknown /word (sent as normal text). */
export function parseChatCommand(text: string): { name: ChatCommandName; arg: string } | null {
  const m = /^\/([a-z]+)(?:\s+([\s\S]*))?$/i.exec(String(text ?? "").trim());
  if (!m) return null;
  const name = m[1]!.toLowerCase();
  if (!CHAT_COMMANDS.some((c) => c.name === name)) return null;
  return { name: name as ChatCommandName, arg: (m[2] ?? "").trim() };
}

// ---- Verbose. One short line per step the agent takes; on by default; remembered per mission ----

function verboseStorageKey(missionId?: string | null): string {
  return `trellis.assist.verbose:browser:${missionId || "_"}`;
}

/** Is verbose on (the default) for this chat. */
export function getVerbose(storage: StorageLike | null | undefined, missionId?: string | null): boolean {
  if (!storage) return true;
  try {
    return storage.getItem(verboseStorageKey(missionId)) !== "off";
  } catch {
    return true;
  }
}

export function setVerbose(storage: StorageLike | null | undefined, missionId: string | null | undefined, on: boolean): void {
  if (!storage) return;
  try {
    storage.setItem(verboseStorageKey(missionId), on ? "on" : "off");
  } catch {
    /* ignore storage errors */
  }
}

/** What "/verbose", "/verbose on" and "/verbose off" answer; `next` is set when the setting changes. */
export function verboseAnswer(arg: string, current: boolean): { say: string; next?: boolean } {
  const w = String(arg ?? "").trim().toLowerCase();
  if (w === "on") return { say: "Steps are on. You will see what I am doing while I work.", next: true };
  if (w === "off") return { say: "Steps are off. You will only see my answers.", next: false };
  return { say: `Steps are ${current ? "on" : "off"}. Type /verbose on or /verbose off to change it.` };
}

/** The commands whose name starts with what was typed after "/" (none when the box does not hold just "/word"). */
export function slashMatches(typed: string): ReadonlyArray<(typeof CHAT_COMMANDS)[number]> {
  const m = /^\/([a-z]*)$/i.exec(String(typed ?? "").trim());
  return m ? CHAT_COMMANDS.filter((c) => c.name.startsWith(m[1]!.toLowerCase())) : [];
}

/** What the owner is told when /steer or /btw got no words. */
export function commandUsage(name: "steer" | "btw"): string {
  return name === "steer"
    ? "Type /steer and then what to add to the running work, for example: /steer use the blue one."
    : "Type /btw and then your question, for example: /btw what does the report so far say?";
}

/** POST /mission/api/assist/command: /stop, /steer or /btw. Its own request, so it never waits behind the running turn. */
export async function sendChatCommand(
  opts: { nodeOrigin: string; sessionToken?: string; command: "stop" | "steer" | "btw"; text: string; missionId?: string | null; sessionId?: string | null },
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ msg_id: string; say: string; side?: boolean }> {
  const origin = normalizeNodeOrigin(opts.nodeOrigin);
  const res = await fetchImpl(`${origin}/mission/api/assist/command`, {
    method: "POST",
    headers: authHeaders(opts.sessionToken),
    body: JSON.stringify({
      screen: "browser",
      command: opts.command,
      text: opts.text,
      ...(opts.missionId ? { mission_id: opts.missionId } : {}),
      ...(opts.sessionId ? { session_id: opts.sessionId } : {}),
    }),
  });
  const data = (await res.json().catch(() => ({}))) as { msg_id?: string; say?: string; side?: boolean; error?: { code?: string; message?: string } };
  if (!res.ok) throw new ExtError(data.error?.code ?? "E_INTERNAL", data.error?.message ?? `Chat command failed (${res.status})`);
  return { msg_id: data.msg_id || `cmd-${Date.now()}`, say: data.say ?? "", ...(data.side ? { side: true } : {}) };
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

// ---- Approvals and the Thinking line in the side panel chat ----

/** The same two-digit clock the Kheira pages use ("Approved by you at 10:05"). */
function clockOf(at: string | undefined): string {
  const d = new Date(at ?? "");
  if (!at || Number.isNaN(d.getTime())) return "";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function whoWords(by: string | undefined): string {
  const v = String(by ?? "").trim();
  return !v || v === "owner" || v === "me" ? "you" : v.replace(/^human:/, "");
}

/** An approval waits at most 15 minutes. Open = still waiting and its end time (expires_at) has not passed. */
export function approvalIsOpen(a: ChatApprovalInfo | undefined, nowMs: number): boolean {
  if (!a || a.state !== "pending") return false;
  if (a.expires_at) {
    const ms = Date.parse(a.expires_at);
    if (Number.isFinite(ms) && nowMs >= ms) return false;
  }
  return true;
}

/** "14 minutes", "1 minute", "less than a minute": what is left, in plain words. */
function leftWords(ms: number): string {
  if (ms < 60_000) return "less than a minute";
  const min = Math.ceil(ms / 60_000);
  return `${min} minute${min === 1 ? "" : "s"}`;
}

/** The line under an approval message: who answered and when, how long is left, or that it ran out of time or was stopped (same words as the pages). */
export function approvalNote(a: ChatApprovalInfo, nowMs: number): string {
  if (a.state === "approved" || a.state === "denied") {
    const t = clockOf(a.decided_at);
    return t ? `${a.state === "approved" ? "Approved" : "Denied"} by ${whoWords(a.decided_by)} at ${t}` : "";
  }
  if (a.state === "expired" || a.state === "timeout") return "Ran out of time. Nothing was done.";
  if (a.state === "cancelled" && a.stopped) return "Stopped. Nothing was done.";
  if (a.state === "pending" && a.expires_at) {
    const ms = Date.parse(a.expires_at);
    if (Number.isFinite(ms)) return nowMs >= ms ? "This request ran out of time. Nothing was done." : `Runs out of time in ${leftWords(ms - nowMs)}.`;
  }
  return "";
}

/** How long an approval may be open before the side panel slows its poll, and the slowest it then polls. */
export const CHAT_POLL_FAST_MS = 1500;
/** How often the panel asks while the selected mission's lines keep coming. */
export const CHAT_POLL_LIVE_MS = 3000;
export const CHAT_POLL_SLOW_AFTER_MS = 60_000;
export const CHAT_POLL_SLOW_MS = 5000;

/**
 * How often the side panel asks the node for the chat right now; 0 = not at all. Fast (1.5 s) while the agent works or an
 * approval is open, but at most every 5 s once an approval has been open for more than a minute. An approval that ended (answered,
 * ran out of time, stopped) keeps nothing polling.
 */
export function chatPollDelayMs(messages: AssistChatMessage[], o: { waiting: boolean; remoteWorking: boolean; nowMs: number; live?: boolean }): number {
  const open = messages.filter((m) => approvalIsOpen(m.approval, o.nowMs));
  // The node says the selected mission is still talking: its new lines show within a few seconds
  if (!o.waiting && !o.remoteWorking && open.length === 0) return o.live ? CHAT_POLL_LIVE_MS : 0;
  const longOpen = open.some((m) => o.nowMs - Date.parse(m.at) > CHAT_POLL_SLOW_AFTER_MS);
  return longOpen ? CHAT_POLL_SLOW_MS : CHAT_POLL_FAST_MS;
}

/** One line of the chat, ready to draw. */
export interface ChatItem {
  key: string;
  role: "owner" | "agent" | "thinking";
  text: string;
  note?: string;
  /** A /btw side note. */
  side?: boolean;
  /** The small mark under an owner's question: "waiting" or "not sent: too many waiting". */
  tag?: string;
  /** Present only on a pending approval: the buttons to draw. */
  approval?: { request_id: string; busy: boolean; actions: Array<{ decision: "approve" | "deny"; label: string }> };
  /** The folded "N steps" line of a finished answer (its lines show when the owner opens it). */
  steps?: { count: number; label: string; lines: Array<{ text: string; kind: string; failed: boolean }>; open: boolean };
}

/** The lines of a live or finished step list, text only: the failed steps first (a step is its action and the results after it). */
function stepLines(steps: ChatStepLine[]): Array<{ text: string; kind: string; failed: boolean }> {
  const groups: Array<Array<{ text: string; kind: string; failed: boolean }>> = [];
  for (const st of steps) {
    const failed = st?.ok === false;
    const text = String(st?.text ?? "");
    const line = { text: failed ? errorFirst(text) : text, kind: String(st?.kind ?? "action"), failed };
    const last = groups.at(-1);
    if (line.kind === "result" && last?.[0]!.kind === "action") last.push(line);
    else groups.push([line]);
  }
  const hasError = (g: (typeof groups)[number]) => g.some((l) => l.failed);
  return [...groups.filter(hasError), ...groups.filter((g) => !hasError(g))].flat();
}

/** The node can put a note in front of the error ("failed: (no pane_id was given; …) Missing ref"): the error reads first. */
function errorFirst(text: string): string {
  return text.replace(/^failed:\s*(\((?:[^()]|\([^()]*\))*\))\s*(\S.*)$/s, "failed: $2 $1");
}

/**
 * The chat as lines to draw. An approval message that waits for the owner carries Approve and Deny; a decided one carries
 * "Approved by ... at HH:MM" / "Denied by ...". `thinking` adds the "Thinking…" line (the agent is answering).
 */
export function buildChatItems(
  messages: AssistChatMessage[],
  opts: { thinking: boolean; deciding?: ReadonlySet<string>; nowMs?: number; verbose?: boolean; liveSteps?: ChatStepLine[]; openFolds?: ReadonlySet<string> },
): ChatItem[] {
  const now = opts.nowMs ?? Date.now();
  const items: ChatItem[] = messages.map((m) => {
    const item: ChatItem = { key: m.msg_id, role: m.role === "owner" ? "owner" : "agent", text: m.text, ...(m.side ? { side: true } : {}) };
    if (m.role === "owner" && (m.notSent || m.queued)) item.tag = m.notSent ? `not sent: ${m.notSent}` : "waiting";
    const a = m.role === "agent" ? m.approval : undefined;
    if (a && typeof a === "object") {
      const note = approvalNote(a, now);
      if (note) item.note = note;
      if (approvalIsOpen(a, now)) {
        item.approval = {
          request_id: a.request_id,
          busy: opts.deciding?.has(a.request_id) ?? false,
          actions: [
            { decision: "approve", label: "Approve" },
            { decision: "deny", label: "Deny" },
          ],
        };
      }
    }
    // A finished answer carries its steps folded into one "N steps" line (nothing extra when verbose is off)
    if (opts.verbose !== false && m.role === "agent" && !m.approval && Array.isArray(m.steps) && m.steps.length > 0) {
      const n = m.steps.length;
      const open = opts.openFolds?.has(m.msg_id) ?? false;
      const lines = stepLines(m.steps);
      // folded, the error still shows
      item.steps = { count: n, label: `${open ? "▾" : "▸"} ${n} ${n === 1 ? "step" : "steps"}`, lines: open ? lines : lines.filter((l) => l.failed).slice(0, 1), open };
    }
    return item;
  });
  if (opts.thinking) {
    items.push({ key: "thinking", role: "thinking", text: "Thinking…" });
    // The live lines sit right under the Thinking line
    if (opts.verbose !== false && opts.liveSteps && opts.liveSteps.length > 0) {
      items.push({ key: "steps-live", role: "thinking", text: "", steps: { count: opts.liveSteps.length, label: "", lines: stepLines(opts.liveSteps), open: true } });
    }
  }
  return items;
}

/** The message text right after the owner's click (the next poll brings the node's own wording). */
function decidedText(m: AssistChatMessage, state: string): string {
  if (m.approval?.late) return m.text;
  const what = m.approval?.summary || m.approval?.label || "this";
  return state === "approved" ? `Approved: ${what}.` : state === "denied" ? `Denied: ${what}. I did not run it.` : m.text;
}

/** Shows the owner's own answer at once: the message becomes decided (so the buttons go away) before the next poll. */
export function applyApprovalDecision(
  messages: AssistChatMessage[],
  requestId: string,
  result: { state: string; decided_by?: string; decided_at?: string },
  nowIso: string = new Date().toISOString(),
): void {
  const m = messages.find((x) => x.approval?.request_id === requestId);
  if (!m?.approval) return;
  m.approval = {
    ...m.approval,
    state: result.state,
    decided_at: result.decided_at ?? nowIso,
    ...(result.decided_by ? { decided_by: result.decided_by } : {}),
  };
  m.text = decidedText(m, result.state);
}

/**
 * Takes the approval messages of a poll into the chat (new ones added, known ones updated: an answer given on a Kheira page
 * shows here too). The first answer wins: a poll that still reads the old pending row never brings the buttons back.
 * The lines of the selected mission's own chat (`mission_line`) are taken too, once each, unless New chat hid them (`cut`).
 * Other lines of the poll are not taken: the add-on adds its own messages and the agent's reply itself.
 * Answers whether the chat changed and whether the node says the agent is working on something this panel does not wait on.
 */
export function mergeAssistPoll(
  messages: AssistChatMessage[],
  data: { messages?: AssistChatMessage[]; working?: boolean },
  waiting = false,
  cut = "",
): { messages: AssistChatMessage[]; changed: boolean; working: boolean } {
  const next = [...messages];
  let changed = false;
  for (const m of Array.isArray(data.messages) ? data.messages : []) {
    if (!m?.mission_line || !m.msg_id || m.approval || (cut && String(m.at ?? "") <= cut) || next.some((x) => x.msg_id === m.msg_id)) continue;
    next.push(m);
    changed = true;
  }
  for (const m of (Array.isArray(data.messages) ? data.messages : []).filter((x) => x?.approval && x.msg_id)) {
    const i = next.findIndex((x) => x.msg_id === m.msg_id);
    if (i < 0) {
      next.push(m);
      changed = true;
      continue;
    }
    const old = next[i]!;
    const differs = old.approval?.state !== m.approval!.state || old.text !== m.text || (m.approval!.state !== "pending" && old.approval?.decided_by !== m.approval!.decided_by);
    if (!differs) continue;
    if (m.approval!.state === "pending" && old.approval?.state && old.approval.state !== "pending") continue;
    next[i] = m;
    changed = true;
  }
  if (changed) sortChat(next);
  return { messages: next, changed, working: data.working === true && !waiting };
}

/** By time; a question still waiting for its turn stays below everything already answered or running. */
export function sortChat(messages: AssistChatMessage[]): AssistChatMessage[] {
  return messages.sort((x, y) => (x.queued ? 1 : 0) - (y.queued ? 1 : 0) || String(x.at ?? "").localeCompare(String(y.at ?? "")));
}

/**
 * The owner's questions of this panel whose answer has not come yet, oldest first. The owner may
 * send while an answer runs: the node queues the question (mission/src/assist/turn_queue.ts) and answers it after the ones before it.
 * Until then its line is drawn "waiting"; its answer goes right under it (before the next question); a full waiting list (409
 * E_CONFLICT) marks it "not sent". The same rules as the Kheira pages' panel (mission/static/assist-panel.mjs).
 */
export interface OpenQuestions {
  /** Adds the owner's line (waiting when an earlier question is still being answered) and returns it. */
  ask(messages: AssistChatMessage[], text: string, nowIso?: string): AssistChatMessage;
  /** The answer came: it goes under its question and the next waiting question starts. */
  answer(messages: AssistChatMessage[], question: AssistChatMessage, answer: AssistChatMessage): void;
  /** The send failed. True when the question's line itself says why (a 409: not sent), so no extra error line is needed. */
  fail(question: AssistChatMessage, code: string | undefined, message: string): boolean;
  /** The question's request ended (once only; answer and fail call it): the next waiting question starts just after `atIso`. */
  settle(question: AssistChatMessage, atIso?: string): void;
  busy(): boolean;
  /** New chat / disconnect: the old chat's questions no longer count. */
  reset(): void;
}

export function createOpenQuestions(): OpenQuestions {
  const open: AssistChatMessage[] = [];
  let n = 0;
  const q: OpenQuestions = {
    ask(messages, text, nowIso = new Date().toISOString()) {
      const m: AssistChatMessage = { msg_id: `local-${Date.now()}-${++n}`, role: "owner", text, at: nowIso, ...(open.length > 0 ? { queued: true } : {}) };
      messages.push(m);
      open.push(m);
      return m;
    },
    answer(messages, question, answer) {
      q.settle(question, answer.at);
      const qi = messages.indexOf(question);
      if (qi < 0) {
        messages.push(answer);
        return;
      }
      let j = qi + 1;
      while (j < messages.length && messages[j]?.role !== "owner") j++;
      messages.splice(j, 0, answer);
    },
    fail(question, code, message) {
      q.settle(question);
      if (code !== "E_CONFLICT") return false;
      question.queued = false;
      question.notSent = /already waiting/i.test(message) ? "too many waiting" : "still answering";
      return true;
    },
    settle(question, atIso = new Date().toISOString()) {
      const i = open.indexOf(question);
      if (i < 0) return;
      open.splice(i, 1);
      const next = open[0];
      if (next?.queued) {
        next.queued = false;
        const t = Date.parse(atIso);
        next.at = new Date((Number.isNaN(t) ? Date.now() : t) + 1).toISOString();
      }
    },
    busy: () => open.length > 0,
    reset: () => void open.splice(0),
  };
  return q;
}

/**
 * One poll of the node taken into the side panel's chat. When the node names a chat session that differs from the one this
 * panel last saw (New chat pressed on the Kheira page or in another window), the panel starts empty too and then takes the
 * approvals that still wait. A node that names none (the overlord) never empties the chat.
 */
export function applyChatPoll(
  state: { messages: AssistChatMessage[]; seen: string | null; cut?: string },
  view: { messages?: AssistChatMessage[]; working?: boolean; session_id?: string; steps?: ChatStepLine[] },
  waiting = false,
): { messages: AssistChatMessage[]; changed: boolean; working: boolean; seen: string | null; steps: ChatStepLine[]; cut: string } {
  const sid = typeof view.session_id === "string" && view.session_id ? view.session_id : null;
  const cleared = sid !== null && state.seen !== null && state.seen !== sid && state.messages.length > 0;
  // A chat that starts over hides the mission lines it showed
  const cut = cleared ? newestMissionLine(state.messages, state.cut ?? "") : state.cut ?? "";
  const r = mergeAssistPoll(cleared ? [] : state.messages, view, waiting, cut);
  // The live step lines of the poll (the node sends them only while the agent works)
  return { messages: r.messages, changed: r.changed || cleared, working: r.working, seen: sid ?? state.seen, steps: Array.isArray(view.steps) ? view.steps : [], cut };
}

/** The time of the newest mission line in a chat (or `from`): New chat hides every mission line up to it. */
export function newestMissionLine(messages: readonly AssistChatMessage[], from = ""): string {
  let cut = from;
  for (const m of messages) if (m.mission_line && String(m.at ?? "") > cut) cut = String(m.at);
  return cut;
}

/**
 * Approve / Deny of an approval message, decided through the node's own approval route with the add-on's session token.
 * The first answer wins: when a Kheira page answered first the node refuses (409) and says so.
 */
export async function decideChatApproval(
  opts: { nodeOrigin: string; sessionToken?: string; requestId: string; decision: "approve" | "deny" },
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ state: string; decided_by?: string; decided_at?: string }> {
  const origin = normalizeNodeOrigin(opts.nodeOrigin);
  const res = await fetchImpl(`${origin}/mission/api/assist/approval`, {
    method: "POST",
    headers: authHeaders(opts.sessionToken),
    body: JSON.stringify({ request_id: opts.requestId, decision: opts.decision }),
  });
  const data = (await res.json().catch(() => ({}))) as { state?: string; decided_by?: string; decided_at?: string; error?: { code?: string; message?: string } };
  if (!res.ok) {
    throw new ExtError(data.error?.code ?? "E_INTERNAL", data.error?.message ?? `The answer was not accepted (${res.status})`);
  }
  return {
    state: typeof data.state === "string" && data.state ? data.state : opts.decision === "approve" ? "approved" : "denied",
    ...(typeof data.decided_by === "string" ? { decided_by: data.decided_by } : {}),
    ...(typeof data.decided_at === "string" ? { decided_at: data.decided_at } : {}),
  };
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

/** The reason the owner reads when the node did not do what Watch/Learn asked: plain words, never a code or a status number. */
export function plainLearnFailure(status: number, code: string, message: string): string {
  const m = message.trim();
  if (status === 401 || code === "E_UNAUTHENTICATED") return "The add-on is not signed in to this node any more. Open the add-on's connection and pair it again, then try Watch/Learn.";
  if (code === "E_NOT_FOUND" && /not attached/i.test(m)) return "This tab is not attached to Kheira. Attach it first (the Tabs list above), then try Watch/Learn again.";
  if (m !== "" && !/^Request failed/i.test(m) && !/^(not found|internal error|bad gateway)$/i.test(m)) return m; // the node's own words are already plain
  if (status === 404) return "This node does not have Watch/Learn (it may be an older version). Update the node, then try again.";
  if (status >= 500) return "The node answered with an error instead of starting. Try again in a moment; if it keeps happening, check that the node is running.";
  return "The node did not accept that. Try again in a moment.";
}

const NODE_UNREACHABLE = "I could not reach the node. Check that it is running and that this browser can reach it, then try again.";

async function learnJson<T>(
  url: string,
  init: RequestInit,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<T> {
  let res: Response;
  try {
    res = await fetchImpl(url, init);
  } catch {
    throw new ExtError("E_UNAVAILABLE", NODE_UNREACHABLE);
  }
  const data = (await res.json().catch(() => ({}))) as T & { error?: { code?: string; message?: string } };
  if (!res.ok) {
    const code = data.error?.code ?? "E_INTERNAL";
    throw new ExtError(code, plainLearnFailure(res.status, code, data.error?.message ?? ""));
  }
  return data;
}

/** Tabs whose Watch/Learn start is waiting on the node right now (the request returns only after the owner decides the approval). */
const startsWaiting = new Map<number, number>();
const STATUS_WAIT_MS = 5000;
const STATUS_WAIT_STEP_MS = 150;

/**
 * The node's Watch/Learn status for a tab. The panel looks once, 150 ms after the click, and keeps polling only when that look
 * showed an approval or a session. On a slow node (a tailnet) the start request has not arrived yet at 150 ms, the look is empty,
 * the panel never looks again and the approval card never shows. So while a Watch/Learn start is waiting for this tab, an empty
 * look waits (up to 5 s) for the approval card to appear before it answers.
 */
export async function fetchLearnStatus(
  opts: { nodeOrigin: string; sessionToken?: string; tabId: number },
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<ExtLearnStatus> {
  const origin = normalizeNodeOrigin(opts.nodeOrigin);
  const look = (): Promise<ExtLearnStatus> =>
    learnJson<ExtLearnStatus>(
      `${origin}/mission/api/browser/learn/status?tab_id=${encodeURIComponent(String(opts.tabId))}`,
      { method: "GET", headers: authHeaders(opts.sessionToken) },
      fetchImpl,
    );
  let st = await look();
  const until = Date.now() + STATUS_WAIT_MS;
  while ((startsWaiting.get(opts.tabId) ?? 0) > 0 && st.approvals.length === 0 && !st.rec.recording && !st.api.learning && Date.now() < until) {
    await new Promise((r) => setTimeout(r, STATUS_WAIT_STEP_MS));
    if ((startsWaiting.get(opts.tabId) ?? 0) === 0) break;
    st = await look();
  }
  return st;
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

// Watch/Learn stops after 15 minutes (the node sends cap_ms; this is the fallback)
export const WATCH_LEARN_CAP_MS = 15 * 60 * 1000;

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
  startsWaiting.set(opts.tabId, (startsWaiting.get(opts.tabId) ?? 0) + 1);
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
  } finally {
    const left = (startsWaiting.get(opts.tabId) ?? 1) - 1;
    if (left > 0) startsWaiting.set(opts.tabId, left);
    else startsWaiting.delete(opts.tabId);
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
    const sk = recResult.value.skill as { title?: string } | null | undefined;
    if (sk?.title) msgs.push(`Saved "${sk.title}".`);
    else msgs.push(typeof recResult.value.message === "string" && recResult.value.message ? recResult.value.message : "No steps were recorded, so no skill was saved.");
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
