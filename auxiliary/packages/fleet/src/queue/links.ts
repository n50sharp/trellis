// Parent-child links and parent gating for the A9 work queue (E31-S01).
// Specification references:
// - docs/spec/05-design.md section 3.5 (task_links: parent/child)
// - docs/spec/03-architecture.md A9 (parent gating)
// Rule: a child is `todo` until every parent is `done`, then `ready`. A task with no parents starts `ready`.
// Links are written only when the child is created and every parent must already exist, so there are no cycles.

import type { TaskStore, TaskState } from "./store.ts";

/** Why a parent list is unusable, or null when every parent exists and none repeats. */
export function checkParents(store: TaskStore, parents: readonly string[], childId?: string): string | null {
  const seen = new Set<string>();
  for (const p of parents) {
    if (typeof p !== "string" || p === "") return "parent ids must be non-empty strings";
    if (p === childId) return "a task cannot be its own parent";
    if (seen.has(p)) return `parent ${p} listed twice`;
    seen.add(p);
    if (!store.get(p)) return `parent ${p} not found`;
  }
  return null;
}

/** True when every parent is `done` (vacuously true with no parents). */
export function parentsDone(store: TaskStore, parents: readonly string[]): boolean {
  return parents.every((p) => store.get(p)?.state === "done");
}

/** The gated entry state of a task: `ready` when every parent is done, else `todo`. */
export function gatedState(store: TaskStore, parents: readonly string[]): Extract<TaskState, "todo" | "ready"> {
  return parentsDone(store, parents) ? "ready" : "todo";
}

/** Link a new child to its parents. */
export function linkParents(store: TaskStore, childId: string, parents: readonly string[]): void {
  for (const p of parents) store.insertLink(p, childId);
}

/**
 * After `parentId` reached `done`: move each `todo` child whose parents are now all done to `ready`.
 * Returns the promoted child ids in a stable order.
 */
export function promoteChildren(store: TaskStore, parentId: string, at: string): string[] {
  const promoted: string[] = [];
  for (const child of store.children(parentId)) {
    const t = store.get(child);
    if (t?.state !== "todo") continue;
    if (!parentsDone(store, store.parents(child))) continue;
    store.setState(child, "ready", at);
    promoted.push(child);
  }
  return promoted;
}
