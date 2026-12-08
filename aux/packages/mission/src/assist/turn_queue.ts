// R181 (Kheira v1.0.20): the owner's chat messages wait their turn instead of being refused.
// Before, a message that arrived while the agent was still answering the previous one went straight to the agent runtime, which
// refused it ("turn already running for session ...", HTTP 500); the owner's line stayed in the chat with no answer and the next
// answer landed under the wrong question. Now every chat (overlord Agent Chat, the minion page's chat and the add-on's side panel)
// runs its owner messages one at a time, in the order they came (FIFO per chat). Design taken from Hermes' gateway busy-message
// queue (gateway/run_inbound.py _hm_handle_running_session_message, gateway/run_busy.py _queue_or_replace_pending_event): a message
// for a busy session is queued, each queued message gets its own turn in arrival order (never merged or overwritten), the queue is
// capped, and a stop is never queued: it reaches the running turn at once and drops what still waits.

/** The most messages that may wait behind the running one in one chat (Hermes caps its pending queue the same way). */
export const MAX_WAITING = 8;

/** Plain words for a message refused because too many already wait. */
export const QUEUE_FULL_LINE = `${MAX_WAITING} messages are already waiting for an answer in this chat. Wait for those answers, then send this again.`;

/** Plain words for a message that could not reach the agent because it was still answering (a leftover runtime conflict). */
export const STILL_ANSWERING_LINE = "I am still answering your last message. Wait for that answer, then send this again.";

/** A waiting message dropped by a stop: it never reached the agent. */
export class ChatDropped extends Error {
  readonly code = "E_CANCELLED";
  constructor() {
    super("dropped: the owner said stop before this message's turn");
  }
}

export class ChatQueueFull extends Error {
  readonly code = "E_CONFLICT";
  constructor() {
    super(QUEUE_FULL_LINE);
  }
}

export interface ChatQueue {
  /**
   * Runs `fn` after every earlier message of chat `key` was answered (one at a time, arrival order). `onWait` is called at once,
   * before `run` returns its promise, when the message has to wait; `onStart` when its turn starts (at once when nothing runs).
   * Rejects with ChatQueueFull (nothing waits then) or ChatDropped (a stop dropped it before its turn).
   */
  run<T>(key: string, fn: () => Promise<T>, hooks?: { onWait?: () => void; onStart?: () => void }): Promise<T>;
  /** True while a message of `key` is being answered (or waits). */
  busy(key: string): boolean;
  /** How many messages of `key` wait behind the running one. */
  waiting(key: string): number;
  /** A stop: every waiting message of `key` is dropped (rejects ChatDropped); the running one is not touched here. Returns how many. */
  drop(key: string): number;
}

interface Waiter {
  go: () => void;
  fail: (e: Error) => void;
}

export function createChatQueue(opts: { max?: number } = {}): ChatQueue {
  const max = opts.max ?? MAX_WAITING;
  const chats = new Map<string, { running: boolean; waiters: Waiter[] }>();
  const next = (key: string): void => {
    const c = chats.get(key);
    if (!c) return;
    const w = c.waiters.shift();
    if (w) w.go();
    else chats.delete(key);
  };
  return {
    async run(key, fn, hooks) {
      let c = chats.get(key);
      if (!c) chats.set(key, (c = { running: false, waiters: [] }));
      if (c.running) {
        if (c.waiters.length >= max) throw new ChatQueueFull();
        const turn = new Promise<void>((go, fail) => c!.waiters.push({ go, fail }));
        hooks?.onWait?.();
        await turn; // a ChatDropped rejection ends here: the message never ran
      } else {
        c.running = true;
      }
      try {
        hooks?.onStart?.();
        return await fn();
      } finally {
        next(key);
      }
    },
    busy: (key) => chats.get(key)?.running === true,
    waiting: (key) => chats.get(key)?.waiters.length ?? 0,
    drop(key) {
      const c = chats.get(key);
      if (!c) return 0;
      const dropped = c.waiters.splice(0);
      for (const w of dropped) w.fail(new ChatDropped());
      return dropped.length;
    },
  };
}

/** The answer of a message that waited while New chat was pressed: it belongs to the old chat and was not sent. */
export const NOT_SENT_NEW_CHAT = "New chat was started, so this message was not sent.";

/** The answer of a waiting message a stop dropped. */
export const NOT_SENT_STOPPED = "Not sent: you said stop before this message's turn.";

/** One plain line for the stop reply when waiting messages were dropped ("" when none). */
export function droppedLine(n: number): string {
  return n > 0 ? ` ${n} waiting message${n === 1 ? " was" : "s were"} not sent.` : "";
}
