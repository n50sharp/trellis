// R120 (Kheira v1.0.6): judge risky button/skill names by verb + object rather than a bare verb match.
// View/camera/filter/zoom/layer resets and clears are safe; account/data/file/order/payment/message actions and unknown objects stay refused.

const SAFE_RESET_CLEAR_OBJECT = /\b(views?|cameras?|filters?|zooms?|layers?)\b/i;
const RISKY_OBJECT = /\b(accounts?|data|files?|orders?|payments?|messages?|settings?|profiles?|passwords?|sessions?|tokens?|keys?|caches?|history|everything)\b/i;
const RESET_CLEAR_VERB = /^(?:reset|resets|resetting|clear|clears|clearing)$/i;

/**
 * Returns true when `text` names a risky action given `riskyVerbs`.
 * Any risky verb other than reset/clear is always risky; reset/clear is safe only when paired with a known safe view/filter/zoom/layer/camera object and no risky object.
 */
export function isRiskyByVerbAndObject(text: string, riskyVerbs: RegExp): boolean {
  const re = riskyVerbs.global ? riskyVerbs : new RegExp(riskyVerbs.source, `${riskyVerbs.flags}g`);
  re.lastIndex = 0;
  const matches = text.match(re);
  if (!matches || matches.length === 0) return false;
  if (matches.some((m) => !RESET_CLEAR_VERB.test(m))) return true;
  if (RISKY_OBJECT.test(text)) return true;
  if (SAFE_RESET_CLEAR_OBJECT.test(text)) return false;
  return true;
}
