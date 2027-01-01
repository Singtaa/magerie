# core/video/ - Video Engine (decode, playback sessions, thumbnails)

Platform-abstracted video system behind `IVideoEngine`. Consumes
**composition descriptors** (pure JSON; contract defined in
`js/src/video/types.ts` as `VideoCompositionDesc`) and produces textures:
one-shot thumbnails, or playback sessions that repaint a registered texture
from `Tick()` each frame.

- **Shape file:** `IVideoEngine.h` (+ `VideoTypes.h` for POD results)
- **Test hooks:** `IVideoEngineTestHooks.h` (#819 item 7): what only the test suite asks of an engine, kept off `IVideoEngine`. An engine returns its hooks from `IVideoEngine::TestHooks()`; only the `magerie.video._*ForTests` bindings reach them.
- **Implementations:** `platform/apple/shared/AppleVideoEngine.mm`
  (AVFoundation + VideoToolbox, the reference) and
  `platform/windows/WindowsVideoEngine.cpp` (Media Foundation, full
  `IVideoEngine` parity: every `Capabilities()` flag true, export live).
  JS gates on `magerie.video.isAvailable()` (== `capabilities().playback`).
- **Bindings:** `core/scripting/bindings/VideoBindings.cpp` (`magerie.video.*`)
- **Proxy cache (#1086):** `ProxyCache.h` (keys, lookup, trim, adoption; both engines file their proxies through it)
- **Proxy queue (#1536):** `ProxyQueue.h`, Windows: two proxy jobs run at a time, the rest wait without a thread, and a waiting one can be cancelled. Pinned in `js/tests/video-proxy-queue.test.tsx`
- **Descriptor model (#819):** `Descriptor.h` is a descriptor as written
  (`ReadDescriptor`, `DescriptorRead.cpp`, through the core JSON reader in
  `core/json`) and `LowerDescriptor` (`DescriptorLowering.cpp`) turns it into
  `LoweredComposition.h`, what the compositor draws and the mixer plays. The
  rules are the JS model's, decided on #819 and written in `Descriptor.h`.
  Both engines read every descriptor through the core: `ParseDescriptor` in
  `AppleVideoEngine.mm` adapts the lowered model to AVFoundation composition
  tracks, the one in `WindowsVideoComposition.cpp` to its flat clip lists.
  `js/tests/video-descriptor-parity.test.tsx` pins the core against recorded
  baselines and each engine (`IVideoEngineTestHooks::LowerDescriptorForTests`)
  against the same baselines. Export settings (`{ container, codec, quality,
  bitrateKbps }`) read through `ExportSettings.h` the same way, for both
  engines.
- **PNG sequences (#879):** both engines write a sequence's frames through
  `FrameSequence.h`: each under a temp name beside its destination, put in
  place with `IFileSystem::PublishFile` only when the export finishes. A
  cancel or a failed frame removes the temps alone, so a re-export never
  touches the previous export's frames; a name that cannot be replaced keeps
  the new frame beside it, and the export returns that frame's path.
- **Ownership:** `App` owns one engine (created after `TextureRegistry`,
  destroyed before it); `App::Update()` calls `Tick()` once per frame and
  marks render-dirty when a session texture changed.

Threading: probe/thumbnail work runs on `TaskQueue` workers with main-thread
completions (same pattern as async image decode). Playback decode runs on
framework-internal threads; `Tick()` is the only place session output
textures are touched, always on the main thread.

Invariants:

1. Sessions never call into JS. JS polls `GetStatus()` for transport UI.
2. Session output textures live in the `TextureRegistry` so `<Image>`
   elements can bind them by id like any pipeline texture.
3. Descriptors reference source media by absolute path (+ optional
   `proxyPath`); playback prefers the proxy when present, export never does.

Playback clock override (`magerie.video.setPlaybackClockMs`,
`PlaybackClockOverrideMs` in `IVideoEngine.h`): a host rendering on a virtual
clock (the demo recorder) drives every session from its clock instead of real
time, the same shape as the caret and animation clocks. A session anchors at
play / seek and advances by the clock's elapsed ms at rate 1, stopping or
looping at the end as usual; a flip of the override re-anchors at the current
position, so it never jumps. Apple stands its synchronizer still in this mode
and reads the frame for the clock's time; no sound plays. Windows swaps steady_clock / the DAC for the clock inside `ComputeTime`. Frames
still decode asynchronously, so `GetStatus().clockPending` stays true until
the frame for the current clock (compared as the output-frame index,
`floor(t * fps)`) has landed in the texture. Pinned in
`js/tests/video-playback-clock.test.tsx`.

The frame-read bound (`FrameReadLimit.h`, both platforms, #1091): a sequential
frame read (`ReadFrameUpTo`) answers within `frameread::LimitMs()` (10 s). Past
it the read and the reads queued behind it answer with no frame, a `[video]`
line says why, and the reader answers every later read with no frame at once.
The reader keeps the reason (`FrameReaderFailure`, `magerie.video.frameReaderFailure`),
which a render that stops on it names. Each platform decodes on the reader's
own thread (a serial dispatch queue on the Mac, the decode thread on Windows)
and the TaskQueue worker waits for it with the bound, so a stall never holds
a worker. What a stall costs: the stuck decode is left where it is (nothing
makes `copyNextSampleBuffer` or an MF read return), holding its one thread,
the reader and its decoder session until it comes back, if it ever does. One
thread per stall, rare by nature, kept on purpose. Pinned in
`js/tests/video-frame-read-bound.test.tsx`.

A sequential reader the system fails partway (#1494, Mac) answers with no
sample, as one at the end of its file does. The reader looks at the
AVAssetReader's status to tell them apart: at the end the last frame holds; a
failed one fails for good as at the bound, reason kept, so a render stops and
names it instead of repeating the last frame to the end. It is not made again:
a new reader started partway may not land on the same frames. Windows still
reads a failed `ReadSample` as the end. Pinned in
`js/tests/video-frame-reader-failure.test.tsx`.

A failed session reader (Mac, #1476): `AVAssetReader` can fail in the middle
of a composition (`AVAssetReaderStatusFailed`) and then answers as one that
read its range out does, with no sample. The feed makes the reader again where
it stood, three tries in all with 100 and 400 ms between them, counted afresh
from each frame that lands. Then it stops and says why
(`VideoSessionStatus::frameFailure`), which the node shows over its preview; a
seek, an edit, a play or a pause tries again. A paused session whose frame is
in hand holds instead: only the read ahead failed. `reading` says a frame may
still land. Pinned in `js/tests/video-reader-retry.test.tsx`.

The audio-read bound (`AudioReadLimit.h`, Windows, #1094): each clip of a
playing session reads its sound on a thread of its own, and the mix waits at
most `audioread::LimitMs()` (2 s) for each read. Past it that clip's sound
ends, a `[video]` line says why, the session reports it
(`VideoSessionStatus::soundFailure`), and the clock runs on over the silence.
Engine teardown waits for a retired session's threads with a bound too, and
leaves Media Foundation up for process exit if one outlives it. Pinned in
`js/tests/video-audio-read-bound.test.tsx`.

A track's edit list (`EditListStamps.h`, Windows, #1536): the file says what its
presentation skips (AAC priming, a B-frame film's first two frames) and any
delay before it, and the decoder's first timestamp says what became of that.
Windows 11 takes the skip off, Windows 10 adds it, so there a film's sound and
picture came two skips late (after a delay both take it off). One rule for
both tracks, never by the Windows version; a
stamp that fits nothing changes nothing and is logged once. Pure, pinned in
`js/tests/edit-list-stamps.test.tsx`; every road through the engine is
`js/tests/flash-beep.test.tsx`.

The sound wait (`audioread::kSoundWaitMs`, both platforms, #1099): a play's
clock waits for its sound to start 500 ms at most, then goes without it. On
Windows the clock then holds where it stood until the sound's DAC time passes
it; on the Mac the clock goes as every start goes, one output latency later
(sound the renderer already holds plays then, and a clock gone at once was
pulled back 180 ms to it, #1000), the app's own output starts (without it the
next resume waited 300-700 ms for the device), and the sound is read again at
the running clock, ramping in. The clock never steps back. On the Mac a read
past `LimitMs()` is reported as `soundFailure` while it lasts. Pinned in `js/tests/video-sound-wait-bound.test.tsx`.

Live filters on a paused session (`LiveRetryClock.h`, both platforms): a
preview composite gives a live filter `LivePreviewBudgetMs` (66 ms) of real
time, then draws the unfiltered source and parks the filter on a 0.5 s
composition-time cooldown (#455 hysteresis). A paused session composes only on
a new frame or seek, and that cooldown never expires while the playhead stands
still, so one slow moment used to leave a paused video on the wrong image until
the user nudged it. Now a budget TIMEOUT (not an explicit `""` failure, which
is an answer) is counted per composition. A paused session that saw one clears
its cooldowns and composes the same time again under the PAUSED budget
(`LivePausedBudgetMs`, 1 s: nothing waits on a paused frame), 0.5 s after the
miss and once more 1 s later. If both miss too it gives up and lists the
filter's ref in `LiveFailedRefs`, which keeps it in `GetLiveDegradedRefs`, so
the timeline's "Can't keep up - Freeze?" stays up for that clip. The first
miss keeps the fast 66 ms fallback, so scrubbing stays quick. A seek or play
starts over. Never under the playback clock override (the recorder waits on
`clockPending`). Apple: the compositor counts on a retry signal carried by the
composition's instructions. A retry restarts the session's feed, whose
reader also composes ahead, each frame under the paused budget. A retry or seek bumps the signal's epoch, and a
composite that started before it neither counts its miss nor sets a cooldown
(else the retry skips the filter). Windows: `DecodeLoop` composes inline, so it
counts and recomposes itself. Pinned in
`js/tests/video-live-frame-service.test.tsx`.

An edit with the same descriptor (#1060): a filter fed a video names its
region's nodes, not their params, so a slider drag rebuilds nothing.
`IVideoEngine::RecomposeLive` (`magerie.video.recomposeLive`, called by
usePipeline after a fed filter settles) re-asks each paused live-filtered
session's frame where it stands, as a seek there would. A playing session
asks every frame anyway; the clock override is left alone. Apple:
`OwnedPlayback::RecomposeLive`. Windows uses `WindowsVideoEngine::RecomposeLive`. (#1052)
Pinned in `js/tests/filters-on-video.test.tsx`.

System sleep (#762, app policy on both platforms): `IVideoEngine::OnSystemSleep`
pauses every playing session where it stands, and `OnSystemWake` leaves it
paused (no sound from a laptop the moment its lid opens); the output device is
read afresh at the next play. The platform layer forwards the OS's own
notifications through `App::OnSystemSleep` / `OnSystemWake`: NSWorkspace
willSleep / didWake on macOS (`platform/apple/macos/Window.mm`);
`WM_POWERBROADCAST` on Windows (`WinMain.cpp`). `magerie.video._postSystemSleepForTests` delivers
the real notification, so `js/tests/video-system-sleep.test.tsx` runs the
shipped path.

Playback (Apple, #762): `platform/apple/shared/AppleOwnedPlayback.mm`, the
only Mac path since the AVPlayer one was removed (with it went its #723 / #696
opening-frame, #761, #763 resume, #764 loop-wrap and #747 workarounds; their
pins, `video-fresh-session`, `video-monitor-loop`, `video-loop-wrap-frames`
and golden path step 1b, run against this path). The pins' repeat counts were
sized for the AVPlayer races' rates, so they dropped with it:
`video-fresh-session` opens 15 fresh sessions per loop, not 60, and the
#761 toggle test toggles once each way, not 12 times. They pin what the owned
path does, not a race's rate. Frames: an
`AVAssetReaderVideoCompositionOutput` per loop pass, a few frames ahead of the clock; Tick shows the newest at or
before it. Sound: an `AVAssetReaderAudioMixOutput` (the composition's mix) into
an `AVSampleBufferAudioRenderer` on an `AVSampleBufferRenderSynchronizer`,
whose timebase is the session clock. The clock runs on across loop passes
(pass k covers `[k*D, (k+1)*D)`, samples and frames stamped there), so a wrap
is only more data. At the end of a non-looping pass `Play` stays put. A
pause (or a paused seek) flushes the sound and reads it ahead from where it stands, with a 5 ms ramp in; a play then starts the
clock at a host time one output latency ahead (`StartLeadSec`: Core Audio's
device latency plus the renderer's own pipeline latency, which no API
reports and was measured), so the ramp plays exactly when the clock starts
and nothing is dropped as late. That holds only once the app's own audio IO
runs on the device: until then a start is heard late, by the IO's own start
(a Bluetooth headset: 230 ms warm, 490 ms idle with the start dropped; the
synchronizer allows for the latency, not for that). So a play first runs a
silent output of the session's own on the device (started off the main
thread: on a Bluetooth headset that takes 0.2-0.85 s), the clock standing at
the start until its first IO cycle, up to 2 s; it runs while the session
plays and 10 s after a pause, a stop or a pass's end, so a resume then goes
at once, and then lets the device go (#904). A restart's new reading begins only after
its flush, on the audio queue. When the renderer flushes itself (a device or
format change) the sound ramps in again one output latency ahead of the
running clock. Live-serve
cooldowns are kept per composition (`ShareLiveDegradeState`), since every
reader makes a new compositor. A paused session composes the frame it shows
and the few after it, then nothing: a reader composes ahead through its
whole time range on its own (each frame a live filter request), so a paused
seek opens one only that far, and a pause holds the playing reader where it
stands; a play reads on from there. A restart that leaves the clock where it
is keeps the clock's loop pass (`RestartAt`), or its frames all read as due.
Pinned in `js/tests/video-paused-live-requests.test.tsx`. A reader asks its
compositor from a utility-QoS thread, so the compositor's render block is
raised to default QoS: inherited utility starved under CPU load and the
reader ran dry. `AppleVideoEngine` routes every session call to it. The
measurements against the AVPlayer path it replaced are on #762.

Editing proxies (Phase 2, described for the Apple engine; Windows mirrors it): `CreateProxy(sourcePath, targetHeight,
...)` transcodes a low-res, all-intra H.264 re-encode (height = min(targetHeight,
source height); audio re-encoded to AAC so the preview stays in sync) on its
**own** `std::thread` - never the shared TaskQueue, which a long transcode would
starve. `targetHeight` is clamped to [144, 2160] (invalid falls back to 540).
Progress + completion marshal back to the main thread. Proxies live in the
OS cache folder, never in the document (#1086): the user Caches domain on the
Mac (`Magerie/VideoProxies`; regenerable, so Caches not Application Support),
`%LOCALAPPDATA%\DragonGround\Magerie\VideoProxies` on Windows; both stay out
of backups and sync by default. `ProxyCache.{h,cpp}` owns the rest for both
engines: each proxy is `<key>.mp4` (`<key>.r<n>.mp4` past recipe 1), the key
`<size>-<modified seconds>-<32 hex>` (a SHA-256 over the height and four
sampled MiB of the source), made on the job's thread and
stored in the node's params, so a lookup (`Find`, a few stats) needs no read of
the source and tells one changed in place (size or time moved) from the one
the proxy was made from. A job finding its key's entry already there answers
it without a transcode. Each job writes to a temp (`<key>.mp4.tmp`, Windows
`<key>.mp4.writing.mp4`) and renames on success, so a crash never leaves a
valid-looking entry. `Trim` evicts least-recently-used entries to a cap,
never a key an open document uses; `Adopt` files a proxy an older document
carried inside it. When proxies must be made another way (`ProxyRecipe`: 2 on
Windows, #1536), the recipe is in the file's name and never in the key: beside
its source an older file counts as missing and the node rebuilds it, with
nothing in the document changing; without the source the older file still
plays, and only `Trim`'s cap ever removes it. A video a document holds (the Video node) is played from
the same folder: `ExtractEmbedded` streams its asset out of the `.mage` on a
read-only connection (`BlobStore::ReadAssetChunks`, a chunk row at a time),
hashing as it writes a temp it renames only when the bytes match, as
`e-<sha256>.mp4`; the key is the content, so it never goes stale and `Find`
checks no source. `SetProxyCacheDir` redirects the cache (tests point it at a
temp dir); `ProxyCacheDir()` answers the resolved folder.

Playback fit: `BuildComposition` builds the `AVMutableVideoComposition`
instructions by hand - each clip is aspect-fit and centered into the render size
(so a downscaled proxy fills the frame instead of sitting unscaled in the
top-left) with rotation composed in.

Multi-track compositing (Phase 3A): each video lane of the lowered composition
becomes its own `AVMutableCompositionTrack`, and the sound goes on audio
tracks that mix. The video
composition is built by segmenting the timeline at every distinct clip boundary;
each segment gets one instruction whose layer instructions list the clips active
across it, ordered highest lane first (AVFoundation composites
earlier entries on top), so overlapping tracks composite top-wins. Segments with
no active clip render black, so the instruction list tiles the whole duration.
Clips overlapping WITHIN a single track remain invalid and are skipped with a
warning.

A source's picture can start after its file does (an empty edit: an ffmpeg cut
between two frames). The first picture covers that gap on both platforms
(`InsertPicture` on the Mac, `DecodeAt` on Windows), so an export's first frame
is never black for it (#1514). The export is as long as the file, gap included.

Composition build is shared: `BuildComposition(ParsedComposition)` returns the
`{AVMutableComposition, AVMutableVideoComposition}` pair used by both playback
(an `AVAssetReader` per pass) and export. Proxy preference is decided in ONE
place - `LowerDescriptor(desc, useProxies, ...)` resolves each clip to its
`proxyPath` only when `useProxies` is true (playback) and the proxy file
exists; export passes false so it always reads the ORIGINAL media.

Export (Phase 4, Apple engine; Windows mirrors it on Media Foundation): `ExportComposition(descriptorJson, settingsJson,
outPath, ...)` re-encodes the composition to a self-contained file on its **own**
`std::thread` (same lifetime discipline as the proxy transcode: `_alive` guard,
main-thread progress, per-job cancel atomic in the shared job map, `<outPath>.tmp`
then rename). It reads COMPOSED frames via an `AVAssetReaderVideoCompositionOutput`
driven by the built video composition (so multi-track top-wins, aspect-fit and
per-clip speed all bake in at the descriptor raster) plus mixed audio via an
`AVAssetReaderAudioMixOutput` when the composition has any, and writes with
`AVAssetWriter`. A/V sample pulls are INTERLEAVED (draining one output while the
other sits unread balloons the reader's buffering). Audio is best-effort: a
setup failure logs `[video] export: audio skipped: <why>` and continues
video-only. `settingsJson` = `{container:"mp4"|"mov", codec:"h264"|"hevc",
quality:"low"|"medium"|"high"}`; bitrate = `round(width*height*fps*bpp)` with bpp
0.05 / 0.10 / 0.20. Audio is 48 kHz stereo AAC (#991, YouTube's rate): 320 kbps on the
Mac (the AAC encoder's top rate; asked for more it fails the export), 192 kbps on
Windows (Media Foundation's ceiling). `CancelExport(jobId)` stops it between samples.

Later additions on the same shape: frame readers (`CreateFrameReader` /
`ReadFrameUpTo`), audio peaks (audio tracks, #415),
frame export (`CreateFrameExport` / `AppendFrameExport*` for the
script-to-video bake, #422), and live-frame / live-transition providers
that let JS supply composed textures during export.

Tracking issues: #410 / #411 (engine), #422 (bake).
