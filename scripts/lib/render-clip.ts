import { createAttractSim, type AttractFrame, type AttractWorld } from '../../src/client/attractsim.ts';
import { makeCamera } from '../../src/client/camera.ts';
import { newBotMemory, randomLoadout, type BotMemory } from '../../src/server/bots.ts';
import { thinkBots } from '../../src/server/bot/tick.ts';
import { WORLD, ZOM } from '../../src/shared/defs.ts';
import { MAPS, type MapId } from '../../src/shared/maps.ts';
import { addPlayer, setInput, step } from '../../src/shared/sim.ts';
import { snapshotFor, wallViews } from '../../src/shared/sim/snapshot.ts';
import { createWorld, rand } from '../../src/shared/sim/world.ts';

const tickMs = 1000 / WORLD.tickHz;
type Clip = { world: AttractWorld; clip: AttractFrame[]; myId: number };

/** Generate once in Node. Every build and repeat sees the very same serialized snapshots. */
export function renderClip(map: MapId, seed: number, aspect: number, count: number): Clip {
  if (map !== 'outpost' && map !== 'range') {
    const game = createAttractSim({ seed, map, bots: 18, aspect });
    const clip = Array.from({ length: count }, () => game.step());
    return { world: game.world(), clip, myId: -1 };
  }

  const w = createWorld(map === 'outpost' ? 'ZOM' : 'RNG', seed, map);
  const world = { map, worldSize: MAPS[map].size, walls: wallViews(w) };
  if (map === 'range') {
    const p = addPlayer(w, 'Shooter', { weapon: 'pistol', armor: 'none', color: 'red' }, { kind: 'human' });
    const targets = w.range!.targets;
    const clip = Array.from({ length: count }, (_, i) => {
      // Sweep across the nearby stands and fire through normal player input.
      const target = targets[Math.floor(i / 15) % 4]!;
      const dx = target.x - p.x, dy = target.y - p.y;
      setInput(w, p.id, i + 1, { ...p.input, angle: Math.atan2(dy, dx), aimDist: Math.hypot(dx, dy), fire: i % 8 === 0, shots: Math.floor(i / 8) + 1 });
      step(w, tickMs);
      return { snap: snapshotFor(w, p.id, w.events, aspect), focus: { x: p.x, y: p.y, id: p.id }, mark: null };
    });
    return { world, clip, myId: p.id };
  }

  // Let the actual bot squad build during the day. Start the sample at the first night fight.
  const r = () => rand(w);
  const bots = new Map<number, BotMemory>();
  for (let i = 0; i < ZOM.squadSize; i++) bots.set(addPlayer(w, `bot${i}`, randomLoadout(r)).id, newBotMemory(r));
  const tick = () => {
    thinkBots(w, bots, r, { respawn: false });
    step(w, tickMs);
  };
  for (let i = 0; i < 90 * WORLD.tickHz; i++) {
    tick();
    if (w.run!.phase.k === 'night' && w.events.some((e) => e.e === 'zkill')) break;
  }
  if (w.run!.phase.k !== 'night') throw Error('Outpost never reached the night fight');
  // A kill across the map can leave the first bot looking at an empty floor. Follow the squadmate
  // with the most zombies on screen through the clip, without switching viewpoints mid-fight.
  const shots = [...w.players.values()].map((p) => ({ p, clip: [] as AttractFrame[], seen: 0 }));
  const { scale } = makeCamera({ x: 0, y: 0 }, aspect, 1, WORLD.viewRadius);
  for (let i = 0; i < count; i++) {
    tick();
    for (const shot of shots) {
      const { x, y, id } = shot.p;
      const snap = snapshotFor(w, id, w.events, aspect);
      for (const [, , zx, zy] of snap.zombies ?? []) {
        if (Math.abs(zx - x) * scale <= aspect / 2 && Math.abs(zy - y) * scale <= 0.5) shot.seen++;
      }
      shot.clip.push({ snap, focus: { x, y, id }, mark: null });
    }
  }
  const best = shots.reduce((a, b) => b.seen > a.seen ? b : a);
  if (!best.seen) throw Error('No zombies visible in Outpost clip');
  return { world, clip: best.clip, myId: best.p.id };
}
