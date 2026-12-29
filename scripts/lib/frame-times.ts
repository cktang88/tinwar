/** FPS over elapsed time. A long pause contributes its full duration even in the slowest tenth. */
export function frameRates(intervals: readonly number[]) {
  if (!intervals.length || intervals.some((ms) => !(ms > 0 && Number.isFinite(ms)))) throw Error('Expected positive frame intervals');
  const fps = (a: readonly number[]) => 1000 * a.length / a.reduce((sum, ms) => sum + ms, 0);
  const slowest = [...intervals].sort((a, b) => b - a).slice(0, Math.ceil(intervals.length / 10));
  return { avg: fps(intervals), low: fps(slowest) };
}

/** Reverse each pair and alternate the starting build across maps so neither always gets the first run. */
export function comparisonRuns(repeats: number, mapIndex: number, compare: boolean) {
  const runs: { build: 'before' | 'after'; run: number }[] = [];
  for (let i = 0; i < repeats; i++) {
    const before = { build: 'before' as const, run: i + 1 };
    if (compare && (mapIndex + i) % 2 === 0) runs.push(before);
    runs.push({ build: 'after', run: i + 1 });
    if (compare && (mapIndex + i) % 2 === 1) runs.push(before);
  }
  return runs;
}
