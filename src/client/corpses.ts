import { GUNS, WORLD, ZOMBIES, type GunId, type ZombieKind } from '../shared/defs.ts';
import { INK } from './palette.ts';
import { drawDroppedGun } from './gunart.ts';
import { drawFallenSoldier } from './bodies.ts';
import type { Cos } from '../shared/cosmetics.ts';
import { cosLook } from './cosmeticlook.ts';
import { drawZombieRemains, TOPPLE_MS } from './zombieart.ts';
import { newSpriteFrame, spriteBudgetLeft } from './zombiekit.ts';
import { onMapChange } from './mapscope.ts';

/**
 * A fallen player left where they died, on the map they died on, drawn as plainly dead until it fades.
 * `blow` is the direction the killing hit travelled, null when nobody's position was known; `blast` marks an explosive death.
 */
export type Corpse = {
  victim: number; x: number; y: number; angle: number; color: string; gun: GunId; map: string; born: number;
  blow: number | null; blast: boolean;
  /** What the fallen wore (helmet, camo, gun skin), so the dead keep their look and their gun's finish. */
  cos?: Cos;
};

/**
 * How long a corpse lies, the fade at the end of that, the most kept at once, the pool's spread over its first `poolMs`,
 * how long the body takes to settle and the dropped gun to slide to rest, and how far a hit knocks the body.
 */
export const CORPSE = { lifeMs: 30_000, fadeMs: 3_000, cap: 60, poolMs: 1_400, dropMs: 220, slideMs: 380, knockPx: 10 } as const;

const R = WORLD.playerRadius;
const DEAD_GREY = '#8a8d93';
const BLOOD = '#7a1015';
const BLOOD_DARK = '#4e080c';
const SOOT = 'rgba(28, 26, 24, 0.55)';
const EXPLOSIVES = new Set(['Grenade', 'Frag', 'Claymore', 'Barrel', ...Object.values(GUNS).filter((g) => g.blast).map((g) => g.name)]);

/** Whether the kill feed's `weapon` label names something that explodes. */
export const explosiveDeath = (weapon: string): boolean => EXPLOSIVES.has(weapon);

export function addCorpse(corpses: readonly Corpse[], c: Corpse): Corpse[] {
  return [...corpses.filter((o) => o.victim !== c.victim || c.born - o.born > CORPSE.lifeMs), c].slice(-CORPSE.cap);
}

/** The corpses still lying on `map` at `now`; the rest are dropped. */
export const liveCorpses = (corpses: readonly Corpse[], map: string, now: number): Corpse[] =>
  corpses.filter((c) => c.map === map && now - c.born < CORPSE.lifeMs);

export const corpseAlpha = (c: Corpse, now: number): number => Math.max(0, Math.min(1, (c.born + CORPSE.lifeMs - now) / CORPSE.fadeMs));

/** Washes `color` most of the way to grey (darker still for a burnt body), so the dead never read as a living player of their color. */
export function deadTone(color: string, burnt = false): string {
  const [r, g, b] = deadChannels(color, burnt);
  return `rgb(${r}, ${g}, ${b})`;
}

