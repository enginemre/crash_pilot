import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';

export const MAX_READ_BYTES = 2 * 1024 * 1024;
// Large apps' project.pbxproj files exceed 2 MiB, and their run-script phases sort late in the file.
export const MAX_PBXPROJ_BYTES = 32 * 1024 * 1024;

function readInto(fd, buffer) {
  let total = 0;
  while (total < buffer.length) {
    const bytesRead = readSync(fd, buffer, total, buffer.length - total, total);
    if (bytesRead === 0) break;
    total += bytesRead;
  }
  return buffer.subarray(0, total);
}

/** Reads at most maxBytes of a file as raw bytes; returns null when unreadable. */
export function readCappedBuffer(root, relPath, maxBytes = MAX_READ_BYTES) {
  let fd;
  try {
    fd = openSync(join(root, relPath), 'r');
    return readInto(fd, Buffer.alloc(Math.min(fstatSync(fd).size, maxBytes)));
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** Reads at most maxBytes of a file as UTF-8; returns null when unreadable. */
export function readCapped(root, relPath, maxBytes = MAX_READ_BYTES) {
  return readCappedBuffer(root, relPath, maxBytes)?.toString('utf8') ?? null;
}
