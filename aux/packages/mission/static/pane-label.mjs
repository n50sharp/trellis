// D49 (v0.11.1): Shared pane picker label for both the minion page and the overlord Operation page.
// Format: "<short title> · <who opened it> · <HH:MM>" (omitting missing parts; no long URLs).
// R180 (v1.0.20): "<short title> · <machine> · <owner tab | who opened it> · agent is here · <session> · <HH:MM>", so two tabs of the
// same app on two machines (two "God's Eye View") never read the same (opts.machine, opts.agentKey).
import { paneWho } from "./canvas-slots.mjs";

const MAX_TITLE = 36;
const MAX_MISSION = 28;

function truncate(s, max) {
  const text = String(s || "").trim();
  if (!text) return "";
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** Shortens a raw title or URL to a concise label without long paths or query strings. */
function shortTitle(pane) {
  const raw = String(pane?.title || pane?.app || pane?.origin || pane?.url || pane?.pane_id || "").trim();
  if (!raw) return "";
  if (/^https?:\/\//i.test(raw)) {
    try {
      const u = new URL(raw);
      return truncate(u.host || raw, MAX_TITLE);
    } catch {
      return truncate(raw, MAX_TITLE);
    }
  }
  return truncate(raw, MAX_TITLE);
}

/** Formats an ISO timestamp as HH:MM (local time by default, or UTC when opts.utc is true). */
function formatTime(raw, utc = false) {
  if (!raw || typeof raw !== "string") return "";
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return "";
  const hh = String(utc ? d.getUTCHours() : d.getHours()).padStart(2, "0");
  const mm = String(utc ? d.getUTCMinutes() : d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function openerLabel(pane, opts) {
  if (!pane) return "";
  if (pane.source === "browser_ext") return ""; // R180: paneWho says "owner tab"
  if (pane.source === "owner_open_app" || pane.opened_by === "owner") return "you";
  if (pane.opened_by === "overlord") return "overlord";
  const isMission = pane.source === "mission_task" || pane.opened_by === "mission" || Boolean(pane.mission_id) || Boolean(pane.mission_name);
  if (!isMission) return "";
  const name = pane.mission_name || (pane.mission_id && opts?.missionName?.(pane.mission_id)) || "";
  return name ? truncate(name, MAX_MISSION) : "by mission";
}

export function paneLabel(pane, opts = {}) {
  if (!pane) return "";
  const title = shortTitle(pane);
  const by = openerLabel(pane, opts);
  const machine = truncate(typeof opts.machine === "function" ? opts.machine(pane) : opts.machine, 28);
  const who = paneWho(pane, { agentKey: opts.agentKey || "", opener: by });
  const at = formatTime(pane.opened_at || pane.active_at || "", Boolean(opts?.utc));
  return [title, machine, ...who, at].filter(Boolean).join(" · ");
}
