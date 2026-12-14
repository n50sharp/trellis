/**
 * Pure status-line formatter for assist-panel (K17).
 * Computes one live status line from data the panel already polls.
 */

function toMs(at) {
  if (typeof at === "number" && Number.isFinite(at)) return at;
  if (typeof at === "string" && at) {
    const parsed = Date.parse(at);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

export function formatDuration(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  if (totalSec < 60) return `${totalSec} s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return secs > 0 ? `${mins} min ${secs} s` : `${mins} min`;
}

function repeatedFailure(steps) {
  const results = [];
  for (let i = 0; i < steps.length; i += 1) {
    const s = steps[i];
    if (s?.kind === "result") results.push({ step: s, index: i });
  }
  if (results.length < 3) return null;
  const last = results[results.length - 1];
  if (last.step.ok !== false) return null;
  const sig = String(last.step.text || "").trim();
  if (!sig) return null;

  let count = 0;
  for (let i = results.length - 1; i >= 0; i -= 1) {
    const r = results[i].step;
    if (r.ok !== false || String(r.text || "").trim() !== sig) break;
    count += 1;
  }
  if (count < 3) return null;

  // Prefer the preceding action's text if available so the owner sees plain words.
  let what = "";
  for (let i = last.index - 1; i >= 0; i -= 1) {
    if (steps[i]?.kind === "action" && steps[i]?.text) {
      what = String(steps[i].text).trim();
      break;
    }
  }
  if (!what) what = sig;
  return `Tried ${what} ${count} times, refused each time`;
}

/**
 * @param {object} opts
 * @param {Array<{at?: number|string, kind?: string, text?: string, ok?: boolean}>} [opts.steps]
 * @param {boolean} [opts.working]
 * @param {number|Array} [opts.approvals]
 * @param {boolean} [opts.watching]
 * @param {number} [opts.now]
 * @param {number|string} [opts.startedAt]
 * @returns {string}
 */
export function formatAssistStatus({
  steps = [],
  working = false,
  approvals = 0,
  watching = false,
  now = Date.now(),
  startedAt = null,
} = {}) {
  const pendingCount = Array.isArray(approvals)
    ? approvals.length
    : Number(approvals) || 0;
  if (pendingCount > 0) return "Waiting for your approval";

  if (watching && !working) return "Watching the page";

  if (!working) return "";

  const list = Array.isArray(steps) ? steps : [];
  const repeat = repeatedFailure(list);
  if (repeat) return repeat;

  const last = list.length > 0 ? list[list.length - 1] : null;
  if (last?.kind === "action" && last.text) {
    const atMs = toMs(last.at);
    const dur = atMs !== null ? `, ${formatDuration(now - atMs)}` : "";
    return `Running: ${String(last.text).trim()}${dur}`;
  }

  const refMs = toMs(last?.at) ?? toMs(startedAt);
  const dur = refMs !== null ? `, ${formatDuration(now - refMs)}` : "";
  return `Waiting for the model's reply${dur}`;
}
