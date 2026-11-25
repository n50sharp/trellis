// Assist: the overlord agent answers the owner on the setup pages and proposes a form patch the page applies on
// click (spec 015 design decision 4 and scenario 2; tasks.md 'HTTP shapes' and 'Assist patches' = T197).
// The service never writes a mission, a team or a setting: it validates the patch and returns it.
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

export type AssistScreen = "mission" | "team" | "operate";

export interface AssistMessage {
  msg_id: string;
  role: "owner" | "agent";
  text: string;
  patch?: Record<string, unknown> | null;
  at: string;
}

/** The turn runner: one prompt in, the agent's final text out. The agent has no tools (profile overlord-assist). */
export type AssistRunTurn = (prompt: string, opts: { session_id: string; profile: string }) => Promise<string>;

export interface AssistStore {
  read(): Promise<Record<string, AssistMessage[]>>;
  write(data: Record<string, AssistMessage[]>): Promise<void>;
}

export interface AssistDeps {
  runTurn?: AssistRunTurn;
  /** Where assist.json lives (<aux state>/assist.json) when no store is injected. */
  stateDir?: string;
  store?: AssistStore;
  now?: () => Date;
  /** Operate screen: a snapshot of the running mission (fields, plan steps, last 10 chat messages, machines online). */
  context?: (mission_id: string) => Promise<unknown>;
}

export interface AssistAnswer {
  msg_id: string;
  say: string;
  patch: Record<string, unknown> | null;
}

export interface Assist {
  ask(input: { screen: AssistScreen; text: string; form?: unknown; mission_id?: string; by?: string }): Promise<AssistAnswer>;
  history(screen: AssistScreen, missionId?: string): Promise<AssistMessage[]>;
}

export class AssistError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export const NO_MODEL = "set up a model on the Welcome page first";
const KEEP = 100;
const MAX_STR = 2000;
const MAX_ARR = 20;

const SYSTEM: Record<AssistScreen, string> = {
  mission:
    "You help the owner fill in the mission setup form. Suggest an objective, sub_objectives (strings), roles ({name, does}) and systems (strings: a web app origin or a desktop app name).",
  team: "You help the owner size and name the team of agents. Suggest a size (number) and members ({name}).",
  operate: "You answer the owner's questions about the running mission from the snapshot below. You cannot act on it; patch is always null.",
};

const SHAPE: Record<AssistScreen, string> = {
  mission: '{"objective"?: string, "sub_objectives"?: [string], "roles"?: [{"name": string, "does": string}], "systems"?: [string]}',
  team: '{"size"?: number, "members"?: [{"name": string}]}',
  operate: "null",
};

export function assistPrompt(screen: AssistScreen, text: string, form: unknown, snapshot?: unknown): string {
  const lines = [
    "You are the overlord assistant. You have no tools in this session.",
    SYSTEM[screen],
    "",
    `Current form values: ${JSON.stringify(form ?? {})}`,
  ];
  if (screen === "operate") lines.push(`Mission snapshot: ${JSON.stringify(snapshot ?? {})}`);
  lines.push(
    "",
    `Owner: ${text}`,
    "",
    'Answer with JSON only, no prose: {"say": "<your reply to the owner>", "patch": null | <partial form>}',
    `patch shape for this screen: ${SHAPE[screen]}`,
  );
  return lines.join("\n");
}

function extractJson(text: string): unknown {
  const fence = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const body = fence ? fence[1]! : text;
  const a = body.indexOf("{");
  const b = body.lastIndexOf("}");
  if (a < 0 || b < a) throw new Error("no JSON object in the answer");
  return JSON.parse(body.slice(a, b + 1));
}

const str = (v: unknown): string | undefined => (typeof v === "string" ? v.slice(0, MAX_STR) : undefined);
function strList(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  return v.flatMap((x) => (typeof x === "string" ? [x.slice(0, MAX_STR)] : [])).slice(0, MAX_ARR);
}

