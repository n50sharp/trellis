// Plain-text card renderer (docs/v1.3.0/mission-cards-design.md sections 2.3 and 8.6 "Change from 2.3"; item MC1 slice S1).

import { MODE_RULES } from "../trust/modes.ts";
import type { CardApp, CardGate, MissionCard } from "./types.ts";

export const CARD_REPORT_FENCE = "card-report";
export const CARD_RENDER_LIMIT = 7316;

function formatValue(v: unknown): string {
  return typeof v === "string" ? v : JSON.stringify(v);
}

function formatAppLine(app: CardApp): string {
  const label = app.name ? `${app.name} (${app.app_id})` : app.app_id;
  const target = app.origin ?? app.command ?? "";
  const whereText =
    app.where === "attached_tab"
      ? "attached tab (owner's browser tab)"
      : app.where === "canvas"
        ? "canvas pane"
        : "either attached tab or canvas pane";
  const tabRule = app.owner_tab_rules ? "; owner tab rules: never close it and never leave the app's pages" : "";
  return `- ${label} [${app.source}${target ? `, ${target}` : ""}] at ${whereText}${tabRule}`;
}

function formatGateFields(fields: CardGate["fields"]): string {
  if (!fields) return "";
  if (Array.isArray(fields)) return fields.join(", ");
  return Object.entries(fields)
    .map(([k, v]) => `${k}: ${v}`)
    .join(", ");
}

function formatGateLine(gate: CardGate): string {
  const req = gate.required ? "required" : "optional";
  const details: string[] = [];
  if (gate.expect && gate.expect.length > 0) details.push(`expect: ${gate.expect.join(", ")}`);
  const fieldsText = formatGateFields(gate.fields);
  if (fieldsText) details.push(`fields: ${fieldsText}`);
  const suffix = details.length > 0 ? ` (${details.join("; ")})` : "";
  return `- ${gate.id} [${req}, ${gate.check}]: ${gate.says}${suffix}`;
}

function pushKeyValues(lines: string[], heading: string, record: Record<string, unknown>): void {
  const entries = Object.entries(record);
  if (entries.length === 0) return;
  lines.push(`${heading}: ${entries.map(([k, v]) => `${k}=${formatValue(v)}`).join("; ")}`);
}

function pushStringList(lines: string[], heading: string, items: string[]): void {
  if (items.length === 0) return;
  lines.push(`${heading}:`);
  for (const item of items) lines.push(`- ${item}`);
}

/** Renders a validated MissionCard into the plain-text prompt sent once to the minion agent. */
export function renderCard(card: MissionCard): string {
  const modeLabel = MODE_RULES[card.mode]?.label ?? card.mode;
  const lines: string[] = [
    `Mission ${card.mission_id}${card.mission_name ? ` "${card.mission_name}"` : ""}, card ${card.card_no} of ${card.cards} (${card.card_id}): ${card.title}`,
    `Mode: ${modeLabel} (plan_approved: ${card.plan_approved ? "yes" : "no"})`,
  ];
  if (card.after.length > 0) lines.push(`After cards: ${card.after.join(", ")}`);

  lines.push(`Objective: ${card.objective}`);

  if (card.apps.length > 0) {
    lines.push("Apps:");
    for (const app of card.apps) lines.push(formatAppLine(app));
  }

  if (card.constraints.length > 0) {
    lines.push("Constraints:");
    for (const c of card.constraints) lines.push(`- ${c}`);
  }

  lines.push(`Limits: wall ${card.limits.wall_s}s, idle ${card.limits.idle_s}s, soft_requests ${card.limits.soft_requests}.`);

  const info = card.information;
  if (
    Object.keys(info.inputs).length > 0 ||
    Object.keys(info.from_cards).length > 0 ||
    info.skills_hint.length > 0 ||
    info.learned.length > 0 ||
    info.owner_notes.length > 0
  ) {
    lines.push("Information:");
    pushKeyValues(lines, "Inputs", info.inputs);
    pushKeyValues(lines, "From earlier cards", info.from_cards);
    if (info.skills_hint.length > 0) lines.push(`Skills hint: ${info.skills_hint.join(", ")}`);
    pushStringList(lines, "Learned", info.learned);
    pushStringList(lines, "Owner notes", info.owner_notes);
  }

  lines.push("You are done when:");
  for (const gate of card.gates) lines.push(formatGateLine(gate));

  const returnsEntries = Object.entries(card.returns);
  if (returnsEntries.length > 0) {
    lines.push(`Returns: ${returnsEntries.map(([k, v]) => `${k} (${v})`).join(", ")}`);
  }

  lines.push(
    `Report rule: finish your reply with one fenced code block tagged ${CARD_REPORT_FENCE} (\`\`\`${CARD_REPORT_FENCE} ... \`\`\`) holding one JSON object with fields: ` +
      `"card_id" ("${card.card_id}"), "status" ("done" | "needs_info" | "blocked" | "failed"), "summary" (short plain outcome), ` +
      `"result" (object matching returns), "gates" ([{"id", "met": "yes"|"no"|"unsure", "evidence"}]), ` +
      `plus "reason" (when blocked or failed) or "question" ({"ask", "choices"?} when needs_info).`,
  );

  return lines.join("\n");
}
