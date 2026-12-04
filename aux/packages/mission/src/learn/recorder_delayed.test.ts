// D96 (D95 review): the recorder keeps looking for the address change for up to 1.5 s after a switch click, so an app that changes
// its address a moment after the click, and gets the next input right away, still gives the skill its direct way.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Recorder } from "./recorder.ts";
import type { ExecAction, ExecResult, LearnPanePort, PaneView } from "./types.ts";

const START = "http://x.test/app#flights=0";

/** The switch shows ON at once, but the app moves its address only `lagMs` after the click (fake clock; sleep moves it). */
function fakeApp(lagMs: number) {
  let clock = 1_000;
  let clickedAt = -1;
  const port: LearnPanePort = {
    async view(): Promise<PaneView> {
      const moved = clickedAt >= 0 && clock - clickedAt >= lagMs;
      return {
        url: moved ? "http://x.test/app#flights=1" : START,
        title: "t",
        viewport: { w: 1000, h: 800 },
        refs: [{ ref: "e1", role: "button", name: clickedAt >= 0 ? "Live Flights: ON" : "Live Flights: OFF" }],
      };
    },
    app: () => ({ name: "x", origin: "http://x.test" }),
    async exec(_p: string, _a: ExecAction): Promise<ExecResult> {
      return { ok: true };
    },
  };
  const rec = new Recorder(port, "p1", () => clock, async (ms) => void (clock += ms));
  return { rec, click: () => void (clickedAt = clock), tick: (ms: number) => void (clock += ms), now: () => clock };
}

const ev = (name: string) => ({ type: "down" as const, x: 1, y: 1, target: { role: "button", name }, vw: 1000, vh: 800, url: START });

test("D96: an address change 0.5 s after the click is still the direct way when the next input comes right away", async () => {
  const a = fakeApp(500);
  await a.rec.begin();
  await a.rec.feed([ev("Live Flights: OFF")]);
  a.click(); // the owner's click reached the page
  a.tick(20); // the next input arrives 20 ms later
  await a.rec.feed([{ type: "wheel", x: 5, y: 5, dx: 0, dy: 40 }]);
  await a.rec.finish();
  assert.deepEqual(a.rec.direct.get(0), { in: "hash", key: "flights", value: "1", prefix: "#" });
});

test("D96: an address change later than 1.5 s after the click is not taken as a direct way", async () => {
  const a = fakeApp(5_000);
  await a.rec.begin();
  await a.rec.feed([ev("Live Flights: OFF")]);
  a.click();
  a.tick(20);
  await a.rec.feed([{ type: "wheel", x: 5, y: 5, dx: 0, dy: 40 }]);
  await a.rec.finish();
  assert.equal(a.rec.direct.size, 0);
});

test("D96: the looking does not hold a late input: no look past 1.5 s after the click", async () => {
  const a = fakeApp(5_000);
  await a.rec.begin();
  await a.rec.feed([ev("Live Flights: OFF")]);
  a.click();
  a.tick(3_000); // the next input comes 3 s after the click: nothing to wait for
  const t0 = a.now();
  await a.rec.feed([{ type: "wheel", x: 5, y: 5, dx: 0, dy: 40 }]);
  assert.ok(a.now() - t0 <= 1, "no waiting once the 1.5 s are over");
});
