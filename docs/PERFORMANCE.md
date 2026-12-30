# Client rendering performance

Use the seeded replay to compare renderers, then check a real match. Use the same browser, graphics settings, viewport and machine. Close other CPU-intensive work first. A headless browser using software rasterization can have very different bottlenecks from a laptop or phone with hardware acceleration.

## 4K stress test on ten maps

This later comparison used `ebc3504` and `0457b42` on a four-vCPU Linux host. Chromium 156 used SwiftShader and Auto chose Low with FX off. Each map had one 100-frame run per build after 48 warm-up frames, alternating the starting build by map. The player surface stayed at 3840 × 2160. Scenery went from full size to 1920 × 1080 on every measured frame.

| Map | Average FPS before → after | Gain | Slowest 10% FPS before → after | Gain |
| --- | ---: | ---: | ---: | ---: |
| Causeway | 3.45 → 7.52 | 2.18× | 2.06 → 5.41 | 2.62× |
| Plaza | 3.60 → 8.02 | 2.23× | 2.28 → 5.45 | 2.39× |
| Market | 5.86 → 8.21 | 1.40× | 3.82 → 5.22 | 1.37× |
| Museum | 4.41 → 8.71 | 1.97× | 3.45 → 5.41 | 1.57× |
| Subpen | 4.04 → 9.76 | 2.42× | 3.17 → 7.79 | 2.45× |
| Quarry | 3.07 → 6.27 | 2.04× | 2.01 → 3.53 | 1.76× |
| Old Town | 3.89 → 6.20 | 1.59× | 2.64 → 3.53 | 1.34× |
| Park | 3.35 → 6.57 | 1.96× | 2.69 → 4.23 | 1.57× |
| Railyard | 3.94 → 16.04 | 4.07× | 2.68 → 10.34 | 3.86× |
| Summit | 3.47 → 6.73 | 1.94× | 2.60 → 4.29 | 1.65× |
| **All 10** | 3.80 → 7.81 | 2.06× | 2.45 → 4.45 | 1.82× |

Pooled FPS rose 2.06× on average and 1.82× for the slowest tenth. All ten maps improved on both measures. Five doubled average FPS. Only Railyard met both targets in this sample. Each map has only one pair, so run-to-run variation can strongly affect the gains. The 1080p sweep also covered Embassy, Airbase, Wasteland, Range and Outpost. These software-rendered rates do not predict hardware GPU performance.

## Follow-up checks at 1080p

- A second comparison against the original build used `26a70ca` on Causeway, Quarry, Park, Airbase, Wasteland and Range. Average FPS went from 10.56 to 18.02 (1.71×), and the slowest tenth from 4.20 to 8.96 (2.13×).
- A separate test isolated the change in `dd82927` that lets the browser composite the scenery and player canvases. Causeway, Market, Park and Quarry kept half-size scenery in both builds. Average FPS went from 16.29 to 20.01 (1.23×), and the slowest tenth from 8.40 to 11.71 (1.39×).
- Both checks used two 120-frame samples per build per map. They covered different maps and revisions, so the multipliers cannot be combined. The all-map 1080p table below records the earlier pass.
- In a separate 64-frame Quarry trace at `0457b42`, Chromium spent roughly 54 ms per frame committing layers and 27 ms running animation callbacks. Measuring only the JavaScript draw call would miss most of the frame cost.

## All playable maps at 1080p

This run compares the original renderer at `ebc3504` with the first round of optimizations at `e35dd47`. Headless Chromium 156 reported SwiftShader on a four-vCPU Linux host. Auto picked Low with FX off. Each build drew 3,600 measured frames, split into two 120-frame samples per map with 48 warm-up frames per trial. Each pair used the same seed (731), camera and actions, then reversed browser launch order for the second pair.

