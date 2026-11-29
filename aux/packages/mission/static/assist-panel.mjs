// Shared Agent Chat assistant panel for mission-setup, team, and operate pages (T205).
// Specification references:
// - specs/015-ui-flow/spec.md design decision 4 (overlord-assist no-tools session), scenario 2
// - specs/015-ui-flow/tasks.md 'HTTP shapes' (GET/POST /mission/api/assist) and 'Assist patches'
//
// Plain ES module, no build. All text goes in through textContent; this file never writes HTML strings.

const API_BASE = "/mission/api";

const SAMPLE_MESSAGES = {
  mission: [
    {
      msg_id: "sample-m1",
      role: "agent",
      text: "Ask me to draft your objective, sub objectives, roles, or systems.",
      at: "",
    },
  ],
  team: [
    {
      msg_id: "sample-t1",
      role: "agent",
      text: "Ask how many agents to add or how to name your team members.",
      at: "",
    },
  ],
  operate: [
    {
      msg_id: "sample-o1",
      role: "agent",
      text: "Ask about mission progress, current stage, or next steps.",
      at: "",
    },
  ],
};

function node(doc, tag, cls, text) {
  const e = doc.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined && text !== null && text !== "") e.textContent = String(text);
  return e;
}

const MINION_TTL_MS = 10000;

function buildAssistUrl(base, screen, missionId) {
  const qs = new URLSearchParams();
  qs.set("screen", screen || "mission");
  if (missionId) qs.set("mission_id", missionId);
  return `${base}/assist?${qs.toString()}`;
}

/**
 * Mount the Agent Chat assistant panel into `el`.
 * opts = { screen, missionId?, getForm?, applyPatch?, fetch?, doc?, apiBase?, pollMs? }
 * pollMs (default 1500, 0 = off): while the agent works, or an approval waits for the owner, the panel asks for
 * approval messages (msg.approval) so Approve / Deny show up in the chat before the answer arrives.
 * idlePollMs (default 0 = off; the Operation page sets it): keep asking while the owner has typed nothing, so a mission
 * step that waits for the owner shows up in the chat by itself. On the operate screen with a mission, the confirmations
 * of that mission's order card (the minions' pane actions the overlord's own pane controller never announces) are chat
 * approvals too.
 */
