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
