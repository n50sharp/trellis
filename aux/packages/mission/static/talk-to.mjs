// Talk to: the Agent Chat's one "Talk to" pull-down, the list behind it and its events.
// Specification: docs/ux/v112/r198-spec.md section 3, card 0 (a move out of the panel, no behaviour change); section 3b, card C
// (R198-C1): the sync note under Talk to, the waiting marks and the kheira:mission-selected event shared with the header selector.
// Source: moved from ./assist-panel.mjs (R45, R49, R55, R57, R59, R62, R89, v1.1.1 D18 / R193).
//
// Plain ES module, no build. All text goes in through textContent; this file never writes HTML strings.

import { node } from "./chat-cards.mjs";

// R57: a node key (n_zdccf6cctgfx3lto5fz4dih5q) is never shown as a name; it only goes into title= tooltips.
const RAW_ID_RE = /\bn_[a-z0-9]{8,}\b/gi;
const UNNAMED = "Machine (unnamed)";
export function friendly(name) {
  const n = String(name ?? "").replace(/ agent$/, "").trim();
  if (!n || /^n_[a-z0-9]{8,}$/i.test(n)) return UNNAMED;
  return n.replace(RAW_ID_RE, UNNAMED);
}
// v1.1.1 D18 (R193): the Talk to entry of the chat with no mission
const OVERLORD = "Overlord";
/** R193: a name from the node, shown as is; a node key inside it is never shown. */
function plainName(v, fallback) {
  return String(v ?? "").trim().replace(RAW_ID_RE, UNNAMED) || fallback;
}
export function handleOf(label) {
  return String(label).toLowerCase().replace(/\s+/g, "-");
}

/** The name a machine or the mission agent goes by in the list, the placeholder and above its replies. */
export const targetLabel = (t) => (t.kind === "mission" ? "Mission agent" : friendly(t.label ?? t.name));

/**
 * R198-C1 (r198-spec.md 3b): the one event that keeps the page's mission and Talk to together. detail = {missionId, source}, source one of
 * 'picker' (the header list), 'talk-to' (this pull-down), 'chat-words' (the chat's words) or 'chip' (the needs-you chip). Whoever sends it
 * has already done its own half; a listener ignores the events it sent itself, so nothing loops.
 */
export const MISSION_SELECTED = "kheira:mission-selected";
/** R198-C1: Talk to tells the page which missions wait for the owner (detail = {missions: [{missionId, name}]}); the needs-you chip draws it. */
export const MISSIONS_WAITING = "kheira:missions-waiting";

/** R198-C1: the window the page's parts talk on (the document's), or null where there is none (a test without one). */
export function pageBus(doc) {
  const w = doc?.defaultView ?? (typeof window !== "undefined" ? window : null);
  return w && typeof w.addEventListener === "function" && typeof w.dispatchEvent === "function" ? w : null;
}

/** R198-C1: send kheira:mission-selected on that window. */
export function announceMission(bus, missionId, source) {
  if (!bus || typeof CustomEvent !== "function") return;
  bus.dispatchEvent(new CustomEvent(MISSION_SELECTED, { detail: { missionId: String(missionId || ""), source } }));
}

const lastChild = (el) => el?.lastElementChild ?? el?.children?.[el.children.length - 1] ?? null;

/**
 * The "Talk to" state of one panel.
 * deps = { doc, doFetch, base, nowMs, row, hint, showSelect, screen, missionId, missionName, openChat, redraw, onPick, onDrawn, onPicked }
 * row / hint: the panel's two elements this draws into; showSelect(select) puts a new pull-down in the row. screen() and missionId() are
 * read live. openChat(id, name): the owner picked another mission ("" = Overlord). onPick(agent): a choice was made, before it is drawn;
 * onPicked(): after, for a real agent. onDrawn(): the list was drawn. redraw(): draw the chat log again.
 */
