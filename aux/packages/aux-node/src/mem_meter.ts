// v1.2.0 M0b (R206) memory, CPU, event-loop, and core-RPC meter for aux-node.
// Emits one structured 'mem' info log line at startup and once every 5 minutes.

import { performance, type EventLoopUtilization } from "node:perf_hooks";

import { writeLogLine, type LogEntry } from "./node.ts";

export const DEFAULT_MEM_METER_INTERVAL_MS = 5 * 60 * 1000;

const BYTES_PER_MB = 1024 * 1024;
const BYTES_PER_KB = 1024;
const TOP_RPC_LIMIT = 5;

export interface RpcMethodCounter {
  calls: number;
  rxBytes: number;
}

export interface MemMeterClient {
  stats(reset?: boolean): Map<string, RpcMethodCounter>;
}

export interface MemMeterOptions {
  proc?: string;
  intervalMs?: number;
  client?: MemMeterClient | null;
  emit?: (entry: Omit<LogEntry, "ts"> & { ts?: string }) => void;
  now?: () => number;
  setIntervalFn?: (fn: () => void, ms: number) => ReturnType<typeof setInterval>;
  clearIntervalFn?: (handle: ReturnType<typeof setInterval>) => void;
  memoryUsage?: () => NodeJS.MemoryUsage;
  cpuUsage?: (previousValue?: NodeJS.CpuUsage) => NodeJS.CpuUsage;
  eventLoopUtilization?: (
    utilization1?: EventLoopUtilization,
    utilization2?: EventLoopUtilization,
  ) => EventLoopUtilization;
}

export interface MemMeterHandle {
  sampleNow(): void;
  stop(): void;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function toMb(bytes: number): number {
  return round1(bytes / BYTES_PER_MB);
}

function formatRpcTop(stats: Map<string, RpcMethodCounter>): { totalCalls: number; rpcTop: string[] } {
  let totalCalls = 0;
  const entries: Array<[string, RpcMethodCounter]> = [];
  for (const [method, counter] of stats) {
    totalCalls += counter.calls;
    if (counter.calls > 0 || counter.rxBytes > 0) {
      entries.push([method, counter]);
    }
  }
  entries.sort((a, b) => {
    if (b[1].calls !== a[1].calls) return b[1].calls - a[1].calls;
    if (b[1].rxBytes !== a[1].rxBytes) return b[1].rxBytes - a[1].rxBytes;
    return a[0].localeCompare(b[0]);
  });
  const rpcTop = entries
    .slice(0, TOP_RPC_LIMIT)
    .map(([method, counter]) => `${method}:${counter.calls}:${round1(counter.rxBytes / BYTES_PER_KB)}kB`);
  return { totalCalls, rpcTop };
}

/**
 * Starts the periodic memory/CPU/RPC meter, emitting one 'mem' info line immediately and every intervalMs.
 */
export function startMemMeter(opts: MemMeterOptions = {}): MemMeterHandle {
  const proc = opts.proc ?? "aux-node";
  const intervalMs = opts.intervalMs ?? DEFAULT_MEM_METER_INTERVAL_MS;
  const emit = opts.emit ?? writeLogLine;
  const now = opts.now ?? Date.now;
  const setIntervalFn =
    opts.setIntervalFn ??
    ((fn: () => void, ms: number) => {
      const timer = setInterval(fn, ms);
      timer.unref();
      return timer;
    });
  const clearIntervalFn = opts.clearIntervalFn ?? clearInterval;
  const memoryUsage = opts.memoryUsage ?? process.memoryUsage;
  const cpuUsage = opts.cpuUsage ?? process.cpuUsage;
  const eventLoopUtilization = opts.eventLoopUtilization ?? performance.eventLoopUtilization;

  let prevMs = now();
  let prevCpu = cpuUsage();
  let prevElu = eventLoopUtilization();
  let stopped = false;

  const sample = (isStart: boolean): void => {
    const curMs = now();
    const elapsedMs = isStart ? 0 : Math.max(0, curMs - prevMs);
    prevMs = curMs;

    const mem = memoryUsage();
    const cpuDelta = cpuUsage(prevCpu);
    prevCpu = cpuUsage();

    const curElu = eventLoopUtilization();
    const eluDelta = isStart ? { utilization: 0 } : eventLoopUtilization(curElu, prevElu);
    prevElu = curElu;

    const cpuPct = elapsedMs > 0 ? round1(((cpuDelta.user + cpuDelta.system) / (elapsedMs * 1000)) * 100) : 0;
    const elu = round3(eluDelta.utilization ?? 0);

    const rpcMap = opts.client ? opts.client.stats(true) : new Map<string, RpcMethodCounter>();
    const { totalCalls, rpcTop } = formatRpcTop(rpcMap);
    const rpcPerMin = elapsedMs > 0 ? round1(totalCalls / (elapsedMs / 60_000)) : 0;

    emit({
      level: "info",
      msg: "mem",
      proc,
      rss_mb: toMb(mem.rss),
      heap_mb: toMb(mem.heapUsed),
      sys_mb: toMb(mem.heapTotal + mem.external),
      heap_used_mb: toMb(mem.heapUsed),
      heap_total_mb: toMb(mem.heapTotal),
      external_mb: toMb(mem.external),
      array_buffers_mb: toMb(mem.arrayBuffers),
      cpu_pct: cpuPct,
      elu,
      rpc_per_min: rpcPerMin,
      rpc_top: rpcTop,
    });
  };

  sample(true);
  const handle = setIntervalFn(() => {
    if (!stopped) {
      sample(false);
    }
  }, intervalMs);

  return {
    sampleNow(): void {
      if (!stopped) {
        sample(false);
      }
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      clearIntervalFn(handle);
    },
  };
}
