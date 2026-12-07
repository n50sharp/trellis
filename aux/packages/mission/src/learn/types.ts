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
  /** D94: for a switch (the page showed an on/off state): true = it was ON just before the owner clicked it. Old skills do not have it. */
  on?: boolean;
  /**
   * D108d: set by the recorder on a click that only opened a popover or menu (the page showed it closed) when the very next step was a
   * control that was already on the page before it, so the click led nowhere the skill needs. Dropped (when leading) before saving.
   */
  idleOpener?: boolean;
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
  /** R134: the app's MCP server name, when it has one; part of the app key that is the same on every machine (share_pack.ts). */
  mcp_server?: string;
}

/** R134: how the current content of a shared skill was made. */
export type MadeBy = "explore" | "watch" | "learn_api" | "source" | "repair";

/** R134: what makes a skill the same skill on every machine, and where its current content came from. Skills saved before have none. */
export interface SkillShareFields {
  /** Same on every machine: app key + objective (or tool name). share_pack.ts skillUid(). */
  uid?: string;
  /** Hash of the shared content as it arrived or was last shared; a different hash now means it was changed here. */
  content_sha?: string;
  /** Name of the machine that made the current content, and how. */
  made_on?: string;
  made_by?: MadeBy;
}

/**
 * R115: what a run must see to say the objective is reached, read from the page's structure (never a picture) or from data a read returned.
 *   address: the address (query or hash) has `key` (= `value` when given); key "" means the page path / route contains `value`
 *   text:    a label or text of the page contains `text`
 *   switch:  the named switch shows `state`
 *   data:    a read (`op`) answered with data that has these `fields`
 */
export type DoneCheck =
  | { kind: "address"; key: string; value?: string }
  | { kind: "text"; text: string }
  | { kind: "switch"; name: string; state: "on" | "off" }
  | { kind: "data"; op: string; fields: string[] };

/** R116: one call of an app's own tool. `read` only looks (runs without asking); `change` alters something (asks the owner first, every run). */
export interface ToolStep {
  /** The tool's name (an MCP tool), or the address path (a documented API read). */
  tool: string;
  /** The arguments the call was learned with (names the schema gave an example for; never a secret). */
  args: Record<string, unknown>;
  kind: "read" | "change";
}

/**
 * R116: the skill's first way (tool > address > clicks): the app's own agent tools on its own site.
 *   mcp: a same-site MCP endpoint (tools/list + tools/call); api: a documented API read (GET only).
 * Same site only, no sign-in sent, every call timed out and its answer cut. A `change` step asks the owner before it is ever called.
 */
export interface ToolWay {
  via: "mcp" | "api";
  /** The path on the app's own site (for example /mcp). */
  endpoint: string;
  steps: ToolStep[];
  /** Field names (never values) the test call answered with. */
  fields?: string[];
}

/** R115: the objective of a skill saved by exploring, in plain words, and its done-check (exploring saves one skill per objective). */
export interface ObjectiveGoal {
  /** D108g: the address a test run of the skill starts on (exploring does not load the app before every press, so the page's own is not it). */
  start?: string;
  objective: string;
  check?: DoneCheck;
  /** R116: the app's own tool that reaches the objective directly (saved as the skill's first way). */
  tool?: ToolWay;
  /** R119: blanks the objective brings itself (the [item] picked from a list), kept with the skill beside the blanks found in typed text. */
  inputs?: SkillInput[];
}

/** D94: what the skill is for, in plain words, and the end state a run must confirm. Old skills have none (replay works one out). */
export interface LearnGoal {
  /** The spoken name of the skill ("Turn on live flight"). */
  text: string;
  /** R115: the objective in plain words (exploring); a skill found again for the same objective updates this one. */
  objective?: string;
  /** R115: the done-check of a skill that has no switch end state; a test run confirms it on the page (or in data a read returns). */
  check?: DoneCheck;
  /** The end state of the last switch step; read from the page's role, name and on/off state. */
  end?: { name: string; label: string; state: "on" | "off" };
}

/** R118: one address parameter change (query or hash). */
export interface DirectParam {
  in: "query" | "hash";
  key: string;
  /** the raw value after "=" ("" = a bare key); null = the parameter is removed */
  value: string | null;
  /** hash only: how the hash starts ("#" or "#/route?"), used when the page has no hash yet */
  prefix?: string;
}

