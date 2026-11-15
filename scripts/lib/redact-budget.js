import { Worker } from 'node:worker_threads';

// Below the 30 s hook timeout in hooks/hooks.json: a timed-out hook passes the original output.
export const DEFAULT_BUDGET_MS = 20_000;
const BUDGET_ENV = 'CRASHPILOT_HOOK_BUDGET_MS';
const DEFAULT_WORKER = new URL('./redact-worker.js', import.meta.url);

export class BudgetExceededError extends Error {
  constructor(budgetMs) {
    super(`redaction exceeded its ${budgetMs} ms time budget`);
    this.name = 'BudgetExceededError';
  }
}

/** The redaction budget; the env var exists for tests and can only lower it. */
export function hookBudgetMs(env = process.env) {
  const value = Number(env[BUDGET_ENV]);
  return Number.isInteger(value) && value > 0 && value < DEFAULT_BUDGET_MS ? value : DEFAULT_BUDGET_MS;
}

/** Redacts in a worker thread, so an abort can stop even a synchronous runaway regex. */
export function redactInWorker(value, signal, workerUrl = DEFAULT_WORKER) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerUrl, { workerData: value });
    const stop = () => worker.terminate();
    signal?.addEventListener('abort', stop, { once: true });
    const settle = (fn, result) => {
      signal?.removeEventListener('abort', stop);
      worker.terminate();
      fn(result);
    };
    worker.once('message', (result) => settle(resolve, result));
    worker.once('error', (error) => settle(reject, error));
    worker.once('exit', (code) => settle(reject, new Error(`redaction worker exited with code ${code}`)));
  });
}

/** Resolves with the redaction result, or rejects with BudgetExceededError once budgetMs has passed. */
export async function redactWithinBudget(value, { redact, budgetMs }) {
  const controller = new AbortController();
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
  }
}
