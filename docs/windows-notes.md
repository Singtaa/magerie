# Windows platform notes

## Updates

`WindowsUpdater.cpp` calls Velopack's `UpdateManager` on a worker.
Run `scripts/fetch-vpkc.ps1` to populate `vendor/vpkc/`.
When Velopack is enabled, CMake links the import library
`velopack_libc_win_x64_msvc.dll.lib` and copies `velopack_libc.dll`
beside `Magerie.exe`. Builds without Velopack use `NullUpdater`.

The default Windows feed is `https://dl.magerie.com/paid/windows/`.
The macOS appcast is `https://dl.magerie.com/paid/mac/appcast.xml`.

## Ported kernel catalog

**Kernels ported so far.** HLSL source in `src/platform/windows/D2DRenderer.cpp`, or for an op split out of it in its `D2DRenderer+<Op>.cpp` (`GenerateGradientTexture`: `D2DRenderer+Gradient.cpp`), inline as `kFooHLSL` constants for hash-stable caching.

- `ClearTexture` / `CreateBlankTexture` (`csMain` in `kClearTextureHLSL`)
- `BlendTextures` (`csBlendTextures` in `kBlendTexturesHLSL`)
- `BlendTexturesRegion` (`csBlendTexturesRegion` in `kBlendTexturesHLSL`): shares the source + `applyBlendMode` dispatch with the full-rect variant.
- `BlendTexturesMasked` (`csBlendTexturesMasked` in `kBlendTexturesHLSL`): three-SRV variant, adds MaskTex at t2 and a MaskMode field; clip (0) + alphaLock (1) modes.
- `BlitTexture` (`csBlitTexture` in `kBlitTextureHLSL`)
- `BlitTextureMasked` (`csBlitTextureMasked` in `kBlitTextureHLSL`): shares the source + `applyBlendMode`/`composite` dispatch with the unmasked variant.
- `ApplyColorAdjust` (`csApplyColorAdjust` in `kApplyColorAdjustHLSL`): rgb2hsl/hue2rgb/hsl2rgb helpers; template for the rest of the Apply* single-output filter family.
- `ApplyGradientMap` (`csApplyGradientMap` in `kApplyGradientMapHLSL`): luminance lookup into a piecewise-linear gradient, up to 32 stops in the cbuffer.
- `ApplyTile` (`csApplyTile` in `kApplyTileHLSL`): tile-space lookup, repeat/offset/mirror; output same size as input.
- `ApplyFloodFillRandomGrayscale` (`csApplyFloodFillRandomGrayscale` in `kApplyFloodFillRandomGrayscaleHLSL`).
  - Per-pixel mulberry32 hash of the RAW stored RGB bytes (premul; don't unpremultiply the key), discard-first-sample contract, mapped to gray in [bias - range/2, bias + range/2]; alpha 0 -> transparent black, else opaque gray.
  - CPU fallback shares the exact hash via `Mulberry32Next`.
  - Pinned by a real-GPU contract test in `filter-hlsl-gpu.test.tsx`; the two kernel-parity fixtures `ff-random-grayscale/*` are Mac-recorded and pass byte-exact on Windows, 2026-07-28.
- `ApplyCrop` (`csApplyCrop` in `kApplyCropHLSL`): single-pixel copy from `(SrcX + gid.x, SrcY + gid.y)` into `gid.xy`; output size is the cropped region.
  - Public `ApplyCrop` clamps normalized [0,1] coords and resolves to integer offsets matching `MetalRenderer::ApplyCrop`.
  - The old Windows override was a `return nullptr;` stub with no CPU fallback: the two `node-execution-gpu` crop tests fell through the JS executor's error path. Both pass now.
- `BrushStamp` + `BrushStampBatch` (`csBrushStamp` in `kBrushStampHLSL`): round dab.
  - Canvas bound as UAV (in-place read-write), optional mask SRV at t0, optional grain SRV at t1.
  - Dispatch scoped to the dab bbox: a 32-px dab on a 4 K canvas hits ~1 K threads, not 16 M.
  - Mac parity on hardness falloff, the 3 blend modes (normal / erase / stroke-layer), the 6 watercolor renderingModes (Glaze 0..3 / Blending 4..5), grain paper-texture modulation (canvas-pinned mode 0 / stamp-relative mode 1).
  - Stroke-layer helper `compositeStrokeLayer` and grain sampler `sampleGrainLod` shared with the textured variant via `kBrushHelpersHLSL`.
  - Batch path binds UAV+SRVs once and updates only the cbuffer per dab: D3D11 implicitly serialises UAV writes on the same context (no explicit barrier; the Metal twin uses `memoryBarrierWithScope` for the same job).
- `BrushStampTextured` + `BrushStampTexturedBatch` (`csBrushStampTextured` in `kBrushStampTexturedHLSL`): `BrushStamp`'s shape, but the dab silhouette is rotated-UV-sampled from a shape texture (SRV at t0, .r channel); mask at t1, grain at t2.
  - Hardness is a contrast curve on the sampled shape alpha (matches Mac).
  - Falls back to the round-brush stamp if `shapeTex` isn't SRV-capable; to CPU if mask or grain is supplied but not SRV-capable.
- `BrushClone` (`csBrushClone` in `kBrushCloneHLSL`) + `BrushHeal` (`csBrushHeal` in `kBrushHealHLSL`): the retouch dabs.
  - Canvas UAV (in-place), pre-stroke snapshot SRV at t0; heal adds the low-pass snapshot SRV at t1; selection mask SRV last (t1 clone / t2 heal, .r channel, clips the WRITE side only).
  - Same smoothstep falloff as `BrushStamp`; dispatch scoped to the dab bbox, no readback (fixed the per-dab full-canvas-readback lag of the first CPU cut).
  - Heal is frequency-separation `clamp(sharp - loSrc + loDest)` with `healed.a = sharp.a`.
  - Both work in premul RGBA8 like the Metal twins: byte-exact with Mac on all alpha. The CPU fallback is straight-alpha and matches only opaque pixels, so the GPU path is preferred whenever the canvas is RGBA8/UAV-capable (always, for paint layers).
- `PoissonHeal` (`csPoissonHeal` in `kPoissonHealHLSL`): seamless heal commit. Commit-only.
  - Jacobi ping-pong across two `AllocComputeBitmap` intermediates; iteration 0 reads the snapshot directly as `PrevTex` (no init blit).
  - Snapshot stays bound at t1 for the source laplacian + boundary pin; the final bbox region is `CopySubresourceRegion`'d into the layer.
- `BlurTexture` (`csSeparableBlur` in `kSeparableBlurHLSL`): two compute passes (H then V) through an intermediate `AllocComputeBitmap`; weights `exp(-i*i/(2σ²))`, `kernelRadius = ceil(σ*2.5)`, edge-clamped.
  - Returns a fresh RGBA8 UAV-capable bitmap, so it feeds `BrushHeal`'s SRV without a channel swap.
  - Heal's tone-match depended on it: it was a `return nullptr` stub, which also silently disabled watercolor `wetBlur` on Windows.

All four guard on the source/snapshot being RGBA8 (an SRV on a BGRA8 bitmap reads swapped channels) and otherwise fall back to the CPU readback path (`BrushSmudge`-style, straight-alpha). Behavioral parity locked by `clone-stamp` / `healing-brush` / `poisson-heal` (both platforms) plus the byte-exact brush fixtures (`kernel-parity/brush/clone-*.bin`, `heal-*.bin`, Mac-recorded).

## Checking kernel parity

- Sibling `Generate*`: `GenerateGradientTexture` silently dropped `angle` + double-premul'd (broke the HSV color picker on Windows). `GenerateCheckerboardTexture` clean. `GenerateNoiseTexture`'s CPU fallback is Perlin-only by design (low priority; GPU path correct).

**Fixtures pin kernel math, not compiler FMA policy (2026-07-09).**

- A fixture whose sampling coordinates land EXACTLY on a texel boundary is a knife edge no source-level arithmetic matching holds byte-exact across platforms.
- The scatter `three-instances` fixture had an axis-aligned instance (center 22, scale 1.5) putting a sample row at `sy = -4.5/1.5 = -3.0` exactly. Metal's fast-math contracts the multiply-add into an fma (`4 - 3.0000000894 = 0.99999991` → `floor` picks texel 0); FXC/MSVC round the multiply back to `-3.0` first (`1.0` → texel 1). A sub-ULP seam flipping a whole nearest-neighbour texel (48 bytes along the footprint's top/left edges, background vs 128-alpha rim).
- `* rcp(x)` vs `/ x` in the HLSL made zero difference: the fma contraction is the divergence.
- Fix is in the FIXTURE: fractional, off-grid instance centers (`8.13, 8.07`, …) so no pixel-center back-transform lands on an integer texel coordinate.
- New parity fixtures for kernels that nearest-neighbour-sample a transformed grid: check the boundary arithmetic. Exact ratios between centers/scales and half-integer pixel centers are the trap.

