/// <reference types="node" />
/**
 * Replay the same firefight in fresh browser profiles, optionally comparing two checkouts.
 * CHROME=/path/to/chrome node scripts/bench-render.ts [map,another|rotation|all] [frames] [width] [height]
 * COMPARE_ROOT=../before OUT=/tmp/tinwar node scripts/bench-render.ts rotation 120
 */
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { QUALITY_IDS } from '../src/client/settings.ts';
import { renderClip } from './lib/render-clip.ts';
import { MAP_IDS, MAPS, ROTATION, type MapId } from '../src/shared/maps.ts';
import { openPage } from '../.claude/skills/verify/scripts/lib/browser.ts';
import { comparisonRuns, frameRates } from './lib/frame-times.ts';

const [selection = 'causeway', count = '180', w = '1920', h = '1080'] = process.argv.slice(2);
const frames = Number(count), width = Number(w), height = Number(h);
const warmup = 48, seed = Number(process.env.SEED ?? 731);
const compare = !!process.env.COMPARE_ROOT;
const quality = process.env.QUALITY ?? 'auto';
if (!QUALITY_IDS.some((id) => id === quality)) throw Error('Invalid graphics preset');
const forceFx = process.env.FORCE_FX === '1';
const pagePath = forceFx ? '/?fx' : '/';
const repeats = Number(process.env.REPEATS ?? (compare ? 2 : 1));
const maps = selection === 'rotation' ? ROTATION.TDM : selection === 'all' ? MAP_IDS : selection.split(',') as MapId[];
if (maps.some((id) => !Object.hasOwn(MAPS, id)) || new Set(maps).size !== maps.length) throw Error('Invalid or repeated map');
if (![frames, width, height].every((n) => Number.isSafeInteger(n) && n >= 10) ||
    !Number.isSafeInteger(repeats) || repeats < 1 || !Number.isSafeInteger(seed)) throw Error('Invalid frame count, viewport, repeats or seed');

async function bundle(root: string) {
  // Resolve the same browser entry against each checkout so even a build from before this harness can participate.
  const scene = await build({
    stdin: { contents: readFileSync(join(import.meta.dirname, 'lib/render-scene.ts'), 'utf8'), resolveDir: join(root, 'scripts/lib'), loader: 'ts' },
    bundle: true, write: false, format: 'esm',
  });
  const files = new Map<string, Uint8Array>([['/scene.js', scene.outputFiles[0]!.contents]]);
  for (const file of ['vehicles.js', 'ground.js', 'water.js']) {
    try { files.set('/' + file, readFileSync(join(root, 'public', file))); }
    catch (error) {
      if (file !== 'water.js' || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      // Checkouts predating the water worker have no water.js bundle.
    }
  }
  // Serve the same layout, nameplate fonts and worker decals the game uses. Keep this a
  // fixed set of URLs from the checkout, never a file path supplied by the request.
  files.set('/style.css', readFileSync(join(root, 'public/style.css')));
  for (const font of readdirSync(join(root, 'public/fonts'))) {
    if (font.endsWith('.woff2')) files.set('/fonts/' + font, readFileSync(join(root, 'public/fonts', font)));
  }
  return files;
}

const after = await bundle(resolve(process.env.CLIENT_ROOT ?? join(import.meta.dirname, '..')));
const before = compare ? await bundle(resolve(process.env.COMPARE_ROOT!)) : null;

async function measure(files: Map<string, Uint8Array>, payload: string, prefix?: string) {
  const server = createServer((req, res) => {
    if (req.url === pagePath) {
      res.setHeader('Content-Type', 'text/html');
      res.end('<!doctype html><link rel="stylesheet" href="/style.css"><canvas id="fx" hidden style="position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none"></canvas><canvas id="game"></canvas><script type="module" src="/scene.js"></script>');
      return;
    }
    const data = req.url === '/clip.json' ? payload : files.get(req.url!);
    if (!data) { res.writeHead(404).end(); return; }
    const type = req.url === '/clip.json' ? 'application/json' : req.url === '/style.css' ? 'text/css' : req.url?.endsWith('.woff2') ? 'font/woff2' : 'text/javascript';
    res.setHeader('Content-Type', type);
    res.end(data);
  });
  const page = await openPage({ profile: 'tinwar-scene-', discardProfile: true, viewport: { width, height }, args: process.env.SOFTWARE ? ['--disable-gpu', '--disable-accelerated-2d-canvas'] : [] });
  try {
    await new Promise<void>((ready, reject) => server.once('error', reject).listen(0, '127.0.0.1', ready));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw Error('No listening port');
    await page.cdp('Page.navigate', { url: `http://127.0.0.1:${addr.port}${pagePath}` });
    const deadline = Date.now() + Math.max(180_000, (frames + warmup) * 1000);
    let result;
    while (!result && !page.exceptions.length && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 300));
      result = await page.js('window.renderResult');
    }
    if (!result || page.exceptions.length) throw Error(page.exceptions.join('\n') || 'Scene timed out');
    if (result.intervals.length !== frames) throw Error('Incomplete run');
    if (prefix && process.env.SHOTS !== '0') {
      const shot = await page.cdp('Page.captureScreenshot', { format: 'png' });
      writeFileSync(prefix + '.png', Buffer.from(shot.data, 'base64'));
    }
    result.browser = (await page.cdp('Browser.getVersion'))?.product;
    return result as { intervals: number[]; preset: string; fx: string; scales: Record<string, number>; layeredFrames: number; renderer?: string };
  } finally {
    page.close();
    server.close();
  }
}

