// The hook's stdin, read asynchronously so the hook deadline can stop a stalled read,
// and capped so an input too large to parse safely never reaches JSON.parse.

// Above this the input is not parsed, so its shape is unknown. Parsing 64 MiB took under 1 s and 1 GB (Node 26).
export const MAX_INPUT_BYTES = 64 * 1024 * 1024;

export class InputTooLargeError extends Error {
  constructor(maxBytes) {
    super(`stdin exceeds ${maxBytes} bytes`);
    this.name = 'InputTooLargeError';
  }
}

/** Reads the whole stream as UTF-8. Rejects once it exceeds maxBytes; an abort destroys the stream. */
export async function readStdin({ signal, stream = process.stdin, maxBytes = MAX_INPUT_BYTES } = {}) {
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
