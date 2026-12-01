// R77 (v0.11.2): a stand-in VoiceEngine for other cards' tests. No model, no worker, no files: speech-to-text gives a
// fixed text for a given audio length, text-to-speech gives a short tone per sentence.
import { splitSentences, type SttResult, type TtsOptions, type TtsResult, type VoiceEngine } from "./engine.ts";

export interface FakeVoiceOptions {
  /** Text to return for an audio length (in samples). Other lengths get `fallback`-style text: "heard N samples". */
  texts?: Record<number, string>;
  lang?: string;
}

export class FakeVoiceEngine implements VoiceEngine {
  /** Every stt call's audio length and every tts call's text, in order (for assertions). */
  readonly sttCalls: number[] = [];
  readonly ttsCalls: string[] = [];
  private closed = false;
  private readonly opts: FakeVoiceOptions;
  constructor(opts: FakeVoiceOptions = {}) {
    this.opts = opts;
  }

  async stt(pcm16k: Int16Array): Promise<SttResult> {
    if (this.closed) throw new Error("voice engine closed");
    this.sttCalls.push(pcm16k.length);
    return { text: this.opts.texts?.[pcm16k.length] ?? `heard ${pcm16k.length} samples`, lang: this.opts.lang ?? "en", ms: 1 };
  }

  async tts(text: string, o: TtsOptions): Promise<TtsResult> {
    if (this.closed) throw new Error("voice engine closed");
    this.ttsCalls.push(text);
    const sentences = splitSentences(text);
    const n = Math.max(1, sentences.length);
    for (let i = 0; i < n; i++) o.onChunk(tone(), i === n - 1);
    return { first_audio_ms: 1, ms: n };
  }

  async close(): Promise<void> {
    this.closed = true;
  }
}

/** 0.1 s of a 440 Hz sine at 24 kHz, 16-bit, a quarter of full scale. */
function tone(): Int16Array {
  const out = new Int16Array(2400);
  for (let i = 0; i < out.length; i++) out[i] = Math.round(Math.sin((2 * Math.PI * 440 * i) / 24000) * 8000);
  return out;
}
