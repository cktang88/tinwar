import assert from 'node:assert/strict';
import { test } from 'node:test';
import { knobs, PRESETS, setKnobs } from '../src/client/quality.ts';
import { prewarmVehicle, vehicleSprite } from '../src/client/vehicleart.ts';

test('Low gives visible vehicles the first worker and leaves unseen full bakes deferred', async () => {
  const previous = knobs();
  const properties = ['Worker', 'ImageData', 'document'].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)] as const);
  const sent: { id: number; livery: string; preview: boolean; res: number }[] = [];
  const workers: Lane[] = [];
  class Lane {
    onmessage!: (event: { data: unknown }) => void;
    constructor() { workers.push(this); }
    postMessage(job: typeof sent[number]) { sent.push(job); }
  }
  const finish = (index: number) => {
    const { id, res } = sent[index]!;
    workers[0]!.onmessage({ data: { id, res, px: new Uint8ClampedArray(4), w: 1, h: 1, ms: id, ox: 0, oy: 0 } });
  };
  Object.assign(globalThis, {
    Worker: Lane, ImageData: class {},
    document: { createElement: () => ({ getContext: () => ({ putImageData() {} }) }) },
  });
  try {
    setKnobs(PRESETS.low);
    const car = (livery: string) => ({ x: 0, y: 0, livery });
    for (const paint of ['blue', 'red', 'olive']) prewarmVehicle('sedan', car(paint));
    // Let the async persistent-cache lookups return misses.
    await new Promise<void>((r) => setImmediate(r));
    assert.equal(workers.length, 1);
    assert.equal(sent.length, 1);
    assert.equal(vehicleSprite('sedan', car('olive')), null);
    finish(0);
    assert.equal(sent[1]!.livery, 'olive');
    finish(1);
    assert.equal(vehicleSprite('sedan', car('olive'))?.ms, sent[1]!.id, 'preview is drawable during the full bake');
    finish(2);
    assert.equal(vehicleSprite('sedan', car('olive'))?.ms, sent[2]!.id);
    finish(3);
    assert.deepEqual(sent.map((job) => [job.livery, job.preview]), [
      ['blue', true], ['olive', true], ['olive', false], ['red', true],
    ]);
    // Returning to an already previewed car requests the full sprite exactly once.
    for (let i = 0; i < 5; i++) vehicleSprite('sedan', car('blue'));
    finish(4);
    assert.equal(sent.length, 5);
    assert.equal(sent[4]!.preview, false);
    assert.equal(sent[4]!.livery, 'blue');
  } finally {
    setKnobs(previous);
    for (const [k, descriptor] of properties) {
      if (descriptor) Object.defineProperty(globalThis, k, descriptor);
      else Reflect.deleteProperty(globalThis, k);
    }
  }
});
