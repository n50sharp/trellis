// Talk's echo guard: is a transcript only the agent's own spoken reply, heard back through the mic?
// Evidence and design: docs/v1.3.0/k60-talk-echo.md section 5.1 (harness repo), card t_2f5f01b7.
// isTtsEcho and the audible-span ledger are ported from hermes-agent v1.0.2 (MIT, Nous Research):
// apps/desktop/src/lib/voice-tts-echo.ts and voice-audible-speech.ts. The hold after playback is
// hermes-talk's ECHO_GATE_HOLD_MS idea (v0.25.0, MIT, talk_audio.py). See THIRD_PARTY_NOTICES.md.
// The reply's late or short tail: docs/99-v131b-talk-echo-tail.md (card t_20a11b02).

const SIMILARITY_THRESHOLD = 0.6;
// Below this a real one-word answer ("yes") would match some same-size window of any reply.
const MIN_FRAGMENT_LENGTH = 10;
// How far back a capture is compared with what was audible: from a barge-in, and from a plain speech start.
const BARGE_WINDOW_MS = 5000;
const POST_PLAYBACK_WINDOW_MS = 3000;
// A room tail is transcribed as a word or two of anything ("Cdinell."), so no text match can catch it: a short
// phrase that starts this soon after playback is dropped whatever it says, a quick "yes" from the owner included.
// Longer than hermes-talk's 300-700 ms hold because the tail was measured starting 750 and 1200 ms after playback.
const HOLD_MS = 2000;
// After the hold, or in a barge-in, a short phrase is dropped only when it sounds like the reply's last words ("For
// now." for "card now?", measured 2.6 s after playback, "Cardill." at 3.3 s). "Yes." and "Not now." stay the owner's.
const TAIL_WINDOW_MS = 4000;
const TAIL_WORDS = 3;
// Under this many letters "no" would match "now".
const MIN_TAIL_LETTERS = 4;
const RETAIN_MS = 60_000;
// Chinese has no spaces between words, so splitting on spaces would call a whole sentence one word.
const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });
const wordsOf = (text) => [...segmenter.segment(text)].filter((s) => s.isWordLike).map((s) => s.segment.toLowerCase());
const isShortPhrase = (chars) => chars.length < 12 || wordsOf(chars.join("")).length <= 2;

// Code points, so UTF-16 pairs (CJK, emoji) stay whole.
const normalize = (text) => Array.from(String(text || "").replace(/\s+/gu, " ").trim().toLowerCase());

/** Python's difflib.SequenceMatcher(None, a, b).ratio(), autojunk included. */
function similarity(a, b) {
  const b2j = new Map();
  b.forEach((ch, j) => {
    const indices = b2j.get(ch);
    if (indices) indices.push(j);
    else b2j.set(ch, [j]);
  });
  if (b.length >= 200) {
    const ntest = Math.floor(b.length / 100) + 1;
    for (const [ch, indices] of b2j) {
      if (indices.length > ntest) b2j.delete(ch);
    }
  }

  function findLongestMatch(alo, ahi, blo, bhi) {
    let besti = alo;
    let bestj = blo;
    let bestsize = 0;
    let j2len = new Map();
    for (let i = alo; i < ahi; i++) {
      const next = new Map();
      for (const j of b2j.get(a[i]) ?? []) {
        if (j < blo) continue;
        if (j >= bhi) break;
        const k = (j2len.get(j - 1) ?? 0) + 1;
        next.set(j, k);
        if (k > bestsize) {
          besti = i - k + 1;
          bestj = j - k + 1;
          bestsize = k;
        }
      }
      j2len = next;
    }
    // Popular characters never seed a match but still extend one, as in CPython.
    while (besti > alo && bestj > blo && a[besti - 1] === b[bestj - 1]) {
      besti--;
      bestj--;
      bestsize++;
    }
    while (besti + bestsize < ahi && bestj + bestsize < bhi && a[besti + bestsize] === b[bestj + bestsize]) bestsize++;
    return [besti, bestj, bestsize];
  }

  let matches = 0;
  const queue = [[0, a.length, 0, b.length]];
  while (queue.length > 0) {
    const [alo, ahi, blo, bhi] = queue.pop();
    const [i, j, k] = findLongestMatch(alo, ahi, blo, bhi);
    if (!k) continue;
    matches += k;
    if (alo < i && blo < j) queue.push([alo, i, blo, j]);
    if (i + k < ahi && j + k < bhi) queue.push([i + k, ahi, j + k, bhi]);
  }
  return (2 * matches) / (a.length + b.length);
}

