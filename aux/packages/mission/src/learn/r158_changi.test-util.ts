// R158 test fixtures: the Changi runs of 7 Dec on "God's Eye View" (http://127.0.0.1:42003), the step words, ways and page lines as the
// runs had them. Shared by the r158_* tests of @trellis/mission and aux-node/src/missions_r158_planner.test.ts. Not a test file itself.
import type { StepTry } from "./plan_journal.ts";

export const APP = "http://127.0.0.1:42003";
export const APP_NAME = "God's Eye View";
/** The planner skill folder of APP under the planner dir (plan_journal.ts folderName). */
export const APP_FOLDER = "plan-127-0-0-1-42003";

/** Run 1 step 1: the app's own command, confirmed. */
export const SHOW_INPUTS: Record<string, string> = { "area.place": "Singapore Changi Airport", "area.lat": "1.35", "area.lon": "103.99", "area.radius_km": "30" };
export const SHOW_CMD = { kind: "command" as const, name: "Show in gods eye view", inputs: { ...SHOW_INPUTS } };
export const SHOW_HINT = { skill: "command:Show in gods eye view", inputs: { ...SHOW_INPUTS } };
export const RUN1_STEP1 = {
  instruction: "Open the God's Eye View map on Singapore Changi Airport so the airport and its runways are in view.",
  goal: "Singapore Changi Airport and its runways are in view on the map",
  done_when: "The map view is centred on Singapore Changi Airport with its runways in view",
};

/** Run 1 step 3: Live Flights, refused while the app showed FALLBACK and a live count. */
export const LIVE = {
  instruction: "Turn the live flights layer on over the map view.",
  goal: "Live flights show over the map view",
  done_when: "The Live Flights layer is switched ON in the data layers panel and an aircraft count is shown.",
};
export const LIVE_PAGE_76 = ['switch "Live Flights: FALLBACK"', 'text "76 aircraft"'];
export const LIVE_PAGE_69 = ['switch "Live Flights: FALLBACK"', 'text "69 aircraft"'];

/** Run 3 step 3: the agent typed into the search box; refused three times. */
export const SEARCH = {
  instruction: "Submit that search so the map flies to Singapore Changi Airport. No tested skill yet.",
  goal: "the map flies to Singapore Changi Airport",
  done_when: "The search result or location readout names Singapore Changi Airport and the airport area sits inside the view",
};
export const SEARCH_PAGE = ['text "1.35N 103.99E"', 'text "Serangoon, Singapore"'];
export const SEARCH_FULL_PAGE = [
  'page "God\'s Eye View"',
  'address "http://127.0.0.1:42003/#lat=1.35&lon=103.99"',
  'textbox "Search places"',
  'text "1.35N 103.99E"',
  'text "Serangoon, Singapore"',
  'button "DATA LIBRARY"',
];
export const SEARCH_SAID = "I typed Singapore Changi Airport into the search box and the map moved there, but the app never writes the airport's name anywhere. Step done: yes";

type Need = Pick<StepTry, "mission_id" | "step" | "outcome" | "instruction" | "goal" | "done_when">;

export function stepTry(p: Need & Partial<StepTry>): StepTry {
  return {
    task_id: `${p.mission_id}-t1`,
    run_id: `${p.mission_id}-r1`,
    app: APP,
    app_name: APP_NAME,
    way: { kind: "agent" },
    used: "agent",
    tried: ["agent"],
    evidence: "",
    at: "2026-12-07T01:00:00.000Z",
    ...p,
  };
}

export const run1Step1 = (mission_id = "m-run1"): StepTry =>
  stepTry({ mission_id, step: 1, outcome: "confirmed", ...RUN1_STEP1, way: { ...SHOW_CMD, inputs: { ...SHOW_INPUTS } }, used: "direct", tried: ["direct"], evidence: "the app answered: the view is on Singapore Changi Airport" });

export const run1Step3Refused = (mission_id = "m-run1"): StepTry =>
  stepTry({ mission_id, step: 3, outcome: "refused", ...LIVE, evidence: "the page does not show the Live Flights layer ON", page: [...LIVE_PAGE_76] });

export const run1Step3Skipped = (mission_id = "m-run1"): StepTry =>
  stepTry({ mission_id, step: 3, outcome: "skipped", ...LIVE, evidence: "the page does not show the Live Flights layer ON", page: [...LIVE_PAGE_69], at: "2026-12-07T01:05:00.000Z" });

export const run3Step3Refused = (seq: number, mission_id = "m-run3"): StepTry =>
  stepTry({ mission_id, step: 3, seq, outcome: "refused", ...SEARCH, evidence: "the page does not name Changi Airport", page: [...SEARCH_PAGE], said: SEARCH_SAID, at: `2026-12-07T03:0${seq}:00.000Z` });
