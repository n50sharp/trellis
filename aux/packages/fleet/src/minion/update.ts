// Minion-side update: drain the intake, apply the signed targets via release.apply, report update_result (spec 013).
// Filled by T176.
export interface IntakeHandle {
  pause(): void;
  resume(): void;
  running(): number;
}

export interface Updater {
  onOffer(offer: unknown): Promise<void>;
  resume(): Promise<void>;
}

/** STUB(T176) */
export function createUpdater(_opts: {
  call: (method: string, params?: unknown) => Promise<unknown>;
  append: (kind: string, payload: unknown) => Promise<unknown>;
  intake: IntakeHandle;
  drainS: number;
  stateFile: string;
  now: () => Date;
}): Updater {
  throw Object.assign(new Error("E_UNAVAILABLE: createUpdater (T176)"), { code: "E_UNAVAILABLE" });
}