const similar = (a, b) => similarity(a, b) >= SIMILARITY_THRESHOLD;

/** True when `transcript` is one or two words that sound like as many words from the end of `heard`. */
function isShortTailEcho(transcript, heard) {
  const said = wordsOf(String(transcript || ""));
  if (said.length === 0 || said.length > 2 || said.join("").length < MIN_TAIL_LETTERS) return false;
  const tail = wordsOf(heard).slice(-TAIL_WORDS);
  const a = Array.from(said.join(" "));
  for (let i = 0; i + said.length <= tail.length; i++) {
    if (similar(a, Array.from(tail.slice(i, i + said.length).join(" ")))) return true;
  }
  return false;
}

/**
 * True when `transcript` looks like a capture of `spokenText`: the whole text, or (for a transcript of at
 * least 10 characters) a transcript-sized window of it, is at least 0.6 similar.
 * @param {string} transcript
 * @param {string} spokenText
 * @returns {boolean}
 */
export function isTtsEcho(transcript, spokenText) {
  const a = normalize(transcript);
  const b = normalize(spokenText);
  if (a.length === 0 || b.length === 0) return false;
  if (similar(a, b)) return true;
  if (a.length < MIN_FRAGMENT_LENGTH) return false;
  for (let start = 0; start <= b.length - a.length; start++) {
    if (similar(a, b.slice(start, start + a.length))) return true;
  }
  return false;
}

/**
 * Remembers what was actually audible, and when, so a capture can be checked against it.
 * @param {() => number} now
 */
export function createEchoGuard(now) {
  let spans = [];

  function audibleBetween(from, to) {
    return spans
      .filter((s) => s.startedAt <= to && (s.endedAt ?? Infinity) >= from)
      .map((s) => s.text)
      .join(" ");
  }

  return {
    /** `text` started playing now. Returns the closer for when its audio ends or is cut. */
    audible(text) {
      const t = now();
      spans = spans.filter((s) => s.endedAt === null || t - s.endedAt <= RETAIN_MS);
      const span = { text, startedAt: t, endedAt: null };
      spans.push(span);
      return () => {
        span.endedAt ??= now();
      };
    },

    /**
     * The check for one capture, fixed when the capture ends (the transcript arrives seconds later).
     * @param {number} startAt when the capture started, or when it barged in
     * @param {string[] | null} queued null for a plain capture; for a barge-in, the sentences it cut before they started
     * @returns {(transcript: string) => boolean} true: the transcript is our own voice, do not post it
     */
    capture(startAt, queued) {
      const barged = queued !== null;
      const heard = audibleBetween(startAt - (barged ? BARGE_WINDOW_MS : POST_PLAYBACK_WINDOW_MS), startAt);
      const inHold = !barged && audibleBetween(startAt - HOLD_MS, startAt) !== "";
      const tail = barged ? heard : audibleBetween(startAt - TAIL_WINDOW_MS, startAt);
      return (transcript) => {
        const chars = normalize(transcript);
        if (inHold && chars.length > 0 && isShortPhrase(chars)) return true;
        if (isShortTailEcho(transcript, tail)) return true;
        if (isTtsEcho(transcript, heard)) return true;
        // An echo can run on past the cut. Only the whole reply counts then: a window over words nobody
        // heard yet would swallow short real interruptions.
        return barged && queued.length > 0 && similar(chars, normalize([heard, ...queued].join(" ")));
      };
    },
  };
}
