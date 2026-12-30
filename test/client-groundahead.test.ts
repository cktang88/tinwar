/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { peekWorld } from '../src/client/attractsim.ts';
import { createGroundAhead, createMatchGround, type GroundWorkerLike } from '../src/client/groundahead.ts';
import type { FromGround, ToGround } from '../src/client/groundworker.ts';
import type { GroundPrep } from '../src/client/tilt.ts';

function fakeWorker() {
  const sent: ToGround[] = [];
  const w: GroundWorkerLike & { sent: ToGround[]; reply(m: FromGround): void; terminated: boolean } = {
    sent, terminated: false, onmessage: null, onerror: null,
    postMessage(m) { sent.push(m); },
    terminate() { this.terminated = true; },
    reply(m) { this.onmessage?.({ data: m }); },
  };
  return w;
}
const image = () => { const i = { closed: false, close() { i.closed = true; } }; return i as unknown as ImageBitmap & { closed: boolean }; };
const slicedLog: string[] = [];
const sliced = (w: { map: string }): GroundPrep => { slicedLog.push(w.map); let left = 3; return { step: () => --left <= 0, get done() { return left <= 0; }, last: undefined, cancel() {} }; };

test('the ground bakes in a worker: the page does no work for it but take the finished bitmap', () => {
  const wk = fakeWorker();
  const offered: unknown[] = [];
  const ahead = createGroundAhead({ spawn: () => wk, sliced, offer: (_w, img) => { offered.push(img); return () => {}; } });
  const world = peekWorld({ seed: 1, map: 'plaza', bots: 8 });
  const prep = ahead.prepare(world);
  assert.equal(wk.sent.length, 1);
  assert.deepEqual([wk.sent[0]!.t, wk.sent[0]!.map, wk.sent[0]!.size], ['bake', 'plaza', world.worldSize]);
  assert.equal(prep.step(4, () => 0), false, 'a step does nothing while the worker bakes');
  assert.equal(prep.done, false);
  const img = image();
  wk.reply({ t: 'baked', id: wk.sent[0]!.id, image: img, ms: 900 });
  assert.equal(prep.done, true);
  assert.deepEqual(offered, [img], 'the bitmap goes to the ground cache');
  assert.equal(prep.via, 'worker');
  assert.equal(slicedLog.length, 0, 'nothing was baked on the page');
  // A bake let go before the worker answers frees its bitmap and offers nothing.
  const late = ahead.prepare(peekWorld({ seed: 1, map: 'museum', bots: 8 }));
  late.cancel();
  const img2 = image();
  wk.reply({ t: 'baked', id: wk.sent[1]!.id, image: img2, ms: 900 });
  assert.equal(img2.closed, true);
  assert.equal(offered.length, 1);
  ahead.close();
  assert.equal(wk.terminated, true);
});

test('late replies from a previous menu release their bitmap without disabling the next ground worker', () => {
  const previous = fakeWorker(), next = fakeWorker();
  const ahead = createGroundAhead({ spawn: () => previous.terminated ? next : previous, sliced, offer: () => () => {} });
  const world = peekWorld({ seed: 3, map: 'museum', bots: 8 });
  ahead.prepare(world);
  ahead.close();
  const active = ahead.prepare(world);
  const stale = image();
  previous.reply({ t: 'baked', id: previous.sent[0]!.id, image: stale, ms: 30 });
  previous.onerror?.(new Error('previous worker'));
  assert.equal(stale.closed, true);
  assert.equal(next.terminated, false);
  assert.equal(active.done, false);
  next.reply({ t: 'baked', id: next.sent[0]!.id, image: image(), ms: 30 });
  assert.equal(active.done, true);
  ahead.close();
});

test('without a 2D OffscreenCanvas, or when the worker fails, the ground bakes on the page in slices instead', () => {
  slicedLog.length = 0;
  const none = createGroundAhead({ spawn: () => null, sliced, offer: () => () => {} });
  const a = none.prepare(peekWorld({ seed: 1, map: 'oldtown', bots: 8 }));
  assert.equal(a.via, 'slices');
  assert.deepEqual(slicedLog, ['oldtown']);
  while (!a.done) a.step(4, () => 0);
  const wk = fakeWorker();
  const failing = createGroundAhead({ spawn: () => wk, sliced, offer: () => () => {} });
  const b = failing.prepare(peekWorld({ seed: 1, map: 'subpen', bots: 8 }));
  wk.reply({ t: 'error', id: wk.sent[0]!.id, message: 'no 2d OffscreenCanvas' });
  assert.equal(b.via, 'slices', 'an error falls back');
  assert.equal(wk.terminated, true, 'and the worker is not asked again');
  failing.prepare(peekWorld({ seed: 1, map: 'market', bots: 8 }));
  assert.deepEqual(slicedLog, ['oldtown', 'subpen', 'market']);
  assert.equal(wk.sent.length, 1);
  const blocked = fakeWorker();
  blocked.postMessage = () => { throw new Error('failed to send'); };
  const fallback = createGroundAhead({ spawn: () => blocked, sliced }).prepare(peekWorld({ seed: 1, map: 'plaza', bots: 8 }));
  assert.equal(fallback.via, 'slices');
  assert.equal(blocked.terminated, true);
  const unreadable = fakeWorker();
  const waiting = createGroundAhead({ spawn: () => unreadable, sliced }).prepare(peekWorld({ seed: 1, map: 'plaza', bots: 8 }));
  unreadable.onmessageerror?.(new Error('failed to receive bitmap'));
  assert.equal(waiting.via, 'slices');
  assert.equal(unreadable.terminated, true);
});

