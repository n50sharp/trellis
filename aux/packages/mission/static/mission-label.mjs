// Readable mission label helper (Card t_1b49997c).
// Plain ES module, no build step.

const OBJECTIVE_MAX_LEN = 40;

/**
 * Return a short, human-readable label for a mission record.
 * Never returns the raw full mission_id.
 */
export function missionLabel(m) {
  if (!m || typeof m !== "object") return "Mission";

  const name = typeof m.name === "string" ? m.name.trim() : "";
  if (name) return name;

  const raw = String(m.objective || m.text || "").trim();
  if (raw) {
    return raw.length > OBJECTIVE_MAX_LEN ? `${raw.slice(0, OBJECTIVE_MAX_LEN)}…` : raw;
  }

  const id = typeof m.mission_id === "string" ? m.mission_id.trim() : "";
  if (id) return `Mission ${id.slice(-6)}`;

  return "Mission";
}
