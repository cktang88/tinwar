import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WORLD } from '../src/shared/defs.ts';
import { renderClip } from '../scripts/lib/render-clip.ts';

test('range clips use the shooting range targets and real player shots', () => {
  const { clip, myId } = renderClip('range', 731, 16 / 9, 48);
  assert.ok(clip.every((f) => f.snap.match.mode === 'RNG' && f.snap.targets?.length && myId === f.snap.self.id));
  assert.ok(clip.some((f) => f.snap.events.some((ev) => ev.e === 'shot')));
});

test('outpost follows a single squadmate in a visible night fight after warm-up', () => {
  const { clip, myId } = renderClip('outpost', 731, 16 / 9, 168);
  const sample = clip.slice(48);
  assert.equal(sample.length, 120);
  assert.ok(sample.every(({ snap, focus }) => snap.run?.phase === 'night' && snap.self.id === myId && focus.id === myId));
  const visible = sample.filter(({ snap, focus }) =>
    snap.zombies?.some(([, , x, y]) => Math.abs(x - focus.x) < WORLD.viewRadius && Math.abs(y - focus.y) < WORLD.viewRadius * 9 / 16));
  assert.ok(visible.length > 60, `${visible.length} frames with zombies`);
  assert.ok(sample.some(({ snap }) => snap.events.some((ev) => ev.e === 'zkill')));
});
