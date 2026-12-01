import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createVoicePlayer, pcm16Base64ToFloat32 } from "./voice-player.mjs";

function encodeInt16Base64(samples) {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples.length; i++) {
    view.setInt16(i * 2, samples[i], true);
  }
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function makeFakeAudioContextClass({ sampleRate = 24000, rejectRateOption = false } = {}) {
  const created = [];
  class FakeAudioContext {
    constructor(opts) {
      if (rejectRateOption && opts && opts.sampleRate !== undefined) {
        throw new Error("sampleRate not supported");
      }
      this.sampleRate = sampleRate;
      this.currentTime = 0;
      this.state = "running";
      this.destination = { kind: "destination" };
      this.sources = [];
      this.closed = false;
      created.push(this);
    }
    resume() {
      this.state = "running";
      return Promise.resolve();
    }
    close() {
      this.closed = true;
      this.state = "closed";
      return Promise.resolve();
    }
    createBuffer(channels, length, rate) {
      const data = new Float32Array(length);
      return {
        numberOfChannels: channels,
        length,
        sampleRate: rate,
        duration: length / rate,
        getChannelData: () => data,
      };
    }
    createBufferSource() {
      const src = {
        buffer: null,
        startedAt: null,
        stopped: false,
        disconnected: false,
        onended: null,
        connect: () => {},
        disconnect: () => {
          src.disconnected = true;
        },
        start: (when = 0) => {
          src.startedAt = when;
        },
        stop: () => {
          src.stopped = true;
        },
      };
      this.sources.push(src);
      return src;
    }
  }
  return { FakeAudioContext, created };
}

test("voice-player: schedules chunks gaplessly at 24 kHz", () => {
  const { FakeAudioContext, created } = makeFakeAudioContextClass({ sampleRate: 24000 });
  const player = createVoicePlayer({ AudioContext: FakeAudioContext });

  // 2400 samples = 0.1s at 24 kHz
  const chunk1 = encodeInt16Base64(new Array(2400).fill(16384));
  const chunk2 = encodeInt16Base64(new Array(4800).fill(8192));
  const chunk3 = encodeInt16Base64(new Array(2400).fill(4096));

  const gen = player.generation;
  player.enqueue(chunk1, 24000, gen);
  player.enqueue(chunk2, 24000, gen);

  const ctx = created[0];
  assert.equal(ctx.sources.length, 2);
  assert.equal(ctx.sources[0].startedAt, 0);
  assert.ok(Math.abs(ctx.sources[1].startedAt - 0.1) < 1e-6);

  // Advance currentTime past scheduled end (0.1 + 0.2 = 0.3)
  ctx.currentTime = 1.5;
  player.enqueue(chunk3, 24000, gen);
  assert.equal(ctx.sources.length, 3);
  assert.equal(ctx.sources[2].startedAt, 1.5);
});

test("voice-player: stop() stops all active sources and generation drops late chunks", () => {
  const { FakeAudioContext, created } = makeFakeAudioContextClass({ sampleRate: 24000 });
  const player = createVoicePlayer({ AudioContext: FakeAudioContext });

  const chunk = encodeInt16Base64(new Array(2400).fill(1000));
  const gen1 = player.generation;
  player.enqueue(chunk, 24000, gen1);
  player.enqueue(chunk, 24000, gen1);

  const ctx = created[0];
  assert.equal(ctx.sources.length, 2);
  assert.equal(player.isPlaying, true);

  player.stop();
  assert.equal(player.isPlaying, false);
  assert.equal(ctx.sources[0].stopped, true);
  assert.equal(ctx.sources[0].disconnected, true);
  assert.equal(ctx.sources[1].stopped, true);
  assert.notEqual(player.generation, gen1);

  // Late chunk from gen1 must be dropped
  const played = player.enqueue(chunk, 24000, gen1);
  assert.equal(played, false);
  assert.equal(ctx.sources.length, 2);

  // Chunk with new generation plays at currentTime (reset nextTime)
  ctx.currentTime = 0.5;
  const playedNew = player.enqueue(chunk, 24000, player.generation);
  assert.equal(playedNew, true);
  assert.equal(ctx.sources.length, 3);
  assert.equal(ctx.sources[2].startedAt, 0.5);
});

test("voice-player: stateful resampler carries state when browser refuses 24 kHz", () => {
  const { FakeAudioContext, created } = makeFakeAudioContextClass({
    sampleRate: 48000,
    rejectRateOption: true,
  });
  const player = createVoicePlayer({ AudioContext: FakeAudioContext });

  // Ramp: [0, 1000, 2000] then [3000, 4000] at 24 kHz -> 48 kHz (2x)
  const chunk1 = encodeInt16Base64([0, 1000, 2000]);
  const chunk2 = encodeInt16Base64([3000, 4000]);

  player.enqueue(chunk1, 24000);
  player.enqueue(chunk2, 24000);

  const ctx = created[0];
  assert.equal(ctx.sampleRate, 48000);
  assert.equal(ctx.sources.length, 2);

  const out1 = Array.from(ctx.sources[0].buffer.getChannelData(0));
  const out2 = Array.from(ctx.sources[1].buffer.getChannelData(0));
  // First sample of out2 should start at 2000/32768 (last sample of chunk1),
  // followed by 2500/32768 (midpoint between 2000 and 3000) — proving cross-chunk state!
  assert.ok(Math.abs(out1[0] - 0) < 1e-6);
  assert.ok(Math.abs(out2[0] - 2000 / 32768) < 1e-5);
  assert.ok(Math.abs(out2[1] - 2500 / 32768) < 1e-5);
});

test("voice-player: decodes little-endian Int16 PCM base64", () => {
  const b64 = encodeInt16Base64([-32768, 0, 16384, 32767]);
  const f32 = pcm16Base64ToFloat32(b64);
  assert.equal(f32.length, 4);
  assert.ok(Math.abs(f32[0] - -1) < 1e-6);
  assert.equal(f32[1], 0);
  assert.ok(Math.abs(f32[2] - 0.5) < 1e-5);
  assert.ok(Math.abs(f32[3] - 32767 / 32768) < 1e-5);
});

test("voice-player: no innerHTML in voice-player.mjs", () => {
  const src = readFileSync(fileURLToPath(new URL("./voice-player.mjs", import.meta.url)), "utf8");
  assert.equal(/innerHTML/i.test(src), false);
});
