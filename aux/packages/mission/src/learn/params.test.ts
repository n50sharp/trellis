// R112b (Kheira v1.0.4): skills get blanks from typed values (Go to [place], Follow flight [callsign]); runs fill them.
import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import {
  buildSkillText,
  handleLearnHttp,
  LearnService,
  parseSkillText,
  repairedText,
  replaySkill,
  type LearnedSkillData,
  type RecInputEvent,
} from "./index.ts";
import { FixturePane, LAYOUT_A, MemStore } from "./fixture.test-util.ts";

const settle = { settleMs: 0, sleep: async () => {} };
const click = (x: number, y: number): RecInputEvent => ({ type: "down", x, y, button: "left", clicks: 1 });
const type = (s: string): RecInputEvent[] =>
  Array.from(s).map((c) => ({ type: "key_down", key: c, code: `Key${c}`, text: c }) as RecInputEvent);

async function ownerDoes(svc: LearnService, pane: FixturePane, sid: string, ev: RecInputEvent[]): Promise<void> {
  await svc.events(sid, ev);
  for (const e of ev) if (e.type === "down") pane.clickAt(e.x, e.y);
}

test("R112b: a recorded search for 'Changi' becomes 'Go to [place]' with input place; running it with place=Tokyo types Tokyo; a password is never an input", async () => {
  const store = new MemStore();
  const pane = new FixturePane(LAYOUT_A);
  const svc = new LearnService({ panes: pane, store, ...settle, newId: () => "lr-1" });

  // 1. Record a search for 'Changi'
  const s1 = await svc.start({ name: "Go to Changi", pane_id: "p1" });
  await ownerDoes(svc, pane, s1.id, [click(150, 35), ...type("Changi")]);
  const out = await svc.stop(s1.id);
  assert.equal(out.skill?.name, "Go to [place]");
  assert.equal(out.skill?.title, "World map: Go to [place]");
  assert.deepEqual(out.skill?.inputs, [{ name: "place", example: "Changi", source: "type" }]);

  // 2. Running it with place=Tokyo types Tokyo
  const r = await svc.replay("Go to [place]", "p1", "agent", undefined, undefined, { place: "Tokyo" });
  assert.equal(r.status, "done");
  assert.deepEqual(
    pane.typed.map((t) => t.text),
    ["Tokyo"],
  );

  // 3. Running with missing input uses the example and says so
  pane.typed.length = 0;
  const rDefault = await svc.replay("Go to [place]", "p1", "agent");
  assert.equal(rDefault.status, "done");
  assert.deepEqual(
    pane.typed.map((t) => t.text),
    ["Changi"],
  );
  assert.match(rDefault.message, /example.*"Changi".*place/i);

  // 4. A password is never an input
  const s2 = await svc.start({ name: "Sign in", pane_id: "p1" });
  await ownerDoes(svc, pane, s2.id, [click(150, 75), ...type("hunter2-Passw0rd!")]);
  const out2 = await svc.stop(s2.id);
  assert.equal(out2.skill?.name, "Sign in");
  assert.equal(out2.skill?.inputs, undefined);
});

test("R112b: Follow flight SQ321 becomes Follow flight [callsign] and fills callsign on replay", async () => {
  const store = new MemStore();
  const pane = new FixturePane([
    { ref: "e10", role: "textbox", name: "Callsign", box: { x: 100, y: 20, w: 120, h: 30 } },
  ]);
  const svc = new LearnService({ panes: pane, store, ...settle, newId: () => "lr-2" });
  const s = await svc.start({ name: "Follow flight SQ321", pane_id: "p1" });
  await ownerDoes(svc, pane, s.id, [click(150, 35), ...type("SQ321")]);
  const out = await svc.stop(s.id);
  assert.equal(out.skill?.name, "Follow flight [callsign]");
  assert.deepEqual(out.skill?.inputs, [{ name: "callsign", example: "SQ321", source: "type" }]);

  const r = await svc.replay("Follow flight [callsign]", "p1", "owner", undefined, undefined, { callsign: "BA123" });
  assert.equal(r.status, "done");
  assert.deepEqual(
    pane.typed.map((t) => t.text),
    ["BA123"],
  );
});

