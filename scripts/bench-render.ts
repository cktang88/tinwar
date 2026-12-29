/// <reference types="node" />
/**
 * Replay identical seeded firefights through the browser renderer. Unlike the live-room frametime test,
 * there is no network, HUD or input work and the simulation runs once before Chrome starts.
 * Usage: CHROME=/path/to/chrome node scripts/bench-render.ts [map] [frames] [width] [height]
 */
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createAttractSim } from '../src/client/attractsim.ts';
import { MAPS, type MapId } from '../src/shared/maps.ts';
import { openPage } from '../.claude/skills/verify/scripts/lib/browser.ts';

const [map = 'causeway', count = '180', w = '1920', h = '1080'] = process.argv.slice(2);
const frames = Number(count), width = Number(w), height = Number(h);
if (!Object.hasOwn(MAPS, map) || ![frames, width, height].every((n) => Number.isSafeInteger(n) && n >= 10)) throw Error('Invalid map, frame count or viewport');
const warmup = 48, seed = Number(process.env.SEED ?? 731);
const game = createAttractSim({ seed, map: map as MapId, bots: 18, aspect: width / height });
const clip = Array.from({ length: frames + warmup }, () => game.step());
const payload = JSON.stringify({ world: game.world(), clip, warmup });
const root = resolve(process.env.CLIENT_ROOT ?? join(import.meta.dirname, '..'));
// Resolve the same harness against another checkout to compare a renderer from before this script existed.
const scene = await build({
  stdin: { contents: readFileSync(join(import.meta.dirname, 'lib/render-scene.ts'), 'utf8'), resolveDir: join(root, 'scripts/lib'), loader: 'ts' },
  bundle: true, write: false, format: 'esm',
});
const files = new Map<string, Uint8Array | string>([['/scene.js', scene.outputFiles[0]!.contents], ['/clip.json', payload]]);
for (const file of ['vehicles.js', 'water.js', 'ground.js']) {
  try { files.set('/' + file, readFileSync(join(root, 'public', file))); } catch { /* older builds may lack a worker */ }
}
const server = createServer((req, res) => {
  if (req.url === '/') {
    res.setHeader('Content-Type', 'text/html');
    res.end('<style>body{margin:0}canvas{position:absolute;inset:0}</style><canvas id="fx"></canvas><canvas id="game"></canvas><script type="module" src="/scene.js"></script>');
    return;
  }
  const data = files.get(req.url!);
  if (!data) { res.writeHead(404).end(); return; }
  res.setHeader('Content-Type', req.url === '/clip.json' ? 'application/json' : 'text/javascript');
  res.end(data);
});
const page = await openPage({ profile: 'tinwar-scene-', viewport: { width, height }, args: process.env.SOFTWARE ? ['--disable-gpu', '--disable-accelerated-2d-canvas'] : [] });
try {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw Error('No listening port');
  const url = `http://127.0.0.1:${addr.port}/`;
  await page.cdp('Page.navigate', { url });
  const deadline = Date.now() + 180_000;
  let result;
  while (!result && !page.exceptions.length && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 300));
    result = await page.js('window.renderResult');
  }
  if (!result || page.exceptions.length) throw Error(page.exceptions.join('\n') || 'Scene timed out');
  const dt: number[] = result.intervals;
  if (dt.length !== frames) throw Error('Incomplete run');
  const fps = (a: number[]) => (1000 * a.length / a.reduce((sum, x) => sum + x, 0)).toFixed(2);
  console.log(`${map}, seed ${seed}, ${width}×${height}, ${frames} frames, ${result.preset}, FX ${result.fx}, environment ${result.scale}x`);
  console.log(`Frames by scale ${JSON.stringify(result.scales)} | ${result.renderer ?? 'no GL'}`);
  console.log(`FPS ${fps(dt)} average | ${fps([...dt].sort((a,b) => b-a).slice(0, Math.ceil(dt.length / 10)))} slowest 10%`);
  if (process.env.OUT) {
    writeFileSync(process.env.OUT + '.json', JSON.stringify({ map, width, height, seed, warmup, ...result }));
    const shot = await page.cdp('Page.captureScreenshot', { format: 'png' });
    writeFileSync(process.env.OUT + '.png', Buffer.from(shot.data, 'base64'));
  }
} finally {
  page.close();
  server.close();
}
