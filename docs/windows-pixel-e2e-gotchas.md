# Windows Pixel-E2E Test Gotchas

Traps for a test that reads composited pixels back on Windows (video preview
sessions, and `readPixel` on tall components).

For preview pixel tests, seek the session, wait for a new composite and read back its texture. Decoding can finish after the seek returns on both platforms.

**1. Preview readback is a two-stage ASYNC pipeline - pump frames while
polling.** The per-session decode thread composites the sought frame into
a frame both D3D devices share (`WinVideoSession::frameShared`;
a CPU buffer, `frameBgra`, on the CPU compositor); a SEPARATE
`App::Update` → `IVideoEngine::Tick()` step copies it into the D2D texture
(one GPU copy, or `CopyFromMemory`). `seek` moves the paused clock instantly but the
FRAME lags a few decode+upload cycles, so a passive `realDelay`/poll can
sample a stale pre-seek frame. Fix in the test: call `advanceFrames(2)`
(→ `magerie.advanceTime` → `App::Update` → video `Tick`) INSIDE the poll
loop, then wait for the readback to stabilize. `ReadTextureData` itself is
a direct synchronous staging-bitmap `Map` (no caching) - the staleness is
due to upload timing. macOS also queues decoding. See `sampleRedLRAt` in
`js/tests/video-timeline-transform-keys.test.tsx`.

Read `getStatus(sid).composeCount` before seeking. Wait for it to advance. Windows counts a frame when `Tick` uploads the pixels. Two identical readbacks alone can both show the blank texture from before the seek.

**A brightness gate is sufficient only when every WRONG frame is dark.** A
stale pre-seek frame is dark, so `if (r + g + b < 60) return false` catches
it. A DEGRADED live-filter or custom-transition frame is not: when a preview
serve misses its 66 ms realtime budget the compositor renders the
clip unfiltered, which is bright by construction, and the gate accepts it
even though it lacks the filter. `LiveRetryClock` allows up to two retries
for a paused preview. Check for the expected filtered pixels. Allow more time with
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
here. `TestConfig::Parse` reports a missing `--test=<path>` on stderr and
exits with status 2. Remove the variable afterwards.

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

**3. `setWindowSize` resizes the real window.** Windows sizes the client
area with `SizeMainWindowClient` and resizes the swap chain on `WM_SIZE`.
macOS uses `setFrame:display:`. AppKit can limit the height to the screen.
Check the actual size before choosing a pixel near the edge.
