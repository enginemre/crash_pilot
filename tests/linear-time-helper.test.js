import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertLinearTime } from './helpers/linear-time.js';

const makeArray = (n) => Array.from({ length: n }, (_, i) => i);
const sum = (array) => array.reduce((total, x) => total + x, 0);

function sumOfPairs(array) {
  let total = 0;
  for (const a of array) for (const b of array) total += a ^ b;
  return total;
}

test('a trivially cheap linear run passes', () => {
  assertLinearTime({ label: 'cheap', size: 10, makeInput: makeArray, run: sum });
});

test('a quadratic run still fails', () => {
  assert.throws(
    () => assertLinearTime({ label: 'quadratic', size: 1500, makeInput: makeArray, run: sumOfPairs }),
    /4x input took/,
  );
});

function busyWait(ms) {
  const until = performance.now() + ms;
  while (performance.now() < until);
}

test('a quadratic run whose small input is under the timer floor fails even when a re-measurement is faster', () => {
  // t(n) = 1.9 ms * (n / 100)^2: the first size gives 1.9 ms and 30.4 ms, a ratio of 6.1 only because 1.9 ms is
  // raised to the 5 ms floor. Later runs of that large input take 5% less, as a quieter moment on a CI runner did.
  let largeRuns = 0;
  const run = (n) => {
    const jitter = n === 400 && ++largeRuns > 3 ? 0.95 : 1;
    busyWait(1.9 * (n / 100) ** 2 * jitter);
  };
  assert.throws(() => assertLinearTime({ label: 'floor', size: 100, makeInput: (n) => n, run }), /4x input took/);
});

test('the floor is reached by growing size, not by failing', () => {
  const sizes = [];
  const spy = (n) => {
    sizes.push(n);
    return makeArray(n);
  };
  assertLinearTime({ label: 'spy', size: 10, makeInput: spy, run: sum });
  assert.ok(Math.max(...sizes) > 40, `largest size ${Math.max(...sizes)}`);
});