/** `deadTone` as a hex colour, for the body art to shade. */
export function deadHex(color: string, burnt = false): string {
  const [r, g, b] = deadChannels(color, burnt);
  return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, '0')}`;
}

function deadChannels(color: string, burnt: boolean): [number, number, number] {
  const n = parseInt(color.slice(1), 16);
  const g = parseInt(DEAD_GREY.slice(1), 16);
  const dim = burnt ? 0.55 : 1;
  const mix = (shift: number) => Math.round((((n >> shift) & 255) * 0.2 + ((g >> shift) & 255) * 0.8) * dim);
  return [mix(16), mix(8), mix(0)];
}

/** A per-corpse number in [0, 1), so every corpse falls a little differently but never flickers. */
const seeded = (c: Corpse, k: number) => {
  const v = Math.sin(c.victim * 12.9898 + c.born * 0.001 + k * 78.233) * 43758.5453;
  return v - Math.floor(v);
};

const easeOut = (k: number) => 1 - (1 - Math.min(1, Math.max(0, k))) ** 3;

/**
 * Most of a corpse's life is motionless. Once it settles, stamp its ink with one blit until it starts to fade.
 * During a fade each stroke needs its own alpha, so use the original paths. Cap both new work per frame (a
 * camera cut can reveal a whole field) and pixels retained. Discard entries that went out of view.
 */
function settledLayer<T>(maxPixels: number, perFrame: number) {
  type Entry = { canvas: HTMLCanvasElement; seen: number; px: number };
  const images = new Map<T, Entry>();
  let pixels = 0, frame = 0, left = 0, px = 0;
  function forget(key: T, entry: Entry) {
    pixels -= entry.canvas.width ** 2;
    images.delete(key);
  }
  function clear() { images.clear(); pixels = 0; }
  onMapChange(clear);
  return {
    begin(scale: number) {
      // The highlight reel may draw once between live frames. Its corpses have their own identities
      // and bake scales, so both views can share one pixel budget without evicting each other.
      for (const [key, entry] of images) if (entry.seen < frame - 1) forget(key, entry);
      px = scale;
      frame++;
      left = perFrame;
    },
    draw(ctx: CanvasRenderingContext2D, key: T, x: number, y: number, reach: number, paint: (g: CanvasRenderingContext2D) => void, ready?: () => boolean) {
      let entry = images.get(key);
      // Keep the same image through the brief 3.2% kill zoom. Compare to the original bake to bound drift.
      if (entry && Math.abs(px - entry.px) > entry.px * 0.05) {
        forget(key, entry);
        entry = undefined;
      }
      if (!entry) {
        const half = Math.ceil(reach * px), area = (half * 2) ** 2;
        if (left <= 0 || half <= 0 || area + pixels > maxPixels || typeof document === 'undefined' || (ready && !ready())) return paint(ctx);
        left--;
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = half * 2;
        const g = canvas.getContext('2d');
        if (!g || g === ctx) return paint(ctx);
        g.setTransform(px, 0, 0, px, half - x * px, half - y * px);
        paint(g);
        entry = { canvas, seen: frame, px };
        if (!ready || ready()) { images.set(key, entry); pixels += area; }
      }
      entry.seen = frame;
      const size = entry.canvas.width / entry.px;
      ctx.drawImage(entry.canvas, x - size / 2, y - size / 2, size, size);
    },
  };
}

const pools = settledLayer<Corpse>(2_000_000, 1);
const soldiers = settledLayer<Corpse>(2_000_000, 1);
const remains = settledLayer<ZombieCorpse>(4_000_000, 6);

/** The way the body was thrown: along the blow, or a seeded bearing when the blow's direction is unknown. */
const thrownAlong = (c: Corpse) => c.blow ?? seeded(c, 20) * Math.PI * 2;

/** Where the body comes to rest, knocked a little along the blow, further by a blast. */
function restingBody(c: Corpse, age: number) {
  const knock = CORPSE.knockPx * (c.blast ? 2 : 0.6 + seeded(c, 21) * 0.8) * easeOut(age / CORPSE.dropMs);
  const a = thrownAlong(c);
  return { x: c.x + Math.cos(a) * knock, y: c.y + Math.sin(a) * knock };
}

/** Where the dropped gun comes to rest: any bearing, a seeded distance (flung further by a blast), and any angle, sliding and spinning there. */
export function restingGun(c: Corpse, at: { x: number; y: number }, age: number) {
  const k = easeOut(age / CORPSE.slideMs);
  const bearing = c.blast ? thrownAlong(c) + (seeded(c, 22) - 0.5) * 1.6 : seeded(c, 23) * Math.PI * 2;
  const dist = R * (c.blast ? 2.2 + seeded(c, 24) * 1.4 : 1.35 + seeded(c, 25) * 0.9) * k;
  const spin = (seeded(c, 26) - 0.5) * (c.blast ? 9 : 4) * (1 - k);
  return { x: at.x + Math.cos(bearing) * dist, y: at.y + Math.sin(bearing) * dist, angle: seeded(c, 27) * Math.PI * 2 + spin };
}

function drawPool(ctx: CanvasRenderingContext2D, c: Corpse, at: { x: number; y: number }, grow: number) {
  if (c.blast) {
    ctx.fillStyle = SOOT;
    ctx.beginPath();
    ctx.ellipse(at.x, at.y, R * 2.3, R * 2, seeded(c, 2) * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }
  const tilt = seeded(c, 1) * Math.PI;
  const size = 0.8 + seeded(c, 3) * 0.5;
  ctx.fillStyle = BLOOD;
  ctx.beginPath();
  ctx.ellipse(at.x, at.y, R * 1.5 * size * grow, R * 1.1 * size * grow, tilt, 0, Math.PI * 2);
  const drops = 3 + Math.floor(seeded(c, 4) * 5) + (c.blast ? 4 : 0);
  const spray = c.blow;
  for (let i = 0; i < drops; i++) {
    // With a known blow, most drops spray out the far side; otherwise they ring the body.
    const a = spray !== null && i % 3 !== 0 ? spray + (seeded(c, 30 + i) - 0.5) * 1.1 : seeded(c, 30 + i) * Math.PI * 2;
    const d = R * (1.2 + seeded(c, 50 + i) * (spray !== null ? 1.6 : 0.8)) * grow;
    const r = R * (0.12 + seeded(c, 70 + i) * 0.22) * grow;
    ctx.moveTo(at.x + Math.cos(a) * d + r, at.y + Math.sin(a) * d);
    ctx.arc(at.x + Math.cos(a) * d, at.y + Math.sin(a) * d, r, 0, Math.PI * 2);
  }
  ctx.fill();
  if (spray !== null) {
    // A smear from the body out along the blow.
    ctx.strokeStyle = BLOOD;
    ctx.lineCap = 'round';
    ctx.lineWidth = R * (0.25 + seeded(c, 5) * 0.2);
    ctx.beginPath();
    ctx.moveTo(at.x, at.y);
    const len = R * (1.4 + seeded(c, 6) * 1.2) * grow;
    ctx.lineTo(at.x + Math.cos(spray) * len, at.y + Math.sin(spray) * len);
    ctx.stroke();
  }
  ctx.fillStyle = BLOOD_DARK;
  ctx.beginPath();
  ctx.ellipse(at.x, at.y, R * 1.0 * size * grow, R * 0.75 * size * grow, tilt, 0, Math.PI * 2);
  ctx.fill();
}

function drawGunAt(ctx: CanvasRenderingContext2D, c: Corpse, gun: { x: number; y: number; angle: number }) {
  ctx.save();
  ctx.translate(gun.x, gun.y);
  ctx.rotate(gun.angle);
  drawDroppedGun(ctx, c.gun, 0, 0, cosLook(c.cos).skin);
  ctx.restore();
}

function drawBody(ctx: CanvasRenderingContext2D, c: Corpse, at: { x: number; y: number }, drop: number, pxPerUnit: number) {
  // Knocked down by the hit, the body falls the way it travelled (head first along the blow), or the way it faced when that is unknown.
  const fall = (c.blow ?? c.angle) + (seeded(c, 14) - 0.5) * 0.7;
  const stretch = easeOut(drop);
  // The soldier lies flat where they fell, greyed out, legs out behind, arms flung wide and the head lolled.
  drawFallenSoldier(ctx, deadHex(c.color, c.blast), at.x, at.y, R, {
    angle: fall, splay: [(seeded(c, 17) - 0.3) * 1.1, (seeded(c, 18) - 0.3) * 1.1], loll: (seeded(c, 19) - 0.5) * 0.3, scale: 1 + 0.12 * (1 - drop),
    stretch, legs: [0.08 + seeded(c, 15) * 0.3, 0.08 + seeded(c, 13) * 0.3], helmet: cosLook(c.cos).helmet, camo: cosLook(c.cos).camo,
  }, pxPerUnit);
  // Eyes crossed out on the head, so the dead never read as a living player lying low.
  const arm = R * (0.16 + seeded(c, 16) * 0.03);
  ctx.save();
  ctx.translate(at.x, at.y);
  ctx.rotate(fall);
  ctx.scale(1 + 0.12 * (1 - drop), 1 + 0.12 * (1 - drop));
  ctx.translate(R * 0.76, (seeded(c, 19) - 0.5) * 0.3 * R);
  ctx.lineCap = 'round';
  for (const [width, color] of [[5, 'rgba(255, 255, 255, 0.55)'], [3, INK]] as const) {
    ctx.lineWidth = width;
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.moveTo(-arm, -arm);
    ctx.lineTo(arm, arm);
    ctx.moveTo(arm, -arm);
    ctx.lineTo(-arm, arm);
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Corpses lie on the ground: under bodies, bullets and the night shade. Each lies in a pool of blood sprayed along the
 * killing blow, its gun dropped at a random spot and angle; an explosive death is scorched, and flings the gun further.
 */
export function drawCorpses(ctx: CanvasRenderingContext2D, corpses: readonly Corpse[], now: number, pxPerUnit = 1) {
  pools.begin(pxPerUnit);
  soldiers.begin(pxPerUnit);
  for (const c of corpses) {
    const age = now - c.born;
    const alpha = corpseAlpha(c, now);
    if (alpha <= 0 || age < 0) continue;
    const body = restingBody(c, age);
    if (age >= CORPSE.poolMs && alpha === 1) {
      ctx.globalAlpha = 1;
      // The farthest sprayed drop reaches (2.8 + 0.34) radii.
      pools.draw(ctx, c, body.x, body.y, R * 3.2 + 2, (g) => { g.globalAlpha = 0.85; drawPool(g, c, body, 1); });
    } else {
      ctx.globalAlpha = alpha * 0.85;
      drawPool(ctx, c, body, 0.35 + 0.65 * Math.min(1, age / CORPSE.poolMs));
    }
  }
  // Every pool lies under every gun and body, so neighbouring corpses stack instead of one's blood covering another.
  for (const c of corpses) {
    const age = now - c.born, alpha = corpseAlpha(c, now);
    if (alpha <= 0 || age < 0) continue;
    const body = restingBody(c, age);
    ctx.globalAlpha = alpha;
    drawGunAt(ctx, c, restingGun(c, body, age));
    if (age >= CORPSE.dropMs && alpha === 1) {
      // Room for a head centred 0.76 radii forward under even the tallest helmet.
      soldiers.draw(ctx, c, body.x, body.y, R * 2.7 + 3, (g) => drawBody(g, c, body, 1, pxPerUnit));
    } else drawBody(ctx, c, body, Math.min(1, age / CORPSE.dropMs), pxPerUnit);
  }
  ctx.globalAlpha = 1;
}

/** A zombie killed tonight: where it fell, its kind, and the way the killing hit travelled (null for a turret's kill or an unknown killer). */
export type ZombieCorpse = { id: number; x: number; y: number; kind: ZombieKind; born: number; blow: number | null };

/** The most zombie corpses kept in a night, how long the ichor takes to spread, and how long the field takes to fade at dawn. */
/** `lifeMs`: how long a dead zombie lies before it starts to fade, over `fadeMs`, so a night's dead never pile up into a carpet. */
export const ZOMBIE_CORPSE = { cap: 600, poolMs: 900, dawnFadeMs: 2_500, lifeMs: 9_000, fadeMs: 1_500 } as const;

/** Zombie corpses only lie at night, so they are drawn over the night shade in tones that read on the dark floor. */
const ICHOR = 'rgba(96, 138, 44, 0.72)';
const ICHOR_DARK = 'rgba(58, 88, 26, 0.8)';

export const addZombieCorpse = (corpses: readonly ZombieCorpse[], c: ZombieCorpse): ZombieCorpse[] => [...corpses, c].slice(-ZOMBIE_CORPSE.cap);

/**
 * Each dead zombie lies `lifeMs`, then fades out over `fadeMs`; whatever is left when the night ends fades together over `dawnFadeMs`.
 * Returns the kept list, its alpha, and when the dawn fade began.
 */
export function zombieField(field: { list: ZombieCorpse[]; dawnAt: number | null }, night: boolean, now: number): { list: ZombieCorpse[]; dawnAt: number | null; alpha: number } {
  const gone = ZOMBIE_CORPSE.lifeMs + ZOMBIE_CORPSE.fadeMs;
  const kept = field.list.length && now - field.list[0]!.born >= gone ? field.list.filter((c) => now - c.born < gone) : field.list;
  field = kept === field.list ? field : { ...field, list: kept };
  if (night) return { list: field.list, dawnAt: null, alpha: 1 };
  if (!field.list.length) return { list: [], dawnAt: null, alpha: 0 };
  const dawnAt = field.dawnAt ?? now;
  const alpha = 1 - (now - dawnAt) / ZOMBIE_CORPSE.dawnFadeMs;
  return alpha > 0 ? { list: field.list, dawnAt, alpha } : { list: [], dawnAt: null, alpha: 0 };
}

const zSeeded = (c: ZombieCorpse, k: number) => {
  const v = Math.sin(c.id * 12.9898 + k * 78.233) * 43758.5453;
  return v - Math.floor(v);
};

/**
 * Dead zombies lie in dark ichor sprayed away from the hit that killed them, limbs splayed, eyes crossed out. Drawn in a few
 * batched passes per kind, since a night leaves hundreds.
 */
export function drawZombieCorpses(ctx: CanvasRenderingContext2D, corpses: readonly ZombieCorpse[], alpha: number, now: number, pxPerUnit = 1) {
  remains.begin(pxPerUnit);
  if (!corpses.length || alpha <= 0) return;
  // One sprite budget for the whole field, including every fading body.
  newSpriteFrame();
  // The steady dead go in one batch; the few fading out right now each get their own alpha.
  const fadeFrom = now - ZOMBIE_CORPSE.lifeMs;
  if (!corpses.some((c) => c.born < fadeFrom)) return drawCorpseBatch(ctx, corpses, alpha, now, pxPerUnit);
  drawCorpseBatch(ctx, corpses.filter((c) => c.born >= fadeFrom), alpha, now, pxPerUnit);
  // Drawn as it lay at the moment it began to fade (a frozen `now`), at its fading alpha. Straight to the batch, never back through the split:
  // `born + lifeMs - lifeMs` can round above `born` on a fractional clock, which once recursed until the stack ran out.
  for (const c of corpses) {
    const a = alpha * Math.max(0, 1 - (fadeFrom - c.born) / ZOMBIE_CORPSE.fadeMs);
    if (c.born < fadeFrom && a > 0) drawCorpseBatch(ctx, [c], a, c.born + ZOMBIE_CORPSE.lifeMs, pxPerUnit);
  }
}

function drawCorpseBatch(ctx: CanvasRenderingContext2D, corpses: readonly ZombieCorpse[], alpha: number, now: number, pxPerUnit: number) {
  if (!corpses.length) return;
  const grow = (c: ZombieCorpse) => 0.4 + 0.6 * Math.min(1, Math.max(0, now - c.born) / ZOMBIE_CORPSE.poolMs);
  ctx.globalAlpha = alpha;
  for (const [style, scale] of [[ICHOR, 1], [ICHOR_DARK, 0.6]] as const) {
    ctx.fillStyle = style;
    ctx.beginPath();
    for (const c of corpses) {
      const r = ZOMBIES[c.kind].radius * grow(c) * scale;
      ctx.moveTo(c.x + r * 1.5, c.y);
      ctx.ellipse(c.x, c.y, r * 1.5, r * 1.15, zSeeded(c, 1) * Math.PI, 0, Math.PI * 2);
      if (scale < 1) continue;
      const drops = 2 + Math.floor(zSeeded(c, 2) * 4);
      for (let i = 0; i < drops; i++) {
        const a = c.blow !== null && i % 3 !== 0 ? c.blow + (zSeeded(c, 10 + i) - 0.5) * 1.2 : zSeeded(c, 10 + i) * Math.PI * 2;
        const d = r * (1.3 + zSeeded(c, 20 + i) * (c.blow !== null ? 1.4 : 0.6)), dr = r * (0.14 + zSeeded(c, 30 + i) * 0.2);
        ctx.moveTo(c.x + Math.cos(a) * d + dr, c.y + Math.sin(a) * d);
        ctx.arc(c.x + Math.cos(a) * d, c.y + Math.sin(a) * d, dr, 0, Math.PI * 2);
      }
    }
    ctx.fill();
  }
  // The dead themselves: each toppled along its killing blow in its own torn kit (zombieart.ts), oldest first so a pile layers.
  for (const c of corpses) {
    const age = now - c.born;
    if (age >= TOPPLE_MS && alpha === 1) {
      // Body, outstretched arms and rolling head all settle within this distance.
      remains.draw(ctx, c, c.x, c.y, ZOMBIES[c.kind].radius * 2.5 + 6,
        (g) => drawZombieRemains(g, c.kind, c.id, c.x, c.y, c.blow, age, pxPerUnit), spriteBudgetLeft);
    } else drawZombieRemains(ctx, c.kind, c.id, c.x, c.y, c.blow, age, pxPerUnit);
  }
  ctx.globalAlpha = 1;
}