export function createTalkTo(deps) {
  const { doc, doFetch, base, nowMs, row: talkRow, hint: talkHint, showSelect, openChat, redraw: draw, onPick, onDrawn: drawMentionHint, onPicked: pollApprovals } = deps;
  const mid = () => deps.missionId();
  let lastAgentsAt = -Infinity;
  let bannerShown = false;
  // D21: one plain line under the picker while the mission has no task agents, so the helper being alone is explained
  const TALK_EMPTY_HINT = "No task agents yet - they appear when the mission's tasks start";
  let agentList = [];
  // R49 + R55: the Mission agent and every online machine's own agent (GET assist/talk). Picked, they answer through the
  // assist POST with `to`, so their replies come back in the same shared history as the helper's.
  let assistTargets = [];
  let overlordInfo = null;
  let offlineTargets = []; // R57: machines that are down: listed dimmed, never selectable
  // v1.1.1 D18 (R193): GET assist/talk's `talk` list (Overlord, open missions, other machines), or null from a node that sends none (a minion
  // until card D20): then the older picker (helper, Mission agent, machines, task agents) is drawn as before.
  let talkList = null;
  // R193: the plain name of the mission whose chat this is (the page's mission, or the one picked in Talk to); never its id
  let missionLabel = String(deps.missionName ?? "").trim();
  let talkTo = null; // null = chat helper, else an agent of GET chat/agents (a real task of the mission)
  // R198-C1: the page's window (events to and from the header selector and the needs-you chip)
  const bus = pageBus(doc);
  let waitingSig = null;

  // ---- R45: Talk to ----
  function agentLabel(a) {
    return `${a.name}: ${a.title} (${a.running ? "running" : a.state})`;
  }

  // The minion page mounts this panel with no mission: the agents are this machine's own tasks (GET minion/agents) and an
  // instruction goes to POST minion/steer. On the overlord a missing mission just hides the picker (that route answers 404).
  let minionAgents = false;
  const talkReady = () => !!mid() || minionAgents || assistTargets.length > 0 || (talkList?.length ?? 0) > 0;

  const selectedOffline = () =>
    !!talkTo?.assist && talkTo.kind === "machine" && (talkList ? !talkList.some((e) => e.kind === "machine" && e.to === talkTo.to && e.online) : !assistTargets.some((t) => t.to === talkTo.to));
  /** R193: the name of the chat shown now: the mission's, else the Overlord's. */
  function chatName() {
    return mid() ? missionLabel || "Mission" : plainName(talkList?.find((e) => e.kind === "overlord")?.name, OVERLORD);
  }

  function offlineBanner() {
    const b = node(doc, "div", "at-banner");
    b.setAttribute("role", "status");
    b.append(node(doc, "span", "", `${targetLabel(talkTo)} went offline — messages can't reach it; its replies stop until it's back. `));
    const link = node(doc, "button", "at-switch", "Switch to helper");
    link.type = "button";
    link.addEventListener("click", (ev) => {
      ev.preventDefault?.();
      pickTalk(null);
      draw();
    });
    b.append(link);
    return b;
  }

  /**
   * v1.1.1 D18 (R193, Cheng 10 Dec: "the agent chat should have overlord, the mission chats (one for each mission that not yet achieve or
   * deleted), the other machine agents chat."): ONE pull-down 'Talk to' with exactly those entries, each by its plain name (no id in a label
   * or a tooltip, no task entries: the Task agents group of old runs is gone). A mission entry opens that mission's chat (its history, its
   * step lines; a message there goes to it); Overlord is the chat with no mission; a machine entry talks to that machine's own agent.
   */
  function drawTalkList() {
    const missions = talkList.filter((e) => e.kind === "mission" && typeof e.mission_id === "string" && e.mission_id);
    const machines = talkList.filter((e) => e.kind === "machine" && typeof e.to === "string" && e.to);
    const opt = (value, text, disabled = false) => {
      const o = node(doc, "option", "", text);
      o.value = value;
      if (disabled) o.disabled = true;
      return o;
    };
    const opts = [opt("overlord", plainName(talkList.find((e) => e.kind === "overlord")?.name, OVERLORD))];
    // the page's own mission stays shown by its name when the list has it not (achieved, or not loaded yet): the chat shown is that one
    if (mid() && !missions.some((e) => e.mission_id === mid())) opts.push(opt(`mission:${mid()}`, missionLabel || "This mission"));
    // R198-C1: a mission that waits for the owner says so in the list (r198-needs-you.png)
    for (const e of missions) {
      const o = opt(`mission:${e.mission_id}`, `${plainName(e.name, "Unnamed mission")}${e.waiting ? " · waiting for you" : ""}`);
      if (e.waiting) o.className = "at-opt-waiting";
      opts.push(o);
    }
    for (const e of machines) opts.push(opt(e.to, e.online ? plainName(e.name, UNNAMED) : `${plainName(e.name, UNNAMED)} - offline`, !e.online));
    // R62: a picked machine that left the list stays shown (offline) with the banner
    const keptMachine = talkTo?.assist && talkTo.kind === "machine" && !machines.some((e) => e.to === talkTo.to) ? talkTo : null;
    if (keptMachine) opts.push(opt(keptMachine.to, `${plainName(keptMachine.label ?? keptMachine.name, UNNAMED)} - offline`, true));
    const currentVal = talkTo?.assist && talkTo.kind === "machine" ? talkTo.to : mid() ? `mission:${mid()}` : "overlord";
    const sel = node(doc, "select", "at-select");
    sel.setAttribute("aria-label", "Talk to");
    sel.append(...opts);
    sel.value = currentVal;
    sel.addEventListener("change", () => {
      const v = String(sel.value);
      if (v === "overlord") {
        if (mid()) void openChat("", "");
        else pickTalk(null);
      } else if (v.startsWith("mission:")) {
        const id = v.slice("mission:".length);
        if (id === mid()) pickTalk(null);
        else void openChat(id, missions.find((e) => e.mission_id === id)?.name ?? "");
        // R198-C1 (3b row 3): a mission chat picked here moves the page to that mission too; the page's handler keeps this chat
        const page = pageMission();
        if (!page || page.id !== id) announceMission(bus, id, "talk-to");
        drawSync();
      } else {
        const e = machines.find((x) => x.to === v);
        if (!e || !e.online) return;
        const name = plainName(e.name, UNNAMED);
        pickTalk({ to: e.to, name, label: name, kind: "machine", assist: true, online: true });
      }
    });
    const sig = JSON.stringify(["r193", currentVal, opts.map((o) => [o.value, o.textContent, o.disabled])]);
    // R59: a poll that changes nothing never rebuilds the pull-down (it snapped an open list shut)
    if (talkRow.dataset?.sig !== sig || !talkRow.querySelector?.(".at-select")) {
      showSelect(sel);
      if (talkRow.dataset) talkRow.dataset.sig = sig;
    } else {
      // R198-C1: the list is unchanged but the owner's last choice may not have landed (the page moved the chat first): show the chat shown
      const shown = talkRow.querySelector?.(".at-select");
      if (shown && shown.value !== currentVal) shown.value = currentVal;
    }
    talkRow.hidden = false;
    talkHint.hidden = true;
    talkHint.textContent = "";
    drawWaitingBadge();
    drawSync();
    drawMentionHint();
  }

  /** R198-C1: the mission the page shows (the header selector's value and name), or null on a page without one (the minion). */
  function pageMission() {
    const picker = doc?.getElementById?.("mission-picker");
    if (!picker) return null;
    return { id: String(picker.value ?? ""), name: String(picker.dataset?.missionName ?? "").trim() };
  }
  const missionNameOf = (id) => plainName(talkList?.find((e) => e.kind === "mission" && e.mission_id === id)?.name, "");
  const machineChat = () => (talkTo?.assist && talkTo.kind === "machine" ? plainName(talkTo.label ?? talkTo.name, UNNAMED) : "");

  /**
   * R198-C1 (3b "Sync note"): one line under Talk to. Same mission: green dot, "Chat and page are on the same mission: X". Different:
   * amber dot, "Talking to Overlord · mission page: X", then the inline link "Back to X's chat" while X has a chat in Talk to.
   */
  function drawSync() {
    let line = talkRow.querySelector?.(".at-sync") ?? null;
    const page = talkList ? pageMission() : null;
    if (!page || !page.id || talkRow.hidden) {
      line?.remove?.();
      return;
    }
    const chatMachine = machineChat();
    const same = !chatMachine && mid() === page.id;
    const pageName = page.name || missionNameOf(page.id) || "this mission";
    const chatLabel = chatMachine || (mid() ? missionNameOf(mid()) || missionLabel || "Mission" : chatName());
    const canGoBack = !same && talkList.some((e) => e.kind === "mission" && e.mission_id === page.id);
    const sig = JSON.stringify([same, pageName, chatLabel, canGoBack]);
    if (!line) line = node(doc, "p", "at-sync");
    if (lastChild(talkRow) !== line) talkRow.append(line);
    if (line.dataset.sig === sig) return;
    line.dataset.sig = sig;
    line.dataset.sync = same ? "same" : "diverged";
    line.className = `at-sync ${same ? "at-sync-same" : "at-sync-diverged"}`;
    const dot = node(doc, "span", "at-sync-dot");
    dot.setAttribute("aria-hidden", "true");
    if (same) {
      line.replaceChildren(dot, node(doc, "span", "", "Chat and page are on the same mission: "), node(doc, "b", "", pageName));
      return;
    }
    const parts = [dot, node(doc, "span", "", "Talking to "), node(doc, "b", "", chatLabel), node(doc, "span", "", " · mission page: "), node(doc, "b", "", pageName)];
    if (canGoBack) {
      // review fix in 3b: the way back is an inline text link, not a toolbar button
      const back = node(doc, "button", "at-sync-back", `Back to ${pageName}'s chat`);
      back.type = "button";
      back.addEventListener("click", (ev) => {
        ev?.preventDefault?.();
        const id = pageMission()?.id;
        if (!id) return;
        if (id === mid()) pickTalk(null);
        else void openChat(id, pageName);
      });
      parts.push(back);
    }
    line.replaceChildren(...parts);
  }

  /** R198-C1: the closed pull-down carries "N waiting" while a mission other than the chat shown waits for the owner. */
  function drawWaitingBadge() {
    const field = talkRow.querySelector?.(".at-field");
    if (!field) return;
    const onMission = !machineChat() && mid();
    const n = (talkList ?? []).filter((e) => e.kind === "mission" && e.waiting && !(onMission && e.mission_id === mid())).length;
    let badge = field.querySelector?.(".at-waiting") ?? null;
    if (!n) {
      if (badge) badge.hidden = true;
      return;
    }
    if (!badge) {
      badge = node(doc, "span", "at-waiting");
      field.append(badge);
    }
    badge.hidden = false;
    if (badge.textContent !== `${n} waiting`) badge.textContent = `${n} waiting`;
  }

  /** R198-C1: the missions that wait for the owner go to the page (its needs-you chip) whenever that set changes. */
  function sendWaiting() {
    if (!bus || !talkList || typeof CustomEvent !== "function") return;
    const missions = talkList
      .filter((e) => e.kind === "mission" && e.waiting && typeof e.mission_id === "string" && e.mission_id)
      .map((e) => ({ missionId: e.mission_id, name: plainName(e.name, "Unnamed mission") }));
    const sig = JSON.stringify(missions);
    if (sig === waitingSig) return;
    waitingSig = sig;
    bus.dispatchEvent(new CustomEvent(MISSIONS_WAITING, { detail: { missions } }));
  }

  // R198-C1: the page moved (header list, chip, the chat's words, a mission that ended): the page's handler already opened the chat it
  // wants; here the note is drawn again. Talk to's own event is ignored (no loop). A panel that was replaced stops listening.
  function onMissionSelected(ev) {
    if (talkRow.isConnected === false) {
      bus?.removeEventListener?.(MISSION_SELECTED, onMissionSelected);
      return;
    }
    if (ev?.detail?.source === "talk-to") return;
    if (talkList && !talkRow.hidden) drawSync();
  }
  bus?.addEventListener?.(MISSION_SELECTED, onMissionSelected);

  function drawTalk() {
    if (!talkReady()) {
      talkRow.hidden = true;
      talkRow.replaceChildren();
      talkHint.hidden = true;
      talkHint.textContent = "";
      drawMentionHint();
      return;
    }
    if (talkList) return drawTalkList();
    const mission = assistTargets.filter((t) => t.kind === "mission");
    const online = assistTargets.filter((t) => t.kind !== "mission");
    // R62: the owner's choice stays visible when a refresh returns a list without it (shown offline / kept as is)
    const keptMachine = talkTo?.assist && talkTo.kind === "machine" && ![...online, ...offlineTargets].some((t) => t.to === talkTo.to) ? talkTo : null;
    const keptMission = talkTo?.assist && talkTo.kind === "mission" && !mission.some((t) => t.to === talkTo.to) ? talkTo : null;
    if (keptMission) mission.push(keptMission);
    const hasMachines = online.length + offlineTargets.length > 0 || !!keptMachine;
    if (!mid() && !hasMachines && mission.length === 0) {
      // the minion page: only this machine's helper, one selected pill
      const pill = node(doc, "span", "btn assist-talk-chip at-opt sel assist-talk-on", "Chat agent ✓");
      pill.setAttribute("aria-label", "Talking to Chat agent");
      talkRow.replaceChildren(pill);
      if (talkRow.dataset) talkRow.dataset.sig = "";
    } else {
      // R89: ONE native pull-down labelled 'Talk to', every entry '<agent name> (<machine name>)'
      const opt = (value, text, tip, disabled = false) => {
        const o = node(doc, "option", "", text);
        o.value = value;
        if (tip) o.setAttribute("title", tip);
        if (disabled) o.disabled = true;
        return o;
      };
      const formatEntry = (agent, machine) => {
        const a = String(agent || "Chat agent").trim() || "Chat agent";
        const m = String(machine || "").trim();
        return m ? `${a} (${m})` : a;
      };
      const rawOverlordMachine = String(overlordInfo?.machine_name || mission.find((t) => t.machine_name)?.machine_name || "").trim();
      const overlordMachine = rawOverlordMachine ? friendly(rawOverlordMachine) : "";
      const currentVal = talkTo?.assist && talkTo.kind === "machine"
        ? talkTo.to
        : talkTo?.assist && talkTo.kind === "mission"
          ? "mission"
          : talkTo
            ? `task:${talkTo.to}`
            : "helper";
      const sel = node(doc, "select", "at-select");
      sel.setAttribute("aria-label", "Talk to");
      const opts = [opt("helper", formatEntry(overlordInfo?.agent_name, overlordMachine))];
      for (const t of mission) {
        const m = String(t.machine_name || "").trim();
        const label = formatEntry(t.agent_name || targetLabel(t), m ? friendly(m) : overlordMachine);
        opts.push(opt("mission", t.recommended ? `${label} (recommended)` : label));
      }
      for (const t of online) {
        opts.push(opt(t.to, formatEntry(t.agent_name, targetLabel(t)), t.node));
      }
      for (const t of offlineTargets) {
        opts.push(opt(t.to, `${formatEntry(t.agent_name, targetLabel(t))} - offline`, t.node, true));
      }
      if (keptMachine) {
        opts.push(opt(keptMachine.to, `${formatEntry(keptMachine.agent_name, targetLabel(keptMachine))} - offline`, keptMachine.node, true));
      }
      sel.append(...opts);
      const taskOpts = [];
      if (agentList.length) {
        const g = node(doc, "optgroup", "at-optgroup");
        g.setAttribute("label", "Task agents");
        for (const a of agentList) {
          const m = a.machine_name
            ? friendly(a.machine_name)
            : a.machine === "main"
              ? (overlordMachine || "main machine")
              : a.node
                ? labelOfNode(a.node) !== UNNAMED ? labelOfNode(a.node) : friendly(a.node)
                : friendly(a.name);
          const ag = typeof a.agent_name === "string" && a.agent_name.trim()
            ? friendly(a.agent_name.trim())
            : typeof a.name === "string" && a.name.trim() && a.name !== a.node && a.name !== a.machine_name && a.name !== "main machine" && a.name !== "not started yet"
              ? friendly(a.name.trim())
              : "Chat agent";
          const o = opt(`task:${a.to}`, `${formatEntry(ag, m)} - ${a.running ? "running" : a.state}`, a.title);
          taskOpts.push(o);
        }
        g.append(...taskOpts);
        sel.append(g);
      }
      sel.value = currentVal;
      sel.addEventListener("change", () => {
        const v = String(sel.value);
        if (v === "helper") pickTalk(null);
        else if (v === "mission") pickTalk({ ...mission[0], assist: true });
        else if (v.startsWith("task:")) pickTalk(agentList.find((a) => `task:${a.to}` === v) ?? null);
        else {
          const t = [...online, ...offlineTargets].find((x) => x.to === v);
          if (!t || offlineTargets.includes(t)) return;
          pickTalk({ ...t, assist: true });
        }
      });
      const allOpts = [...opts, ...taskOpts];
      const sig = JSON.stringify([currentVal, allOpts.map((o) => [o.value, o.textContent, o.disabled, o.parentNode?.getAttribute?.("label") ?? ""])]);
      // R59 fix: a poll that changes nothing must not rebuild the pull-down (it snapped an open list shut)
      if (talkRow.dataset?.sig !== sig || !talkRow.querySelector?.(".at-select")) {
        showSelect(sel);
        if (talkRow.dataset) talkRow.dataset.sig = sig;
      }
    }
    talkRow.hidden = false;
    talkHint.textContent = agentList.length === 0 && mid() ? TALK_EMPTY_HINT : "";
    talkHint.hidden = !(agentList.length === 0 && mid());
    drawMentionHint();
  }

  // R57: the friendly name of a machine node, from the picker's lists
  function labelOfNode(id) {
    const t = [...assistTargets, ...offlineTargets].find((x) => x.node === id);
    return t ? targetLabel(t) : UNNAMED;
  }

  function friendlyText(text) {
    return String(text).replace(RAW_ID_RE, (id) => labelOfNode(id));
  }

  function targetForReply(msg) {
    const list = [...assistTargets, ...offlineTargets];
    if (msg?.to) {
      return list.find((t) => t.to === msg.to) ?? { to: msg.to, assist: true };
    }
    if (msg?.agentName) {
      const want = friendly(msg.agentName);
      const hit = list.find((t) => targetLabel(t) === want || t.name === msg.agentName || t.node === msg.agentName);
      if (hit) return hit;
    }
    const text = String(msg?.text ?? "");
    return (
      list.find(
        (t) =>
          text.startsWith(`${targetLabel(t)}:`) ||
          (t.name && text.startsWith(`${t.name}:`)) ||
          (t.node && (text.startsWith(`${t.node}:`) || text.startsWith(`${t.node} agent:`))),
      ) ?? null
    );
  }

  /** Who answered a line of the chat: its friendly name, and the node key for the tooltip only. */
  function whoAnswered(msg) {
    let name = msg.agentName ? friendly(msg.agentName) : "";
    let raw = "";
    if (!name) {
      const hit = targetForReply(msg);
      // R193: a mission's line, or any reply once the node sends the Talk to list, is named by its chat (the mission, or the Overlord)
      name = hit ? targetLabel(hit) : msg?.mission_line || talkList ? chatName() : "Chat agent";
      raw = hit?.node ?? "";
    } else {
      raw = [...assistTargets, ...offlineTargets].find((t) => targetLabel(t) === name)?.node ?? "";
    }
    return { name, raw };
  }

  async function loadTargets() {
    if (!doFetch) return;
    const forMission = mid();
    try {
      const res = await doFetch(`${base}/assist/talk${mid() ? `?mission_id=${encodeURIComponent(mid())}` : ""}`, { headers: { Accept: "application/json" } });
      if (forMission !== mid() || !res.ok) return;
      const data = await res.json();
      overlordInfo = data?.overlord && typeof data.overlord === "object" ? data.overlord : null;
      assistTargets = (Array.isArray(data?.targets) ? data.targets : []).filter((t) => typeof t?.to === "string" && t.to !== "" && typeof t?.name === "string");
      offlineTargets = (Array.isArray(data?.offline) ? data.offline : []).filter((t) => typeof t?.to === "string" && t.to !== "" && typeof t?.name === "string");
      // R193: the Talk to list, when the node sends it (the overlord); kinds other than the three are never drawn
      talkList = Array.isArray(data?.talk) ? data.talk.filter((e) => ["overlord", "mission", "machine"].includes(e?.kind) && typeof e?.name === "string") : null;
      if (mid() && talkList) {
        const shown = talkList.find((e) => e.kind === "mission" && e.mission_id === mid());
        if (shown?.name) missionLabel = String(shown.name).trim();
      }
      sendWaiting();
      // R62: the owner's choice is never dropped by a refresh; a machine missing from both lists shows the offline banner
      if (selectedOffline() !== bannerShown) draw();
    } catch {
      // keep the list we have
    }
  }

  function pickTalk(agent) {
    talkTo = agent;
    onPick(agent);
    drawTalk();
    if (agent) {
      lastAgentsAt = -Infinity;
      void pollApprovals();
    }
  }

  async function loadAgents(quiet) {
    lastAgentsAt = nowMs();
    await loadTargets();
    if (!doFetch || (!mid() && deps.screen() !== "operate")) return drawTalk();
    const forMission = mid();
    try {
      const res = await doFetch(mid() ? `${base}/${encodeURIComponent(mid())}/chat/agents` : `${base}/minion/agents`, { headers: { Accept: "application/json" } });
      if (forMission !== mid()) return drawTalk();
      if (!res.ok) {
        if (!mid()) minionAgents = false;
        return drawTalk();
      }
      if (!mid()) minionAgents = true;
      const data = await res.json();
      agentList = (Array.isArray(data?.agents) ? data.agents : []).filter((a) => typeof a?.to === "string" && a.to !== "");
      if (talkTo) {
        const fresh = agentList.find((a) => a.to === talkTo.to);
        if (fresh) talkTo = fresh;
      }
    } catch {
      // keep the list we have
    }
    drawTalk();
  }

  /** The offline banner for the chat log while the picked machine is down, else null. */
  function banner() {
    bannerShown = selectedOffline();
    return bannerShown ? offlineBanner() : null;
  }

  /** The panel now shows another mission's chat (the mission id has already changed): the old choice and lists do not carry over. */
  function reset(name) {
    missionLabel = mid() ? String(name || talkList?.find((e) => e.kind === "mission" && e.mission_id === mid())?.name || "").trim() : "";
    minionAgents = false;
    agentList = [];
    talkTo = null;
  }

  return {
    /** null = chat helper */
    get current() {
      return talkTo;
    },
    /** The machines and the Mission agent that are online. */
    get targets() {
      return assistTargets;
    },
    /** A minion page with its own tasks to steer. */
    get minionAgents() {
      return minionAgents;
    },
    /** When the lists were last asked for (-Infinity: ask now). */
    get loadedAt() {
      return lastAgentsAt;
    },
    load: loadAgents,
    pick: pickTalk,
    reset,
    banner,
    whoAnswered,
    targetForReply,
    friendlyText,
  };
}
