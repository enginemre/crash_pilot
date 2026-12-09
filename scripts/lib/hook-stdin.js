// The hook's stdin, read asynchronously so the hook deadline can stop a stalled read,
// and capped so an input too large to parse safely never reaches JSON.parse.

import { getHeapStatistics } from 'node:v8';

// Above this the input is not parsed and the hook writes the constant-size unknown-shape output (Ruling 43).
export const MAX_INPUT_BYTES = 16 * 1024 * 1024;
const MiB = 1024 * 1024;
// V8's heap limit is the old generation plus three semi-spaces of young generation; `--max-semi-space-size` sets
// their size. Only the old generation holds the parsed input. The 64-bit default differs by Node version (16 MiB on
// Node 20 and 22, 64 on 24, 32 on 26), so the largest is assumed: a smaller young generation only lowers the cap.
const DEFAULT_SEMI_SPACE_MIB = 64;
const SEMI_SPACE_FLAG = /--max[-_]semi[-_]space[-_]size(?:=|\s+)(\S*)/g;
// Old-generation heap the hook needs: a fixed base plus this much per input byte. Measured (Node 26) with adversarial
// inputs (empty objects with one email, nested arrays, two-byte strings): 0.67 MiB crashed at a 32 MiB old space,
// 0.83 MiB passed at 48 MiB, and 2, 4, 8.5 and 16 MiB were the largest safe sizes at 64, 128, 256 and 512 MiB.
// A 24 MiB base and 64 bytes per byte stay below every safe point; an old space of 1048 MiB or more keeps 16 MiB.
const HEAP_BASE_BYTES = 24 * MiB;
const HEAP_BYTES_PER_INPUT_BYTE = 64;

function nextPowerOfTwo(n) {
  let power = 1;
  while (power < n) power *= 2;
  return power;
}

// Measured on Node 20 to 26: V8 rounds a positive value up to a power of two, takes 0 as "use the default" and ignores a
// negative value. Node refuses to start on any other value once its quotes are stripped (see nodeFlags), so treating
// it as the default changes nothing.
function semiSpaceFromFlag(raw, previous) {
  if (/^-\d+$/.test(raw)) return previous;
  const value = /^\+?\d+$/.test(raw) ? Number(raw) : 0;
  return value > 0 ? nextPowerOfTwo(value) : DEFAULT_SEMI_SPACE_MIB;
}

// Node drops every double quote in NODE_OPTIONS, so `"--max-semi-space-size=100"` and `--max-semi-space-size=1""00`
// both set 100.
function nodeFlags() {
  return [(process.env.NODE_OPTIONS ?? '').replaceAll('"', ''), ...process.execArgv].join(' ');
}

/** The semi-space size V8 uses, in MiB, from the node flags: the last one wins, and the command line wins over NODE_OPTIONS. */
export function semiSpaceMiB(flags = nodeFlags()) {
  let semi = DEFAULT_SEMI_SPACE_MIB;
  for (const match of flags.matchAll(SEMI_SPACE_FLAG)) semi = semiSpaceFromFlag(match[1], semi);
  return semi;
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
