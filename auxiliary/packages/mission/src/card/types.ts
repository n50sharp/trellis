// Mission card and card report contract (docs/v1.3.0/mission-cards-design.md sections 2.2, 2.3, 2.4, and 8.6 "Change from 2.3"; item MC1 slice S1;
// v1.3.2 cz1: the report's `evidence` lines, docs/v1.3.2/cz0-task-level-card.md option B).

import type { Mode } from "../trust/modes.ts";

export type AppWhere = "attached_tab" | "canvas" | "either";
export const APP_WHERES: readonly AppWhere[] = ["attached_tab", "canvas", "either"];

export interface CardApp {
  app_id: string;
  source: "web" | "desktop";
  origin?: string;
  command?: string;
  name?: string;
  where: AppWhere;
  owner_tab_rules: boolean;
}

export interface CardLimits {
  wall_s: number;
  idle_s: number;
  soft_requests: number;
}

export const DEFAULT_CARD_LIMITS: Readonly<CardLimits> = {
  wall_s: 600,
  idle_s: 150,
  soft_requests: 30,
};

export interface CardInformation {
  inputs: Record<string, unknown>;
  from_cards: Record<string, unknown>;
  skills_hint: string[];
  learned: string[];
  owner_notes: string[];
}

export type GateCheck = "page" | "answer" | "page_matches_answer" | "owner" | "judge";
export const GATE_CHECKS: readonly GateCheck[] = ["page", "answer", "page_matches_answer", "owner", "judge"];

export interface CardGate {
  id: string;
  says: string;
  check: GateCheck;
  expect?: string[];
  fields?: Record<string, string> | string[];
  required: boolean;
}

export interface CardWatch {
  what: string;
  every_s: number;
  for_min: number;
  target_from?: string;
}

export interface MissionCard {
  card_version: 1;
  card_id: string;
  mission_id: string;
  mission_name: string;
  card_no: number;
  cards: number;
  title: string;
  objective: string;
  apps: CardApp[];
  constraints: string[];
  limits: CardLimits;
  information: CardInformation;
  gates: CardGate[];
  returns: Record<string, string>;
  watch: CardWatch | null;
  mode: Mode;
  plan_approved: boolean;
  after: number[];
}

export type CardStatus = "done" | "needs_info" | "blocked" | "failed" | "stopped";
export const CARD_STATUSES: readonly CardStatus[] = ["done", "needs_info", "blocked", "failed", "stopped"];

export type GateMet = "yes" | "no" | "unsure";
export const GATE_METS: readonly GateMet[] = ["yes", "no", "unsure"];

export interface CardReportGate {
  id: string;
  met: GateMet;
  by: "runner" | "agent";
  evidence: string;
  claimed?: GateMet;
}

export interface CardQuestion {
  ask: string;
  choices?: string[];
}

export interface CardUsed {
  skills?: string[];
  apps?: string[];
}

export interface CardStats {
  model_requests?: number;
  tool_calls?: number;
  secs?: number;
  guard_cuts?: number;
}

export interface CardReport {
  card_id: string;
  status: CardStatus;
  summary: string;
  result: Record<string, unknown>;
  gates: CardReportGate[];
  /** The page lines the agent quoted to show its result, copied exactly (v1.3.2 cz0 B). Absent in an old report: an old parser ignores it. */
  evidence?: string[];
  question?: CardQuestion;
  reason?: string;
  used?: CardUsed;
  stats?: CardStats;
}
