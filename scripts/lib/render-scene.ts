// Browser entry for bench-render.ts. Simulated time advances one tick per paint, independently of rendering speed.
import { WORLD } from '../../src/shared/defs.ts';
import type { AttractFrame, AttractWorld } from '../../src/client/attractsim.ts';
import { seeded } from '../../src/client/grain.ts';
import { makeCamera } from '../../src/client/camera.ts';
import { initPostfx, processFrame, fxRenderer, fxState } from '../../src/client/postfx.ts';
import * as quality from '../../src/client/qualityrt.ts';
import { advanceStage, createStage, replayView } from '../../src/client/replaystage.ts';
import { serverMs } from '../../src/client/replaybuf.ts';
import { drawWorld, nightAmount } from '../../src/client/render.ts';
import type { Session } from '../../src/client/state.ts';

const canvas = document.querySelector<HTMLCanvasElement>('#game')!;
const ctx = canvas.getContext('2d')!;
const w = canvas.width = innerWidth, h = canvas.height = innerHeight;
initPostfx(document.querySelector<HTMLCanvasElement>('#fx')!);
quality.initQuality({ resize() {}, toast() {} });
const { world, clip, warmup }: { world: AttractWorld; clip: AttractFrame[]; warmup: number } = await (await fetch('/clip.json')).json();
// Particle variation and other cosmetic randomness should repeat along with the simulated actions.
Math.random = seeded(12345);
const stage = createStage({ walls: world.walls, worldSize: world.worldSize, mapId: world.map, myId: -1, lastShotAt: new Map(), chat: [], feed: [] } as unknown as Session, clip.map((f) => f.snap));
const intervals: number[] = [];
const scales: Record<string, number> = {};
const { sceneScale = () => 1 } = { ...quality };
let i = 0, previous = 0, scale = 1;
function frame(t: number) {
  if (i > warmup) {
    intervals.push(t - previous);
    // Attribute this interval to the frame just painted, before Auto sees the sample.
    const key = scale.toFixed(3);
    scales[key] = (scales[key] ?? 0) + 1;
  }
  if (i === clip.length) {
    Object.assign(window, { renderResult: { intervals, scale, scales, renderer: fxRenderer(), preset: quality.effectivePreset(), fx: fxState().mode } });
    return;
  }
  if (i) quality.frameTick(t - previous, t, true);
  previous = t;
  const { snap, focus } = clip[i++]!;
  const now = serverMs(snap);
  advanceStage(stage, now, now);
  const s = stage.shadow;
  const view = replayView(snap, now, s.myId, focus);
  s.lastSelf = focus;
  s.snaps = { serverClockOffset: view.clockOffset, snaps: [snap] };
  const cam = makeCamera(focus, w, h, WORLD.viewRadius);
  scale = sceneScale(w * h);
  drawWorld(ctx, { snap, s, cam, dpr: 1, sceneScale: scale, now, selfAngle: null, killerId: null });
  if (processFrame(canvas, { night: nightAmount(), storm: false }, now, w, h, 1)) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
