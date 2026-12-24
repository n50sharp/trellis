// Chat cards: everything drawn inside the Agent Chat log (message bubbles, approval lines, plan cards, step cards).
// Specification: docs/ux/v112/r198-spec.md section 3, card 0 (a move out of the panel, no behaviour change).
// Source: moved from ./assist-panel.mjs. The panel draws the log through ONE entry point:
// createChatCards(deps).render(messages, { working, liveSteps }).
// The confirm card of destructive chat words (msg.confirm, from the server's
// assist/chat_actions.ts). It names the target and its run count; only its red button acts (POST <base>/assist/action). It never
// needs the chat model, like Approve / Deny.
// The ONE dispatcher of page actions (runPageAction). Chat words the server's
// fixed grammar read (chat_actions.ts pageActionOf) come back as {page_action, args}; the page runs them through its own control (the
// Open app form, Watch/Learn, Memory, the terminal, Plan & alerts, the Steps and New chat buttons, a machine's task list), so every check
// and approval of the button still applies. A page part may take an action first: it listens to "kheira:page-action" and calls
// preventDefault (the floating shell takes full screen and see-through that way). Mode toward fewer checks asks first, in the chat.
// Each action runs once, only while its line is fresh (a reload never runs it again). The POST answer reaches this file only as msg_id
// and say, so the action (and a1's confirm card) is read from the msg_id too (replyPayload; chat_actions.ts replyId writes it).
//
// K21 (v1.2.0): the Keep / Drop / Save card of a review ("use source code", assist/source_chat.ts; the Learn API card,
// learn/ops_review.ts) is drawn here, once (createReviewCards), as its own chat entry under the answer that names it; the add-on side
// panel ships this file and draws the same card (browser-ext scripts/build.mjs, sidepanel_review.ts). Its data and rules are the server's
// (GET <base>/assist/learn-reviews, POST <base>/assist/learn-review, assist/learn_review.ts); a refused press shows the server's sentence.
//
// The frame of an agent's reply (docs/v1.3.0/k57-reply-style.md section 4, in the harness repo): the agent's name is in the bubble
// header, and the turn's steps are a closed "Steps (N)" fold that stands in for the reply's "What I did" text. The text itself is not
// changed: voice and plain-text channels read it as the server wrote it.
//
// Plain ES module, no build. This file never writes HTML strings: text goes in through textContent, and an agent reply through
// drawReply (chat-render.mjs: markdown, sanitised to DOM nodes).

import { node } from "./page-kit.mjs";

export { node }; // talk-to.mjs imports it from here

// A server that does not serve chat-render.mjs (or an add-on build without it) keeps the chat in plain text.
const renderer = await import("./chat-render.mjs").catch(() => null);

/** Puts an agent's reply into `el`, as markdown. Every Kheira chat draws replies through this. Returns `el`. */
export function drawReply(el, text) {
  if (renderer) renderer.renderReplyInto(el, text);
  else el.textContent = text;
  return el;
}

/**
 * The "<Name>:" the server puts in front of a reply (agent-runtime default_rules.ts applyNamePrefix), taken off for the bubble,
 * whose header shows the name. The same name after a blank line goes too: the model repeats it after a sentence it said before a tool.
 */
function splitSpeaker(text, names) {
  for (const name of names) {
    const n = String(name ?? "").trim();
    if (!n || text.slice(0, n.length + 1).toLowerCase() !== `${n.toLowerCase()}:`) continue;
    const repeated = new RegExp(`(^|\\n\\n)${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:[ \\t]*`, "giu");
    return { name: text.slice(0, n.length), text: text.replace(repeated, "$1").trimStart() };
  }
  return { name: "", text };
}

/** A reply without its "What I did" list (chat/chat_turn.ts writes it for voice and plain channels); what follows the list stays. */
function withoutDidList(text) {
  return text.replace(/\n\nWhat I did:\n[\s\S]*?(?=\n\n|$)/, "");
}

/** The steps of a finished answer, one group per step (its line, then its result and approval lines), the failed steps first. */
function stepGroups(steps) {
  const groups = [];
  for (const st of steps) {
    if (groups.length > 0 && ["result", "approval", "steer"].includes(st?.kind)) groups.at(-1).push(st);
    else groups.push([st]);
  }
  const failed = (g) => g.some((st) => st?.ok === false);
  return [...groups.filter(failed), ...groups.filter((g) => !failed(g))];
}

/** A step line without the page's element refs: "clicked item e73" is "clicked an item". */
function plainStep(st) {
  return { ...st, text: String(st?.text ?? "").replace(/\bitem e\d+\b/g, "an item").replace(/\s*\b(?:ref )?e\d+\b/g, "") };
}

