// @trellis/canvas stream parser (specs/008-app-control-slice design decision 5;
// docs/spec/05-design.md sections 10.2, 10.3, 10.7).
// Plain ES module, no DOM access, no dependencies.
// Wire framing: [u32 big-endian header length][UTF-8 JSON header][body bytes].

const DEFAULT_MAX_HEADER_BYTES = 64 * 1024;
const DEFAULT_MAX_BODY_BYTES = 512 * 1024;

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

/**
 * Encode one framed message: [u32 BE headerLen][JSON header][body].
 * When `body` is non-empty and `header.body_len` is omitted, `body_len` is added to the serialized header.
 */
export function encodeFrameMessage(header, body = new Uint8Array(0)) {
  if (header === null || typeof header !== "object" || Array.isArray(header)) {
    throw new TypeError("frame header must be a non-null JSON object");
  }
  if (!(body instanceof Uint8Array)) {
    throw new TypeError("frame body must be a Uint8Array");
  }
  if (header.body_len !== undefined && header.body_len !== body.byteLength) {
    throw new RangeError(`header.body_len (${header.body_len}) does not match body byteLength (${body.byteLength})`);
  }
  const wireHeader =
    body.byteLength > 0 && header.body_len === undefined
      ? { ...header, body_len: body.byteLength }
      : header;
  const headerBytes = utf8Encoder.encode(JSON.stringify(wireHeader));
  if (headerBytes.byteLength === 0) {
    throw new RangeError("frame header cannot be empty");
  }
  const out = new Uint8Array(4 + headerBytes.byteLength + body.byteLength);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  view.setUint32(0, headerBytes.byteLength, false);
  out.set(headerBytes, 4);
  if (body.byteLength > 0) {
    out.set(body, 4 + headerBytes.byteLength);
  }
  return out;
}

/**
 * Incremental parser for `[u32 BE header length][JSON header][body]` chunks.
 */
export class FrameStreamParser {
  #maxHeaderBytes;
  #maxBodyBytes;
  #buf = new Uint8Array(0);
  #offset = 0;
  #state = "header_len"; // "header_len" | "header" | "body"
  #headerLen = 0;
  #header = null;
  #bodyLen = 0;

  constructor(options = {}) {
    this.#maxHeaderBytes = options.maxHeaderBytes ?? DEFAULT_MAX_HEADER_BYTES;
    this.#maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  }

  /** Number of unparsed bytes currently buffered. */
  get pendingBytes() {
    return this.#buf.byteLength - this.#offset;
  }

  /** Reset parser buffer and state. */
  reset() {
    this.#buf = new Uint8Array(0);
    this.#offset = 0;
    this.#state = "header_len";
    this.#headerLen = 0;
    this.#header = null;
    this.#bodyLen = 0;
  }

  /** Push a chunk and return all complete `{ header, body }` messages parsed so far. */
  push(chunk) {
    if (!(chunk instanceof Uint8Array)) {
      if (chunk instanceof ArrayBuffer) {
        chunk = new Uint8Array(chunk);
      } else if (ArrayBuffer.isView(chunk)) {
        chunk = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      } else {
        throw new TypeError("chunk must be a Uint8Array or ArrayBufferView");
      }
    }
    if (chunk.byteLength > 0) {
      this.#append(chunk);
    }

    const messages = [];
    while (true) {
      const available = this.#buf.byteLength - this.#offset;
      if (this.#state === "header_len") {
        if (available < 4) break;
        const view = new DataView(this.#buf.buffer, this.#buf.byteOffset + this.#offset, 4);
        const len = view.getUint32(0, false);
        if (len === 0 || len > this.#maxHeaderBytes) {
          throw new RangeError(`invalid frame header length: ${len}`);
        }
        this.#offset += 4;
        this.#headerLen = len;
        this.#state = "header";
      } else if (this.#state === "header") {
        if (available < this.#headerLen) break;
        const headerSlice = this.#buf.subarray(this.#offset, this.#offset + this.#headerLen);
        const jsonText = utf8Decoder.decode(headerSlice);
        const parsed = JSON.parse(jsonText);
        if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new TypeError("frame header JSON must be an object");
        }
        let bodyLen = 0;
        if (parsed.body_len !== undefined) {
          if (!Number.isInteger(parsed.body_len) || parsed.body_len < 0 || parsed.body_len > this.#maxBodyBytes) {
            throw new RangeError(`invalid frame body_len: ${parsed.body_len}`);
          }
          bodyLen = parsed.body_len;
        }
        this.#offset += this.#headerLen;
        this.#header = parsed;
        this.#bodyLen = bodyLen;
        this.#state = "body";
      } else {
        if (available < this.#bodyLen) break;
        const body =
          this.#bodyLen === 0
            ? new Uint8Array(0)
            : this.#buf.slice(this.#offset, this.#offset + this.#bodyLen);
        this.#offset += this.#bodyLen;
        messages.push({ header: this.#header, body });
        this.#header = null;
        this.#headerLen = 0;
        this.#bodyLen = 0;
        this.#state = "header_len";
      }
    }

    this.#compact();
    return messages;
  }

  /** Verify the stream ended cleanly on a message boundary. */
  finish() {
    if (this.pendingBytes > 0 || this.#state !== "header_len") {
      throw new Error(`truncated frame stream: ${this.pendingBytes} trailing bytes in state ${this.#state}`);
    }
  }

  #append(chunk) {
    const remaining = this.#buf.byteLength - this.#offset;
    if (remaining === 0) {
      this.#buf = chunk.slice();
      this.#offset = 0;
      return;
    }
    const next = new Uint8Array(remaining + chunk.byteLength);
    next.set(this.#buf.subarray(this.#offset), 0);
    next.set(chunk, remaining);
    this.#buf = next;
    this.#offset = 0;
  }

  #compact() {
    if (this.#offset === 0) return;
    if (this.#offset === this.#buf.byteLength) {
      this.#buf = new Uint8Array(0);
      this.#offset = 0;
      return;
    }
    // Compact once consumed prefix exceeds half the buffer or 4 KB.
    if (this.#offset >= 4096 && this.#offset * 2 >= this.#buf.byteLength) {
      this.#buf = this.#buf.slice(this.#offset);
      this.#offset = 0;
    }
  }
}

/**
 * Async generator yielding `{ header, body }` messages from a Web ReadableStream or AsyncIterable.
 */
export async function* parseFrameStream(source, options = {}) {
  const parser = new FrameStreamParser(options);
  if (source && typeof source.getReader === "function") {
    const reader = source.getReader();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) {
          for (const msg of parser.push(value)) {
            yield msg;
          }
        }
      }
      parser.finish();
    } finally {
      reader.releaseLock();
    }
    return;
  }

  for await (const chunk of source) {
    if (chunk) {
      for (const msg of parser.push(chunk)) {
        yield msg;
      }
    }
  }
  parser.finish();
}
