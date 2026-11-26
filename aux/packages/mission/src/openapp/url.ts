// Owner "Open app..." (card t_da4bf081): validation of the address the owner types or picks.
// Accepts http/https with a host (and optionally a port); rejects every other scheme, credentials and a missing host.
// The permit key is "host:port" with the scheme's default port filled in, so http://h and http://h:80 are one host.

export interface AppUrl {
  /** The URL as the pane will load it (normalised by URL). */
  url: string;
  /** hostname without brackets/port, lower case */
  host: string;
  port: number;
  /** "host:port": what an owner's allow covers */
  key: string;
  origin: string;
}

export type AppUrlResult = { ok: true; value: AppUrl } | { ok: false; message: string };

const DEFAULT_PORT: Record<string, number> = { "http:": 80, "https:": 443 };

export function validateAppUrl(raw: unknown): AppUrlResult {
  if (typeof raw !== "string" || raw.trim() === "") return { ok: false, message: "url is required" };
  const text = raw.trim();
  if (text.length > 2048) return { ok: false, message: "url is too long" };
  // `h:8080/x` parses as scheme "h:"; judge on the scheme the owner wrote, not the one URL guesses
  const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(text)?.[1]?.toLowerCase();
  if (scheme !== "http" && scheme !== "https") return { ok: false, message: "only http:// and https:// addresses can be opened" };
  // the owner must have written the host after "//" (WHATWG would quietly turn http:///x into host x)
  if (!/^https?:\/\/[^/?#\\\s@]/i.test(text) && !/^https?:\/\/[^/?#\\\s]*@/i.test(text)) return { ok: false, message: "the address needs a host, like http://host:3000/path" };
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return { ok: false, message: "not a valid address; use a form like http://host:3000/path" };
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return { ok: false, message: "only http:// and https:// addresses can be opened" };
  if (u.username !== "" || u.password !== "") return { ok: false, message: "the address must not contain a user name or password" };
  if (u.hostname === "") return { ok: false, message: "the address needs a host" };
  const port = u.port !== "" ? Number(u.port) : DEFAULT_PORT[u.protocol]!;
  const host = u.hostname.toLowerCase();
  return { ok: true, value: { url: u.href, host, port, key: `${host}:${port}`, origin: u.origin } };
}
