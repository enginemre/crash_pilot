// Reports the resource limits the worker was started with, in the shape of a redaction result.
import { parentPort, resourceLimits } from 'node:worker_threads';

parentPort.postMessage({ value: resourceLimits, count: 0 });
