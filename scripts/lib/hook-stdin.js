// The hook's stdin, read asynchronously so the hook deadline can stop a stalled read,
// and capped so an input too large to parse safely never reaches JSON.parse.

import { getHeapStatistics } from 'node:v8';

// Above this the input is not parsed and the hook writes the constant-size unknown-shape output (Ruling 43).
export const MAX_INPUT_BYTES = 16 * 1024 * 1024;
// Main-thread heap the hook needs per input byte, plus a fixed base. Measured (Node 26) by bisecting adversarial
// inputs (empty objects, nested arrays, PII objects): the largest that never crashed was 2 MiB at a 160 MiB heap
// limit, 4 at 224, 8.5 at 352 and 16 at 608, so the worst case was 48 bytes of heap above the base per input byte.
// 96 doubles that; a heap limit of 1600 MiB or more (the default on a 64-bit machine with 8 GB) keeps the full 16 MiB.
const HEAP_BASE_BYTES = 64 * 1024 * 1024;
const HEAP_BYTES_PER_INPUT_BYTE = 96;

/** The read cap for this process: 16 MiB, lowered in proportion when the V8 heap limit is too small for it. */
export function readCapBytes(heapLimit = getHeapStatistics().heap_size_limit) {
  const affordable = Math.floor(Math.max(0, heapLimit - HEAP_BASE_BYTES) / HEAP_BYTES_PER_INPUT_BYTE);
  return Math.min(MAX_INPUT_BYTES, affordable);
}

export class InputTooLargeError extends Error {
  constructor(maxBytes) {
    super(`stdin exceeds ${maxBytes} bytes`);
    this.name = 'InputTooLargeError';
  }
}

/** Reads the whole stream as UTF-8. Rejects once it exceeds maxBytes; an abort destroys the stream. */
export async function readStdin({ signal, stream = process.stdin, maxBytes = readCapBytes() } = {}) {
  const stop = () => stream.destroy();
  signal?.addEventListener('abort', stop, { once: true });
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of stream) {
      size += chunk.length;
      if (size > maxBytes) throw new InputTooLargeError(maxBytes);
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString('utf8');
  } finally {
    signal?.removeEventListener('abort', stop);
  }
}
