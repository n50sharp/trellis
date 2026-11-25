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

function buildAssistUrl(base, screen, missionId) {
  const qs = new URLSearchParams();
  qs.set("screen", screen || "mission");
  if (missionId) qs.set("mission_id", missionId);
  return `${base}/assist?${qs.toString()}`;
}

/**
 * Mount the Agent Chat assistant panel into `el`.
 * opts = { screen, missionId?, getForm?, applyPatch?, fetch?, doc?, apiBase? }
 */
export function mountAssist(el, opts = {}) {
  const doc = opts.doc ?? el.ownerDocument;
  const base = opts.apiBase ?? API_BASE;
  const doFetch = opts.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  let screen = opts.screen ?? "mission";
  let missionId = opts.missionId ?? "";
  let sending = false;
  let waiting = false;
  let messages = [];
  const appliedIds = new Set();
  const appliedMsgs = new WeakSet();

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
  header.append(titleWrap, sampleTag);

  const log = node(doc, "div", "assist-log");
  log.setAttribute("aria-live", "polite");

  const errorLine = node(doc, "p", "assist-error");
  errorLine.setAttribute("aria-live", "polite");

  const form = node(doc, "form", "assist-form");
  const input = node(doc, "input", "assist-input");
  input.type = "text";
  input.placeholder = "Ask how to fill this in…";
  input.setAttribute("autocomplete", "off");
  input.setAttribute("aria-label", "Ask agent");
  input.value = "";

  const sendBtn = node(doc, "button", "btn assist-send", "Send");
  sendBtn.type = "submit";
  form.append(input, sendBtn);

  el.replaceChildren(header, log, errorLine, form);
  el.dataset.assistMounted = "1";

  function setStatus(status) {
    dot.dataset.status = status;
    dot.className = `assist-dot assist-dot-${status}`;
    dot.setAttribute("aria-label", status === "wait" ? "Thinking" : status === "error" ? "Error" : "Ready");
  }

  function renderMessage(msg) {
    const role = msg.role === "owner" ? "owner" : "agent";
    const item = node(doc, "div", `assist-msg assist-msg-${role}`);
    if (msg.unavailable) item.classList.add("assist-msg-unavailable");

    const textEl = node(doc, "p", "assist-msg-text", msg.text ?? "");
    if (msg.unavailable) {
      textEl.append(" ");
      const link = node(doc, "a", "assist-welcome-link", "Set up a model");
      link.href = "welcome.html";
      textEl.append(link);
    }
    item.append(textEl);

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

  function draw() {
    const nodes = messages.map(renderMessage);
    if (waiting) {
      nodes.push(node(doc, "div", "assist-thinking", "Thinking…"));
    }
    log.replaceChildren(...nodes);
    log.scrollTop = 1e9;
    sendBtn.disabled = sending;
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
        throw new Error(errBody?.error?.message ?? `HTTP ${res.status}`);
      }
      const data = await res.json();
      messages = Array.isArray(data?.messages) ? data.messages : [];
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

  async function submitPrompt() {
    const text = input.value?.trim?.() ?? "";
    if (!text || sending || !doFetch) return;

    sending = true;
    waiting = true;
    errorLine.textContent = "";
    messages.push({ msg_id: `local-${Date.now()}`, role: "owner", text, at: new Date().toISOString() });
    setStatus("wait");
    draw();

    const payload = {
      screen,
      text,
      form: typeof opts.getForm === "function" ? opts.getForm() : undefined,
    };
    if (missionId) payload.mission_id = missionId;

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
      sampleTag.hidden = true;
      setStatus("ok");
      messages.push({
        msg_id: data?.msg_id ?? `agent-${Date.now()}`,
        role: "agent",
        text: data?.say ?? "",
        patch: data?.patch ?? null,
        at: new Date().toISOString(),
      });
      draw();
    } catch (err) {
      waiting = false;
      sending = false;
      setStatus("error");
      errorLine.textContent = err?.message ?? String(err);
      draw();
    }
  }

  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    void submitPrompt();
  });

  const ready = refresh();

  return {
    ready,
    refresh,
    setMission(nextId) {
      missionId = nextId || "";
      return refresh();
    },
    setScreen(nextScreen) {
      screen = nextScreen || "mission";
      return refresh();
    },
  };
}
