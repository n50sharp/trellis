// R118 (Kheira v1.0.6): address vocabulary: learn which keys an app uses, what each value means,
// allow 2-3 keys to change together, ignore drifting keys, and store the vocabulary with the app
// so a plan can set a value never shown in exploring (e.g. a layer letter seen in the seed list).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { applyDirect, directChange, directWords, isDriftingKey } from "./direct.ts";
import { LearnService } from "./service.ts";
import { MemStore } from "./fixture.test-util.ts";
import { replaySkill } from "./replay.ts";
import { buildSkillText, parseSkillText } from "./skillfile.ts";
import { applyVocab, learnVocabFromChange, learnVocabFromSeed, vocabFileStore, vocabText } from "./vocab.ts";
import type { ExecAction, ExecResult, LearnPanePort, PaneRef, PaneView } from "./types.ts";
import type { SeedList } from "./seed.ts";

class MultiKeyFakeApp implements LearnPanePort {
  url: string;
  clicks: string[] = [];
  navigated: string[] = [];
  flights = false;
  trails = false;
  style = "day";
  map = "basic";
  tick = 1000;
  lat = 1.35;
  lon = 103.82;

  constructor(url = "http://x.test/app?lat=1.35&lon=103.82&t=1000#flights=0&trails=0") {
    this.url = url;
    this.syncFromUrl(url);
  }

