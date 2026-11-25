// Overlord memory.pull service (spec 011 design decision 4, T140): answers memory.pull with memory.items.

import type { FleetMemoryStore } from "./store.ts";

export const MAX_ITEMS_PER_MESSAGE = 200;

export interface ServeDeps {
  store: FleetMemoryStore;
  fleet: { send: (msg: { kind: string; to: string; payload: unknown }) => Promise<unknown> };
}

export interface PullDelivery {
  from?: string;
  envelope: { sender?: string; payload?: unknown };
}

async function sendItems(deps: ServeDeps, to: string, since: number): Promise<void> {
  const rows = deps.store.since(since, MAX_ITEMS_PER_MESSAGE + 1);
  const more = rows.length > MAX_ITEMS_PER_MESSAGE;
  const items = more ? rows.slice(0, MAX_ITEMS_PER_MESSAGE) : rows;
  const payload: Record<string, unknown> = { version: deps.store.currentVersion(), items };
  if (more) payload.more = true;
  await deps.fleet.send({ kind: "memory.items", to, payload });
}

/** memory.pull {since_version}: sends every item above the version (up to 200, `more` when the rest follows). */
export async function serveMemoryPull(deps: ServeDeps, delivery: PullDelivery): Promise<void> {
  const to = delivery.from || delivery.envelope.sender || "";
  if (!to) return;
  const p = (delivery.envelope.payload ?? {}) as { since_version?: unknown };
  const since = typeof p.since_version === "number" && p.since_version >= 0 ? Math.floor(p.since_version) : 0;
  await sendItems(deps, to, since);
}

/** Unasked push (T149 rollout): the same memory.items message to each node. */
export async function pushToNodes(deps: ServeDeps, nodes: string[], since: number): Promise<void> {
  for (const node of nodes) await sendItems(deps, node, since);
}
