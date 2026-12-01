// Ported from hermes-talk (c) 2026 SmokeDev, MIT
// Gapless 24 kHz PCM player with instant stop, generation guard, and stateful resampler.

/**
 * Decode base64 little-endian mono Int16 PCM into normalized Float32 samples in [-1, 1].
 * @param {string} b64
 * @returns {Float32Array}
 */
export function pcm16Base64ToFloat32(b64) {
  if (!b64) return new Float32Array(0);
  const bin = globalThis.atob(b64);
  const byteLen = bin.length;
  const bytes = new Uint8Array(byteLen);
  for (let i = 0; i < byteLen; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  const count = Math.floor(byteLen / 2);
  const out = new Float32Array(count);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < count; i++) {
    out[i] = view.getInt16(i * 2, true) / 32768;
  }
  return out;
}

/**
 * Normalize an incoming PCM chunk (base64 string, Int16Array, Uint8Array, or Float32Array) to Float32Array.
 * @param {string | Int16Array | Uint8Array | Float32Array} chunk
 * @returns {Float32Array}
 */
function toFloat32Samples(chunk) {
  if (!chunk) return new Float32Array(0);
  if (typeof chunk === "string") return pcm16Base64ToFloat32(chunk);
  if (chunk instanceof Float32Array) return chunk;
  if (chunk instanceof Int16Array) {
    const out = new Float32Array(chunk.length);
    for (let i = 0; i < chunk.length; i++) out[i] = chunk[i] / 32768;
    return out;
  }
  if (chunk instanceof Uint8Array) {
    const count = Math.floor(chunk.byteLength / 2);
    const view = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    const out = new Float32Array(count);
    for (let i = 0; i < count; i++) out[i] = view.getInt16(i * 2, true) / 32768;
    return out;
  }
  return new Float32Array(0);
}

/**
 * Create a stateful linear resampler that carries boundary phase & sample across chunks.
 */
function createStatefulResampler() {
  let hasPrev = false;
  let prevSample = 0;
  let pos = 0;
  let lastInRate = 0;
  let lastOutRate = 0;

  return {
    reset() {
      hasPrev = false;
      prevSample = 0;
      pos = 0;
      lastInRate = 0;
      lastOutRate = 0;
    },
    process(input, inRate, outRate) {
      if (!input || input.length === 0) return new Float32Array(0);
      if (inRate === outRate) return input;
      if (inRate !== lastInRate || outRate !== lastOutRate) {
        hasPrev = false;
        prevSample = 0;
        pos = 0;
        lastInRate = inRate;
        lastOutRate = outRate;
      }

      const step = inRate / outRate;
      const out = [];
      const n = input.length;

      if (hasPrev) {
        while (pos < 0) {
          const frac = pos + 1;
          out.push(prevSample + (input[0] - prevSample) * frac);
          pos += step;
        }
      } else if (pos < 0) {
        pos = 0;
      }

      while (pos < n - 1) {
        const idx = Math.floor(pos);
        const frac = pos - idx;
        const s0 = input[idx];
        const s1 = input[idx + 1];
        out.push(s0 + (s1 - s0) * frac);
        pos += step;
      }

      prevSample = input[n - 1];
      hasPrev = true;
      pos -= n;

      return Float32Array.from(out);
    },
  };
}

/**
 * Create a gapless 24 kHz PCM player with instant stop and generation tracking.
 * @param {object} [opts]
 * @param {typeof AudioContext} [opts.AudioContext]
 * @param {number} [opts.sampleRate=24000]
 * @param {() => void} [opts.onIdle]
 */
export function createVoicePlayer({
  AudioContext: AudioContextCtor = globalThis.AudioContext || globalThis.webkitAudioContext,
  sampleRate = 24000,
  onIdle,
} = {}) {
  let ctx = null;
  let nextTime = 0;
  let generation = 0;
  const activeSources = new Set();
  const resampler = createStatefulResampler();

  function ensureContext() {
    if (ctx && ctx.state !== "closed") return ctx;
    if (typeof AudioContextCtor !== "function") {
      throw new Error("AudioContext unavailable");
    }
    try {
      ctx = new AudioContextCtor({ sampleRate });
    } catch {
      ctx = new AudioContextCtor();
    }
    if (ctx.state === "suspended" && typeof ctx.resume === "function") {
      Promise.resolve(ctx.resume()).catch(() => {});
    }
    return ctx;
  }

  function enqueue(pcm16, rate = sampleRate, gen = generation) {
    if (gen !== generation) return false;
    const raw = toFloat32Samples(pcm16);
    if (raw.length === 0) return false;

    const ac = ensureContext();
    if (gen !== generation) return false;

    const targetRate = ac.sampleRate || rate;
    const samples = targetRate === rate ? raw : resampler.process(raw, rate, targetRate);
    if (samples.length === 0) return false;

    const buffer = ac.createBuffer(1, samples.length, targetRate);
    if (typeof buffer.copyToChannel === "function") {
      buffer.copyToChannel(samples, 0);
    } else {
      buffer.getChannelData(0).set(samples);
    }

    const src = ac.createBufferSource();
    src.buffer = buffer;
    src.connect(ac.destination);

    const now = typeof ac.currentTime === "number" ? ac.currentTime : 0;
    const startAt = Math.max(now, nextTime);
    const duration = typeof buffer.duration === "number" ? buffer.duration : samples.length / targetRate;
    nextTime = startAt + duration;

    activeSources.add(src);
    src.onended = () => {
      activeSources.delete(src);
      if (activeSources.size === 0 && gen === generation) {
        onIdle?.();
      }
    };

    src.start(startAt);
    return true;
  }

  function stop() {
    generation += 1;
    nextTime = 0;
    resampler.reset();
    for (const src of activeSources) {
      try {
        src.onended = null;
      } catch {}
      try {
        src.stop(0);
      } catch {}
      try {
        src.disconnect();
      } catch {}
    }
    activeSources.clear();
  }

  function close() {
    stop();
    if (ctx) {
      const current = ctx;
      ctx = null;
      try {
        if (current.state !== "closed" && typeof current.close === "function") {
          Promise.resolve(current.close()).catch(() => {});
        }
      } catch {}
    }
  }

  return {
    enqueue,
    stop,
    close,
    get generation() {
      return generation;
    },
    get isPlaying() {
      return activeSources.size > 0;
    },
  };
}
