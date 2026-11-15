// The hook's stdin, read asynchronously so the hook deadline can stop a stalled read,
// and capped so an input too large to parse safely never reaches JSON.parse.

import { getHeapStatistics } from 'node:v8';

// Above this the input is not parsed and the hook writes the constant-size unknown-shape output (Ruling 43).
export const MAX_INPUT_BYTES = 16 * 1024 * 1024;
const MiB = 1024 * 1024;
// V8's heap limit is the old generation plus three semi-spaces of young generation (32 MiB each by default on
// 64-bit; `--max-semi-space-size` changes it). Only the old generation holds the parsed input.
const DEFAULT_SEMI_SPACE_MIB = 32;
const SEMI_SPACE_FLAG = /--max[-_]semi[-_]space[-_]size(?:=|\s+)(\d+)/g;
// Old-generation heap the hook needs: a fixed base plus this much per input byte. Measured (Node 26) with adversarial
// inputs (empty objects with one email, nested arrays, two-byte strings): 0.67 MiB crashed at a 32 MiB old space,
// 0.83 MiB passed at 48 MiB, and 2, 4, 8.5 and 16 MiB were the largest safe sizes at 64, 128, 256 and 512 MiB.
// A 24 MiB base and 64 bytes per byte stay below every safe point; an old space of 1048 MiB or more keeps 16 MiB.
const HEAP_BASE_BYTES = 24 * MiB;
const HEAP_BYTES_PER_INPUT_BYTE = 64;

/** The `--max-semi-space-size` in MiB from node flags (last one wins), or V8's 64-bit default. */
export function semiSpaceMiB(flags = [...process.execArgv, process.env.NODE_OPTIONS ?? ''].join(' ')) {
  const values = [...flags.matchAll(SEMI_SPACE_FLAG)].map((m) => Number(m[1]));
  return values.length > 0 ? values.at(-1) : DEFAULT_SEMI_SPACE_MIB;
}

/** The read cap for this process: 16 MiB, lowered in proportion when the old generation is too small for it. */
export function readCapBytes(heapLimit = getHeapStatistics().heap_size_limit, semiMiB = semiSpaceMiB()) {
  const oldGeneration = heapLimit - 3 * semiMiB * MiB;
  const affordable = Math.floor(Math.max(0, oldGeneration - HEAP_BASE_BYTES) / HEAP_BYTES_PER_INPUT_BYTE);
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
