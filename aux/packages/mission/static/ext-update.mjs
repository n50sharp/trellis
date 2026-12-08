// D100 (Kheira v1.0.4): plain one-line notice + zip link when a connected add-on's version differs from Kheira's.
export const DEFAULT_EXT_DOWNLOAD = "/get/trellis-browser-ext.zip";

export function extBrowserLabel(browser) {
  const raw = typeof browser === "string" ? browser.trim() : "";
  if (/\bedge\b/i.test(raw)) return { name: "Edge", possessive: "Edge's" };
  if (/\bchrome\b/i.test(raw)) return { name: "Chrome", possessive: "Chrome's" };
  if (raw) return { name: raw, possessive: `${raw}'s` };
  return { name: "browser", possessive: "your browser's" };
}

export function extUpdateParts(status) {
  if (!status?.connected) return null;
  const ext = typeof status.ext_version === "string" ? status.ext_version.trim() : "";
  const cur = typeof status.current_ext_version === "string" ? status.current_ext_version.trim() : "";
  if (!ext || !cur || ext === cur) return null;
  const { name, possessive } = extBrowserLabel(status.browser);
  return {
    prefix: `Your ${name} add-on is ${ext}, Kheira is ${cur}: open ${possessive} extensions page and press Reload on the Kheira add-on, or get the new one `,
    linkText: "here",
    href: (typeof status.download === "string" && status.download.trim()) || DEFAULT_EXT_DOWNLOAD,
  };
}

/** R180: true when dotted version `v` is older than `current` (a missing or odd version is not compared). */
export function versionOlder(v, current) {
  const parse = (x) => (typeof x === "string" ? x.trim().replace(/^v/i, "") : "").split(".").map((n) => Number.parseInt(n, 10));
  const a = parse(v);
  const b = parse(current);
  if (!a.length || !b.length || a.some((n) => !Number.isFinite(n)) || b.some((n) => !Number.isFinite(n))) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x < y;
  }
  return false;
}

/**
 * R180: the plain notice the canvas shows over a tab whose add-on is older than Kheira's (the Ryzen 1.0.14 add-on had no keep-painting
 * fix, so its tab froze at its start view); "" for a current add-on or a pane that is not an attached tab.
 */
export function extOlderNotice(pane, current) {
  const ext = typeof pane?.ext_version === "string" ? pane.ext_version.trim() : "";
  const cur = typeof current === "string" ? current.trim() : "";
  if (!ext || !cur || !versionOlder(ext, cur)) return "";
  const { name, possessive } = extBrowserLabel(pane.ext_browser);
  const own = name === "browser" ? "This tab's add-on" : `This tab's ${name} add-on`;
  return `${own} is ${ext}, Kheira is ${cur}: the picture may stop moving. Open ${possessive} extensions page and press Reload on the Kheira add-on.`;
}

/** R180: shows or hides the canvas notice for the pane on screen. */
export function renderExtOlderNotice(noteEl, pane, current) {
  if (!noteEl) return;
  const text = pane ? extOlderNotice(pane, current) : "";
  noteEl.textContent = text;
  noteEl.hidden = !text;
}

export function renderExtUpdateBanner(doc, bannerEl, status) {
  if (!bannerEl || !doc) return;
  const parts = extUpdateParts(status);
  if (!parts) {
    bannerEl.textContent = "";
    bannerEl.hidden = true;
    return;
  }
  const prefix = doc.createElement("span");
  prefix.textContent = parts.prefix;
  const link = doc.createElement("a");
  link.href = parts.href;
  link.setAttribute?.("download", "");
  link.textContent = parts.linkText;
  bannerEl.replaceChildren(prefix, link);
  bannerEl.hidden = false;
}
