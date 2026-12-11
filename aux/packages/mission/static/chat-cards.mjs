// Chat cards: everything drawn inside the Agent Chat log (message bubbles, approval lines, plan cards, step cards).
// Specification: docs/ux/v112/r198-spec.md section 3, card 0 (a move out of the panel, no behaviour change).
// Source: moved from ./assist-panel.mjs (R57, R80, R113k, R124, R148b, R181). The panel draws the log through ONE entry point:
// createChatCards(deps).render(messages, { working, liveSteps }).
// R198-A1 (card t_0111f6f1, r198-spec.md section 3 card A): the confirm card of destructive chat words (msg.confirm, from the server's
// assist/chat_actions.ts). It names the target and its run count; only its red button acts (POST <base>/assist/action). It never
// needs the chat model, like Approve / Deny.
//
// Plain ES module, no build. All text goes in through textContent; this file never writes HTML strings.

/** One element with a class and plain text. */
export function node(doc, tag, cls, text) {
  const e = doc.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined && text !== null && text !== "") e.textContent = String(text);
  return e;
}

function clock(at) {
  const d = new Date(at);
  if (!at || Number.isNaN(d.getTime())) return "";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** R80: who answered, in plain words (the owner themselves, or the login the server recorded). */
function whoWords(by) {
  const v = String(by ?? "").trim();
  return !v || v === "owner" || v === "me" ? "you" : v.replace(/^human:/, "");
}

/** R113k: an approval waits at most 15 minutes. Open = still waiting and its end time (expires_at) has not passed on this page's clock. */
export function approvalIsOpen(a, nowMs) {
  if (!a || a.state !== "pending") return false;
  if (a.expires_at) {
    const ms = Date.parse(a.expires_at);
    if (Number.isFinite(ms) && nowMs >= ms) return false;
  }
  return true;
}

/** R113k: "14 minutes", "1 minute", "less than a minute": what is left, in plain words. */
function leftWords(ms) {
  if (ms < 60_000) return "less than a minute";
  const min = Math.ceil(ms / 60_000);
  return `${min} minute${min === 1 ? "" : "s"}`;
}

/** R80 / R113k: the line under an approval message: the choice with who and when, the countdown while it waits, or that it ran out of time or was stopped. */
export function approvalNote(a, nowMs) {
  if (a.state === "approved" || a.state === "denied" || a.state === "changed" || (a.state === "cancelled" && a.decided_at)) {
    const t = clock(a.decided_at);
    const verb = a.state === "approved" ? "Approved" : a.state === "changed" ? "Change requested" : a.state === "cancelled" ? "Cancelled" : "Denied";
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

/** R198-A1: a confirm card still waits for the click (pending, and its end time has not passed on this page's clock). */
export function confirmIsOpen(c, nowMs) {
  if (!c || c.state !== "pending") return false;
  const ms = Date.parse(c.expires_at ?? "");
  return !(Number.isFinite(ms) && nowMs >= ms);
}

/** R198-A1: "Changi · 3 runs": what the card acts on, in plain words (the id only in the tooltip). */
export function confirmTargetLine(c) {
  const name = String(c?.target?.name ?? "");
  const runs = Number(c?.runs);
  if (!Number.isFinite(runs) || c?.verb === "remove_machine") return name;
  if (c?.verb === "restart_agents") return `${name} · ${runs === 0 ? "nothing running" : `${runs} running`}`;
  return `${name} · ${runs === 1 ? "1 run" : `${runs} runs`}`;
}

/** The message text right after the owner's click (the next poll brings the server's own wording). */
function decidedText(msg, state) {
  if (msg.approval?.late) return msg.text;
  // R148(b): an approved plan keeps every step in the chat, marked with the time it was approved (the server's text says the same)
  if (msg.approval?.kind === "plan" && state === "approved" && msg.approval.summary) {
    const t = clock(msg.approval.decided_at);
    return `Approved${t ? ` at ${t}` : ""}. Running now.\n\n${String(msg.approval.summary).replace(/\s*\.+\s*$/, "")}`;
  }
  return orderText(state, msg.approval?.summary || msg.approval?.label || "this", msg.approval?.stopped === true);
}

function orderText(state, what, stopped = false) {
  return state === "pending" ? `I need your approval to do this: ${what}.`
    : state === "approved" ? `Approved: ${what}.`
    : state === "denied" ? `Denied: ${what}. I did not run it.`
    : state === "changed" ? `Changing the plan: ${what}.` // R112c review: a plan the owner asked to change
    : state === "cancelled" ? (stopped ? `Stopped: ${what}. I did not run it.` : `Cancelled: ${what}. Nothing was run.`)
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

  /** Who answered: dot + friendly name (raw id only in the tooltip) + time. */
  function fromLine(msg) {
    const { name, raw } = talk.whoAnswered(msg);
    const row = node(doc, "div", "assist-msg-from at-row");
    if (raw) row.setAttribute("title", raw);
    row.append(node(doc, "span", "sd", "●"), node(doc, "span", "nm", name));
    const time = clock(msg.at);
    if (time) row.append(node(doc, "span", "t", time));
    return row;
  }
  /** R124: the step lines as a list, one plain line each. Text only (textContent), never markup. */
  function stepsList(steps, cls) {
    const ul = node(doc, "ul", cls);
    ul.setAttribute("aria-label", "What the agent is doing");
    for (const st of steps) {
      const li = node(doc, "li", `assist-step assist-step-${st?.kind ?? "action"}${st?.ok === false ? " assist-step-failed" : ""}`, String(st?.text ?? ""));
      ul.append(li);
    }
    return ul;
  }

  /** R124: "N steps" button that opens the folded lines of a finished answer; stays open across redraws. */
  function stepsFold(msg) {
    const wrap = node(doc, "div", "assist-steps-fold");
    const n = msg.steps.length;
    const open = openFolds.has(msg.msg_id);
    const btn = node(doc, "button", "assist-steps-toggle", `${open ? "▾" : "▸"} ${n} ${n === 1 ? "step" : "steps"}`);
    btn.type = "button";
    btn.setAttribute("aria-expanded", open ? "true" : "false");
    btn.addEventListener("click", (ev) => {
      ev.preventDefault?.();
      if (openFolds.has(msg.msg_id)) openFolds.delete(msg.msg_id);
      else openFolds.add(msg.msg_id);
      redraw();
    });
    wrap.append(btn);
    if (open) wrap.append(stepsList(msg.steps, "assist-steps"));
    return wrap;
  }

  function renderMessage(msg) {
    const role = msg.role === "owner" ? "owner" : "agent";
    const item = node(doc, "div", `assist-msg assist-msg-${role}`);
    if (msg.unavailable) item.classList.add("assist-msg-unavailable");
    if (msg.side) item.classList.add("assist-msg-side"); // R123: a /btw question or its answer

    if (role === "agent" && !String(msg.msg_id ?? "").startsWith("sample-")) item.append(fromLine(msg));
    if (msg.side) item.append(node(doc, "span", "assist-msg-side-tag", "side note"));
    if (role === "owner" && msg.spoken) {
      item.classList.add("assist-msg-spoken");
      const mic = node(doc, "span", "assist-msg-mic", "🎙");
      mic.setAttribute("title", "Spoken");
      mic.setAttribute("aria-label", "Spoken");
      item.append(mic);
    }
    const textEl = node(doc, "p", "assist-msg-text", role === "agent" ? talk.friendlyText(msg.text ?? "") : (msg.text ?? ""));
    if (msg.unavailable) {
      textEl.append(" ");
      const link = node(doc, "a", "assist-welcome-link", "Set up a model");
      link.href = "welcome.html";
      textEl.append(link);
    }
    // R124: what the agent did for this answer, folded into one "N steps" line the owner can open again
    if (role === "agent" && !msg.approval && Array.isArray(msg.steps) && msg.steps.length > 0 && isVerbose()) item.append(stepsFold(msg));
    item.append(textEl);
    // R181: a question sent while the one before it is still answered waits its turn on the server; one that never got there says so
    if (role === "owner" && (msg.queued || msg.notSent)) {
      item.classList.add(msg.notSent ? "assist-msg-notsent" : "assist-msg-queued");
      item.append(node(doc, "span", "assist-msg-queue-tag", msg.notSent ? `not sent: ${msg.notSent}` : "waiting"));
    }

    if (role === "agent" && msg.approval && typeof msg.approval === "object") {
      item.classList.add("assist-msg-approval");
      item.dataset.approval = String(msg.approval.state ?? "");
      const note = approvalNote(msg.approval, nowMs());
      if (note) item.append(node(doc, "p", "assist-approval-note", note));
      if (approvalIsOpen(msg.approval, nowMs())) {
        const row = node(doc, "div", "assist-approval-actions");
        const busy = deciding.has(msg.approval.request_id);
        if (msg.approval.kind === "plan") {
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
            const note = String(changeInput.value || "").trim();
            if (!note) {
              errorLine.textContent = "Please say what should change.";
              return;
            }
            void decideApproval(msg, "change", note);
          });
          item.append(changeForm);
        } else {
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
    }

    if (role === "agent" && msg.confirm && typeof msg.confirm === "object" && !msg.approval) confirmCard(msg, item);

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

  /** R198-A1: the target line, then the red button and Keep while it waits, else the outcome line. */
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

  /** R198-A1: the click on a confirm card. The only way a destructive-words card acts; the chat model is never asked. */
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
      const state = decision === "approve" ? "approved" : decision === "change" ? "changed" : decision === "cancel" ? "cancelled" : "denied";
      const body = { decision };
      if (msg.approval.node) body.node = msg.approval.node;
      // R80 / R112c: run:<n> and plan:<id> are this node's own approvals, not core ones: the node route decides them.
      const nodeOwn = String(id).startsWith("run:") || String(id).startsWith("plan:");
      const canvas = nodeOwn ? { ok: false, status: 404 } : await doFetch(`/canvas/approvals/${encodeURIComponent(id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (canvas.ok) {
        msg.approval = { ...msg.approval, state, decided_at: new Date().toISOString() };
        msg.text = decidedText(msg, state);
        if (decision === "approve") holdLive();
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
          msg.approval = { ...msg.approval, state: done, decided_at: data?.decided_at ?? new Date().toISOString(), ...(data?.decided_by ? { decided_by: data.decided_by } : {}) };
          msg.text = decidedText(msg, done);
          if (done === "approved" || decision === "approve") holdLive();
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
    const nodes = messages.map(renderMessage);
    if (working) {
      nodes.push(node(doc, "div", "assist-thinking", "Thinking…"));
      // R124: one short line per step under the Thinking line (hidden when the owner turned verbose off)
      if (liveSteps.length > 0 && isVerbose()) nodes.push(stepsList(liveSteps, "assist-steps assist-steps-live"));
    }
    return nodes;
  }

  return { render };
}