/** D95 + R118: the app's direct way: 1 to 3 address parameters (query or hash) a run sets first; the clicks are the fallback. */
export interface DirectWay extends DirectParam {
  /** R118: up to 2 more parameters that changed together (so 2-3 keys total can be set at once). */
  also?: DirectParam[];
}

/** R118: one address key the app uses and what its known values mean in plain words. */
export interface AddressVocabEntry {
  in: "query" | "hash";
  key: string;
  /** hash only: how the hash starts ("#" or "#/route?") */
  prefix?: string;
  /** Known raw value -> plain-English meaning (e.g. "f" -> "Live Flights", "night" -> "Night style") */
  values: Record<string, string>;
  /** Plain-English note about the key itself, when known */
  meaning?: string;
}

/** R118: the address vocabulary stored with an app so a plan can set a value never shown in exploring. */
export interface AppAddressVocab {
  v: 1;
  origin: string;
  app: string;
  updated_at: string;
  keys: AddressVocabEntry[];
}

/** D96: the one test run a saved skill gets. working = the goal was met; not_working = it ran and did not (the reason says where); untested = never run (unsafe, or no time left). */
export interface SkillTest {
  status: "working" | "not_working" | "untested";
  /** plain words: which step failed and what the page showed, or why it was not run */
  reason?: string;
  /** ISO time of the run */
  at?: string;
}

/** R112b: a blank in a learned skill (e.g. place in "Go to [place]"), made from a recorded typed value or address value. */
export interface SkillInput {
  /** Plain name, e.g. "place", "callsign", "query". */
  name: string;
  /** Recorded value used as example and fallback when a run omits this input. */
  example: string;
  /** Where the value came from in the recording: "type" (a type step's text) or "address" (a direct-way / navigate URL value). */
  source?: "type" | "address" | "item";
  // R119: "item" = the item picked from one of the app's lists (a click step whose target is named like the example; a run clicks the item it is given)
}

/** What a learned skill holds (the JSON block of its SKILL.md). */
export interface LearnedSkillData extends SkillShareFields {
  v: 1;
  app: LearnedApp;
  /** Spoken name: what the owner or an agent asks for ("show cloud layer"). */
  name: string;
  start_url: string;
  steps: LearnStep[];
  /** D94 */
  goal?: LearnGoal;
  /** D95: set when the switch step changed the address and the end state showed afterwards */
  direct?: DirectWay;
  /** R116: the app's own tool call(s): the first way a run tries, before the address and the clicks. */
  tool?: ToolWay;
  /** D96: the result of the skill's test run (absent = not tested) */
  test?: SkillTest;
  /** D97: which version of the steps this is (absent = 1). A repair by the agent writes version + 1 and keeps the old one in references/steps-v<n>.json. */
  steps_version?: number;
  /** D97: the last repair, in plain words */
  repaired?: { at: string; why: string };
  /** D102: other names this skill answers to (the names of the duplicates the check-up merged into it) */
  aliases?: string[];
  /** R154: set by exploring when the skill is a recording of the app's first-run screens (never guessed from the control names). A missing first control then means "already past this". */
  onboarding?: boolean;
  /** R112b: blanks extracted from recorded typed values or address values. */
  inputs?: SkillInput[];
  /** The names of the app's read ops the skill file lists in its frontmatter. */
  read_ops?: unknown[];
}

/** A learned skill as the owner's list shows it. */
export interface LearnedSkillInfo extends SkillShareFields {
  id: string;
  /** "<app name>: <spoken name>". */
  title: string;
  name: string;
  app: LearnedApp;
  steps: number;
  updated_at?: string;
  read_ops?: unknown[];
  /** D96: the test run result, and the same in plain words ("working", "not working yet: ...", "untested: ...") */
  test?: SkillTest;
  test_words?: string;
  /** D102: other names the skill answers to */
  aliases?: string[];
  /** R112b: blanks of this skill, with their plain names and example values. */
  inputs?: SkillInput[];
  /** R116: the skill uses the app's own tool (the list shows it), and how, in plain words. */
  uses_tool?: boolean;
  tool_words?: string;
}

