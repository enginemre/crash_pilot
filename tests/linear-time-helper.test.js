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

test('the floor is reached by growing size, not by failing', () => {
  const sizes = [];
  const spy = (n) => {
    sizes.push(n);
    return makeArray(n);
  };
  assertLinearTime({ label: 'spy', size: 10, makeInput: spy, run: sum });
  assert.ok(Math.max(...sizes) > 40, `largest size ${Math.max(...sizes)}`);
});
