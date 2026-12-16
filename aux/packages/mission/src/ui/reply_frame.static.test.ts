// The chat frame of a reply (docs/v1.3.0/k57-reply-style.md section 4, in the harness repo): the agent's name in the bubble header,
// the turn's steps behind a closed "Steps (N)" fold instead of the "What I did" text, and Talk speaking only the outcome.
// Runs static/chat-cards.mjs and static/voice.mjs under the package test glob "src/**/*.test.ts".
import assert from "node:assert/strict";
import { test } from "node:test";
import { FakeDocument } from "../kanban/fakedom.ts";
import { createChatCards } from "../../static/chat-cards.mjs";
import { splitSentences } from "../../static/voice.mjs";

type Step = { at: string; kind: string; text: string; ok?: boolean };
type Msg = { msg_id: string; role: string; text: string; at: string; steps?: Step[] };

const NAME = "Effibit01Minion";
const at = "2026-12-16T02:00:17Z";
const st = (kind: string, text: string, ok?: boolean): Step => ({ at, kind, text, ...(ok === undefined ? {} : { ok }) });
const THREE: Step[] = [
  st("action", "clicked item e56"),
  st("result", "done", true),
  st("action", "typed into item e59"),
  st("result", "done", true),
  st("action", "clicked item e73"),
  st("result", "failed: Stale or unknown ref e73; take a new snapshot", false),
];
const DID = "\n\nWhat I did:\n1. click e56\n2. type e59 \"Jurong East\"\n3. click e73 - did not work (stale_ref: Stale or unknown ref e73; take a new snapshot\nYour Chrome add-on is 1.2.10, Kheira is 1.2.0: open Chrome's extensions page)";
const agent = (text: string, steps?: Step[]): Msg => ({ msg_id: "m1", role: "agent", text, at, ...(steps ? { steps } : {}) });

/** The chat log of one page. `header` is what Talk to calls the chat; `welcome` is the agent's name on the Welcome page. */
function page(o: { header?: string; welcome?: string; verbose?: boolean } = {}) {
  const doc = new FakeDocument();
  const gets: string[] = [];
  let redraws = 0;
  const cards = createChatCards({
    doc,
    talk: {
      whoAnswered: () => ({ name: o.header ?? "This machine", raw: "" }),
      targetForReply: () => null,
      friendlyText: (t: unknown) => String(t),
    },
    doFetch: async (url: string) => {
      gets.push(String(url));
      if (String(url).endsWith("/welcome")) return { ok: true, json: async () => ({ name: o.welcome ?? NAME }) };
      return { ok: false, json: async () => null };
    },
    base: "/mission/api",
    nowMs: () => Date.parse(at),
    errorLine: { textContent: "" },
    isVerbose: () => o.verbose !== false,
    isSending: () => false,
    redraw: () => void (redraws += 1),
    redo: () => undefined,
    applyPatch: () => undefined,
    holdLive: () => undefined,
    pollApprovals: async () => undefined,
    storage: null,
  } as never);
  const draw = (msg: Msg): any => (cards.render([msg] as never) as any[])[0];
  return {
    gets,
    redraws: () => redraws,
    /** Draws the message as the page shows it once the agent's name has arrived. */
    async show(msg: Msg) {
      draw(msg);
      for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
      const item = draw(msg);
      return {
        item,
        name: String(item.querySelector(".nm")?.textContent ?? ""),
        body: String(item.querySelector(".assist-msg-text").textContent),
        toggle: item.querySelector(".assist-steps-toggle"),
        redraw: () => draw(msg),
      };
    },
  };
}

test("pin: a reply with no name in front keeps its words and the Talk to header", async () => {
  const v = await page().show(agent("Note: the destination resolved to the Singapore street."));
  assert.equal(v.name, "This machine");
  assert.match(v.body, /^Note: the destination resolved to the Singapore street\.$/);
});

test("pin: the owner's own words are never touched", async () => {
  const msg = { ...agent(`${NAME}: why do you write this?`), role: "owner" };
  const v = await page().show(msg);
  assert.equal(v.body, `${NAME}: why do you write this?`);
});

test("pin: a reply without steps keeps its What I did text", async () => {
  const v = await page().show(agent(`Route found: 39 min${DID}`));
  assert.match(v.body, /What I did:/);
});

test("minion page: the agent's name is in the header and not in the body", async () => {
  const v = await page().show(agent(`${NAME}: Route found: 39 min via the ECP.`));
  assert.equal(v.name, NAME);
  assert.equal(v.body.trim(), "Route found: 39 min via the ECP.");
});

test("overlord page: a mission's or a machine's name in front goes to the header without asking for the Welcome name", async () => {
  const p = page({ header: "Ryzen desktop" });
  const v = await p.show(agent("Ryzen desktop: all quiet."));
  assert.equal(v.name, "Ryzen desktop");
  assert.equal(v.body.trim(), "all quiet.");
  assert.deepEqual(p.gets, []);
});

test("overlord page: the helper's own name in front goes to the header", async () => {
  const v = await page({ header: "Chat agent", welcome: "Kheira" }).show(agent("Kheira: I opened the map."));
  assert.equal(v.name, "Kheira");
  assert.equal(v.body.trim(), "I opened the map.");
});

test("the Welcome name is read once and the log is drawn again when it arrives", async () => {
  const p = page();
  await p.show(agent(`${NAME}: Route found.`));
  await p.show(agent(`${NAME}: Done.`));
  assert.deepEqual(p.gets, ["/mission/api/welcome"]);
  assert.equal(p.redraws(), 1);
});

