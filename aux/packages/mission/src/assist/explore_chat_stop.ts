// v1.0.12 (card t_f0c00ad9): typing a bare "stop" in Agent Chat ends a running exploring session (the overlord's chat, assist.ts, and a
// minion's own page chat, aux-node wire_ui_minion.ts). Before, only /stop (a cancelled turn) and Watch/Learn's Stop reached
// learn/explore_stop.ts stopExploring, and a typed "stop" went to the agent as an ordinary message while the exploring went on.
// Design taken from Hermes gateway/session_controls.py _typed_voice_stop (+ session_busy_controls.py correct): a bare stop phrase typed
// while a mode is on in THAT chat ends the mode and reaches no agent; any other text, or a stop phrase with nothing on, is admitted
// untouched. Here the "mode" is an exploring request this chat started, and the one reply is the exploring session's own last line.
import { isExploring, stopExploring } from "../learn/explore_stop.ts";

/** The words that stop exploring from the chat: runner/run.ts and chat/api.ts BARE_STOP_RE ("stop", "stop it") plus "stop exploring". */
export const EXPLORE_STOP_RE = /^\s*(?:please\s+)?(?:stop|stop it|stop exploring|stop exploring now)\s*(?:please)?\s*[.!]*\s*$/i;
export const isExploreStop = (text: unknown): boolean => typeof text === "string" && EXPLORE_STOP_RE.test(text);

/** The line when the session's own closing line does not come back in time. */
export const STOPPED_EXPLORING = "Stopped exploring. Nothing more was pressed, tested or saved.";

/** One exploring request a chat started. `where`: "here" = the session runs in this process (explore_stop.ts knows it), "there" = on another machine's node. */
export interface ExploreRun {
  /** The machine answered with something other than exploring (or the request moved to another machine): "there" sends the stop on. */
  there(): void;
  /** The request ended: `text` is what it answered (the stopped line when a stop ended it). */
  end(text: string): void;
  /** A chat "stop" ended this run: its answer is already the stop's reply, so the caller posts nothing more. */
  stopped(): boolean;
}

interface Run {
  key: string;
  where: "here" | "there";
  stopped: boolean;
  done: Promise<string>;
  resolve: (text: string) => void;
}

export interface ChatExploreStops {
  /** Called when a chat sends an explore request; `key` is the session id its exploring turns run in (what onExploreStop is keyed by). */
  begin(chat: string, key: string): ExploreRun;
  /** Is a stop typed in this chat going to end something right now? */
  running(chat: string): boolean;
  /**
   * The chat's bare "stop": ends every exploring run of the chat and gives the ONE line to post (the session's own closing line, which
   * the run's caller then does not post), or null when nothing is exploring (the message goes the ordinary way).
   * `forward` sends the stop to the machine of a run that is "there" (its node does the same with its own explore_stop.ts).
   */
  stop(chat: string, o?: { forward?: (key: string) => Promise<string | null | undefined> }): Promise<string | null>;
}

/** `waitMs`: how long the stop waits for the session's own closing line (default 20 s; the session ends at its next step). */
export function createChatExploreStops(o: { waitMs?: number } = {}): ChatExploreStops {
  const chats = new Map<string, Set<Run>>();
  const live = (r: Run): boolean => r.where === "there" || isExploring(r.key);
  return {
    begin(chat, key) {
      let resolve!: (text: string) => void;
      const done = new Promise<string>((r) => (resolve = r));
      const run: Run = { key, where: "here", stopped: false, done, resolve };
      const set = chats.get(chat) ?? new Set<Run>();
      set.add(run);
      chats.set(chat, set);
      return {
        there: () => void (run.where = "there"),
        end(text) {
          run.resolve(text);
          set.delete(run);
          if (set.size === 0 && chats.get(chat) === set) chats.delete(chat);
        },
        stopped: () => run.stopped,
      };
    },
    running: (chat) => [...(chats.get(chat) ?? [])].some(live),
    async stop(chat, opts = {}) {
      const runs = [...(chats.get(chat) ?? [])].filter(live);
      if (runs.length === 0) return null;
      const forwarded: string[] = [];
      for (const r of runs) {
        r.stopped = true;
        if (r.where === "here") stopExploring(r.key);
        else if (opts.forward) {
          const said = await opts.forward(r.key).catch(() => null);
          if (said?.trim()) forwarded.push(said.trim());
        }
      }
      // the session's own closing line ("Stopped exploring <app> as you asked: ..."), once it has ended
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), o.waitMs ?? 20_000);
        timer.unref?.();
      });
      const lines = await Promise.all(runs.map((r) => Promise.race([r.done, late])));
      clearTimeout(timer);
      const said = [...new Set(lines.map((l) => (l ?? "").trim()).filter((l) => l !== ""))];
      if (said.length) return said.join("\n");
      return forwarded[0] ?? STOPPED_EXPLORING;
    },
  };
}

/**
 * A minion node's side of a stop the overlord forwarded (the chat's run is "there"): a bare stop for a session that is exploring on this
 * node ends it; null for anything else (the turn goes on as before).
 */
export function stopExploringTurn(prompt: unknown, session_id: unknown): string | null {
  if (!isExploreStop(prompt) || !isExploring(session_id)) return null;
  stopExploring(session_id);
  return STOPPED_EXPLORING;
}