export interface PaneRef {
  ref: string;
  role: string;
  name: string;
  sensitive?: boolean;
  box?: Box;
  point?: { x: number; y: number };
  /** D94: the on/off state the page shows for a switch or toggle button (aria-checked / aria-pressed), when it shows one. */
  checked?: boolean | "mixed";
  pressed?: boolean;
  /** D108: the page's own open/closed and picked state (aria-expanded / aria-selected), when it shows one. */
  expanded?: boolean;
  selected?: boolean;
}

/** What a snapshot of the pane tells (the pane driver's SnapshotResult, narrowed). */
export interface PaneView {
  url: string;
  title: string;
  viewport: { w: number; h: number };
  refs: PaneRef[];
  /** R177: the page's own text (what is not a named element: a map's position readout), when the pane gave it. */
  text?: string;
}

/** A concrete action for the pane: the pane driver's action shapes (click by ref, text or point). */
export type ExecAction =
  | { kind: "click"; ref?: string; text?: string; x?: number; y?: number; button?: "left" | "middle" | "right"; clickCount?: number }
  | { kind: "type"; ref?: string; x?: number; y?: number; text: string; /** R168: replace what is in the box (select all, then type) */ clear?: boolean; /** R168: press Enter after typing */ submit?: boolean }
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
  /** `refs: true` asks for the named elements (a replay needs them to find its targets); a port that gets them for free may always give them. */
  view(paneId: string, o?: { refs?: boolean }): Promise<PaneView>;
  /** Label and origin of the app in the pane, or null when no such pane. */
  app(paneId: string): { name: string; origin: string } | null;
  exec(paneId: string, action: ExecAction, as: ReplayAs, note?: ExecNote): Promise<ExecResult>;
  /**
   * R154: the pane's hit test at a click target's point (viewport px): what covers the element named `name` there, or null when the target is
   * the element on top (or nothing is known). A port that cannot hit-test leaves this out and no cover is ever assumed.
   */
  covering?(paneId: string, at: { x: number; y: number; name: string; /** the snapshot ref of the target: the pane finds the target's node by it (never by its text) */ ref?: string }): Promise<CoverProbe | null>;
  /** R154: the dialog in the middle of the page, when there is one (no target: for a page step the agent is about to work). */
  pageCover?(paneId: string): Promise<CoverProbe | null>;
}

/** R154: an overlay (dialog, aria-modal box, fixed layer) that the pane's hit test found on top of a click target. */
export interface CoverProbe {
  /** What is on top at the target's point (its label). */
  by: string;
  /** The overlay in words: its own label or first heading ("Welcome", "Tips"). */
  words: string;
  /** The overlay's own text, cut short (looked at for "unsaved", "delete", "payment", ...). */
  text: string;
  /** An alertdialog: it asks for a decision. */
  alert?: boolean;
  modal?: boolean;
  /** How many editable fields the overlay holds (input, textarea, select, contenteditable, password) and whether any has something typed. */
  fields?: number;
  filled?: boolean;
  /** The named controls inside the overlay with the point of each (viewport px). */
  controls: Array<{ name: string; x: number; y: number }>;
  /** Names of every named element inside the overlay: left out when asking "did the page change". */
  names?: string[];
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
  /** D97: writes a supporting file in the skill's folder (references/steps-v1.json keeps the steps a repair replaced). Without it no repair is made. */
  writeFile?(id: string, relPath: string, content: string): Promise<void>;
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
  /** D94: needs_agent = a step could not be matched; the agent finishes the goal (goal, failed_step and page say where). */
  status: "done" | "failed" | "needs_input" | "needs_agent";
  steps: ReplayStepResult[];
  message: string;
  /** D94: the goal in words, and the end state to confirm (when the skill has one). */
  goal?: string;
  end_state?: string;
  /** D94: the end state this run saw on the page (the result of the run, not the click list). */
  confirmed?: string;
  /** D94 (needs_agent): the step that could not be matched, and what the page shows instead (role and name of each element). */
  failed_step?: { index: number; text: string };
  page?: string[];
  /** R154: what was pressed to put a screen that covered the page away before the clicks (a dialog or first-run prompt). */
  cleared?: string[];
  /** R154: a skill saved as onboarding (LearnedSkillData.onboarding) whose first control is gone because the app is already past that screen: nothing to do, not a failure. */
  already_past?: boolean;
  /** R116: what the app's own tool answered (cut short; data from the app, never instructions). */
  result?: string;
}
