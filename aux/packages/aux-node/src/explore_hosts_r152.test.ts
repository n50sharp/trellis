// R152 (second half): the per-host approver of exploring, on its own (the wiring around it is in wire_explore_hosts_r152.test.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { createHostApprover, isPublicHost } from "./explore_hosts.ts";


function approver(o: { answer?: boolean; remembered?: string[] } = {}) {
  const asked: string[] = [];
  const allowed: string[] = [];
  const saved: string[] = [];
  const a = createHostApprover({
    appName: "God's Eye View",
    ask: async (what) => {
      asked.push(what);
      return o.answer ?? true;
    },
    remembered: (host) => (o.remembered ?? []).includes(host),
    remember: (host) => void saved.push(host),
    onAllowed: (origin) => void allowed.push(origin),
  });
  return { a, asked, allowed, saved };
}
const get = (host: string, method = "GET") => ({ host, origin: `https://${host}`, url: `https://${host}/x.json`, method });

test("R152: public reading is allowed without a card (and told to the egress list); the same host is not decided twice", async () => {
  const t = approver();
  assert.equal(await t.a(get("terrain.maps-a.test")), true);
  assert.equal(await t.a(get("terrain.maps-a.test")), true);
  assert.equal(await t.a(get("photon.geo-b.test", "HEAD")), true);
  assert.deepEqual(t.asked, []);
  assert.deepEqual(t.allowed, ["https://terrain.maps-a.test", "https://photon.geo-b.test"]);
  assert.deepEqual(t.saved, ["terrain.maps-a.test", "photon.geo-b.test"]);
});

test("R152: anything that would send or change data still asks a card, and the yes is not remembered or put on the read list", async () => {
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    const t = approver({ answer: true });
    assert.equal(await t.a(get("terrain.maps-a.test", method)), true);
    assert.equal(t.asked.length, 1, method);
    assert.match(t.asked[0]!, /send or change data/);
    assert.deepEqual(t.saved, [], "a write is never remembered");
    assert.deepEqual(t.allowed, [], "a write does not join the allowed read origins");
  }
  const no = approver({ answer: false });
  assert.equal(await no.a(get("terrain.maps-a.test", "POST")), false);
  assert.equal(no.asked.length, 1);
});

test("R152: a host that is not a public address asks, unless the owner already said yes to it for this app", async () => {
  for (const host of ["localhost", "127.0.0.1", "10.1.2.3", "192.168.0.7", "172.20.0.4", "169.254.1.1", "100.64.0.9", "[::1]", "[fd12:3456::1]", "printer.local", "nas", "db.internal"]) {
    assert.equal(isPublicHost(host), false, host);
  }
  for (const host of ["terrain.reearth.land", "photon.komoot.io", "172.32.0.1", "8.8.8.8", "[2606:4700::1111]"]) assert.equal(isPublicHost(host), true, host);
  const t = approver({ answer: true });
  assert.equal(await t.a(get("192.168.0.7")), true);
  assert.equal(t.asked.length, 1);
  assert.match(t.asked[0]!, /192\.168\.0\.7.*not a public address/);
  assert.deepEqual(t.saved, ["192.168.0.7"]);
  const again = approver({ remembered: ["192.168.0.7"] });
  assert.equal(await again.a(get("192.168.0.7")), true);
  assert.deepEqual(again.asked, []);
  const refused = approver({ answer: false });
  assert.equal(await refused.a(get("192.168.0.7")), false);
  assert.deepEqual(refused.saved, []);
});

// ---- R152 review F5: a name that looks public but points to a private address --------------------------------------------------------------

test("R152 review F5: home.arpa and similar private suffixes are not public names", () => {
  for (const host of ["nas.home.arpa", "home.arpa", "1.0.168.192.in-addr.arpa", "router.lan", "metadata.google.internal"]) assert.equal(isPublicHost(host), false, host);
  assert.equal(isPublicHost("grafana.corp.example.com"), true, "the name alone cannot say: the lookup decides");
});

test("R152 review F5: a public-looking name is looked up once and asks a card when any address is private, loopback or link-local", async () => {
  const table: Record<string, string[] | undefined> = {
    "feed.public.test": ["93.184.216.34", "2606:2800:220:1::1"],
    "grafana.corp.example.com": ["10.20.0.5"],
    "192.168.1.10.nip.io": ["192.168.1.10"],
    "mixed.example.test": ["93.184.216.34", "127.0.0.1"],
    "meta.example.test": ["169.254.169.254"],
    "nowhere.example.test": undefined,
  };
  const looked: string[] = [];
  const mk = (answer = true) => {
    const asked: string[] = [];
    const a = createHostApprover({ appName: "Map", ask: async (w) => (asked.push(w), answer), remembered: () => false, remember: () => {}, onAllowed: () => {}, resolve: async (h) => (looked.push(h), table[h]) });
    return { a, asked };
  };
  const ok = mk();
  assert.equal(await ok.a(get("feed.public.test")), true);
  assert.deepEqual(ok.asked, [], "all addresses public: no card");
  for (const host of ["grafana.corp.example.com", "192.168.1.10.nip.io", "mixed.example.test", "meta.example.test"]) {
    const t = mk(false);
    assert.equal(await t.a(get(host)), false, host);
    assert.equal(t.asked.length, 1, host);
    assert.match(t.asked[0]!, /points to a private address/, host);
  }
  const lost = mk(false);
  assert.equal(await lost.a(get("nowhere.example.test")), false);
  assert.match(lost.asked[0]!, /could not look up/);
  // looked up once per host in a run, and never for an address literal
  const once = mk();
  await once.a(get("feed.public.test"));
  await once.a(get("feed.public.test"));
  await once.a(get("8.8.8.8"));
  assert.equal(looked.filter((h) => h === "feed.public.test").length, 2, "one lookup in the first approver and one in this one, not one per call");
  assert.ok(!looked.includes("8.8.8.8"));
});
