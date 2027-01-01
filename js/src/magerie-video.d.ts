// TypeScript declarations for magerie.video — the video engine surface.
//
// Split out of magerie.d.ts per the #315 ratchet's "split per-domain"
// guidance. Merges into MagerieGlobal via module augmentation, so consumers
// keep using the plain `magerie.video.*` global.

import type { BorrowedTexture, OwnedId, OwnedTexture } from "./magerie-handles"

declare module "./magerie" {
  interface MagerieGlobal {
  /** Video engine (probe/thumbnail/playback sessions; src/core/video/).
   *  Consumes VideoCompositionDesc JSON (js/src/video/types.ts). Available
   *  on macOS (AVFoundation) and Windows (Media Foundation, full parity
   *  since #426) — still gate all use on `isAvailable()`. */
  video: {
    /** True when playback is available (== capabilities().playback). */
    isAvailable(): boolean;
    /** Per-capability gating (#411). Gate each feature on its own flag instead
     *  of the single isAvailable() bit: proxy = Optimize badge, export =
     *  composition export, playback = sessions / monitors / drops, filmstrip =
     *  timeline clip-pill thumbnail strips (label-only pills without it). Both
     *  engines report all-true since the Media Foundation port completed
     *  (#426); the flags remain the contract for any engine that lands in
     *  phases. No engine yields all false. */
    capabilities(): { playback: boolean; proxy: boolean; export: boolean; filmstrip: boolean };
    /** Probe container metadata on a worker; callback on the main thread.
     *  null = unreadable (missing file, no video track, ...). */
    probe(
      path: string,
      callback: (info: {
        duration: number;
        fps: number;
        width: number;
        height: number;
        rotation: number;
        hasAudio: boolean;
        codec: string;
      } | null) => void
    ): void;
    /** Decode one frame at timeSec (longest edge scaled to maxDim), upload,
     *  register. null = failure.
     *  @owns releaseTexture */
    thumbnail(
      path: string,
      timeSec: number,
      maxDim: number,
      callback: (result: { textureId: OwnedTexture; width: number; height: number } | null) => void
    ): void;
    /** Live frame service (#419 V3a spike): register THE provider called on
     *  the MAIN thread for every frame of a clip carrying a `liveFilter`
     *  descriptor token. Answer with completeLiveFrame(requestId, outputId).
     *  Contract: the source texture id is ENGINE-owned - do not release it;
     *  the output texture must match the source dimensions and MAY be
     *  released by JS right after completing (the engine retains the
     *  underlying object for the frame). Failure to answer within the
     *  engine's per-frame timeout degrades that frame to the unfiltered
     *  source.
     *  @borrowed the engine: the source, for the frame */
    setLiveFrameProvider(
      callback: (requestId: number, ref: string, sourceTextureId: BorrowedTexture, clipTimeSec: number,
                 frameWidth: number, frameHeight: number) => void
    ): void;
    /** Custom transition graphs (#456): the 2-input twin. Called on the MAIN
     *  thread per frame inside a custom-transition window with both sources
     *  fit-conformed to the frame raster (outgoing, incoming; ENGINE-owned -
     *  do not release), progress in [0,1] across the window, and durationSec
     *  (derive the transition-local clock as progress * durationSec). Answer
     *  with completeLiveFrame; "" / timeout degrades that frame to the
     *  lowered pair = the plain dissolve. Absent on engines that predate the
     *  leg, so feature-detect before registering.
     *  @borrowed the engine: both sources, for the frame */
    setLiveTransitionProvider?(
      callback: (requestId: number, ref: string, srcOutgoingId: BorrowedTexture, srcIncomingId: BorrowedTexture,
                 progress: number, durationSec: number,
                 frameWidth: number, frameHeight: number) => void
    ): void;
    /** Raise, or restore, the real-time budget a PREVIEW composite gives a
     *  live filter / transition graph before it renders the lowered pair
     *  instead (#671). `null` restores the production 66 ms. Export is
     *  untouched: it waits 5 s and never degrades (#455).
     *
     *  For hosts that need the graph's output rather than the machine's
     *  verdict on it - a pixel test asserting a graph-served window is
     *  otherwise asserting how busy this box is, and waits out its whole poll
     *  cap for a frame the compositor has decided not to ask for. Set it, and
     *  restore it in a `finally`, the same shape as `setAnimationClockMs`. */
    setLivePreviewBudgetMs(ms: number | null): boolean;
    /** The budget a PAUSED session's live retry gives a filter after a miss
     *  (core/video/LiveRetryClock.h); null restores the production 1 s. A
     *  test lowers it to reach the give-up path quickly; restore in a
     *  `finally`. */
    setLivePausedBudgetMs(ms: number | null): boolean;
    /** A live filter's graph changed (#1060): every PAUSED session with a live
     *  filter or a custom transition shows its frame again, asking the
     *  provider afresh. A no-op on Windows until #1052 (c). */
    recomposeLive(): void;
    /** Resolve a live frame request. Pass "" as outputTextureId to fail the
     *  request explicitly (the frame degrades to the unfiltered source). */
    completeLiveFrame(requestId: number, outputTextureId: string): void;
    /** TEST ONLY (#768): post one live filter request for `ref` from a
     *  background thread, as a compositor would, with `budgetMs` and an
     *  owner that is alive or already gone. A request nobody waits for must
     *  never reach the provider. */
    _postLiveRequestForTests(ref: string, budgetMs: number, ownerAlive: boolean): boolean;
    /** TEST ONLY (#768): live requests dropped before the provider because
     *  nobody waited for them any more, process-wide. Assert a delta. */
    _liveRequestsDroppedForTests(): number;
    /** TEST ONLY (#768): live requests for `ref` posted and not yet taken
     *  by the main thread. Readable while main is stalled in JS. */
    _liveRequestsQueuedForTests(ref: string): number;
    /** TEST ONLY: the live filter refs whose paused retries gave up
     *  (core/video/LiveRetryClock.h), until a seek, play or teardown clears
     *  them. getLiveDegradedRefs also lists a ref that only missed. */
    _liveFailedRefsForTests(): string[];
    /** Filter-ref tokens (newline-joined enabled refs, as the engine passes
     *  them to the provider) whose most recent live-frame MISS is within the
     *  last 2 seconds. A served frame clears its token. Poll for the
     *  "catching up" chip indicator. */
    getLiveDegradedRefs(): string[];
    /** Open a STATEFUL, FORWARD-ONLY frame reader for baking a whole clip (#440).
     *  Decodes IN ORDER (AVAssetReader), so each source frame decodes exactly once
     *  - unlike `thumbnail`, which random-seeks per call (hours on a long clip).
     *  `maxDim` scales the longest edge (0 = full res). "" = failure / unsupported
     *  / rotated source (caller falls back to `thumbnail`).
     *  @owns closeFrameReader */
    createFrameReader(path: string, maxDim: number): OwnedId;
    /** Advance the reader to the frame SHOWING at timeSec: the last one starting at
     *  or before it (#687's display rule, #766 P2-2; before the first frame starts,
     *  the first frame; the last frame at EOF), register it, and hand back the
     *  texture. timeSec must
     *  not decrease across calls on the same reader. null = failure /
     *  EOF-before-any-frame.
     *  @owns releaseTexture */
    readFrameUpTo(
      readerId: string,
      timeSec: number,
      callback: (result: { textureId: OwnedTexture; width: number; height: number } | null) => void
    ): void;
    /** Close + free a frame reader. */
    closeFrameReader(readerId: string): void;
    /** Why the reader answers null for good, a phrase for the node to show
     *  (#1091: its decoder stopped answering; #1494, Mac: the system failed
     *  it); "" while it serves, or for an unknown or closed reader. */
    frameReaderFailure(readerId: string): string;
    /** Decode `count` frames sampled uniformly across the source duration and
     *  compose them left-to-right into ONE horizontal strip texture (each tile
     *  `tileHeight` px tall, aspect-preserved). `count` may be clamped down to
     *  bound the strip width - read `tileCount` from the result. The
     *  videoFilmstrip cache holds the strip. null = failure or
     *  engine without filmstrip support (label-only pills).
     *  @owns releaseTexture */
    filmstrip(
      path: string,
      count: number,
      tileHeight: number,
      callback: (result: {
        textureId: OwnedTexture;
        width: number;
        height: number;
        tileWidth: number;
        tileCount: number;
      } | null) => void
    ): void;
    /** Decode the file's audio to a normalized peak envelope: `maxBins`
     *  (<= 2048) floats in [0,1], mono max-abs per bin. Async; the callback gets
     *  [] when the file has no audio track, null when the decode failed (never
     *  cached, #901). Answers are cached by (path,size,mtime,bins). */
    audioPeaks(
      path: string,
      maxBins: number,
      callback: (peaks: number[] | null) => void
    ): void;
    /** Decode a WINDOW of the file's audio into a uniformly sampled envelope:
     *  `ceil(durationSec * hz)` floats in [0,1], one per 1/hz slice of
     *  [startSec, startSec + durationSec). `mode` picks max-abs ("peak", what
     *  makes speech read as speech) or "rms". Async; the callback gets [] when
     *  the file has no audio track, null when the decode failed (never cached,
     *  so asking again decodes again, #901). Answers are cached by
     *  (path, size, mtime, window, hz, mode), so a channel costs ONE decode
     *  however many frames consume it. The signal domain's only native surface
     *  - see docs/signal-design.md. */
    audioEnvelope(
      path: string,
      startSec: number,
      durationSec: number,
      hz: number,
      mode: "peak" | "rms",
      callback: (samples: number[] | null) => void
    ): void;
    /** Create a playback session for a descriptor (pass
     *  JSON.stringify(VideoCompositionDesc)). Returns "" on failure. The
     *  session owns its output texture; bind it via getStatus().textureId.
     *  @owns destroySession */
    createSession(descriptorJson: string): OwnedId;
    /** Swap the session's composition (timeline edits). Playback position
     *  and play state carry over (position clamps to the new duration). */
    setDescriptor(sessionId: string, descriptorJson: string): boolean;
    destroySession(sessionId: string): void;
    play(sessionId: string): void;
    pause(sessionId: string): void;
    /** Native auto-loop: rewind + resume at end, sequenced in the engine Tick so
     *  the seek lands before the resumed rate (a JS seek-then-play races and
     *  re-pauses at the end frame). Off by default. #419 V2i */
    setLooping(sessionId: string, loop: boolean): void;
    /** Atomic seek-then-play: the play is issued from the seek's completion, so the
     *  position is set BEFORE the rate goes positive. Use for replay-from-end - a
     *  JS seek()+play() races (coalesced seek vs immediate play) and re-pauses at
     *  the end frame. #419 V2j */
    seekAndPlay(sessionId: string, timeSec: number): void;
    /** Coalesced latest-wins; safe to call on every pointer move. */
    seek(sessionId: string, timeSec: number): void;
    /** Set a session's PLAYBACK output volume (0..1). Playback-only; descriptors
     *  and export are untouched. */
    setSessionVolume(sessionId: string, volume01: number): void;
    /** null = unknown session id.
     *  @borrowed the session: its output texture, until destroySession */
    getStatus(sessionId: string): {
      time: number;
      duration: number;
      playing: boolean;
      width: number;
      height: number;
      textureId: BorrowedTexture;
      /** Debug (#475): frames landed in the session's texture since it opened.
       *  BOTH engines report it; absent only when there is no such session.
       *  Two uses: pinning composites/sec <= composition fps during playback,
       *  and - the reason Mac grew it - letting a pixel test wait for the
       *  composite it asked for instead of reading the blank a session opens
       *  with and believing the black. */
      composeCount?: number;
      /** Playback clock override only (setPlaybackClockMs): true while the
       *  frame for the CURRENT clock has not landed in the texture yet. A
       *  host on the clock waits for false before reading pixels. Always
       *  false with the override off. */
      clockPending?: boolean;
      /** Debug: the volume the OS reports for the session's sound output
       *  stream (1 = full), while one is open. Windows only; absent with no
       *  stream open and on the Mac. Windows test and golden-path runs play
       *  at a -160 dB stream volume (MAGERIE_MUTE_OUTPUT), so nothing is
       *  heard at the device. */
      outputVolume?: number;
      /** Why the session's sound stopped for good: its audio decoder did not
       *  answer within the bound (#1094). Windows only; absent while the
       *  sound plays. */
      soundFailure?: string;
      /** Why the session's picture stopped: its frame reader failed every try
       *  (#1476). Mac only; absent while it reads. A seek, an edit, a play or
       *  a pause tries again. */
      frameFailure?: string;
      /** True while a frame for where the session stands is still being read,
       *  so composeCount or frameFailure can still change while it is paused.
       *  Mac only; absent otherwise. */
      reading?: boolean;
    } | null;
    /** Drive every playback session from this clock (ms) instead of real
     *  time; null restores real time. For a host rendering on a VIRTUAL
     *  clock - the demo recorder - where a playing session would otherwise
     *  run ahead of the shot by however slowly its frames render. A session
     *  anchors at play / seek and advances by the clock's elapsed ms at rate
     *  1, stopping or looping at the end as usual; flipping the override
     *  re-anchors at the current position, so it never jumps. Same shape as
     *  setAnimationClockMs / setCaretClockMs: set it, and restore it in a
     *  `finally`. False on a negative or non-numeric ms. */
    setPlaybackClockMs(ms: number | null): boolean;
    /** True while ANY playback session's frame for the current playback
     *  clock has not landed yet (each session's clockPending). For a host
     *  that drives the clock without knowing which sessions exist - the demo
     *  recorder settles on it before a capture. False with the override off. */
    anyClockPending(): boolean;
    /** Each session whose frame for the current playback clock has not
     *  landed (each one anyClockPending counts): `opening` while its decode
     *  has produced no frame since it last opened a reader (an open, a
     *  descriptor change, a Mac seek: far costlier than a frame), and
     *  `decoded`, the frames its own decode has produced, which grows while
     *  it decodes its way up to the clock (#975). Empty with the override
     *  off. */
    clockPendingSessions(): Array<{ id: string; opening: boolean; decoded: number }>;
    /** Async reads (probe, thumbnail, filmstrip, audioPeaks, audioEnvelope,
     *  readFrameUpTo) issued and not yet delivered, across the whole app. The
     *  demo recorder waits for 0 before a capture so a filmstrip or poster
     *  lands on the same frame on every take (#708). A read whose callback the
     *  engine drops (engine torn down, a cancelled task) stops counting when
     *  the callback is destroyed, so a closed board never leaves it above 0. */
    pendingReads(): number;
    /** Reads pendingReads() has stopped counting (delivered or dropped),
     *  monotonic. A read can land between two looks at pendingReads() that
     *  both read 0; a change here is how a host knows one did (#708). */
    readsDone(): number;
    /** TEST ONLY (#708): count one read whose callback rides a TaskQueue task
     *  cancelled before it runs, and return pendingReads() with it in flight.
     *  It drops back once the queue destroys the task; the callback never
     *  runs. -1 without an app. */
    _cancelledReadForTests(): number;

    // Editing proxies (Phase 2, #410)
    /** Redirect the on-disk proxy cache (tests point this at a temp dir so
     *  they never touch the real user cache). */
    setProxyCacheDir(dir: string): void;
    /** The proxy key of `sourcePath` at `targetHeight` (#1086):
     *  "<size>-<modified seconds>-<32 hex>", the hex a hash of four sampled MiB
     *  of the source and the proxy settings; "" when the source cannot be read.
     *  Reads up to 4 MiB on a worker; `onDone` runs on the main thread, never
     *  inside the call. targetHeight is clamped to [144, 2160] (invalid → 540). */
    proxyKey(sourcePath: string, targetHeight: number, onDone: (key: string) => void): void;
    /** The cached proxy filed under `key`, or "": none, or, with `sourcePath`
     *  readable, stale (its size or modified time differ from the key's) or
     *  made by an older recipe (proxyRecipe). A held video's cached file is a
     *  source too, its time not compared. With the source gone or `sourcePath`
     *  "", no check: whatever the cache has plays. A few stats, safe every render; a hit marks the file used, for trimProxyCache. */
    findProxyByKey(key: string, sourcePath: string): string;
    /** How proxies are made by now on this platform (ProxyCache.h). One made
     *  before, and any proxy a document carries inside it (those are of recipe
     *  1), must not play beside its source: it may come late (#1536). */
    proxyRecipe(): number;
    /** TEST ONLY: another recipe for the process; 0 restores the platform's. */
    _setProxyRecipeForTests(recipe: number): void;
    /** Copy `fromPath`, a proxy a document carried inside it, into the cache
     *  under `key` (a worker; temp + rename) and answer the cache path, or ""
     *  (bad key, unreadable file). An entry already there is kept. It is filed
     *  as recipe 1: past that (proxyRecipe) it plays only without its source. */
    adoptProxy(key: string, fromPath: string, onDone: (cachePath: string) => void): void;
    /** A video the document holds (the Video node), written out of the .mage
     *  at `storePath` for the engine, which plays only paths: a worker reads
     *  asset `assetId` a chunk at a time into the cache as `e-<hash>.mp4`,
     *  checks the bytes against `hash` (SHA-256 hex) and renames it into
     *  place. Answers the cache path on the main thread, or "" (no such
     *  asset, other bytes, a failed write). An entry already there is
     *  answered at once and marked used. Trimmed with the proxies; keep it
     *  with the key `e-<hash>`. Absent in a build without it. */
    extractEmbedded?(storePath: string, assetId: string, hash: string, onDone: (cachePath: string) => void): void;
    /** Remove least-recently-used proxies until the cache holds at most
     *  `capBytes`, never one in `keepKeys` (the open documents' proxies) and
     *  never a file a job is still writing. */
    trimProxyCache(capBytes: number, keepKeys: string[]): { removedFiles: number; removedBytes: number; keptBytes: number };
    /** Transcode a low-res, all-intra editing proxy (height = min(targetHeight,
     *  source height)) on a worker thread, filed in the cache under the source's
     *  key (#1086; an entry already there is answered without a transcode).
     *  `onProgress(fraction)` (0..1) may fire many times; `onDone(proxyPath,
     *  key)` fires exactly once with the finished path and its key, or "" on
     *  failure/cancel. Returns a job id for cancelProxy (0 = failed to start).
     *  The machine stays out of idle sleep until onDone (#941). */
    createProxy(
      sourcePath: string,
      targetHeight: number,
      onProgress: (fraction: number) => void,
      onDone: (proxyPath: string, key?: string) => void
    ): number;
    /** Request cancellation of an in-flight proxy job (no-op for unknown ids).
     *  The job still fires onDone("") when it stops. */
    cancelProxy(jobId: number): void;

    // Composition export (Phase 4, #410)
    /** Export a composition descriptor to a self-contained video file. Unlike
     *  playback, export ALWAYS reads the ORIGINAL media (proxy paths in the
     *  descriptor are ignored) and writes composed frames (multi-track, aspect-
     *  fit, per-clip speed) plus mixed audio when present, at the descriptor
     *  raster. `settingsJson`: { container: "mp4" | "mov" | "gif" | "png-seq",
     *  codec: "h264" | "hevc" | "hevc-alpha", quality: "low" | "medium" |
     *  "high", bitrateKbps?: number }. `onProgress(fraction)` (0..1) may fire
     *  many times; `onDone(outPath, error)` fires exactly once with the written
     *  path (not `outPath` when that could not be replaced: the render is kept
     *  beside it as "<name> (2).<ext>", #872), or "" on failure/cancel; on
     *  failure `error` carries a user-readable failure-class message (#449 leg
     *  3; "" on success and on cancel). Returns a job id for cancelExport (0 =
     *  failed to start). The machine stays out of idle sleep until onDone
     *  (#941). */
    exportComposition(
      descriptorJson: string,
      settingsJson: string,
      outPath: string,
      onProgress: (fraction: number) => void,
      onDone: (outPath: string, error?: string) => void
    ): number;
    /** Request cancellation of an in-flight export job (no-op for unknown ids).
     *  The job still fires onDone("") when it stops. */
    cancelExport(jobId: number): void;

    // Frame-by-frame export (Phase V2, #419)
    /** Open a stateful H.264 writer for `outPath` at `w`x`h`, `fps`. Bake an
     *  image graph by appending already-rendered GPU frames one at a time, then
     *  finishing. Opaque frames (alpha deferred). `w`/`h` are clamped to even.
     *  Returns an opaque exportId, or "" on failure. An open export keeps the
     *  machine out of idle sleep until its finish's onDone or its cancel (#941).
     *  @owns finishFrameExport, or cancelFrameExport */
    createFrameExport(outPath: string, w: number, h: number, fps: number): OwnedId;
    /** Append the pixels of a registered `textureId` as the next `frames`
     *  frames (default 1; PTS from an internal frame counter at fps). One
     *  readback for a held state (#766 P2-2): the engine writes one sample
     *  lasting the run (variable frame rate) or repeats it. Returns false on
     *  failure (unknown export/texture, size mismatch, encode error, frames < 1). */
    appendFrameExport(exportId: string, textureId: string, frames?: number): boolean;
    /** Two-stream alpha split-append (#419 V2q): ONE readback of `sourceTextureId`
     *  -> native un-premultiplied COLOR to `colorExportId` + alpha-as-luma MATTE to
     *  `matteExportId`. No JS pixel loop, no temp textures. False unless BOTH wrote. */
    appendFrameExportSplit(colorExportId: string, matteExportId: string, sourceTextureId: string): boolean;
    /** Finalize on a worker (tmp+rename); `onDone` fires exactly once with the
     *  written path (kept beside an unreplaceable outPath, #872), or "" on failure. */
    finishFrameExport(exportId: string, onDone: (outPath: string) => void): void;
    /** Bytes the writer has put in its temp file so far (#766 P2-13), for a
     *  bake's embed-ceiling stop. 0 for an unknown export. */
    frameExportBytes(exportId: string): number;
    /** Whether the next append goes in without waiting on the writer (#845):
     *  "full" while the encoder is behind (yield and ask again), "failed" for
     *  an unknown export, a dead writer, or one that took no frame for the
     *  stall limit (the export has failed). A bake asks before each frame
     *  through `waitForFrameExportRoom` (app/), so the UI never waits on an
     *  encoder. Engines whose append never waits long always answer "room". */
    frameExportRoom(exportId: string): "room" | "full" | "failed";
    /** Abort + free an open writer without finalizing (no onDone). */
    cancelFrameExport(exportId: string): void;
    /** TEST ONLY (#698): end the writer underneath a still-open export, the way
     *  an encoder failure does mid-bake; the exportId stays live. False where the
     *  engine cannot simulate it. */
    _failFrameExportForTests(exportId: string): boolean;
    /** TEST ONLY (#901): the next `n` container duration scans fail at open
     *  (0 disarms). False where the engine has no such scan (the Mac). */
    _failDurationScansForTests?(n: number): boolean;
    /** TEST ONLY (#845): every frame export's writer waits `delayMs` per write
     *  (> 0), is stuck until released with 0 (< 0, a minute at most), or runs
     *  normally (0). Process-wide. False where the engine cannot simulate it. */
    _stallFrameExportWritersForTests(delayMs: number): boolean;
    /** TEST ONLY (#1043): the next session to open waits `ms` before it opens
     *  its video readers, as a loaded machine makes an open slow; 0 disarms.
     *  False where the engine cannot simulate it. */
    _stallSessionOpenForTests(ms: number): boolean;
    /** TEST ONLY (#1476): the playback sessions' next `n` frame reads fail,
     *  as a reader the system failed does; < 0 every one, 0 disarms. False
     *  where the engine cannot simulate it. */
    _failSessionReadsForTests(n: number): boolean;
    /** TEST ONLY (#1336): playback sessions' sound feeds alive now,
     *  process-wide; -1 where the engine does not count them. */
    _liveAudioFeedsForTests(): number;
    /** TEST ONLY (#1091): every sequential frame read waits `ms` before it
     *  decodes (> 0), is stuck until released with 0 (< 0, a minute at most),
     *  or runs normally (0), the way a stalled decoder is. Process-wide.
     *  False with no video engine. */
    _stallFrameReadsForTests(ms: number): boolean;
    /** TEST ONLY (#1494): once `afterFrames` more frames are decoded, every
     *  sequential frame read fails as one whose reader the system failed; -1
     *  stops that. Process-wide. False where the engine cannot simulate it. */
    _failFrameReadsForTests(afterFrames: number): boolean;
    /** TEST ONLY (#1091): the bound one frame read answers within, in ms;
     *  0 restores the default (10 s). */
    _setFrameReadLimitForTests(ms: number): void;
    /** TEST ONLY (#1091): frame reads that gave up at the bound, since start. */
    _frameReadsTimedOutForTests(): number;
    /** TEST ONLY (#1094): every audio read of a playing session waits `ms`
     *  before it decodes (> 0), is stuck until released with 0 (< 0, a minute
     *  at most), or runs normally (0), the way a stalled decoder is.
     *  Process-wide; the Windows mix and the Mac audio feed (#1099) read
     *  through it. False with no video engine. */
    _stallAudioReadsForTests(ms: number): boolean;
    /** TEST ONLY (#1094): the bound one audio read answers within, in ms;
     *  0 restores the default (2 s). On the Mac a read past it is reported
     *  (soundFailure) while it lasts (#1099). */
    _setAudioReadLimitForTests(ms: number): void;
    /** TEST ONLY (#1094): audio reads that gave up at the bound, since start. */
    _audioReadsTimedOutForTests(): number;
    /** TEST ONLY: audio reads held in the _stallAudioReadsForTests stall now. */
    _audioReadsStalledForTests(): number;
    /** TEST ONLY (#1091): since start, source frames the sequential readers
     *  decoded, and test stalls that ended. */
    _frameReaderDecodeCountsForTests(): { framesDecoded: number; stallsEnded: number };
    /** TEST ONLY (#845): the writer stall limit in ms; 0 restores the default
     *  (10 s). False where the engine has none. */
    _setFrameExportStallLimitForTests(ms: number): boolean;
    /** TEST ONLY (#819): what this engine would composite and mix for the
     *  descriptor, in the shared model of src/core/video/LoweredComposition.h
     *  (lanes dense from 0 at the bottom, silent audio dropped,
     *  transitionIncoming an index into video). `useProxies` as for a session
     *  (true) or an export (false). Null where the engine composes nothing. */
    _lowerDescriptorForTests(json: string, useProxies: boolean): {
      ok: boolean; error: string; width: number; height: number; fps: number; duration: number; previewTransparent: boolean;
      droppedMissingSource: boolean;
      video: Array<{
        lane: number; path: string; mattePath: string; timelineStart: number; duration: number; sourceIn: number; speed: number;
        fit: string; tx: number; ty: number; scale: number; rotation: number; opacity: number; fadeInSec: number; fadeOutSec: number;
        transformKeys: number[][]; liveFilter: string; transitionGraphRef: string; transitionStart: number; transitionDur: number; transitionIncoming: number;
      }>;
      audio: Array<{
        path: string; timelineStart: number; duration: number; sourceIn: number; speed: number; gain: number;
        fadeInSec: number; fadeOutSec: number; volumeRamps: number[][];
      }>;
    } | null;
    /** TEST ONLY (#819): the descriptor as the shared core reads and lowers it
     *  (src/core/video/Descriptor.h), in the same shape as
     *  _lowerDescriptorForTests. Both engines compose from it. */
    _lowerDescriptorCoreForTests(json: string, useProxies: boolean): NonNullable<ReturnType<MagerieGlobal["video"]["_lowerDescriptorForTests"]>>;
    /** TEST ONLY (#683): run the video engine's destructor mid-session, the
     *  way quit does, and put a fresh engine in its place. False when there is
     *  no engine. Sessions, readers and exports of the old engine are gone. */
    _recreateEngineForTests(): boolean;
    /** TEST ONLY (#762): deliver the OS's real sleep (true) / wake (false)
     *  notification to the app through the platform layer (NSWorkspace on
     *  macOS). Every playing session pauses at sleep and stays paused at
     *  wake. False where the platform delivers none (headless). */
    _postSystemSleepForTests(sleep: boolean): boolean;
    /** TEST ONLY (#683): what engine teardowns did about platform decode
     *  workers still in flight (process-wide). null where the engine does not
     *  track its detached workers. */
    _teardownStatsForTests(): {
      teardowns: number;
      lastInFlightAtStart: number;
      shutdownsWhileBusy: number;
      shutdownsSkipped: number;
      lastWaitMs: number;
      /** Playback sessions whose threads outlived the teardown's bound (#1094). */
      sessionsLeft: number;
    } | null;
    /** TEST ONLY: a mix running behind at a pause. While `frames` >= 0, each
     *  sound output that fades out (a pause, a seek, a teardown) finds only
     *  that many frames mixed ahead of what it has written, the rest held
     *  back as when a decode stalls (for 10 ms, or less when the queued audio
     *  would not cover that), and each session's last
     *  fade-out is recorded; -1 turns both off. False where the engine mixes
     *  no sound of its own (macOS: AVSampleBufferAudioRenderer). */
    _holdOutputMixAtFadeForTests(frames: number): boolean;
    /** TEST ONLY: the session's last recorded fade-out: the
     *  frames it wrote, the full fade length, the output rate, the output's
     *  mono samples from 20 ms before the fade through its end, the frames
     *  mixed ahead when the fade began, and the audio queued on the device
     *  then (ms). */
    _lastOutputFadeForTests(sessionId: string): {
      frames: number;
      fadeFrames: number;
      rate: number;
      samples: number[];
      mixedAtFade: number;
      queuedMs: number;
      /** How many fades the session has recorded, this one included: a new
       *  fade moves it even when its samples repeat the last one's (#1039). */
      seq: number;
    } | null;
    /** TEST ONLY (#975): what the session's playback-clock frame waits on,
     *  as numbers the engine names after its own state (the clock's frame,
     *  the one in the texture, the newest decoded, the frames queued between,
     *  the reader's state; the names differ by platform; both report
     *  soundDrives, 1 while the session's sound plays and leads the clock,
     *  #1099; the Mac's ownRuns is 1 while its own output keeps the device
     *  running, #1000). A diagnostic, not a contract. null for an unknown session, and where the engine reports
     *  nothing. */
    _clockDiagForTests(sessionId: string): Record<string, number> | null;
    /** TEST ONLY (#1052): what the session's composites cost, since it
     *  opened or the last call with `reset`: composites (those a GPU
     *  compositor drew in gpuComposites) and their wall ms, the live
     *  filter and transition frames moved through CPU memory (each upload
     *  and each readback; 0 when they stay on the GPU) in liveCpuHops,
     *  the composites the Monitor's texture took (shows), those that
     *  reached it through CPU memory (cpuShows: a readback and an upload)
     *  and the main thread's ms putting them there (showMs), the composites
     *  drawn into the frame the Monitor took last, which wait on the GPU
     *  for its copy out (hotFrames), the composites whose thread waited for
     *  the GPU to finish them to time their lanes (gpuWaits), and per track the frames read from the decoder and the frames taken
     *  off it (a CPU copy or a GPU texture copy; a matte's included in both),
     *  the wall ms in those reads, and the ms compositing that lane (GPU
     *  time on a GPU compositor). null for an unknown session, and where the
     *  engine reports nothing. */
    _laneCostForTests(sessionId: string, reset?: boolean): {
      composites: number;
      gpuComposites: number;
      composeMs: number;
      liveCpuHops: number;
      shows: number;
      cpuShows: number;
      showMs: number;
      hotFrames: number;
      gpuWaits: number;
      lanes: { track: number; reads: number; copies: number; readMs: number; blitMs: number }[];
    } | null;
    /** TEST ONLY (#776): how the session's sound output has kept its device
     *  fed while playing, since the session opened or the last call with
     *  `reset`: the output thread's wakes, the wakes that found the device's
     *  queue empty (a dropout), the wakes more than two device periods after
     *  the one before, the writes the mix could not fill (it was behind),
     *  the longest time between two wakes and the least audio queued at one
     *  (-1: none yet), the device period, the mix's slowest 10 ms chunk and
     *  the chunks that took longer than that to mix, whether the output and
     *  the mix thread run at MMCSS priority, and whether the platform's media
     *  work queues do now (process-wide: while any session's sound output
     *  is open, paused or playing).
     *  null for an unknown session, and where the engine has no output
     *  thread of its own (macOS). */
    _outputStatsForTests(sessionId: string, reset: boolean): {
      wakes: number;
      dryWakes: number;
      lateWakes: number;
      shortWrites: number;
      maxGapMs: number;
      minQueuedMs: number;
      periodMs: number;
      mixChunkMaxMs: number;
      mixChunksSlow: number;
      mmcssOutput: boolean;
      mmcssMix: boolean;
      mmcssMediaQueues: boolean;
    } | null;
    /** TEST ONLY: how many times a clip's frame decode has repositioned its
     *  reader (a seek) since the engine started, across preview and export.
     *  -1 where frames are not decoded by seek-and-read-forward (macOS). */
    _clipDecodeSeeksForTests(): number;
    /** TEST ONLY (#1053): clip decode readers opened (a matte counts its
     *  own) since the engine started, across preview and export. -1 on macOS. */
    _clipReaderOpensForTests(): number;
    /** TEST ONLY (#1052): the video input of the next composition exports:
     *  system memory (true) or GPU surfaces where the engine has them
     *  (false, the default). */
    _setExportMemoryInputForTests(memory: boolean): void;
    /** TEST ONLY (#1052): frames the last composition export wrote as GPU
     *  surfaces; -1 where the engine has no such input (macOS). */
    _exportSurfaceFramesForTests(): number;
    /** TEST ONLY (#1052): frames the last composition export composed on
     *  the GPU; -1 where the engine has no GPU export compositor (macOS). */
    _exportGpuFramesForTests(): number;
    /** TEST ONLY (#800): where a looping clip's join head was loaded since the
     *  engine started, at the mix's open (`loadsAtOpen`) or lazily from inside
     *  the mix at a wrap (`loadsInMix`); the open's preload cost, last and
     *  slowest (ms); the slowest mix chunk that crossed a wrap (ms; -1:
     *  none yet); and the seeks a clip's own reader made into its file's
     *  last 100 ms (`clipTailSeeks`, #1094: none, the tail is decoded once).
     *  null where the engine mixes no sound of its own (macOS). */
    _joinHeadStatsForTests(): {
      loadsAtOpen: number;
      loadsInMix: number;
      preloadLastMs: number;
      preloadMaxMs: number;
      wrapChunkMaxMs: number;
      clipTailSeeks: number;
    } | null;
    /** TEST ONLY (#1536): the proxy jobs' workers now (`working`), the most at
     *  once since the engine started or the last call with `resetPeak`, and
     *  the jobs that wait their turn. null where every job starts at once
     *  (macOS). */
    _proxyJobsForTests(resetPeak?: boolean): { working: number; peak: number; waiting: number } | null;
    /** TEST ONLY (#1536): what comes off every stamp of a track, in seconds,
     *  from the stamp of its first piece and what its edit list skips, delays
     *  and where that piece lies in the file: 0, one skip or two. null: the
     *  stamp fits none (src/core/video/EditListStamps.h). */
    _editListStampOffsetForTests(firstStampSec: number, skipSec: number, emptySec: number, firstSec: number): number | null;
    /** TEST ONLY: a clip's sound as the engine's own mix reads it (left
     *  channel): `frames` frames at `rate` from `fromSec` into the file,
     *  read from a fresh position there, as a play or a resume starts;
     *  `reference` reads the platform decoder's own resampled output
     *  instead. Null where the engine mixes no sound of its own (macOS). */
    _clipSoundForTests(path: string, rate: number, fromSec: number, frames: number, reference?: boolean): number[] | null;
    /** TEST ONLY (#787): the engine's own mix of one clip that fills a pass
     *  of `clipSec` (left channel): `frames` frames at `rate` from
     *  `fromSec` (a play or a resume there), looping or not, across a loop
     *  wrap through the very step the output's mix takes. Null where the
     *  engine mixes no sound of its own (macOS). */
    _mixSoundForTests(path: string, rate: number, clipSec: number, fromSec: number, frames: number, loop: boolean): number[] | null;
  };
  }
}

export {};
