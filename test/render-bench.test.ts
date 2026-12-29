import { test } from 'node:test';
import assert from 'node:assert/strict';
import { comparisonRuns, frameRates } from '../scripts/lib/frame-times.ts';

test('average and low FPS include the full interval of the slowest frames', () => {
  const times = [50, 10, 10, 10, 10, 10, 10, 10, 10, 10, 110];
  const result = frameRates(times);
  assert.equal(result.avg, 11_000 / 250);
  assert.equal(result.low, 12.5); // ceil(11 / 10) = two intervals with a mean of 80 ms
  assert.equal(times[0], 50);
  for (const invalid of [[], [NaN], [0], [Infinity], [15, -2]]) assert.throws(() => frameRates(invalid));
});

test('a paired benchmark balances first position across runs and maps', () => {
  const names = (n: number, index: number, compare = true) => comparisonRuns(n, index, compare).map(({ build, run }) => build + run);
  assert.deepEqual(names(2, 0), ['before1', 'after1', 'after2', 'before2']);
  assert.deepEqual(names(2, 1), ['after1', 'before1', 'before2', 'after2']);
  assert.deepEqual(names(1, 1, false), ['after1']);
});
