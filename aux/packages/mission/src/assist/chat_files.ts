// The chat history on disk (moved out of assist.ts, v1.2.0 N23): one small file per chat session under
// <aux state>/assist-chats/ (Hermes' one-file-per-session layout, session_rescue.py); an old assist.json is moved in once.
import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { atomicWriteJson, renameWithRetry, type AtomicWriteOptions } from "@trellis/aux-sdk";
import type { AssistMessage, AssistStore } from "./assist.ts";

/** The most messages a chat keeps. */
export const KEEP = 100;

// Options for every assist state write (retry pauses, fake fs in tests); empty in production.
export let assistWriteOpts: AtomicWriteOptions = {};
/** Test hook: make the assist state writes use a fake fs / zero retry pauses. Pass {} to put the real ones back. */
export function setAssistWriteOptionsForTest(o: AtomicWriteOptions): void {
  assistWriteOpts = o;
}

// Every chat session is its own file, <aux state>/assist-chats/chat-<id>.json = {"session_id", "messages"}, written whole
// with the shared atomic write (temp + rename, retry on Windows EPERM/EACCES/EBUSY, in-place fallback). Before, one assist.json
// held every chat (409 KB on Ryzen) and was read and rewritten whole twice per turn.
export const ASSIST_CHATS_DIR = "assist-chats";
const LEGACY_HISTORY = "assist.json";

/** The chat file's name: ids keep [a-z0-9_-]; every other character (capitals too: Windows names are case-blind) is %hex of its UTF-8
 * bytes, so two ids never share a file and no id can leave the folder or hit a reserved name ("chat-" prefix). Long ids end in a hash. */
function chatFileName(sid: string): string {
  const safe = sid.replace(/[^a-z0-9_-]/gu, (c) => [...Buffer.from(c, "utf8")].map((b) => `%${b.toString(16).padStart(2, "0")}`).join(""));
  const short = safe.length > 150 ? `${safe.slice(0, 100)}~${createHash("sha256").update(sid).digest("hex").slice(0, 16)}` : safe;
  return `chat-${short}.json`;
}

/** The file that holds one chat session's messages. */
export function assistChatFile(stateDir: string, sid: string): string {
  return path.join(stateDir, ASSIST_CHATS_DIR, chatFileName(sid));
}

function parseChatFile(text: string): { session_id: string; messages: AssistMessage[] } | null {
  const v = JSON.parse(text) as { session_id?: unknown; messages?: unknown } | null;
  if (!v || typeof v.session_id !== "string" || !Array.isArray(v.messages)) return null;
  return { session_id: v.session_id, messages: v.messages as AssistMessage[] };
}

const errCode = (e: unknown): string => String((e as { code?: unknown } | null)?.code ?? "");

async function readChatFile(stateDir: string, sid: string): Promise<AssistMessage[]> {
  const file = assistChatFile(stateDir, sid);
  for (let attempt = 0; ; attempt++) {
    try {
      const v = parseChatFile(await fs.readFile(file, "utf8"));
      return v && v.session_id === sid ? v.messages : [];
    } catch (e) {
      // a missing file is an empty chat; a busy one (Windows: something holds it for a moment) is read once more before giving up
      if (errCode(e) === "ENOENT" || e instanceof SyntaxError || attempt >= 1) return [];
      await new Promise((r) => setTimeout(r, 30));
    }
  }
}

/** Older messages first (an old assist.json), then the chat file's; a message already in the file is never added twice. */
function mergeChat(older: readonly AssistMessage[] | undefined, newer: readonly AssistMessage[]): AssistMessage[] {
  if (!older?.length) return [...newer];
  const have = new Set(newer.map((m) => m?.msg_id));
  return [...older.filter((m) => m && typeof m === "object" && !have.has(m.msg_id)), ...newer].slice(-KEEP);
}

const historyObject = (v: unknown): Record<string, AssistMessage[]> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, AssistMessage[]>) : {});

// One move per state folder at a time (every chat of the process waits for it); a failed move is tried again on the next read.
const legacyMoves = new Map<string, Promise<void>>();