| Map | Average FPS before → after | Gain | Slowest 10% FPS before → after | Gain |
| --- | ---: | ---: | ---: | ---: |
| Causeway | 12.30 → 14.34 | 1.17× | 7.54 → 7.06 | 0.94× |
| Plaza | 14.44 → 23.53 | 1.63× | 8.52 → 13.21 | 1.55× |
| Market | 15.48 → 24.04 | 1.55× | 10.14 → 12.52 | 1.23× |
| Museum | 14.47 → 16.42 | 1.13× | 7.70 → 10.51 | 1.36× |
| Subpen | 10.65 → 19.78 | 1.86× | 6.49 → 13.98 | 2.15× |
| Quarry | 9.57 → 10.86 | 1.13× | 5.18 → 4.75 | 0.92× |
| Old Town | 12.13 → 18.90 | 1.56× | 7.78 → 12.10 | 1.55× |
| Park | 11.30 → 12.16 | 1.08× | 6.32 → 6.05 | 0.96× |
| Railyard | 13.47 → 18.30 | 1.36× | 8.09 → 11.52 | 1.42× |
| Summit | 17.02 → 19.18 | 1.13× | 10.74 → 13.20 | 1.23× |
| Embassy | 13.22 → 24.49 | 1.85× | 7.70 → 15.81 | 2.05× |
| Airbase | 7.69 → 12.71 | 1.65× | 3.03 → 5.09 | 1.68× |
| Wasteland | 8.32 → 10.13 | 1.22× | 3.27 → 4.11 | 1.26× |
| **TDM only** | 11.69 → 15.90 | 1.36× | 5.46 → 6.97 | 1.28× |
| Range | 48.65 → 47.84 | 0.98× | 23.97 → 28.19 | 1.18× |
| Outpost | 15.29 → 28.18 | 1.84× | 10.74 → 17.13 | 1.59× |
| **All 15** | 12.52 → 17.16 | 1.37× | 5.74 → 7.31 | 1.27× |

The first 13 rows are TDM. Range uses target practice and Outpost uses Zombies. The overall rows pool raw intervals. Average FPS rose on 14 of the 15 maps. The slowest tenth improved on 12, with declines on Quarry, Park and Causeway. None met both targets here. The trial-to-trial variation was large. For example, Park averaged 9.06 and 15.03 FPS in the two original runs.

Scenery ran at full resolution before. Auto reduced it to half the display width and height on the TDM maps except one Market run at 62.5%. Outpost varied between 50% and 80%. Range stayed at full resolution. The player layer was 1920 × 1080 throughout. These rates cover the world replay on a software renderer. Measure the full game on the physical devices of interest before extrapolating.

For a hardware investigation, start with a Chrome Performance trace of a live fight and compare the main thread, raster workers and GPU track on the slowest frames. Check whether texture uploads and the final full-resolution composite dominate before moving more drawing to WebGPU. If uploads dominate, an atlas of persistent sprites drawn in batches on the GPU can avoid re-uploading a whole screen of unchanged artwork. If the simulation dominates, time it separately with `scripts/bench-tick.ts`. The renderer replay cannot measure a server optimization.

## Reproduce a comparison

This example runs from the current checkout with Node 24. Point `CHROME` to Chrome or Chromium.

```sh
export CHROME=/path/to/chrome
npm ci
npm run build
git worktree add --detach ../tinwar-before ebc3504
(cd ../tinwar-before && npm ci && npm run build)
COMPARE_ROOT=../tinwar-before OUT=/tmp/tinwar node scripts/bench-render.ts all 120 1920 1080
REPEATS=1 COMPARE_ROOT=../tinwar-before OUT=/tmp/tinwar-4k node scripts/bench-render.ts causeway,plaza,oldtown,quarry,market,museum,subpen,park,railyard,summit 100 3840 2160
```