  private syncFromUrl(url: string): void {
    const u = new URL(url);
    const q = u.searchParams;
    const h = new URLSearchParams(u.hash.replace(/^#/, ""));
    this.flights = h.get("flights") === "1";
    this.trails = h.get("trails") === "1";
    this.style = q.get("style") ?? "day";
    this.map = q.get("map") ?? "basic";
  }

  private writeUrl(): void {
    this.tick += 1;
    this.lat = Number((this.lat + 0.01).toFixed(2));
    this.lon = Number((this.lon + 0.01).toFixed(2));
    const u = new URL(this.url);
    u.searchParams.set("lat", String(this.lat));
    u.searchParams.set("lon", String(this.lon));
    u.searchParams.set("t", String(this.tick));
    if (this.style !== "day") u.searchParams.set("style", this.style);
    if (this.map !== "basic") u.searchParams.set("map", this.map);
    const h = new URLSearchParams();
    h.set("flights", this.flights ? "1" : "0");
    h.set("trails", this.trails ? "1" : "0");
    u.hash = `#${h.toString()}`;
    this.url = u.toString();
  }

  async view(): Promise<PaneView> {
    const refs: PaneRef[] = [
      { ref: "e1", role: "button", name: `Live Flights: ${this.flights ? "ON" : "OFF"}` },
      { ref: "e2", role: "button", name: `Flight Trails: ${this.trails ? "ON" : "OFF"}` },
      { ref: "e3", role: "button", name: "Night OSM Preset" },
    ];
    return { url: this.url, title: "Map App", viewport: { w: 1000, h: 800 }, refs };
  }

  app() {
    return { name: "Map App", origin: "http://x.test" };
  }

  async exec(_p: string, a: ExecAction): Promise<ExecResult> {
    if (a.kind === "navigate") {
      this.navigated.push(a.url);
      this.url = a.url;
      this.syncFromUrl(a.url);
      return { ok: true };
    }
    if (a.kind !== "click") return { ok: true };
    this.clicks.push(a.text ?? "?");
    if (a.ref === "e1") {
      this.flights = !this.flights;
      this.writeUrl();
    } else if (a.ref === "e2") {
      this.trails = !this.trails;
      this.writeUrl();
    } else if (a.ref === "e3") {
      this.style = "night";
      this.map = "osm";
      this.writeUrl();
    }
    return { ok: true };
  }
}

test("R118: toggling two controls learns two keys with named values; a skill sets both at once; drifting keys are ignored", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-vocab-"));
  try {
    const fake = new MultiKeyFakeApp();
    const store = new MemStore();
    const vocab = vocabFileStore(dir);
    const svc = new LearnService({ panes: fake, store, vocab });

    // Record a skill that toggles two controls while lat, lon, and t drift on every action
    const sess = await svc.start({ name: "Show flights and trails", pane_id: "p1" });
    await svc.events(sess.id, [
      { type: "down", x: 10, y: 10, target: { role: "button", name: "Live Flights: OFF" }, url: fake.url },
    ]);
    await fake.exec("p1", { kind: "click", ref: "e1", text: "Live Flights: OFF" });

    await svc.events(sess.id, [
      { type: "down", x: 20, y: 20, target: { role: "button", name: "Flight Trails: OFF" }, url: fake.url },
    ]);
    await fake.exec("p1", { kind: "click", ref: "e2", text: "Flight Trails: OFF" });

    const stopped = await svc.stop(sess.id, true);
    assert.ok(stopped.skill, "skill should be saved");

    // Verify the saved skill has direct way setting BOTH flights=1 and trails=1 (and NOT lat/lon/t)
    const raw = store.files.get(stopped.skill.id)!;
    const parsed = parseSkillText({ id: stopped.skill.id, text: raw })!;
    assert.ok(parsed.data.direct, "direct way should be saved");
    assert.equal(parsed.data.direct.key, "flights");
    assert.equal(parsed.data.direct.value, "1");
    assert.deepEqual(parsed.data.direct.also, [{ in: "hash", key: "trails", value: "1", prefix: "#" }]);

    // Verify the vocabulary stored with the app learned both keys with named values, ignoring drifting keys
    const savedVocab = vocab.load("http://x.test");
    assert.ok(savedVocab, "vocab should be stored with the app");
    const keys = savedVocab.keys.map((k) => k.key).sort();
    assert.deepEqual(keys, ["flights", "trails"]);
    assert.equal(savedVocab.keys.find((k) => k.key === "flights")?.values["1"], "Live Flights");
    assert.equal(savedVocab.keys.find((k) => k.key === "trails")?.values["1"], "Flight Trails");

    // Reset the fake app and replay the skill: it should set BOTH keys at once without clicking
    const fresh = new MultiKeyFakeApp("http://x.test/app?lat=9.99&lon=88.88&t=2000#flights=0&trails=0");
    const res = await replaySkill(fresh, "p1", parsed, { as: "agent", settleMs: 0, sleep: async () => {} });
    assert.equal(res.status, "done", res.message);
    assert.deepEqual(fresh.clicks, []);
    assert.equal(fresh.flights, true);
    assert.equal(fresh.trails, true);
    // Drifting keys from current page are preserved
    assert.match(fresh.url, /lat=9\.99/);
    assert.match(fresh.url, /lon=88\.88/);
    assert.match(fresh.url, /t=2000/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("R118: directChange allows 2-3 keys changing together, ignores drifting keys, and refuses 4+ keys", () => {
  assert.equal(isDriftingKey("lat"), true);
  assert.equal(isDriftingKey("lon"), true);
  assert.equal(isDriftingKey("alt"), true);
  assert.equal(isDriftingKey("t"), true);
  assert.equal(isDriftingKey("flights"), false);

  // 2 keys + drifting keys -> keeps the 2 keys
  const two = directChange(
    "http://x.test/app?lat=1.0&lon=2.0&t=100",
    "http://x.test/app?lat=1.5&lon=2.5&t=101&style=night&map=osm",
  );
  assert.deepEqual(two, {
    in: "query",
    key: "style",
    value: "night",
    also: [{ in: "query", key: "map", value: "osm" }],
  });

  // 3 keys -> allowed
  const three = directChange(
    "http://x.test/app",
    "http://x.test/app?a=1&b=2#c=3",
  );
  assert.deepEqual(three, {
    in: "query",
    key: "a",
    value: "1",
    also: [
      { in: "query", key: "b", value: "2" },
      { in: "hash", key: "c", value: "3", prefix: "#" },
    ],
  });

  // 4 keys -> refused
  assert.equal(directChange("http://x.test/app", "http://x.test/app?a=1&b=2&c=3&d=4"), null);

  // Only drifting keys -> null
  assert.equal(directChange("http://x.test/app?lat=1&lon=2&t=1", "http://x.test/app?lat=3&lon=4&t=2"), null);

  // applyDirect applies 2 keys while keeping existing params
  assert.equal(
    applyDirect("http://x.test/app?lat=5&lon=6", two!),
    "http://x.test/app?lat=5&lon=6&style=night&map=osm",
  );
  assert.match(directWords(two!), /"style" to "night"/);
  assert.match(directWords(two!), /"map" to "osm"/);

  // Round-trip through skillfile
  const text = buildSkillText({
    v: 1,
    app: { name: "Map App", origin: "http://x.test" },
    name: "Night OSM",
    start_url: "http://x.test/app",
    steps: [],
    direct: two!,
  });
  assert.deepEqual(parseSkillText({ id: "s", text })?.data.direct, two);
});

test("R118: delimited multi-value keys extract the newly added token and name it", () => {
  const entries = learnVocabFromChange(
    "http://x.test/app#l=f",
    "http://x.test/app#l=f,e",
    "Earthquakes: OFF",
  );
  assert.equal(entries.length, 1);
  assert.equal(entries[0]!.key, "l");
  assert.equal(entries[0]!.values["e"], "Earthquakes");
});

test("R118: seed list adds unseen values to the app vocabulary so a plan can set a value never shown in exploring", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-vocab-seed-"));
  try {
    const vocab = vocabFileStore(dir);
    // Exploring toggled Live Flights (l=f)
    vocab.merge("http://x.test", "Map App", learnVocabFromChange("http://x.test/app", "http://x.test/app#l=f", "Live Flights: OFF"));

    // Seed list saw layer letter "e" for Earthquakes in the app's files, never clicked in exploring
    const seed: SeedList = {
      app: "Map App",
      origin: "http://x.test",
      taken_at: "2026-12-05T00:00:00Z",
      items: [
        { name: "Earthquakes", kind: "read", evidence: [{ source: "address", text: "#l=e (Earthquakes)" }] },
      ],
      notes: [],
      looked: { scripts: 1, tool_lists: 0 },
    };
    vocab.merge("http://x.test", "Map App", learnVocabFromSeed(seed));

    const loaded = vocab.load("http://x.test")!;
    assert.equal(loaded.keys[0]!.values["f"], "Live Flights");
    assert.equal(loaded.keys[0]!.values["e"], "Earthquakes");

    // A plan can set a value never shown in exploring by raw value or by plain-English meaning
    assert.equal(applyVocab("http://x.test/app?lat=1.2", loaded, { l: "e" }), "http://x.test/app?lat=1.2#l=e");
    assert.equal(applyVocab("http://x.test/app?lat=1.2", loaded, { l: "Earthquakes" }), "http://x.test/app?lat=1.2#l=e");
    assert.match(vocabText(loaded), /l \(in hash\): f = Live Flights, e = Earthquakes/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