test('the worker\'s floor plan comes back with its bitmap, so the page never plans a big map\'s decor in a frame', async () => {
  const { MAPS } = await import('../src/shared/maps.ts');
  const { floorPlan, floorPlanOf, portablePlan } = await import('../src/client/floor.ts');
  const made = floorPlan(MAPS['geo-test']);
  assert.ok(made.decor, 'the Range has decor to plan (the dear part; themed maps such as Old Town and the Outpost paint their own)');
  const wk = fakeWorker();
  const ahead = createGroundAhead({ spawn: () => wk, sliced, offer: () => () => {} });
  ahead.prepare(peekWorld({ seed: 1, map: 'geo-test', bots: 8 }));
  wk.reply({ t: 'baked', id: wk.sent[0]!.id, image: image(), ms: 1, plan: structuredClone(portablePlan(made)) });
  const t0 = performance.now();
  const byName = floorPlanOf(MAPS['geo-test'].name)!;
  assert.ok(performance.now() - t0 < 20, 'taken, not planned again');
  assert.equal(byName.walls, MAPS['geo-test'].walls, 'with the map\'s own walls, which the ground cache knows a layer by');
  assert.deepEqual(byName.decor!.fixtures, made.decor!.fixtures);
  assert.deepEqual(byName.decor!.marks, made.decor!.marks);
  assert.equal(floorPlanOf('geo-test'), byName, 'one plan per map, by id or by name');
});

test('gear selection prepares one room privately and offers the matching ground only after deployment', async () => {
  const { mapSolids } = await import('../src/client/tilt.ts');
  const wk = fakeWorker(), baked = image();
  let handoffs = 0, withdrawals = 0;
  const match = createMatchGround({
    spawn: () => wk,
    offer(w, value) {
      assert.equal(w.map, 'plaza');
      const world = peekWorld({ seed: 5, map: 'plaza', bots: 8 });
      assert.deepEqual(mapSolids(w.worldSize, w.walls), mapSolids(world.worldSize, world.walls));
      assert.equal(value, baked);
      handoffs++;
      return () => { withdrawals++; };
    },
  });
  match.select('plaza');
  match.select('plaza');
  assert.equal(wk.sent.length, 1, 'a lobby poll should leave the existing bake running');
  wk.reply({ t: 'baked', id: wk.sent[0]!.id, image: baked, ms: 1 });
  assert.ok(wk.terminated);
  assert.equal(handoffs, 0, 'the attract scene cannot take a private bitmap');
  match.deploy('plaza');
  assert.equal(handoffs, 1);
  assert.equal(baked.closed, false, 'the ground cache now owns it');
  match.select();
  assert.equal(withdrawals, 1);
});

test('a changed choice, late bitmap, map rotation or unavailable worker never delays a join', () => {
  const workers = [fakeWorker(), fakeWorker(), fakeWorker()];
  let i = 0;
  const match = createMatchGround({ spawn: () => workers[i++] ?? null, offer: () => assert.fail('wrong floor') });
  match.select('outpost');
  assert.equal(i, 0);
  match.select('plaza');
  match.select('park');
  const [first, second, third] = workers;
  const late = image(), stale = image();
  assert.equal(first.terminated, true);
  first.reply({ t: 'baked', id: first.sent[0]!.id, image: late, ms: 1 });
  assert.ok(late.closed);
  second.reply({ t: 'baked', id: second.sent[0]!.id, image: stale, ms: 1 });
  match.deploy('quarry');
  assert.ok(stale.closed);
  match.select('park');
  match.deploy('park');
  assert.ok(third.terminated, 'the player joined before the worker finished');
  match.select('park');
  match.deploy('park');
  assert.equal(i, 4);
});
