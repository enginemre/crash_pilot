import { parentPort, workerData } from 'node:worker_threads';
import { redactValue } from './redact-core.js';

parentPort.postMessage(redactValue(workerData));
