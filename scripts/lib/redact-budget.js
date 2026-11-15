import { Worker } from 'node:worker_threads';

// Below the 30 s hook timeout in hooks/hooks.json: a timed-out hook passes the original output.
export const DEFAULT_BUDGET_MS = 20_000;
// The whole hook, stdin read included, ends by this deadline; the 5 s left before the timeout cover start-up and exit.
export const DEFAULT_DEADLINE_MS = 25_000;
const BUDGET_ENV = 'CRASHPILOT_HOOK_BUDGET_MS';
const DEADLINE_ENV = 'CRASHPILOT_HOOK_DEADLINE_MS';
const DEFAULT_WORKER = new URL('./redact-worker.js', import.meta.url);
// A worker that outgrows this heap fails with ERR_WORKER_OUT_OF_MEMORY, which the hook withholds.
export const WORKER_RESOURCE_LIMITS = Object.freeze({ maxOldGenerationSizeMb: 1024 });
// Larger input is withheld in its own shape without redaction; this bounds the worker clone and the redaction.
export const MAX_REDACT_BYTES = 16 * 1024 * 1024;

export class InputTooLargeToRedactError extends Error {
  constructor(maxBytes) {
    super(`input exceeds the ${maxBytes}-byte redaction cap`);
    this.name = 'InputTooLargeToRedactError';
  }
}

export class BudgetExceededError extends Error {
  constructor(budgetMs) {
    super(`redaction exceeded its ${budgetMs} ms time budget`);
    this.name = 'BudgetExceededError';
  }
}

// Test-only override: a value that is not a positive integer below the default is ignored.
function lowerOnly(raw, fallback) {
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 && value < fallback ? value : fallback;
}

/** The redaction budget; the env var exists for tests and can only lower it. */
export function hookBudgetMs(env = process.env) {
  return lowerOnly(env[BUDGET_ENV], DEFAULT_BUDGET_MS);
}

/** The whole-hook deadline; the env var exists for tests and can only lower it. */
export function hookDeadlineMs(env = process.env) {
  return lowerOnly(env[DEADLINE_ENV], DEFAULT_DEADLINE_MS);
}

/** Redacts in a worker thread, so an abort can stop even a synchronous runaway regex. */
export function redactInWorker(value, signal, workerUrl = DEFAULT_WORKER) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerUrl, { workerData: value, resourceLimits: WORKER_RESOURCE_LIMITS });
    const stop = () => worker.terminate();
    signal?.addEventListener('abort', stop, { once: true });
    let settled = false;
    const settle = (fn, result) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', stop);
      worker.terminate();
      fn(result);
    };
    worker.once('message', (result) => settle(resolve, result));
    worker.once('error', (error) => settle(reject, error));
    worker.once('exit', (code) => settle(reject, new Error(`redaction worker exited with code ${code}`)));
  });
}

/**
 * Resolves with the redaction result, or rejects with BudgetExceededError once budgetMs has passed.
 * An abort of `signal` (the hook deadline) stops the redaction as well.
 */
export async function redactWithinBudget(value, { redact, budgetMs, signal }) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new BudgetExceededError(budgetMs));
    }, budgetMs);
  });
  try {
    return await Promise.race([Promise.resolve().then(() => redact(value, controller.signal)), timeout]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}
