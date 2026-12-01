// Shared per-page live feed (D50 + D51).
// One timer per page fetches each subscribed URL at most once per tick, skips hidden tabs and refreshes on
// return, prevents overlapping requests per URL, backs off on slow/failed answers, and shows a slow note.
// Plain ES module, no build step.

import { setSlowNote } from "./loading.mjs";

const feedsByDoc = new WeakMap();

export function createLiveFeed(opts = {}) {
  const doc = opts.doc ?? null;
  let defaultFetch = opts.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  const now = opts.now ?? (() => Date.now());
  const setIntervalFn = opts.setInterval ?? (typeof setInterval === "function" ? setInterval.bind(globalThis) : null);
  const clearIntervalFn = opts.clearInterval ?? (typeof clearInterval === "function" ? clearInterval.bind(globalThis) : null);
  const setTimeoutFn = opts.setTimeout ?? (typeof setTimeout === "function" ? setTimeout.bind(globalThis) : null);
  const clearTimeoutFn = opts.clearTimeout ?? (typeof clearTimeout === "function" ? clearTimeout.bind(globalThis) : null);
  const tickMs = typeof opts.tickMs === "number" && opts.tickMs > 0 ? opts.tickMs : 1000;
  const slowMs = typeof opts.slowMs === "number" && opts.slowMs > 0 ? opts.slowMs : 3000;
  const maxBackoffMs = typeof opts.maxBackoffMs === "number" && opts.maxBackoffMs > 0 ? opts.maxBackoffMs : 30_000;

  const topics = new Map(); // key -> topic state
  let timer = null;
  let destroyed = false;
  let slowShown = false;

  const isHidden = () => doc?.visibilityState === "hidden";

  function syncSlowNote() {
    if (!doc) return;
    const want = !destroyed && !isHidden() && [...topics.values()].some((t) => t.slowWaiting);
    if (want === slowShown) return;
    slowShown = want;
    setSlowNote(doc, want);
  }

  function topicInterval(topic) {
    let min = Infinity;
    for (const sub of topic.subs) {
      const ms = typeof sub.getIntervalMs === "function" ? sub.getIntervalMs() : sub.intervalMs;
      if (typeof ms === "number" && ms > 0 && ms < min) min = ms;
    }
    if (!Number.isFinite(min)) return 0;
    const backed = min * topic.backoff;
    return Math.min(maxBackoffMs, Math.max(min, backed));
  }

  function stopTimer() {
    if (timer !== null && clearIntervalFn) clearIntervalFn(timer);
    timer = null;
  }

  function armTimer() {
    if (destroyed || timer !== null || topics.size === 0 || isHidden() || !setIntervalFn) return;
    timer = setIntervalFn(() => void tick(), tickMs);
    timer?.unref?.();
  }

  async function runTopic(topic) {
    if (destroyed || topic.inFlight || isHidden() || topic.subs.size === 0) return;
    const doFetch = topic.fetch ?? defaultFetch;
    if (!doFetch) return;

    const firstSub = [...topic.subs][0];
    const url = typeof firstSub?.getUrl === "function" ? firstSub.getUrl() : (firstSub?.url ?? topic.key);
    if (!url) return;

    topic.inFlight = true;
    const startedAt = now();
    let slowTimer = null;
    if (setTimeoutFn) {
      slowTimer = setTimeoutFn(() => {
        if (destroyed || !topic.inFlight) return;
        topic.slowWaiting = true;
        syncSlowNote();
      }, slowMs);
      slowTimer?.unref?.();
    }

    try {
      const res = await doFetch(url, { headers: { Accept: "application/json" } });
      if (destroyed) return;
      const elapsed = now() - startedAt;
      if (!res || !res.ok) {
        const err = new Error(`HTTP ${res?.status ?? 0}`);
        err.status = res?.status ?? 0;
        if (res?.status >= 500 || !res) {
          topic.backoff = Math.min(16, topic.backoff * 2);
          topic.slowWaiting = true;
        }
        for (const sub of [...topic.subs]) {
          try { sub.onError?.(err); } catch { /* isolate subscribers */ }
        }
        return;
      }
      const data = await res.json();
      if (destroyed) return;
      topic.lastData = data;
      if (elapsed >= slowMs) {
        topic.backoff = Math.min(16, topic.backoff * 2);
        topic.slowWaiting = true;
      } else {
        topic.backoff = 1;
        topic.slowWaiting = false;
      }
      for (const sub of [...topic.subs]) {
        try { sub.onData?.(data, { url }); } catch { /* isolate subscribers */ }
      }
    } catch (err) {
      if (destroyed) return;
      topic.backoff = Math.min(16, topic.backoff * 2);
      topic.slowWaiting = true;
      for (const sub of [...topic.subs]) {
        try { sub.onError?.(err); } catch { /* isolate subscribers */ }
      }
    } finally {
      if (slowTimer !== null && clearTimeoutFn) clearTimeoutFn(slowTimer);
      topic.inFlight = false;
      topic.lastRunAt = now();
      syncSlowNote();
    }
  }

  async function tick() {
    if (destroyed || isHidden()) return;
    const t = now();
    const due = [];
    for (const topic of topics.values()) {
      if (topic.inFlight || topic.subs.size === 0) continue;
      const iv = topicInterval(topic);
      if (iv > 0 && t >= topic.lastRunAt + iv) due.push(runTopic(topic));
    }
    if (due.length > 0) await Promise.all(due);
  }

  async function refreshNow(key = null) {
    if (destroyed || isHidden()) return;
    if (key !== null && key !== undefined) {
      const topic = topics.get(key);
      if (topic) await runTopic(topic);
      return;
    }
    const all = [];
    for (const topic of topics.values()) {
      if (!topic.inFlight && topic.subs.size > 0) all.push(runTopic(topic));
    }
    if (all.length > 0) await Promise.all(all);
  }

  const onVisibility = () => {
    if (destroyed) return;
    if (isHidden()) {
      stopTimer();
      syncSlowNote();
      return;
    }
    syncSlowNote();
    armTimer();
    void refreshNow();
  };
  doc?.addEventListener?.("visibilitychange", onVisibility);

  function subscribe(sub) {
    if (destroyed) return () => {};
    const key = String(sub.key ?? sub.url ?? "");
    if (!key) return () => {};
    if (!defaultFetch && typeof sub.fetch === "function") defaultFetch = sub.fetch;

    let topic = topics.get(key);
    if (!topic) {
      topic = {
        key,
        fetch: sub.fetch ?? null,
        subs: new Set(),
        inFlight: false,
        backoff: 1,
        slowWaiting: false,
        lastData: undefined,
        lastRunAt: now(),
      };
      topics.set(key, topic);
    }
    const entry = {
      url: sub.url,
      getUrl: sub.getUrl,
      intervalMs: sub.intervalMs ?? 0,
      getIntervalMs: sub.getIntervalMs,
      onData: sub.onData,
      onError: sub.onError,
    };
    topic.subs.add(entry);

    armTimer();
    if (sub.immediate && !isHidden()) void runTopic(topic);

    return () => {
      topic.subs.delete(entry);
      if (topic.subs.size === 0) {
        topics.delete(key);
        syncSlowNote();
        if (topics.size === 0) stopTimer();
      }
    };
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    stopTimer();
    doc?.removeEventListener?.("visibilitychange", onVisibility);
    topics.clear();
    if (doc && slowShown) {
      slowShown = false;
      setSlowNote(doc, false);
    }
    if (doc && feedsByDoc.get(doc) === api) feedsByDoc.delete(doc);
  }

  const api = {
    subscribe,
    refreshNow,
    destroy,
    setFetch: (fn) => { if (typeof fn === "function") defaultFetch = fn; },
    topicCount: () => topics.size,
  };
  return api;
}

/** Return the shared LiveFeed for `doc`, creating it once if needed. */
export function getPageFeed(doc, opts = {}) {
  if (!doc || typeof doc !== "object") return createLiveFeed(opts);
  let feed = feedsByDoc.get(doc);
  if (!feed) {
    feed = createLiveFeed({ ...opts, doc });
    feedsByDoc.set(doc, feed);
  } else if (opts.fetch) {
    feed.setFetch(opts.fetch);
  }
  return feed;
}