### Symptoms the audit surfaced

- `Expected "error" to be "image"`: the Windows override returned null (param mismatch: count vs length, name vs name, or a contract-violating guard).
- `GPU readback not available`: the override returned a non-null but bogus texture (wrong dimensions/format): usable-but-wrong, so the test couldn't read pixels.
- Pixel mismatches with off-by-1 / saturated / shifted outputs: semantic drift (additive-vs-multiplicative identity, or premul bytes treated as straight).

## Bring-up lessons

Pattern-level lessons from the first session building + running on Windows hardware; specific gotchas below.

**First build on a new platform is a bug-find pass, not a stubs-only pass.**

- Code compiled on Mac but never run on Windows hides bugs the macOS toolchain doesn't catch: header differences (`M_PI`, `<shellapi.h>`), method-shadowing (`WindowsFileSystem::ReadFile` shadowing the Win32 `::ReadFile`), const-correctness (`WideToUtf8` called from `const` methods), interface versioning (`IDWriteTextLayout1::SetCharacterSpacing` not on the base).
- "Compile gets you most of the way" is wrong. Read the build log on each new subsystem's first build; expect 3-5 real bugs per new file.

**Cross-platform refactor leftovers don't fail until the other platform runs.**

- The clipboard binding surface in `TestInjectionBindings.cpp` kept `#ifdef __APPLE__` gates around six `Clipboard::` calls after a unification PR: unified interface and both implementations existed, but the JS bindings were never de-gated. Invisible on Mac (gates truthy), silent no-op on Windows.
- Any `#ifdef __APPLE__` or `#ifdef _WIN32` in *cross-platform binding code* (vs inside a platform impl file) is suspect: search for them whenever you touch a platform unification.

