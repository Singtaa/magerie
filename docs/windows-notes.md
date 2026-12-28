# Windows Platform: Deep-Dive Notes

The measurements and bug stories behind the rules of the Windows platform code, one section each, plus two references (scripting the app for a measurement, an MSL to HLSL cheat sheet). Read the matching section when the task comes up (cutting a release, porting a kernel, debugging a silent crash), not on every Windows edit.

## Velopack and AAS release gotchas

**The stack (history):** end-to-end auto-update verified 2026-05-23 (M4 of #222).

- Velopack (`vpk pack`): packaging + delta generation.
- **vpkc** (Velopack's C library, `vendor/vpkc/`), linked statically into Magerie.exe: the runtime check/download/apply flow.
- Azure Trusted Signing: code signing. Cloudflare R2 at `dl.magerie.com/windows/` (symmetric with Mac's `dl.magerie.com/mac/`).
- `scripts/release-windows.ps1` orchestrates; `WindowsUpdater.{h,cpp}` wraps `Velopack::UpdateManager` and forwards its sync API into the cross-platform `Idle → Downloading → Ready` state machine on a worker thread.
- Build-gated on `MAGERIE_VELOPACK`; falls back to `NullUpdater` when `vendor/vpkc/` is missing.
- Tracking issues #216 (umbrella) + #222 (signing + M4 verify): both closed. Operator runbook: `RELEASING.md`.

Battle scars from the M1-M4 grind; none obvious from Velopack's docs.

**Velopack's `Update.exe` CLI does NOT have `--check` or `--download` subcommands.**

- Only `apply`, `start`, `patch`, `uninstall` (verify: `%LocalAppData%\Magerie\Update.exe --help`).
- Update discovery, the HTTP fetch of `RELEASES` and delta-package selection all live in vpkc, which the app must link.
- Cost a full M4 cycle: the first WindowsUpdater was built around imagined Squirrel-style CLI flags. `WindowsUpdater` regressing to a `CreateProcessW` shellout for check/download is wrong: use the `Velopack::UpdateManager` API.

**vpkc version must match the `vpk` version exactly.**

- Both ship on the same GitHub release tag: `velopack_libc_1.2.0.zip` pairs with `vpk` 1.2.0. Until 31 Oct 2026 the pin was libc 0.0.1298 (a pre-1.0 tag, June 2025) beside an installed vpk 1.2.0: the mismatch this rule exists to prevent.
- Mismatch risks silent protocol-format breakage (`RELEASES` schema, nupkg layout, etc.): Velopack promises no compatibility across versions.
- `release-windows.ps1` refuses, before the build, when `vendor/vpkc/VERSION.txt` (written by `scripts/fetch-vpkc.ps1`) names another version than `dotnet tool list --global` gives for vpk.
- Upgrading vpk (`dotnet tool update --global vpk`): refresh `vendor/vpkc/` from the matching tag in the same commit. See `vendor/README.md`.

**Only one Rust static library may link into Magerie.exe (#1088).**

- Each Rust static lib carries its own copy of Rust's std, and MSVC refuses the second `rust_eh_personality` (LNK2005). The spreadsheet engine (`src/core/sheet/engine`) is the one static lib; vpkc links through its DLL (`vendor/vpkc/lib/`), which keeps its std (and its `/MT` CRT, the old LNK4098 and `/NODEFAULTLIB:LIBCMT`) to itself. A new Rust dependency goes into the sheet engine's crate or ships as a DLL, never as a second static lib.

**`WindowsUpdater` checks at launch and every hour.**

- Both match Sparkle on the Mac. "Check for Updates" in About Magerie (`magerie.updater.checkForUpdates()`) checks at once.
- The launch check is posted to the main queue, never run from the constructor: WinMain builds the updater before `InstallPlatformServices`, so the sign-in reads as signed out there and the paid feed answers 403. 0.1.35 had that bug (never shipped on Windows): only a manual check could find an update.
- Steam builds (`MAGERIE_STEAM_BUILD`) compile the updater out (NullUpdater) and must not render that button.

**Output naming: `vpk pack` produces `<packId>-<channel>-Setup.exe` (intermediate); the release script renames it `Magerie-<version>-Setup.exe`.**

- Channel defaults to `win`, so vpk's output is `Magerie-win-Setup.exe`. The rename mirrors Mac's `Magerie-<version>.dmg`: a unique URL per release (no edge-cache staleness, old installers stay archived).
- Final URL: `dl.magerie.com/windows/Magerie-<version>-Setup.exe`.
- Auto-update never sees the Setup.exe name: it reads versioned `*.nupkg` paths out of `RELEASES`. The rename is purely user-facing URL hygiene.

**Use `--azureTrustedSignFile <metadata.json>`, not legacy `signtool /dlib`.** Velopack has first-class AAS support: no `Azure.CodeSigning.Dlib.dll` install, no metadata-via-dmdf gymnastics. metadata.json carries the Endpoint + CodeSigningAccountName + CertificateProfileName; auth comes from the standard Azure SDK env vars (`AZURE_TENANT_ID` / `AZURE_CLIENT_ID` / `AZURE_CLIENT_SECRET`).

**Azure RBAC: grant the role to the service principal, NOT the user account that created the SP.** A 30-minute trap.

- `AZURE_CLIENT_ID` + `AZURE_CLIENT_SECRET` authenticate as the App Registration's SP, a separate identity; roles on your user are invisible to it.
- Symptom: 403 Forbidden, empty response body.
- Fix: Trusted Signing account → IAM → Add role assignment → Members tab → search the *App Registration name*, not your email. Role: "Trusted Signing Certificate Profile Signer" (legacy alias "Artifact Signing Certificate Profile Signer" in some tenants: same role, same permissions).

**Role propagation takes 5-15 minutes.** Fresh assignments don't reach the data plane at once; signs in that window 403 even when all else is right. Wait, retry.

**Certificate profile must be `Active`.** Trusted Signing profiles have their own identity-validation lifecycle, separate from the account. `Submitted` / `InReview` / `Pending` profiles reject signs with 403. Public Trust profiles can take 1-3 business days for first-time validation.

**The 3-day cert window on signed artifacts is normal.** Trusted Signing mints a fresh cert per sign (validity ~72h); the embedded RFC 3161 Authenticode timestamp pins the signature to the sign moment, and Windows trusts the binary as long as the timestamp authority's cert is valid (years). **Don't ship un-timestamped builds**: they break after 3 days.

**`bash` on Windows: Git Bash, not WSL stubs.** Default PATH puts WSL's `bash.exe` first; without a working WSL distro it fails with `execvpe(/bin/bash) failed: No such file or directory`. The release script resolves Git Bash explicitly (`C:\Program Files\Git\bin\bash.exe`) before PATH.

**`-SkipBuild` also skips the version bump.** Otherwise CMakeLists records the new version while the un-rebuilt binary carries the old compiled-in `MAGERIE_VERSION`: installer label and running app disagree. Never `-SkipBuild` a real release.

**SmartScreen testing belongs in Windows Sandbox, not the dev machine.** Local files have no Mark-of-the-Web alternate data stream, so SmartScreen's downloaded-file check never fires: a misleadingly frictionless install. Drag-and-drop into a Sandbox window preserves MOTW. Full Sandbox playbook: `RELEASING.md`.

## Ported kernel catalog (#162)

**Kernels ported so far.** HLSL source in `src/platform/windows/D2DRenderer.cpp`, or for an op split out of it (#190) in its `D2DRenderer+<Op>.cpp` (`GenerateGradientTexture`: `D2DRenderer+Gradient.cpp`), inline as `kFooHLSL` constants for hash-stable caching.

- `ClearTexture` / `CreateBlankTexture` (`csMain` in `kClearTextureHLSL`)
- `BlendTextures` (`csBlendTextures` in `kBlendTexturesHLSL`)
- `BlendTexturesRegion` (`csBlendTexturesRegion` in `kBlendTexturesHLSL`): shares the source + `applyBlendMode` dispatch with the full-rect variant.
- `BlendTexturesMasked` (`csBlendTexturesMasked` in `kBlendTexturesHLSL`): three-SRV variant, adds MaskTex at t2 and a MaskMode field; clip (0) + alphaLock (1) modes.
- `BlitTexture` (`csBlitTexture` in `kBlitTextureHLSL`)
- `BlitTextureMasked` (`csBlitTextureMasked` in `kBlitTextureHLSL`): shares the source + `applyBlendMode`/`composite` dispatch with the unmasked variant.
- `ApplyColorAdjust` (`csApplyColorAdjust` in `kApplyColorAdjustHLSL`): rgb2hsl/hue2rgb/hsl2rgb helpers; template for the rest of the Apply* single-output filter family.
- `ApplyGradientMap` (`csApplyGradientMap` in `kApplyGradientMapHLSL`): luminance lookup into a piecewise-linear gradient, up to 32 stops in the cbuffer.
- `ApplyTile` (`csApplyTile` in `kApplyTileHLSL`): tile-space lookup, repeat/offset/mirror; output same size as input.
- `ApplyFloodFillRandomGrayscale` (`csApplyFloodFillRandomGrayscale` in `kApplyFloodFillRandomGrayscaleHLSL`, #443): the one op the #162 campaigns missed, previously a nullptr stub.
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
- `BrushClone` (`csBrushClone` in `kBrushCloneHLSL`) + `BrushHeal` (`csBrushHeal` in `kBrushHealHLSL`): the retouch dabs (#334).
  - Canvas UAV (in-place), pre-stroke snapshot SRV at t0; heal adds the low-pass snapshot SRV at t1; selection mask SRV last (t1 clone / t2 heal, .r channel, clips the WRITE side only).
  - Same smoothstep falloff as `BrushStamp`; dispatch scoped to the dab bbox, no readback (fixed the per-dab full-canvas-readback lag of the first CPU cut).
  - Heal is frequency-separation `clamp(sharp - loSrc + loDest)` with `healed.a = sharp.a`.
  - Both work in premul RGBA8 like the Metal twins: byte-exact with Mac on all alpha. The CPU fallback is straight-alpha and matches only opaque pixels, so the GPU path is preferred whenever the canvas is RGBA8/UAV-capable (always, for paint layers).
- `PoissonHeal` (`csPoissonHeal` in `kPoissonHealHLSL`, #340): seamless heal commit. Commit-only.
  - Jacobi ping-pong across two `AllocComputeBitmap` intermediates; iteration 0 reads the snapshot directly as `PrevTex` (no init blit).
  - Snapshot stays bound at t1 for the source laplacian + boundary pin; the final bbox region is `CopySubresourceRegion`'d into the layer.
- `BlurTexture` (`csSeparableBlur` in `kSeparableBlurHLSL`): two compute passes (H then V) through an intermediate `AllocComputeBitmap`; weights `exp(-i*i/(2σ²))`, `kernelRadius = ceil(σ*2.5)`, edge-clamped.
  - Returns a fresh RGBA8 UAV-capable bitmap, so it feeds `BrushHeal`'s SRV without a channel swap.
  - Heal's tone-match depended on it: it was a `return nullptr` stub, which also silently disabled watercolor `wetBlur` on Windows.

All four guard on the source/snapshot being RGBA8 (an SRV on a BGRA8 bitmap reads swapped channels) and otherwise fall back to the CPU readback path (`BrushSmudge`-style, straight-alpha). Behavioral parity locked by `clone-stamp` / `healing-brush` / `poisson-heal` (both platforms) plus the byte-exact `#226` brush fixtures (`kernel-parity/brush/clone-*.bin`, `heal-*.bin`, Mac-recorded).

## Kernel audit history (#219)

**Audit complete: 8 of 10 `Apply*` kernels had latent bugs** (#219 closed 2026-05-26).

- Initial 4: `ApplyColorAdjust` signature, `ApplyGradientMap` signature, `ApplyTile` argument confusion, `ApplyCrop` unimplemented.
- Surfaced during HLSL ports: `ApplySharpen` (no-op), `ApplyBlur` (box-not-Gaussian + radius-clamped), `ApplyTransform` (flip-only), `ApplyWarp` (nearest+truncated+no-neutral), `ApplyThreshold` (premul-as-straight + smoothness dropped), `ApplyLevels` (premul-as-straight), `ApplyInvert` (double-premul), `ApplyHSLAdjust` (double-premul), `ApplyColorAdjust` (premul-as-straight, *second* bug), `ApplyGradientMap` (premul-as-straight, *second* bug).
- Clean: `ApplyMask`, `ApplyComposite`.
- Sibling `Generate*`: `GenerateGradientTexture` silently dropped `angle` + double-premul'd (broke the HSV color picker on Windows). `GenerateCheckerboardTexture` clean. `GenerateNoiseTexture`'s CPU fallback is Perlin-only by design (low priority; GPU path correct).

**Fixtures pin kernel math, not compiler FMA policy (#432, 2026-07-09).**

- A `#226` fixture whose sampling coordinates land EXACTLY on a texel boundary is a knife edge no source-level arithmetic matching holds byte-exact across platforms.
- The scatter `three-instances` fixture had an axis-aligned instance (center 22, scale 1.5) putting a sample row at `sy = -4.5/1.5 = -3.0` exactly. Metal's fast-math contracts the multiply-add into an fma (`4 - 3.0000000894 = 0.99999991` → `floor` picks texel 0); FXC/MSVC round the multiply back to `-3.0` first (`1.0` → texel 1). A sub-ULP seam flipping a whole nearest-neighbour texel (48 bytes along the footprint's top/left edges, background vs 128-alpha rim).
- `* rcp(x)` vs `/ x` in the HLSL made zero difference: the fma contraction is the divergence.
- Fix is in the FIXTURE: fractional, off-grid instance centers (`8.13, 8.07`, …) so no pixel-center back-transform lands on an integer texel coordinate.
- New parity fixtures for kernels that nearest-neighbour-sample a transformed grid: check the boundary arithmetic. Exact ratios between centers/scales and half-integer pixel centers are the trap.

### Symptoms the audit surfaced

- `Expected "error" to be "image"`: the Windows override returned null (param mismatch: count vs length, name vs name, or a contract-violating guard).
- `GPU readback not available`: the override returned a non-null but bogus texture (wrong dimensions/format): usable-but-wrong, so the test couldn't read pixels.
- Pixel mismatches with off-by-1 / saturated / shifted outputs: semantic drift (additive-vs-multiplicative identity, or premul bytes treated as straight).

## Bring-up history

Full parity. `#160` bringup closed 2026-05-18; the suite is 100% green on Windows, verified by local `.\test.ps1` runs (there is no CI). Every `IRenderer` op and every `compileAndRunShader` node kernel runs on D3D11 compute, byte-exact against the Mac baselines: the #162 HLSL campaigns are complete (the last gap, `ApplyFloodFillRandomGrayscale`, was ported under #443; its Mac parity baselines are recorded, `b400426f`).

## Bring-up lessons

Pattern-level lessons from the first session building + running on Windows hardware; specific gotchas below.

**First build on a new platform is a bug-find pass, not a stubs-only pass.**

- Code compiled on Mac but never run on Windows hides bugs the macOS toolchain doesn't catch: header differences (`M_PI`, `<shellapi.h>`), method-shadowing (`WindowsFileSystem::ReadFile` shadowing the Win32 `::ReadFile`), const-correctness (`WideToUtf8` called from `const` methods), interface versioning (`IDWriteTextLayout1::SetCharacterSpacing` not on the base).
- "Compile gets you most of the way" is wrong. Read the build log on each new subsystem's first build; expect 3-5 real bugs per new file.

**Cross-platform refactor leftovers don't fail until the other platform runs.**

- The clipboard binding surface in `TestInjectionBindings.cpp` kept `#ifdef __APPLE__` gates around six `Clipboard::` calls after a unification PR: unified interface and both implementations existed, but the JS bindings were never de-gated. Invisible on Mac (gates truthy), silent no-op on Windows.
- Any `#ifdef __APPLE__` or `#ifdef _WIN32` in *cross-platform binding code* (vs inside a platform impl file) is suspect: search for them whenever you touch a platform unification.

**CPU-fallback is a viable interim strategy for missing GPU compute.**

- The `IRenderer` surface has ~30 compute ops Mac runs on Metal compute kernels. While #162 ported HLSL kernels one at a time, each unmigrated op got a ~30-minute CPU port: `ReadTextureData` → walk pixels → upload via `CopyFromMemory` (the `WithReadback` / `ApplyPerPixel` / `AllocBitmap` helpers in `D2DRenderer.cpp` make it uniform).
- Cost ~5× wall clock on the suite, but it unblocked ~150 tests at once and let `run.ps1` open a usable app.
- **As of 2026-07-03 the native-op campaign is COMPLETE: every `Apply*` / `Generate*` op (plus `computeBottleneckMap`, until #1392 made it a portable CPU fill) runs an HLSL compute kernel byte-exact with the Mac baselines.** The CPU fallbacks stay as reference impls + a shader-unavailable safety net.

**Don't trust a "passing" full suite without the JSON marker.** The runner writes `__TEST_RESULTS_JSON__` at the very end. `test.ps1` reporting "0 passed, 0 failed" with suite exit code 0 = the runner crashed silently mid-suite and the regex parser saw no marker (see "Premature-Exit Failure Pattern" below). Grep the output file for `__TEST_RESULTS_JSON__` on any suspiciously clean run.

## Premature-exit failure pattern

Test mode routes stdout AND stderr (CRT and iostreams) into `magerie_test_output.txt` next to the exe (`WindowsTestLog.cpp`, opened on the `--test` startup path): one file handle `_dup2`'d onto both descriptors, unbuffered, so a crash no longer eats the tail and `fprintf(stderr, ...)` diagnostics land (#663; the old `rdbuf()` swap is only the fallback, and `windows-test-mode-capture.test.tsx` goes red if it's taken).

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

## Compute-shader prewarm measurements (#594)

Why the compute kernels are pre-warmed: the measured lazy-compile costs, and how the prewarm table drifted before the gate existed.

- `D3DCompile` at `D3DCOMPILE_OPTIMIZATION_LEVEL3` costs **2-144 ms per kernel**, and `GetOrCompileComputeShader` used to pay it lazily: first use, main thread, inside whatever interaction first needed the kernel.
- Measured on an RTX 3080: `csGenerateNoise` **144 ms**, `csBlendTexturesRegion` **105 ms**, `csBrushStampTextured` **39 ms**, `csBrushStamp` **31 ms**.
- Creating a Brush node paid two of those in one `setTimeout(0)` callback: a **181 ms** main-thread stall; the second Brush node in the same session cost 31 ms.
- Mac has no twin cost (Metal pipelines come from a precompiled `.metallib`): why this only ever read as a Windows problem (#594).
- `scripts/check-win-decl-order.mjs` gates both directions on Mac: every literal call site has a prewarm row with the same source expression and entry, and every row matches a call site. The three wet-brush kernels shipped without rows before the gate existed.

## Gradient fade bugs (#578)

The full write-up of the two gradient bugs behind #578, symptoms and numbers.

`FillRoundedRectLinearGradient` has two independent ways to get a CSS fade wrong, both drawing the same complaint ("the fade never settles on the backdrop"). Fixing one and reading the other as the same bug unfixed stretched #578 across two passes.

- **Interpolation (premul).** D2D's 2-argument `CreateGradientStopCollection` interpolates in STRAIGHT alpha, so `linear-gradient(#fff, transparent)` (CSS `transparent` = rgba(0,0,0,0)) drags RGB toward black as alpha falls. Symptom: the ramp DIPS BELOW the backdrop mid-way, then climbs back at the end. Fixed with the `...Collection1` overload and `D2D1_COLOR_INTERPOLATION_MODE_PREMULTIPLIED`.
- **Gradient-line geometry.** Endpoints must span the rect as `MetalRenderer`'s `gradientFragmentShader` does: NORMALIZED rect space (`t = dot(uv - 0.5, dir) + 0.5`), so the half-extent scales **per axis**: `cos a * w/2`, `sin a * h/2`. What shipped was a half-DIAGONAL on both axes, overrunning the box on every non-square rect: a vertical fade on a 100x140 plate ran over 172pt instead of 140 and never finished inside the element. Symptom: MONOTONIC ramp stopping short of the end stop (13 levels short of the backdrop here), only when w != h.

Diagnostic separator, before touching either: read a column of pixels down the element. Dips under the backdrop and recovers -> interpolation. Never arrives, and a square box looks fine -> geometry. Both pinned by `js/tests/fantasy-button-ui.test.tsx` ("a fade to `transparent` no longer darkens below the backdrop"), asserting the end value *and* the mid-ramp floor; the end-value assertion is the one the half-diagonal failed.

## Thread priority measurements (#681)

The full thread-priority section: #418's lowered-worker fix, the 2026-09-22 load measurements, the rejected promotion schemes, the 99.4 s main-thread join.

**`WinMain` sets the main thread to `THREAD_PRIORITY_ABOVE_NORMAL`; every worker stays at NORMAL.** Never "protect the UI" by lowering a worker to `BELOW_NORMAL` (or `LOWEST` / `IDLE` / background mode).

- That was #418's fix for a post-drop decode burst. Under full CPU load (a compile, a render, another heavy app) Windows then barely runs the lowered thread: video preview never composited, playback at 0 fps, a filmstrip never arrived in 20 s, an audio envelope feeding the Audio Level node took 5.5 s instead of 14 ms.
- Raising the one UI thread is also macOS's default scheduling, and it covers threads a lowered worker never did, such as Media Foundation's own software-decoder workers.

Measured on StudioPC (16 threads, RTX 3080), 2026-09-22: load = 16 busy-loop burners plus a second Magerie; #418's case = a scratch "drop burst" of sessions landing at once; a busy main-thread loop measured its throughput share and worst gap:

| Decode thread / UI thread | Paused seek under load | Playback under load | 4-clip SW-decode burst | 16-clip SW-decode burst | 16-clip HW-decode burst |
|---|---|---|---|---|---|
| BELOW_NORMAL / NORMAL (old) | never composites | 0 fps | 71%, 44 ms | 37%, 88-144 ms | 92%, 6 ms |
| NORMAL / NORMAL | 2.1 s | 28.8 fps | 70%, 56 ms | 31%, 116-212 ms | 95%, 5 ms |
| NORMAL / ABOVE_NORMAL (now) | 2.6-3.7 s | 28.8 fps | 81%, 11 ms | 56%, 18-36 ms | 94-99%, 4-5 ms |

Hardware decode (default for large sources) never contended; the burst bites only on the software path (small sources, codecs the GPU can't decode).

**Fallback, if the raised UI thread ever causes trouble:** drop the `SetThreadPriority` in `WinMain`, leave everything at NORMAL (the middle row). Still fixes the starvation; gives back the software-burst margin (worst gap ~56 ms instead of 11 ms at 4 clips). Do NOT fall back to lowering workers, and no "promote while waiting" schemes: promoting only a paused session left playback at 1.3 fps under load; a 250 ms grace promotion sawtoothed to 14.5 fps without helping the burst (#681).

**Corollary: never join a session thread on the main thread.**

- `DestroySession` and `SetDescriptor` retire the old session (alive off, audio muted, texture released) into `_retired`; `Tick` joins it only once both its threads have raised their exited flags, so the join is instant.
- A decode thread can still be slow to notice (a long decode, a live-request wait under a raised `setLivePreviewBudgetMs`), and the join used to hold the UI that long: 99.4 s for one Monitor closing under load.
- Pinned by `js/tests/video-session-teardown.test.tsx`, which parks a decode thread in a live wait that never answers. Only the engine destructor still joins.

## Audio thread MMCSS measurements (#776)

Both video sound threads were at normal priority until #776.

- Measured on StudioPC (16 logical cores, 48 kHz Steam Streaming Speakers), 2026-10-15: a looping 2 s tone for 60 s per run, read through `magerie.video._outputStatsForTests`; `MAGERIE_AUDIO_MMCSS` chose the arm on one build.
- Load ("hog"): 32 node worker threads busy at normal priority.
- Dry wake = the device's queue was empty (a dropout). Short write = couldn't fill the lead because the mix was behind.

| Arm | Dry wakes / min | Short writes / min | Longest output gap | Slowest mix chunk | Mix chunks > 10 ms / min |
|---|---|---|---|---|---|
| quiet, no MMCSS | 0 | 0 | 10.4 ms | - | - |
| quiet, both threads | 0 | 0 | 10.5 ms | - | - |
| hog, no MMCSS (3 runs; mix columns from 2) | 8-137 | 29-669 | 10.1-44.9 ms | 316-360 ms | 1044-1183 |
| hog, output thread only | 187 | 677 | 10.1 ms | - | - |
| hog, both threads (7 runs, 4 with the reader attributes; mix columns from 6) | 0-31 | 0-266 | 10.1-25.5 ms | 320-363 ms | 1029-1128 |
| hog, both threads + MF platform queues (2 runs, diagnostic) | 0 | 0 | 11.1-11.2 ms | 0.9-1.0 ms | 0 |
| hog, both threads + MF queues from the pass's open (6 runs: 3 diagnostic, 3 the fix as built) | 0 | 0 | 10.1 ms | 1.0 ms | 0 |

What it says:

- MMCSS keeps the output thread on its 10 ms period; without it a wake came up to 45 ms late, and a wake that late empties the ~30 ms queue.
- The bigger part is the mix. Whatever the threads' priority, about one 10 ms chunk in six took over 10 ms to mix under the hog, slowest ~350 ms: the mix's reads wait on Media Foundation's own platform work queues, which run at normal priority.
- With those queues registered with MMCSS too (`MFRegisterPlatformWithMMCSS`, a diagnostic build) no chunk took over 1 ms and nothing ran dry. Opening the readers with `MF_READWRITE_MMCSS_CLASS` / `MF_READWRITE_MMCSS_CLASS_AUDIO` changed nothing.
- Run-to-run spread under the hog (8 to 137 dry wakes a minute in one arm) is wider than any difference between the thread arms: single runs don't rank them.
- The UI thread didn't starve in any arm (worst JS frame-loop gap 57-123 ms under the hog, the same spread without MMCSS); timer resolution read 1.0 ms in every arm sampled (the app's own `timeBeginPeriod(1)` already holds it).
- `win32-video-output`'s pause-fade case passed 40 of 40 rounds per arm under the hog. Its loop-wrap sweep and resume cases failed under the hog in every run of both arms (a fade that found nothing mixed near the wrap): the mix again.

### When to register the queues

`MFRegisterPlatformWithMMCSS` returns in 30-45 us, but the queues move over some time after.

- Taken when the sound started (the fix's first cut): the first mix chunk after registration took 103-146 ms under the hog in all 7 traced runs; the other chunks stayed under ~1 ms. One earlier untraced run of that arm had a single 5.17 s chunk at about that time (466 dry wakes, a start ~4.7 s silent).
- Same build and load, 3 traced runs per arm, `MAGERIE_AUDIO_MMCSS` choosing (2026-10-15):

| Arm | Dry wakes / min | Slow mix chunks in the run | First slow chunk | Join-head preload |
|---|---|---|---|---|
| threads only, queues at normal | 11-325 | 1011-1056 | 22-240 ms, then ~1000 more | 245-337 ms |
| queues taken at the sound's start | 0 | 1 | 121-146 ms, the first after the registration | 285-406 ms |
| queues taken at the pass's open (plus 3 runs of the fix as built) | 0 | 0 | - | 2.9-3.5 ms |

- Taken at the pass's open (before the mix thread opens the sources): registration lands 15-70 ms after the open, before the preload, which then runs boosted too; a play finds it settled.
- Cost: a paused session holds the registration. A 20 s 1920x1080 export beside a never-played session: 17.94 / 18.01 s with queues at normal vs 18.15 / 18.13 s registered (+1%), worst UI gap 18 vs 19 ms; on the fix as built, 17.96 / 17.95 s against 17.96 / 18.01 s (+0.2%), UI gap 18 ms in both.
- Quiet, the pass-open arm ran 0 dry wakes, slowest chunk 4.0 ms. Beside a playing session (queues held either way) the export took 17.7 s against 17.5 s threads only, 0 dry.
- Worst JS frame-loop gap under the hog: 63-164 ms threads only, 73-201 ms registered at the pass's open. One sound's-start run logged a single 4.9 s gap with clean audio; nothing in its trace explains it.

## Static COM singleton crashes (#455, #492)

The full static-COM section: the WIC-factory exit crash the #455 tests exposed, the COMDAT-fold and PDB traps that hid it, the worker-thread null-caching bug from #492.

**A process-wide COM singleton in a function-local `static ComPtr<T>` (the common lazy-init idiom) crashes at process exit.**

- The `ComPtr`'s atexit destructor calls `Release()` during teardown, but the providing DLL (e.g. `windowscodecs.dll` for `IWICImagingFactory`) can already be unloaded: the vtable read in `Release` faults, a `0xC0000005` in a `dynamic atexit destructor` frame under `execute_onexit_table`/`exit`.
- Latent until teardown/DLL-unload order shifts (the #455 live-filter tests exposed two WIC factories this way).
- Two traps chasing it:
  - Identical destructor thunks **COMDAT-fold** (`/OPT:ICF`), so several singletons symbolize as ONE (the stack lied: both WIC factories showed as the clipboard's).
  - **Incremental PDBs mislabel** the folded frame: a fresh relink (`del Magerie.pdb Magerie.exe` then rebuild) + `dumpbin /SYMBOLS` on the `.obj` confirms which static still emits the destructor.
- Fix: a **leaked raw pointer** (`static T* p = []{ T* x=nullptr; CoCreateInstance(...,&x); return x; }();`): no atexit `Release`; the OS reclaims it at exit. A static singleton outliving its provider DLL must not be released. Canonical: `GetWICFactory` in `WindowsClipboard.cpp` + `WindowsJpegEncoder.cpp`.

**Corollary: a COM singleton called off the main thread must be `thread_local`, and must never cache null.**

- `WindowsJpegEncoder.cpp`'s factory is per-thread (#492 item 2 moved the timelapse PNG encode onto a TaskQueue worker).
- The main thread is an STA and workers have no persistent apartment, so one shared factory would be used cross-apartment.
- Worse: if a session's FIRST encode ran on a worker with no COM initialized, `CoCreateInstance` returns `CO_E_NOTINITIALIZED` and a process-wide `static` caches that null **forever**, silently killing PNG encoding everywhere (brush thumbnails, autosave bake): reads as "PNG export broke", no crash, no log.
- The per-thread getter `CoInitializeEx`'s (MTA, tolerating `RPC_E_CHANGED_MODE` from the already-initialized main STA) and returns null without caching on failure.
- `WindowsClipboard.cpp`'s factory stays process-wide: clipboard ops are UI-thread only.

## GPU-parity claim that went stale (#503)

How the claim "every `IRenderer` op runs on the GPU" went stale, the three ops #503 ported, and the scan that found them. Run the scan before making the claim again. Allowed hits: `ExportTextureToFile`, `CropExtendTexture`, `RotateTexture90`, `ReadTextureData`.

- Our notes said "every `IRenderer` op" from 2026-07-03, but the campaigns they cited only enumerated `Apply*` / `Generate*` / `BrushStamp*`.
- Three ops outside that naming were never in scope and stayed on full-canvas CPU readback for months, invisible behind "every":
  - `BrushSmudge`: 7.0 ms per dab at 1024² (smudge unusable).
  - `ApplySharpen`: 382 ms per execute at 2048², re-run on every Sharpen-node slider drag.
  - `ResizeTexture`: 6.7 ms per stroke commit at 2048², via `updateLayerThumbnail`.
- All three ported under #503 on 2026-07-27, found by that scan: every `D2DRenderer` method calling `WithReadback` / `ReadTextureData` with no `TryCompute*` or `RunCompute` call in the same body, each hit justified. Saved as `_scratch-readback-scan.js` at the repo root, run with `node _scratch-readback-scan.js`; a plain list of method definitions doesn't answer the question (the script tracks which function each line belongs to):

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

The measurements behind the mesh path's single-sample offscreen target (2026-10-09, RTX 3080, driver 32.0.15.9186, the #760 stale-frame follow-up). The rule: do not put MSAA back.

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

## Frame-log text bucket example (#561)

The measurement showing the `text=` bucket doesn't cover text layout cost.

**`text=` is the last mile, not the text cost.**

- `D2D_TIME(drawText)` wraps `D2DRenderer::DrawText`, which receives an already-built `IDWriteTextLayout` and just calls `DrawTextLayout`.
- Everything `DirectWriteEngine` does per draw (`GetTextFormat`, `CreateTextLayout`, `GetFontMetrics`, `SetLineSpacing`) sits OUTSIDE the bucket, inside `render`/`innerRender`.
- #561 W3 cut a 30-node board from ~31 ms to ~15 ms a frame while `text=` moved only ~590 us -> ~420 us: the win was invisible in the bucket named "text".
- Same caveat for every `prim/frame` entry: they time the D2D call, not the work building its argument.

## Test window size history

Why the `--test` window was raised to 1280x800 to match the Mac.

- One suite on two platforms; most boards in it are authored and first verified on the Mac.
- Windows used to hand them 813x635 (800x600 plus the chrome `WM_NCCALCSIZE` promotes into the client area): 467 logical px narrower.
- Failure mode nastier than it sounds: a click aimed past the right edge hits NOTHING. `hitTestAt` returns null there (not the element, not even the root), so the injected pointer does nothing and the assertion fails far from the cause, reading like a product bug.
- Two suites on the signal branch burned time on exactly that (`signal-export-badge` counted one badge toggle where it wanted two; `timeline-drop-ghost-regression` clicked a clip centre at x=846).

## CPU-fallback drift examples

Two CPU fallbacks found drifting from the MSL source while their kernels were ported.

**Audit the CPU fallback while porting.** Several Windows CPU stubs were approximations whose drift the pixel-correctness tests never caught (skipped before the compute path landed). Porting a kernel: diff the CPU fallback against the MSL source and fix any semantic drift in the SAME commit. Examples:

- `ApplyColorAdjust`'s CPU path used `(1.0f + contrast)` / `(1.0f + saturation)`, treating identity as 0, but the IRenderer contract is `contrast: 0..2 (1 = no change)`. Fixed in `819fb164`.
- `ApplyGradientMap`, worse: the signature param was named `gradientLen` and divided by 4 to get stop count, but the IRenderer contract is `(stops, stopCount)`: stopCount is already the number of stops. Every real call returned null. The CPU fallback also parsed `[pos, r, g, b]` stops as `[r, g, b, a]`. Both fixed in `3ffbc70e`.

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
