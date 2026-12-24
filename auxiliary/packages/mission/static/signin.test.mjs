// v1.5.0 ax28: the sign-in page of a group on a local network. The words are those of docs/v1.5.0/ax20-screens.html,
// screens 4, 6 and 7. The tests run the real signin.html (read into the fake DOM) with the real signin.mjs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { deviceTab, formatCode, mountSignin, thumbprint } from "./signin.mjs";
import { makeDoc, makeFakeTimers, makeFakeWindow, tick } from "./test-kit.mjs";

const read = (name) => readFileSync(new URL(name, import.meta.url), "utf8");
const HTML = read("./signin.html");

const UA = {
  windows: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0",
  iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1",
  mac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15",
  android: "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36",
};
const CA = { name: "Kheira (ngom-pc)", sha1: "3fa9 c1d2 0b7e 44a1 9c03 d5e6 f2a8 1b77 40ce 9d15", sha256: "7c1a 93b0" };
const THUMB = "3FA9C1D2 0B7E44A1 9C03D5E6 F2A81B77 40CE9D15";
const HELP = "Go to the main machine, the computer Kheira was installed on first. Run this there (as Administrator on Windows, with sudo on Linux):";

/** Reads our own page (well formed, no script inside) into the fake DOM. */
function loadPage(doc) {
  const text = (s) => s.replace(/\s+/g, " ").replace(/&gt;/g, ">").replace(/&lt;/g, "<").replace(/&amp;/g, "&");
  let at = doc.body;
  const body = HTML.slice(HTML.indexOf("<body>") + 6, HTML.indexOf("</body>")).replace(/<!--[\s\S]*?-->/g, "");
  for (const [, close, tag, attrs, words] of body.matchAll(/<(\/?)([a-z][a-z0-9]*)((?:\s[^>]*)?)>|([^<]+)/g)) {
    if (words !== undefined) {
      at.append(text(words));
    } else if (close) {
      assert.equal(at.tagName, tag.toUpperCase(), "signin.html is not well formed");
      at = at.parentNode;
    } else {
      const el = doc.createElement(tag);
      for (const [, k, v] of attrs.matchAll(/([\w-]+)(?:="([^"]*)")?/g)) el.setAttribute(k, text(v ?? ""));
      el.hidden = el.attrs.has("hidden");
      el.open = el.attrs.has("open");
      if (tag === "input") Object.assign(el, { value: "", setSelectionRange: (a) => (el.caret = a) });
      at.append(el);
      if (!["input", "br"].includes(tag)) at = el;
    }
  }
}

/** The parts of the tree a person sees: nothing hidden, and of a closed <details> only its summary. */
const shownChildren = (el) => el.children.filter((c) => !c.hidden && (el.tagName !== "DETAILS" || el.open || c.tagName === "SUMMARY"));
const shownText = (el) => (el.children.length ? shownChildren(el).map(shownText).join("") : el.textContent);
const shown = (el) => [el, ...shownChildren(el).flatMap(shown)];

const reply = (status, body = {}, headers = {}) => ({
  ok: status < 300,
  status,
  headers: new Headers(headers),
  json: async () => body,
});

/** answers: "METHOD path" -> an answer, a list of answers (one per call), a function, or an Error (nothing came back). */
async function open(hash = "", { answers = {}, ua = UA.windows, touch = 0 } = {}) {
  const doc = makeDoc();
  loadPage(doc);
  const calls = [];
  const gone = [];
  const win = makeFakeWindow({ navigator: { userAgent: ua, maxTouchPoints: touch } });
  win.location = {
    get hash() {
      return hash;
    },
    set hash(v) {
      hash = v;
      win.dispatchEvent("hashchange");
    },
    replace: (url) => gone.push(url),
  };
  const fetch = async (url, init = {}) => {
    const key = `${init.method ?? "GET"} ${url}`;
    calls.push({ key, headers: init.headers, body: init.body });
    let a = answers[key] ?? (key === "GET /ca.json" ? reply(200, CA) : reply(404));
    if (Array.isArray(a)) a = a.shift();
    if (typeof a === "function") a = await a();
    if (a instanceof Error) throw a;
    return a;
  };
  const timers = makeFakeTimers();
  mountSignin({ doc, win, fetch, timers });
  await tick();
  const $ = (id) => doc.getElementById(id);
  const text = () => shownText(doc.body).replace(/\s+/g, " ").trim();
  const type = (v) => {
    $("code").value = v;
    $("code").selectionStart = v.length;
    $("code").dispatch("input");
  };
  const signIn = async (code) => {
    if (code !== undefined) type(code);
    $("code-form").dispatch("submit");
    await tick();
  };
  const openHelp = async (id) => {
    $(id).open = true;
    $(id).dispatch("toggle");
    await tick();
  };
  return { doc, win, $, text, calls, gone, timers, type, signIn, openHelp, go: (h) => (win.location.hash = h) };
}

const has = (p, ...words) => {
  for (const w of words) assert.ok(p.text().includes(w), `missing "${w}" in: ${p.text()}`);
};
const hasNot = (p, ...words) => {
  for (const w of words) assert.ok(!p.text().includes(w), `"${w}" must not be in: ${p.text()}`);
};

const SIGNIN = "POST /ops/owner/signin";
const DEVICES = "GET /ops/owner/devices";

/* ---------------- becoming the owner (screen 4) ---------------- */

test("4a: #owner says you are the owner, names this browser, and Continue goes to Welcome", async () => {
  const devices = [
    { id: "a", name: "iPhone · Safari", this_browser: false },
    { id: "b", name: "Windows · Edge", this_browser: true },
  ];
  const p = await open("#owner", { answers: { [DEVICES]: reply(200, { devices }) } });
  has(
    p,
    "You are the owner",
    "This browser is now signed in. Only devices you approve can open Kheira; everybody else on the network sees a sign-in page and nothing more.",
    "This browser shows in Team > Your devices as Windows · Edge.",
    "Using a phone or another computer too?",
  );
  hasNot(p, "iPhone", "Sign in on this device");
  assert.equal(p.$("continue").tagName, "A");
  assert.equal(p.$("continue").textContent, "Continue");
  assert.equal(p.$("continue").href, "/mission/static/welcome.html");
  await p.openHelp("more-devices");
  has(p, "After setup, open Team > Your devices > Add a device. It gives a code for the new device.");
});

test("4a: without an answer about the devices the page leaves the name out", async () => {
  for (const a of [reply(404), reply(500), reply(200, { devices: [] }), new TypeError("no network")]) {
    const p = await open("#owner", { answers: { [DEVICES]: a } });
    has(p, "You are the owner", "Continue");
    hasNot(p, "This browser shows in");
  }
});

test("4a: a browser that is not signed in is not told that it is the owner", async () => {
  const p = await open("#owner", { answers: { [DEVICES]: reply(401) } });
  has(p, "Sign in on this device");
  hasNot(p, "You are the owner");
});

test("4c: #link says the link is dead, how to get a new one, and I have a code opens the code field", async () => {
  const p = await open("#link");
  has(
    p,
    "This link does not work any more",
    "An owner link works once and for 15 minutes.",
    "To get a new one, run this on the main machine (as Administrator on Windows, with sudo on Linux): trellisd setup",
    "Already signed in on another device? Then use a code instead.",
  );
  p.$("have-code").click();
  has(p, "Sign in on this device");
  hasNot(p, "This link does not work any more");
  assert.equal(p.doc.activeElement, p.$("code"));
});

/* ---------------- signed out (screen 7) ---------------- */

test("7a: signed out, with both help blocks closed; an unknown # is the same page", async () => {
  for (const hash of ["", "#mission=m-1", "#constructor"]) {
    const p = await open(hash);
    assert.equal(
      p.text(),
      "Kheira beta. Sign in on this device This Kheira has an owner. To use it here, get a code from a device that is already " +
        "signed in: Team > Your devices > Add a device. Code Sign in No signed-in device at hand? Stop the browser's warning on this device",
    );
    assert.equal(p.$("code").getAttribute("placeholder"), "____-____");
    assert.deepEqual(p.calls, []);
  }
});

test("signed out, the page shows and asks nothing about the group", async () => {
  for (const ua of Object.values(UA)) {
    const p = await open("", { ua });
    await p.openHelp("help");
    await p.openHelp("cert-more");
    hasNot(p, "ngom-pc", "1.5", "@");
    assert.deepEqual(p.calls.map((c) => c.key), ["GET /ca.json"]);
  }
  // the source of the three files is just as open
  for (const f of ["./signin.html", "./signin.mjs", "./signin.css"]) assert.doesNotMatch(read(f), /\d+\.\d+\.\d+|ngom/, f);
});

test("7b: while the code is checked the button says so and a second press sends nothing", async () => {
  let answer;
  const p = await open("", { answers: { [SIGNIN]: () => new Promise((r) => (answer = r)) } });
  await p.signIn("k7qmr2xd");
  assert.equal(p.$("signin-btn").textContent, "Signing in…");
  assert.equal(p.$("signin-btn").disabled, true);
  assert.equal(p.$("code").value, "K7QM-R2XD");
  await p.signIn();
  assert.equal(p.calls.length, 1);
  answer(reply(200, { ok: true }));
  await tick();
  assert.deepEqual(p.gone, ["/"]);
});

test("the code goes out as JSON, which the core asks for", async () => {
  const p = await open("", { answers: { [SIGNIN]: reply(200, { ok: true }) } });
  await p.signIn("K7QM-R2XD");
  assert.deepEqual(p.calls, [{ key: SIGNIN, headers: { "Content-Type": "application/json" }, body: '{"code":"K7QM-R2XD"}' }]);
});

test("7c: a wrong code keeps what was typed and says how many tries are left", async () => {
  const p = await open("", { answers: { [SIGNIN]: [reply(403, { tries_left: 4 }), reply(403, { tries_left: 1 })] } });
  await p.signIn("K7QMR2XO");
  has(
    p,
    "That code is not right. 4 tries left for this code.",
    "A code has 8 letters and digits. There is no letter O and no letter I in a code.",
  );
  assert.equal(p.$("code").value, "K7QM-R2XO");
  assert.equal(p.$("code").getAttribute("aria-invalid"), "true");
  assert.equal(p.$("signin-btn").textContent, "Sign in");
  assert.equal(p.$("signin-btn").disabled, false);
  assert.equal(p.doc.activeElement, p.$("code"));
  await p.signIn();
  has(p, "That code is not right. 1 try left for this code.");
  p.type("K7QM-R2X"); // the next code is being typed: the old answer goes
  hasNot(p, "That code is not right.");
  assert.equal(p.$("code").getAttribute("aria-invalid"), "false");
});

test("7d: a dead code, also when the last try killed it", async () => {
  for (const a of [reply(410), reply(403, { tries_left: 0 })]) {
    const p = await open("", { answers: { [SIGNIN]: a } });
    await p.signIn("K7QMR2XD");
    has(
      p,
      "This code does not work any more. A code works once and for 10 minutes, and stops after 5 wrong tries.",
      "Make a new one on a signed-in device: Team > Your devices > Add a device.",
      "No signed-in device at hand?",
    );
    assert.equal(p.$("code").value, "K7QM-R2XD");
  }
});

test("7e: too many tries: the seconds count down, then the button works again", async () => {
  const p = await open("", { answers: { [SIGNIN]: [reply(429, {}, { "Retry-After": "52" }), reply(429), reply(200)] } });
  await p.signIn("K7QMR2XD");
  has(p, "Too many tries. Wait 1 minute, then try again.", "Sign in (in 52 s)");
  assert.equal(p.$("code").getAttribute("aria-invalid"), "false"); // the code may be right
  assert.equal(p.$("signin-btn").disabled, true);
  await p.timers.advanceBy(1000);
  has(p, "Sign in (in 51 s)");
  p.type("K7QM-R2XE"); // typing does not end the wait
  await p.signIn();
  assert.equal(p.calls.length, 1);
  has(p, "Too many tries.", "Sign in (in 51 s)");
  await p.timers.advanceBy(51_000);
  hasNot(p, "Too many tries.", "(in ");
  assert.equal(p.$("signin-btn").disabled, false);
  await p.signIn();
  has(p, "Sign in (in 60 s)"); // no Retry-After: the minute of the core's rule
  await p.timers.advanceBy(60_000);
  await p.signIn();
  assert.deepEqual(p.gone, ["/"]);
});

test("7f and 7g: the way back in without a signed-in device; #out has it open", async () => {
  const lines = [
    HELP + " trellisd setup",
    "It prints an owner link that works once. Open it in a browser on that machine. Your missions, machines and settings stay as they are.",
    "Lost a device? Add --sign-out-all to sign every device out first.",
  ];
  const p = await open();
  hasNot(p, ...lines);
  await p.openHelp("help");
  has(p, ...lines);
  const out = await open("#out");
  has(
    out,
    "Signed out This device is signed out. To come back, get a new code from a signed-in device. If you have none, open the help below.",
    ...lines,
  );
  hasNot(out, "This Kheira has an owner");
});

test("7i: no answer, and an answer that is no answer", async () => {
  const p = await open("", { answers: { [SIGNIN]: [new TypeError("no network"), reply(500)] } });
  await p.signIn("K7QMR2XD");
  has(p, "Kheira did not answer. Check that this device is on the same network, then try again.");
  assert.equal(p.$("code").value, "K7QM-R2XD");
  assert.equal(p.$("signin-btn").disabled, false);
  await p.signIn();
  has(p, "Kheira could not check this code. Try again in a moment.");
});

test("a code that is not complete costs no try", async () => {
  const p = await open();
  for (const code of ["", "K7QM-R2X"]) {
    await p.signIn(code);
    has(p, "A code has 8 letters and digits. There is no letter O and no letter I in a code.");
    assert.equal(p.$("code").value, code);
  }
  assert.deepEqual(p.calls, []);
});

test("the code field: any case, the hyphen by itself, a pasted code with spaces", async () => {
  for (const [typed, want] of [
    ["k7q", "K7Q"],
    ["k7qm", "K7QM"], // no hyphen yet: Backspace could not get past it
    ["k7qmr", "K7QM-R"],
    ["K7QM-", "K7QM"],
    [" k7 qm - r2 xd ", "K7QM-R2XD"],
    ["K7QM–R2XD\n", "K7QM-R2XD"],
    ["K7QMR2XDZZ", "K7QM-R2XD"],
  ])
    assert.equal(formatCode(typed), want);

  const p = await open();
  p.type(" k7qm r2xd ");
  assert.equal(p.$("code").value, "K7QM-R2XD");
  // the browser would cut a pasted code with spaces before the page sees it
  assert.equal(p.$("code").getAttribute("maxlength"), null);
  // typed in the middle: the caret stays behind the new letter
  p.$("code").value = "K7xQM-R2";
  p.$("code").selectionStart = 3;
  p.$("code").dispatch("input");
  assert.equal(p.$("code").value, "K7XQ-MR2");
  assert.equal(p.$("code").caret, 3);
  p.$("code").value = "K7QMR";
  p.$("code").selectionStart = 5;
  p.$("code").dispatch("input");
  assert.equal(p.$("code").caret, 6);
});

/* ---------------- the certificate (screen 6) ---------------- */

test("6a: the Windows steps with the thumbprint as Windows writes it, and Back to Kheira", async () => {
  const p = await open("#cert");
  has(
    p,
    "Stop the browser's warning on this device",
    "Kheira made its own certificate, because a private network cannot get a public one. A device shows no warning once it trusts that certificate. " +
      "It can only vouch for web pages at this machine's names and at addresses of your own network, never for other sites and never for programs. " +
      "You can skip this: Kheira works, the warning comes back from time to time, and Talk (the microphone) may not work on a phone.",
    "Press Get the certificate. A file called kheira-certificate.crt is saved.",
    "Open the file. Press Install Certificate, then Current User, then Next.",
    "Choose Place all certificates in the following store, press Browse and pick Trusted Root Certification Authorities. Next, Finish.",
    `Windows asks once more and shows a thumbprint. It must be this one: ${THUMB} Press Yes only if it is the same.`,
    "Close the browser and open Kheira again. Edge and Chrome show no warning now. Firefox may need its own step: " +
      "Settings > Privacy & Security > Certificates > View Certificates… > Authorities > Import…, pick kheira-certificate.crt, " +
      'tick "Trust this CA to identify websites", press OK.',
  );
  hasNot(p, "Kheira beta", "Code", "Safari asks", "Android warns");
  const links = shown(p.doc.body).filter((e) => e.tagName === "A");
  assert.deepEqual(links.map((a) => [a.textContent, a.href]), [["Get the certificate", "/ca.crt"], ["Back to Kheira", "/"]]);
});

test("6a: no thumbprint, no Yes", async () => {
  for (const a of [reply(404), reply(200, {}), new TypeError("no network")]) {
    const p = await open("#cert", { answers: { "GET /ca.json": a } });
    has(p, "The thumbprint could not be read. Do not press Yes before you can compare it: load this page again.");
  }
});

test("6b and 6c: the steps for an iPhone and for Android, with the way to undo them", async () => {
  const ios = await open("#cert", { ua: UA.iphone });
  has(
    ios,
    "Use Safari for these steps. There are two places to confirm; the second one is easy to miss.",
    "Press Get the certificate. Safari asks to download a profile: press Allow. Go on within 8 minutes, or the phone forgets the download.",
    "Open Settings. At the top is Profile Downloaded: press it, then Install, and type your passcode. On the warning screen press Install again, then Done.",
    "Still in Settings: General > About > Certificate Trust Settings. Switch on the line that starts with Kheira.",
    "Open Kheira again in Safari. No warning now, and Talk can use the microphone.",
    "To undo: Settings > General > VPN & Device Management > Kheira > Remove Profile.",
  );
  hasNot(ios, "thumbprint");
  const android = await open("#cert", { ua: UA.android });
  has(
    android,
    'The names of the menus differ between phone makers. Search Settings for "certificate" if you do not find them. Your phone needs a screen lock (PIN, pattern or password).',
    "Press Get the certificate. The file is saved in Downloads. Opening it from the browser does not install it.",
    "Open Settings > Security & privacy > More security settings > Encryption & credentials > Install a certificate > CA certificate. On some phones the first step is called Security.",
    "Android warns that your data will not be private. Press Install anyway and pick kheira-certificate.crt.",
    'Open Kheira again in Chrome. No warning now. Android may keep a note "Network may be monitored": that is this certificate.',
    "To undo: the same menu > Trusted credentials > User > Kheira > Remove.",
  );
});

test("the tab of this device opens first", () => {
  const tab = (userAgent, maxTouchPoints = 0) => deviceTab({ userAgent, maxTouchPoints });
  assert.equal(tab(UA.windows), "windows");
  assert.equal(tab(UA.windows, 10), "windows");
  assert.equal(tab(UA.iphone, 5), "ios");
  assert.equal(tab(UA.mac, 5), "ios"); // an iPad says it is a Mac
  assert.equal(tab(UA.mac), "windows"); // no tab of its own in 1.5.0
  assert.equal(tab(UA.android, 5), "android");
});

test("the tabs: one is on, a press or the Left and Right keys move it", async () => {
  const p = await open("#cert", { ua: UA.android });
  const tabs = p.doc.body.querySelectorAll("[role=tab]");
  assert.deepEqual(tabs.map((t) => [t.tagName, t.textContent]), [["BUTTON", "Windows"], ["BUTTON", "iPhone, iPad"], ["BUTTON", "Android"]]);
  const on = () => {
    const sel = tabs.filter((t) => t.getAttribute("aria-selected") === "true");
    assert.equal(sel.length, 1);
    assert.deepEqual(tabs.map((t) => t.getAttribute("tabindex")), tabs.map((t) => (t === sel[0] ? "0" : "-1")));
    for (const t of tabs) assert.equal(p.$(t.getAttribute("aria-controls")).hidden, t !== sel[0]);
    return sel[0].textContent;
  };
  assert.equal(on(), "Android");
  for (const [key, want] of [["ArrowRight", "Windows"], ["ArrowRight", "iPhone, iPad"], ["ArrowLeft", "Windows"], ["ArrowLeft", "Android"]]) {
    const from = tabs.find((t) => t.getAttribute("aria-selected") === "true");
    assert.equal(from.dispatch("keydown", { key }).defaultPrevented, true);
    assert.equal(on(), want);
    assert.equal(p.doc.activeElement.textContent, want);
  }
  tabs[0].click();
  assert.equal(on(), "Windows");
});

test("the certificate steps on the signed-out page: no second title, no way into Kheira", async () => {
  const p = await open("", { ua: UA.iphone });
  await p.openHelp("cert-more");
  has(p, "Use Safari for these steps.", "Get the certificate");
  hasNot(p, "Back to Kheira");
  assert.equal(p.text().split("Stop the browser's warning on this device").length, 2);
  p.go("#cert");
  has(p, "Use Safari for these steps.", "Back to Kheira");
  hasNot(p, "Code");
  p.go("");
  has(p, "Code", "Use Safari for these steps.");
  hasNot(p, "Back to Kheira");
});

test("thumbprint: groups of eight in capitals, whatever the core puts between", () => {
  for (const s of [CA.sha1, THUMB, THUMB.replace(/ /g, ""), CA.sha1.replace(/ /g, ":")]) assert.equal(thumbprint(s), THUMB);
  for (const s of [undefined, "", "3FA9", 7]) assert.equal(thumbprint(s), "");
});

/* ---------------- keyboard, labels, and what the page loads ---------------- */

test("Tab reaches every control in order; every input has a label", async () => {
  const stops = (p) =>
    shown(p.doc.body)
      .filter((e) => ["A", "BUTTON", "INPUT", "SUMMARY"].includes(e.tagName) && !e.disabled && e.getAttribute("tabindex") !== "-1")
      .map((e) => (e.tagName === "INPUT" ? `[${e.id}]` : e.textContent.trim()));
  const p = await open();
  assert.deepEqual(stops(p), ["[code]", "Sign in", "No signed-in device at hand?", "Stop the browser's warning on this device"]);
  await p.openHelp("cert-more");
  assert.deepEqual(stops(p).slice(3), ["Stop the browser's warning on this device", "Windows", "Get the certificate"]);
  assert.deepEqual(stops(await open("#owner")), ["Continue", "Using a phone or another computer too?"]);
  assert.deepEqual(stops(await open("#link")), ["I have a code"]);
  assert.deepEqual(stops(await open("#cert")), ["Windows", "Get the certificate", "Back to Kheira"]);
  const labels = p.doc.body.querySelectorAll("label").map((l) => l.getAttribute("for"));
  assert.deepEqual(p.doc.body.querySelectorAll("input").map((i) => i.id), labels);
  // Enter in the field presses Sign in only when both are in one form
  assert.equal(p.$("signin-btn").getAttribute("type"), "submit");
  assert.ok(p.$("code-form").all().includes(p.$("signin-btn")) && p.$("code-form").all().includes(p.$("code")));
});

test("the page loads its two files and the theme, nothing else, and adds no colour", () => {
  const js = read("./signin.mjs");
  const css = read("./signin.css");
  assert.deepEqual(
    [...HTML.matchAll(/<(?:link|script|img)[^>]*(?:href|src)="([^"]+)"/g)].map((m) => m[1]),
    ["./theme/ember.css", "./signin.css", "./signin.mjs"],
  );
  assert.doesNotMatch(js, /\bimport\b|innerHTML|localStorage|sessionStorage/);
  assert.doesNotMatch(css, /@import|url\(|#[0-9a-f]{3,8}\b|\b(?:rgb|hsl)a?\(/i);
  assert.doesNotMatch(HTML, /\sstyle=|\son\w+=/);
  // a form without the script must not put the code into the address
  assert.doesNotMatch(HTML, /<input[^>]*\sname=/);
});
