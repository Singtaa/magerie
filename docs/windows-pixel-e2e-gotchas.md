# Windows Pixel-E2E Test Gotchas

Traps for a test that reads composited pixels back on Windows (video preview
sessions, and `readPixel` on tall components).

Three traps. The first two hit a test that reads composited **video** pixels back from a
preview session (`magerie.video.createSession` → `seek` →
`getStatus().textureId` → `gpu.readbackTexture`). Both cost a long debug
loop on #448 L1b; the compositor was byte-correct the whole time (proven
by native `fprintf` tracing). Both are Windows-only - the Mac engine
hides them - so a Mac-authored pixel e2e can pass there and fail here. The
third is not video-specific.

**1. Preview readback is a two-stage ASYNC pipeline - pump frames while
polling.** The per-session decode thread composites the sought frame into
a frame both D3D devices share (`WinVideoSession::frameShared`, #1052 b2;
a CPU buffer, `frameBgra`, on the CPU compositor); a SEPARATE
`App::Update` → `IVideoEngine::Tick()` step copies it into the D2D texture
(one GPU copy, or `CopyFromMemory`). `seek` moves the paused clock instantly but the
FRAME lags a few decode+upload cycles, so a passive `realDelay`/poll can
sample a stale pre-seek frame. Fix in the test: call `advanceFrames(2)`
(→ `magerie.advanceTime` → `App::Update` → video `Tick`) INSIDE the poll
loop, then wait for the readback to stabilize. `ReadTextureData` itself is
a direct synchronous staging-bitmap `Map` (no caching) - the staleness is
purely upload timing. Mac's `seek` is synchronous, so this is a no-op
there. Template: `sampleRedLRAt` in
`js/tests/video-timeline-transform-keys.test.tsx`.

The exact form (#646): read `getStatus(sid).composeCount` BEFORE the seek
and wait for it to advance. A paused seek forces exactly one composite, so a
moved counter proves the sampled frame is the one composed for `t`. Both
engines report it (Mac since `26611f45`), and both count where the pixels
land: on Windows that is Tick's upload, not the decode thread's composite.
Until 2026-10-09 Windows counted the composite, so a read between the
composite and the next Tick found the blank texture a session opens with
(a once-under-load BLACK in `video-fresh-session.test.tsx`, which now pins
the count by spinning on the status with no Tick). A settle loop that only compares
consecutive readbacks cannot tell "settled" from "not started": the pre-seek
frame is black, black equals black.

**A brightness gate is sufficient only when every WRONG frame is dark.** A
stale pre-seek frame is dark, so `if (r + g + b < 60) return false` catches
it. A DEGRADED live-filter or custom-transition frame is not: when a preview
serve misses its 66 ms realtime budget (#455) the compositor renders the
clip unfiltered, which is bright by construction, and the gate accepts it
(#680). And a paused session recomposites only on a new frame or seek, so
after one miss nothing retries and a correct predicate waits out its whole
cap (#671). For a graph-served frame: gate on the POSITIVE expected
signature, and hold the preview to the export contract with
`magerie.video.setLivePreviewBudgetMs(5000)` (restore with `null` in a
`finally`). Template: `waitForFrame` in `js/tests/video-live-filter-e2e.test.tsx`,
whose expiry names the stage it stuck at.

**Audit the class, don't grep for it.** `MAGERIE_646_NEVER_COMPOSE=1` makes a
session never upload a composed frame (on Windows it drops the upload, one
stage later than Mac, which holds the real stale window open). Every
preview-pixel test must then go red; one that stays green is reading a frame
that was never decoded. Bake the bundle with `.\test.ps1 -Filter <files>`,
set the variable, then run `Start-Process -FilePath .\build\Release\Magerie.exe
-ArgumentList "--test" -WorkingDirectory .\build\Release -Wait` and read
`build\Release\magerie_test_output.txt`. Stdout redirection captures nothing
here, and a `--test=<path>` that does not exist silently falls back to
`Resources\test-bundle.js`. Remove the variable afterwards; it persists for
the PowerShell session. Measured 2026-09-22: no green preview-pixel test on
either platform.

**2. The H.264 decoder exposes MACROBLOCK-PADDED dimensions - author
fixtures at multiples of 16.** A source authored at 64×36 decodes as
64×**48** on the Windows MF decoder (36 rounds up to 3×16 macroblocks).
The compositor then aspect-FITS the 64×48 source into a 64×36 raster and
letterboxes it to a 48px-wide strip (`x ∈ [8, 56)`), so a "centered"
clip's right-edge sample at x=56 lands on the letterbox edge = background,
not content - reads as a compositor bug but is a fixture artifact. Fix:
make BOTH fixture dims multiples of 16 (64×48) so decoded == authored and
the clip fills the raster edge-to-edge on both engines. AVFoundation
reports clean dimensions, so a Mac fixture at 36 passes there.

**3. `setWindowSize` and the readback surface.** It resizes the real window
on both platforms (`App::ResizeWindow`, #922 M16: `SizeMainWindowClient`
on Windows, `setContentSize:` on the Mac, neither clamped to the screen), so
`readPixel` reaches the whole grown layout; `test-viewport-parity.test.tsx`
pins it.
