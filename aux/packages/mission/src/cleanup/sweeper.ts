// R111 (Kheira v1.0.4): runs the automatic clearing of dead references on start and every 10 minutes (cheap: it only reads
// the node's own lists). Never closes a live app (R68).

import type { ClearedItem } from "./types.ts";

export const SWEEP_EVERY_MS = 10 * 60_000;

export interface LeftoversSweeperOptions {
  sweep: () => Promise<ClearedItem[]>;
  intervalMs?: number;
  onError?: (err: unknown) => void;
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (t: unknown) => void;
}

export interface LeftoversSweeper {
  /** Resolves when the sweep on start is done. */
  firstRun: Promise<void>;
  /** Resolves when the most recent sweep is done. */
  lastRun(): Promise<void>;
  stop(): void;
}

export function startLeftoversSweeper(opts: LeftoversSweeperOptions): LeftoversSweeper {
  let running: Promise<void> = Promise.resolve();
  const run = (): Promise<void> => {
    running = running.then(async () => {
      try {
        await opts.sweep();
      } catch (err) {
        opts.onError?.(err);
      }
    });
    return running;
  };
  const set = opts.setInterval ?? ((fn, ms) => {
    const t = setInterval(fn, ms);
    (t as { unref?: () => void }).unref?.();
    return t;
  });
  const clear = opts.clearInterval ?? ((t) => clearInterval(t as ReturnType<typeof setInterval>));
  const firstRun = run();
  const timer = set(() => void run(), opts.intervalMs ?? SWEEP_EVERY_MS);
  return { firstRun, lastRun: () => running, stop: () => clear(timer) };
}
