// R38 rework: which mission a session works on. Mission task turns get a generated session id and their ledger
// tool_call events carry no mission id, but the runtime reports context_usage {mission_id} for every model call of the
// turn (before its tools run), and the node's ONE context meter sees every report. observeMissionSessions() listens
// on that meter, so the Terminal feed can scope a mission's tool calls without touching the runtime.
export interface MeterLike {
  report?: (r: { mission_id?: string; session_id?: string }) => void;
}

const WATCHED = new WeakMap<object, Map<string, string>>();

/** Returns the session -> mission lookup of this meter (installing the listener once per meter). */
export function observeMissionSessions(meter: MeterLike | undefined | null): (sessionId: string) => string | undefined {
  if (!meter || typeof meter.report !== "function") return () => undefined;
  let map = WATCHED.get(meter);
  if (!map) {
    const seen = new Map<string, string>();
    map = seen;
    WATCHED.set(meter, seen);
    const orig = meter.report.bind(meter);
    meter.report = (r) => {
      if (r?.mission_id && r.session_id) {
        seen.delete(r.session_id);
        seen.set(r.session_id, r.mission_id);
        if (seen.size > 2000) seen.delete(seen.keys().next().value as string);
      }
      return orig(r);
    };
  }
  const m = map;
  return (sid) => m.get(sid);
}
