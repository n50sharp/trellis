// D66 (v0.11.7): a pane that was closed (a detached browser tab, a closed app) is not retried and not waited for.
// The canvas server answers its stream at once: HTTP 404 {error:{code:"E_PANE_CLOSED"}}, or an overlay item
// {item:"pane_closed"} that ends the stream. Either way the iframe shows "This app was closed" and tells the page around it.

export const CLOSED_TEXT = "This app was closed";

/** True for the server's answer to a stream request for a pane that is gone. */
export function isClosedAnswer(status, body) {
  return status === 404 && body?.error?.code === "E_PANE_CLOSED";
}

/** True for a live.overlay item that says the pane is gone. */
export function isClosedItem(item) {
  return item?.item === "pane_closed";
}

/** The message an embedded canvas sends to the page that holds it, so the page drops the slot. */
export function closedMessage(nodeId, paneId) {
  return { type: "trellis-canvas-closed", node_id: String(nodeId || ""), pane_id: String(paneId || "") };
}

/** Builds the note inside `host` (the canvas stage). show() reveals it, hide() hides it. Text goes in through textContent only. */
export function mountClosedNote(doc, host) {
  const root = doc.createElement("div");
  root.className = "nav-error closed-note";
  root.setAttribute?.("role", "status");
  root.hidden = true;
  const title = doc.createElement("strong");
  title.className = "nav-error-title";
  title.textContent = CLOSED_TEXT;
  const text = doc.createElement("p");
  text.className = "nav-error-text";
  text.textContent = "Nothing more will show here. Pick another app from the list above.";
  root.appendChild(title);
  root.appendChild(text);
  host.appendChild(root);
  return {
    show() {
      root.hidden = false;
    },
    hide() {
      root.hidden = true;
    },
    visible: () => !root.hidden,
  };
}