const fmt = ({ avg, low }: ReturnType<typeof frameRates>) => `${avg.toFixed(2)} average | ${low.toFixed(2)} slowest 10%`;
const totals = { before: [] as number[], after: [] as number[] };
function report(label: string, times: typeof totals) {
  const b = frameRates(times.after);
  if (compare) {
    const a = frameRates(times.before);
    console.log(`${label} pooled FPS ${fmt(a)} → ${fmt(b)} | ${(b.avg / a.avg).toFixed(2)}× average, ${(b.low / a.low).toFixed(2)}× low`);
  } else console.log(`${label} pooled FPS ${fmt(b)}`);
}

for (const [index, map] of maps.entries()) {
  const scenario = renderClip(map, seed, width / height, frames + warmup);
  const payload = JSON.stringify({ ...scenario, warmup, quality });
  const times = { before: [] as number[], after: [] as number[] };
  const runs = comparisonRuns(repeats, index, compare);
  for (const { build, run } of runs) {
    const suffix = maps.length === 1 && runs.length === 1 ? '' : `-${map}-${build}${run}`;
    const prefix = process.env.OUT && process.env.OUT + suffix;
    console.log(`${map} ${build} ${run}, seed ${seed}, ${width}×${height}, ${frames} frames`);
    const result = await measure(build === 'before' ? before! : after, payload, prefix);
    if (quality !== 'auto' && result.preset !== quality) throw Error(`Expected ${quality}, got ${result.preset}`);
    if (forceFx && result.fx === 'off') throw Error('The requested post-processing pass was unavailable. Check WebGL and the preset.');
    const rates = frameRates(result.intervals);
    if (prefix) writeFileSync(prefix + '.json', JSON.stringify({ map, build, run, width, height, seed, warmup, quality, forceFx, ...result }));
    times[build].push(...result.intervals);
    totals[build].push(...result.intervals);
    console.log(`${result.preset}, FX ${result.fx}, scales ${JSON.stringify(result.scales)}, layered ${result.layeredFrames} | ${result.renderer ?? 'no GL'}`);
    console.log(`FPS ${fmt(rates)}`);
  }
  if (runs.length > 1) report(map, times);
}
if (maps.length > 1) report(`All ${maps.length} maps`, totals);