/**
 * An assist.json left by an older version is moved into the chat files, then kept as assist.json.bak (assist.json.<ms>.bak
 * when a .bak is there already). Each chat is merged by message id, so a move cut short and done again never doubles a message,
 * and nothing in the old file is lost (it stays whole in the .bak). Costs one stat per read or write once the file is gone.
 */
export async function moveLegacyAssistHistory(stateDir: string, log: (line: string) => void = (l) => console.error(l)): Promise<void> {
  const key = path.resolve(stateDir);
  const running = legacyMoves.get(key);
  if (running) return running;
  const file = path.join(stateDir, LEGACY_HISTORY);
  // registered before the first await, so two chats reading at once share one move
  const move = (async () => {
    if (!(await fs.stat(file).then(() => true, () => false))) return;
    let text: string;
    try {
      text = await fs.readFile(file, "utf8");
    } catch (e) {
      if (errCode(e) === "ENOENT") return;
      throw e;
    }
    let old: Record<string, AssistMessage[]> = {};
    try {
      old = historyObject(JSON.parse(text));
    } catch {
      /* unreadable: nothing to move, the file is still kept whole as .bak */
    }
    await fs.mkdir(path.join(stateDir, ASSIST_CHATS_DIR), { recursive: true });
    for (const [sid, list] of Object.entries(old)) {
      if (!Array.isArray(list) || !sid) continue;
      const now = await readChatFile(stateDir, sid);
      await atomicWriteJson(assistChatFile(stateDir, sid), { session_id: sid, messages: mergeChat(list, now) }, assistWriteOpts);
    }
    let bak = `${file}.bak`;
    if (await fs.stat(bak).then(() => true, () => false)) bak = `${file}.${Date.now()}.bak`;
    await renameWithRetry(file, bak, assistWriteOpts);
  })()
    .catch((e) => log(`[assist] could not move ${file} into the chat files yet (tried again on the next read): ${(e as Error)?.message ?? e}`))
    .finally(() => legacyMoves.delete(key));
  legacyMoves.set(key, move);
  return move;
}

/**
 * Every chat session's messages, for readers of the whole history (the planner's owner notes). Reads the chat files
 * and an assist.json no one has moved yet (merged the same way); never writes. Sync: the planner's ownerNotes hook is sync.
 */
export function readAssistChatsSync(stateDir: string): Record<string, AssistMessage[]> {
  const out: Record<string, AssistMessage[]> = {};
  let names: string[] = [];
  try {
    names = fsSync.readdirSync(path.join(stateDir, ASSIST_CHATS_DIR));
  } catch {
    /* no chats yet */
  }
  for (const n of names) {
    if (!n.startsWith("chat-") || !n.endsWith(".json")) continue;
    try {
      const v = parseChatFile(fsSync.readFileSync(path.join(stateDir, ASSIST_CHATS_DIR, n), "utf8"));
      if (v) out[v.session_id] = v.messages;
    } catch {
      /* a file being replaced right now: skipped this time */
    }
  }
  let legacy: Record<string, AssistMessage[]> = {};
  try {
    legacy = historyObject(JSON.parse(fsSync.readFileSync(path.join(stateDir, LEGACY_HISTORY), "utf8")));
  } catch {
    /* moved already, or never there */
  }
  for (const [sid, list] of Object.entries(legacy)) if (Array.isArray(list)) out[sid] = mergeChat(list, out[sid] ?? []);
  return out;
}

export function fileStore(dir: string, log?: (line: string) => void): AssistStore {
  return {
    async readChat(sid) {
      await moveLegacyAssistHistory(dir, log);
      return readChatFile(dir, sid);
    },
    async writeChat(sid, messages) {
      await moveLegacyAssistHistory(dir, log);
      await fs.mkdir(path.join(dir, ASSIST_CHATS_DIR), { recursive: true });
      // the whole (small) chat file is replaced: a read that lands mid-write never sees half a file (it would read as an empty
      // chat and the next write would wipe it); the shared write retries the rename on Windows EPERM/EACCES/EBUSY.
      await atomicWriteJson(assistChatFile(dir, sid), { session_id: sid, messages }, assistWriteOpts);
    },
  };
}
