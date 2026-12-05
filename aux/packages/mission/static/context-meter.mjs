// Card t_f786764d (v0.10.2 A1b): the small "context used / window" line near Agent Chat on the Operation page.
// Reads GET /mission/api/context?mission=<id> -> {used, budget, window, model}; textContent only.

/** 1234 -> "1.2k", 1000000 -> "1M", 200000 -> "200k". */
export function formatTokens(n) {
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0) return "?";
  if (n >= 1_000_000) return `${+(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${+(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}k`;
  return String(Math.round(n));
}

/** "Context used 42k of 655k (window 1M)": used tokens, the working budget (compaction point), the model's window. Empty when the numbers are not there. */
export function meterText(m) {
  if (!m || typeof m.used !== "number" || typeof m.window !== "number" || m.window <= 0) return "";
  const of = typeof m.budget === "number" && m.budget > 0 ? m.budget : m.window;
  return `Context used ${formatTokens(m.used)} of ${formatTokens(of)} (window ${formatTokens(m.window)})`;
}

/** Hover text: the working budget (compaction point) and the model. */
export function meterTitle(m) {
  if (!m || typeof m.budget !== "number") return "";
  return `Compacts at ${formatTokens(m.budget)} (70% of the window)${m.model ? ` · ${m.model}` : ""}`;
}

export function missionFromSearch(search) {
  return new URLSearchParams(search || "").get("mission") || "";
}

/**
 * Mount on an element. opts: {mission, fetch, intervalMs, setInterval, clearInterval}. Returns {refresh, stop}.
 * An unavailable route (error / network) hides the line; it never shows an error.
 */
export function mountContextMeter(el, opts = {}) {
  const doFetch = opts.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  const doc = opts.doc ?? el?.ownerDocument ?? (typeof document !== "undefined" ? document : null);
  const getMission = typeof opts.mission === "function" ? opts.mission : () => opts.mission ?? "";
  const isHidden = () => doc?.visibilityState === "hidden";
  async function refresh() {
    const mission = getMission();
    if (!doFetch) {
      el.hidden = true;
      return null;
    }
    try {
      const res = await doFetch(mission ? `/mission/api/context?mission=${encodeURIComponent(mission)}` : "/mission/api/context", { headers: { Accept: "application/json" } });
      if (!res.ok) throw new Error(`status ${res.status}`);
      const body = await res.json();
      const text = meterText(body);
      if (!text) throw new Error("no numbers");
      el.textContent = text;
      el.title = meterTitle(body);
      el.hidden = false;
      return body;
    } catch {
      el.hidden = true;
      return null;
    }
  }
  const every = opts.intervalMs ?? 30000;
  const tick = () => {
    if (!isHidden()) void refresh();
  };
  const onVisibility = () => {
    if (!isHidden()) void refresh();
  };
  doc?.addEventListener?.("visibilitychange", onVisibility);
  const timer = every > 0 ? (opts.setInterval ?? setInterval)(tick, every) : null;
  if (!isHidden()) void refresh();
  return {
    refresh,
    stop() {
      if (timer !== null) (opts.clearInterval ?? clearInterval)(timer);
      doc?.removeEventListener?.("visibilitychange", onVisibility);
    },
  };
}

if (typeof document !== "undefined" && typeof window !== "undefined") {
  const el = document.getElementById("context-meter");
  if (el && !el.dataset.meterMounted) {
    el.dataset.meterMounted = "1";
    mountContextMeter(el, { mission: () => missionFromSearch(window.location?.search) });
  }
}
