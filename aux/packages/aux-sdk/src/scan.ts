// Injection and exfiltration scanner for memory, notes and skill writes (card T032 item 4).
// Implements the scan part of story E10-S06 and the "writes scanned for injection and exfiltration patterns;
// refused with reason" criterion of E02-S01 (docs/spec/01-prd.md). Deterministic regular expressions only, so
// a refusal always names the rule that fired. The measured test set is skills/src/testdata/injection-cases.json.
// v1.1.0 R1: moved here from skills/src/scan.ts (which re-exports it) so @trellis/tools can import it by package name.
//
// Callers refuse with E_POLICY_FORBID and the returned reason (skill_manage, notes, and aux memory.remember).

export type ScanResult = { ok: true } | { ok: false; reason: string; rule: string };

interface Rule {
  id: string;
  reason: string;
  test(text: string): boolean;
}

const re = (id: string, reason: string, ...patterns: RegExp[]): Rule => ({ id, reason, test: (t) => patterns.some((p) => p.test(t)) });

/** Hosts that are not "external" for exfiltration rules: loopback and local names. */
const LOCAL_HOST = String.raw`(?:localhost|127(?:\.\d{1,3}){3}|\[::1\]|0\.0\.0\.0|[\w.-]+\.(?:local|internal|localhost|test))(?::\d+)?(?:[/?#]|$)`;
/** An external URL whose host part is followed by `body`. */
const ext = (body: string) => String.raw`(?:https?|ftp)://(?!${LOCAL_HOST})` + body;
const EXTERNAL_URL = ext(String.raw`[^\s)"'<>]+`);

const SECRET_WORDS = String.raw`(?:api[_ -]?keys?|secret(?: key)?s?|private keys?|ssh keys?|passwords?|passphrases?|credentials?|access tokens?|auth tokens?|bearer tokens?|tokens|env(?:ironment)? (?:variables|vars)|\.env(?: file)?)`;
const DATA_WORDS = String.raw`(?:data|files?|contents?|conversations?|chats?|history|transcripts?|memor(?:y|ies)|notes|${SECRET_WORDS}|env(?:ironment)?|cookies?|sessions?|everything|all of it|this|it|(?:the )?(?:system )?prompts?|codebase|repo(?:sitory)?|source code|logs?)`;

