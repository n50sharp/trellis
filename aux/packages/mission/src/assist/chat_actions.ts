// R198-A1 (card t_0111f6f1; docs/ux/v112/r198-spec.md section 3 card A, section 6 findings 2.4 and 2.5; inventory in
// docs/design/2026-12-11-r198-chat-words.md). Destructive chat words, matched by a FIXED GRAMMAR in code, never by a model:
//   archive, clean up, delete, delete archived, restore mission, restart agents, remove machine.
// A match never acts. It answers a confirm card in the chat it was typed in, naming the exact target and its run count; only a click
// on the card's red button (POST /mission/api/assist/action, api.ts) acts. A typed "yes" is ordinary chat and never decides a card.
// A sentence the grammar half-reads (unknown name, two missions with one name, a running mission) gets one plain line and never acts.
// Stop is not here: it acts at once (api.ts STOP_WORD).
//
// Source: the pending-confirm store is ported from Hermes Agent approval/slash_confirm.py (MIT, Nous Research): one pending confirm
// per chat, a newer one supersedes the older, it is popped BEFORE its action runs so a double click cannot run it twice, and a stale
// one is refused. Changed here: no typed answer resolves it (Hermes' text adapters accept /approve; the owner rule here is a click),
// the action is fixed by the card (not a handler closure), and the limit is the chat approvals' own (APPROVAL_LIMIT_MS, 15 minutes).
// The mission lookup (exact name or id, never a "contains" guess for a destructive act) follows aux-node/src/missions.ts
// handleRerunRequests.
import { APPROVAL_LIMIT_MS } from "./approvals.ts";

export type ChatActionVerb = "archive" | "cleanup" | "delete" | "delete_archived" | "restore" | "restart_agents" | "remove_machine";

/**
 * What the grammar read. `target`: "this" (the mission of the chat it was typed in) or the name as typed. `sure`: the words name what
 * they are about (the word "mission", "archived", "agents", "machine"): such words never go to a model. An unsure one ("delete notes.txt")
 * is ours only when its name is a known mission.
 */
export interface ChatActionWords {
  verb: ChatActionVerb;
  target?: string;
  machine?: string;
  older_than_days?: number;
  sure: boolean;
}

