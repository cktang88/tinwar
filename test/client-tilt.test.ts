/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildingSolid, crateSolid, createGroundCache, drawSolids, FACE, FOOT, groundLayerSide, LIGHT, LIP, MATERIALS, paintSolids, shadowHull, standsUp, wallSolids, type Solid, type WallJob, type WallResult } from '../src/client/tilt.ts';
import { ROYALE, WORLD } from '../src/shared/defs.ts';
import { enterMap } from '../src/client/mapscope.ts';
import { MAPS } from '../src/shared/maps.ts';

type Call = { name: string; args: number[]; fill: unknown };

function recorder(): { ctx: CanvasRenderingContext2D; calls: Call[] } {
  const calls: Call[] = [];
  const ctx = new Proxy({} as Record<string | symbol, unknown>, {
    get(target, prop) {
      if (prop in target) return target[prop];
      return (...args: number[]) => { calls.push({ name: String(prop), args, fill: target.fillStyle }); return { width: 0, addColorStop() {} }; };
    },
    set(target, prop, value) { target[prop] = value; return true; },
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, calls };
}

Object.assign(globalThis, { document: { createElement: () => ({ getContext: () => recorder().ctx }) } });

test('a solid casts its shadow from its own rect, as far along the light as it is tall', () => {
  const wall: Solid = { kind: 'concrete', x: 100, y: 200, w: 60, h: 20 };
  const p = shadowHull(wall);
  const points = Array.from({ length: p.length / 2 }, (_, i) => [p[i * 2]!, p[i * 2 + 1]!]);
  for (const corner of [[100, 200], [160, 200], [100, 220]]) assert.ok(points.some(([x, y]) => x === corner[0] && y === corner[1]), `keeps the corner ${corner} where the wall stands`);
  const far = Math.max(...points.map(([x, y]) => x + y));
  const crate = shadowHull({ ...wall, kind: 'planter' });
  const crateFar = Math.max(...Array.from({ length: crate.length / 2 }, (_, i) => crate[i * 2]! + crate[i * 2 + 1]!));
  assert.ok(MATERIALS.concrete.height > MATERIALS.planter.height && far > crateFar, 'the taller wall reaches further');
  const [fx, fy] = points.find(([x, y]) => x + y === far)!;
  // The shadow starts where the wall meets the floor: the foot of its front face.
  const len = Math.hypot(fx! - 160, fy! - (220 + FACE.concrete));
  assert.ok(Math.abs((fx! - 160) / len - LIGHT.x / Math.hypot(LIGHT.x, LIGHT.y)) < 1e-9, 'it falls along the light');
  // The sun stands up-screen and a little left, the same for every solid: shadows fall down-screen, leaning right.
  const deg = (Math.atan2(fy! - (220 + FACE.concrete), fx! - 160) * 180) / Math.PI;
  assert.ok(deg > 45 && deg < 60, `the shadow falls ${deg.toFixed(1)} degrees below the horizontal`);
});

test('each top face is exactly its collision rect, and nothing of a solid is drawn past its lip, its front face and the rubble at its foot', () => {
  const { ctx, calls } = recorder();
  const solids: Solid[] = [
    { kind: 'concrete', x: 10, y: 20, w: 300, h: 40 },
    { kind: 'planter', x: 400, y: 80, w: 44, h: 44, wear: 0.5 },
    { kind: 'brick', x: 500, y: 500, w: 50, h: 50, wear: 0 },
  ];
  paintSolids(ctx, solids);
  for (const s of solids) {
    assert.ok(calls.some((c) => c.name === 'rect' && c.args.join() === [s.x, s.y, s.w, s.h].join()), `${s.kind} top at its rect`);
  }
  const reach = (x: number, y: number) => solids.some((s) => x >= s.x && x <= s.x + s.w + LIP && y >= s.y && y <= s.y + s.h + FOOT);
  for (const c of calls) {
    if (c.name === 'rect' || c.name === 'fillRect') assert.ok(reach(c.args[0]!, c.args[1]!) && reach(c.args[0]! + c.args[2]!, c.args[1]! + c.args[3]!), `${c.name} ${c.args} stays within the lip`);
    if (c.name === 'moveTo' || c.name === 'lineTo') assert.ok(reach(c.args[0]!, c.args[1]!), `${c.name} ${c.args} stays within the lip`);
  }
  const lip = calls.findIndex((c) => c.name === 'rect' && c.args[0] === 10 + LIP / 2);
  const top = calls.findIndex((c) => c.name === 'rect' && c.args.join() === '10,20,300,40');
  assert.ok(lip >= 0 && lip < top, 'the lips are laid before any top, so nearer solids cover the lips behind them');
});

test('drawSolids blits one cached sprite per solid, farthest first, and paints each solid only once', () => {
  const { ctx, calls } = recorder();
  const near: Solid = { kind: 'concrete', x: 0, y: 400, w: 100, h: 50 }, far: Solid = { kind: 'sandstone', x: 0, y: 100, w: 100, h: 50 };
  drawSolids(ctx, [near, far]);
  const images = calls.filter((c) => c.name === 'drawImage');
  assert.equal(images.length, 2);
  assert.ok(images[0]!.args[2]! < images[1]!.args[2]!, 'the farther wall is laid first');
  const strokes = calls.filter((c) => c.name === 'stroke').length;
  drawSolids(ctx, [near, far]);
  assert.equal(calls.filter((c) => c.name === 'drawImage').length, 4, 'the second frame blits again');
  assert.equal(calls.filter((c) => c.name === 'stroke').length, strokes, 'but paints nothing new');
});

test('a hot sprite survives a full cache of other walls', () => {
  const { ctx, calls } = recorder();
  ctx.getTransform = () => ({ a: 2 }) as DOMMatrix;
  const wall = (x: number): Solid => ({ kind: 'water', x, y: 400, w: 860, h: 860 });
  const stamp = (s: Solid) => {
    calls.length = 0;
    drawSolids(ctx, [s]);
    const images = calls.filter((c) => c.name === 'drawImage');
    assert.equal(images.length, 1);
    return images[0]!.args[0];
  };
  enterMap('subpen');
  const first = stamp(wall(0));
  const hot = stamp(wall(1));
  // Each 2x sprite is over 3 MP, so this passes the 48 MP budget.
  for (let x = 2; x <= 20; x++) {
    stamp(wall(x));
    assert.equal(stamp(wall(1)), hot);
  }
  assert.notEqual(stamp(wall(0)), first, 'the least recently used wall was evicted');
  enterMap('park');
  assert.notEqual(stamp(wall(1)), hot, 'even recently used art is released on map changes');
  enterMap(undefined);
});

test('expensive long walls paint directly until baked and retire the bitmap with their map', () => {
  const { ctx, calls } = recorder();
  const old = { Worker: globalThis.Worker, OffscreenCanvas: globalThis.OffscreenCanvas };
  const jobs: WallJob[] = [];
  let active: Baker | undefined;
  class Baker {
    onmessage?: (e: { data: WallResult }) => void;
    constructor() { active = this; }
    postMessage(job: WallJob) { jobs.push(job); }
    terminate() {}
  }
  Object.assign(globalThis, { Worker: Baker, OffscreenCanvas: class {} });
  try {
    enterMap('park');
    const hedge: Solid = { kind: 'hedge', x: 0, y: 0, w: 6000, h: 50 };
    drawSolids(ctx, [hedge]);
    drawSolids(ctx, [hedge]);
    assert.equal(jobs.length, 1, 'no duplicate requests');
    assert.ok(calls.some((c) => c.name === 'fill'), 'direct fallback');
    const { key, w: width, h: height } = jobs[0]!;
    let closed = 0;
    const image = { width, height, close() { closed++; } } as ImageBitmap;
    active!.onmessage!({ data: { key, image } });
    calls.length = 0;
    drawSolids(ctx, [hedge]);
    assert.deepEqual(calls.filter((c) => c.name === 'drawImage').map((c) => c.args[0]), [image]);
    enterMap('plaza');
    assert.equal(closed, 1);
    active!.onmessage!({ data: { key, image } });
    assert.equal(closed, 2, 'a late response is released immediately');
  } finally {
    enterMap(undefined);
    Object.assign(globalThis, old);
  }
});

test('the ground layer paints and traces the map once per layout and re-blurs only when the squad builds or loses something', () => {
  const { ctx } = recorder();
  Object.assign(globalThis, { document: { createElement: () => ({ getContext: () => ctx }) } });
  const cache = createGroundCache();
  let traced = 0;
  const map = [{ kind: 'concrete', x: 0, y: 0, w: 100, h: 20 }] satisfies Solid[];
  const statics = () => { traced++; return map; };
  const layout = {};
  const wall = (x: number): Solid => ({ kind: 'brick', x, y: 50, w: 50, h: 50 });
  cache.get(layout, 3000, statics, []);
  cache.get(layout, 3000, statics, []);
  assert.deepEqual([cache.bakes(), traced], [1, 1], 'an unchanged frame reuses the layer');
  cache.get(layout, 3000, statics, [wall(100)]);
  cache.get(layout, 3000, statics, [{ ...wall(100), wear: 0.8 }]);
  assert.deepEqual([cache.bakes(), traced], [2, 1], 'a new building re-blurs once; wear alone changes nothing; the map is not traced again');
  cache.get(layout, 3000, statics, []);
  assert.equal(cache.bakes(), 3, 'losing the building re-blurs');
  cache.get({}, 3000, statics, []);
  assert.deepEqual([cache.bakes(), traced], [4, 2], 'a new layout traces the map again');
});

test('a siege change restores just the affected region, including removed shadows and neighbours', () => {
  const { ctx, calls } = recorder();
  const had = document;
  Object.assign(globalThis, { document: { createElement: () => ({ getContext: () => ctx }) } });
  try {
    const cache = createGroundCache();
    const wall = (x: number, kind: Solid['kind']): Solid => ({ kind, x, y: 200, w: 50, h: 50 });
    const left = wall(50, 'wood'), middle = wall(1500, 'wood'), right = wall(2700, 'steel');
    const stamp = (solids: Solid[]) => cache.get('outpost', 3000, () => [], solids);
    const first = stamp([left, middle, right]);
    calls.length = 0;
    assert.equal(stamp([right, left, middle]), first);
    assert.equal(calls.length, 0, 'reordering leaves the layer untouched');
    const region = (solids: Solid[]) => {
      calls.length = 0;
      assert.equal(stamp(solids), first, 'reuse the output canvas');
      const patch = calls.find((c) => c.name === 'drawImage' && c.args.length === 9)!.args;
      assert.ok(patch[3]! < 250 && patch[4]! < 250, 'the distant buildings need no repaint');
      const p = shadowHull(middle);
      for (let i = 0; i < p.length; i += 2) {
        const x = (p[i]! - first.x) * first.scale, y = (p[i + 1]! - first.y) * first.scale;
        assert.ok(x > patch[1]! && x < patch[1]! + patch[3]! && y > patch[2]! && y < patch[2]! + patch[4]!, 'the whole shadow is restored');
      }
    };
    region([right, left]);
    middle.kind = 'steel';
    region([right, left, middle]);
    middle.kind = 'wood';
    region([right, left, middle]);
    cache.clear();
    assert.notEqual(stamp([right, left, middle]), first);
  } finally {
    Object.assign(globalThis, { document: had });
  }
});

test('the ground is opaque for the full-screen blit but the siege shadow mask keeps its transparency', () => {
  const { ctx } = recorder();
  const had = document;
  const contexts = new Map<unknown, boolean>();
  Object.assign(globalThis, { document: { createElement: () => {
    const c = { width: 0, getContext: (_: string, options?: CanvasRenderingContext2DSettings) => {
      if (c.width === groundLayerSide(3000)) contexts.set(c, options?.alpha ?? true);
      return ctx;
    } };
    return c;
  } } });
  try {
    const cache = createGroundCache();
    const world = cache.get('map', 3000, () => [], 'static');
    assert.equal(contexts.get(world.canvas), false);
    contexts.clear();
    const siege = cache.get('outpost', 3000, () => [], []);
    assert.equal(contexts.get(siege.canvas), false);
    assert.ok([...contexts.values()].some(Boolean), 'transparent mask for the layer composited over the floor');
  } finally {
    Object.assign(globalThis, { document: had });
  }
});

test('a map wall is drawn in its own material whatever its shape, and a built wall in slate', () => {
  const long = { x: 0, y: 0, w: 400, h: 40 }, square = { x: 0, y: 0, w: 100, h: 100 };
  const kinds = wallSolids([
    { ...long, built: false, material: 'sandstone' }, { ...square, built: false, material: 'concrete' }, { ...square, built: true },
  ]).map((s) => s.kind);
  assert.deepEqual(kinds, ['sandstone', 'concrete', 'slate']);
  const poly = { ...square, built: false as const, material: 'concrete' as const, pts: [0, 0, 100, 0, 50, 80], pid: 0 };
  assert.deepEqual(wallSolids([poly, { ...long, built: false, material: 'sandstone' }]).map((s) => s.kind), ['sandstone'], 'a polygon part is left to the polygon art, never drawn as its bounding box');
});

test('crates show their wear, a squad wall its upgrade, and a spike strip lies flat', () => {
  assert.deepEqual(crateSolid({ id: 1, x: 10, y: 20, hp: WORLD.crateHp / 4, size: 40 }), { kind: 'crate', x: 10, y: 20, w: 40, h: 40, wear: 0.75 });
  assert.equal(crateSolid({ id: 2, x: 0, y: 0, hp: ROYALE.dropHp, size: 60, drop: true }).wear, 0, 'a full supply drop is unmarked');
  assert.equal(crateSolid({ id: 2, x: 0, y: 0, hp: ROYALE.dropHp, size: 60, drop: true }).kind, 'supply');
  const wall = (lv?: number) => buildingSolid({ kind: 'wall', cx: 3, cy: 4, hp: 10, ...(lv ? { lv } : {}) } as never).kind;
  assert.deepEqual([wall(), wall(2), wall(3)], ['wood', 'sandbag', 'steel']);
  assert.equal(buildingSolid({ kind: 'wall', cx: 3, cy: 4, hp: 4 } as never).wear, 0.6);
  assert.equal(standsUp({ kind: 'spikes', cx: 0, cy: 0, hp: 10 } as never), false);
  assert.equal(standsUp({ kind: 'wall', cx: 0, cy: 0, hp: 10 } as never), true);
});

test('Outpost walls wear their own materials: the HESCO ring, its towers and the sandbag nests', () => {
  const solids = wallSolids(MAPS.outpost.walls.map((w) => ({ ...w, built: false })));
  const kindAt = (x: number, y: number) => solids.find((s) => x >= s.x && x < s.x + s.w && y >= s.y && y < s.y + s.h)?.kind;
  assert.equal(kindAt(700, 625), 'ophesco', 'the wire');
  assert.equal(kindAt(600, 600), 'optower', 'a corner watchtower');
  assert.equal(kindAt(1075, 1075), 'opbags', 'a fallback nest');
  assert.ok(solids.every((s) => s.kind.startsWith('op')), 'every wall is the theme\'s own');
});

test('a static map\'s ground baked ahead in slices is taken whole by the cache, which then bakes nothing itself', async () => {
  const { prepareGround, mapSolids } = await import('../src/client/tilt.ts');
  const { floorPlanOf } = await import('../src/client/floor.ts');
  const made: { width: number; height: number }[] = [];
  const g = globalThis as Record<string, unknown>;
  const had = g.document;
  // Canvases that count themselves, with a context whose every call costs the clock a little and whose flush costs a lot.
  let t = 0;
  const ctx = new Proxy({} as Record<string | symbol, unknown>, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (prop === 'getTransform') return () => ({ a: 0.5, b: 0, c: 0, d: 0.5, e: 60, f: 60 });
      if (prop === 'measureText') return () => ({ width: 10 });
      if (prop === 'getImageData') return () => { t += 1; return { data: new Uint8ClampedArray(4) }; };
      if (typeof prop === 'string' && prop.startsWith('create')) return () => ({ addColorStop() {}, setTransform() {} });
      return () => { t += 0.0002; };
    },
    set(target, prop, value) { target[prop] = value; return true; },
  });
  g.document = { createElement: () => { const c = { width: 0, height: 0, getContext: () => ctx }; made.push(c); return c; } };
  const hadPath = g.Path2D;
  g.Path2D = class { rect() {} };
  try {
    const walls = MAPS.oldtown.walls.map((w) => ({ ...w, built: false as const, material: 'concrete' as const }));
    const size = MAPS.oldtown.size;
    const prep = prepareGround(size, mapSolids(size, walls), floorPlanOf('oldtown'));
    let slices = 0, worst = 0;
    while (!prep.done && slices < 100_000) { const t0 = t; prep.step(4, () => t); worst = Math.max(worst, t - t0); slices++; }
    assert.equal(prep.done, true, `the bake finishes (${slices} slices)`);
    assert.ok(slices > 5, 'in many slices');
    assert.ok(worst <= 4 + 1, `each slice keeps to about its 4 ms (worst ${worst.toFixed(2)})`);
    const layer = made.find((c) => c.width === groundLayerSide(size))!;
    const before = made.length;
    const cache = createGroundCache();
    const got = cache.get('oldtown|walls', size, () => mapSolids(size, walls), 'static', floorPlanOf('Old Town'));
    assert.equal(got.canvas, layer, 'the cache takes the baked layer');
    assert.equal(made.length, before, 'and makes no canvas of its own: nothing is baked in the frame');
    const again = createGroundCache().get('oldtown|walls', size, () => mapSolids(size, walls), 'static', floorPlanOf('oldtown'));
    assert.notEqual(again.canvas, layer, 'a bake is taken once');
    assert.equal(made.filter((c, i) => i >= before && c.width === groundLayerSide(size)).length, 1, 'a ground nobody baked ahead is baked in one canvas, as before');
  } finally {
    g.document = had;
    g.Path2D = hadPath;
  }
});
