// A pane whose address could not be reached shows why (and "Try again") instead of a blank frame.
// Sources: ?nav_error= on the embed URL (the Open app form's answer), live.overlay items nav_error / nav_ok
// (a later navigation failed / landed) and nav_error on a pane in /api/panes.

/** nav state after one overlay item: {code,message,url} while failed, null once a navigation lands. */
export function applyNavItem(current, item) {
  if (item?.item === "nav_error" && typeof item.message === "string" && item.message) {
    return { code: String(item.code || "E_UNREACHABLE"), message: item.message, url: String(item.url || "") };
  }
  if (item?.item === "nav_ok") return null;
  return current ?? null;
}

/** The failure of a /api/panes row, or from the embed URL's nav_error text; null when there is none. */
export function navErrorOf(paneMeta, embedMessage = "") {
  const m = paneMeta?.nav_error;
  if (m && typeof m.message === "string" && m.message) return { code: String(m.code || "E_UNREACHABLE"), message: m.message, url: String(m.url || "") };
  if (embedMessage) return { code: "E_UNREACHABLE", message: embedMessage, url: "" };
  return null;
}

/**
 * Builds the overlay inside `host` (the canvas stage). show({message}) fills and reveals it, hide() clears it.
 * Text goes in through textContent only.
 */
export function mountNavError(doc, host, { onRetry } = {}) {
  const root = doc.createElement("div");
  root.className = "nav-error";
  root.setAttribute?.("role", "alert");
  root.hidden = true;
  const title = doc.createElement("strong");
  title.className = "nav-error-title";
  title.textContent = "This app could not be reached";
  const text = doc.createElement("p");
  text.className = "nav-error-text";
  const retry = doc.createElement("button");
  retry.type = "button";
  retry.className = "btn nav-error-retry";
  retry.textContent = "Try again";
  retry.addEventListener?.("click", () => onRetry?.());
  for (const c of [title, text, retry]) root.appendChild(c);
  host.appendChild(root);
  return {
    show(err) {
      text.textContent = err.message;
      root.hidden = false;
    },
    hide() {
      root.hidden = true;
      text.textContent = "";
    },
    visible: () => !root.hidden,
  };
}
