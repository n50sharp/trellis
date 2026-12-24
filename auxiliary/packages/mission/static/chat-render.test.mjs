// Test-first for the shared markdown chat renderer (static/chat-render.mjs) and the chat areas that draw with it.
// Modules under change are loaded with import() inside each test, so every test fails on its own until they exist.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { FakeDocument } from "../src/kanban/fakedom.ts";
import { mountAssist } from "./assist-panel.mjs";
import { mountMinionOperate } from "./minion-operate.mjs";
import { jsonResponse, makeDoc, makeFakeTimers, makeHost } from "./test-kit.mjs";

const load = () => import("./chat-render.mjs");
const render = async (text) => (await load()).renderMarkdown(text);
// Stand-in for DOMPurify: the "drawn" text is the renderer's HTML string, so a test can look for tags in it.
const standIn = (html, doc) => {
  const n = doc.createElement("div");
  n.textContent = html;
  return n;
};
afterEach(async () => {
  (await load().catch(() => null))?.useSanitizer(null);
});

// Real agent replies, as stored (the "say" of post_returned lines).
const REAL = [
  "Effibit01Minion: Route computed. Here's the result.\n\n**Bedok North Road → Woodlands Road (Singapore, Choa Chu Kang) (DRIVE)**\n\n**Fastest: 29 min · 24 km · via PIE/Pan-Island Expressway** (arrive ~09:42 AM, toll/motorway)\n- Drive east on Bedok North Road (5 m)\n- Make a right U-turn to stay on Bedok North Road (1.6 km)\n- Take the PIE ramp toward Tuas (11 km)\n- Keep right to stay on PIE (4.2 km)\n- Keep left to take exit 24 onto BKE toward Woodlands (2.9 km)\n- Take exit 2 toward Dairy Farm Rd/Upper Bukit Timah Rd (1.7 km)\n- Turn right to take the Upper Bukit Timah Road ramp (2.5 km)\n- You have arrived at your destination\n\n**Alternates:**\n- 37 min · 26 km · via Bukit Timah Underpass (+8 min)\n- 40 min · 35 km · via SLE/Seletar Expressway (+11 min)\n\nNote: the destination resolved to the Singapore \"Woodlands Road\" (Choa Chu Kang) street — the earlier \"Woodland Road\" match was an England road, so I used the Singapore one. Want me to start navigation?\n\nWhat I did:\n1. click e21\n2. type e56 \"Bedok North Road\"\n3. click e73 - did not work (stale_ref: Stale or unknown ref e73; take a new snapshot\nYour Chrome add-on is 1.2.10, Kheira is 1.2.0: open Chrome's extensions page and press Reload on the Kheira add-on, or get the new one here)\n4. click e75\n5. type e59 \"Woodland Road\"\n6. click e81 - did not work (stale_ref: Stale or unknown ref e81; take a new snapshot\nYour Chrome add-on is 1.2.10, Kheira is 1.2.0: open Chrome's extensions page and press Reload on the Kheira add-on, or get the new one here)\n7. click e80\n8. type e59 \"Woodlands Road\"\n9. click e107 - did not work (stale_ref: Stale or unknown ref e107; take a new snapshot\nYour Chrome add-on is 1.2.10, Kheira is 1.2.0: open Chrome's extensions page and press Reload on the Kheira add-on, or get the new one here)\n10. click e107\n11. click e59\n12. click e106\n13. type e59 \"Woodlands Road Singapore\"\n14. click e341\n\nYour Chrome add-on is 1.2.10, Kheira is 1.2.0: open Chrome's extensions page and press Reload on the Kheira add-on, or get the new one here (/get/trellis-browser-ext.zip)",
  "Effibit01Minion: Route computed. Here's the result.\n\n**Bedok North Road → Woodlands Road (Singapore, Bukit Panjang) (DRIVE)**\n\n**Fastest: 28 min · 25 km · via BKE toward Woodlands** (arrive ~09:46 AM, toll/motorway)\n- Drive northwest on Bedok North Road (443 m)\n- Make a right U-turn at Bedok Reservoir Road to stay on Bedok North Road (732 m)\n- Take the PIE ramp toward Tuas (11 km)\n- Keep right to stay on PIE (4.2 km)\n- Keep left to take exit 24 onto BKE toward Woodlands (5.7 km)\n- Take exit 5 onto KJE toward PIE (796 m)\n- Keep left to take KJE toward Woodlands Road (268 m)\n- Keep left toward Woodlands Road (1.1 km)\n- Keep left toward Woodlands Road (260 m)\n- Keep left to take Woodlands Road toward Woodlands Road (537 m)\n- You have arrived at your destination\n\n**Alternates:**\n- 38 min · 32 km · via KJE toward PIE/Tuas (+10 min)\n- 37 min · 34 km · via SLE/Seletar Expressway (+9 min)\n\nNote: the destination resolved to the Singapore \"Woodlands Road\" (Bukit Panjang) street. Want me to start navigation?\n\nWhat I did:\n1. click e56\n2. click e696\n3. type e56 \"Bedok North Road\"\n4. click e755\n5. click e708\n6. type e59 \"Woodland Road\"\n7. click e767",
  "Effibit01Minion: Route computed. Here's the result.\n\n**Changi Airport (T1) → Jurong East (DRIVE)**\n\n**Fastest: 39 min · 37 km · via ECP/East Coast Parkway** (arrive ~09:53 AM, toll/motorway)\n- Drive northeast (319 m)\n- Turn right onto T3 Basement Drive (687 m)\n- Bear left toward T4/City (1.9 km)\n- Continue on ECP/East Coast Parkway (13 km)\n- Take exit 14B onto MCE toward AYE/Central Boulevard (5.4 km)\n- Continue on AYE/Ayer Rajah Expressway (1.9 km)\n- Keep right to stay on AYE (880 m)\n- Keep right to stay on AYE (11 km)\n- Take exit 14 toward Penjuru Road (198 m)\n- Bear left onto Penjuru Road (637 m)\n- Turn right (38 m) → Turn left (200 m) → Turn right (123 m)\n- Your destination is on the right\n\n**Alternates:**\n- 44 min · 40 km · via AYE (+5 min)\n- 53 min · 49 km · via AYE (+14 min)\n\nWant me to start navigation?\n\nWhat I did:\n1. click e56\n2. click e72\n3. type e56 \"Changi Airport\"\n4. click e381\n5. click e338\n6. type e59 \"Jurong East\"\n7. click e397",
  "Effibit01Minion: Route computed. Here's the result.\n\n**Changi Airport (T1) → Jurong East (DRIVE)**\n\n**Fastest: 39 min · 37 km · via ECP/East Coast Parkway** (arrive ~09:58 AM, toll/motorway)\n- Drive northeast (319 m)\n- Turn right onto T3 Basement Drive (687 m)\n- Bear left toward T4/City (1.9 km)\n- Continue on ECP/East Coast Parkway (13 km)\n- Take exit 14B onto MCE toward AYE/Central Boulevard (5.4 km)\n- Continue on AYE/Ayer Rajah Expressway (1.9 km)\n- Keep right to stay on AYE (880 m)\n- Keep right to stay on AYE (11 km)\n- Take exit 14 toward Penjuru Road (198 m)\n- Bear left onto Penjuru Road (637 m)\n- Turn right (38 m) → Turn left (200 m) → Turn right (123 m)\n- Your destination is on the right\n\n**Alternates:**\n- 44 min · 40 km · via AYE (+5 min)\n- 53 min · 49 km · via AYE (+14 min)\n\nWant me to start navigation?\n\nWhat I did:\n1. click e56\n2. click e753\n3. type e56 \"Changi Airport\"\n4. click e807\n5. click e763\n6. type e59 \"Jurong East\"\n7. click e823",
  "Effibit01Minion: Route computed. Here's the result.\n\n**Marina Bay Sands → Sentosa (DRIVE)**\n\n**Fastest: 18 min · 8.1 km · via Keppel Road** (arrive ~09:35 AM)\n- Drive southwest on Bayfront Avenue (873 m)\n- Turn right onto Central Boulevard (695 m)\n- Turn left onto Raffles Quay (1.1 km)\n- Turn right onto Keppel Road (1.8 km)\n- Bear left onto West Coast Highway (192 m)\n- Take the exit (291 m) → Keep right to take Keppel Road (62 m)\n- Continue on Telok Blangah Road (217 m)\n- Turn left toward Sentosa Gateway (1.5 km)\n- Keep left to take Gateway Avenue (30 m) → Keep right to stay on Gateway Avenue (297 m)\n- Roundabout → Artillery Avenue (17 m + 368 m)\n- Roundabout → Allanbrooke Road (30 m + 451 m)\n- Turn left onto Serapong Course Road (223 m)\n- Your destination is on the left\n\nWant me to start navigation?\n\nWhat I did:\n1. click e56\n2. click e450\n3. type e56 \"Marina Bay Sands\"\n4. click e698\n5. click e466\n6. type e59 \"Sentosa\"\n7. click e710",
  "Effibit01Minion: Route computed. Here's the result.\n\n**Marina Bay Sands → Sentosa (DRIVE)**\n\n**Fastest: 18 min · 8.1 km · via Keppel Road** (arrive ~09:39 AM)\n- Drive southwest on Bayfront Avenue (873 m)\n- Turn right onto Central Boulevard (695 m)\n- Turn left onto Raffles Quay (1.1 km)\n- Turn right onto Keppel Road (1.8 km)\n- Bear left onto West Coast Highway (192 m)\n- Take the exit (291 m) → Keep right to take Keppel Road (62 m)\n- Continue on Telok Blangah Road (217 m)\n- Turn left toward Sentosa Gateway (1.5 km)\n- Keep left to take Gateway Avenue (30 m) → Keep right to stay on Gateway Avenue (297 m)\n- Roundabout → Artillery Avenue (17 m + 368 m)\n- Roundabout → Allanbrooke Road (30 m + 451 m)\n- Turn left onto Serapong Course Road (223 m)\n- Your destination is on the left\n\nWant me to start navigation?\n\nWhat I did:\n1. click e56\n2. click e876\n3. type e56 \"Marina Bay Sands\"\n4. click e1121\n5. click e919\n6. type e59 \"Sentosa\"\n7. click e1145",
  "Effibit01Minion: Route computed. Here's the result.\n\n**Tampines Mall → Orchard Road (DRIVE)**\n\n**Fastest: 25 min · 17 km · via CTE toward City** (arrive ~09:40 AM, toll/motorway)\n- Drive southeast (33 m) → Turn left (9 m) → Turn right (98 m) → Turn right (3 m)\n- Turn left onto Tampines Central 5 (250 m)\n- Turn left onto Tampines Central 1 (124 m)\n- Turn right onto Tampines Avenue 4 (150 m)\n- Turn left onto Tampines Avenue 5 (879 m)\n- Take the PIE ramp (111 m)\n- Keep right to take PIE (117 m)\n- Keep right to take PIE toward Tuas (10 km)\n- Take exit 15A onto CTE toward City (5.0 km)\n- Take exit 4 toward Orchard Road (183 m)\n- Keep left to take Central Expressway toward Orchard Road (100 m)\n- Continue on Buyong Road (114 m)\n- Bear left onto Orchard Road (293 m)\n- You have arrived at your destination\n\n**Alternates:**\n- 31 min · 22 km · via CTE toward City (+6 min)\n- 32 min · 18 km · via Tampines Avenue 10 (+7 min)\n\nWant me to start navigation?\n\nWhat I did:\n1. click e56\n2. click e379\n3. type e56 \"Tampines Mall\"\n4. click e452\n5. click e395\n6. type e59 \"Orchard Road\"\n7. click e469",
  "Effibit01Minion: Route computed. Here's the result.\n\n**Tampines Mall → Orchard Road (DRIVE)**\n\n**Fastest: 25 min · 17 km · via CTE toward City** (arrive ~09:45 AM, toll/motorway)\n- Drive southeast (33 m) → Turn left (9 m) → Turn right (98 m) → Turn right (3 m)\n- Turn left onto Tampines Central 5 (250 m)\n- Turn left onto Tampines Central 1 (124 m)\n- Turn right onto Tampines Avenue 4 (150 m)\n- Turn left onto Tampines Avenue 5 (879 m)\n- Take the PIE ramp (111 m)\n- Keep right to take PIE (117 m)\n- Keep right to take PIE toward Tuas (10 km)\n- Take exit 15A onto CTE toward City (5.0 km)\n- Take exit 4 toward Orchard Road (183 m)\n- Keep left to take Central Expressway toward Orchard Road (100 m)\n- Continue on Buyong Road (114 m)\n- Bear left onto Orchard Road (293 m)\n- You have arrived at your destination\n\n**Alternates:**\n- 31 min · 22 km · via CTE toward City (+6 min)\n- 32 min · 18 km · via Tampines Avenue 10 (+7 min)\n\nWant me to start navigation?\n\nWhat I did:\n1. click e56\n2. click e805\n3. type e56 \"Tampines Mall\"\n4. click e878\n5. click e821\n6. type e59 \"Orchard Road\"\n7. click e925",
  "Effibit01Minion: Searched \"Japan\" in the OSIRIS Search places box and pressed Enter. The top \"Japan COUNTRY\" result was selected and the camera flew to Japan — the RECENT list showed \"Japan Japan 10 m RECENT\" as the top entry, confirming the fly-to. The Search panel is now closed per your rule.\n\nNote: the LOCATION/ZOOM readout still showed the stale Turkey view (ZOOM 5.0) in the snapshot; the RECENT list confirmed Japan. Want me to zoom out to a country-scale view of Japan?\n\nWhat I did:\n1. click e22\n2. type e501 \"Japan\"\n3. key Enter\n4. click e22\n5. click e22",
  "Effibit01Minion: Searched \"Japan\" in the OSIRIS Search places box and pressed Enter. The top \"Japan COUNTRY\" result was selected and the camera flew to Japan. The Search panel is now closed per your rule.\n\nNote: the LOCATION/ZOOM readout still showed the stale Turkey view (ZOOM 5.0) in the snapshot; the fly-to to Japan was confirmed by the selected \"Japan COUNTRY\" result. Want me to zoom out to a country-scale view of Japan?\n\nWhat I did:\n1. click e22\n2. type e954 \"Japan\"\n3. key Enter",
];

