import { parentPort, workerData } from 'node:worker_threads';
import { redactValue } from './redact-core.js';

// Nothing masked means no replacement, so the value is not copied back into the main thread's heap.
const result = redactValue(workerData);
parentPort.postMessage(result.count > 0 ? result : { count: 0 });
