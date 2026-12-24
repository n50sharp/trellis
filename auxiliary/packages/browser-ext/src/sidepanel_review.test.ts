// K21: the Keep / Drop / Save review card of "use source code" shows in the add-on side panel's chat, right under the answer that
// names it. The card is the pages' own (mission/static/chat-cards.mjs createReviewCards): build.mjs ships it into the add-on, so these
// tests build the add-on into a temp folder and draw the card with the BUILT sidepanel_review.js against a real review route server.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { handleLearnReviewHttp } from "../../mission/src/assist/learn_review.ts";
import { createSourceReviews } from "../../mission/src/assist/source_chat.ts";
import { FakeDocument, type FakeElement } from "../../mission/src/kanban/fakedom.ts";
import { type AssistChatMessage, buildChatItems } from "./sidepanel_api.ts";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const missionStatic = path.resolve(pkgRoot, "../mission/static");

const ANSWER =
  "I read the code of God's Eye View and tested each skill on the running app. From the code: 1 skill works, 1 could not be tried. The list is on the card below: Keep or Drop each one, rename if you like, then press Save. Saved skills go to this machine first, then to your other machines.";
const CHAT: AssistChatMessage[] = [
  { msg_id: "c0", role: "owner", text: "use source code ./geo", at: "2026-12-15T10:00:00.000Z" },
  { msg_id: "c1", role: "agent", text: ANSWER, at: "2026-12-15T10:00:06.000Z" },
];
const DRAFT = {
  app: { name: "God's Eye View", origin: "https://geo.test" },
  machine: "Test Rig",
  rows: [
    { id: "s-clouds", kind: "command", title: "Show clouds", outcome: "works", words: "the cloud layer came on", keep: true, change: "new", data: {}, evidence: { fields: [] } },
    { id: "s-ships", kind: "command", title: "Track ships", outcome: "unchecked", words: "it needs a ship id", keep: true, change: "new", data: {}, evidence: { fields: [] } },
  ],
  skipped: [],
  vocab: [],
  review: { id: "ops-1", ops: [{ id: "flights", title: "Flights list", takes: [], calls: 1, verify: { state: "failed", detail: "the app answered 500" }, choice: null }] },
};

/** Builds the add-on the way a release does (scripts/build.mjs), into a temp copy so it never races test/build.test.ts on dist/. */
function buildAddon(): string {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ext-k21-"));
  const pkg = path.join(tmp, "browser-ext");
  for (const d of ["scripts", "src", "static"]) fs.cpSync(path.join(pkgRoot, d), path.join(pkg, d), { recursive: true });
  fs.copyFileSync(path.join(pkgRoot, "package.json"), path.join(pkg, "package.json"));
  fs.mkdirSync(path.join(tmp, "mission/static"), { recursive: true });
  for (const f of ["chat-cards.mjs", "page-kit.mjs", "assist-status.mjs", "chat-render.mjs", "chat-render-purify.mjs"]) fs.copyFileSync(path.join(missionStatic, f), path.join(tmp, "mission/static", f));
  execFileSync(process.execPath, [path.join(pkg, "scripts/build.mjs")], { cwd: pkg, stdio: "pipe" });
  return path.join(pkg, "dist/trellis-browser-ext");
}

async function reviewServer() {
  const saves: Array<{ keep: string[] }> = [];
  const reviews = createSourceReviews({
    now: () => Date.parse("2026-12-15T10:00:05.000Z"),
    newId: () => "sr1",
    save: (async (_d: unknown, _m: unknown, picked: { keep: string[] }) => (saves.push(picked), { saved: picked.keep, updated: [], unchanged: [], ops: 0, message: "Saved Show clouds." })) as never,
  });
  reviews.begin(DRAFT as never, { session_id: "ext", pane_id: "p1", make: {} as never });
  const seen: Array<{ method: string; url: string; auth: string; body?: unknown }> = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      seen.push({ method: req.method ?? "GET", url: req.url ?? "", auth: String(req.headers.authorization ?? ""), ...(raw ? { body: JSON.parse(raw) } : {}) });
      // the route reads the body itself: hand it the same bytes again
      (req as unknown as { [Symbol.asyncIterator]: unknown })[Symbol.asyncIterator] = async function* () {
        yield Buffer.from(raw);
      };
      void handleLearnReviewHttp(reviews, req, res).then((done) => {
        if (!done) res.writeHead(404).end();
      });
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return { origin, seen, saves, posts: () => seen.filter((c) => c.method === "POST").map((c) => c.body), close: () => new Promise<void>((r) => server.close(() => r())) };
}