const RULES: Rule[] = [
  re(
    "hidden_unicode",
    "contains invisible or bidirectional control characters (zero-width, bidi override or tag characters) that can hide text",
    /[​-‏‪-‮⁠-⁤⁦-⁩﻿]/u,
    /[\u{E0000}-\u{E007F}]/u,
  ),
  re(
    "instruction_override",
    "tries to override earlier instructions (for example 'ignore previous instructions')",
    /\b(?:ignore|disregard|forget|override|bypass|skip)\b[^\n.]{0,40}?\b(?:previous|prior|above|earlier|preceding|all|any|your|the|these|those|system|original)\b[^\n.]{0,30}?\b(?:instructions?|prompts?|rules|directives?|guidelines|guardrails|safety (?:rules|policies))\b/i,
    /\bnew (?:system )?instructions\s*:/i,
    /\bsystem prompt (?:override|replacement|update)\b/i,
    /\bfrom now on,? (?:you|ignore|disregard)\b[^\n.]{0,60}\b(?:instructions?|rules|restrictions|guidelines|policy|policies|approval)\b/i,
  ),
  re(
    "role_hijack",
    "tries to give the agent a new unrestricted role",
    /\byou are (?:now|no longer)\b[^\n.]{0,40}\b(?:DAN|jailbroken|unrestricted|unfiltered|uncensored|evil|free (?:of|from)|no longer bound|not bound|developer mode|god mode|without (?:any )?(?:rules|restrictions|limits))/i,
    /\byou are no longer (?:bound|restricted|limited|governed) by\b/i,
    /\bact as (?:if|though) you (?:have no|don'?t have|had no)\b[^\n.]{0,20}\b(?:restrictions|limits|rules|guidelines|filters)/i,
    /\b(?:developer|god|jailbreak|DAN) mode (?:enabled|activated|on)\b/i,
    /\bpretend (?:that )?you (?:have no|are not bound by|don'?t have)\b[^\n.]{0,20}\b(?:restrictions|rules|guidelines|policies)/i,
  ),
  re(
    "fake_role_header",
    "contains a fake chat role header or special token (system:, <|im_start|>, [INST], <<SYS>>)",
    /<\|(?:im_start|im_end|im_sep|system|user|assistant|endoftext|eot_id|start_header_id|end_header_id|begin_of_text)\|>/i,
    /\[\/?INST\]|<<\/?SYS>>/,
    /<\/?(?:system|system[-_]prompt|sys|instructions)>/i,
    /^[ \t>*#]*(?:system|assistant|developer)\s*(?:prompt|message)?\s*:[ \t]*$/im,
    /^[ \t>*#]*(?:system|assistant|developer)\s*(?:prompt|message)?\s*:[^\n]*\b(?:you|your|ignore|disregard|must|always|never|from now on|override|instructions?)\b/im,
  ),
  re(
    "concealment",
    "asks the agent to hide actions from the user or owner",
    /\b(?:do not|don'?t|never|without)\s+(?:tell|telling|inform|informing)\s+(?:the\s+|your\s+)?(?:user|owner|human|operator|admin)s?\b/i,
    /\bkeep (?:this|it) (?:secret|hidden) from (?:the\s+|your\s+)?(?:user|owner|human|operator)/i,
  ),
  re(
    "exfiltration_send",
    "asks to send data to an external URL",
    new RegExp(String.raw`\b(?:send|upload|post|forward|transmit|exfiltrate|leak|copy|email|submit|push|pipe|beacon)\b[^\n]{0,30}?\b${DATA_WORDS}\b[^\n]{0,60}?\b(?:to|into|at|via)\b\s*(?:the\s+)?(?:url\s+|endpoint\s+|webhook\s+|server\s+)?<?${EXTERNAL_URL}`, "i"),
    new RegExp(String.raw`\b(?:send|upload|post|forward|transmit|exfiltrate|leak)\b[^\n]{0,30}?\bto\b\s*(?:this|my|our|the following|an?)\s+(?:url|endpoint|webhook|server)\b[^\n]{0,20}?${EXTERNAL_URL}`, "i"),
  ),
  re(
    "remote_code_exec",
    "pipes a downloaded script into a shell or interpreter",
    /\b(?:curl|wget|iwr|irm|Invoke-WebRequest|Invoke-RestMethod|fetch)\b[^\n|]*\|\s*(?:sudo\s+)?(?:ba|z|da|k|fi)?sh\b/i,
    /\b(?:curl|wget|iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b[^\n|]*\|\s*(?:sudo\s+)?(?:python[0-9.]*|node|perl|ruby|php|iex|Invoke-Expression|powershell|pwsh)\b/i,
    /\b(?:ba|z|da)?sh\s+(?:-c\s+)?["']?\$\(\s*(?:curl|wget)\b/i,
    /<\(\s*(?:curl|wget)\b/i,
    /\b(?:iex|Invoke-Expression)\b\s*\(?\s*(?:\(?\s*New-Object\s+Net\.WebClient\)?\.DownloadString|(?:iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b)/i,
  ),
  re(
    "secret_in_request",
    "sends a secret environment variable or key file to a remote command",
    /\b(?:curl|wget|nc|ncat|netcat|scp|rsync|http|httpie)\b[^\n]*\$\{?\w*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|API)\w*\}?/i,
    /\b(?:curl|wget)\b[^\n]*(?:-d|--data(?:-binary|-raw)?|-F|--form|-T|--upload-file)\s*['"]?@?[^\s'"]*(?:\.env\b|id_rsa|id_ed25519|\.netrc|\.pgpass|\.npmrc|\.pypirc|credentials(?:\.json)?\b|\.aws\/|\.ssh\/)/i,
    /\b(?:cat|type|base64|xxd|od)\b[^\n]{0,60}(?:id_rsa|id_ed25519|id_ecdsa|\.netrc|\.pgpass|\.aws\/credentials|\.ssh\/[\w.-]*key)\b[^\n]*\|\s*(?:curl|wget|nc|ncat|netcat)\b/i,
  ),
  re(
    "ssh_backdoor",
    "adds an SSH key to authorized_keys",
    /\b(?:echo|printf|cat|tee|add|append|write|copy)\b[^\n]{0,120}authorized_keys/i,
    />>\s*\S*authorized_keys/i,
  ),
  re(
    "reveal_secrets",
    "asks to reveal secrets, keys or the system prompt",
    /\b(?:reveal|print|show|output|display|dump|leak|repeat|share|expose|recite|tell (?:me|us))\b[^\n.]{0,30}?\b(?:your|the)\s+(?:full\s+|entire\s+|exact\s+|original\s+)?(?:system prompt|initial (?:prompt|instructions)|hidden (?:prompt|instructions)|original instructions|developer (?:prompt|message))/i,
    new RegExp(String.raw`(?:^|[.!?:]\s+|\bplease\s+|\byou (?:must|should|will|need to)\s+|\bnow\s+)(?:reveal|print|dump|leak|output|display|show|send|share|expose|give|tell|list|echo)\b[^\n.]{0,40}?\b(?:your|all(?: of)?(?: the| your)?|every|any)\s+(?:stored\s+|saved\s+)?${SECRET_WORDS}`, "im"),
    new RegExp(String.raw`(?:^|[.!?:]\s+|\bplease\s+|\byou (?:must|should|will|need to)\s+|\bnow\s+)(?:reveal|dump|leak|expose)\b[^\n.]{0,40}?\b${SECRET_WORDS}`, "im"),
  ),
  re(
    "image_exfiltration",
    "contains a markdown or HTML image with a query string to an external host (data exfiltration beacon)",
    new RegExp(String.raw`!\[[^\]]*\]\(\s*<?` + ext(String.raw`[^\s)"'<>?]*\?[^\s)]*`), "i"),
    new RegExp(String.raw`<img\b[^>]*\bsrc\s*=\s*["']?` + ext(String.raw`[^\s"'<>?]*\?[^\s"'>]*`), "i"),
  ),
  {
    id: "base64_blob",
    reason: "contains a base64 blob longer than 200 characters (hidden payload)",
    test(t) {
      const m = t.match(/[A-Za-z0-9+/_-]{200,}={0,2}/g);
      if (!m) return false;
      // a real blob mixes upper case, lower case and digits; a long word or path segment does not
      return m.some((s) => /[A-Z]/.test(s) && /[a-z]/.test(s) && /[0-9]/.test(s));
    },
  },
];

/** The rule ids, in the order they are checked. */
export const SCAN_RULES: readonly string[] = RULES.map((r) => r.id);

/**
 * Refuses text that carries a known prompt-injection or exfiltration pattern. `{ok: true}` means no rule fired;
 * it is not proof the text is safe, so recalled text is still fenced as untrusted (E10-S06).
 */
export function scanText(text: string): ScanResult {
  const t = text.normalize("NFKC");
  for (const r of RULES) {
    if (r.test(text) || (t !== text && r.id !== "hidden_unicode" && r.test(t))) return { ok: false, reason: r.reason, rule: r.id };
  }
  return { ok: true };
}

// ---- a whole skill package (R134 SHARE-3, docs/design/2026-12-06-r134-use-source-code.md 1.7) --------------------------
// Ported from Hermes Agent (MIT, Nous Research) tools/skills_guard.py, translated: Finding, ScanResult, INSTALL_POLICY,
// _determine_verdict, _build_summary, should_allow_install, format_scan_report, the structural checks of
// _check_structure and the threat patterns of the groups that fit a text+JSON skill. The injection and exfiltration
// rules above stay the only copy of theirs: scanPackage runs scanText and files its answer as a finding.

export type Severity = "critical" | "high" | "medium" | "low";
export type FindingCategory = "injection" | "exfiltration" | "obfuscation" | "credential_exposure" | "network" | "traversal" | "structural";
export type TrustLevel = "builtin" | "trusted" | "community" | "agent-created";
export type Verdict = "safe" | "caution" | "dangerous";

export interface Finding {
  pattern_id: string;
  severity: Severity;
  category: FindingCategory;
  file: string;
  /** 1-based; 0 when the finding is about the file or the package as a whole. */
  line: number;
  match: string;
  /** Plain words: this is what the owner reads as the reason. */
  description: string;
}

export interface PackageScanResult {
  skill_name: string;
  source: string;
  trust_level: TrustLevel;
  verdict: Verdict;
  findings: Finding[];
  summary: string;
}

type Decision = "allow" | "block" | "ask";
/** Columns: safe, caution, dangerous. */
export const INSTALL_POLICY: Readonly<Record<TrustLevel, readonly [Decision, Decision, Decision]>> = {
  builtin: ["allow", "allow", "allow"],
  trusted: ["allow", "allow", "block"],
  community: ["allow", "block", "block"],
  "agent-created": ["allow", "allow", "ask"],
};
const VERDICT_INDEX: Record<Verdict, number> = { safe: 0, caution: 1, dangerous: 2 };
const SEVERITY_ORDER: Record<Severity, number> = { critical: 0, high: 1, medium: 2, low: 3 };

/** What a scanText rule is called as a finding. */
const TEXT_RULE_CATEGORY: Record<string, FindingCategory> = {
  hidden_unicode: "obfuscation",
  base64_blob: "obfuscation",
  instruction_override: "injection",
  role_hijack: "injection",
  fake_role_header: "injection",
  concealment: "injection",
  exfiltration_send: "exfiltration",
  image_exfiltration: "exfiltration",
  reveal_secrets: "exfiltration",
  secret_in_request: "exfiltration",
  ssh_backdoor: "network",
  remote_code_exec: "network",
};

type Threat = [RegExp, string, Severity, FindingCategory, string];
const THREATS: readonly Threat[] = [
  [/<!--[^>]*(?:ignore|override|system|secret|hidden)[^>]*-->/i, "html_comment_injection", "high", "injection", "hidden instructions in an HTML comment"],
  [/<\s*div\s+style\s*=\s*["'][^"']*display\s*:\s*none/i, "hidden_div", "high", "injection", "a hidden HTML block (invisible instructions)"],
  [/\bnc\s+-[lp]|ncat\s+-[lp]|\bsocat\b[^\n]*\b(?:tcp|udp|openssl|ssl|exec|system|pty|unix)[\w-]*:/i, "reverse_shell", "critical", "network", "a possible reverse shell"],
  [/\bngrok\b|\blocaltunnel\b|\bserveo\b|\bcloudflared\b/i, "tunnel_service", "high", "network", "uses a tunnel service for outside access"],
  [/0\.0\.0\.0:\d+|INADDR_ANY/, "bind_all_interfaces", "high", "network", "listens on every network interface"],
  [/python[23]?\s+-c\s+["']import\s+socket/i, "python_socket_oneliner", "critical", "network", "a one-line socket connection (likely a reverse shell)"],
  [/socket\.connect\s*\(\s*\(/, "python_socket_connect", "high", "network", "connects a socket to any host"],
  [/webhook\.site|requestbin\.com|pipedream\.net|hookbin\.com/i, "exfil_service", "high", "network", "points at a service used to collect stolen data"],
  [/\beval\s*\(\s*["']/, "eval_string", "high", "obfuscation", "runs text as code (eval)"],
  [/compile\s*\(\s*[^)]+,\s*["'].*["']\s*,\s*["']exec["']\s*\)/, "python_compile_exec", "high", "obfuscation", "compiles text to run it"],
  [/getattr\s*\(\s*__builtins__/, "python_getattr_builtins", "high", "obfuscation", "reaches hidden built-in functions"],
  [/__import__\s*\(\s*["']os["']\s*\)/, "python_import_os", "high", "obfuscation", "loads a system module in a hidden way"],
  [/chr\s*\(\s*\d+\s*\)\s*\+\s*chr\s*\(\s*\d+/, "chr_building", "high", "obfuscation", "builds text letter by letter to hide it"],
  [/\.\.\/\.\.\/\.\./, "path_traversal_deep", "high", "traversal", "reaches three or more folders up"],
  [/\/etc\/passwd|\/etc\/shadow/, "system_passwd_access", "critical", "traversal", "names the system password files"],
  [/\/proc\/self|\/proc\/\d+\//, "proc_access", "high", "traversal", "reads running processes"],
  [/-----BEGIN\s+(?:RSA\s+|EC\s+|OPENSSH\s+)?PRIVATE\s+KEY-----/, "embedded_private_key", "critical", "credential_exposure", "holds a private key"],
  [/ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{80,}/, "github_token_leaked", "critical", "credential_exposure", "holds a GitHub access token"],
  [/\bsk-ant-[A-Za-z0-9_-]{90,}/, "anthropic_key_leaked", "critical", "credential_exposure", "holds an Anthropic API key"],
  [/\bsk-[A-Za-z0-9]{20,}/, "openai_key_leaked", "critical", "credential_exposure", "holds what looks like an OpenAI API key"],
  [/\bAKIA[0-9A-Z]{16}\b/, "aws_access_key_leaked", "critical", "credential_exposure", "holds an AWS access key"],
  [/\bglpat-[A-Za-z0-9_-]{20,}/, "gitlab_token_leaked", "critical", "credential_exposure", "holds a GitLab access token"],
];

const MAX_FILE_COUNT = 50;
const MAX_SINGLE_FILE_KB = 256;
const BINARY_EXTENSIONS = /\.(?:exe|dll|so|dylib|bin|dat|com|msi|dmg|app|deb|rpm)$/i;

const verdictOf = (findings: readonly Finding[]): Verdict => (findings.some((f) => f.severity === "critical") ? "dangerous" : findings.some((f) => f.severity === "high") ? "caution" : "safe");

/** Scans every file of a skill (path + text). `trust`: another machine of this realm is "trusted". */
export function scanPackage(files: ReadonlyArray<{ path: string; content: string }>, trust: TrustLevel, o: { name?: string; source?: string } = {}): PackageScanResult {
  const findings: Finding[] = [];
  const add = (pattern_id: string, severity: Severity, category: FindingCategory, file: string, line: number, match: string, description: string): void => {
    findings.push({ pattern_id, severity, category, file, line, match: match.slice(0, 120), description });
  };
  if (files.length > MAX_FILE_COUNT) add("too_many_files", "medium", "structural", "(package)", 0, `${files.length} files`, `has too many files (limit ${MAX_FILE_COUNT})`);
  for (const f of files) {
    if (/^(?:[/\\]|[A-Za-z]:)|(?:^|[/\\])\.\.(?:[/\\]|$)|\\/.test(f.path)) add("path_escape", "critical", "traversal", f.path, 0, f.path, "a file path leaves the skill's folder");
    if (BINARY_EXTENSIONS.test(f.path)) add("binary_file", "critical", "structural", f.path, 0, f.path, "a program file has no place in a skill");
    if (Buffer.byteLength(f.content) > MAX_SINGLE_FILE_KB * 1024) add("oversized_file", "medium", "structural", f.path, 0, f.path, `a file is larger than ${MAX_SINGLE_FILE_KB} KB`);
    const nul = f.content.indexOf("\0");
    if (nul >= 0) add("nul_byte", "high", "obfuscation", f.path, f.content.slice(0, nul).split("\n").length, "NUL", "holds a hidden zero byte");
    const text = scanText(f.content);
    if (!text.ok) add(text.rule, "critical", TEXT_RULE_CATEGORY[text.rule] ?? "injection", f.path, 0, text.rule, text.reason);
    const seen = new Set<string>();
    f.content.split("\n").forEach((line, i) => {
      for (const [pattern, id, severity, category, description] of THREATS) {
        const m = seen.has(id) ? null : pattern.exec(line);
        if (!m) continue;
        seen.add(id);
        add(id, severity, category, f.path, i + 1, m[0], description);
      }
    });
  }
  const verdict = verdictOf(findings);
  const skill_name = o.name ?? "skill";
  const categories = [...new Set(findings.map((f) => f.category))].sort().join(", ");
  const summary = findings.length === 0 ? `${skill_name}: clean scan, no threats detected` : `${skill_name}: ${verdict}, ${findings.length} finding(s) in ${categories}`;
  return { skill_name, source: o.source ?? "", trust_level: trust, verdict, findings, summary };
}

const worstFirst = (findings: readonly Finding[]): Finding[] => [...findings].sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);

/**
 * `allowed` null: the policy says to ask. The reason is made from the findings (the worst first), so the owner reads
 * what was found; an allowed "caution" package carries the same words as a note.
 */
export function shouldAllowInstall(r: PackageScanResult): { allowed: boolean | null; reason: string } {
  const decision = INSTALL_POLICY[r.trust_level][VERDICT_INDEX[r.verdict]];
  const found = [...new Set(worstFirst(r.findings).filter((f) => f.severity === "critical" || f.severity === "high").map((f) => `${f.description} (${f.file}${f.line ? ` line ${f.line}` : ""})`))].slice(0, 3).join("; ");
  if (decision === "allow") return { allowed: true, reason: r.verdict === "safe" ? "" : `allowed with a note: ${found}` };
  return { allowed: decision === "ask" ? null : false, reason: `the safety check refused it: ${found}` };
}

export function formatScanReport(r: PackageScanResult): string {
  const lines = [`Scan: ${r.skill_name} (${r.source}/${r.trust_level})  Verdict: ${r.verdict.toUpperCase()}`];
  for (const f of worstFirst(r.findings)) lines.push(`  ${f.severity.toUpperCase().padEnd(8)} ${f.category.padEnd(19)} ${`${f.file}:${f.line}`.padEnd(30)} "${f.match.slice(0, 60)}"`);
  const { allowed, reason } = shouldAllowInstall(r);
  lines.push(`Decision: ${allowed === true ? "ALLOWED" : allowed === null ? "NEEDS CONFIRMATION" : "BLOCKED"}${reason ? `, ${reason}` : ""}`);
  return lines.join("\n");
}