const TABLE = "| Route | Time |\n|---|---|\n| PIE | 29 min |";
const REPLY = `Here is **bold** news:\n\n${TABLE}`;

/* ---------------- renderMarkdown ---------------- */

REAL.forEach((reply, i) => {
  test(`renderMarkdown: real stored reply ${i + 1} leaves no raw markdown`, async () => {
    const html = await render(reply);
    const text = html.replace(/<[^>]*>/g, "");
    assert.doesNotMatch(text, /\*\*/);
    assert.doesNotMatch(text, /`/);
    assert.doesNotMatch(text, /\|\s*:?-{3,}/);
    if (/\*\*[^*\n]+\*\*/.test(reply)) assert.match(html, /<strong>/);
    if (/^- /m.test(reply)) assert.match(html, /<li>/);
  });
});

test("renderMarkdown: a table, bold, a rule and a list", async () => {
  const html = await render(`**Summary**\n\n${TABLE}\n\n---\n\n- one\n- two`);
  assert.match(html, /<div class="md-table-wrap">\s*<table>\s*<thead>/);
  assert.match(html, /<tbody>/);
  assert.match(html, /<strong>Summary<\/strong>/);
  assert.match(html, /<hr/);
  assert.match(html, /<ul>\s*<li>one<\/li>\s*<li>two<\/li>\s*<\/ul>/);
  assert.doesNotMatch(html, /\|/);
});

test("renderMarkdown: paragraphs, em, del, inline code, ordered list, blockquote, kept newline", async () => {
  const html = await render("first line\nsecond *soft* ~~gone~~ `npm i`\n\n1. alpha\n2. beta\n\n> quoted");
  assert.match(html, /<p>first line\nsecond /);
  assert.match(html, /<em>soft<\/em>/);
  assert.match(html, /<del>gone<\/del>/);
  assert.match(html, /<code>npm i<\/code>/);
  assert.match(html, /<ol>\s*<li>alpha<\/li>\s*<li>beta<\/li>\s*<\/ol>/);
  assert.match(html, /<blockquote>[\s\S]*quoted[\s\S]*<\/blockquote>/);
});

test("renderMarkdown: http, https and mailto links open in a new tab without opener or referrer", async () => {
  for (const url of ["http://a.example/x", "https://b.example/y", "mailto:c@d.example"]) {
    assert.ok((await render(`see [it](${url}) now`)).includes(`<a href="${url}" target="_blank" rel="noopener noreferrer">it</a>`), url);
  }
});

for (const [name, input] of [
  ["a script tag", "hi <script>alert(1)</script>"],
  ["a raw img with onerror", "hi <img src=x onerror=alert(1)>"],
  ["a javascript: link", "[x](javascript:alert(1))"],
  ["a data: link", "[x](data:text/html,x)"],
  ["a remote markdown image", "![x](https://t.example/p.png)"],
]) {
  test(`renderMarkdown: ${name} produces nothing active`, async () => {
    const html = await render(input);
    assert.doesNotMatch(html, /<script/i);
    assert.doesNotMatch(html, /<img/i);
    assert.doesNotMatch(html, /<[^>]*\son\w+\s*=/i);
    assert.doesNotMatch(html, /href\s*=\s*["']?\s*(javascript|data):/i);
  });
}

test("renderMarkdown: raw HTML in the text is escaped", async () => {
  const html = await render('a <b onclick="x()">c</b> d');
  assert.doesNotMatch(html, /<b[\s>]/);
  assert.match(html, /&lt;b /);
});

test("renderMarkdown: a fenced code block keeps its text exactly", async () => {
  const code = "if (a | b) {\n    s = \"**not bold**\";\n  <b>raw</b> & more\n}";
  const html = await render("```js\n" + code + "\n```");
  const inner = html.match(/<pre><code[^>]*>([\s\S]*?)<\/code><\/pre>/)?.[1];
  assert.ok(inner, html);
  assert.ok(inner.includes("&lt;b&gt;raw&lt;/b&gt;"), inner);
  assert.doesNotMatch(inner, /<\w/);
  const plain = inner.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
  assert.equal(plain.replace(/\n$/, ""), code);
});

test("renderMarkdown: headings h1 to h4", async () => {
  const html = await render("# One\n\n## Two\n\n### Three\n\n#### Four");
  for (const [n, t] of [[1, "One"], [2, "Two"], [3, "Three"], [4, "Four"]]) assert.match(html, new RegExp(`<h${n}>${t}</h${n}>`));
});

/* ---------------- renderReplyInto ---------------- */

test("renderReplyInto: without a sanitizer it fails closed to plain text", async () => {
  const { renderReplyInto, useSanitizer } = await load();
  useSanitizer(null);
  const el = new FakeDocument().createElement("p");
  renderReplyInto(el, "**bold** <img src=x onerror=alert(1)>");
  assert.equal(el.textContent, "**bold** <img src=x onerror=alert(1)>");
  assert.equal(el.children.length, 0);
});

test("renderReplyInto: with a sanitizer it places what the sanitizer returns", async () => {
  const { renderMarkdown, renderReplyInto, useSanitizer } = await load();
  const doc = new FakeDocument();
  const el = doc.createElement("p");
  el.textContent = "old";
  const node = doc.createElement("div");
  const seen = [];
  useSanitizer((html, d) => {
    seen.push([html, d]);
    return node;
  });
  renderReplyInto(el, REPLY);
  assert.equal(seen.length, 1);
  assert.equal(seen[0][0], renderMarkdown(REPLY));
  assert.equal(seen[0][1], doc);
  assert.deepEqual(el.children, [node]);
  assert.ok(el.classList.contains("chat-md"));
});

/* ---------------- the chat areas ---------------- */

/** Waits on real event-loop turns (the renderer loads by import()); safe while setTimeout is faked. */
async function until(fn, what) {
  for (let i = 0; i < 400; i++) {
    if (fn()) return;
    await new Promise((r) => setImmediate(r));
  }
  assert.fail(`never happened: ${what}`);
}

const at = "2026-12-16T10:00:00Z";
const HISTORY = [
  { msg_id: "o1", role: "owner", text: "show **my** route", at },
  { msg_id: "a1", role: "agent", text: REPLY, at },
  { msg_id: "a2", role: "agent", text: "Approved: **click Send**.", at, approval: { request_id: "r1", state: "approved", summary: "click Send", decided_at: at } },
  { msg_id: "a3", role: "agent", text: "**No model** is set up.", at, unavailable: true },
];

/** A node that answers every read of the chat with HISTORY. */
const historyFetch = async (url) =>
  new URL(String(url), "http://127.0.0.1").pathname === "/mission/api/assist" ? jsonResponse(200, { messages: HISTORY }) : jsonResponse(404, {});

async function assertDrawn(root, label) {
  const texts = () => root.querySelectorAll(".assist-msg-text").map((e) => e.textContent);
  await until(() => texts().some((t) => t.includes("<table>") && t.includes("<strong>bold</strong>")), `${label}: the agent reply goes through the renderer`);
  const all = texts();
  assert.ok(all.includes("show **my** route"), `${label}: the owner message stays plain`);
  assert.ok(all.includes("Approved: **click Send**."), `${label}: the approval message stays plain`);
  assert.ok(all.some((t) => t.startsWith("**No model** is set up.")), `${label}: the unavailable message stays plain`);
}

test("drawReply: draws through the same chat-render instance and returns the element", async () => {
  (await load()).useSanitizer(standIn);
  const { drawReply } = await import("./chat-cards.mjs");
  const el = new FakeDocument().createElement("p");
  assert.equal(await drawReply(el, REPLY), el);
  await until(() => el.textContent.includes("<table>"), "drawReply draws the table");
  assert.match(el.textContent, /<strong>bold<\/strong>/);
});

test("overlord Agent Chat: an agent reply is drawn as markdown; owner, approval and unavailable stay plain", async () => {
  (await load()).useSanitizer(standIn);
  const { doc, host } = makeHost();
  const panel = mountAssist(host, { screen: "team", getForm: () => ({}), applyPatch: () => {}, fetch: historyFetch, doc });
  try {
    await panel.ready;
    await assertDrawn(host, "overlord");
  } finally {
    panel.close();
  }
});

test("mission chat: an agent reply is drawn as markdown; owner, approval and unavailable stay plain", async () => {
  (await load()).useSanitizer(standIn);
  const { doc, host } = makeHost();
  const panel = mountAssist(host, { screen: "mission", missionId: "m-1", getForm: () => ({}), applyPatch: () => {}, fetch: historyFetch, doc });
  try {
    await panel.ready;
    await assertDrawn(host, "mission");
  } finally {
    panel.close();
  }
});

test("minion page chat: an agent reply is drawn as markdown; owner, approval and unavailable stay plain", async () => {
  (await load()).useSanitizer(standIn);
  const doc = makeDoc();
  // the elements minion-operate.html has, as in minion-operate.test.mjs
  const ids =
    "span:minion-stop-slot span:link-state span:owner-login span:mode-chip section:stop-banner div:stop-confirm-overlay button:menu-btn nav:menu button:menu-connect-browser-btn button:reset-btn ul:tasks-list p:tasks-empty span:tasks-count p:tasks-older-note div:assist-slot div:browser-dialog-backdrop code:browser-address code:browser-ticket span:browser-timer a:browser-download p:browser-status ul:browser-tabs p:browser-error button:browser-new-btn button:browser-close-btn div:reset-dialog p:reset-error button:reset-cancel button:reset-confirm select:pane-picker iframe:canvas-frame div:canvas-empty";
  for (const spec of ids.split(" ")) {
    const [tag, id] = spec.split(":");
    const el = doc.createElement(tag);
    el.id = id;
    doc.body.append(el);
  }
  const slot = doc.getElementById("assist-slot");
  let mounted;
  const page = mountMinionOperate({
    doc,
    fetch: historyFetch,
    navigate: () => {},
    pollMs: 0,
    stopSetTimer: () => null,
    mountAssist: (el, o) => {
      assert.equal(o.screen, "operate");
      assert.equal(o.apiBase, "/mission/api");
      mounted = mountAssist(el, { ...o, doc });
      return mounted;
    },
  });
  try {
    await page.ready;
    assert.ok(mounted, "the minion page mounted the real Agent Chat");
    await assertDrawn(slot, "minion");
  } finally {
    page.close();
    mounted?.close();
  }
});

test("Agent Chat partial reply: drawn as markdown, and a longer partial keeps the earlier text", async () => {
  (await load()).useSanitizer(standIn);
  await import("./chat-cards.mjs");
  const timers = makeFakeTimers();
  const { doc, host } = makeHost();
  let partial = { active: true, seq: 1, msg_id: "am_1", say: "**Route** found" };
  let finish = () => {};
  const fetch = async (url, init = {}) => {
    const path = new URL(String(url), "http://127.0.0.1").pathname;
    if (path === "/mission/api/assist/partial") return jsonResponse(200, partial);
    if (path === "/mission/api/assist" && init.method === "POST") return new Promise((r) => (finish = () => r(jsonResponse(200, { msg_id: "am_1", say: "done" }))));
    if (path === "/mission/api/assist") return jsonResponse(200, { messages: [] });
    return jsonResponse(404, {});
  };
  const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
  Object.assign(globalThis, { setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout });
  let panel = null;
  const shown = () => host.querySelector(".assist-partial-text")?.textContent ?? "";
  try {
    panel = mountAssist(host, { screen: "operate", fetch, doc, pollMs: 1500, now: timers.now });
    await panel.ready;
    const input = host.querySelector("textarea") ?? host.querySelector("input");
    input.value = "how do I get there";
    input.dispatch("input");
    host.querySelector("form").dispatch("submit");
    for (let i = 0; i < 30; i++) await Promise.resolve();
    await timers.advanceBy(250);
    await until(() => shown().includes("<strong>Route</strong>"), "the partial bubble goes through the renderer");
    partial = { active: true, seq: 2, msg_id: "am_1", say: `**Route** found\n\n${TABLE}` };
    await timers.advanceBy(250);
    await until(() => shown().includes("<table>"), "the longer partial is drawn");
    assert.match(shown(), /<strong>Route<\/strong> found/);
  } finally {
    finish();
    panel?.close();
    Object.assign(globalThis, real);
  }
});
