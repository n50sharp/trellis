// Web tool, toolset "web" (story E04-S02; card T025 item 3): web_fetch GETs a URL through `ctx.fetch` only, the
// agent's socket fetch from spike X1 that goes through the core egress proxy. The global fetch is never used;
// without ctx.fetch the tool is hidden. HTML is reduced to text.

import { netPolicy } from "./policy.ts";
import { obj, str, int, opt } from "@earendil-works/pi-schema";
import { ToolError, type ToolSpec } from "./registry.ts";

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", copy: "©", reg: "®", hellip: "…",
  mdash: "—", ndash: "–", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", bull: "•", middot: "·", trade: "™",
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const cp = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

/** Strips HTML to readable text: drops script/style/head noise, keeps block breaks, decodes entities. */
export function htmlToText(html: string): string {
  let s = html;
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(s)?.[1]?.trim();
  s = s.replace(/<!--[\s\S]*?-->/g, "");
  s = s.replace(/<(script|style|noscript|template|svg|head)\b[\s\S]*?<\/\1\s*>/gi, "");
  s = s.replace(/<br\s*\/?>/gi, "\n");
  s = s.replace(/<li\b[^>]*>/gi, "\n- ");
  s = s.replace(/<\/?(p|div|section|article|header|footer|main|nav|aside|h[1-6]|ul|ol|table|tr|blockquote|pre|hr|dl|dt|dd|figure|form)\b[^>]*>/gi, "\n");
  s = s.replace(/<\/?(td|th)\b[^>]*>/gi, " ");
  s = s.replace(/<[^>]*>/g, "");
  s = decodeEntities(s);
  s = s.replace(/[ \t\f\v\r ]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  return title && !s.startsWith(decodeEntities(title)) ? `${decodeEntities(title)}\n\n${s}` : s;
}

export const webFetch: ToolSpec<{ url: string; max_chars?: number }> = {
  name: "web_fetch",
  policy: (args) => netPolicy(args.url),
  description: "Fetch a web page or text resource with HTTP GET and return its text. HTML is converted to plain text.",
  schema: obj({
    url: str({ minLength: 1, description: "http or https URL" }),
    max_chars: opt(int({ minimum: 100, maximum: 200_000, description: "Default 50000" })),
  }),
  toolset: "web",
  available: (ctx) => (typeof ctx.fetch === "function" ? true : "no agent fetch configured"),
  timeoutMs: 60_000,
  maxResultBytes: 32_000,
  parallelSafe: true,
  replay: "safe",
  async run(args, ctx, signal) {
    if (typeof ctx.fetch !== "function") throw new ToolError("E_UNAVAILABLE", "web access is not configured for this agent");
    let u: URL;
    try {
      u = new URL(args.url);
    } catch {
      throw new ToolError("E_BAD_REQUEST", `not a URL: ${args.url}`);
    }
    if (u.protocol !== "http:" && u.protocol !== "https:") throw new ToolError("E_BAD_REQUEST", "only http and https URLs are allowed");
    const res = await ctx.fetch(u.toString(), {
      method: "GET",
      headers: { accept: "text/html, text/plain, application/json;q=0.9, */*;q=0.5" },
      signal,
    });
    const ctype = res.headers.get("content-type") ?? "";
    const body = await res.text();
    const isHtml = /html|xml/i.test(ctype) || (!ctype && /^\s*<(!doctype|html)/i.test(body));
    let text = isHtml ? htmlToText(body) : body;
    const max = args.max_chars ?? 50_000;
    if (text.length > max) text = `${text.slice(0, max)}\n[truncated at ${max} characters of ${text.length}]`;
    const head = `HTTP ${res.status}${ctype ? ` ${ctype}` : ""}`;
    return { text: `${head}\n\n${text}`, isError: res.status >= 400, details: { status: res.status, contentType: ctype } };
  },
};

export const webTools: ToolSpec[] = [webFetch];
