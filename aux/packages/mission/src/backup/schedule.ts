// Backup schedule (spec 013). Filled by T185.
export interface BackupSchedule {
  start(): void;
  stop(): void;
  nextRun(): string | null;
}

/** STUB(T185) */
export function createBackupSchedule(_opts: {
  call: (method: string, params?: unknown) => Promise<unknown>;
  schedule: string;
  now: () => Date;
  setTimer: (fn: () => void, ms: number) => unknown;
}): BackupSchedule {
  throw Object.assign(new Error("E_UNAVAILABLE: createBackupSchedule (T185)"), { code: "E_UNAVAILABLE" });
}
