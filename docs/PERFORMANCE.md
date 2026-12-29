# Client rendering performance

Use the seeded replay to compare renderers, then check a real match. Use the same browser, graphics settings, viewport and machine. Close other CPU-intensive work first. A headless browser using software rasterization can have very different bottlenecks from a laptop or phone with hardware acceleration.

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

### Earlier spot checks

The comparison below uses `ebc3504` and `58c2d73` in headless Chromium 156 on a four-vCPU Linux host. Chrome reported SwiftShader. Auto selected Low with FX off in both builds. All sampled frames kept the player overlay at 1920 × 1080. The environment ran at 1920 × 1080 before and 960 × 540 after.

| Seed 731 | Average FPS before → after | Gain | Slowest 10% FPS before → after | Gain |
| --- | ---: | ---: | ---: | ---: |
| Plaza | 11.53 → 18.14 | 1.57× | 8.14 → 11.34 | 1.39× |
| Causeway | 12.47 → 16.84 | 1.35× | 5.95 → 11.90 | 2.00× |

Each cell pools two 120-frame runs per build. Plaza ran old, new, new, old. Causeway ran new, old, old, new. The host varied substantially, especially on Causeway where the two baseline runs averaged 9.46 and 18.28 FPS. The two optimized runs averaged 16.55 and 17.14 FPS. These samples fell short of doubling average FPS and tripling the slowest tenth. Measure again on physical GPUs and the devices of interest before extrapolating.

### Frame budgets in the spot checks

On Plaza the average interval fell from 86.7 to 55.1 ms. Doubling the baseline rate would require 43.4 ms. The slowest tenth still averaged 88.2 ms against a 41.0 ms target. On Causeway those remaining budgets are 40.1 ms average and 56.0 ms for the slowest tenth, compared with measured intervals of 59.4 and 84.1 ms.

A separate 3840 × 2160 Causeway run used 100 frames per build and compared `ebc3504` with `d7a6e3b`. Average FPS rose from 3.64 to 6.97 (1.92×). The slowest tenth rose from 2.25 to 4.96 FPS (2.21×). Both absolute rates are too slow for comfortable play. This single pair is a stress test on the software renderer.

In follow-up trials, giving the browser compositor a separate scenery canvas at 1440p produced 11.39 FPS, within the 10.98 to 12.22 FPS range of the two regular runs. Reducing 4K backgrounds further to 1.2 million pixels produced 6.25 FPS. A repeat of the untouched baseline immediately afterwards reached 6.41 FPS, illustrating how much the host varied. Neither experiment demonstrated a clear benefit, so both were dropped.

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
- The WebGL renderer skips fully blocked rays and pixels outside light cones. It shares occlusion, fog and puddle calculations at the light buffer resolution and avoids inactive shaft passes. Lighting and bloom scale with the scenery while the final composite stays at display resolution.
- Static minimap ink, long walls and settled bodies reuse cached images. Wall and body caches have pixel budgets. Offscreen horde actors continue to animate without submitting their artwork. Siege construction repairs only the affected ground and shadow region.
- Ground and water workers bake expensive artwork away from the page where supported. A sliced fallback handles unavailable workers and failed transfers. Late bitmaps are closed on cancellation.
- The experiments followed [MDN's Canvas optimization guidance](https://developer.mozilla.org/en-US/docs/Web/API/Canvas_API/Tutorial/Optimizing_canvas) on opaque surfaces, layered drawing and pre-rendering, and [WebGL best practices](https://developer.mozilla.org/en-US/docs/Web/API/WebGL_API/WebGL_best_practices) on smaller buffers and avoiding synchronous readback. A trial WebAssembly SIMD composite needed pixel readback and upload. It took longer than the browser's own Canvas blend operations, so the game keeps those operations on the canvas.