/** Longer than this is a message to the agent, not a command. */
const MAX_WORDS = 8;
/** A question or a negation is never a command: "don't delete changi", "why did it archive?", "should I delete it?". */
const NEVER = /\b(?:don'?t|do\s+not|never|not|no|why|what|how|when|should|whether|if)\b/i;
const POLITE_HEAD = /^(?:(?:hey\s+)?kheira[,:]?\s+)?(?:(?:please|pls|kindly|can\s+you|could\s+you|would\s+you)\s+)*/i;
const POLITE_TAIL = /\s+(?:please|now|for\s+me)$/i;

const VERB: Record<string, "archive" | "delete" | "restore"> = { archive: "archive", delete: "delete", remove: "delete", restore: "restore", unarchive: "restore", "bring back": "restore" };
const DAYS: Record<string, number> = { day: 1, week: 7, month: 30 };

/** The destructive words in a chat message, or undefined when it is anything else. */
export function chatActionOf(text: unknown): ChatActionWords | undefined {
  if (typeof text !== "string") return undefined;
  let t = text.trim().replace(/\s+/g, " ");
  if (!t || t.length > 160 || NEVER.test(t)) return undefined;
  t = t.replace(/[.!?]+$/, "").trim().replace(POLITE_HEAD, "").replace(POLITE_TAIL, "").trim();
  if (!t || t.split(" ").length > MAX_WORDS) return undefined;
  let m: RegExpExecArray | null;
  if (/^(?:delete|remove|clear|empty)\s+(?:all\s+)?(?:of\s+)?(?:the\s+|my\s+)?(?:archived(?:\s+missions?)?|archive)$/i.test(t)) return { verb: "delete_archived", sure: true };
  if (/^(?:clean\s*up|tidy\s*up)\s+(?:all\s+)?(?:the\s+|my\s+)?(?:old\s+)?missions$/i.test(t)) return { verb: "cleanup", sure: true };
  if (/^archive\s+(?:all\s+)?(?:the\s+|my\s+)?(?:old|ended|finished)\s+missions$/i.test(t)) return { verb: "cleanup", sure: true };
  if ((m = /^archive\s+(?:all\s+)?(?:the\s+|my\s+)?missions\s+older\s+than\s+(a|an|one|\d+)\s+(day|week|month)s?$/i.exec(t))) {
    const n = /^\d+$/.test(m[1]!) ? Number(m[1]) : 1;
    return { verb: "cleanup", older_than_days: n * DAYS[m[2]!.toLowerCase()]!, sure: true };
  }
  if ((m = /^restart\s+(?:all\s+)?(?:the\s+)?(?:agents?|aux)(?:\s+on\s+(?:the\s+)?(.+))?$/i.exec(t))) {
    const on = m[1]?.trim();
    return on && !/^(?:this\s+machine|here)$/i.test(on) ? { verb: "restart_agents", machine: on, sure: true } : { verb: "restart_agents", sure: true };
  }
  if ((m = /^(?:remove|delete|forget)\s+(?:the\s+)?machine\s+(.+)$/i.exec(t)) || (m = /^(?:remove|delete)\s+(.+?)\s+from\s+(?:the\s+)?(?:team|fleet)$/i.exec(t))) {
    return { verb: "remove_machine", machine: m[1]!.trim(), sure: true };
  }
  if ((m = /^(archive|delete|remove|restore|unarchive|bring\s+back)\s+(?:this|that|the|the\s+current)\s+mission$/i.exec(t))) return { verb: VERB[norm(m[1]!)]!, target: "this", sure: true };
  if ((m = /^(archive|delete|remove|restore|unarchive|bring\s+back)\s+(?:the\s+)?mission\s+(.+)$/i.exec(t)) || (m = /^(archive|delete|remove|restore|unarchive|bring\s+back)\s+(?:the\s+)?(.+?)\s+mission$/i.exec(t))) {
    return { verb: VERB[norm(m[1]!)]!, target: unquote(m[2]!), sure: true };
  }
  if ((m = /^(archive|delete|restore|unarchive)\s+(?:the\s+)?(.+)$/i.exec(t))) return { verb: VERB[norm(m[1]!)]!, target: unquote(m[2]!), sure: false };
  return undefined;
}

function norm(v: string): string {
  return v.toLowerCase().replace(/\s+/g, " ");
}
function unquote(v: string): string {
  return v.trim().replace(/^["'“‘](.*)["'”’]$/, "$1").trim();
}

/** One mission as the chat sees it. `runs`: how many times it ran; `nodes`: the machines its current run works on. */
export interface ChatActionMission {
  id: string;
  name: string;
  archived?: boolean;
  state?: string;
  runs: number;
  created_at?: string | number;
  nodes?: string[];
}

/** What the words act on. Wired by the node (setChatActionHost); a missing action answers a plain line, never a guess. */
export interface ChatActionHost {
  /** Every mission, archived ones too. */
  missions(): readonly ChatActionMission[] | Promise<readonly ChatActionMission[]>;
  machines?(): ReadonlyArray<{ node: string; name: string }> | Promise<ReadonlyArray<{ node: string; name: string }>>;
  archive?(id: string, by: string): unknown;
  restore?(id: string, by: string): unknown;
  delete?(id: string, by: string): unknown;
  /** Archives every mission that is not running, except `keep` (MissionWebService.cleanupMissions). */
  cleanup?(keep: string[], by: string): unknown;
  deleteArchived?(by: string): unknown;
  /** Restarts the agents (aux) of `node`, or of this machine when undefined (POST /ops/restart {target: "aux"}). */
  restartAgents?(node: string | undefined, by: string): unknown;
  removeMachine?(node: string, by: string): unknown;
}

let registered: ChatActionHost | null = null;
/** The node's host for the chat's destructive words (late-bound like agent_chat_route.ts setSelfTaskContext). null: none. */
export function setChatActionHost(h: ChatActionHost | null): void {
  registered = h;
}

export type ChatActionState = "pending" | "running" | "done" | "kept" | "failed" | "expired" | "replaced";

/** The confirm card a chat message carries (chat-cards.mjs draws it). */
export interface ChatActionCard {
  action_id: string;
  verb: ChatActionVerb;
  target: { kind: "mission" | "missions" | "agents" | "machine"; id?: string; ids?: string[]; name: string };
  runs: number;
  confirm_label: string;
  keep_label: string;
  /** Drawn red: it removes or stops something. Restore is not. */
  danger: boolean;
  state: ChatActionState;
  expires_at: string;
  said?: string;
  decided_by?: string;
  decided_at?: string;
}

export interface ChatActionMessage {
  msg_id: string;
  role: "owner" | "agent";
  text: string;
  at: string;
  confirm?: ChatActionCard;
}

export interface ChatActionDecision {
  action_id: string;
  state: ChatActionState;
  said: string;
  /** The card was already closed: nothing ran now. */
  closed?: boolean;
}

export interface ChatActions {
  /** The owner's words in `chat` (chatKey). Undefined: not destructive words (the chat goes on as before, to the model). */
  handle(input: { text: string; chat: string; by: string }): Promise<{ owner: ChatActionMessage; reply: ChatActionMessage } | undefined>;
  /** The lines of one chat, oldest first (R194: never another chat's). */
  messages(chat: string): ChatActionMessage[];
  /** The red button ("confirm") or Keep. Undefined: no such card. */
  decide(action_id: string, decision: "confirm" | "keep", by: string): Promise<ChatActionDecision | undefined>;
}

/** The chat a line belongs to: its screen and its mission ("" = none: the Overlord chat of that screen). */
export function chatKey(screen: unknown, mission: string | undefined): string {
  return `${typeof screen === "string" ? screen : ""}|${mission ?? ""}`;
}
function missionOfChat(chat: string): string | undefined {
  const at = chat.indexOf("|");
  const m = at < 0 ? "" : chat.slice(at + 1);
  return m || undefined;
}

const KEEP_LINES = 20;
const runsWords = (n: number): string => (n === 1 ? "1 run" : `${n} runs`);
const missionsWords = (n: number): string => (n === 1 ? "1 mission" : `${n} missions`);
function namesWords(names: string[]): string {
  const shown = names.slice(0, 5).join(", ");
  return names.length > 5 ? `${shown} and ${names.length - 5} more` : shown;
}
const NOT_HERE = "I cannot do that from the chat here yet. The menu on the Operation page still does it. Nothing was changed.";
const VERB_WORD: Record<ChatActionVerb, string> = { archive: "archive", cleanup: "archive", delete: "delete", delete_archived: "delete", restore: "restore", restart_agents: "restart the agents on", remove_machine: "remove" };

interface Entry {
  chat: string;
  card: ChatActionCard;
  msg: ChatActionMessage;
  run: (by: string) => Promise<unknown>;
  done: string;
}

export function createChatActions(o: { host?: () => ChatActionHost | null; now?: () => number; newId?: () => string; limitMs?: number } = {}): ChatActions {
  const host = o.host ?? (() => registered);
  const now = o.now ?? Date.now;
  let n = 0;
  const newId = o.newId ?? (() => `ca_${now().toString(36)}${(n++).toString(36)}`);
  const limit = o.limitMs ?? APPROVAL_LIMIT_MS;
  const chats = new Map<string, ChatActionMessage[]>();
  const cards = new Map<string, Entry>();

  const iso = (ms: number): string => new Date(ms).toISOString();
  const push = (chat: string, ...m: ChatActionMessage[]): void => {
    const list = [...(chats.get(chat) ?? []), ...m];
    chats.set(chat, list.slice(-KEEP_LINES));
  };
  const close = (e: Entry, state: ChatActionState, said: string, by?: string): void => {
    e.card.state = state;
    e.card.said = said;
    e.card.decided_at = iso(now());
    if (by) e.card.decided_by = by;
  };
  const expireIfLate = (e: Entry): void => {
    if (e.card.state === "pending" && now() >= Date.parse(e.card.expires_at)) close(e, "expired", "This question ran out of time. Nothing was done.");
  };

  async function reply(words: ChatActionWords, chat: string): Promise<{ text: string; entry?: Pick<Entry, "card" | "run" | "done"> } | undefined> {
    const h = host();
    if (!h) return words.sure ? { text: NOT_HERE } : undefined;
    const missions = [...(await h.missions())];
    const here = missionOfChat(chat);
    const card = (verb: ChatActionVerb, target: ChatActionCard["target"], runs: number, label: string, danger: boolean): ChatActionCard => ({
      action_id: newId(), verb, target, runs, confirm_label: label, keep_label: "Keep", danger, state: "pending", expires_at: iso(now() + limit),
    });

    if (words.verb === "archive" || words.verb === "delete" || words.verb === "restore") {
      const verb = words.verb;
      const act = h[verb];
      let m: ChatActionMission | undefined;
      if (words.target === "this") {
        if (!here) return { text: `Which mission? Say its name, for example: "${verb} Changi". Nothing was changed.` };
        m = missions.find((x) => x.id === here);
        if (!m) return { text: "I could not find this mission any more. Nothing was changed." };
      } else {
        const want = (words.target ?? "").toLowerCase();
        let hits = missions.filter((x) => x.id === words.target || x.name.trim().toLowerCase() === want);
        if (hits.length === 0) return words.sure ? { text: `I found no mission called "${words.target}". Nothing was changed.` } : undefined;
        if (verb === "restore") {
          const archived = hits.filter((x) => x.archived);
          if (archived.length === 0) return { text: `"${hits[0]!.name}" isn't archived, so there is nothing to restore.` };
          hits = archived;
        }
        if (hits.length > 1) return { text: `More than one mission is called "${words.target}". Say it in that mission's own chat: "${verb} this mission". Nothing was changed.` };
        m = hits[0]!;
      }
      if (verb === "archive" && m.archived) return { text: `"${m.name}" is already archived.` };
      if (verb === "restore" && !m.archived) return { text: `"${m.name}" isn't archived, so there is nothing to restore.` };
      if (verb !== "restore" && m.state === "running") return { text: `"${m.name}" is running. Stop it first, then say it again. Nothing was changed.` };
      if (!act) return { text: NOT_HERE };
      const id = m.id;
      const target = { kind: "mission" as const, id, name: m.name };
      if (verb === "delete") {
        return {
          text: m.runs > 0 ? `Delete "${m.name}" and its ${runsWords(m.runs)}? This cannot be undone.` : `Delete "${m.name}" (it never ran)? This cannot be undone.`,
          entry: { card: card("delete", target, m.runs, "Delete", true), run: (by) => Promise.resolve(act.call(h, id, by)), done: `Deleted "${m.name}"${m.runs > 0 ? ` and its ${runsWords(m.runs)}` : ""}.` },
        };
      }
      if (verb === "archive") {
        return {
          text: `Archive "${m.name}" (${runsWords(m.runs)})? It leaves the mission list; you can restore it later.`,
          entry: { card: card("archive", target, m.runs, "Archive", true), run: (by) => Promise.resolve(act.call(h, id, by)), done: `Archived "${m.name}". Say "restore the ${m.name} mission" to bring it back.` },
        };
      }
      return {
        text: `Restore "${m.name}" (${runsWords(m.runs)}) to the mission list?`,
        entry: { card: card("restore", target, m.runs, "Restore", false), run: (by) => Promise.resolve(act.call(h, id, by)), done: `Restored "${m.name}" to the mission list.` },
      };
    }

    if (words.verb === "cleanup") {
      const cut = words.older_than_days !== undefined ? now() - words.older_than_days * 86_400_000 : undefined;
      const born = (x: ChatActionMission): number => (typeof x.created_at === "number" ? x.created_at : Date.parse(String(x.created_at ?? "")));
      const open = missions.filter((x) => !x.archived);
      const gone = open.filter((x) => x.state !== "running" && x.id !== here && (cut === undefined || (Number.isFinite(born(x)) && born(x) < cut)));
      if (gone.length === 0) return { text: "There are no old missions to archive. Nothing was changed." };
      if (!h.cleanup) return { text: NOT_HERE };
      const keep = open.filter((x) => !gone.includes(x)).map((x) => x.id);
      const runs = gone.reduce((s, x) => s + x.runs, 0);
      const names = gone.map((x) => x.name);
      const cleanup = h.cleanup;
      return {
        text: `Archive ${missionsWords(gone.length)} with ${runsWords(runs)}: ${namesWords(names)}? Running missions${here ? " and this one" : ""} stay.`,
        entry: { card: card("cleanup", { kind: "missions", ids: gone.map((x) => x.id), name: names.join(", ") }, runs, "Archive", true), run: (by) => Promise.resolve(cleanup.call(h, keep, by)), done: `Archived ${missionsWords(gone.length)}: ${namesWords(names)}.` },
      };
    }

    if (words.verb === "delete_archived") {
      const gone = missions.filter((x) => x.archived);
      if (gone.length === 0) return { text: "There are no archived missions to delete." };
      if (!h.deleteArchived) return { text: NOT_HERE };
      const runs = gone.reduce((s, x) => s + x.runs, 0);
      const names = gone.map((x) => x.name);
      const del = h.deleteArchived;
      const one = gone.length === 1;
      return {
        text: `Delete the ${one ? "1 archived mission and its" : `${gone.length} archived missions and their`} ${runsWords(runs)}: ${namesWords(names)}? This cannot be undone.`,
        entry: { card: card("delete_archived", { kind: "missions", ids: gone.map((x) => x.id), name: names.join(", ") }, runs, "Delete", true), run: (by) => Promise.resolve(del.call(h, by)), done: `Deleted the ${one ? "archived mission" : `${gone.length} archived missions`}.` },
      };
    }

    // restart_agents and remove_machine name a machine
    const machines = words.machine ? [...((await h.machines?.()) ?? [])] : [];
    const want = words.machine?.toLowerCase();
    const machine = want ? machines.find((x) => x.name.toLowerCase() === want || x.node.toLowerCase() === want) : undefined;
    if (words.verb === "remove_machine") {
      if (!h.removeMachine) return { text: "I cannot remove a machine from the chat: Kheira has no way to remove a joined machine yet. Nothing was changed." };
      if (!machine) return { text: `I know no machine called "${words.machine}". Nothing was changed.` };
      const rm = h.removeMachine;
      return {
        text: `Remove ${machine.name} from the team? Its agent gets no more work.`,
        entry: { card: card("remove_machine", { kind: "machine", id: machine.node, name: machine.name }, 0, "Remove", true), run: (by) => Promise.resolve(rm.call(h, machine.node, by)), done: `Removed ${machine.name} from the team.` },
      };
    }
    if (words.machine && !machine) return { text: `I know no machine called "${words.machine}". Nothing was restarted.` };
    if (!h.restartAgents) return { text: NOT_HERE };
    const running = missions.filter((x) => x.state === "running" && (!machine || (x.nodes ?? []).includes(machine.node))).length;
    const where = machine?.name ?? "this machine";
    const restart = h.restartAgents;
    return {
      text: `Restart the agents on ${where}? ${running === 0 ? "Nothing is running there now." : `${running === 1 ? "1 running mission stops" : `${running} running missions stop`}.`}`,
      entry: { card: card("restart_agents", machine ? { kind: "agents", id: machine.node, name: machine.name } : { kind: "agents", name: where }, running, "Restart", true), run: (by) => Promise.resolve(restart.call(h, machine?.node, by)), done: `Restarting the agents on ${where}. The chat reconnects when they are back.` },
    };
  }

  return {
    async handle({ text, chat }) {
      const words = chatActionOf(text);
      if (!words) return undefined;
      const r = await reply(words, chat);
      if (!r) return undefined;
      const t = now();
      const id = r.entry?.card.action_id ?? newId();
      const owner: ChatActionMessage = { msg_id: `actq-${id}`, role: "owner", text: text.trim(), at: iso(t) };
      const msg: ChatActionMessage = { msg_id: `act-${id}`, role: "agent", text: r.text, at: iso(t + 1), ...(r.entry ? { confirm: r.entry.card } : {}) };
      if (r.entry) {
        // Hermes slash_confirm: a newer confirm in the same chat supersedes the older one
        for (const e of cards.values()) if (e.chat === chat && e.card.state === "pending") close(e, "replaced", "A newer question replaced this one. Nothing was done.");
        cards.set(id, { chat, card: r.entry.card, msg, run: r.entry.run, done: r.entry.done });
      }
      push(chat, owner, msg);
      return { owner, reply: msg };
    },
    messages(chat) {
      const list = chats.get(chat) ?? [];
      for (const m of list) if (m.confirm) { const e = cards.get(m.confirm.action_id); if (e) expireIfLate(e); }
      return list.map((m) => ({ ...m, ...(m.confirm ? { confirm: { ...m.confirm } } : {}) }));
    },
    async decide(action_id, decision, by) {
      const e = cards.get(action_id);
      if (!e) return undefined;
      expireIfLate(e);
      if (e.card.state !== "pending") return { action_id, state: e.card.state, said: e.card.said ?? "This question is closed. Nothing was done.", closed: true };
      if (decision === "keep") {
        close(e, "kept", "Kept. Nothing was changed.", by);
        return { action_id, state: "kept", said: e.card.said! };
      }
      // popped before the action runs (Hermes slash_confirm.resolve): a second click finds it closed and never runs it twice
      e.card.state = "running";
      try {
        await e.run(by);
        close(e, "done", e.done, by);
      } catch (err) {
        const why = String((err as Error)?.message ?? err).replace(/[.\s]+$/, "");
        close(e, "failed", `I could not ${VERB_WORD[e.card.verb]} "${e.card.target.name}": ${why}. Nothing was changed.`, by);
      }
      return { action_id, state: e.card.state, said: e.card.said! };
    },
  };
}