test("the name repeated after a pre-tool sentence is removed", async () => {
  const v = await page().show(agent(`${NAME}: I'll work out the route now.\n\n${NAME}: Route found: 39 min.`));
  assert.doesNotMatch(v.body, new RegExp(NAME));
  assert.match(v.body, /I'll work out the route now\./);
  assert.match(v.body, /Route found: 39 min\./);
});

test("a turn with 3 steps shows a closed Steps (3) fold and no What I did text", async () => {
  const v = await page().show(agent(`${NAME}: Route found: 39 min${DID}`, THREE));
  assert.equal(v.toggle.textContent, "Steps (3)");
  assert.equal(v.toggle.getAttribute("aria-expanded"), "false");
  assert.equal(v.item.querySelectorAll(".assist-step").length, 0);
  assert.doesNotMatch(v.body, /What I did|click e56|stale_ref|add-on is 1\.2\.10/);
  assert.match(v.body, /Route found: 39 min/);
});

test("what follows the What I did list (a note, the add-on notice) stays", async () => {
  const v = await page().show(agent(`Route found: 39 min${DID}\n\nNote: the last step failed, so this is not done.`, THREE));
  assert.doesNotMatch(v.body, /What I did/);
  assert.match(v.body, /Note: the last step failed, so this is not done\./);
});

test("with steps turned off the page draws none, so the What I did text stays", async () => {
  const v = await page({ verbose: false }).show(agent(`Route found: 39 min${DID}`, THREE));
  assert.equal(v.toggle, null);
  assert.match(v.body, /What I did:/);
});

test("the opened fold has the failed step first, in plain words with no element refs", async () => {
  const v = await page().show(agent("Route found: 39 min", THREE));
  v.toggle.click();
  const open = v.redraw();
  assert.equal(open.querySelector(".assist-steps-toggle").getAttribute("aria-expanded"), "true");
  assert.deepEqual(
    open.querySelectorAll(".assist-step").map((e: any) => e.textContent),
    ["clicked an item", "failed: Stale or unknown; take a new snapshot", "clicked an item", "done", "typed into an item", "done"],
  );
  assert.equal(open.querySelectorAll(".assist-step")[1].classList.contains("assist-step-failed"), true);
});

test("an approval line stays with the step it belongs to and is not counted as a step", async () => {
  const steps = [st("skill", "opened skill: Turn on live flight"), st("result", "done", true), st("action", "clicked Live Flights"), st("approval", "waiting for your approval: Book the flight"), st("result", "done", true)];
  const v = await page().show(agent("All set.", steps));
  assert.equal(v.toggle.textContent, "Steps (2)");
});

test("pin: Talk splits plain sentences as before", () => {
  assert.deepEqual(splitSentences("Hello world! How are you? Fine."), ["Hello world!", "How are you?", "Fine."]);
});

test("Talk gets `Route found: 39 min` without asterisks or pipes", () => {
  const reply = "**Route found: 39 min**\n\n| Route | Time | Distance | Via |\n|---|---|---|---|\n| **Fastest** | 39 min | 37 km | ECP |\n\nShall I start navigation?";
  assert.deepEqual(splitSentences(reply), ["Route found: 39 min"]);
});

test("Talk says a table as its first line only", () => {
  assert.deepEqual(splitSentences("| Route found: 39 min | 37 km |\n|---|---|\n| Option 2 | 44 min |"), ["Route found: 39 min, 37 km"]);
  assert.deepEqual(splitSentences("Here are the routes\n| Route | Time |\n|---|---|\n| Fastest | 39 min |"), ["Here are the routes\nRoute, Time"]);
});

test("Talk speaks only the first paragraph, without the What I did list", () => {
  assert.deepEqual(splitSentences(`I set up the drive in OSIRIS: 39 min, 37 km.\n\nShall I start navigation?${DID}`), ["I set up the drive in OSIRIS: 39 min, 37 km."]);
});

test("Talk reads Markdown as words: headings, bullets, links, code, italics", () => {
  assert.deepEqual(splitSentences("### Kyiv\n- a *ballistic* strike, see [the report](https://example.com/a) in `Live Alerts`"), ["Kyiv\na ballistic strike, see the report in Live Alerts"]);
});

test("Talk leaves the agent's name out and starts at the outcome after a pre-tool sentence", () => {
  const g = globalThis as { document?: unknown };
  const before = g.document;
  g.document = { documentElement: { dataset: { agentName: NAME } } };
  try {
    assert.deepEqual(splitSentences(`${NAME}: **Route found: 39 min**`), ["Route found: 39 min"]);
    assert.deepEqual(splitSentences(`${NAME}: I'll work out the route now.\n\n${NAME}: Route found: 39 min`), ["Route found: 39 min"]);
  } finally {
    g.document = before;
  }
});

test("the page tells Talk the agent's name", async () => {
  const doc = new FakeDocument() as any;
  doc.documentElement ??= {};
  doc.documentElement.dataset ??= {};
  const cards = createChatCards({
    doc,
    talk: { whoAnswered: () => ({ name: "This machine", raw: "" }), targetForReply: () => null, friendlyText: (t: unknown) => String(t) },
    doFetch: async () => ({ ok: true, json: async () => ({ name: NAME }) }),
    base: "/mission/api",
    nowMs: () => Date.parse(at),
    errorLine: { textContent: "" },
    isVerbose: () => true,
    isSending: () => false,
    redraw: () => undefined,
    storage: null,
  } as never);
  cards.render([agent(`${NAME}: Route found.`)] as never);
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  assert.equal(doc.documentElement.dataset.agentName, NAME);
});
