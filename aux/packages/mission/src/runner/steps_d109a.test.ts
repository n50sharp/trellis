// D109a (Kheira v1.0.8): a step is confirmed by its outcome on the page, not by exact text the planner made up.
import assert from "node:assert/strict";
import { test } from "node:test";

import { confirmDoneWhen } from "./steps.ts";

const CHANGI = "the view is at Changi, lat=1.3500 lon=103.9900";

const address = (lat: string, lon: string) => `address "http://127.0.0.1:4173/#lat=${lat}&lon=${lon}&alt=12000"`;

const SINGAPORE_PAGE = [`page "God's Eye View"`, `heading "What's here? SERANGOON, SINGAPORE"`, address("1.3644", "103.9915")];

const LONDON_ADDRESS = address("51.5007", "-0.1246");

const confirmed = (doneWhen: string, page: string[]) => confirmDoneWhen(doneWhen, page).confirmed;

test("a matching lat/lon pair in the address proves the place even when its name is not on the page", () => {
  assert.equal(confirmed(CHANGI, SINGAPORE_PAGE), true);
});

test("a London page does not confirm a view at Changi", () => {
  assert.equal(confirmed(CHANGI, [`page "God's Eye View"`, `heading "What's here? WESTMINSTER, LONDON"`, LONDON_ADDRESS]), false);
});

test("a coordinate with the wrong sign does not confirm", () => {
  assert.equal(confirmed(CHANGI, [...SINGAPORE_PAGE.slice(0, 2), address("1.3644", "-103.9915")]), false);
});

test("a coordinate more than 0.1 off with the name missing does not confirm", () => {
  assert.equal(confirmed(CHANGI, [...SINGAPORE_PAGE.slice(0, 2), address("1.5000", "103.9915")]), false);
  assert.equal(confirmed(CHANGI, [...SINGAPORE_PAGE.slice(0, 2), address("1.3644", "104.1500")]), false);
});

test("names all show and a number differs a little: confirmed, and the evidence says it differs", () => {
  const r = confirmDoneWhen("the panel reads Singapore, lat=1.9000 lon=103.9900", SINGAPORE_PAGE);
  assert.equal(r.confirmed, true);
  assert.match(r.evidence, /differ/i);
});

test("names show but the address is far away: not confirmed", () => {
  const page = [`page "God's Eye View"`, `heading "Flights from Singapore"`, LONDON_ADDRESS];
  assert.equal(confirmed("the map shows Singapore at lat=1.3500 lon=103.9900", page), false);
});

test("other numbers match by their leading digits", () => {
  assert.equal(confirmed("the altitude reads 35000 ft", [`text "Altitude 35,012 ft"`]), true);
});

test("a number that is clearly different does not confirm", () => {
  assert.equal(confirmed("the altitude reads 35000 ft", [`text "Altitude 12,000 ft"`]), false);
});

test("small counts stay exact", () => {
  assert.equal(confirmed("the list holds 12 aircraft", [`text "13 aircraft"`]), false);
  assert.equal(confirmed("the list holds 12 aircraft", [`text "12 aircraft"`]), true);
});

test("a switch state stays required when the coordinates match", () => {
  const doneWhen = "Live Flights is ON at lat=1.3500 lon=103.9900";
  assert.equal(confirmed(doneWhen, [...SINGAPORE_PAGE, `switch "Live Flights: OFF" [off]`]), false);
});

test("an id such as SQ321 stays exact", () => {
  assert.equal(confirmed("the panel shows flight SQ321", [`heading "Flight SQ322"`]), false);
  assert.equal(confirmed("the panel shows flight SQ321", [`heading "Flight SQ321"`]), true);
});

test("two apostrophes in a done-when are not read as a quoted phrase", () => {
  const page = [`page "God's Eye View"`, `heading "What's here? SERANGOON, SINGAPORE"`];
  assert.equal(confirmed("God's Eye View shows What's here for Singapore", page), true);
});

test("a quoted position is still a number, matched with the tolerance", () => {
  const doneWhen = `the address shows "lat=1.3500" and "lon=103.9900"`;
  assert.equal(confirmed(doneWhen, [`address "http://127.0.0.1:4173/#lat=1.3644&lon=103.9915"`]), true);
});

test("a position without lat/lon labels is matched against the address", () => {
  const doneWhen = "the view is at 1.3500, 103.9900";
  assert.equal(confirmed(doneWhen, [`address "http://127.0.0.1:4173/#lat=1.3644&lon=103.9915"`]), true);
  assert.equal(confirmed(doneWhen, [`address "http://127.0.0.1:4173/#lat=51.5007&lon=-0.1246"`]), false);
});
