import assert from 'node:assert/strict';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

// Wall-clock ceilings fail when the whole suite runs in parallel. A ratio measured on one machine at one moment does
// not: 4x the input costs about 4x when linear and about 16x when quadratic.
const MAX_RATIO = 6;
const RUNS = 3;
const ATTEMPTS = 3;
// Timer noise can double a sub-millisecond run; below this floor the ratio says nothing. Both sizes must reach it:
// a small run raised to the floor turns the ratio into t(4N) / FLOOR_MS, which a quadratic run near 6 * FLOOR_MS
// passed on a faster re-measurement.
const FLOOR_MS = 5;
// A faster machine than the one a size was tuned on would stay under FLOOR_MS: grow the input, then the repeat
// count, instead of failing a correct suite. Both caps bound the run time on a machine where nothing reaches the floor.
const MAX_GROWTH = 2 ** 12;
const MAX_REPEAT_GROWTH = 2 ** 10;

// A collection left over from building the larger input would land in one timed run and skew the ratio.
setFlagsFromString('--expose-gc');
const gcInContext = runInNewContext('gc');
const collectGarbage = typeof gcInContext === 'function' ? gcInContext : () => {};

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

const repeated = (run, repeat) => (input) => {
  for (let index = 0; index < repeat; index += 1) run(input);
};

/**
 * Finds the smallest size, then repeat count, at which t(N) reaches FLOOR_MS. Returns null when both caps are
 * reached first: such a run cannot be timed, so it proves nothing either way.
 */
function findMeasurableInput({ size, makeInput, run, repeat }) {
  for (let grownSize = size; grownSize <= size * MAX_GROWTH; grownSize *= 2) {
    const small = makeInput(grownSize);
    const large = makeInput(grownSize * 4);
    const isLastSize = grownSize * 2 > size * MAX_GROWTH;
    for (let grownRepeat = repeat; grownRepeat <= repeat * MAX_REPEAT_GROWTH; grownRepeat *= 2) {
      const runRepeated = repeated(run, grownRepeat);
      const measured = measureRatio(small, large, runRepeated);
      if (measured.smallMs >= FLOOR_MS) return { small, large, runRepeated, measured };
      if (!isLastSize) break;
    }
  }
  return null;
}

/**
 * Times `run` on inputs of `size` and `4 * size` and asserts t(4N) / t(N) < 6, best of 3 each. When t(N) stays under
 * FLOOR_MS, the size doubles (then the repeat count) until it does. A load burst can push one measurement over;
 * a quadratic cost (about 16x) cannot pass any of the attempts.
 */
export function assertLinearTime({ label, size, makeInput, run, repeat = 1 }) {
  const input = findMeasurableInput({ size, makeInput, run, repeat });
  if (!input) return null;
  let { measured } = input;
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    if (attempt > 0) measured = measureRatio(input.small, input.large, input.runRepeated);
    if (measured.ratio < MAX_RATIO) return measured;
  }
  assert.fail(`${label}: 4x input took ${describe(measured)} in ${ATTEMPTS} attempts`);
}
