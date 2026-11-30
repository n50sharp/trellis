// Learn by watching (R72, Apprentice mode). Shared types: the steps a recording keeps, and the ports the service uses
// to look at a pane and to run a step. Design: docs/learn-mode.md (docs dir of the harness mission).
// Builds on PRD E16-S07 (app drivers as skills) and E16-S20 (learned ops stored in the app skill).

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** One element the owner acted on, found by role and name first; the point is the fallback. */
export interface LearnTarget {
  /** Accessibility role of the element ("button", "link", "textbox"...); "" when no element was under the point. */
  role: string;
  /** Accessible name / visible text of the element; "" when none. */
  name: string;
  /** Where it was, in CSS px of the viewport, and how big the viewport was (so coordinates scale on replay). */
  point: { x: number; y: number };
  vw: number;
  vh: number;
}

export type LearnStep =
  | { kind: "click"; target: LearnTarget; button?: "left" | "middle" | "right"; clicks?: number }
  | { kind: "select"; target: LearnTarget }
  | { kind: "type"; target?: LearnTarget; text?: string; secret?: boolean; chars: number }
  | { kind: "key"; key: string; modifiers?: string[] }
  | { kind: "scroll"; point: { x: number; y: number }; dx: number; dy: number }
  | { kind: "navigate"; url: string };

export interface LearnedApp {
  /** Name shown to the owner ("Orders console"). */
  name: string;
  /** Origin of the app the steps belong to (scheme://host:port). */
  origin: string;
}

/** What a learned skill holds (the JSON block of its SKILL.md). */
export interface LearnedSkillData {
  v: 1;
  app: LearnedApp;
  /** Spoken name: what the owner or an agent asks for ("show cloud layer"). */
  name: string;
  start_url: string;
  steps: LearnStep[];
}

/** A learned skill as the owner's list shows it. */
export interface LearnedSkillInfo {
  id: string;
  /** "<app name>: <spoken name>". */
  title: string;
  name: string;
  app: LearnedApp;
  steps: number;
  updated_at?: string;
  read_ops?: unknown[];
}

export interface PaneRef {
  ref: string;
  role: string;
  name: string;
  sensitive?: boolean;
  box?: Box;
  point?: { x: number; y: number };
}

/** What a snapshot of the pane tells (the pane driver's SnapshotResult, narrowed). */
export interface PaneView {
  url: string;
  title: string;
  viewport: { w: number; h: number };
  refs: PaneRef[];
}

/** A concrete action for the pane: the pane driver's action shapes (click by ref, text or point). */
export type ExecAction =
  | { kind: "click"; ref?: string; text?: string; x?: number; y?: number; button?: "left" | "middle" | "right"; clickCount?: number }
  | { kind: "type"; ref?: string; x?: number; y?: number; text: string }
  | { kind: "key"; key: string; modifiers?: string[] }
  | { kind: "scroll"; x?: number; y?: number; dx: number; dy: number }
  | { kind: "navigate"; url: string };

export type ExecResult = { ok: true } | { ok: false; error: string; drafted?: boolean };

/** Who runs a replay: the owner's own hand (their take-over input), or an agent (through pane_act, trust mode applies). */
export type ReplayAs = "owner" | "agent";

/** Which learned skill and step an exec belongs to, so the owner's replay can be ledgered (D41). step -1 = the start page. */
export interface ExecNote {
  skill: string;
  title: string;
  step: number;
  steps: number;
}

export interface LearnPanePort {
  /** Fresh look at the pane (the owner's click has not been delivered yet). Throws when the pane is gone. */
  view(paneId: string): Promise<PaneView>;
  /** Label and origin of the app in the pane, or null when no such pane. */
  app(paneId: string): { name: string; origin: string } | null;
  exec(paneId: string, action: ExecAction, as: ReplayAs, note?: ExecNote): Promise<ExecResult>;
}

/** One skill file on disk, as the store port hands it over. */
export interface StoredSkill {
  id: string;
  text: string;
  updated_at?: string;
}

/** The existing skills store (SkillStore in @trellis/skills); wire_learn.ts adapts it. */
export interface LearnStorePort {
  create(id: string, text: string): Promise<void>;
  /** All learned skills (SKILL.md text), active only. */
  list(): Promise<StoredSkill[]>;
  /** Replaces one exact piece of the skill's SKILL.md. */
  patch(id: string, oldText: string, newText: string): Promise<void>;
  /** Removes the skill from the active list (kept in the archive). */
  archive(id: string): Promise<void>;
}

export class LearnError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/** One step of a replay, as reported. */
export interface ReplayStepResult {
  index: number;
  kind: LearnStep["kind"];
  ok: boolean;
  /** How the target was found: "role+name", "name", "text", "coords" (clicks and types), or "" . */
  via: string;
  error?: string;
  note?: string;
}

export interface ReplayResult {
  skill: string;
  title: string;
  status: "done" | "failed" | "needs_input";
  steps: ReplayStepResult[];
  message: string;
}
