// Browser entry for bench-render.ts. Simulated time advances one tick per paint, independently of rendering speed.
import { WORLD } from '../../src/shared/defs.ts';
import type { AttractFrame, AttractWorld } from '../../src/client/attractsim.ts';
import { seeded } from '../../src/client/grain.ts';
import { addZombieCorpse } from '../../src/client/corpses.ts';
import { startEffect } from '../../src/client/effects.ts';
import { scheduleEffects } from '../../src/client/eventclock.ts';
import { makeCamera } from '../../src/client/camera.ts';
import { initPostfx, processFrame, fxRenderer, fxState } from '../../src/client/postfx.ts';
import { setSetting, type EffectsQuality } from '../../src/client/settings.ts';
import * as quality from '../../src/client/qualityrt.ts';
import { advanceStage, createStage, replayView } from '../../src/client/replaystage.ts';
import { serverMs } from '../../src/client/replaybuf.ts';
import { drawWorld, nightAmount } from '../../src/client/render.ts';
import type { Session } from '../../src/client/state.ts';

const canvas = document.querySelector<HTMLCanvasElement>('#game')!;
const ctx = canvas.getContext('2d')!;
const w = canvas.width = innerWidth, h = canvas.height = innerHeight;
initPostfx(document.querySelector<HTMLCanvasElement>('#fx')!);
const { world, clip, warmup, myId, quality: requested }: {
  myId: number; world: AttractWorld; clip: AttractFrame[]; warmup: number; quality: EffectsQuality;
} = await (await fetch('/clip.json')).json();
if (requested !== 'auto') setSetting('quality', requested);
quality.initQuality({ resize() {}, toast() {} });
// Particle variation and other cosmetic randomness should repeat along with the simulated actions.
Math.random = seeded(12345);
const stage = createStage({ walls: world.walls, worldSize: world.worldSize, mapId: world.map, myId, lastShotAt: new Map(), chat: [], feed: [] } as unknown as Session, clip.map((f) => f.snap));
const intervals: number[] = [];
const drawMs: number[] = [];
const scales: Record<string, number> = {};
const { sceneScale = () => 1 } = { ...quality };
let i = 0, previous = 0, scale = 1, bodyId = 0, layeredFrames = 0;
function frame(t: number) {
  if (i > warmup) {
    intervals.push(t - previous);
    if (canvas.previousElementSibling?.id === 'scenery') layeredFrames++;
    // Attribute this interval to the frame just painted, before Auto sees the sample.
    const key = scale.toFixed(3);
    scales[key] = (scales[key] ?? 0) + 1;
  }
  if (i === clip.length) {
    Object.assign(window, { renderResult: { intervals, drawMs, scale, scales, layeredFrames, renderer: fxRenderer(), preset: quality.effectivePreset(), fx: fxState().mode } });
    return;
  }
  const start = performance.now();
  if (i) quality.frameTick(t - previous, t, true);
  previous = t;
  const { snap, focus } = clip[i++]!;
  const now = serverMs(snap);
  advanceStage(stage, now, now);
  const s = stage.shadow;
  // The regular replay stage handles versus events. Include siege tracers and remains in the Outpost sample.
  if (snap.run) {
    for (const { fx } of scheduleEffects(snap, now)) {
      if (fx.kind === 'tracer' || fx.kind === 'splat') startEffect(s, fx, now);
      if (fx.kind !== 'splat') continue;
      const killer = snap.players.find((p) => p.id === fx.by);
      const blow = killer ? Math.atan2(fx.y - killer.y, fx.x - killer.x) : null;
      s.zombieCorpses.list = addZombieCorpse(s.zombieCorpses.list, { id: ++bodyId, x: fx.x, y: fx.y, kind: fx.zombie, born: now, blow });
    }
  }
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
  if (i > warmup) drawMs.push(performance.now() - start);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
