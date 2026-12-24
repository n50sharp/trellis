// The sign-in page of a group on a local network (card ax28, design ax20 section D4 "Built by ax28"). The part after the # picks what it shows: #owner and #link come from the core after an owner link, #out after
// Sign out, #cert from the Team page; anything else is the signed-out page. The page decides nothing: every right is
// the core's. It imports no other file, because only this one is open to a browser that is not signed in.

const CODE_RULE = "A code has 8 letters and digits. There is no letter O and no letter I in a code.";
const SUBTITLES = new Map([["owner", "You are the owner"], ["link", "This link does not work any more"], ["out", "Signed out"]]);

const lettersAndDigits = (s) => s.replace(/[^0-9a-z]/gi, "").slice(0, 8);

/** "k7qm r2xd" -> "K7QM-R2XD". The hyphen comes with the fifth sign: after the fourth, Backspace could not get past it. */
export function formatCode(typed) {
  const c = lettersAndDigits(typed).toUpperCase();
  return c.length > 4 ? `${c.slice(0, 4)}-${c.slice(4)}` : c;
}

/** The certificate tab of this device. An iPad says it is a Mac, but a Mac has no touch screen. */
export function deviceTab({ userAgent, maxTouchPoints }) {
  if (/iPhone|iPad/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1)) return "ios";
  return /Android/.test(userAgent) ? "android" : "windows";
}

/** A SHA-1 in the groups of eight that Windows shows; "" when it is not one. */
export function thumbprint(sha1) {
  const hex = String(sha1).replace(/[\s:]/g, "").toUpperCase();
  return /^[0-9A-F]{40}$/.test(hex) ? hex.match(/.{8}/g).join(" ") : "";
}

const realTimers = { now: () => Date.now(), setTimeout: (fn, ms) => setTimeout(fn, ms) };

