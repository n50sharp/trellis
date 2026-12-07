// R179 (Changi run on Ryzen v1.0.18, 8 Dec 06:56, mission m-01M99BJF6N6YAW0K079TM9BJ2J, docs/e2e-ryzen/2026-12-08/M1-chat-v118-run1.txt):
// step 4 "Watch the live map, pick any one aircraft that is leaving Changi, select it so its details are shown, and post in the chat its
// callsign and whatever airline and destination the app gives for it" was refused three times (6:08, 7:14, 7:49) with "The page shows: button
// \"Clear selected data layers\"; button \"Open AI chat\"" while the app's own details card named SIA934 (Ryzen node.db, the agent's
// pane_snapshot at 07:02:32 and 07:04:25 local). Cause: the step check's page read (LearnService.look) kept only named controls and position
// readouts; the card is plain page text ("## SIA934", "Singapore Airlines · Airliner", "SIN", "DPS"), so it never reached the check.
// Real LearnService.look and the real step check; the pane's page text is the one the run's pane_snapshot returned.
import assert from "node:assert/strict";
import { test } from "node:test";
import { LearnService } from "../learn/index.ts";
import { MemStore } from "../learn/fixture.test-util.ts";
import type { LearnPanePort, PaneView } from "../learn/types.ts";
import { evidencePage, lenientVerdict, namedThings, pickShown, pickWords } from "./step_check.ts";
import { panelLines } from "./positions.ts";

const APP = "http://127.0.0.1:42003";
const STEP4 = {
  instruction:
    "Watch the live map, pick any one aircraft that is leaving Changi, select it so its details are shown, and post in the chat its callsign and whatever airline and destination the app gives for it.",
  goal: "Watch the live map, pick any one aircraft that is leaving Changi, select it so its details are shown, and post in the chat its callsign and whatever airline and destination the app gives for it.",
  done_when: "One departing aircraft is selected and its details are on screen, and the chat names it.",
};
/** The agent's answers (planner journal, step 4 seq 1 and 3), with the "Step done: yes" each ended with. */
const SAID_608 =
  "overlord: Aircraft selected on the map — it's flight SIA934, and the app's own details card says Singapore Airlines, flying from Singapore (SIN) to Denpasar-Bali (DPS). The card on screen right now (live feed, refreshed about 12 seconds ago): airliner, cruising level 12,000 ft, 375 kt, heading 172°, 47 km flown of the 1,372‑km route.\n\nStep done: yes";
const SAID_749 =
  "overlord: Same aircraft still selected and its details are on screen, now further along — flight SIA934, Singapore Airlines, Singapore (SIN) to Denpasar-Bali (DPS).\n\nFresh read just now: 15,400 ft (climbed 4,600 ft in the last two minutes), 65 km of the 1,671‑km route flown, about 2 h 16 min to go, position roughly 0.95°N 104.4°E, data updated 14 seconds ago.\n\nStep done: yes";
/** 4:45: the agent's own words that it could not show the details (R175: never confirmed). */
const SAID_445 =
  "overlord: I picked one aircraft leaving Changi — callsign SIA934 — but I could not get the app to show its details panel, so the selection part isn't confirmed; and the app gives no airline and no destination for it.\n\nStep done: no";

/** The page text of the pane at 07:02:32 local (pane_snapshot after typing SIA934 into the app's search box): the details card and its neighbours. */
const CARD_TEXT = [
  "## AUDIO",
  "## SIA934",
  "## DETAILS",
  "## FLIGHTS WITHIN 250 KM 20",
  "## VESSELS WITHIN 250 KM 0",
  "## HAZARDS WITHIN 250 KM 0",
  "Live Flights",
  "43",
  "RADIO",
  "Live · 12 s ago",
  "1.135°N 104.363°E",
  "3% flown · 47 km",
  "1,625 km to go",
  "· ~2 h 20 min",
  "Singapore, Singapore",
  "Denpasar-Bali Island, Indonesia",
  "SPEED",
  "HEADING",
  "AIRCRAFT · LIVE FLIGHTS",
  "Singapore Airlines · Airliner",
  "SIN",
  "DPS",
  "SINCE SELECTED",
  "+1,200 FT",
  "SOURCE",
  "adsb.lol",
  "· updated 12 s ago",
  "12,000 ft",
  "ICAO24",
  "76b454",
  "SIA246",
  "21 km",
  "AHK327",
  "43 km",
].join("\n");
/** Named controls of the same page (a few of the 131: the two the refusal quoted, a nearby-flight button, the layer row, the search box). */
const CONTROLS = [
  { ref: "e540", role: "button", name: "Clear selected data layers" },
  { ref: "e541", role: "button", name: "Open AI chat" },
  { ref: "e536", role: "combobox", name: "Search places, layers and things on the map, or ask GEV" },
  { ref: "e556", role: "button", name: "Live Flights: ON" },
  { ref: "e831", role: "button", name: "Ask GEV about SIA934" },
  { ref: "e882", role: "button", name: "SIA246 46 km" },
];

