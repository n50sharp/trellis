// Injection and exfiltration scanner for memory, notes and skill writes (card T032 item 4).
// Implements the scan part of story E10-S06 and the "writes scanned for injection and exfiltration patterns;
// refused with reason" criterion of E02-S01 (docs/spec/01-prd.md). Deterministic regular expressions only, so
// a refusal always names the rule that fired. The measured test set is src/testdata/injection-cases.json.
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
