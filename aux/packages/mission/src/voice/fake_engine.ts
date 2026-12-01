// R77 (v0.11.2): a stand-in VoiceEngine for other cards' tests. No model, no worker, no files: speech-to-text gives a
// fixed text for a given audio length. (R90: no text-to-speech; the node is listen-only.)
import type { SttResult, VoiceEngine } from "./engine.ts";

export interface FakeVoiceOptions {
  /** Text to return for an audio length (in samples). Other lengths get `fallback`-style text: "heard N samples". */
  texts?: Record<number, string>;
  lang?: string;
}

export class FakeVoiceEngine implements VoiceEngine {
  /** Every stt call's audio length, in order (for assertions). */
  readonly sttCalls: number[] = [];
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

  async close(): Promise<void> {
    this.closed = true;
  }
}