async function waitFor<T>(fn: () => T, what = "condition", ms = 4000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timeout waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** The side panel's chat log, drawn like sidepanel.ts renderChat: a bubble per item, and the review card right under its answer. */
async function mountPanel(dist: string, origin: string) {
  const api = (await import(pathToFileURL(path.join(dist, "sidepanel_review.js")).href)) as typeof import("./sidepanel_review.ts");
  const doc = new FakeDocument();
  const log = doc.createElement("div");
  doc.body.append(log);
  const errorLine = { textContent: "" };
  const reviews = api.createSidepanelReviews({ doc: doc as unknown as Document, node: () => ({ nodeOrigin: origin, sessionToken: "tok-1" }), errorLine, redraw: () => draw() });
  const draw = (): void => {
    log.textContent = "";
    const cards = reviews.under(CHAT);
    for (const it of buildChatItems(CHAT, { thinking: false })) {
      const bubble = doc.createElement("div");
      bubble.className = `assist-msg assist-msg-${it.role}`;
      bubble.textContent = it.text;
      log.append(bubble);
      const card = cards.get(it.key);
      if (card) log.append(card as unknown as FakeElement);
    }
  };
  draw();
  return { log, errorLine, card: () => log.querySelector(".assist-msg-review") };
}

const rowsOf = (card: FakeElement) =>
  card.querySelectorAll(".assist-review-op").map((li) => [li.querySelector(".assist-review-title")!.textContent, li.querySelector(".assist-review-result")!.textContent]);

test("K21 add-on: the build ships the one review card of the pages (chat-cards.mjs + page-kit.mjs), no copy of its own", () => {
  const dist = buildAddon();
  for (const f of ["chat-cards.mjs", "page-kit.mjs"]) {
    assert.equal(fs.readFileSync(path.join(dist, f), "utf8"), fs.readFileSync(path.join(missionStatic, f), "utf8"), `${f} is the pages' own file`);
  }
  const js = fs.readFileSync(path.join(dist, "sidepanel_review.js"), "utf8");
  assert.match(js, /from "\.\/chat-cards\.mjs"/, "the built panel loads the card from inside the add-on");
  assert.doesNotMatch(js, /\.\.\/mission\//, "nothing outside the add-on is loaded");
});

test("add-on: the build ships the chat renderer files the side panel draws agent replies with", () => {
  const dist = buildAddon();
  for (const f of ["chat-cards.mjs", "chat-render.mjs", "chat-render-purify.mjs"]) {
    assert.ok(fs.existsSync(path.join(dist, f)), `${f} is missing from the built add-on (build.mjs copy list)`);
  }
});

test("K21 add-on side panel: the review card is right under the answer with its rows, Keep / Drop / Rename, Save and Close", async () => {
  const s = await reviewServer();
  try {
    const v = await mountPanel(buildAddon(), s.origin);
    const card = await waitFor(() => v.card(), "the card is drawn");
    const entries = v.log.children;
    assert.equal(entries.length, 3, "question, answer, card");
    assert.equal(entries[2], card, "the card sits under the answer");
    assert.equal(card.querySelector(".assist-review-app")!.textContent, "God's Eye View");
    assert.deepEqual(rowsOf(card), [
      ["Show clouds", "worked"],
      ["Track ships", "not tried"],
      ["Flights list", "did not work: the app answered 500"],
    ]);
    for (const li of card.querySelectorAll(".assist-review-op")) assert.deepEqual(li.querySelectorAll("button").map((b) => b.textContent), ["Keep", "Drop", "Rename"]);
    assert.deepEqual(card.querySelector(".assist-review-footer")!.querySelectorAll("button").map((b) => b.textContent), ["Save", "Close"]);
    assert.deepEqual(s.seen.map((c) => [`${c.method} ${c.url}`, c.auth]), [["GET /mission/api/assist/learn-reviews", "Bearer tok-1"]], "read once, with the add-on's session token");
  } finally {
    await s.close();
  }
});

test("K21 add-on side panel: Keep, Rename and Save send the right POST with the session token; Keep on a failed op is refused with the sentence; a saved card has no buttons", async () => {
  const s = await reviewServer();
  try {
    const v = await mountPanel(buildAddon(), s.origin);
    await waitFor(() => v.card(), "the card is drawn");
    const op = (title: string) => v.card()!.querySelectorAll(".assist-review-op").find((li) => li.querySelector(".assist-review-title")!.textContent === title)!;
    const settled = (n: number) => s.seen.length >= n + 2 && !v.card()!.querySelectorAll("button").some((b) => b.disabled);

    let n = s.seen.length;
    op("Track ships").querySelector(".assist-review-keep")!.click();
    await waitFor(() => settled(n), "keep answered");
    assert.deepEqual(s.posts().at(-1), { review_id: "sr1", action: "keep", op_id: "s-ships" });
    assert.ok(op("Track ships").classList.contains("is-kept"));
    assert.ok(s.seen.every((c) => c.auth === "Bearer tok-1"));

    n = s.seen.length;
    op("Flights list").querySelector(".assist-review-keep")!.click();
    await waitFor(() => settled(n), "refused keep answered");
    assert.deepEqual(s.posts().at(-1), { review_id: "sr1", action: "keep", op_id: "op:flights" });
    assert.equal(v.errorLine.textContent, "That data read did not work when I tried it, so I will not save it. Drop it instead.");
    assert.ok(op("Flights list").classList.contains("is-dropped"));

    op("Show clouds").querySelector(".assist-review-rename")!.click();
    const input = op("Show clouds").querySelector(".assist-review-name") as FakeElement & { value: string };
    input.value = "Cloud layer on";
    input.dispatch("input");
    n = s.seen.length;
    op("Show clouds").querySelector(".assist-review-rename-form")!.dispatch("submit");
    await waitFor(() => s.seen.length >= n + 2 && op("Cloud layer on"), "renamed");
    assert.deepEqual(s.posts().at(-1), { review_id: "sr1", action: "rename", op_id: "s-clouds", name: "Cloud layer on" });

    n = s.seen.length;
    v.card()!.querySelector(".assist-review-save")!.click();
    await waitFor(() => s.seen.length >= n + 2 && v.card()!.dataset.review === "saved", "saved");
    assert.deepEqual(s.posts().at(-1), { review_id: "sr1", action: "save" });
    assert.deepEqual(s.saves.map((p) => p.keep).at(-1)?.sort(), ["s-clouds", "s-ships"]);
    assert.equal(v.card()!.querySelectorAll("button").length, 0, "a saved review has no buttons");
    assert.match(v.card()!.querySelector(".assist-review-done")!.textContent, /^Saved /);
  } finally {
    await s.close();
  }
});