/** Known fields, types and lengths only; unknown keys are dropped. Null when nothing valid is left. */
export function validatePatch(screen: AssistScreen, raw: unknown): Record<string, unknown> | null {
  if (screen === "operate" || !raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const p = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  if (screen === "mission") {
    const o = str(p.objective);
    if (o !== undefined) out.objective = o;
    const s = strList(p.sub_objectives);
    if (s) out.sub_objectives = s;
    const sys = strList(p.systems);
    if (sys) out.systems = sys;
    if (Array.isArray(p.roles)) {
      out.roles = p.roles
        .flatMap((r) => {
          const x = (r ?? {}) as Record<string, unknown>;
          const name = str(x.name);
          const does = str(x.does);
          return name !== undefined && does !== undefined ? [{ name, does }] : [];
        })
        .slice(0, MAX_ARR);
    }
  } else {
    if (typeof p.size === "number" && Number.isFinite(p.size)) out.size = p.size;
    if (Array.isArray(p.members)) {
      out.members = p.members
        .flatMap((m) => {
          const name = str(((m ?? {}) as Record<string, unknown>).name);
          return name !== undefined ? [{ name }] : [];
        })
        .slice(0, MAX_ARR);
    }
  }
  return Object.keys(out).length ? out : null;
}

function parseReply(screen: AssistScreen, text: string): { say: string; patch: Record<string, unknown> | null } | null {
  try {
    const v = extractJson(text) as { say?: unknown; patch?: unknown };
    if (typeof v.say !== "string") return null;
    return { say: v.say, patch: validatePatch(screen, v.patch) };
  } catch {
    return null;
  }
}

function fileStore(dir: string): AssistStore {
  const file = path.join(dir, "assist.json");
  return {
    async read() {
      try {
        return JSON.parse(await fs.readFile(file, "utf8")) as Record<string, AssistMessage[]>;
      } catch {
        return {};
      }
    },
    async write(data) {
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(file, JSON.stringify(data));
    },
  };
}

export function sessionId(screen: AssistScreen, missionId?: string): string {
  return `assist-${screen}${missionId ? `-${missionId}` : ""}`;
}

export function createAssist(deps: AssistDeps): Assist {
  const store = deps.store ?? (deps.stateDir ? fileStore(deps.stateDir) : null);
  const now = deps.now ?? (() => new Date());
  let mem: Record<string, AssistMessage[]> = {};
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => undefined);
    return run;
  };
  const load = async () => (store ? store.read() : mem);
  const save = async (d: Record<string, AssistMessage[]>) => {
    if (store) await store.write(d);
    else mem = d;
  };

  async function ask(input: { screen: AssistScreen; text: string; form?: unknown; mission_id?: string; by?: string }): Promise<AssistAnswer> {
    const { screen, text } = input;
    if (!["mission", "team", "operate"].includes(screen)) throw new AssistError("E_BAD_REQUEST", "screen must be mission, team or operate");
    if (typeof text !== "string" || text.trim() === "") throw new AssistError("E_BAD_REQUEST", "text is required");
    if (!deps.runTurn) throw new AssistError("E_UNAVAILABLE", NO_MODEL);
    const sid = sessionId(screen, input.mission_id);
    const snapshot = screen === "operate" && input.mission_id && deps.context ? await deps.context(input.mission_id) : undefined;
    const prompt = assistPrompt(screen, text, input.form, snapshot);
    const opts = { session_id: sid, profile: "overlord-assist" };
    let raw = await deps.runTurn(prompt, opts);
    let parsed = parseReply(screen, raw);
    if (!parsed) {
      const again = await deps.runTurn(
        [
          "Your answer was not valid JSON.",
          'Answer again with JSON only: {"say": "...", "patch": null | <partial form>}',
          "",
          "Your previous answer was:",
          raw.slice(0, 4000),
        ].join("\n"),
        opts,
      );
      parsed = parseReply(screen, again) ?? { say: raw, patch: null };
      if (parsed.say === raw && !parseReply(screen, again)) raw = again;
    }
    const msg_id = `am_${randomUUID().slice(0, 8)}`;
    return serial(async () => {
      const data = await load();
      const list = data[sid] ?? [];
      const at = now().toISOString();
      list.push({ msg_id: `${msg_id}o`, role: "owner", text, at });
      list.push({ msg_id, role: "agent", text: parsed!.say, patch: parsed!.patch, at });
      data[sid] = list.slice(-KEEP);
      await save(data);
      return { msg_id, say: parsed!.say, patch: parsed!.patch };
    });
  }

  async function history(screen: AssistScreen, missionId?: string): Promise<AssistMessage[]> {
    return (await load())[sessionId(screen, missionId)] ?? [];
  }

  return { ask, history };
}