export function mountSignin({ doc = document, win = window, fetch = win.fetch.bind(win), timers = realTimers } = {}) {
  const $ = (id) => doc.getElementById(id);
  const show = (id, on) => ($(id).hidden = !on);
  const root = $("signin-root");
  const code = $("code");
  const button = $("signin-btn");
  let state = "";
  let tried = false; // after the first try the answer stands in the place of the introduction
  let sending = false;
  let waitUntil = 0; // after "too many tries"

  /* ---- which screen ---- */

  function render() {
    const name = win.location.hash.slice(1);
    const changed = state !== name;
    state = name;
    const cert = state === "cert";
    const signin = !cert && state !== "owner" && state !== "link";
    const sub = (!(signin && tried) && SUBTITLES.get(state)) || "Sign in on this device";
    $("sub").textContent = sub;
    doc.title = `Kheira beta · ${cert ? "Certificate" : sub}`;
    root.classList.toggle("wide", cert);
    show("brand", !cert);
    show("owner", state === "owner");
    show("link", state === "link");
    show("signin", signin);
    show("cert-alone", cert);
    show("intro", !tried && state !== "out");
    show("out-intro", !tried && state === "out");
    $(cert ? "cert-alone" : "cert-more").append($("cert-steps"));
    for (const a of root.querySelectorAll(".back")) a.hidden = !cert;
    if (!changed) return;
    if (state === "out") $("help").open = true;
    if (state === "owner") nameThisBrowser();
    if (cert) readThumbprint();
  }

  async function nameThisBrowser() {
    try {
      const res = await fetch("/ops/owner/devices");
      if (res.status === 401 && state === "owner") {
        win.location.hash = ""; // an old #owner address: this browser is not signed in
        return;
      }
      const me = res.ok && (await res.json()).devices.find((d) => d.this_browser);
      if (!me) return;
      $("device-name").textContent = me.name;
      show("device-line", true);
    } catch {
      // the name is extra: without it the line stays away
    }
  }

  /* ---- the code ---- */

  /** wrongCode: the code itself is the trouble, so the field is marked too. */
  function say(error, { hint = "", wrongCode = false } = {}) {
    $("code-error").textContent = error;
    show("code-error", error);
    $("code-hint").textContent = hint;
    show("code-hint", hint);
    code.setAttribute("aria-invalid", String(wrongCode));
  }

  function drawButton() {
    const left = Math.ceil((waitUntil - timers.now()) / 1000);
    button.disabled = sending || left > 0;
    button.textContent = sending ? "Signing in…" : left > 0 ? `Sign in (in ${left} s)` : "Sign in";
    return left;
  }

  function countDown() {
    if (drawButton() > 0) {
      timers.setTimeout(countDown, 1000);
      return;
    }
    waitUntil = 0;
    say("");
  }

  async function signIn() {
    if (sending || waitUntil) return;
    if (lettersAndDigits(code.value).length < 8) {
      say(CODE_RULE, { wrongCode: true });
      code.focus();
      return;
    }
    sending = tried = true;
    say("");
    render();
    drawButton();
    let res = null;
    let triesLeft;
    try {
      res = await fetch("/ops/owner/signin", {
        method: "POST",
        headers: { "Content-Type": "application/json" }, // the core refuses a POST without it
        body: JSON.stringify({ code: code.value }),
        signal: AbortSignal.timeout(20_000),
      });
      if (res.status === 403) triesLeft = (await res.json()).tries_left;
    } catch {
      // no answer, or one that cannot be read: said below
    }
    if (res?.ok) {
      win.location.replace("/"); // the core sends a signed-in browser on; the button stays off until then
      return;
    }
    sending = false;
    if (!res) {
      say("Kheira did not answer. Check that this device is on the same network, then try again.");
    } else if (res.status === 410 || triesLeft === 0) {
      say(
        "This code does not work any more. A code works once and for 10 minutes, and stops after 5 wrong tries.",
        { hint: "Make a new one on a signed-in device: Team > Your devices > Add a device.", wrongCode: true },
      );
    } else if (triesLeft > 0) {
      say(`That code is not right. ${triesLeft} ${triesLeft === 1 ? "try" : "tries"} left for this code.`, { hint: CODE_RULE, wrongCode: true });
    } else if (res.status === 429) {
      say("Too many tries. Wait 1 minute, then try again.");
      waitUntil = timers.now() + (Number(res.headers.get("Retry-After")) || 60) * 1000;
      timers.setTimeout(countDown, 1000);
    } else {
      say("Kheira could not check this code. Try again in a moment.");
    }
    drawButton();
    code.focus();
  }

  code.addEventListener("input", () => {
    const typed = code.value;
    const before = lettersAndDigits(typed.slice(0, code.selectionStart)).length;
    code.value = formatCode(typed);
    // a changed value puts the caret at the end; it belongs behind the letter just typed
    if (code.value !== typed) {
      const at = before > 4 ? before + 1 : before;
      code.setSelectionRange(at, at);
    }
    if (!waitUntil) say("");
  });
  $("code-form").addEventListener("submit", (ev) => {
    ev.preventDefault();
    signIn();
  });
  $("have-code").addEventListener("click", () => {
    win.location.hash = "";
    render(); // now, not with the hashchange event: a hidden field takes no focus
    code.focus();
  });

  /* ---- the certificate ---- */

  async function readThumbprint() {
    if ($("thumb").textContent) return;
    let print = "";
    try {
      const res = await fetch("/ca.json");
      if (res.ok) print = thumbprint((await res.json()).sha1);
    } catch {
      // said on the page
    }
    $("thumb").textContent = print;
    show("thumb", print);
    show("thumb-error", !print);
  }

  const tabs = root.querySelectorAll("[role=tab]");
  function openTab(tab) {
    for (const t of tabs) {
      const on = t === tab;
      t.setAttribute("aria-selected", String(on));
      t.setAttribute("tabindex", on ? "0" : "-1"); // Tab goes to the open one, Left and Right to the others
      show(t.getAttribute("aria-controls"), on);
    }
  }
  [...tabs].forEach((tab, i) => {
    tab.addEventListener("click", () => openTab(tab));
    tab.addEventListener("keydown", (ev) => {
      const step = { ArrowLeft: -1, ArrowRight: 1 }[ev.key];
      if (!step) return;
      ev.preventDefault();
      const next = tabs[(i + step + tabs.length) % tabs.length];
      openTab(next);
      next.focus();
    });
  });
  openTab($(`tab-${deviceTab(win.navigator)}`));
  $("cert-more").addEventListener("toggle", () => {
    if ($("cert-more").open) readThumbprint();
  });

  win.addEventListener("hashchange", render);
  render();
}

if (typeof document !== "undefined") mountSignin();