**Check for CPU fallbacks when profiling.** A fallback can read a texture into memory, process the pixels and upload the result. Look for `ReadTextureData` and `CopyFromMemory` in `D2DRenderer.cpp`.

**Don't trust a "passing" full suite without the JSON marker.** The runner writes `__TEST_RESULTS_JSON__` at the very end. `test.ps1` reporting "0 passed, 0 failed" with suite exit code 0 = the runner crashed silently mid-suite and the regex parser saw no marker (see "Premature-Exit Failure Pattern" below). Grep the output file for `__TEST_RESULTS_JSON__` on any suspiciously clean run.

## Premature-exit failure pattern

Test mode routes stdout AND stderr (CRT and iostreams) into `magerie_test_output.txt` next to the exe (`WindowsTestLog.cpp`, opened on the `--test` startup path): one file handle `_dup2`'d onto both descriptors, unbuffered, so a crash no longer eats the tail and `fprintf(stderr, ...)` diagnostics land (the old `rdbuf()` swap is only the fallback, and `windows-test-mode-capture.test.tsx` goes red if it's taken).

A full-suite run ending mid-test with no `__TEST_RESULTS_JSON__` marker, suspect:

- A stub returning the wrong type and a JS `!`-non-null-assertion blowing up later (hit with `GetLineInfo` returning empty → UB on `lines[0]`).
- A CPU loop with no yield points keeping the host event loop from ticking: `setTimeout`-based test timeouts (`Promise.race` in the runner) live on `_currentTime`, which advances only during `App::Update`, so tight JS loops "hang" until they yield to the host. The noise CPU fallback's fix: `await new Promise(r => setTimeout(r, 0))` every 64 rows.

## Reverted experiment: synthetic pointer dispatch

- An attempt dispatched a synthetic `PointerEvent::Move` right before `Update` via `GetCursorPos`, to remove the 0–4ms sample-jitter in the pump-then-render pipeline.
- The frame log confirmed jitter gone, but the visible smoothness gap (60Hz vs macOS at 120Hz) was dominated by the baseline 1-frame-interval latency, not the jitter on top.
- Reverted: each fire ran the drag handler twice per frame (`useNodeMoveHandler.ts` accumulates delta, so the final position was right, but `dragLayerBumpRef.current?.()` and the `setPenStrokes` reducer fired twice).
- Reintroducing it for higher-refresh Windows monitors needs a guard on the doubled-dispatch side effects.

## Present pacing history

The rules of Present pacing, with the 2026-06 "54 fps cap" bug and the post-zoom drag lag that changed the pacing model.

**Present pacing: sync interval 0 + the frame-latency waitable, NOT a blocking `Present(1, 0)`.**