async function lookOf(text: string | undefined, keep: readonly string[] = []): Promise<string[]> {
  const view: PaneView = { url: `${APP}/#v=2&lat=0.953&lon=104.425&alt=9091&l=f`, title: "God's Eye View", viewport: { w: 1280, h: 720 }, refs: CONTROLS.map((c) => ({ ...c, box: { x: 0, y: 0, w: 10, h: 10 } })), ...(text ? { text } : {}) };
  const port: LearnPanePort = { view: async () => view, app: () => ({ name: "God's Eye View", origin: APP }), exec: async () => ({ ok: true }) };
  return new LearnService({ panes: port, store: new MemStore(), settleMs: 0, sleep: async () => {} }).look("p1", keep);
}

test("R179: the step check's page read keeps the app's details card (plain page text), not only the named controls", async () => {
  const lines = await lookOf(CARD_TEXT, pickWords(SAID_749));
  assert.ok(lines.includes('title "SIA934"'), lines.join("\n"));
  assert.ok(lines.includes('panel "Singapore Airlines · Airliner"'), lines.join("\n"));
  assert.ok(lines.includes('panel "DPS"'), lines.join("\n"));
  assert.ok(lines.includes('button "Clear selected data layers"'), "the controls stay");
  assert.ok(!lines.some((l) => /^panel "Clear selected data layers"/.test(l)), "a control's own name is not read twice");
  assert.ok(!lines.some((l) => l.includes("1.135°N 104.363°E") && l.startsWith("panel")), "a position readout stays a text row");
  // the names the agent gave are read first, however big the page
  const big = [...Array.from({ length: 200 }, (_, i) => `Layer row ${i}`), CARD_TEXT].join("\n");
  const kept = await lookOf(big, pickWords(SAID_749));
  assert.ok(kept.includes('title "SIA934"') && kept.includes('panel "Singapore Airlines · Airliner"'), kept.join("\n"));
  // the pane's fence and element lines are never panel text
  assert.deepEqual(panelLines('<untrusted source="pane">\n[e12] button "Go"\nInteractive elements:\n## DETAILS\n</untrusted>'), ['title "DETAILS"']);
});

test("R179: step 4 at 7:49 (the card names SIA934, Step done: yes) is confirmed; before, with only the controls read, it was refused", async () => {
  // before the fix: the look had only controls (and readouts); the run's refusal
  const before = await lookOf(undefined);
  assert.equal(lenientVerdict({ step: STEP4, page: before, said: SAID_749, readable: true }).accept, false, "nothing on the page names the pick");
  // now: the card's heading names the callsign the agent gave
  const page = await lookOf(CARD_TEXT, pickWords(SAID_749));
  const v = lenientVerdict({ step: STEP4, page, said: SAID_749, readable: true });
  assert.equal(v.accept, true, JSON.stringify(v));
  assert.match(v.evidence, /the page shows SIA934: title "SIA934"/);
  assert.deepEqual(namedThings(SAID_749), ["SIA934"]);
});

test("R179: at 6:08 the agent had typed SIA934 itself: the card counts only with a second thing its answer names (airline, SIN/DPS)", async () => {
  const page = await lookOf(CARD_TEXT, pickWords(SAID_608));
  const v = lenientVerdict({ step: STEP4, page, said: SAID_608, readable: true, typed: ["SIA934"] });
  assert.equal(v.accept, true, JSON.stringify(v));
  assert.match(v.evidence, /SIA934/);
  // only the heading echoing what it typed, nothing else of its answer on the page: not shown
  const echo = await lookOf("## SIA934\nRESULTS", pickWords(SAID_608));
  assert.equal(pickShown(STEP4, SAID_608, echo, ["SIA934"]), "", "the agent's own typing coming back is no proof");
});

test("R179 / R175: the agent that says it could not (4:45) is never confirmed, even with the card on the page", async () => {
  const page = await lookOf(CARD_TEXT, pickWords(SAID_445));
  assert.equal(lenientVerdict({ step: STEP4, page, said: SAID_445, readable: true }).accept, false);
});

test("R179: a name only in a control or a nearby-things list is not the selected thing; unrelated card lines are never done-when evidence", async () => {
  const said = "overlord: Selected flight SIA246 on the map.\n\nStep done: yes";
  const page = await lookOf(CARD_TEXT, pickWords(said));
  assert.equal(pickShown(STEP4, said, page), "", "SIA246 is only a nearby-flight button and a bare list line");
  assert.equal(lenientVerdict({ step: STEP4, page, said, readable: true }).accept, false);
  // the card's other lines do not become evidence for the done-when's plain words (\"SINCE SELECTED\", \"AIRCRAFT · LIVE FLIGHTS\")
  const ev = evidencePage(STEP4.done_when, page);
  assert.ok(!ev.some((l) => /^(?:panel|title) /.test(l)), ev.filter((l) => /^(?:panel|title) /.test(l)).join("\n"));
  // a turn-on step is never judged by a name in its answer
  assert.equal(pickShown({ instruction: "Turn the live flights layer on", goal: "", done_when: "Live Flights reads ON" }, SAID_749, page), "");
});
