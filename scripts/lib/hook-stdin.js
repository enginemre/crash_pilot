// The hook's stdin, read asynchronously so the hook deadline can stop a stalled read,
// and capped so an oversized input never reaches JSON.parse or the worker clone.

// The default MCP output limit is about 25,000 tokens (roughly 100 KB); the cap leaves ample room above it.
export const MAX_INPUT_BYTES = 16 * 1024 * 1024;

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