- Choose `rotation` for the 13 TDM maps, `all` for all 15 playable maps, or a comma-separated list such as `quarry,park,plaza`. A single map works too. The development fixture `geo-test` is available by name. With no arguments the script runs a 180-frame Causeway sample.
- Each TDM map uses an 18-bot fight. Range uses a pistol against the target stands. Outpost uses the first night of a four-bot siege and follows one squadmate with a view of the horde. Node generates each clip once and sends the same serialized snapshots to both builds. The default seed is 731. Set `SEED` to try another fight.
- `CLIENT_ROOT` selects the renderer and built workers, defaulting to the current project. `COMPARE_ROOT` adds the baseline. Each trial gets a fresh browser profile with Auto graphics and device pixel ratio 1. `SOFTWARE=1` explicitly disables GPU acceleration in the browser.
- Set `QUALITY=low` to compare both builds at full resolution with the same preset. Use `QUALITY=high FORCE_FX=1` for an explicit shader test. The latter uses the game's `?fx` override and fails if the post pass is off. On software GL, start with a small viewport. Both checkouts serve their own stylesheet and fonts. The JSON records the requested preset, effective preset, FX mode, scale counts and number of frames that used the browser to composite scenery.
- With a comparison the harness runs each build twice, reversing the order on the second pair and alternating the starting build by map. With a single checkout it runs once. Override either count with `REPEATS`.
- Each animation callback advances one simulation tick. After 48 warm-up frames the script measures the next 120 callback intervals in this example. `OUT` is a file prefix for the raw intervals, synchronous drawing times and a screenshot taken after timing. Use `SHOTS=0` to skip screenshots. Check each trial's scenery scale, preset and FX mode alongside FPS. Display refresh can cap both builds.
- Average FPS is 1000 divided by mean frame time. For **slowest 10% FPS**, sort intervals longest first, keep the first `ceil(N / 10)` and apply the same calculation. A 200 ms hitch counts in full. The map and overall summaries pool raw intervals before calculating both rates. Maps with longer frames contribute more elapsed time.
- The clip exercises the browser world renderer. It excludes networking, server timing, live prediction, the HUD and user input. Background workers can finish at different points in the clip. Use the live check below for the whole game.

## Live play

Follow [Verify](VERIFY.md) to launch an isolated server. For a specific map set `SKIRMISH_MAP=causeway` when launching. During the run use

```sh
node .claude/skills/verify/scripts/frametime.ts "$RUN" 20 1920 1080
PROFILE=/tmp/tinwar.cpuprofile DPR=3 node .claude/skills/verify/scripts/frametime.ts "$RUN" 15 852 393
```

This counts real animation intervals with the HUD and network active. The separate CPU time only covers the synchronous frame callback. Compare maps, visible player counts and graphics settings before attributing a difference to a code change. CPU profiling itself adds overhead.

## What changed

- In Auto, sustained slow frames reduce the width and height of the environment to 80%, 62.5% or 50%, subject to a 450,000 pixel floor. Screens of 600,000 pixels or fewer stay at full resolution. The controller ignores isolated stalls, resets after visibility changes and tries to recover after sustained headroom. Choosing a fixed graphics preset or an explicit resolution cap disables this adjustment.
- Scenery, structures, zombies and their lighting can look softer while Auto scales down. Player characters, bullets, nameplates, the crosshair and HUD keep the selected display resolution. Camera and input coordinates stay in CSS pixels. The full-screen killcam uses the current scenery scale.
- With plain Canvas 2D and reduced scenery, the browser composites the two surfaces. Hit flashes that need a full-screen copy take one temporarily. Light pools, fog and glow use the scenery scale. Polygon contacts and visible groups reuse geometry.
- The WebGL renderer skips fully blocked rays and pixels outside light cones. It shares occlusion, fog and puddle calculations at the light buffer resolution and avoids inactive shaft passes. It reuses mesh storage and sampler assignments and skips bloom when its weight is zero. Lighting and bloom scale with the scenery while the final composite stays at display resolution.
- Static minimap ink, long walls and settled bodies reuse cached images. Wall and body caches have pixel budgets. Offscreen horde actors continue to animate without submitting their artwork. Siege construction repairs only the affected ground and shadow region.
- Ground and water workers bake expensive artwork away from the page where supported. A sliced fallback handles unavailable workers and failed transfers. Late bitmaps are closed on cancellation.
- Visible vehicles take priority in the worker queue. Where supported the worker returns a ready-to-draw bitmap and encodes the cached PNG.
- Public rooms can report their map to the loadout screen via `/api/servers?maps=1`. A worker prepares the chosen floor while the player equips. The client checks the actual map and walls before using it. An immediate join still works before the worker finishes. One live Plaza join at 1280 × 720 spent 205 ms in the first draw with a ready bitmap and 3,414 ms without the hint. This is a startup spot check, separate from warmed FPS.
- The experiments followed [MDN's Canvas optimization guidance](https://developer.mozilla.org/en-US/docs/Web/API/Canvas_API/Tutorial/Optimizing_canvas) on opaque surfaces, layered drawing and pre-rendering, and [WebGL best practices](https://developer.mozilla.org/en-US/docs/Web/API/WebGL_API/WebGL_best_practices) on smaller buffers and avoiding synchronous readback. A trial WebAssembly SIMD composite needed pixel readback and upload. It took longer than the browser's own Canvas blend operations, so the game keeps those operations on the canvas.
