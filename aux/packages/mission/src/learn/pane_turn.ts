// R151: the test runs of skills on ONE pane go one after another. The pane takes one act at a time (pane.act answers "another pane.act is
// running on this pane" to a second one), and several callers test skills of the same pane: the chat's pass after exploring, the new-skill
// trials, the check-up, the arrival test. Run at the same time, they collided and the collision was stored as "not working yet"; and the
// app's saved state they keep before and put back after a run (site_state.ts) was swapped around each other's run.
// The queue is per process (not per service: the arrival test stages skills in a LearnService of its own), which is where the pane's
// controller is too: the main machine (overlord + n-local in one process) and a minion each queue their own panes.
// A turn can hold a pane and call LearnService.verify inside it (keep -> verify -> putBack is one turn): the code that runs inside a turn
// knows it holds the pane (AsyncLocalStorage), so its own inner turn on that pane runs at once instead of waiting for itself (no deadlock).

import { AsyncLocalStorage } from "node:async_hooks";

const paneTurns = new Map<string, Promise<unknown>>();
const holding = new AsyncLocalStorage<ReadonlySet<string>>();

/** Runs `run` when every turn queued before it on this pane is over; inside a turn of the same pane it runs at once. */
export async function inPaneTurn<T>(paneId: string, run: () => Promise<T>): Promise<T> {
  const held = holding.getStore();
  if (held?.has(paneId)) return run();
  const before = paneTurns.get(paneId) ?? Promise.resolve();
  const mine = before.catch(() => undefined).then(() => holding.run(new Set([...(held ?? []), paneId]), run));
  const tail = mine.catch(() => undefined);
  paneTurns.set(paneId, tail);
  try {
    return await mine;
  } finally {
    if (paneTurns.get(paneId) === tail) paneTurns.delete(paneId);
  }
}

export interface AroundKeeper {
  keep(): Promise<unknown>;
  putBack(): Promise<unknown>;
}

/**
 * One test run with the app's saved state kept before it and put back after it, and the pane's data-call capture held meanwhile: the whole
 * sequence is ONE turn on the pane, so another run's keep / putBack never lands in the middle of this one.
 */
export function aroundOnPane<T>(paneId: string, keeper: AroundKeeper, hold: () => () => void, run: () => Promise<T>): Promise<T> {
  return inPaneTurn(paneId, async () => {
    await keeper.keep();
    const release = hold();
    try {
      return await run();
    } finally {
      release();
      await keeper.putBack().catch(() => false);
    }
  });
}

/**
 * F4 (review): a turn is not held for ever. `run` gets a signal that aborts when `ms` is up; the turn then ends with `onExpiry()` and a later
 * answer of `run` is dropped (it settles nothing, so it cannot overwrite a newer result). `run` stops its own work when it sees the signal.
 */
export function withinBound<T>(ms: number, run: (gone: AbortSignal) => Promise<T>, onExpiry: () => T): Promise<T> {
  const gone = new AbortController();
  return new Promise<T>((resolve, reject) => {
    let over = false;
    const timer = setTimeout(() => {
      over = true;
      gone.abort();
      resolve(onExpiry());
    }, Math.max(1, ms));
    run(gone.signal).then(
      (v) => {
        clearTimeout(timer);
        if (!over) resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        if (!over) reject(e);
      },
    );
  });
}