test("R112b: existing skills get their blanks the first time they are loaded (no re-record); learn list and planner app card show inputs", async () => {
  const store = new MemStore();
  // Legacy skill saved before R112b (no `inputs` field in JSON)
  const legacy: LearnedSkillData = {
    v: 1,
    app: { name: "World map", origin: "http://maps.test:8080" },
    name: "Go to Changi",
    start_url: "http://maps.test:8080/world",
    steps: [
      { kind: "click", target: { role: "textbox", name: "Search", point: { x: 150, y: 35 }, vw: 1280, vh: 800 } },
      { kind: "type", target: { role: "textbox", name: "Search", point: { x: 150, y: 35 }, vw: 1280, vh: 800 }, text: "Changi", chars: 6 },
    ],
    goal: { text: "Go to Changi" },
    test: { status: "working", at: "2026-12-04T00:00:00.000Z" },
  };
  await store.create("learned-world-map-go-to-changi", buildSkillText(legacy));

  const parsed = parseSkillText({ id: "learned-world-map-go-to-changi", text: store.files.get("learned-world-map-go-to-changi")! })!;
  assert.equal(parsed.info.name, "Go to [place]");
  assert.equal(parsed.info.title, "World map: Go to [place]");
  assert.deepEqual(parsed.info.inputs, [{ name: "place", example: "Changi", source: "type" }]);

  const pane = new FixturePane(LAYOUT_A);
  const svc = new LearnService({ panes: pane, store, ...settle });
  const list = await svc.list();
  assert.equal(list[0]?.name, "Go to [place]");
  assert.deepEqual(list[0]?.inputs, [{ name: "place", example: "Changi", source: "type" }]);

  const card = await svc.abilities("http://maps.test:8080");
  assert.deepEqual(card, [{ name: "Go to [place]", inputs: ["place"], goal: "Go to [place]" }]);
});

