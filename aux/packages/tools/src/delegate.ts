// R24 batch C part 2: delegate_task tool (Hermes tools/delegate_tool.py pattern).
// Starts up to 3 helper sub-agents in parallel (own model, fresh context, subset of tools, goal + context)
// and returns only a short summary per child. Children cannot delegate further (depth 1).

import { arr, obj, opt, str } from "@earendil-works/pi-schema";
import { ToolError, type RunContext, type ToolContext, type ToolSpec } from "./registry.ts";

export const DELEGATE_TOOLSET = "delegate";
export const DELEGATE_MAX_CHILDREN = 3;
export const DELEGATE_MAX_DEPTH = 1;
export const DELEGATE_TIMEOUT_MS = 300_000;

export interface DelegateSubTask {
  goal: string;
  context?: string;
}

export interface DelegateTaskArgs {
  goal?: string;
  context?: string;
  tasks?: DelegateSubTask[];
  toolsets?: string[];
}

export interface DelegateChildResult {
  index: number;
  goal: string;
  status: "ok" | "error" | "cancelled";
  summary: string;
}

export interface DelegateDeps {
  /** Returns the current delegation depth for `ctx` (0 = top-level parent, 1 = child). */
  depthOf?(ctx: ToolContext): number;
  /** Runs 1..3 child tasks in parallel and returns one short summary per task. */
  runChildren(
    tasks: DelegateSubTask[],
    opts: { ctx: RunContext; toolsets?: string[]; signal: AbortSignal },
  ): Promise<DelegateChildResult[]>;
}

const TASK_SCHEMA = obj({
  goal: str({ minLength: 1, description: "Focused goal for this helper sub-agent." }),
  context: opt(str({ description: "Background context and constraints for this sub-agent." })),
});

export function createDelegateTaskTool(deps?: DelegateDeps): ToolSpec<DelegateTaskArgs> {
  return {
    name: "delegate_task",
    description:
      `Delegate 1 to ${DELEGATE_MAX_CHILDREN} focused sub-tasks to helper sub-agents running in parallel. ` +
      "Each helper starts with a fresh context and returns only a short summary. " +
      "Provide either `goal` (and optional `context`) for one helper, or `tasks` (up to 3 items) for parallel helpers. " +
      "Helpers cannot delegate further.",
    schema: obj({
      goal: opt(str({ minLength: 1, description: "Goal for a single helper sub-agent." })),
      context: opt(str({ description: "Optional context for the single helper." })),
      tasks: opt(
        arr(TASK_SCHEMA, {
          minItems: 1,
          maxItems: DELEGATE_MAX_CHILDREN,
          description: `Up to ${DELEGATE_MAX_CHILDREN} parallel sub-tasks.`,
        }),
      ),
      toolsets: opt(arr(str({ minLength: 1 }), { description: "Optional subset of toolsets to grant the helpers." })),
    }),
    toolset: DELEGATE_TOOLSET,
    available: (ctx) => {
      if (!deps?.runChildren) return "delegation runner not configured";
      const depth = deps.depthOf?.(ctx) ?? 0;
      if (depth >= DELEGATE_MAX_DEPTH) return "delegation depth limit reached";
      return true;
    },
    timeoutMs: DELEGATE_TIMEOUT_MS,
    maxResultBytes: 32_000,
    parallelSafe: false,
    replay: "unsafe",
    async run(args, ctx, signal) {
      const depth = deps?.depthOf?.(ctx) ?? 0;
      if (depth >= DELEGATE_MAX_DEPTH) {
        throw new ToolError(
          "E_POLICY_FORBID",
          `delegation depth limit (${DELEGATE_MAX_DEPTH}) reached; child agents cannot delegate further`,
        );
      }
      if (!deps?.runChildren) {
        throw new ToolError("E_UNAVAILABLE", "delegation runner not configured");
      }

      let tasks: DelegateSubTask[];
      if (Array.isArray(args.tasks) && args.tasks.length > 0) {
        if (args.tasks.length > DELEGATE_MAX_CHILDREN) {
          throw new ToolError(
            "E_BAD_REQUEST",
            `at most ${DELEGATE_MAX_CHILDREN} helper sub-agents may run in parallel`,
          );
        }
        tasks = args.tasks.map((t) => ({ goal: t.goal, ...(t.context ? { context: t.context } : {}) }));
      } else if (typeof args.goal === "string" && args.goal.trim().length > 0) {
        tasks = [{ goal: args.goal, ...(args.context ? { context: args.context } : {}) }];
      } else {
        throw new ToolError("E_BAD_REQUEST", "provide either `goal` or `tasks`");
      }

      const results = await deps.runChildren(tasks, {
        ctx,
        ...(args.toolsets ? { toolsets: args.toolsets } : {}),
        signal,
      });

      if (signal.aborted && results.every((r) => r.status === "cancelled")) {
        return {
          text: "E_STOPPED delegation cancelled",
          isError: true,
          details: { cancelled: true, results },
        };
      }

      const lines = results.map(
        (r) => `[child ${r.index + 1} (${r.status})] ${r.summary.trim() || "(no summary)"}`,
      );
      const allFailed = results.length > 0 && results.every((r) => r.status !== "ok");
      return {
        text: lines.join("\n\n"),
        isError: allFailed,
        details: { results },
      };
    },
  };
}

export const delegateTask = createDelegateTaskTool();
export const delegateTools: ToolSpec[] = [delegateTask];
