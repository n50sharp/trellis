// Checkpoints in the tool path (card T045 step 4; story E04-S05 wiring; spec 005 scenario 5; plan 005 decision 8;
// aux/packages/checkpoints/README.md "Hook for the tool path"). The file mutating tools are decorated so that
// `beforeWrite({turn_id, paths})` runs after path resolution and before the write. The model never sees a
// checkpoint tool, id or message: a failed snapshot blocks the write with a plain write error.
//
// @trellis/checkpoints is not a declared dependency of this package (the lockfile is frozen for this sprint), so it
// is imported by relative path inside the pnpm workspace.

import path from "node:path";
import { Registry, resolveInWorkspace, ToolError, type RunContext, type ToolSpec } from "@trellis/tools";
import { Checkpointer, type AppendCheckpointEventFn } from "../../checkpoints/src/index.ts";

/** Tools that mutate workspace files, with how to find their target paths in the arguments. */
export const FILE_MUTATING_TOOLS: Readonly<Record<string, (args: Record<string, unknown>) => string[]>> = {
  write_file: (a) => (typeof a.path === "string" ? [a.path] : []),
  edit_file: (a) => (typeof a.path === "string" ? [a.path] : []),
  patch: (a) => (Array.isArray(a.paths) ? a.paths.filter((p): p is string => typeof p === "string") : typeof a.path === "string" ? [a.path] : []),
  delete_file: (a) => (typeof a.path === "string" ? [a.path] : []),
};

/** The checkpoint surface the decorator needs (a Checkpointer, or a fake in tests). */
export interface BeforeWriteHook {
  beforeWrite(input: { turn_id: string; paths: readonly string[] }): Promise<unknown>;
}

/** Wraps one file mutating tool so the session's checkpointer snapshots its targets before it writes. */
export function withCheckpoint(spec: ToolSpec, hookFor: (ctx: RunContext) => BeforeWriteHook | undefined): ToolSpec {
  const targets = FILE_MUTATING_TOOLS[spec.name];
  if (!targets) return spec;
  return {
    ...spec,
    async run(args, ctx, signal) {
      const hook = hookFor(ctx);
      const turnId = ctx.turnId;
      if (hook && turnId) {
        const abs: string[] = [];
        for (const p of targets((args ?? {}) as Record<string, unknown>)) {
          const r = resolveInWorkspace(ctx.workspace, p, { home: ctx.home });
          if (r.ok) abs.push(r.path);
        }
        if (abs.length > 0) {
          try {
            await hook.beforeWrite({ turn_id: turnId, paths: abs });
          } catch (e) {
            const code = typeof (e as { code?: unknown })?.code === "string" ? String((e as { code: string }).code) : "E_INTERNAL";
            throw new ToolError(/^E_[A-Z_]+$/.test(code) ? code : "E_INTERNAL", `cannot write ${abs.map((a) => path.basename(a)).join(", ")} safely; nothing was changed`);
          }
        }
      }
      return spec.run(args, ctx, signal);
    },
  };
}

/** A registry with every tool of `base`, the file mutating ones decorated with checkpoints. */
export function checkpointedRegistry(base: Registry, hookFor: (ctx: RunContext) => BeforeWriteHook | undefined): Registry {
  const r = new Registry();
  for (const spec of base.list()) r.register(withCheckpoint(spec, hookFor));
  return r;
}

export interface SessionCheckpointerOptions {
  agentHome: string;
  workspace: string;
  append: AppendCheckpointEventFn;
}

/** One Checkpointer for a session: `<agentHome>/checkpoints`, allowed root = the workspace. */
export function sessionCheckpointer(o: SessionCheckpointerOptions): Checkpointer {
  return new Checkpointer({ agentHome: o.agentHome, allowedRoots: [o.workspace], append: o.append });
}