test("R112b: legacy skill loaded via LearnService persists blanks once, and rename, verify, and repairedText succeed", async () => {
  const id = "learned-world-map-go-to-changi";
  const makeLegacyText = (): string =>
    buildSkillText({
      v: 1,
      app: { name: "World map", origin: "http://maps.test:8080" },
      name: "Go to Changi",
      start_url: "http://maps.test:8080/world",
      steps: [
        { kind: "click", target: { role: "textbox", name: "Search places", point: { x: 150, y: 35 }, vw: 1280, vh: 800 } },
        { kind: "type", target: { role: "textbox", name: "Search places", point: { x: 150, y: 35 }, vw: 1280, vh: 800 }, text: "Changi", chars: 6 },
      ],
      goal: { text: "Go to Changi" },
    });

  // a) First load persists derived blanks once in MemStore
  const store = new MemStore();
  await store.create(id, makeLegacyText());
  const pane = new FixturePane(LAYOUT_A);
  const svc = new LearnService({ panes: pane, store, ...settle });
  const loaded = await svc.get(id);
  assert.equal(loaded.info.name, "Go to [place]");
  const storedAfterLoad = store.files.get(id)!;
  assert.match(storedAfterLoad, /^ *spoken_name: "Go to \[place\]"$/m); // C3b: under metadata in the default form
  assert.match(storedAfterLoad, /^# World map: Go to \[place\]$/m);
  assert.match(storedAfterLoad, /^Inputs: place \(example: "Changi"\)$/m);
  const reparsed = parseSkillText({ id, text: storedAfterLoad })!;
  assert.deepEqual(reparsed.data.inputs, [{ name: "place", example: "Changi", source: "type" }]);

  // Loading a second time is idempotent
  await svc.get(id);
  assert.equal(store.files.get(id), storedAfterLoad);

  // b) rename succeeds without throwing "old text found 0 times"
  const renamed = await svc.rename(id, "Tokyo run");
  assert.equal(renamed.name, "Tokyo run");
  assert.match(store.files.get(id)!, /^ *spoken_name: "Tokyo run"$/m); // C3b: under metadata in the default form

  // c) verify updates Test run: line and JSON test without failing testPatches
  const storeVerify = new MemStore();
  await storeVerify.create(id, makeLegacyText());
  const svcVerify = new LearnService({ panes: new FixturePane(LAYOUT_A), store: storeVerify, ...settle });
  const testResult = await svcVerify.verify(id, "p1");
  const storedAfterVerify = storeVerify.files.get(id)!;
  assert.match(storedAfterVerify, /^Test run: /m);
  const afterVerifyParsed = parseSkillText({ id, text: storedAfterVerify })!;
  assert.equal(afterVerifyParsed.data.test?.status, testResult.status);
  assert.equal(afterVerifyParsed.data.test?.at, testResult.at);

  // d) repairedText (D97 repair) succeeds on a legacy skill loaded via svc.get(id)
  const storeRepair = new MemStore();
  await storeRepair.create(id, makeLegacyText());
  const svcRepair = new LearnService({ panes: new FixturePane(LAYOUT_A), store: storeRepair, ...settle });
  const cur = await svcRepair.get(id);
  const storedForRepair = storeRepair.files.get(id)!;
  const next: LearnedSkillData = {
    ...cur.data,
    steps_version: 2,
    repaired: { at: "2026-12-05T00:00:00.000Z", why: "the page had changed" },
    test: { status: "working", reason: "repaired", at: "2026-12-05T00:00:00.000Z" },
  };
  const repaired = repairedText(storedForRepair, cur.data, next);
  assert.match(repaired, /^Steps version: 2\./m);
  assert.match(repaired, /^Test run: /m);
});

test("R112b: address value in direct way or navigate becomes an input and substitutes on replay; switch toggles do not", async () => {
  const pane = new FixturePane(LAYOUT_A);
  const data: LearnedSkillData = {
    v: 1,
    app: { name: "World map", origin: "http://maps.test:8080" },
    name: "Go to Changi",
    start_url: "http://maps.test:8080/world",
    steps: [
      { kind: "navigate", url: "http://maps.test:8080/world?place=Changi" },
    ],
  };
  const parsed = parseSkillText({ id: "learned-world-map-go-to-changi", text: buildSkillText(data) })!;
  assert.equal(parsed.info.name, "Go to [place]");
  assert.deepEqual(parsed.info.inputs, [{ name: "place", example: "Changi", source: "address" }]);

  const navs: string[] = [];
  const res = await replaySkill(
    {
      view: pane.view.bind(pane),
      app: pane.app.bind(pane),
      exec: async (id, a, as, note) => {
        if (a.kind === "navigate") navs.push(a.url);
        return pane.exec(id, a, as, note);
      },
    },
    "p1",
    { id: parsed.info.id, title: parsed.info.title, data: parsed.data },
    { as: "agent", ...settle, inputs: { place: "Tokyo" } },
  );
  assert.equal(res.status, "done");
  assert.equal(navs.at(-1), "http://maps.test:8080/world?place=Tokyo");

  // Switch toggle with direct ?live=1 must NOT become an input
  const swData: LearnedSkillData = {
    v: 1,
    app: { name: "World map", origin: "http://maps.test:8080" },
    name: "Live flights on",
    start_url: "http://maps.test:8080/world",
    steps: [{ kind: "click", target: { role: "switch", name: "Live Flights: OFF", point: { x: 50, y: 35 }, vw: 1280, vh: 800, on: false } }],
    goal: { text: "Live flights on", end: { name: "Live Flights: OFF", label: "Live Flights: ON", state: "on" } },
    direct: { in: "query", key: "live", value: "1" },
  };
  const swParsed = parseSkillText({ id: "learned-world-map-live-flights-on", text: buildSkillText(swData) })!;
  assert.equal(swParsed.info.name, "Live flights on");
  assert.equal(swParsed.info.inputs, undefined);
});

test("R112b: POST /mission/api/learn/run accepts inputs by name", async () => {
  const store = new MemStore();
  const pane = new FixturePane(LAYOUT_A);
  const svc = new LearnService({ panes: pane, store, ...settle, newId: () => "lr-http" });
  const s = await svc.start({ name: "Go to Changi", pane_id: "p1" });
  await ownerDoes(svc, pane, s.id, [click(150, 35), ...type("Changi")]);
  await svc.stop(s.id);

  const srv = http.createServer(async (req, res) => {
    if (!(await handleLearnHttp(svc, req, res))) res.writeHead(404).end();
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  try {
    const port = (srv.address() as { port: number }).port;
    const resp = await fetch(`http://127.0.0.1:${port}/mission/api/learn/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Go to [place]", pane_id: "p1", inputs: { place: "Osaka" } }),
    });
    assert.equal(resp.status, 200);
    const body = (await resp.json()) as { status: string };
    assert.equal(body.status, "done");
    assert.deepEqual(
      pane.typed.map((t) => t.text),
      ["Osaka"],
    );
  } finally {
    await new Promise<void>((r) => srv.close(() => r()));
  }
});