- Swap chain: `FLIP_DISCARD` + `FRAME_LATENCY_WAITABLE_OBJECT`, `SetMaximumFrameLatency(1)`, 3 buffers.
- `D2DRenderer::EndFrame` presents with sync interval **0** when the waitable exists (windowed FLIP composites at vblank: interval 0 doesn't tear). The vsync wait happens in the frame loop (`WindowsFrameLoop.cpp`) *on the waitable*, where the message pump stays alive, plus a pumped frame-rate cap there holding each frame to the display refresh so interval 0 doesn't over-render.
- The cap paces to the **DWM compositor's vblank grid** (`DwmGetCompositionTimingInfo` `qpcVBlank` + `qpcRefreshPeriod`, re-anchored each frame; integer-Hz `EnumDisplaySettings` is only the fallback), and each frame stamps the grid **deadline** it proceeded at, never its pace-exit time.
- Both halves load-bearing:
  - Stamping the exit time re-adds the ~1 ms `Sleep(1)` poll overshoot every frame: the 2026-06 "54 fps cap" bug, a duplicated compositor frame ~6x/sec = judder on all motion.
  - Stamping any off-grid time lets snap-to-grid pull the next deadline below `now`, disabling pacing entirely (~9-13 ms free-run).
- Diagnose with `MAGERIE_FRAME_LOG=1`: a one-shot `[pace]` line states period + source.
- Why not `Present(1, 0)`: after one slow frame (e.g. a zoom's React re-render) the vsync wait falls *into* Present: pump dead, input piling up, and max-latency-1 can't get back ahead, so it stays stuck and a dragged node trails the cursor (`present` jumps from tens of µs to ~one vsync with identical draw work). That bug (post-zoom drag lag) is why the model changed.
- Instrument with the `endDraw` / `present` timings in `EndFrame` + the `MAGERIE_FRAME_LOG` breakdown: healthy `present` is tens of µs (the waitable owns the wait); `present` near one refresh interval = pacing fell into the Present-blocks-the-pump state. Trust the numbers.

## Compute-shader prewarm measurements

Why the compute kernels are pre-warmed: the measured lazy-compile costs, and how the prewarm table drifted before the gate existed.

- `D3DCompile` at `D3DCOMPILE_OPTIMIZATION_LEVEL3` costs **2-144 ms per kernel**, and `GetOrCompileComputeShader` used to pay it lazily: first use, main thread, inside whatever interaction first needed the kernel.
- Measured on an RTX 3080: `csGenerateNoise` **144 ms**, `csBlendTexturesRegion` **105 ms**, `csBrushStampTextured` **39 ms**, `csBrushStamp` **31 ms**.
- Creating a Brush node paid two of those in one `setTimeout(0)` callback: a **181 ms** main-thread stall; the second Brush node in the same session cost 31 ms.
- On macOS, `MetalRenderer::CompileComputePipelines` compiles inline Metal source with `newLibraryWithSource` during startup.
- `scripts/check-win-decl-order.mjs` gates both directions on Mac: every literal call site has a prewarm row with the same source expression and entry, and every row matches a call site. The three wet-brush kernels shipped without rows before the gate existed.

## Gradient fade bugs

If a fade fails to blend into the background, check both interpolation and the endpoints in `FillRoundedRectLinearGradient`.

- **Interpolation (premul).** D2D's 2-argument `CreateGradientStopCollection` interpolates in STRAIGHT alpha, so `linear-gradient(#fff, transparent)` (CSS `transparent` = rgba(0,0,0,0)) drags RGB toward black as alpha falls. Symptom: the ramp DIPS BELOW the backdrop mid-way, then climbs back at the end. Fixed with the `...Collection1` overload and `D2D1_COLOR_INTERPOLATION_MODE_PREMULTIPLIED`.
- **Gradient-line geometry.** Endpoints must span the rect as `MetalRenderer`'s `gradientFragmentShader` does: NORMALIZED rect space (`t = dot(uv - 0.5, dir) + 0.5`), so the half-extent scales **per axis**: `cos a * w/2`, `sin a * h/2`. What shipped was a half-DIAGONAL on both axes, overrunning the box on every non-square rect: a vertical fade on a 100x140 plate ran over 172pt instead of 140 and never finished inside the element. Symptom: MONOTONIC ramp stopping short of the end stop (13 levels short of the backdrop here), only when w != h.

Diagnostic separator, before touching either: read a column of pixels down the element. Dips under the backdrop and recovers -> interpolation. Never arrives, and a square box looks fine -> geometry. Both pinned by `js/tests/fantasy-button-ui.test.tsx` ("a fade to `transparent` no longer darkens below the backdrop"), asserting the end value *and* the mid-ramp floor; the end-value assertion is the one the half-diagonal failed.

## Video thread priority

`WinMain` raises the UI thread to `THREAD_PRIORITY_ABOVE_NORMAL`. Keep decode workers at normal priority so they can still run under CPU load.

- `DestroySession` and `SetDescriptor` retire the old session (alive off, audio muted, texture released) into `_retired`; `Tick` joins it only once both its threads have raised their exited flags, so the join is instant.
- See `js/tests/video-session-teardown.test.tsx` for a test that holds a decode thread in a live wait.

## Audio thread priority

`WindowsVideoAudioOut.cpp` registers the output and mix threads with the Windows Multimedia Class Scheduler Service (MMCSS). The output thread uses the Pro Audio task and the mix thread uses Audio. Media Foundation's work queues also use Audio while an output pass is open.

Set `MAGERIE_AUDIO_MMCSS=0` to compare playback at normal priority.

## Windows image codecs

`WindowsClipboard.cpp` and `WindowsJpegEncoder.cpp` both call
`ThreadWicFactory()` in `WicFactory.cpp`. Each thread gets its own WIC
factory. A failed creation can be retried. A process-wide COM smart
pointer could call `Release` after its provider DLL has unloaded.
PNG encoding uses the shared `src/core/renderer/PngEncoder.cpp`.

## Checking for GPU readbacks

Check the whole method when looking for CPU readbacks. A renderer may
have a compute path and a separate fallback. This example lists methods
that read back without a matching compute call.

```js
const fs = require("fs"), dir = "src/platform/windows/"
const lines = fs.readdirSync(dir).filter(n => /^D2DRenderer(\+\w+)?\.cpp$/.test(n))
    .flatMap(n => fs.readFileSync(dir + n, "utf8").split("\n"))
let fn = null, readsBack = false, tries = false
const hits = []
const close = () => { if (fn && fn.startsWith("D2DRenderer::") && readsBack && !tries) hits.push(fn) }
for (const l of lines) {
    const def = l.match(/^[A-Za-z_][\w:<>*&,\s]*?\b((?:\w+::)?\w+)\s*\(/)
    if (def && !/;\s*$/.test(l)) { close(); fn = def[1]; readsBack = tries = false; continue }
    if (/\b(WithReadback|ReadTextureData)\s*\(/.test(l)) readsBack = true
    if (/\b(TryCompute\w*|RunCompute)\s*\(/.test(l)) tries = true
}
close()
console.log(hits.join("\n"))
```

## Mesh AA: why single-sample

The mesh path uses a single-sample offscreen target.

**The symptom.**

- From 2026-05-19 the mesh path drew into an 8x MSAA target. With the stale-frame check on, the steam-showcase poster logged `[STALE-FRAME]` lines on Windows Magerie; two fresh back-to-back draws differed about one time in a hundred.
- Nothing in our input varied: hashed per flush, every batch's vertices, indices and bbox were identical between draws; only the big art batch's resolved output differed (two distinct hashes).

**The raw samples located it** (a compute shader loading the MSAA texture as `Texture2DMS`).

- On a dense scene of 48 overlapping filled and stroked discs (`js/tests/mesh-redraw-determinism.test.tsx`), a few hundred edge pixels' samples differed between draws of identical input; the hardware resolve never differed where samples matched.
- Many of those pixels had all 8 samples equal to the MEAN of the other draw's samples, as if a pixel's samples were sometimes collapsed.

Per variant, on that scene (150 redraws each unless noted):

| Variant | Redraws that differed |
|---|---|
| 8x MSAA, BGRA8 (the old default) | 150 of 150, ~300-600 px, max delta 4-6 |
| 4x MSAA | 150 of 150, ~120-225 px, max 6 |
| 8x, RGBA8 / RGBA16F target | all of 20 / all of 20 (16F: ~10 px, delta 1) |
| 8x, sample-rate shading (`sample` interpolation) | all of 20, max 10-13 |
| 8x, D3D11 debug layer on | all of 20; the layer logged nothing |
| 8x on WARP (software rasterizer) | 0 of 20 |
| Single-sample (hardware) | 0 of 150 |

The NVIDIA global driver profile, read through NVAPI, held one user setting (preferred refresh rate): no AA mode, transparency AA, FXAA or MFAA override. So the command stream is valid and deterministic on the reference rasterizer, and this GPU's MSAA path isn't bit-stable for it.

Single-sample cost vs the old 8x, dense scene at 2560x1600:

- Look: 2% of the disc area's pixels differ, mean 6.5 levels (4x MSAA: 1.4%, mean 4.8; 2x2 supersampling: 2.6%, mean 9.9, visibly softer). A strip of thin lines has 2580 AA pixels against 8x's 2286. The old "MSAA gives a filled silhouette a 5x wider AA gradient" table (16 vs 82 gradient pixels) was measured on 2026-05-19, before the fill fringe was oriented by contour winding (2026-07-06, `icon-fill-fringe.test.tsx`); fills now carry their own 1-device-px ramp.
- GPU time per full-screen mesh flush: 8x 161-166 us, 4x 135 us, single-sample 108 us (measured with an extra copy pass the shipped code doesn't have), 2x2 supersampling 183 us, 3x3 320 us.
- Memory: the 8x target was 2560 x 1600 x 4 B x 8 = ~131 MB of VRAM, now gone.

## Frame-log text bucket example

The measurement showing the `text=` bucket doesn't cover text layout cost.

**`text=` is the last mile, not the text cost.**

- `D2D_TIME(drawText)` wraps `D2DRenderer::DrawText`, which receives an already-built `IDWriteTextLayout` and just calls `DrawTextLayout`.
- Everything `DirectWriteEngine` does per draw (`GetTextFormat`, `CreateTextLayout`, `GetFontMetrics`, `SetLineSpacing`) sits OUTSIDE the bucket, inside `render`/`innerRender`.
- Same caveat for every `prim/frame` entry: they time the D2D call, not the work building its argument.

## Test window size

A click outside the client area has no target. Check the current window size before diagnosing an unexpected `hitTestAt` result.

## CPU fallbacks

Match the renderer contract when porting a kernel. For `ApplyColorAdjust`, contrast and saturation are both neutral at 1. For `ApplyGradientMap`, `stopCount` counts stops. Each stop has four floats for position, red, green and blue. A separate array supplies alpha.

## Scripting the app for a measurement

**Drive the window with `PostMessage` (WM_MOUSEMOVE / WM_*BUTTON* / WM_MOUSEWHEEL), not `SendInput`/`mouse_event`.**

- Injected input blocks indefinitely when the target thread is busy re-executing a graph, and it fights the real cursor.
- The pointer handlers (`WindowsPointer.cpp`) read coordinates straight off `lParam`, so posted coordinates are exactly what the app sees (buttons/moves take CLIENT coords, the wheel takes SCREEN coords).

**Make the driving process per-monitor-DPI-aware first** (`SetProcessDpiAwarenessContext(-4)`).

- A DPI-unaware script is virtualised: `GetWindowRect` and `CopyFromScreen` hand back logical pixels while the app reads `lParam` as PHYSICAL client pixels, so on a 200% display every posted click lands at half the intended spot.
- Silent and misleading: clicks and drags do nothing, while middle-button panning still appears to work (panning doesn't care where on the canvas it starts).

**stderr in the launching PowerShell window:** we call `AttachConsole(ATTACH_PARENT_PROCESS)` at startup; without it the GUI-subsystem .exe has no stdio. No-op when launched from Explorer.

- Explicit redirection wins over the console: streams whose handle is a file/pipe (`Magerie.exe 2>log.txt`, `Start-Process -RedirectStandardError`) are left alone instead of being re-wired to `CONOUT$`, so log-file captures work (they silently came back empty before 2026-06).

## MSL to HLSL cheat sheet

For porting a Metal kernel (`MetalRenderer.mm` → `CompileComputePipelines`) to D3D11 compute:

- `float`, `float2/3/4`: same syntax
- `mix(a, b, t)` → `lerp(a, b, t)`; `fract(x)` → `frac(x)`
- `clamp(x, 0.0, 1.0)` → `saturate(x)` (or keep `clamp`: both work)
- `texture2d<float, access::read>` → `Texture2D<float4>` SRV
- `texture2d<float, access::write>` / `read_write` → `RWTexture2D<float4>` UAV
- `texture.read(gid)` → `tex.Load(int3(gid, 0))` (the `0` is mip)
- `output.write(value, gid)` → `output[gid] = value`
- `kernel void` → `[numthreads(8,8,1)] void`
- `[[thread_position_in_grid]]` → `SV_DispatchThreadID`
- `constant Foo& [[buffer(0)]]` → `cbuffer Foo : register(b0)` with named fields
