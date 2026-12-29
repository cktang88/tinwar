import assert from 'node:assert/strict';
import { test } from 'node:test';
import { drawPolys } from '../src/client/geoart.ts';
import { claimShadows } from '../src/client/vehicleshadow.ts';
import { MAPS } from '../src/shared/maps.ts';

test('the cached shadow follows the view and yields to a newly baked vehicle', () => {
  const original = globalThis.Path2D;
  class Path {
    starts = 0;
    moveTo() { this.starts++; }
    lineTo() {}
    closePath() {}
  }
  const shadows: Path[] = [];
  const g = {
    save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, stroke() {}, clip() {},
    fill(path?: Path) { if (path instanceof Path) shadows.push(path); }, globalAlpha: 1,
  } as unknown as CanvasRenderingContext2D;
  const box = (x: number) => ({ material: 'steel', points: [{ x, y: 0 }, { x: x + 20, y: 0 }, { x: x + 20, y: 20 }, { x, y: 20 }] });
  const near = box(0), far = box(300);
  const map = { ...MAPS['geo-test'], polys: [near, far] };
  const paint = (x1: number) => drawPolys(g, { map, view: { x0: -50, x1, y0: -50, y1: 50 }, now: 0, dark: 0 });
  try {
    Object.assign(globalThis, { Path2D: Path });
    paint(20);
    paint(80);
    assert.equal(shadows[0], shadows[1]);
    paint(350);
    assert.equal(shadows[2]!.starts, 10, 'each box contributes its footprint and four swept edges');
    claimShadows([near]);
    paint(350);
    assert.equal(shadows[3]!.starts, 5, 'only the distant box still needs a shadow');
    paint(80);
    assert.equal(shadows[4]!.starts, 0);
  } finally {
    if (original) globalThis.Path2D = original;
    else Reflect.deleteProperty(globalThis, 'Path2D');
  }
});