export function mountAssist(el, opts = {}) {
  const doc = opts.doc ?? el.ownerDocument;
  const base = opts.apiBase ?? API_BASE;
  const doFetch = opts.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  let screen = opts.screen ?? "mission";
  let missionId = opts.missionId ?? "";
  let customSessionId = null;
  function currentSessionId() {
    return customSessionId || `assist-${screen || "mission"}${missionId ? `-${missionId}` : ""}`;
  }
  let sending = false;
  let waiting = false;
  let hasLoadedOnce = false;
  let userScrolledUp = false;
  let lastMsgSignature = "";
  let messages = [];
  const appliedIds = new Set();
  const appliedMsgs = new WeakSet();
  const pollMs = typeof opts.pollMs === "number" ? opts.pollMs : 1500;
  const idlePollMs = typeof opts.idlePollMs === "number" && opts.idlePollMs > 0 ? opts.idlePollMs : 0;
  let pollTimer = null;
  // D24: another screen's agent turn is running (the server says so with the history)
  let remoteWorking = false;
  const deciding = new Set();

  function isApplied(msg) {
    return appliedMsgs.has(msg) || (Boolean(msg?.msg_id) && appliedIds.has(msg.msg_id));
  }

  function markApplied(msg) {
    appliedMsgs.add(msg);
    if (msg?.msg_id) appliedIds.add(msg.msg_id);
  }

  el.classList.add("assist-panel", "card");

  const header = node(doc, "div", "assist-header");
  const titleWrap = node(doc, "h3", "assist-title");
  titleWrap.append(node(doc, "span", "assist-title-text", "Agent Chat "));
  const dot = node(doc, "span", "assist-dot assist-dot-ok", "●");
  dot.dataset.status = "ok";
  dot.setAttribute("aria-label", "Ready");
  titleWrap.append(dot);

  const sampleTag = node(doc, "span", "sample-tag", "Sample data");
  sampleTag.hidden = true;
  const newChatBtn = node(doc, "button", "btn assist-new-chat", "New chat");
  newChatBtn.type = "button";
  newChatBtn.setAttribute("aria-label", "New chat");
  header.append(titleWrap, sampleTag, newChatBtn);

  // R45: "Talk to" picker: the chat helper (default) or a task agent of the selected mission.
  const talkRow = node(doc, "div", "assist-talk");
  talkRow.setAttribute("role", "radiogroup");
  talkRow.setAttribute("aria-label", "Talk to");
  talkRow.hidden = true;
  // D21: one plain line under the picker while the mission has no task agents, so the helper being alone is explained
  const TALK_EMPTY_HINT = "No task agents yet - they appear when the mission's tasks start";
  const talkHint = node(doc, "p", "assist-talk-hint");
  talkHint.hidden = true;
  let agentList = [];
  // R49 + R55: the Mission agent and every online machine's own agent (GET assist/talk). Picked, they answer through the
  // assist POST with `to`, so their replies come back in the same shared history as the helper's.
  let assistTargets = [];
  let talkTo = null; // null = chat helper, else an agent of GET chat/agents (a real task of the mission)
  let offerResume = null; // { text, agent } after a not-running refusal
  const resumeRow = node(doc, "div", "assist-resume");
  resumeRow.hidden = true;

  const log = node(doc, "div", "assist-log");
  log.setAttribute("aria-live", "polite");

  const newMsgChip = node(doc, "button", "assist-new-messages", "New messages ↓");
  newMsgChip.type = "button";
  newMsgChip.hidden = true;

  const suggestionsRow = node(doc, "div", "assist-suggestions");
  suggestionsRow.hidden = true;

  const errorLine = node(doc, "p", "assist-error");
  errorLine.setAttribute("aria-live", "polite");

  const form = node(doc, "form", "assist-form");
  const input = node(doc, "textarea", "assist-input");
  input.rows = 1;
  input.setAttribute("rows", "1");
  input.placeholder = "Ask how to fill this in…";
  input.setAttribute("autocomplete", "off");
  input.setAttribute("aria-label", "Ask agent");
  input.setAttribute("aria-haspopup", "listbox");
  input.setAttribute("aria-expanded", "false");
  input.value = "";

  const sendBtn = node(doc, "button", "btn assist-send", "Send");
  sendBtn.type = "submit";
  const mentionList = node(doc, "ul", "assist-mention-list");
  mentionList.setAttribute("role", "listbox");
  mentionList.setAttribute("aria-label", "Agents");
  mentionList.hidden = true;
  form.append(mentionList, input, sendBtn);

  el.replaceChildren(header, talkRow, talkHint, log, newMsgChip, suggestionsRow, errorLine, resumeRow, form);
  el.dataset.assistMounted = "1";

  function resizeInput() {
    if (!input.style) return;
    input.style.height = "auto";
    if (typeof input.scrollHeight === "number" && input.scrollHeight > 0) {
      input.style.height = `${input.scrollHeight}px`;
    }
  }

  function renderSuggestions(list) {
    const items = Array.isArray(list) ? list : [];
    if (items.length === 0) {
      suggestionsRow.replaceChildren();
      suggestionsRow.hidden = true;
      return;
    }
    const chips = items.map((entry) => {
      const label = typeof entry === "string" ? entry : entry?.label ?? entry?.text ?? "";
      const text = typeof entry === "string" ? entry : entry?.text ?? entry?.label ?? "";
      const chip = node(doc, "button", "assist-suggestion-chip", label);
      chip.type = "button";
      chip.addEventListener("click", (ev) => {
        ev.preventDefault?.();
        input.value = text;
        resizeInput();
        input.focus?.();
      });
      return chip;
    });
    suggestionsRow.replaceChildren(...chips);
    suggestionsRow.hidden = false;
  }

  if (Array.isArray(opts.suggestions) && opts.suggestions.length > 0) {
    renderSuggestions(opts.suggestions);
  }

  function isNearBottom() {
    const sh = log.scrollHeight;
    const ch = log.clientHeight;
    if (typeof sh !== "number" || typeof ch !== "number") return true;
    if (sh <= ch) return true;
    const st = typeof log.scrollTop === "number" ? log.scrollTop : 0;
    return sh - ch - st <= 24;
  }

  function scrollToBottom() {
    const sh = log.scrollHeight;
    log.scrollTop = typeof sh === "number" && sh > 0 ? sh : 1e9;
    userScrolledUp = false;
    newMsgChip.hidden = true;
  }

  log.addEventListener("scroll", () => {
    if (isNearBottom()) {
      userScrolledUp = false;
      newMsgChip.hidden = true;
    } else {
      userScrolledUp = true;
    }
  });

  newMsgChip.addEventListener("click", (ev) => {
    ev.preventDefault?.();
    scrollToBottom();
  });

  function setStatus(status) {
    dot.dataset.status = status;
    dot.className = `assist-dot assist-dot-${status}`;
    dot.setAttribute("aria-label", status === "wait" ? "Thinking" : status === "error" ? "Error" : "Ready");
  }

  function renderMessage(msg) {
    const role = msg.role === "owner" ? "owner" : "agent";
    const item = node(doc, "div", `assist-msg assist-msg-${role}`);
    if (msg.unavailable) item.classList.add("assist-msg-unavailable");

    if (role === "agent" && msg.agentName) item.append(node(doc, "span", "assist-msg-from", msg.agentName));
    const textEl = node(doc, "p", "assist-msg-text", msg.text ?? "");
    if (msg.unavailable) {
      textEl.append(" ");
      const link = node(doc, "a", "assist-welcome-link", "Set up a model");
      link.href = "welcome.html";
      textEl.append(link);
    }
    item.append(textEl);

    if (role === "agent" && msg.approval && typeof msg.approval === "object") {
      item.classList.add("assist-msg-approval");
      item.dataset.approval = String(msg.approval.state ?? "");
      if (msg.approval.state === "pending") {
        const row = node(doc, "div", "assist-approval-actions");
        const busy = deciding.has(msg.approval.request_id);
        for (const [decision, label, cls] of [["approve", "Approve", "assist-approve"], ["deny", "Deny", "assist-deny"]]) {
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
    }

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
        opts.applyPatch?.(msg.patch);
      });
      item.append(btn);
    }
    return item;
  }

  function draw(forceScroll = false) {
    const wasAtBottom = !userScrolledUp && isNearBottom();
    const sig = `${messages.length}:${messages[messages.length - 1]?.msg_id ?? ""}:${waiting ? 1 : 0}:${remoteWorking ? 1 : 0}`;
    const hasNew = sig !== lastMsgSignature;
    lastMsgSignature = sig;

    const nodes = messages.map(renderMessage);
    if (waiting || remoteWorking) {
      nodes.push(node(doc, "div", "assist-thinking", "Thinking…"));
    }
    log.replaceChildren(...nodes);

    if (!hasLoadedOnce || forceScroll) {
      hasLoadedOnce = true;
      scrollToBottom();
    } else if (hasNew) {
      if (wasAtBottom) {
        scrollToBottom();
      } else {
        newMsgChip.hidden = false;
      }
    } else if (wasAtBottom) {
      scrollToBottom();
    }

    sendBtn.disabled = sending;
  }

  /** Approve / Deny of an approval message: the core canvas route first, the node-local /assist/approval as fallback. */
  async function decideApproval(msg, decision) {
    const id = msg.approval?.request_id;
    if (!id || !doFetch || deciding.has(id)) return;
    deciding.add(id);
    errorLine.textContent = "";
    draw();
    try {
      // The owner's decision goes first through the core canvas route (it decides as human:<login>, the only
      // principal the core lets decide an approval; the node's own aux socket is refused). Where the page has no
      // such route (a bare minion page: 404, or 405 for a POST to an unknown path) the node-local route is the fallback.
      const state = decision === "approve" ? "approved" : "denied";
      const body = { decision };
      if (msg.approval.node) body.node = msg.approval.node;
      const canvas = await doFetch(`/canvas/approvals/${encodeURIComponent(id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (canvas.ok) {
        msg.approval = { ...msg.approval, state };
        if (String(msg.msg_id).startsWith("ord-")) msg.text = orderText(state, msg.approval.summary);
      } else if (canvas.status !== 404 && canvas.status !== 405 && canvas.status !== 501) {
        const errBody = await canvas.json().catch(() => null);
        errorLine.textContent = errBody?.error?.message ?? errBody?.message ?? `HTTP ${canvas.status}`;
      } else {
        const res = await doFetch(`${base}/assist/approval`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ request_id: id, decision }),
        });
        if (!res.ok) {
          const errBody = await res.json().catch(() => null);
          errorLine.textContent = errBody?.error?.message ?? `HTTP ${res.status}`;
        } else {
          const data = await res.json().catch(() => null);
          msg.approval = { ...msg.approval, state: data?.state ?? state };
        }
      }
    } catch (err) {
      errorLine.textContent = err?.message ?? String(err);
    }
    deciding.delete(id);
    draw();
    await pollApprovals();
  }

  /** Takes the approval messages of the server history into the log (new ones added, known ones updated). */
  async function pollApprovals() {
    if (!doFetch) return;
    try {
      const res = await doFetch(buildAssistUrl(base, screen, missionId), { headers: { Accept: "application/json" } });
      if (!res.ok) return;
      const data = await res.json();
      const fresh = Array.isArray(data?.messages) ? data.messages.filter((m) => m?.approval) : [];
      for (const m of await orderRowMessages(fresh)) fresh.push(m);
      let changed = false;
      const rw = data?.working === true && !waiting;
      if (rw !== remoteWorking) {
        remoteWorking = rw;
        changed = true;
      }
      // R44: lines another screen (or the agent) added show here without a reload; ours keep their place
      const rest = Array.isArray(data?.messages) ? data.messages.filter((m) => m?.msg_id && !m.approval) : [];
      for (const m of rest) {
        if (messages.some((x) => x.msg_id === m.msg_id)) continue;
        const mine = m.role === "owner" ? messages.find((x) => String(x.msg_id).startsWith("local-") && x.text === m.text) : null;
        if (mine) {
          mine.msg_id = m.msg_id;
          continue;
        }
        messages.push(m);
        changed = true;
      }
      if (changed) messages.sort((x, y) => String(x.at ?? "").localeCompare(String(y.at ?? "")));
      for (const m of fresh) {
        const i = messages.findIndex((x) => x.msg_id === m.msg_id);
        if (i < 0) {
          messages.push(m);
          changed = true;
        } else if (messages[i].approval?.state !== m.approval.state || messages[i].text !== m.text) {
          // the owner just decided here: a poll that still reads the old pending row must not bring the buttons back
          if (m.approval.state === "pending" && messages[i].approval?.state && messages[i].approval.state !== "pending") continue;
          messages[i] = m;
          changed = true;
        }
      }
      if (await pollAgent()) changed = true;
      if (changed) draw();
    } catch {
      // the next poll tries again
    }
    void loadAgents(true);
    schedulePoll();
  }

  function schedulePoll() {
    if (pollTimer || !pollMs || !doFetch) return;
    const pending = messages.some((m) => m?.approval?.state === "pending");
    if (!waiting && !remoteWorking && !pending && !talkTo && !idlePollMs) return;
    pollTimer = setTimeout(() => {
      pollTimer = null;
      void pollApprovals();
    }, waiting || remoteWorking || pending || talkTo ? pollMs : idlePollMs);
    pollTimer.unref?.();
  }

  function orderText(state, what) {
    return state === "pending" ? `I need your approval to do this: ${what}.`
      : state === "approved" ? `Approved: ${what}.`
      : state === "denied" ? `Denied: ${what}. I did not run it.`
      : `The approval expired before it was used, so I did not run: ${what}.`;
  }

  /** The mission's order-card rows as chat approvals (the same request ids the Plan & approvals drawer decides). */
  async function orderRowMessages(known) {
    if (screen !== "operate" || !missionId || !doFetch) return [];
    try {
      const res = await doFetch(`${base}/${encodeURIComponent(missionId)}/chat`, { headers: { Accept: "application/json" } });
      if (!res.ok) return [];
      const data = await res.json();
      const list = Array.isArray(data) ? data : Array.isArray(data?.messages) ? data.messages : [];
      const have = new Set([...known, ...messages.filter((m) => !String(m?.msg_id).startsWith("ord-"))].map((m) => m?.approval?.request_id).filter(Boolean));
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
    } catch {
      return [];
    }
  }

  // ---- R45: Talk to ----
  function agentLabel(a) {
    return `${a.name}: ${a.title} (${a.running ? "running" : a.state})`;
  }

  // The minion page mounts this panel with no mission: the agents are this machine's own tasks (GET minion/agents) and an
  // instruction goes to POST minion/steer. On the overlord a missing mission just hides the picker (that route answers 404).
  let minionAgents = false;
  const talkReady = () => !!missionId || minionAgents || assistTargets.length > 0;

  function drawTalk() {
    if (!talkReady()) {
      talkRow.hidden = true;
      talkRow.replaceChildren();
      talkHint.hidden = true;
      talkHint.textContent = "";
      return;
    }
    const chips = [{ agent: null, label: "Chat helper" }, ...assistTargets.map((t) => ({ agent: { ...t, assist: true }, label: t.recommended ? `${t.name} (recommended)` : t.name })), ...agentList.map((a) => ({ agent: a, label: agentLabel(a) }))].map(({ agent, label }) => {
      const on = (talkTo?.to ?? null) === (agent?.to ?? null);
      const b = node(doc, "button", on ? "btn assist-talk-chip assist-talk-on" : "btn assist-talk-chip", label);
      b.type = "button";
      b.setAttribute("role", "radio");
      b.setAttribute("aria-checked", on ? "true" : "false");
      if (agent) b.dataset.to = agent.to;
      b.addEventListener("click", (ev) => {
        ev.preventDefault?.();
        pickTalk(agent);
      });
      return b;
    });
    const lead = node(doc, "span", "assist-talk-lead", "Talk to");
    talkRow.replaceChildren(lead, ...chips);
    talkRow.hidden = false;
    talkHint.textContent = agentList.length === 0 && missionId ? TALK_EMPTY_HINT : "";
    talkHint.hidden = !(agentList.length === 0 && missionId);
  }

  async function loadTargets() {
    if (!doFetch) return;
    const forMission = missionId;
    try {
      const res = await doFetch(`${base}/assist/talk${missionId ? `?mission_id=${encodeURIComponent(missionId)}` : ""}`, { headers: { Accept: "application/json" } });
      if (forMission !== missionId || !res.ok) return;
      const data = await res.json();
      assistTargets = (Array.isArray(data?.targets) ? data.targets : []).filter((t) => typeof t?.to === "string" && t.to !== "" && typeof t?.name === "string");
      if (talkTo?.assist && !assistTargets.some((t) => t.to === talkTo.to)) talkTo = null; // that machine went offline
    } catch {
      // keep the list we have
    }
  }

  function pickTalk(agent) {
    talkTo = agent;
    offerResume = null;
    resumeRow.hidden = true;
    errorLine.textContent = "";
    input.placeholder = agent?.kind === "assist" ? `Message ${agent.name}…` : agent ? `Tell ${agent.name} what to do…` : "Ask how to fill this in…";
    drawTalk();
    if (agent) void pollApprovals();
  }

  async function loadAgents(quiet) {
    await loadTargets();
    if (!doFetch || (!missionId && screen !== "operate")) return drawTalk();
    const forMission = missionId;
    try {
      const res = await doFetch(missionId ? `${base}/${encodeURIComponent(missionId)}/chat/agents` : `${base}/minion/agents`, { headers: { Accept: "application/json" } });
      if (forMission !== missionId) return drawTalk();
      if (!res.ok) {
        if (!missionId) minionAgents = false;
        return drawTalk();
      }
      if (!missionId) minionAgents = true;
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

  /** The chosen agent's replies and progress lines from the mission chat, shown under its name. Returns whether any is new. */
  async function pollAgent() {
    if (!talkTo || talkTo.assist || !doFetch) return false;
    if (!missionId) {
      // minion page: no thread of replies here, keep the agent's state fresh
      await loadAgents(true);
      return false;
    }
    try {
      const res = await doFetch(`${base}/${encodeURIComponent(missionId)}/chat`, { headers: { Accept: "application/json" } });
      if (!res.ok) return false;
      const data = await res.json();
      const list = Array.isArray(data) ? data : [];
      let changed = false;
      for (const m of list) {
        if (!m?.msg_id || m.refs?.task_id !== talkTo.task_id || String(m.from ?? "").startsWith("human:") || !m.text) continue;
        const id = `agent:${m.msg_id}`;
        if (messages.some((x) => x.msg_id === id)) continue;
        messages.push({ msg_id: id, role: "agent", agentName: talkTo.name, text: m.text, at: m.at ?? "" });
        changed = true;
      }
      return changed;
    } catch {
      return false;
    }
  }

  async function sendToTask(text, resume) {
    const agent = talkTo;
    errorLine.textContent = "";
    resumeRow.hidden = true;
    offerResume = null;
    if (!resume) messages.push({ msg_id: `local-${Date.now()}`, role: "owner", text, at: new Date().toISOString() });
    draw();
    try {
      const res = await (missionId
        ? doFetch(`${base}/${encodeURIComponent(missionId)}/chat`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text, to: agent.to, ...(resume ? { resume: true } : {}) }),
          })
        : doFetch(`${base}/minion/steer`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ task_id: agent.task_id, text }),
          }));
      sending = false;
      if (!res.ok) {
        const errBody = await res.json().catch(() => null);
        const msg = errBody?.error?.message ?? errBody?.message ?? `HTTP ${res.status}`;
        if (res.status === 409) {
          // plain message in the chat, with the offer to start it again
          messages.push({ msg_id: `nr-${Date.now()}`, role: "agent", agentName: agent.name, text: msg, at: new Date().toISOString() });
          if (!missionId) {
            offerResume = null; // starting a task again is done from the Operation page
            setStatus("error");
            return;
          }
          offerResume = { text, agent };
          const btn = node(doc, "button", "btn assist-resume-btn", `Start ${agent.name} again`);
          btn.type = "button";
          btn.addEventListener("click", (ev) => {
            ev.preventDefault?.();
            const o = offerResume;
            if (o) void sendToTask(o.text, true);
          });
          resumeRow.replaceChildren(btn);
          resumeRow.hidden = false;
        } else {
          errorLine.textContent = msg;
        }
        setStatus("error");
      } else {
        input.value = "";
        resizeInput();
        setStatus("ok");
        messages.push({ msg_id: `sent-${Date.now()}`, role: "agent", agentName: agent.name, text: resume ? `started again and sent to ${agent.name}` : `sent to ${agent.name}`, at: new Date().toISOString() });
        void loadAgents(true);
        schedulePoll();
      }
    } catch (err) {
      sending = false;
      setStatus("error");
      errorLine.textContent = err?.message ?? String(err);
    }
    draw();
  }

  async function refresh() {
    if (!doFetch) {
      messages = [...(SAMPLE_MESSAGES[screen] ?? SAMPLE_MESSAGES.mission)];
      sampleTag.hidden = false;
      draw();
      return;
    }
    try {
      const res = await doFetch(buildAssistUrl(base, screen, missionId), {
        headers: { Accept: "application/json" },
      });
      if (res.status === 404) {
        messages = [...(SAMPLE_MESSAGES[screen] ?? SAMPLE_MESSAGES.mission)];
        sampleTag.hidden = false;
        setStatus("ok");
        draw();
        return;
      }
      if (!res.ok) {
        const errBody = await res.json().catch(() => null);
        const code = errBody?.error?.code;
        const msg = errBody?.error?.message ?? `HTTP ${res.status}`;
        const err = new Error(msg);
        if (code) err.code = code;
        throw err;
      }
      const data = await res.json();
      messages = Array.isArray(data?.messages) ? data.messages : [];
      messages.push(...(await orderRowMessages(messages)));
      schedulePoll();
      if (Array.isArray(data?.suggestions)) {
        renderSuggestions(data.suggestions);
      }
      sampleTag.hidden = true;
      errorLine.textContent = "";
      setStatus("ok");
      draw();
    } catch (err) {
      if (err?.name === "TypeError" || err?.code === "ECONNREFUSED") {
        messages = [...(SAMPLE_MESSAGES[screen] ?? SAMPLE_MESSAGES.mission)];
        sampleTag.hidden = false;
        setStatus("ok");
        draw();
        return;
      }
      setStatus("error");
      errorLine.textContent = err?.message ?? String(err);
      draw();
    }
  }


  // "@" picks an agent (card t_1d2384f4): the board's minions, fetched once per open and cached for MINION_TTL_MS.
  let minionCache = { at: 0, mission: "", list: [] };
  let mentionItems = [];
  let mentionIdx = 0;

  async function loadMinions() {
    if (!doFetch || !missionId) return [];
    const now = Date.now();
    if (minionCache.mission === missionId && now - minionCache.at < MINION_TTL_MS) return minionCache.list;
    try {
      const res = await doFetch(`${base}/${encodeURIComponent(missionId)}/kanban`, { headers: { Accept: "application/json" } });
      if (!res.ok) return minionCache.mission === missionId ? minionCache.list : [];
      const data = await res.json();
      const list = (Array.isArray(data?.minions) ? data.minions : []).filter((m) => typeof m?.minion === "string" && m.minion !== "");
      minionCache = { at: now, mission: missionId, list };
      return list;
    } catch {
      return minionCache.mission === missionId ? minionCache.list : [];
    }
  }

  function mentionQuery() {
    const caret = typeof input.selectionStart === "number" ? input.selectionStart : (input.value ?? "").length;
    const m = /(^|\s)@([^\s@]*)$/.exec((input.value ?? "").slice(0, caret));
    return m ? { prefix: m[2], start: caret - m[2].length - 1, caret } : null;
  }

  function closeMentions() {
    mentionItems = [];
    mentionList.replaceChildren();
    mentionList.hidden = true;
    input.setAttribute("aria-expanded", "false");
  }

  function drawMentions() {
    if (mentionItems.length === 0) return closeMentions();
    const rows = mentionItems.map((m, i) => {
      const li = node(doc, "li", "assist-mention-option");
      li.setAttribute("role", "option");
      li.setAttribute("aria-selected", i === mentionIdx ? "true" : "false");
      if (i === mentionIdx) li.classList.add("assist-mention-active");
      li.append(node(doc, "span", m.online ? "assist-mention-dot assist-mention-on" : "assist-mention-dot", "●"));
      li.append(node(doc, "span", "assist-mention-id", m.minion));
      const task = m.current_task ? (typeof m.current_task === "string" ? m.current_task : m.current_task.title ?? m.current_task.id ?? "") : "";
      li.append(node(doc, "span", "assist-mention-task", task ? String(task) : "idle"));
      li.addEventListener("mousedown", (ev) => ev.preventDefault?.());
      li.addEventListener("click", (ev) => {
        ev.preventDefault?.();
        pickMention(i);
      });
      return li;
    });
    mentionList.replaceChildren(...rows);
    mentionList.hidden = false;
    input.setAttribute("aria-expanded", "true");
  }

  async function updateMentions() {
    const q = mentionQuery();
    if (!q || !missionId || !doFetch) return closeMentions();
    const list = await loadMinions();
    const now = mentionQuery();
    if (!now) return closeMentions();
    mentionItems = list.filter((m) => m.minion.startsWith(now.prefix));
    mentionIdx = 0;
    drawMentions();
  }

  function pickMention(i) {
    const m = mentionItems[i];
    const q = mentionQuery();
    if (!m || !q) return;
    const v = input.value ?? "";
    input.value = `${v.slice(0, q.start)}@${m.minion} ${v.slice(q.caret)}`;
    closeMentions();
    resizeInput();
    input.focus?.();
  }

  /** "@<id> text" for a known minion of a selected mission: the board chat route, not /assist. */
  async function agentTarget(text) {
    const m = /^@([^\s@]+)\s+([\s\S]+)$/.exec(text);
    if (!m || !missionId) return null;
    const known = (await loadMinions()).some((x) => x.minion === m[1]);
    return known ? { id: m[1], rest: m[2].trim() } : null;
  }

  async function sendToAgent(text, target) {
    errorLine.textContent = "";
    messages.push({ msg_id: `local-${Date.now()}`, role: "owner", text, at: new Date().toISOString() });
    draw();
    try {
      const res = await doFetch(`${base}/${encodeURIComponent(missionId)}/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: target.rest, to: `minion:${target.id}` }),
      });
      sending = false;
      if (!res.ok) {
        const errBody = await res.json().catch(() => null);
        errorLine.textContent = errBody?.error?.message ?? errBody?.message ?? `HTTP ${res.status}`;
        setStatus("error");
      } else {
        input.value = "";
        resizeInput();
        setStatus("ok");
        messages.push({ msg_id: `sent-${Date.now()}`, role: "agent", text: `sent to @${target.id}`, at: new Date().toISOString() });
      }
    } catch (err) {
      sending = false;
      setStatus("error");
      errorLine.textContent = err?.message ?? String(err);
    }
    draw();
  }

  async function submitPrompt() {
    const text = input.value?.trim?.() ?? "";
    if (!text || sending || !doFetch) return;
    closeMentions();

    sending = true;
    if (text.startsWith("@") && missionId && !assistTargets.some((t) => t.kind === "machine" && text.startsWith(`@${t.node} `))) {
      const target = await agentTarget(text);
      if (target) return sendToAgent(text, target);
    }
    // "@effibit01 text" reaches that machine's own agent; the picker's choice does the same for every message
    let toAssist = talkTo?.assist ? talkTo : null;
    let sendText = text;
    const at = /^@([^\s@]+)\s+([\s\S]+)$/.exec(text);
    if (at) {
      const hit = assistTargets.find((t) => t.kind === "machine" && (t.node === at[1] || t.name === at[1] || t.name === `${at[1]} agent`));
      if (hit) {
        toAssist = hit;
        sendText = at[2].trim();
      }
    }
    if (!toAssist && talkTo && !talkTo.assist && (missionId || minionAgents)) return sendToTask(text, false);

    waiting = true;
    errorLine.textContent = "";
    messages.push({ msg_id: `local-${Date.now()}`, role: "owner", text, at: new Date().toISOString() });
    setStatus("wait");
    draw();
    schedulePoll();

    const payload = {
      screen,
      text: sendText,
      form: typeof opts.getForm === "function" ? opts.getForm() : undefined,
    };
    if (missionId) payload.mission_id = missionId;
    if (toAssist) payload.to = toAssist.to;
    if (customSessionId) payload.session_id = customSessionId;
    if (typeof opts.getCanvas === "function") {
      try {
        const canvas = opts.getCanvas();
        if (Array.isArray(canvas) && canvas.length) payload.canvas = canvas;
      } catch {}
    }

    try {
      const res = await doFetch(`${base}/assist`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => null);
        const code = errBody?.error?.code;
        const msg = errBody?.error?.message ?? `HTTP ${res.status}`;
        waiting = false;
        sending = false;
        setStatus("error");
        if (code === "E_UNAVAILABLE") {
          messages.push({
            msg_id: `err-${Date.now()}`,
            role: "agent",
            text: msg || "No model is set up yet.",
            unavailable: true,
            at: new Date().toISOString(),
          });
        } else {
          errorLine.textContent = msg;
        }
        draw();
        return;
      }

      const data = await res.json();
      waiting = false;
      sending = false;
      input.value = "";
      resizeInput();
      sampleTag.hidden = true;
      setStatus("ok");
      const replyId = data?.msg_id ?? `agent-${Date.now()}`;
      // a poll may have brought this reply in already (another screen's poll or ours)
      if (!messages.some((m) => m.msg_id === replyId)) {
        messages.push({
          msg_id: replyId,
          role: "agent",
          text: data?.say ?? "",
          patch: data?.patch ?? null,
          at: new Date().toISOString(),
        });
      }
      draw();
    } catch (err) {
      waiting = false;
      sending = false;
      setStatus("error");
      errorLine.textContent = err?.message ?? String(err);
      draw();
    }
  }

  input.addEventListener("input", () => {
    resizeInput();
    void updateMentions();
  });

  input.addEventListener("keydown", (ev) => {
    if (!mentionList.hidden && mentionItems.length > 0 && !ev.isComposing) {
      if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
        ev.preventDefault?.();
        mentionIdx = (mentionIdx + (ev.key === "ArrowDown" ? 1 : mentionItems.length - 1)) % mentionItems.length;
        drawMentions();
        return;
      }
      if ((ev.key === "Enter" && !ev.shiftKey) || ev.key === "Tab") {
        ev.preventDefault?.();
        pickMention(mentionIdx);
        return;
      }
      if (ev.key === "Escape") {
        ev.preventDefault?.();
        closeMentions();
        return;
      }
    }
    if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) {
      ev.preventDefault?.();
      void submitPrompt();
    }
  });

  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    void submitPrompt();
  });

  async function newChat() {
    let nextMessages = [];
    if (doFetch) {
      try {
        const res = await doFetch(`${base}/assist/new`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ screen, ...(missionId ? { mission_id: missionId } : {}) }),
        });
        if (res.status === 404 || res.status === 405) {
          newChatBtn.hidden = true;
          newChatBtn.disabled = true;
          errorLine.textContent = "New chat is not supported on this page.";
          return currentSessionId();
        }
        if (!res.ok) {
          const errBody = await res.json().catch(() => null);
          errorLine.textContent = errBody?.error?.message ?? `HTTP ${res.status}`;
          setStatus("error");
          return currentSessionId();
        }
        const data = await res.json().catch(() => null);
        if (typeof data?.session_id === "string" && data.session_id) customSessionId = data.session_id;
        if (data?.message && typeof data.message.text === "string") {
          nextMessages = [data.message];
        } else if (typeof data?.agent === "string" || typeof data?.model === "string") {
          const agent = data.agent || "Trellis";
          const where = data.machine ? ` on ${data.machine}` : "";
          const what = data.model ? `model ${data.model}` : "model not set";
          nextMessages = [{
            msg_id: `new-${Date.now()}`,
            role: "agent",
            text: `New chat started - earlier messages are forgotten. Talking to ${agent}${where}, ${what}.`,
            at: new Date().toISOString(),
          }];
        }
      } catch (err) {
        errorLine.textContent = err?.message ?? String(err);
        setStatus("error");
        return currentSessionId();
      }
    }
    messages = nextMessages;
    hasLoadedOnce = false;
    waiting = false;
    sending = false;
    errorLine.textContent = "";
    setStatus("ok");
    draw(true);
    return currentSessionId();
  }

  newChatBtn.addEventListener("click", (ev) => {
    ev.preventDefault?.();
    void newChat();
  });

  const ready = Promise.all([refresh(), loadAgents(false)]).then(() => undefined);

  return {
    ready,
    refresh,
    newChat,
    getTalkTo: () => talkTo?.to ?? null,
    getSessionId: currentSessionId,
    setMission(nextId) {
      missionId = nextId || "";
      minionAgents = false;
      agentList = [];
      talkTo = null;
      customSessionId = null;
      hasLoadedOnce = false;
      return Promise.all([refresh(), loadAgents(false)]).then(() => undefined);
    },
    setScreen(nextScreen) {
      screen = nextScreen || "mission";
      customSessionId = null;
      hasLoadedOnce = false;
      return refresh();
    },
  };
}