function clock(at) {
  const d = new Date(at);
  if (!at || Number.isNaN(d.getTime())) return "";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** Who answered, in plain words (the owner themselves, or the login the server recorded). */
function whoWords(by) {
  const v = String(by ?? "").trim();
  return !v || v === "owner" || v === "me" ? "you" : v.replace(/^human:/, "");
}

/** An approval waits at most 15 minutes. Open = still waiting and its end time (expires_at) has not passed on this page's clock. */
export function approvalIsOpen(a, nowMs) {
  if (!a || a.state !== "pending") return false;
  if (a.expires_at) {
    const ms = Date.parse(a.expires_at);
    if (Number.isFinite(ms) && nowMs >= ms) return false;
  }
  return true;
}

/** "14 minutes", "1 minute", "less than a minute": what is left, in plain words. */
function leftWords(ms) {
  if (ms < 60_000) return "less than a minute";
  const min = Math.ceil(ms / 60_000);
  return `${min} minute${min === 1 ? "" : "s"}`;
}

/** True for an Apprentice per-step check (Approve / Change / Skip / Stop). */
export function isStepAsk(a) {
  if (!a || a.kind === "plan") return false;
  if (a.kind === "step") return true;
  if (Array.isArray(a.choices) && (a.choices.includes("change") || a.choices.includes("edit"))) return true;
  return a.mode === "advisor" && (typeof a.step_text === "string" || typeof a.step === "number");
}

/** True for an Operator once-per-run start check ("Start this run on <machine>?"). */
function isOperatorStartAsk(a) {
  if (!a || a.kind === "plan" || isStepAsk(a)) return false;
  return a.mode === "operator" || (a.kind === "start" && a.mode !== "advisor");
}

/** Plain step text for the Apprentice edit box (from step_text, else stripped from "Step N of M: ..."). */
export function stepTextOf(a) {
  if (typeof a?.step_text === "string" && a.step_text !== "") return a.step_text;
  const raw = String(a?.summary || a?.label || "").trim();
  const m = /^Step\s+\d+(?:\s+of\s+\d+)?\s*:\s*(.+)$/is.exec(raw);
  return m ? m[1].trim() : raw;
}

function machineOf(msg, a) {
  const m = String(a?.machine || a?.minion || a?.node || msg?.machine || msg?.minion || "").trim();
  return m || "this machine";
}

/** The line under an approval message: the choice with who and when, the countdown while it waits, or that it ran out of time or was stopped. */
export function approvalNote(a, nowMs) {
  if (a.state === "cancelled" && a.reason) return `Cancelled: ${a.reason}`;
  if (
    a.state === "approved" ||
    a.state === "denied" ||
    a.state === "changed" ||
    a.state === "skipped" ||
    (a.state === "cancelled" && a.decided_at)
  ) {
    const t = clock(a.decided_at);
    const verb =
      a.state === "approved" ? "Approved"
        : a.state === "changed" ? (isStepAsk(a) || a.edited_text ? "Changed" : "Change requested")
        : a.state === "skipped" ? "Skipped"
        : a.state === "cancelled" ? "Cancelled"
        : isStepAsk(a) || isOperatorStartAsk(a) ? "Stopped"
        : "Denied";
    return t ? `${verb} by ${whoWords(a.decided_by)} at ${t}` : "";
  }
  if (a.state === "expired" || a.state === "timeout") return "Ran out of time. Nothing was done.";
  if (a.state === "cancelled" && a.stopped) return "Stopped. Nothing was done.";
  if (a.state === "pending" && a.expires_at) {
    const ms = Date.parse(a.expires_at);
    if (Number.isFinite(ms)) return nowMs >= ms ? "This request ran out of time. Nothing was done." : `Runs out of time in ${leftWords(ms - nowMs)}.`;
  }
  return "";
}

/** A confirm card still waits for the click (pending, and its end time has not passed on this page's clock). */
export function confirmIsOpen(c, nowMs) {
  if (!c || c.state !== "pending") return false;
  const ms = Date.parse(c.expires_at ?? "");
  return !(Number.isFinite(ms) && nowMs >= ms);
}

/** "Changi · 3 runs": what the card acts on, in plain words (the id only in the tooltip). */
export function confirmTargetLine(c) {
  const name = String(c?.target?.name ?? "");
  const runs = Number(c?.runs);
  if (!Number.isFinite(runs) || c?.verb === "remove_machine") return name;
  if (c?.verb === "restart_agents") return `${name} · ${runs === 0 ? "nothing running" : `${runs} running`}`;
  return `${name} · ${runs === 1 ? "1 run" : `${runs} runs`}`;
}

/** base64url of UTF-8 JSON (chat_actions.ts replyId) back to the object; null when it is not one. */
function fromB64url(s) {
  try {
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}

/**
 * The page action or confirm card of a chat line: its own fields (the poll's copy), else what its msg_id carries
 * ("act-<id>~p~<b64>" / "act-<id>~c~<b64>", the POST answer's copy). null: neither.
 */
export function replyPayload(msg) {
  if (msg?.confirm && typeof msg.confirm === "object") return { confirm: msg.confirm };
  if (typeof msg?.page_action === "string") return { page_action: msg.page_action, args: msg.args ?? {} };
  const m = /^act-[^~]*~([pc])~([A-Za-z0-9_-]+)$/.exec(String(msg?.msg_id ?? ""));
  if (!m) return null;
  const body = fromB64url(m[2]);
  if (m[1] === "c") return body && typeof body.action_id === "string" ? { confirm: body } : null;
  return body && typeof body.page_action === "string" ? { page_action: body.page_action, args: body.args ?? {} } : null;
}

/** A page action runs only while its line is this fresh (a reload or an old chat never runs it again). */
export const PAGE_ACTION_FRESH_MS = 2 * 60_000;
const MODE_RANK = { advisor: 0, operator: 1, supervisor: 2 };
const MODE_NAME = { advisor: "Apprentice", operator: "Operator", supervisor: "Supervisor" };
const DRAWER_NAME = { plan: "plan", audit: "audit", findings: "findings", rules: "rules" };

/**
 * The one dispatcher. Runs `page_action` with `args` on this page and answers what came of it:
 * {state: "done" | "failed" | "waiting", said} or {state: "ask", said, go, run} (a question the owner answers with a click: `run`).
 * deps = { doc, find?, findAll?, isVerbose?, sleep?, waitMs? }. find / findAll default to doc.querySelector / querySelectorAll.
 */
export function createPageActions(deps) {
  const { doc } = deps;
  const find = deps.find ?? ((sel) => doc?.querySelector?.(sel) ?? null);
  const findAll = deps.findAll ?? ((sel) => [...(doc?.querySelectorAll?.(sel) ?? [])]);
  const sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const waitMs = deps.waitMs ?? 3000;
  const done = (said) => ({ state: "done", said });
  const failed = (said) => ({ state: "failed", said });

  function fire(el, type) {
    if (!el) return;
    if (typeof el.dispatchEvent === "function") {
      const Ev = typeof Event === "function" ? Event : null;
      el.dispatchEvent(Ev ? new Ev(type, { bubbles: true }) : { type });
    }
  }
  function setValue(el, value, type) {
    el.value = value;
    fire(el, type);
  }
  /** Waits (a few seconds at most) until `ok()` holds: a form fills in after its own fetch. */
  async function until(ok) {
    for (let t = 0; t <= waitMs; t += 50) {
      if (ok()) return true;
      await sleep(50);
    }
    return ok();
  }
  const low = (v) => String(v ?? "").trim().toLowerCase();
  const shownName = (o) => String(o?.textContent ?? "").replace(/\s*\(offline\)$/, "").replace(/^This main machine \((.*)\)$/, "$1") || o?.value;
  /** Matches a typed machine name against display name, internal name, and id (case-insensitive): exact, else one unique match, else ambiguous/none. */
  function matchOption(sel, name) {
    const want = low(name);
    const opts = [...(sel?.options ?? sel?.children ?? [])].filter((o) => o.value);
    if (!want) return { opt: null, ambiguous: false };
    const keys = (o) => {
      const id = low(o.value);
      const shown = low(o.textContent).replace(/\s*\(offline\)$/, "");
      const disp = low(shownName(o));
      const host = id.replace(/^trellis-(?:m|overlord)-/, "");
      return [id, shown, disp, host];
    };
    const exact = opts.find((o) => keys(o).some((k) => k === want));
    if (exact) return { opt: exact, ambiguous: false };
    const hits = opts.filter((o) => keys(o).some((k) => k.includes(want)));
    if (hits.length === 1) return { opt: hits[0], ambiguous: false };
    return { opt: null, ambiguous: hits.length > 1 };
  }
  function optionFor(sel, name) {
    return matchOption(sel, name).opt;
  }
  /** A page part (the floating shell) may take the action: it calls preventDefault and may set detail.said. */
  function offered(page_action, args) {
    if (typeof doc?.dispatchEvent !== "function" || typeof CustomEvent !== "function") return null;
    const ev = new CustomEvent("kheira:page-action", { cancelable: true, detail: { page_action, args, said: "" } });
    doc.dispatchEvent(ev);
    return ev.defaultPrevented ? done(ev.detail.said || "Done.") : null;
  }

  const run = {
    async new_chat() {
      const b = find(".assist-new-chat");
      if (!b) return failed("New chat is not on this page.");
      b.click();
      return done("Started a new chat.");
    },
    async steps({ on }) {
      const b = find(".assist-verbose-toggle");
      if (!b) return failed("Steps are not shown on this page.");
      const now = deps.isVerbose ? deps.isVerbose() : b.getAttribute?.("aria-pressed") === "true";
      if (now !== (on === true)) b.click();
      return done(on ? "Steps are on. You see what the agent does while it works." : "Steps are off. You see only the answers.");
    },
    async show({ what }) {
      const drawer = find("#ops-drawer");
      const toggle = find("#drawer-toggle-btn");
      if (!drawer || !toggle) return failed(`The ${DRAWER_NAME[what] ?? "plan"} is on the overlord's Operation page.`);
      if (drawer.hidden) toggle.click();
      if (what !== "plan") {
        const tab = find(`.tabs-btn[data-tab="${what}"]`);
        if (!tab) return failed(`There is no ${DRAWER_NAME[what] ?? what} tab here.`);
        tab.click();
      }
      return done(`Plan & alerts is open on the ${DRAWER_NAME[what] ?? "plan"}.`);
    },
    async hide_drawer() {
      const drawer = find("#ops-drawer");
      const close = find("#drawer-close-btn");
      if (!drawer || !close || drawer.hidden) return done("Plan & alerts is closed.");
      close.click();
      return done("Plan & alerts is closed.");
    },
    async open_app({ app, machine }) {
      const toggle = find(".open-app-btn");
      if (!toggle) return failed("Open app is not on this page.");
      // v1.3.2 oa1: "open app" names no app: show the form (the toggle only while it is shut, a second press closes it) and press nothing else
      if (!app) {
        if (toggle.getAttribute?.("aria-expanded") === "false") toggle.click();
        return done("The Open app form is open. Type an address and press Open.");
      }
      const sel = find(".open-app-machine");
      const url = find(".open-app-url");
      const go = find(".open-app-open");
      if (!sel || !url || !go) return failed("Open app is not on this page.");
      if (toggle.getAttribute?.("aria-expanded") !== "true") toggle.click();
      // the form lists the machines after its own fetch
      await until(() => [...(sel.options ?? sel.children ?? [])].some((o) => o.value));
      setValue(url, app, "input");
      let opt = null;
      if (machine) {
        const res = matchOption(sel, machine);
        if (res.ambiguous) return failed(`Which machine did you mean by "${machine}"? Pick one in the Open app form.`);
        opt = res.opt;
        if (!opt) return failed(`I know no machine called "${machine}" here. The Open app form is open with ${app} filled in.`);
        if (opt.disabled) return failed(`${shownName(opt)} is offline. Nothing was opened.`);
        if (sel.value !== opt.value) setValue(sel, opt.value, "change");
      } else if (!sel.value) {
        return failed(`Which machine should open ${app}? Say it again with the machine's name after "on". The Open app form is open.`);
      }
      const name = opt ? shownName(opt) : shownName([...(sel.options ?? sel.children ?? [])].find((o) => o.value === sel.value));
      // the allow box (a host not yet allowed in this mission) is the owner's own tick: never ticked for them
      await until(() => !go.disabled);
      if (go.disabled) {
        const allow = find(".open-app-allow-text");
        return { state: "waiting", said: allow?.textContent ? `${allow.textContent} Tick the box in the Open app form, then press Open.` : "The Open app form needs one more thing from you; it is open." };
      }
      go.click();
      return done(`Asked ${name} to open it. The canvas shows it when it is up; the Open app form says if it cannot.`);
    },
    async close_app() {
      const b = find(".open-app-close");
      if (!b || b.hidden) return failed("No app is open in the canvas.");
      b.click();
      return done("Closed the app in the canvas.");
    },
    async learn_start({ name }) {
      const toggle = find(".learn-toggle");
      const panel = find(".learn-panel");
      if (!toggle || !panel) return failed("Watch/Learn is not on this page.");
      if (panel.hidden) toggle.click();
      const input = find(".learn-name");
      if (input && name) setValue(input, name, "input");
      const start = find(".learn-start-btn");
      const box = find(".learn-start");
      if (!start || start.disabled || box?.hidden) {
        const why = String(find(".learn-msg")?.textContent ?? "").trim();
        return failed(why ? `I could not start watching: ${why}` : "I could not start watching now. Open the app in the canvas first.");
      }
      start.click();
      return done(`Watching${name ? ` "${name}"` : ""}. Press Take over in the app and do the task, then say "stop learning".`);
    },
    async learn_list() {
      const panel = find(".learn-panel");
      if (!panel?.openList) return failed("Your learned skills are not on this page.");
      return done(await panel.openList());
    },
    async learn_stop() {
      const stop = find(".learn-stop");
      const rec = find(".learn-rec");
      if (!stop || !rec || rec.hidden) return failed("Nothing is being watched now.");
      stop.click();
      return done("Stopped watching. The review card shows what I saw; press Save there to keep it.");
    },
    async memory_search({ query }) {
      const toggle = find(".memory-toggle");
      if (!toggle) return failed("Memory is not on this page.");
      if (!String(toggle.className ?? "").split(" ").includes("btn-primary")) toggle.click();
      const input = find(".memory-search");
      if (input) setValue(input, query ?? "", "input");
      return done(query ? `Memory is open, searched for "${query}".` : "Memory is open.");
    },
    async minion_mode({ machine, mode }) {
      const rows = findAll(".mode-minion-row");
      if (!find(".mode-per-minion")) return failed("A machine's mode is set on the overlord's Operation page.");
      const row = rows.find((r) => low(r.querySelector?.(".mode-minion-name")?.textContent) === low(machine));
      const sel = row?.querySelector?.(".mode-minion-select");
      if (!row || !sel) return failed(`${machine} has no task in this mission, so it has no mode of its own here.`);
      const eff = String(row.querySelector?.(".mode-minion-eff")?.textContent ?? "");
      const nowMode = Object.keys(MODE_NAME).find((k) => eff.startsWith(MODE_NAME[k])) ?? "operator";
      const set = () => {
        setValue(sel, mode ?? "", "change");
        return done(mode ? `${machine} now runs as ${MODE_NAME[mode]} in this mission.` : `${machine} uses the mission's mode again.`);
      };
      // fewer checks (or back to a mission mode this page cannot rank) asks first; more checks acts at once
      const fewer = mode ? MODE_RANK[mode] > MODE_RANK[nowMode] : true;
      if (mode === nowMode && sel.value === mode) return done(`${machine} already runs as ${MODE_NAME[mode]}.`);
      if (!fewer) return set();
      return {
        state: "ask",
        said: mode ? `Let ${machine} run with fewer checks as ${MODE_NAME[mode]}? It asks you less often.` : `Let ${machine} use the mission's mode again? It may ask you less often.`,
        go: mode ? `Use ${MODE_NAME[mode]}` : "Use mission mode",
        run: async () => set(),
      };
    },
    async terminal_filter({ filter }) {
      const sel = find("#term-filter");
      if (!sel) return failed("The terminal is not on this page.");
      setValue(sel, filter === "commands" ? "commands" : "all", "change");
      return done(filter === "commands" ? "The terminal shows commands only." : "The terminal shows every tool call.");
    },
    async terminal_machine({ machine }) {
      const sel = find("#term-machine");
      if (!sel) return failed("The terminal is not on this page.");
      await until(() => [...(sel.options ?? sel.children ?? [])].some((o) => o.value));
      const opt = optionFor(sel, machine);
      if (!opt) return failed(`The terminal knows no machine called "${machine}".`);
      setValue(sel, opt.value, "change");
      return done(`The terminal shows ${shownName(opt)}.`);
    },
    async terminal_run({ command, machine }) {
      const input = find(".term-input");
      const form = find(".term-form");
      if (!input || !form) return failed("The terminal is not on this page.");
      if (machine) {
        const r = await run.terminal_machine({ machine });
        if (r.state !== "done") return r;
      }
      setValue(input, command, "input");
      if (typeof form.requestSubmit === "function") form.requestSubmit();
      else fire(form, "submit");
      return done(`\`${command}\` waits in the terminal. It runs only when you press Run there.`);
    },
    async terminal_clear() {
      const b = find(".term-clear");
      if (!b) return failed("The terminal is not on this page.");
      b.click();
      return done("The terminal list is clear. The calls stay in the history.");
    },
    async tasks_clear() {
      const b = find("#tasks-clear");
      if (!b) return failed("Clear finished is on a machine's own page.");
      if (b.disabled) return failed("There are no finished tasks to hide.");
      b.click();
      return done("The finished tasks are hidden. The history is kept.");
    },
    async tasks_older() {
      const b = find("#tasks-older");
      if (!b || b.hidden) return failed("There are no older tasks.");
      b.click();
      return done("The older tasks are shown.");
    },
    async full_screen({ on }) {
      const root = doc?.documentElement;
      if (on) {
        if (doc?.fullscreenElement) return done("Full screen is already on.");
        if (!root?.requestFullscreen) return failed("This browser cannot go full screen from the chat. Press F11.");
        try {
          await root.requestFullscreen();
          return done('Full screen is on. Say "full screen off" or press Esc to leave.');
        } catch {
          return failed("The browser did not allow full screen from the chat. Press F11.");
        }
      }
      if (!doc?.fullscreenElement || !doc.exitFullscreen) return done("Full screen is off.");
      try {
        await doc.exitFullscreen();
      } catch {
        return failed("The browser did not leave full screen. Press Esc.");
      }
      return done("Full screen is off.");
    },
    async see_through() {
      return failed("See-through works when Kheira floats over a full-screen app. That is not on this page yet.");
    },
  };

  return {
    /** Runs one page action; never throws. */
    async run(page_action, args = {}) {
      try {
        const took = offered(page_action, args);
        if (took) return took;
        const f = run[page_action];
        if (!f) return failed("This page cannot do that yet. Nothing was changed.");
        return await f(args ?? {});
      } catch (err) {
        return failed(`That did not work: ${err?.message ?? err}. Nothing was changed.`);
      }
    },
  };
}

/** The message text right after the owner's click (the next poll brings the server's own wording). */
function decidedText(msg, state) {
  if (msg.approval?.late) return msg.text;
  const a = msg.approval;
  // An approved plan keeps every step in the chat, marked with the time it was approved (the server's text says the same)
  if (a?.kind === "plan" && state === "approved" && a.summary) {
    const t = clock(a.decided_at);
    return `Approved${t ? ` at ${t}` : ""}. Running now.\n\n${String(a.summary).replace(/\s*\.+\s*$/, "")}`;
  }
  const what = String(a?.summary || a?.label || (isStepAsk(a) ? stepTextOf(a) : "") || "this").replace(/\s*\.+\s*$/, "");
  if (isStepAsk(a)) {
    if (state === "approved") return `Approved: ${what}.`;
    if (state === "changed") return a.edited_text ? `Changed by you: ${a.edited_text}. Running it instead of: ${what}.` : `Change requested: ${what}.`;
    if (state === "skipped") return `Skipped: ${what}. Going on to the next step.`;
    if (state === "denied") return `Stopped before this step: ${what}. The run ends here.`;
  }
  if (isOperatorStartAsk(a)) {
    const on = `Start this run on ${machineOf(msg, a)}`;
    if (state === "approved") return `Approved: ${on}.`;
    if (state === "denied") return `Stopped: ${on}. Nothing was run.`;
  }
  return orderText(state, what, a?.stopped === true, a?.reason);
}

function orderText(state, what, stopped = false, reason = "") {
  return state === "pending" ? `I need your approval to do this: ${what}.`
    : state === "approved" ? `Approved: ${what}.`
    : state === "denied" ? `Denied: ${what}. I did not run it.`
    : state === "changed" ? `Changing the plan: ${what}.` // a plan the owner asked to change
    : state === "cancelled" ? (reason ? `Cancelled: ${reason}` : stopped ? `Stopped: ${what}. I did not run it.` : `Cancelled: ${what}. Nothing was run.`)
    : state === "expired" || state === "timeout" ? `Ran out of time: ${what}. Nobody answered, so I did not do it.`
    : `The approval expired before it was used, so I did not run: ${what}.`;
}

/** The mission's order-card rows as chat approvals (the same request ids the Plan & approvals drawer decides). `known`: approvals just read; `shown`: the chat's messages. */
export function orderRowMessages(data, known, shown) {
  if (!data) return [];
  const list = Array.isArray(data) ? data : Array.isArray(data?.messages) ? data.messages : [];
  const have = new Set([...known, ...shown.filter((m) => !String(m?.msg_id).startsWith("ord-"))].map((m) => m?.approval?.request_id).filter(Boolean));
  const out = [];
  for (const card of list) {
    if (!String(card?.msg_id ?? "").startsWith("order:") || !Array.isArray(card.rows)) continue;
    for (const r of card.rows) {
      if (!r?.request_id || have.has(r.request_id)) continue;
      const state = ["pending", "approved", "denied", "expired"].includes(r.state) ? r.state : "pending";
      const deadline = Date.parse(r.expires_at ?? "") || 0;
      const what = typeof r.what === "string" && r.what !== "" && !r.what.startsWith("sha256:") ? r.what : "a click or typing in the app on the minion";
      const text = orderText(state, what);
      out.push({
        msg_id: `ord-${r.request_id}`,
        role: "agent",
        text,
        at: card.at ?? new Date().toISOString(),
        approval: { request_id: r.request_id, state, label: "", summary: what, kind: "", wait_s: 120, deadline, ...(r.node ? { node: r.node } : {}) },
      });
    }
  }
  return out;
}

/** K21: the words of an answer that has a review card (assist/source_chat.ts and learn/ops_review.ts reviewText both say them). */
const REVIEW_WORDS = "Keep or Drop each one";

/** K21: what came of trying one op of a review, in plain words. */
export function reviewOpResult(op) {
  const v = op.verify;
  return v.state === "works" ? "worked" : v.state === "failed" ? `did not work: ${v.detail}` : "not tried";
}

/**
 * K21: the Keep / Drop / Save cards of the reviews, the ONE copy (the chat log below and the add-on side panel, browser-ext
 * sidepanel_review.ts createSidepanelReviews, draw them). deps = { doc, doFetch, base, errorLine, redraw }.
 * under(messages): msg_id -> the card that goes right under that answer. The reviews are read (GET <base>/assist/learn-reviews) once
 * per answer that names one, and again after each press.
 */
export function createReviewCards({ doc, doFetch, base, errorLine, redraw }) {
  const deciding = new Set(); // review ids with a press on its way
  let reviews = [];
  const reviewsReadFor = new Set();
  const renaming = new Map(); // "<review id> <op id>" -> the new name being typed

  async function readReviews() {
    try {
      const res = await doFetch(`${base}/assist/learn-reviews`, { headers: { Accept: "application/json" } });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error?.message ?? `HTTP ${res.status}`);
      reviews = (data?.messages ?? []).filter((m) => m?.review);
    } catch (err) {
      errorLine.textContent = `The Keep or Drop card did not load: ${err?.message ?? err}.`;
    }
    redraw();
  }

  /** One press on a review card: the server decides (a refusal is its sentence), then the card is read again. */
  async function reviewAct(review, body) {
    if (deciding.has(review.id)) return;
    deciding.add(review.id);
    errorLine.textContent = "";
    redraw();
    try {
      const res = await doFetch(`${base}/assist/learn-review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ review_id: review.id, ...body }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) errorLine.textContent = data?.error?.message ?? `HTTP ${res.status}`;
      else if (body.action === "rename") renaming.delete(`${review.id} ${body.op_id}`);
    } catch (err) {
      errorLine.textContent = err?.message ?? String(err);
    }
    deciding.delete(review.id);
    await readReviews();
  }

  /** The review card: app name, a row per op (title, result, Keep / Drop / Rename), Save and Close; done: its result line only. */
  function reviewEntry(rm) {
    const r = rm.review;
    const item = node(doc, "div", "assist-msg assist-msg-agent assist-msg-review");
    item.dataset.review = r.state;
    item.append(node(doc, "p", "assist-msg-text assist-review-app", r.app.name));
    if (r.state !== "open") {
      item.append(node(doc, "p", "assist-approval-note assist-review-done", rm.text));
      return item;
    }
    const busy = deciding.has(r.id);
    const button = (label, cls, onClick) => {
      const b = node(doc, "button", `btn ${cls}`, label);
      b.type = "button";
      b.disabled = busy;
      b.addEventListener("click", (ev) => {
        ev.preventDefault?.();
        onClick();
      });
      return b;
    };
    const list = node(doc, "ul", "assist-review-ops");
    for (const op of r.ops) {
      const key = `${r.id} ${op.id}`;
      const li = node(doc, "li", `assist-review-op ${op.choice === "keep" ? "is-kept" : "is-dropped"}`);
      li.append(node(doc, "span", "assist-review-title", op.title), node(doc, "span", "assist-approval-note assist-review-result", reviewOpResult(op)));
      const row = node(doc, "div", "assist-approval-actions assist-review-actions");
      const keep = button("Keep", "assist-review-keep", () => void reviewAct(r, { action: "keep", op_id: op.id }));
      const drop = button("Drop", "assist-review-drop", () => void reviewAct(r, { action: "drop", op_id: op.id }));
      keep.setAttribute("aria-pressed", String(op.choice === "keep"));
      drop.setAttribute("aria-pressed", String(op.choice !== "keep"));
      const rename = button("Rename", "ghost assist-review-rename", () => {
        if (renaming.has(key)) renaming.delete(key);
        else renaming.set(key, op.title);
        redraw();
      });
      row.append(keep, drop, rename);
      li.append(row);
      if (renaming.has(key)) {
        const form = node(doc, "form", "assist-change-form assist-review-rename-form");
        const input = doc.createElement("input");
        input.type = "text";
        input.className = "assist-change-input assist-review-name";
        input.setAttribute("aria-label", `New name for ${op.title}`);
        input.value = renaming.get(key);
        input.disabled = busy;
        input.addEventListener("input", () => renaming.set(key, input.value));
        const go = node(doc, "button", "btn assist-change-send", "Rename");
        go.type = "submit";
        go.disabled = busy;
        form.append(input, go);
        form.addEventListener("submit", (ev) => {
          ev.preventDefault?.();
          void reviewAct(r, { action: "rename", op_id: op.id, name: String(input.value ?? "").trim() });
        });
        li.append(form);
      }
      list.append(li);
    }
    const foot = node(doc, "div", "assist-approval-actions assist-review-footer");
    foot.append(button("Save", "btn-primary assist-review-save", () => void reviewAct(r, { action: "save" })), button("Close", "ghost assist-review-close", () => void reviewAct(r, { action: "close" })));
    item.append(list, foot);
    return item;
  }

  function under(messages) {
    const cards = new Map();
    const shown = new Set();
    for (const msg of messages) {
      if (msg.role !== "agent" || !String(msg.text ?? "").includes(REVIEW_WORDS)) continue;
      if (!reviewsReadFor.has(msg.msg_id)) {
        reviewsReadFor.add(msg.msg_id);
        void readReviews();
      }
      // its card: the newest review begun before this answer that no earlier answer shows
      const rm = reviews.filter((m) => !shown.has(m.review.id) && String(m.at) <= String(msg.at)).sort((a, b) => String(a.at).localeCompare(String(b.at))).at(-1);
      if (rm) {
        shown.add(rm.review.id);
        cards.set(msg.msg_id, reviewEntry(rm));
      }
    }
    return cards;
  }

  return { under };
}

/**
 * The cards of one panel's chat log.
 * deps = { doc, talk, doFetch, base, nowMs, errorLine, isVerbose, isSending, redraw, redo, applyPatch, holdLive, pollApprovals }
 * talk: the names of ./talk-to.mjs (whoAnswered, targetForReply, friendlyText). holdLive: an approval just went through, so the
 * mission's lines are about to arrive. pollApprovals: read the server's own wording after a decision.
 */
export function createChatCards(deps) {
  const { doc, talk, doFetch, base, nowMs, errorLine, isVerbose, isSending, redraw, redo, applyPatch, holdLive, pollApprovals } = deps;
  const appliedIds = new Set();
  const appliedMsgs = new WeakSet();
  const deciding = new Set();
  const openFolds = new Set();
  const stepDrafts = new Map();
  const stepInputs = new Map();
  // The one dispatcher of page actions, and what each line's action came to (by msg_id)
  const pageActions = createPageActions({
    doc,
    isVerbose,
    ...(deps.find ? { find: deps.find } : {}),
    ...(deps.findAll ? { findAll: deps.findAll } : {}),
    ...(deps.sleep ? { sleep: deps.sleep } : {}),
    ...(deps.waitMs !== undefined ? { waitMs: deps.waitMs } : {}),
  });
  const pageRuns = new Map();
  const reviewCards = createReviewCards({ doc, doFetch, base, errorLine, redraw });
  const ranStore = deps.storage !== undefined ? deps.storage : (() => { try { return globalThis.sessionStorage ?? null; } catch { return null; } })();
  const RAN_KEY = "kheira.chat.pageActionsRan";
  function ranBefore(key) {
    try {
      return JSON.parse(ranStore?.getItem(RAN_KEY) ?? "[]").includes(key);
    } catch {
      return false;
    }
  }
  function markRan(key) {
    try {
      const list = JSON.parse(ranStore?.getItem(RAN_KEY) ?? "[]");
      ranStore?.setItem(RAN_KEY, JSON.stringify([...list, key].slice(-50)));
    } catch {
      /* the in-page map still runs it once */
    }
  }

  function isApplied(msg) {
    return appliedMsgs.has(msg) || (Boolean(msg?.msg_id) && appliedIds.has(msg.msg_id));
  }

  function markApplied(msg) {
    appliedMsgs.add(msg);
    if (msg?.msg_id) appliedIds.add(msg.msg_id);
  }

  function isFastReply(msg) {
    return msg?.role === "agent" && typeof msg.text === "string" && msg.text.includes("⚡ fast path");
  }

  // The agent's own name (Welcome page), read once, the first time a reply may start with it. Talk leaves it out when it speaks.
  let agentName = null;
  function readAgentName() {
    agentName = "";
    if (!doFetch) return;
    void Promise.resolve(doFetch(`${base}/welcome`, { headers: { Accept: "application/json" } }))
      .then((res) => (res.ok ? res.json() : null))
      .then((w) => {
        agentName = String(w?.name ?? "").trim();
        if (!agentName) return;
        if (doc.documentElement?.dataset) doc.documentElement.dataset.agentName = agentName;
        redraw();
      })
      .catch(() => {
        /* no name: the reply shows as the server wrote it */
      });
  }

  /** An agent's reply as its bubble shows it: the name for the header, and the words without it. */
  function shownReply(msg) {
    const text = String(msg.text ?? "");
    const named = splitSpeaker(text, [msg.agentName, talk.whoAnswered(msg).name, agentName]);
    if (!named.name && agentName === null && /^[^:\n]{1,80}:/.test(text)) readAgentName();
    return named;
  }

  /** Who answered: dot + the name the reply came with, else the friendly name (raw id only in the tooltip), + time. */
  function fromLine(msg, speaker) {
    const { name, raw } = talk.whoAnswered(msg);
    const row = node(doc, "div", "assist-msg-from at-row");
    if (raw) row.setAttribute("title", raw);
    row.append(node(doc, "span", "sd", "●"), node(doc, "span", "nm", speaker || name));
    const time = clock(msg.at);
    if (time) row.append(node(doc, "span", "t", time));
    return row;
  }
  /** The step lines as a list, one plain line each. Text only (textContent), never markup. */
  function stepsList(steps, cls) {
    const ul = node(doc, "ul", cls);
    ul.setAttribute("aria-label", "What the agent is doing");
    for (const st of steps) {
      const li = node(doc, "li", `assist-step assist-step-${st?.kind ?? "action"}${st?.ok === false ? " assist-step-failed" : ""}`, String(st?.text ?? ""));
      ul.append(li);
    }
    return ul;
  }

  /** "Steps (N)" button that opens the folded lines of a finished answer; stays open across redraws. */
  function stepsFold(msg) {
    const wrap = node(doc, "div", "assist-steps-fold");
    const groups = stepGroups(msg.steps);
    const open = openFolds.has(msg.msg_id);
    const btn = node(doc, "button", "assist-steps-toggle", `Steps (${groups.length})`);
    btn.type = "button";
    btn.setAttribute("aria-expanded", open ? "true" : "false");
    btn.addEventListener("click", (ev) => {
      ev.preventDefault?.();
      if (openFolds.has(msg.msg_id)) openFolds.delete(msg.msg_id);
      else openFolds.add(msg.msg_id);
      redraw();
    });
    wrap.append(btn);
    if (open) wrap.append(stepsList(groups.flat().map(plainStep), "assist-steps"));
    return wrap;
  }

  function renderMessage(msg) {
    const role = msg.role === "owner" ? "owner" : "agent";
    const item = node(doc, "div", `assist-msg assist-msg-${role}`);
    if (msg.unavailable) item.classList.add("assist-msg-unavailable");
    if (msg.side) item.classList.add("assist-msg-side"); // a /btw question or its answer

    const reply = role === "agent" && !msg.approval && !msg.unavailable ? shownReply(msg) : null;
    if (role === "agent" && !String(msg.msg_id ?? "").startsWith("sample-")) item.append(fromLine(msg, reply?.name));
    if (msg.side) item.append(node(doc, "span", "assist-msg-side-tag", "side note"));
    if (role === "owner" && msg.spoken) {
      item.classList.add("assist-msg-spoken");
      const mic = node(doc, "span", "assist-msg-mic", "🎙");
      mic.setAttribute("title", "Spoken");
      mic.setAttribute("aria-label", "Spoken");
      item.append(mic);
    }
    const a = role === "agent" && msg.approval && typeof msg.approval === "object" ? msg.approval : null;
    const open = a ? approvalIsOpen(a, nowMs()) : false;
    // What the agent did for this answer: drawn as the Steps fold, which then stands in for the reply's "What I did" text
    const drawsSteps = role === "agent" && !msg.approval && Array.isArray(msg.steps) && msg.steps.length > 0 && isVerbose();
    const words = reply ? (drawsSteps ? withoutDidList(reply.text) : reply.text) : (msg.text ?? "");
    const msgText =
      a && open && isOperatorStartAsk(a)
        ? `Start this run on ${machineOf(msg, a)}?`
        : a && open && isStepAsk(a) && !String(msg.text ?? "").trim()
          ? (a.step && a.steps ? `Step ${a.step} of ${a.steps}` : a.step ? `Step ${a.step}` : "Check this step before it runs.")
          : (role === "agent" ? talk.friendlyText(words) : words);
    const textEl = node(doc, "p", "assist-msg-text", msgText);
    // an approval stays plain: the owner must read exactly what they approve
    if (role === "agent" && !a && !msg.unavailable) drawReply(textEl, msgText);
    if (msg.unavailable) {
      textEl.append(" ");
      const link = node(doc, "a", "assist-welcome-link", "Set up a model");
      link.href = "welcome.html";
      textEl.append(link);
    }
    if (drawsSteps) item.append(stepsFold(msg));
    item.append(textEl);
    // A question sent while the one before it is still answered waits its turn on the server; one that never got there says so
    if (role === "owner" && (msg.queued || msg.notSent)) {
      item.classList.add(msg.notSent ? "assist-msg-notsent" : "assist-msg-queued");
      item.append(node(doc, "span", "assist-msg-queue-tag", msg.notSent ? `not sent: ${msg.notSent}` : "waiting"));
    }

    if (a) renderApproval(msg, item, a, open);

    // The POST answer's copy of a line carries its card or page action only in its msg_id
    const payload = role === "agent" && !msg.approval ? replyPayload(msg) : null;
    if (payload?.confirm && !msg.confirm) msg.confirm = payload.confirm;
    if (role === "agent" && msg.confirm && typeof msg.confirm === "object" && !msg.approval) confirmCard(msg, item);
    if (payload?.page_action) pageActionLine(msg, item, payload);

    if (role === "agent" && msg.patch && typeof msg.patch === "object" && Object.keys(msg.patch).length > 0) {
      const alreadyApplied = isApplied(msg);
      const btn = node(doc, "button", "btn assist-apply", alreadyApplied ? "Applied" : "Apply suggestion");
      btn.type = "button";
      if (alreadyApplied) {
        btn.disabled = true;
        btn.dataset.applied = "1";
      }
      btn.addEventListener("click", (ev) => {
        ev.preventDefault?.();
        if (isApplied(msg)) return;
        markApplied(msg);
        btn.textContent = "Applied";
        btn.disabled = true;
        btn.dataset.applied = "1";
        applyPatch(msg.patch);
      });
      item.append(btn);
    }

    if (isFastReply(msg)) {
      const bar = node(doc, "div", "assist-fast-bar");
      bar.append(node(doc, "span", "assist-fast-tag", "⚡ fast"));
      const redoBtn = node(doc, "button", "btn assist-redo", "Redo");
      redoBtn.type = "button";
      redoBtn.disabled = isSending();
      redoBtn.addEventListener("click", (ev) => {
        ev.preventDefault?.();
        redo(talk.targetForReply(msg));
      });
      bar.append(redoBtn);
      item.append(bar);
    }
    return item;
  }

  /** Render pending or closed approval controls inside the agent message bubble. */
  function renderApproval(msg, item, a, open) {
    item.classList.add("assist-msg-approval");
    item.dataset.approval = String(a.state ?? "");
    const note = approvalNote(a, nowMs());
    if (note) item.append(node(doc, "p", "assist-approval-note", note));
    if (!open) {
      stepDrafts.delete(a.request_id);
      stepInputs.delete(a.request_id);
      return;
    }
    const busy = deciding.has(a.request_id);
    if (a.kind === "plan") {
      const row = node(doc, "div", "assist-approval-actions");
      const approveBtn = node(doc, "button", "btn assist-approve", "Approve");
      approveBtn.type = "button";
      approveBtn.disabled = busy;
      approveBtn.addEventListener("click", (ev) => {
        ev.preventDefault?.();
        void decideApproval(msg, "approve");
      });
      const changeBtn = node(doc, "button", "btn assist-change", "Change");
      changeBtn.type = "button";
      changeBtn.disabled = busy;
      const cancelBtn = node(doc, "button", "btn assist-cancel", "Cancel");
      cancelBtn.type = "button";
      cancelBtn.disabled = busy;
      cancelBtn.addEventListener("click", (ev) => {
        ev.preventDefault?.();
        void decideApproval(msg, "cancel");
      });
      row.append(approveBtn, changeBtn, cancelBtn);
      item.append(row);

      const changeForm = node(doc, "form", "assist-change-form");
      changeForm.hidden = true;
      const changeInput = doc.createElement("input");
      changeInput.type = "text";
      changeInput.className = "assist-change-input";
      changeInput.placeholder = "What should change?";
      const sendBtn = node(doc, "button", "btn assist-change-send", "Send");
      sendBtn.type = "submit";
      sendBtn.disabled = busy;
      changeForm.append(changeInput, sendBtn);
      changeBtn.addEventListener("click", (ev) => {
        ev.preventDefault?.();
        changeForm.hidden = !changeForm.hidden;
        if (!changeForm.hidden) changeInput.focus?.();
      });
      changeForm.addEventListener("submit", (ev) => {
        ev.preventDefault?.();
        const changeNote = String(changeInput.value || "").trim();
        if (!changeNote) {
          errorLine.textContent = "Please say what should change.";
          return;
        }
        void decideApproval(msg, "change", changeNote);
      });
      item.append(changeForm);
      return;
    }

    if (isStepAsk(a)) {
      const editWrap = node(doc, "div", "assist-step-edit");
      const label = node(doc, "label", "assist-step-label", "Step text");
      const inputId = `assist-step-${String(a.request_id).replace(/[^A-Za-z0-9_-]/g, "_")}`;
      label.setAttribute("for", inputId);

      const prev = stepInputs.get(a.request_id);
      const wasFocused = Boolean(prev && doc?.activeElement === prev);
      const selStart = wasFocused ? prev.selectionStart : null;
      const selEnd = wasFocused ? prev.selectionEnd : null;

      const stepInput = doc.createElement("textarea");
      stepInput.id = inputId;
      stepInput.className = "assist-step-input";
      stepInput.rows = 2;
      stepInput.placeholder = "What should this step do?";
      stepInput.setAttribute("aria-label", "Step text");
      stepInput.disabled = busy;
      stepInput.value = stepDrafts.has(a.request_id) ? stepDrafts.get(a.request_id) : stepTextOf(a);
      stepInputs.set(a.request_id, stepInput);
      stepInput.addEventListener("input", () => {
        stepDrafts.set(a.request_id, stepInput.value);
      });
      const submitChange = () => {
        const edited = String(stepInput.value ?? "").trim();
        if (!edited) {
          errorLine.textContent = "Please say what the step should be instead.";
          stepInput.focus?.();
          return;
        }
        stepDrafts.set(a.request_id, stepInput.value);
        void decideApproval(msg, "change", edited);
      };
      stepInput.addEventListener("keydown", (ev) => {
        if ((ev?.ctrlKey || ev?.metaKey) && ev?.key === "Enter") {
          ev.preventDefault?.();
          submitChange();
        }
      });
      if (wasFocused) {
        queueMicrotask(() => {
          if (stepInput.isConnected !== false) {
            stepInput.focus?.({ preventScroll: true });
            if (typeof selStart === "number" && typeof selEnd === "number") stepInput.setSelectionRange?.(selStart, selEnd);
          }
        });
      }
      editWrap.append(label, stepInput);
      item.append(editWrap);

      const row = node(doc, "div", "assist-approval-actions assist-step-actions");
      const approveBtn = node(doc, "button", "btn assist-approve", "Approve");
      approveBtn.type = "button";
      approveBtn.disabled = busy;
      approveBtn.addEventListener("click", (ev) => {
        ev.preventDefault?.();
        void decideApproval(msg, "approve");
      });
      const changeBtn = node(doc, "button", "btn assist-change", "Change");
      changeBtn.type = "button";
      changeBtn.disabled = busy;
      changeBtn.addEventListener("click", (ev) => {
        ev.preventDefault?.();
        submitChange();
      });
      const skipBtn = node(doc, "button", "btn assist-skip", "Skip");
      skipBtn.type = "button";
      skipBtn.disabled = busy;
      skipBtn.addEventListener("click", (ev) => {
        ev.preventDefault?.();
        void decideApproval(msg, "skip");
      });
      const stopBtn = node(doc, "button", "btn assist-stop", "Stop");
      stopBtn.type = "button";
      stopBtn.disabled = busy;
      stopBtn.addEventListener("click", (ev) => {
        ev.preventDefault?.();
        void decideApproval(msg, "deny");
      });
      row.append(approveBtn, changeBtn, skipBtn, stopBtn);
      item.append(row);
      return;
    }

    const row = node(doc, "div", "assist-approval-actions");
    const pairs =
      isOperatorStartAsk(a) || a.kind === "start"
        ? [["approve", "Approve", "assist-approve"], ["deny", "Stop", "assist-stop"]]
        : [["approve", "Approve", "assist-approve"], ["deny", "Deny", "assist-deny"]];
    for (const [decision, label, cls] of pairs) {
      const b = node(doc, "button", `btn ${cls}`, label);
      b.type = "button";
      b.disabled = busy;
      b.addEventListener("click", (ev) => {
        ev.preventDefault?.();
        void decideApproval(msg, decision);
      });
      row.append(b);
    }
    item.append(row);
  }

  /** The target line, then the red button and Keep while it waits, else the outcome line. */
  function confirmCard(msg, item) {
    const c = msg.confirm;
    item.classList.add("assist-msg-confirm");
    item.dataset.confirm = String(c.state ?? "");
    const target = node(doc, "p", "assist-confirm-target", confirmTargetLine(c));
    const ids = c.target?.id ?? (Array.isArray(c.target?.ids) ? c.target.ids.join(", ") : "");
    if (ids) target.setAttribute("title", ids);
    item.append(target);
    if (!confirmIsOpen(c, nowMs())) {
      const said = c.said || (c.state === "pending" ? "This question ran out of time. Nothing was done." : "");
      if (said) item.append(node(doc, "p", "assist-approval-note assist-confirm-note", said));
      return;
    }
    const busy = deciding.has(`act:${c.action_id}`);
    const row = node(doc, "div", "assist-approval-actions assist-confirm-actions");
    const label = c.confirm_label || "Confirm";
    // ember.css .btn.danger: the red button; restore is not destructive, so it is the plain primary one
    const go = node(doc, "button", `btn assist-confirm-go ${c.danger === false ? "btn-primary" : "danger"}`, label);
    go.type = "button";
    go.disabled = busy;
    go.setAttribute("aria-label", `${label} ${c.target?.name ?? ""}`.trim());
    // ember's .btn.danger is only an outline; the card's button is solid red on every page (the Stop button's own tokens:
    // white --estop-text on --danger red, the pair ember.test.mjs checks), with no new CSS file
    if (c.danger !== false && go.style) {
      go.style.background = "var(--danger)";
      go.style.borderColor = "var(--block)";
      go.style.color = "var(--estop-text)";
    }
    go.addEventListener("click", (ev) => {
      ev.preventDefault?.();
      void decideAction(msg, "confirm");
    });
    const keep = node(doc, "button", "btn ghost assist-confirm-keep", c.keep_label || "Keep");
    keep.type = "button";
    keep.disabled = busy;
    keep.addEventListener("click", (ev) => {
      ev.preventDefault?.();
      void decideAction(msg, "keep");
    });
    row.append(go, keep);
    item.append(row);
  }

  /**
   * A line with a page action runs it once (while the line is fresh and this tab never ran it), then shows what came of
   * it under the words, or the question it asks (mode toward fewer checks) with its button and Keep.
   */
  function pageActionLine(msg, item, p) {
    const key = String(msg.msg_id ?? "").split("~")[0];
    item.classList.add("assist-msg-page-action");
    item.dataset.pageAction = p.page_action;
    let st = pageRuns.get(key);
    if (!st) {
      const at = Date.parse(msg.at ?? "");
      const fresh = Number.isFinite(at) && Math.abs(nowMs() - at) <= PAGE_ACTION_FRESH_MS;
      if (!fresh || !key || ranBefore(key)) return; // an old line: its words only
      st = { state: "running", said: "" };
      pageRuns.set(key, st);
      markRan(key);
      void pageActions.run(p.page_action, p.args).then((r) => {
        pageRuns.set(key, r);
        redraw();
      });
    }
    item.dataset.pageState = st.state;
    if (st.state === "running") return;
    if (st.state !== "ask") {
      if (st.said) item.append(node(doc, "p", `assist-approval-note assist-page-note${st.state === "failed" ? " assist-page-failed" : ""}`, st.said));
      return;
    }
    item.append(node(doc, "p", "assist-approval-note assist-page-ask", st.said));
    const row = node(doc, "div", "assist-approval-actions assist-page-actions");
    const go = node(doc, "button", "btn btn-primary assist-page-go", st.go || "Yes");
    go.type = "button";
    go.addEventListener("click", (ev) => {
      ev.preventDefault?.();
      const ask = pageRuns.get(key);
      if (ask?.state !== "ask") return;
      pageRuns.set(key, { state: "running", said: "" });
      redraw();
      void Promise.resolve(ask.run()).catch((err) => ({ state: "failed", said: `That did not work: ${err?.message ?? err}. Nothing was changed.` })).then((r) => {
        pageRuns.set(key, r);
        redraw();
      });
    });
    const keep = node(doc, "button", "btn ghost assist-page-keep", "Keep");
    keep.type = "button";
    keep.addEventListener("click", (ev) => {
      ev.preventDefault?.();
      pageRuns.set(key, { state: "kept", said: "Kept. Nothing was changed." });
      redraw();
    });
    row.append(go, keep);
    item.append(row);
  }

  /** The click on a confirm card. The only way a destructive-words card acts; the chat model is never asked. */
  async function decideAction(msg, decision) {
    const c = msg.confirm;
    const key = `act:${c?.action_id}`;
    if (!c?.action_id || !doFetch || deciding.has(key)) return;
    deciding.add(key);
    errorLine.textContent = "";
    redraw();
    try {
      const res = await doFetch(`${base}/assist/action`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action_id: c.action_id, decision }),
      });
      const data = await res.json().catch(() => null);
      if ((res.ok || res.status === 409) && data?.state) {
        msg.confirm = { ...c, state: data.state, ...(data.said ? { said: data.said } : {}), decided_at: new Date().toISOString() };
      } else if ((res.status === 404 || res.status === 405) && !data?.error?.message) {
        errorLine.textContent = "This card works in the Overlord chat or the mission's chat, not on this page.";
      } else {
        errorLine.textContent = data?.error?.message ?? `HTTP ${res.status}`;
      }
    } catch (err) {
      errorLine.textContent = err?.message ?? String(err);
    }
    deciding.delete(key);
    redraw();
    await pollApprovals();
  }

  /** Approve / Deny / Change / Cancel of an approval message: the core canvas route first, the node-local /assist/approval as fallback. */
  async function decideApproval(msg, decision, note) {
    const id = msg.approval?.request_id;
    if (!id || !doFetch || deciding.has(id)) return;
    deciding.add(id);
    errorLine.textContent = "";
    redraw();
    try {
      // The owner's decision goes first through the core canvas route (it decides as human:<login>, the only
      // principal the core lets decide an approval; the node's own aux socket is refused). Where the page has no
      // such route (a bare minion page: 404, or 405 for a POST to an unknown path) the node-local route is the fallback.
      const state =
        decision === "approve" ? "approved"
          : decision === "change" ? "changed"
          : decision === "skip" ? "skipped"
          : decision === "cancel" ? "cancelled"
          : "denied";
      const body = { decision };
      if (msg.approval.node) body.node = msg.approval.node;
      // run:<n> and plan:<id> are this node's own approvals, not core ones: the node route decides them.
      const nodeOwn = String(id).startsWith("run:") || String(id).startsWith("plan:");
      const canvas = nodeOwn ? { ok: false, status: 404 } : await doFetch(`/canvas/approvals/${encodeURIComponent(id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (canvas.ok) {
        msg.approval = { ...msg.approval, state, ...(decision === "change" && note ? { edited_text: note } : {}), decided_at: new Date().toISOString() };
        msg.text = decidedText(msg, state);
        stepDrafts.delete(id);
        stepInputs.delete(id);
        if (decision === "approve" || decision === "change" || decision === "skip") holdLive();
      } else if (canvas.status !== 404 && canvas.status !== 405 && canvas.status !== 501) {
        const errBody = await canvas.json().catch(() => null);
        errorLine.textContent = errBody?.error?.message ?? errBody?.message ?? `HTTP ${canvas.status}`;
      } else {
        const res = await doFetch(`${base}/assist/approval`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ request_id: id, decision, ...(note ? { note } : {}) }),
        });
        if (!res.ok) {
          const errBody = await res.json().catch(() => null);
          errorLine.textContent = errBody?.error?.message ?? `HTTP ${res.status}`;
        } else {
          const data = await res.json().catch(() => null);
          const done = data?.state ?? state;
          msg.approval = {
            ...msg.approval,
            state: done,
            ...(decision === "change" && note ? { edited_text: note } : {}),
            decided_at: data?.decided_at ?? new Date().toISOString(),
            ...(data?.decided_by ? { decided_by: data.decided_by } : {}),
          };
          msg.text = decidedText(msg, done);
          stepDrafts.delete(id);
          stepInputs.delete(id);
          if (done === "approved" || decision === "approve" || decision === "change" || decision === "skip") holdLive();
        }
      }
    } catch (err) {
      errorLine.textContent = err?.message ?? String(err);
    }
    deciding.delete(id);
    redraw();
    await pollApprovals();
  }

  /** The one render entry point: every node of the chat log for these messages, and while the agent works its Thinking line and steps. */
  function render(messages, { working = false, liveSteps = [] } = {}) {
    const nodes = [];
    const cards = reviewCards.under(messages);
    for (const msg of messages) {
      nodes.push(renderMessage(msg));
      const card = cards.get(msg.msg_id);
      if (card) nodes.push(card);
    }
    if (working) {
      nodes.push(node(doc, "div", "assist-thinking", "Thinking…"));
      // One short line per step under the Thinking line (hidden when the owner turned verbose off)
      if (liveSteps.length > 0 && isVerbose()) nodes.push(stepsList(liveSteps, "assist-steps assist-steps-live"));
    }
    return nodes;
  }

  return { render };
}
