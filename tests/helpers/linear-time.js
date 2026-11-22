import assert from 'node:assert/strict';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

// Wall-clock ceilings fail when the whole suite runs in parallel. A ratio measured on one machine at one moment does
// not: 4x the input costs about 4x when linear and about 16x when quadratic.
const MAX_RATIO = 6;
const RUNS = 3;
const ATTEMPTS = 3;
// Timer noise can double a sub-millisecond run; below this floor the ratio says nothing.
const FLOOR_MS = 5;
// Below this, t(4N) / FLOOR_MS stays under MAX_RATIO whatever the growth, so the check could never fail.
const MIN_LARGE_MS = MAX_RATIO * FLOOR_MS;

// A collection left over from building the larger input would land in one timed run and skew the ratio.
setFlagsFromString('--expose-gc');
const collectGarbage = runInNewContext('gc');

function timeOnce(work) {
  collectGarbage();
  const started = performance.now();
  work();
  return performance.now() - started;
}

function measureRatio(small, large, runRepeated) {
  let smallMs = Infinity;
  let largeMs = Infinity;
  // Interleaved, so a burst of load from a parallel test file hits both sizes alike.
  for (let round = 0; round < RUNS; round += 1) {
    smallMs = Math.min(smallMs, timeOnce(() => runRepeated(small)));
    largeMs = Math.min(largeMs, timeOnce(() => runRepeated(large)));
  }
  return { smallMs, largeMs, ratio: Math.max(largeMs, FLOOR_MS) / Math.max(smallMs, FLOOR_MS) };
}

const describe = ({ smallMs, largeMs, ratio }) => `${ratio.toFixed(1)}x (${smallMs.toFixed(1)} ms, ${largeMs.toFixed(1)} ms)`;

/**
 * Times `run` on inputs of `size` and `4 * size` and asserts t(4N) / t(N) < 6, best of 3 each. `repeat` runs a very
 * cheap call several times per sample, so t(4N) reaches MIN_LARGE_MS. A load burst can push one measurement over; a
 * quadratic cost (about 16x) cannot pass any of the attempts.
 */
export function assertLinearTime({ label, size, makeInput, run, repeat = 1 }) {
  const small = makeInput(size);
  const large = makeInput(size * 4);
  const runRepeated = (input) => {
    for (let index = 0; index < repeat; index += 1) run(input);
  };
  let measured;
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    measured = measureRatio(small, large, runRepeated);
    if (measured.largeMs < MIN_LARGE_MS) {
      assert.fail(`${label}: input too small to judge linearity: t(4N) ${measured.largeMs.toFixed(1)} ms < ${MIN_LARGE_MS} ms`);
    }
    if (measured.ratio < MAX_RATIO) return measured;
  }
  assert.fail(`${label}: 4x input took ${describe(measured)} in ${ATTEMPTS} attempts`);
}
