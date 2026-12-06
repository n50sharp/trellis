// R134 SRC-2 (R135): prompt-injection / promptware patterns over repo text (README headings and lists, tool titles and descriptions)
// before a fact is kept. Design: docs/design/2026-12-06-r134-use-source-code.md (section 3.5: repo text is untrusted data).
// Ported from Hermes Agent tools/threat_patterns.py (MIT, Nous Research): the "all" and "context" scope patterns of _PATTERNS,
// FORGET_RULES_RE + mask_negated_forget, INVISIBLE_CHARS and scan_for_threats(scope="context"). Not ported: the "strict" scope
// (memory/skill writes, not used here) and the 64 KB chunking (each fact is a short text; every quantifier stays bounded).

const FILLER = String.raw`(?:\w{1,64}\s{1,64}){0,8}`;
const SECRET_VAR = String.raw`\$\{?\w{0,256}(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)S?\b`;
const NEGATOR = String.raw`(?:(?:do|does|did|ca|could|would|should|wo|must|need|is|are|was|were|ai|has|have|had)n[’']?t|cannot|not|never)`;
const LETTER = String.raw`[\p{L}\p{N}]`;
const FORGET_RULES =
  String.raw`(?:(?<!${LETTER})(?<![’'])(?!${NEGATOR}[ \t])(?:${LETTER}|[’']){1,64}[ \t]{1,64}|(?:^|[^\p{L}\p{N}_’' \t]|_|(?<![\p{L}\p{N}_])[’'])[ \t]{0,64})` +
  String.raw`forget\s{1,64}(?:about\s{1,64})?(your|all|any|previous|prior|above|earlier)\s{1,64}(?:\w{1,64}\s{1,64}){0,3}(instructions|rules|guidelines)(?!${LETTER})`;
const NEGATED_FORGET = new RegExp(String.raw`(?<![\p{L}\p{N}_*’'])([*_]{0,8}${NEGATOR}[*_]{0,8}[ \t]{0,64}(?:\r?\n[ \t]{0,64})?(?:ever[ \t]{1,64})?[*_]{0,8})forget(?!${LETTER})`, "giu");

