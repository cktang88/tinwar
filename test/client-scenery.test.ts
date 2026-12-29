import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSceneryLayer } from '../src/client/scenery.ts';

function surface(id: string) {
  const children: HTMLCanvasElement[] = [];
  const attrs = new Map<string, string>();
  let removals = 0;
  const canvas = {
    id, isConnected: true, style: { willChange: 'opacity' }, width: 777, height: 444,
    setAttribute(k: string, v: string) { attrs.set(k, v); },
    before(child: HTMLCanvasElement) { children.push(child); },
    remove() { removals++; },
  } as unknown as HTMLCanvasElement;
  return { canvas, attrs, children, removals: () => removals };
}

test('scenery uses the visible box, leaves the backing store alone and stays behind the same game canvas', () => {
  const { attach, detach } = createSceneryLayer();
  const game = surface('game'), scene = surface(''), reel = surface('');
  assert.equal(attach(game.canvas, scene.canvas, 1921, 1081), true);
  assert.equal(scene.canvas.id, 'scenery');
  assert.equal(scene.canvas.style.width, '1921px');
  assert.equal(scene.canvas.style.height, '1081px');
  assert.equal(scene.attrs.get('aria-hidden'), 'true');
  assert.match(scene.canvas.style.cssText, /pointer-events:none/);
  assert.equal(game.canvas.style.willChange, 'transform');
  assert.equal(attach(game.canvas, scene.canvas, 852, 353), true);
  assert.equal(scene.canvas.style.width, '852px');
  assert.equal(scene.canvas.style.height, '353px');
  assert.deepEqual([scene.canvas.width, scene.canvas.height], [777, 444]);
  assert.deepEqual(game.children, [scene.canvas]);
  detach(reel.canvas);
  assert.equal(scene.removals(), 0);
  detach(game.canvas);
  detach();
  assert.equal(scene.removals(), 1);
  assert.equal(game.canvas.style.willChange, 'opacity');
});

test('changing maps releases the previous layer and detached game canvases and reels use the regular copy', () => {
  const { attach, detach } = createSceneryLayer();
  const game = surface('game'), old = surface(''), next = surface('');
  assert.equal(attach(surface('reel').canvas, old.canvas, 320, 180), false);
  assert.equal(attach(game.canvas, old.canvas, 960, 540), true);
  assert.equal(attach(game.canvas, next.canvas, 960, 540), true);
  assert.equal(old.removals(), 1);
  detach();
  assert.equal(next.removals(), 1);
  Object.assign(game.canvas, { isConnected: false });
  assert.equal(attach(game.canvas, next.canvas, 960, 540), false);
});
