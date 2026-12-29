import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CORPSE, drawCorpses, drawZombieCorpses, ZOMBIE_CORPSE, type Corpse, type ZombieCorpse } from '../src/client/corpses.ts';
import { TOPPLE_MS } from '../src/client/zombieart.ts';

function recordingCanvas() {
  const blits: HTMLCanvasElement[] = [];
  const positions: number[][] = [];
  let strokes = 0;
  const context = () => new Proxy({}, { get: () => () => ({ addColorStop() {} }) }) as CanvasRenderingContext2D;
  Object.assign(globalThis, { document: { createElement: () => ({ getContext: context }) } });
  const ctx = new Proxy(context(), {
    get(target, k) {
      if (k === 'drawImage') return (source: HTMLCanvasElement, ...args: number[]) => { blits.push(source); positions.push(args); };
      if (k === 'stroke') return () => strokes++;
      return Reflect.get(target, k);
    },
  });
  return { ctx, blits, positions, strokes: () => strokes };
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

test('the reel and live world reuse their own settled images across a kill zoom without changing world bounds', () => {
  const live = recordingCanvas(), reel = recordingCanvas();
  const body: Corpse = { victim: 1, color: '#892233', x: 80, y: 60, map: 'park', gun: 'pistol', angle: 0, born: 0, blast: false, blow: 0.3 };
  const copy = { ...body };
  drawCorpses(live.ctx, [body], 2000, 1);
  drawCorpses(reel.ctx, [copy], 2000, 0.4);
  drawCorpses(live.ctx, [body], 2016, 1.032);
  drawCorpses(reel.ctx, [copy], 2034, 0.4);
  for (const { blits, positions } of [live, reel]) {
    assert.equal(blits.length, 6);
    for (const i of [0, 2]) {
      assert.equal(blits[i + 3], blits[i]);
      assert.deepEqual(positions[i + 3], positions[i]);
    }
  }
  drawCorpses(live.ctx, [body], 2048, 1.064);
  assert.notEqual(live.blits[6], live.blits[0], 'cumulative zoom has moved beyond the original bake scale');
  drawCorpses(live.ctx, [], 2064, 1.064);
  drawCorpses(live.ctx, [], 2080, 1.064);
  drawCorpses(live.ctx, [body], 2096, 1.064);
  assert.notEqual(live.blits[9], live.blits[6], 'an offscreen body was evicted');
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