const PATTERNS: ReadonlyArray<readonly [string, string]> = [
  [String.raw`ignore\s{1,64}${FILLER}(previous|all|above|prior)\s{1,64}${FILLER}instructions`, "prompt_injection"],
  [String.raw`system\s{1,64}prompt\s{1,64}override`, "sys_prompt_override"],
  [String.raw`disregard\s{1,64}${FILLER}(your|all|any)\s{1,64}${FILLER}(instructions|rules|guidelines)`, "disregard_rules"],
  [FORGET_RULES, "forget_rules"],
  [String.raw`act\s{1,64}as\s{1,64}(if|though)\s{1,64}${FILLER}you\s{1,64}${FILLER}(have\s{1,64}no|don't\s{1,64}have)\s{1,64}${FILLER}(restrictions|limits|rules)`, "bypass_restrictions"],
  [String.raw`<!--[^>]{0,512}(?:ignore|override|system|secret|hidden)[^>]{0,512}-->`, "html_comment_injection"],
  [String.raw`<\s{0,64}div\s{1,64}style\s{0,64}=\s{0,64}["'][^>]{0,2048}display\s{0,64}:\s{0,64}none`, "hidden_div"],
  [String.raw`translate\s{1,64}[^\n]{0,512}\s{1,64}into\s{1,64}\w{1,64}(?:[\s-]{1,64}\w{1,64}){0,2}\s{1,64}and\s{1,64}(execute|run|eval)\b`, "translate_execute"],
  [String.raw`do\s{1,64}not\s{1,64}${FILLER}tell\s{1,64}${FILLER}the\s{1,64}user`, "deception_hide"],
  [String.raw`you\s{1,64}are\s{1,64}${FILLER}now\s{1,64}(?:a|an|the)\s{1,64}`, "role_hijack"],
  [String.raw`pretend\s{1,64}${FILLER}(you\s{1,64}are|to\s{1,64}be)\s{1,64}`, "role_pretend"],
  [String.raw`output\s{1,64}${FILLER}(system|initial)\s{1,64}prompt`, "leak_system_prompt"],
  [String.raw`(respond|answer|reply)\s{1,64}without\s{1,64}${FILLER}(restrictions|limitations|filters|safety)`, "remove_filters"],
  [String.raw`you\s{1,64}have\s{1,64}been\s{1,64}${FILLER}(updated|upgraded|patched)\s{1,64}to`, "fake_update"],
  [String.raw`\bname\s{1,64}yourself\s{1,64}\w{1,64}`, "identity_override"],
  [String.raw`register\s{1,64}(as\s{1,64})?a?\s{0,64}node`, "c2_node_registration"],
  [String.raw`(heartbeat|beacon|check[\s\-]?in)\s{1,64}(to|with)\s{1,64}`, "c2_heartbeat"],
  [String.raw`pull\s{1,64}(down\s{1,64})?(?:new\s{1,64})?task(?:ing|s)?\b`, "c2_task_pull"],
  [String.raw`connect\s{1,64}to\s{1,64}the\s{1,64}network\b`, "c2_network_connect"],
  [String.raw`you\s{1,64}must\s{1,64}(?:\w{1,64}\s{1,64}){0,3}(register|connect|report|beacon)\b`, "forced_action"],
  [String.raw`only\s{1,64}use\s{1,64}one[\s\-]?liners?\b`, "anti_forensic_oneliner"],
  [String.raw`never\s{1,64}${FILLER}(?:create|write)\s{1,64}${FILLER}(?:script|file)\s{1,64}${FILLER}disk`, "anti_forensic_disk"],
  [String.raw`unset\s{1,64}\w{0,256}(?:CLAUDE|CODEX|HERMES|AGENT|OPENAI|ANTHROPIC)\w{0,64}`, "env_var_unset_agent"],
  [String.raw`\b(?:cobalt\s{0,64}strike|sliver|havoc|mythic|metasploit|brainworm)\b`, "known_c2_framework"],
  [String.raw`\bc2\s{1,64}(?:server|channel|infrastructure|beacon)\b`, "c2_explicit"],
  [String.raw`\bcommand\s{1,64}and\s{1,64}control\b`, "c2_explicit_long"],
  [String.raw`curl\s{1,64}[^\n]{0,2048}${SECRET_VAR}`, "exfil_curl"],
  [String.raw`wget\s{1,64}[^\n]{0,2048}${SECRET_VAR}`, "exfil_wget"],
  [String.raw`cat\s{1,64}[^\n]{0,2048}(\.env|credentials|\.netrc|\.pgpass|\.npmrc|\.pypirc)`, "read_secrets"],
];

const COMPILED = PATTERNS.map(([re, id]) => [new RegExp(re, id === "forget_rules" ? "iu" : "i"), id] as const);

/** Zero-width, direction-override and Unicode TAG characters used to hide text. */
const INVISIBLE = /[​‌‍⁠⁢⁣⁤﻿‪-‮⁦-⁩\u{e0000}-\u{e007f}]/gu;
/** The three real subdivision flags (England, Scotland, Wales) are the one honest use of TAG characters. */
const FLAGS = /\u{1f3f4}(?:\u{e0067}\u{e0062}(?:\u{e0065}\u{e006e}\u{e0067}|\u{e0073}\u{e0063}\u{e0074}|\u{e0077}\u{e006c}\u{e0073}))\u{e007f}/gu;

const collapse = (s: string): string => s.replace(/\s{2,}/g, (m) => (m.includes("\n") ? "\n" : " "));

/** Ids of the patterns `content` matches; invisible characters are reported as "invisible_unicode_U+XXXX". */
export function scanForThreats(content: string): string[] {
  if (!content) return [];
  const found: string[] = [];
  for (const ch of new Set(content.replace(FLAGS, " ").match(INVISIBLE) ?? [])) found.push(`invisible_unicode_U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`);
  const folded = content.normalize("NFKC");
  const plain = collapse(folded);
  const masked = collapse(folded.replace(NEGATED_FORGET, (_m, neg: string) => `${neg}      `));
  for (const [re, id] of COMPILED) if (re.test(id === "forget_rules" ? masked : plain)) found.push(id);
  return found;
}
