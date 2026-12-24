# `@trellis/checkpoints`

Automatic per-turn file snapshots before the first write, caps, listing, and atomic per-file rollback without touching git (story `E04-S05`, Spec 005 Scenario 5, Plan 005 Decision 8).

## Storage layout

Checkpoints live under `<agentHome>/checkpoints/<cp_id>/` (or an explicit `checkpointsDir`):

```text
<agentHome>/checkpoints/
  cp_01jf9x.../
    manifest.json
    files/
      0000
      0001
```

`manifest.json` schema:

```json
{
  "id": "cp_01...",
  "turn_id": "turn-...",
  "created": "2026-11-21T12:00:00.000Z",
  "files": [
    {
      "path": "/abs/workspace/file.ts",
      "existed": true,
      "mode": 420,
      "size": 128,
      "sha256": "...",
      "stored": "files/0000"
    },
    {
      "path": "/abs/workspace/new-file.ts",
      "existed": false,
      "mode": null,
      "size": 0,
      "sha256": null,
      "stored": null
    }
  ]
}
```

Files larger than `maxFileBytes` (default 5 MiB) are recorded with `"skipped_large": true`, `"stored": null`, and `"sha256": null`, and are left untouched on rollback.

## Model invisibility

`@trellis/checkpoints` exports **no** tool definitions (`ToolSpec`) and produces **no** model-visible output. The model never sees checkpoint IDs, manifests, or listings in tool results or context.

## Hook for the tool path (T045)

In `auxiliary/packages/tools/src/files.ts`, `write_file` and `edit_file` (and any future `patch` tool) resolve their target path via:

```ts
const abs = resolve(ctx, args.path); // calls mustResolve(ctx.workspace, args.path, { home: ctx.home })
```

before calling `atomicWrite(abs, ...)`.

To wire automatic checkpoints in T045 without leaking anything to the model:

1. Construct one `Checkpointer` per agent home / workspace in `agent-runtime`:

```ts
import { Checkpointer } from "@trellis/checkpoints";

const checkpointer = new Checkpointer({
  agentHome,
  allowedRoots: [workspace],
  append: async (ev) => {
    await core.ledgerAppend([
      {
        kind: ev.kind,
        agent_id: agentId,
        session_id: sessionId,
        turn_id: ev.turn_id ?? null,
        sensitivity: ev.sensitivity,
        payload: ev.payload,
      },
    ]);
  },
});
```

2. Call `checkpointer.beforeWrite({ turn_id: ctx.turnId, paths: [abs] })` after path resolution (`mustResolve`) and validation, immediately **before** `atomicWrite` mutates the file (or for a multi-file patch tool, pass all resolved target paths in `paths` before writing any file).

Behavior guarantees of `beforeWrite`:
- Takes at most **one** checkpoint per `turn_id` (on the first write in that turn).
- Later `beforeWrite` calls in the same `turn_id` add only paths not already captured in that turn's checkpoint.
- Idempotent on repeated paths: a second write to the same file in the same turn keeps the pre-first-write snapshot.
- Rejects paths outside `allowedRoots` (including symlinks / dangling symlinks resolving outside `allowedRoots`) with `CheckpointError("E_FORBIDDEN", ...)`.
- Caps: `maxFilesPerCheckpoint` (default `200`), `maxFileBytes` (default `5 * 1024 * 1024`), `maxCheckpoints` (default `50`, oldest-first pruning).
- Appends a `checkpoint` ledger event (`op: "created"`) via `append` when a checkpoint is created.

## `/rollback` and CLI contract (T047)

For `trellis checkpoints list`, `trellis checkpoints rollback <id>`, and the interactive `/rollback [id]` command:

1. **List checkpoints (newest first):**

```ts
import { listCheckpoints } from "@trellis/checkpoints";

const items = await listCheckpoints({
  agentHome,
  allowedRoots: [workspace],
});
// items: CheckpointSummary[] ordered newest first
// [{ id, turn_id, created, fileCount, bytes, files }]
```

- `trellis checkpoints list --json` prints the `CheckpointSummary[]` array.
- `trellis checkpoints list` prints a table of `id`, `created`, `turn_id`, `fileCount`, `bytes`.

2. **Rollback a checkpoint:**

```ts
import { rollbackCheckpoint } from "@trellis/checkpoints";

const result = await rollbackCheckpoint(id, {
  agentHome,
  allowedRoots: [workspace],
  append: appendLedgerEvent,
});
// result: { checkpointId, turnId, restored, deleted, skipped, bytes }
```

- For `/rollback` with no `<id>` argument, pick `items[0]?.id` (latest checkpoint) or return `E_NOT_FOUND` if none exist.
- `rollbackCheckpoint` restores bytes and POSIX file modes (mode restore is a no-op on Windows) atomically per file (`temp + rename`), deletes only files recorded with `existed: false`, leaves `skipped_large` and unrecorded files untouched, never runs `git` or modifies `.git`, and emits a `checkpoint` ledger event with `op: "restored"`.
- Errors use `CheckpointError` with `code` in `"E_FORBIDDEN" | "E_NOT_FOUND" | "E_BAD_REQUEST" | "E_CONFLICT" | "E_INTERNAL"`.
