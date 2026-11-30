// Secrets are never stored by a recording (R72). Typed text is dropped, and only its length is kept, when the field is
// a password / one-time code / key / card field, or when the text itself looks like a token, key or card number.

const SECRET_WORDS = /\b(pass(word|code|phrase)?|pwd|secret|token|api[\s_-]?key|private[\s_-]?key|otp|2fa|mfa|one[\s_-]?time|verification code|security code|cvv|cvc|card number|credit card|pin)\b/i;

/** True when a field's role or name says it takes a secret. */
export function secretField(f: { role?: string; name?: string; sensitive?: boolean }): boolean {
  if (f.sensitive === true) return true;
  return SECRET_WORDS.test(`${f.name ?? ""}`);
}

function luhn(digits: string): boolean {
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48;
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

/** True when the text itself looks like a credential: a bearer / JWT / vendor key, a long random string, a card number. */
export function secretText(text: string): boolean {
  const t = text.trim();
  if (t === "") return false;
  if (/^eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*$/.test(t)) return true; // JWT
  if (/\b(sk|pk|rk|ghp|gho|ghs|xox[abprs]|AKIA|AIza)[-_A-Za-z0-9]{12,}/.test(t)) return true; // vendor keys
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(t)) return true;
  if (/^(bearer|basic)\s+\S{12,}$/i.test(t)) return true;
  const digits = t.replace(/[\s-]/g, "");
  if (/^\d{13,19}$/.test(digits) && luhn(digits)) return true; // card number
  // one long unbroken string with letters and digits mixed (a generated key), not a sentence or a plain word
  if (!/\s/.test(t) && t.length >= 24 && /[A-Za-z]/.test(t) && /\d/.test(t) && /^[A-Za-z0-9+/=_-]+$/.test(t)) return true;
  return false;
}
