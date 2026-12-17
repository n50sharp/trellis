// Talk's echo guard: is a transcript only the agent's own spoken reply, heard back through the mic?
// Evidence and design: docs/v1.3.0/k60-talk-echo.md section 5.1 (harness repo), card t_2f5f01b7.
// isTtsEcho and the audible-span ledger are ported from hermes-agent v1.0.2 (MIT, Nous Research):
// apps/desktop/src/lib/voice-tts-echo.ts and voice-audible-speech.ts. The hold after playback is
// hermes-talk's ECHO_GATE_HOLD_MS idea (v0.25.0, MIT, talk_audio.py). See THIRD_PARTY_NOTICES.md.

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
const RETAIN_MS = 60_000;
// A barge-in can be the reply's own echo (250 ms of loud audio is enough), and it closes the audible span at the cut
// while the room, the capture and the STT run on. The reply's last words then come back as their own short capture
// well past HOLD_MS, with nothing audible left to match (sweep, docs/99-v131b-talk-echo-tail.md): 2.4 and 3.5 s in.
// So for this long after a barged capture ends, a short phrase that matches the END of the cut reply is dropped.
const CUT_TAIL_MS = 6000;
const MIN_TAIL_LENGTH = 4;
const LAST_WORDS = 4;
const WORD_SIMILARITY = 0.65; // "carll" vs "card" scores 0.667
// Chinese has no spaces between words, so splitting on spaces would call a whole sentence one word.
const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });
const isShortPhrase = (chars) =>
  chars.length < 12 || [...segmenter.segment(chars.join(""))].filter((s) => s.isWordLike).length <= 2;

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

// Does `chars` look like the last few words of `reply`? Windows a little either side of its length, as STT mangles a word.
// Punctuation is dropped first: the reply ends "now?" and STT writes "now.", which alone costs a short match 0.1.
function endsLike(heardChars, replyChars) {
  const words = (cs) => cs.filter((c) => /[\p{L}\p{N}\s]/u.test(c));
  const chars = words(heardChars);
  const reply = words(replyChars);
  for (let len = Math.max(MIN_TAIL_LENGTH, chars.length - 2); len <= chars.length + 3 && len <= reply.length; len++) {
    if (similar(chars, reply.slice(-len))) return true;
  }
  // STT also clips a word ("Cardll." for "card now."), which no window of the whole tail scores 0.6 on: so every
  // heard word must also be close to one of the reply's last words.
  const heardWords = chars.join("").split(/\s+/).filter(Boolean);
  const tailWords = reply.join("").split(/\s+/).filter(Boolean).slice(-LAST_WORDS);
  return heardWords.length > 0 && heardWords.every((w) => tailWords.some((t) => similarity(Array.from(w), Array.from(t)) >= WORD_SIMILARITY));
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
  /** @type {{at: number, text: string} | null} the last barged capture: when it ended, and the whole reply it cut */
  let lastCut = null;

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
      if (barged) lastCut = { at: now(), text: [heard, ...queued].join(" ") };
      const cutReply = !barged && lastCut && startAt - lastCut.at <= CUT_TAIL_MS ? normalize(lastCut.text) : null;
      return (transcript) => {
        const chars = normalize(transcript);
        if (inHold && chars.length > 0 && isShortPhrase(chars)) return true;
        if (cutReply && chars.length >= MIN_TAIL_LENGTH && isShortPhrase(chars) && endsLike(chars, cutReply)) return true;
        if (isTtsEcho(transcript, heard)) return true;
        // An echo can run on past the cut. Only the whole reply counts then: a window over words nobody
        // heard yet would swallow short real interruptions.
        return barged && queued.length > 0 && similar(chars, normalize([heard, ...queued].join(" ")));
      };
    },
  };
}
