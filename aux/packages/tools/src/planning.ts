// Planning and interaction tools (story E04-S02; card T025 item 3): `todo` [planning] keeps a session todo list
// in memory; `clarify` [interaction] returns a marker result that ends the turn with a question for the user
// (the runtime, card T026, turns it into a user prompt).

import { obj, str, arr, opt, oneOf } from "@earendil-works/pi-schema";
import { ToolError, type TodoItem, type ToolSpec } from "./registry.ts";

const always = () => true as const;
const MARK: Record<TodoItem["status"], string> = { pending: "[ ]", in_progress: "[~]", done: "[x]" };

export function renderTodos(items: readonly TodoItem[]): string {
  if (items.length === 0) return "todo list is empty";
  const done = items.filter((t) => t.status === "done").length;
  return [`${done}/${items.length} done`, ...items.map((t, i) => `${i + 1}. ${MARK[t.status]} ${t.content}`)].join("\n");
}

export const todo: ToolSpec<{ todos?: TodoItem[] }> = {
  name: "todo",
  policy: () => null,
  description:
    "Keep a todo list for this session. Pass todos to replace the whole list (each with content and status pending, in_progress or done); omit it to read the list.",
  schema: obj({
    todos: opt(
      arr(
        obj({
          content: str({ minLength: 1 }),
          status: oneOf(["pending", "in_progress", "done"]),
        }),
        { maxItems: 100 },
      ),
    ),
  }),
  toolset: "planning",
  available: always,
  timeoutMs: 5_000,
  maxResultBytes: 16_000,
  parallelSafe: false,
  replay: "safe",
  async run(args, ctx) {
    if (args.todos) {
      if (args.todos.filter((t) => t.status === "in_progress").length > 1)
        throw new ToolError("E_BAD_REQUEST", "only one item may be in_progress at a time");
      ctx.state.todos = args.todos.map((t) => ({ content: t.content, status: t.status }));
    }
    return { text: renderTodos(ctx.state.todos), details: { todos: ctx.state.todos.map((t) => ({ ...t })) } };
  },
};

/** `details.data.kind` of a clarify result; the runtime ends the turn and asks the user. */
export const CLARIFY_KIND = "clarify";

export interface ClarifyData {
  kind: typeof CLARIFY_KIND;
  question: string;
  options?: string[];
}

export const clarify: ToolSpec<{ question: string; options?: string[] }> = {
  name: "clarify",
  policy: () => null,
  description: "Ask the user a question and end the turn. Use only when you cannot continue without their answer. Options are optional choices.",
  schema: obj({
    question: str({ minLength: 1, maxLength: 2000 }),
    options: opt(arr(str({ minLength: 1, maxLength: 200 }), { maxItems: 10 })),
  }),
  toolset: "interaction",
  available: always,
  timeoutMs: 5_000,
  maxResultBytes: 4_000,
  parallelSafe: false,
  replay: "safe",
  async run(args) {
    const data: ClarifyData = { kind: CLARIFY_KIND, question: args.question, ...(args.options?.length ? { options: args.options } : {}) };
    const opts = data.options ? `\n${data.options.map((o, i) => `${i + 1}. ${o}`).join("\n")}` : "";
    return { text: `question for the user: ${args.question}${opts}\n(waiting for the answer)`, details: data, terminate: true };
  },
};

/** True when a tool result is the clarify marker. */
export function isClarifyResult(r: { details?: unknown }): r is { details: { data: ClarifyData } } {
  const d = (r.details as { data?: { kind?: unknown } } | undefined)?.data;
  return !!d && d.kind === CLARIFY_KIND;
}

export const planningTools: ToolSpec[] = [todo, clarify];
