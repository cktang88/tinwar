import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CORPSE, drawCorpses, drawZombieCorpses, ZOMBIE_CORPSE, type Corpse, type ZombieCorpse } from '../src/client/corpses.ts';
import { TOPPLE_MS } from '../src/client/zombieart.ts';

function recordingCanvas() {
  const blits: HTMLCanvasElement[] = [];
  let strokes = 0;
  const context = () => new Proxy({}, { get: () => () => ({ addColorStop() {} }) }) as CanvasRenderingContext2D;
  Object.assign(globalThis, { document: { createElement: () => ({ getContext: context }) } });
  const ctx = new Proxy(context(), {
    get(target, k) {
      if (k === 'drawImage') return (source: HTMLCanvasElement) => blits.push(source);
      if (k === 'stroke') return () => strokes++;
      return Reflect.get(target, k);
    },
  });
  return { ctx, blits, strokes: () => strokes };
}

test('a settled soldier reuses separate pool and body layers while a fall or a fade stays animated', () => {
  const { ctx, blits, strokes } = recordingCanvas();
  const fallen: Corpse[] = [{ victim: 1, color: '#892233', x: 80, y: 60, map: 'park', gun: 'pistol', angle: 0, born: 0, blast: false, blow: 0.3 }];
  drawCorpses(ctx, fallen, 150);
  assert.ok(strokes() > 0, 'painted the falling body');
  blits.length = 0;
  drawCorpses(ctx, fallen, CORPSE.poolMs);
  assert.equal(blits.length, 3, 'pool, dropped gun, body');
  const first = blits.slice();
  const atRest = strokes();
  blits.length = 0;
  drawCorpses(ctx, fallen, CORPSE.poolMs + 16);
  assert.equal(strokes(), atRest);
  assert.equal(blits[0], first[0]);
  assert.equal(blits[2], first[2]);
  blits.length = 0;
  drawCorpses(ctx, fallen, CORPSE.poolMs + 32, 2);
  assert.notEqual(blits[0], first[0], 'new scale, new layer');
  assert.equal(blits[1], first[1], 'the gun has its own cache');
  drawCorpses(ctx, fallen, CORPSE.lifeMs - 500, 2);
  assert.ok(strokes() > atRest, 'a fade applies to each stroke');
});

test('zombie remains reuse their settled pose and never freeze an incomplete sprite', (t) => {
  let time = 0, step = 10;
  t.mock.method(performance, 'now', () => (time += step));
  const { ctx, blits, strokes } = recordingCanvas();
  const fallen: ZombieCorpse[] = [{ id: 9, kind: 'brute', x: 80, y: 60, born: 0, blow: 0.3 }];
  drawZombieCorpses(ctx, fallen, 1, TOPPLE_MS);
  assert.equal(blits.length, 1);
  const missing = blits[0];
  step = 0;
  drawZombieCorpses(ctx, fallen, 1, TOPPLE_MS + 16);
  assert.notEqual(blits[1], missing, 'sprite budget restored, so paint the missing parts');
  drawZombieCorpses(ctx, fallen, 1, TOPPLE_MS + 32);
  assert.equal(blits[2], blits[1], 'one blit, same image');
  assert.equal(strokes(), 0);
  drawZombieCorpses(ctx, fallen, 1, ZOMBIE_CORPSE.lifeMs + 500);
  assert.ok(strokes() > 0, 'a fade applies to each stroke');
});
