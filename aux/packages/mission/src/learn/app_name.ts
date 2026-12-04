// D74 / D78 (Kheira v1.0.3): the app's real name for a learned skill. A skill used to be filed under the pane's title, and a pane
// whose page has no title (or whose title is still its own address) is titled "127.0.0.1:42003" or "ngom-virtualbox.taile6e66b.ts.net",
// so the owner saw skills of "127.0.0.1:42003" instead of "God's Eye View" / "Mission Control".
// The name, in this order: the name given at Open app, else the page title (when it is not just an address), else the host.

/** Is this text just a web address or host name ("127.0.0.1:42003", "http://box.lan/", "ngom-virtualbox.taile6e66b.ts.net")? */
export function looksLikeAddress(text: unknown): boolean {
  if (typeof text !== "string") return false;
  const t = text.trim();
  if (t === "") return false;
  if (/\s/.test(t)) return false;
  const bare = t.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/[/?#].*$/, "");
  if (bare === "") return false;
  if (/^\[[0-9a-f:.]+\](:\d+)?$/i.test(bare)) return true; // [::1]:8080
  if (/^localhost(:\d+)?$/i.test(bare)) return true;
  if (/^\d{1,3}(\.\d{1,3}){3}(:\d+)?$/.test(bare)) return true;
  // a host name with dots (or a host:port): letters, digits and dashes in each label, and no spaces
  if (/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(:\d+)?$/i.test(bare)) return true;
  if (/^[a-z0-9][a-z0-9-]*:\d+$/i.test(bare)) return true;
  return false;
}

function hostOf(url: string | undefined): string {
  if (!url) return "";
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

/**
 * D104 (B8/B5): the site's name in words for a page whose title is only its address: "example.org" -> "Example",
 * "www.bbc.co.uk" -> "Bbc", "ngom-virtualbox.taile6e66b.ts.net" -> "Ngom Virtualbox", "127.0.0.1:47811" -> "Local app on port 47811".
 * Never an address or a URL.
 */
export function siteName(url: string | undefined): string {
  let host = "";
  let port = "";
  try {
    const u = new URL(url ?? "");
    host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    port = u.port;
  } catch {
    return "";
  }
  if (!host) return "";
  if (host === "localhost" || /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":")) return port ? `Local app on port ${port}` : "Local app";
  const labels = host.replace(/^www\./, "").split(".");
  let main: string | undefined;
  if (labels.length === 1) main = labels[0];
  else if (host.endsWith(".ts.net")) main = labels[0];
  else {
    const second = labels[labels.length - 2] ?? "";
    const cc = (labels[labels.length - 1] ?? "").length === 2 && ["co", "com", "org", "net", "gov", "ac", "edu"].includes(second);
    main = labels[labels.length - (cc ? 3 : 2)] ?? labels[0];
  }
  const words = (main ?? "").split("-").filter(Boolean).map((w) => w.charAt(0).toUpperCase() + w.slice(1));
  return words.join(" ").slice(0, 60);
}

/**
 * The name to show and file a skill under. `given` is the name the owner gave at Open app, `title` the pane's or page's title, `url`
 * the app's address (the host is the last resort). Never an address-like title while a real one exists; at most 60 characters.
 */
export function appDisplayName(o: { given?: string | undefined; title?: string | undefined; pageTitle?: string | undefined; url?: string | undefined; /** D104: an add-on tab: the site's name in words, never an address */ friendly?: boolean | undefined }): string {
  const clean = (s: string | undefined): string => (typeof s === "string" ? s.replace(/\s+/g, " ").trim() : "");
  const given = clean(o.given);
  if (given && !(o.friendly && looksLikeAddress(given))) return given.slice(0, 60);
  for (const t of [clean(o.title), clean(o.pageTitle)]) if (t && !looksLikeAddress(t)) return t.slice(0, 60);
  if (o.friendly) {
    const site = siteName(o.url);
    if (site) return site;
  }
  const host = hostOf(o.url);
  if (host) return host.slice(0, 60);
  return (clean(o.title) || clean(o.pageTitle) || clean(o.url) || "this app").slice(0, 60);
}
