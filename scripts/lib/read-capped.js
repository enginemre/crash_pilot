import { closeSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';

export const MAX_READ_BYTES = 2 * 1024 * 1024;

/** Reads at most MAX_READ_BYTES of a file; returns null when unreadable. */
export function readCapped(root, relPath) {
  let fd;
  try {
    fd = openSync(join(root, relPath), 'r');
    const buffer = Buffer.alloc(MAX_READ_BYTES);
    const bytesRead = readSync(fd, buffer, 0, MAX_READ_BYTES, 0);
    return buffer.toString('utf8', 0, bytesRead);
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
