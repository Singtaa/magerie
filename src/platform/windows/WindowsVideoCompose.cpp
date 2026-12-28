// WindowsVideoCompose.cpp - the playback session's clock and picture: clip
// decode, compositing, transitions and DecodeLoop.
// Split out of WindowsVideoEngine.cpp (#819 item 6).

#include "platform/windows/WindowsVideoInternal.h"
#include "platform/windows/WindowsVideoGpu.h"
#include "platform/windows/WindowsVideoShare.h"

namespace magerie {
namespace winvideo {

// ── Playback session ─────────────────────────────────────────────────────

int64_t SteadyNs(std::chrono::steady_clock::time_point t) {
    return std::chrono::duration_cast<std::chrono::nanoseconds>(t.time_since_epoch()).count();
}

int64_t SteadyNowNs() { return SteadyNs(std::chrono::steady_clock::now()); }

// Compute the live session time. Caller holds clockMtx.
// #418 audio-master: while playing WITH live audio the clock follows the DAC
// position published by the mix loop (drift-free A/V lock on long clips).
// Video-only sessions, paused sessions, and the brief window after a clock
// re-anchor (before the mix loop republishes) stay on steady_clock.
// #1043: off the playback clock, a play stands at its anchor while it waits
// for the session's first frame (FirstFrameHeld); the sound waits with it.
double ComputeTime(const WinVideoSession& s) {
    if (!s.playing) return s.currentTime;
    const int64_t dacMicros = s.audioDacMicros.load();
    const int64_t nowNs = SteadyNowNs();
    double t;
    if (s.clockMode) {
        // On the playback clock override: the clock, never the DAC. A cleared
        // override reads as 0 until Tick re-anchors, which holds the frame
        // rather than jumping (max below).
        t = s.playStartTime + std::max(0.0, PlaybackClockNowMs() - s.playStartClockMs) / 1000.0;
    } else if (FirstFrameHeld(s, nowNs)) {
        t = s.playStartTime;   // waiting for the first frame (#1043)
    } else if (dacMicros >= 0) {
        // Following the sound; after a clock that ran ahead of it (#1099),
        // holding where that clock stood until the sound passes it.
        const int64_t heldMicros = s.soundJoinFloorMicros.load();
        if (heldMicros > dacMicros) {
            t = heldMicros / 1e6;
        } else {
            if (heldMicros >= 0) s.soundJoinFloorMicros.store(-1);
            t = dacMicros / 1e6;
        }
    } else {
        // Run from the anchor or from the end of a first-frame hold, whichever
        // came later; waiting for the sound to start (audioLive), at most
        // kSoundWaitMs of that (#1099).
        const int64_t fromNs = std::max(SteadyNs(s.playStartWall), s.firstFrameHoldEndNs.load(std::memory_order_acquire));
        int64_t ranNs = std::max<int64_t>(0, nowNs - fromNs);
        if (s.audioLive.load()) {
            ranNs = std::max<int64_t>(0, ranNs - (int64_t)audioread::kSoundWaitMs * 1000000);
            if (ranNs > 0 && s.soundJoinFloorMicros.exchange((int64_t)std::llround((s.playStartTime + ranNs / 1e9) * 1e6)) < 0) {
                fprintf(stderr, "[video] the sound did not start in %d ms; the clock goes, and the sound joins it\n", audioread::kSoundWaitMs);
            }
        }
        t = s.playStartTime + ranNs / 1e9;
    }
    if (t < 0) t = 0;
    if (t > s.duration) t = s.duration;
    return t;
}

// Anchor a playing clock at timeline time t: ComputeTime reads t plus what
// the clock of the session's mode (the playback clock override, or the DAC
// once the sound republishes, or steady_clock) has run since. Every transport
// call that starts or moves a playing clock comes through here. Clears the DAC
// time first (#418): a stale one would win over the fresh anchor. Caller holds
// clockMtx.
void AnchorPlayLocked(WinVideoSession& s, double t) {
    s.audioDacMicros.store(-1);
    s.soundJoinFloorMicros.store(-1);
    s.playStartWall = std::chrono::steady_clock::now();
    s.playStartClockMs = PlaybackClockNowMs();
    s.playStartTime = t;
}

namespace {

// Output-frame index of t; the decode loop gates recompose on exactly this.
// The slack absorbs float noise at a frame time: 13/30 s is 0.4333...3 as a
// double, x 30 = 12.999999999999998, and a bare floor would call it frame 12,
// so stepping 12/30 -> 13/30 never recomposited and frame 13 never showed.
int64_t FrameIdxAt(double t, double fps) {
    return (int64_t)std::floor(t * fps + 1e-4);
}

}  // namespace

int64_t SessionFrameIdx(const WinVideoSession& s, double t) {
    return FrameIdxAt(t, s.fps > 0 ? s.fps : 30.0);
}

// TEST ONLY (IVideoEngineTestHooks::ClipDecodeSeeksForTests): DecodeAt's repositions.
std::atomic<int64_t> g_clipDecodeSeeksForTests{0};
std::atomic<int> g_openStallMsForTests{0};
// TEST ONLY (IVideoEngineTestHooks::ClipReaderOpensForTests).
std::atomic<int64_t> g_clipReaderOpensForTests{0};

namespace {

// Advance a clip decoder so `held` is the frame ON SCREEN at srcTime: the last
// frame whose pts is at or before srcTime (1 ms slack for float noise on a frame
// boundary), i.e. the frame whose presentation interval [pts, next pts) holds
// srcTime. That is the container's own timing, and what the Mac engine shows
// in preview, scrubbing and export, all read through its AVVideoComposition (#687).
// Until #687 this kept the first frame with pts >= srcTime, so any time inside
// a frame interval showed the NEXT frame on Windows, in preview and in export.
// Knowing a frame's interval has not ended needs the frame after it, so one
// decoded frame of lookahead waits in `next` and becomes `held` once its time
// comes. Repositions on a backward jump, or a forward one more than 1 s past
// the newest decoded frame (the lookahead when there is one), else reads
// forward. A variable-rate file (a timelapse bake holds one sample for seconds,
// #766 P2-2) can show one frame for far longer than 1 s: measuring from the
// held frame instead re-seeked on every frame of such a hold. A seek that lands
// past srcTime (no frame at or before it) holds the first frame it gets; at EOF
// the last frame stays held, with no seek forward.
void DecodeAt(DecodeCursor& c, double srcTime) {
    if (srcTime < 0) srcTime = 0;
    const double newest = c.hasNext ? c.nextPts : c.heldPts;
    const bool jump = !c.hasHeld || srcTime < c.heldPts - 1e-3 || (!c.eof && srcTime > newest + 1.0);
    if (jump) {
        g_clipDecodeSeeksForTests.fetch_add(1, std::memory_order_relaxed);
        PROPVARIANT pv;
        PropVariantInit(&pv);
        pv.vt = VT_I8;
        pv.hVal.QuadPart = (LONGLONG)std::llround(srcTime * 1e7);
        c.reader->SetCurrentPosition(GUID_NULL, pv);
        PropVariantClear(&pv);
        c.hasHeld = false;
        c.heldPts = -1e9;
        c.heldSample.Reset();
        c.hasNext = false;
        c.nextSample.Reset();
        c.eof = false;
    }
    const double until = srcTime + 1e-3;
    for (int guard = 0; guard < 900; guard++) {
        if (c.hasNext) {
            if (c.nextPts > until) break;           // held's interval still holds srcTime
            c.heldSample = std::move(c.nextSample); // next has started: it is on screen now
            c.heldPts = c.nextPts;
            c.heldSerial++;
            c.heldCopied = false;
            c.hasNext = false;
            continue;
        }
        double pts = 0;
        const auto r0 = std::chrono::steady_clock::now();
        ComPtr<IMFSample> sample = ReadNextSample(c.reader.Get(), pts);
        c.readMs += std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - r0).count();
        if (!sample) { c.eof = true; break; }      // EOF: keep last held
        c.reads++;
        if (!c.hasHeld) {
            c.heldSample = std::move(sample);
            c.heldPts = pts;
            c.heldSerial++;
            c.heldCopied = false;
            c.hasHeld = true;
        } else {
            c.nextSample = std::move(sample);
            c.nextPts = pts;
            c.hasNext = true;
        }
    }
}

// The held frame's pixels, copied off the decoder at most once per frame.
// Null before the first frame, or when the copy fails with none before it.
const BgraFrame* HeldFrame(DecodeCursor& c) {
    if (!c.hasHeld) return nullptr;
    if (!c.heldCopied) {
        c.heldCopied = true;
        c.copies++;
        if (!ExtractBgraFromSample(c.reader.Get(), c.heldSample.Get(), c.held))
            fprintf(stderr, "[video] frame copy failed for %s (keeps the last one)\n", c.path.c_str());
    }
    return c.held.w > 0 ? &c.held : nullptr;
}

}  // namespace

// Advance a clip's decode cursor(s) to ~srcTime: the color stream, and for a
// matted clip (#419 V2b) the luma-matte stream at the SAME source time. The
// bake writes a matched pair (same fps/duration), so sampling the matte at the
// color frame's time tolerates small drift instead of assuming frame lockstep.
void DecodeClipAt(ClipDecoder& c, double srcTime) {
    DecodeAt(*c.cursor, srcTime);
    if (c.cursor->matte) DecodeAt(*c.cursor->matte, srcTime);
}

ClipDecoder* ActiveClipAt(std::vector<ClipDecoder>& decoders, int track, double t) {
    for (ClipDecoder& d : decoders) {
        if (d.spec.trackIndex == track && t >= d.spec.timelineStart - 1e-6 &&
            t < d.spec.timelineStart + d.spec.duration - 1e-6) return &d;
    }
    return nullptr;
}

namespace {

// The clip's maximum DISPLAY scale relative to source pixels: fit-mode base
// scale into the raster × the largest user transform scale (static or max over
// keys). Bounds the useful decode resolution — decoding above it is invisible.
// Conservative: "source" fit shows native pixels 1:1 (scale 1 = no cap).
double MaxDisplayScale(const ClipSpec& c, int srcW, int srcH, int rotation, int rasterW, int rasterH) {
    if (srcW <= 0 || srcH <= 0 || rasterW <= 0 || rasterH <= 0) return 1.0;
    // "source" mode draws the frame at ITS OWN pixel size (1:1 x user scale):
    // the blit geometry is frame-dims-dependent, so a capped decode would
    // shrink the rendered rect itself (scale^2 for scale<1 clips) instead of
    // just lowering sampling density. Never cap it. The other fit modes
    // compute their display rect from raster + aspect, which a proportional
    // cap preserves.
    if (c.fit == "source") return 1.0;
    const bool swap = (rotation == 90 || rotation == 270);
    const double rw = swap ? srcH : srcW, rh = swap ? srcW : srcH;
    const double base = (c.fit == "fill" || c.fit == "stretch")
        ? std::max(rasterW / rw, rasterH / rh)
        : std::min(rasterW / rw, rasterH / rh);   // "fit"
    double userScale = std::abs(c.scale);
    for (const auto& k : c.transformKeys) userScale = std::max(userScale, std::abs(k[3]));
    if (userScale <= 0) userScale = 1.0;
    return base * userScale;
}

struct DecodeNeed {
    int nativeW = 0, nativeH = 0, nativeRotation = 0;   // 0 x 0: not probed
    int targetW = 0, targetH = 0;                       // 0: native size
    bool dxva = false;
};

// A cursor serves a clip that wants this decode: same source and matte, and
// a size at least the wanted one and at most twice it (no blur, bounded waste).
bool CursorServes(const DecodeCursor& c, const ClipSpec& spec, const DecodeNeed& n) {
    if (c.path != spec.path || c.mattePath != spec.mattePath || c.dxva != n.dxva) return false;
    if (!n.nativeW || !c.nativeW) return c.decodeW == n.targetW && c.decodeH == n.targetH;
    const int haveW = c.decodeW ? c.decodeW : c.nativeW, haveH = c.decodeH ? c.decodeH : c.nativeH;
    const int wantW = n.targetW ? n.targetW : n.nativeW, wantH = n.targetH ? n.targetH : n.nativeH;
    return haveW >= wantW && haveH >= wantH && haveW <= 2 * wantW && haveH <= 2 * wantH;
}

std::shared_ptr<DecodeCursor> OpenCursor(const ClipSpec& spec, const DecodeNeed& n, const std::string& logTag) {
    auto c = std::make_shared<DecodeCursor>();
    c->reader = CreateRgb32VideoReader(OsWidePath(spec.path), c->rotation, n.targetW, n.targetH, n.dxva);
    g_clipReaderOpensForTests.fetch_add(1, std::memory_order_relaxed);
    if (!c->reader) {
        fprintf(stderr, "[video] %s: reader init failed for %s\n", logTag.c_str(), spec.path.c_str());
        return nullptr;
    }
    c->path = spec.path;
    c->mattePath = spec.mattePath;
    c->nativeW = n.nativeW; c->nativeH = n.nativeH; c->nativeRotation = n.nativeRotation;
    c->decodeW = n.targetW; c->decodeH = n.targetH;
    c->dxva = n.dxva;
    if (!spec.mattePath.empty()) {
        // The matte must sample at the SAME resolution as the color stream
        // (its luma is the alpha); use the same cap + DXVA gate.
        auto m = std::make_unique<DecodeCursor>();
        m->reader = CreateRgb32VideoReader(OsWidePath(spec.mattePath), m->rotation, n.targetW, n.targetH, n.dxva);
        g_clipReaderOpensForTests.fetch_add(1, std::memory_order_relaxed);
        if (m->reader) c->matte = std::move(m);
        else fprintf(stderr, "[video] %s: matte reader init failed for %s (compositing opaque)\n",
                     logTag.c_str(), spec.mattePath.c_str());
    }
    return c;
}

}  // namespace

CursorPool CursorsOf(const std::vector<ClipDecoder>& decoders) {
    CursorPool out;
    for (const ClipDecoder& d : decoders)
        if (std::find(out.begin(), out.end(), d.cursor) == out.end()) out.push_back(d.cursor);
    return out;
}

// A decode cursor for every clip spec (decode-thread side; shared by playback
// and export). Clips of one source whose time ranges never overlap share a
// cursor (a looped clip's segments); a clip overlapping all of them (a
// transition pair) gets its own. `reuse`: cursors of a previous build, taken
// before any reader opens (#1053). A matted clip's cursor carries a second
// reader over its luma-matte sibling; a failed matte reader degrades to
// opaque compositing with a warning, a failed color reader skips the clip.
// `rasterW/rasterH` (0 = uncapped): the composition raster, used to cap each
// clip's decode size at its max display scale (see CreateRgb32VideoReader).
std::vector<ClipDecoder> BuildClipDecoders(const std::vector<ClipSpec>& specs, const std::string& logTag,
                                           int rasterW, int rasterH, CursorPool* reuse) {
    std::vector<ClipDecoder> decoders;
    decoders.reserve(specs.size());
    struct Owned { std::shared_ptr<DecodeCursor> cursor; std::vector<std::pair<double, double>> spans; };
    std::vector<Owned> owned;
    std::unordered_map<std::string, DecodeNeed> probed;
    for (const ClipSpec& spec : specs) {
        // Decode-size cap + DXVA gate need the native size + rotation up front:
        // from a cursor that knows it, else one probe per source.
        DecodeNeed n;
        if (rasterW > 0 && rasterH > 0) {
            auto known = probed.find(spec.path);
            if (known == probed.end()) {
                DecodeNeed p;
                const DecodeCursor* had = nullptr;
                for (const Owned& o : owned) if (o.cursor->path == spec.path && o.cursor->nativeW) had = o.cursor.get();
                if (!had && reuse) for (const auto& c : *reuse) if (c->path == spec.path && c->nativeW) had = c.get();
                UINT32 nw = 0, nh = 0;
                int rot = 0;
                if (had) { p.nativeW = had->nativeW; p.nativeH = had->nativeH; p.nativeRotation = had->nativeRotation; }
                else if (ProbeNativeVideoSize(OsWidePath(spec.path), nw, nh, rot)) { p.nativeW = (int)nw; p.nativeH = (int)nh; p.nativeRotation = rot; }
                known = probed.emplace(spec.path, p).first;
            }
            n = known->second;
            if (n.nativeW) {
                const double s = MaxDisplayScale(spec, n.nativeW, n.nativeH, n.nativeRotation, rasterW, rasterH);
                if (s < 1.0) {
                    n.targetW = std::max(2, (int)std::lround(n.nativeW * s));
                    n.targetH = std::max(2, (int)std::lround(n.nativeH * s));
                }
                n.dxva = (uint64_t)n.nativeW * n.nativeH >= kDxvaMinArea;
            }
        }
        const double lo = spec.timelineStart, hi = spec.timelineStart + spec.duration;
        auto overlaps = [&](const Owned& o) {
            for (const auto& [a, b] : o.spans) if (lo < b - 1e-6 && a < hi - 1e-6) return true;
            return false;
        };
        Owned* use = nullptr;
        for (Owned& o : owned) if (CursorServes(*o.cursor, spec, n) && !overlaps(o)) { use = &o; break; }
        if (!use && reuse) {
            auto it = std::find_if(reuse->begin(), reuse->end(), [&](const auto& c) { return CursorServes(*c, spec, n); });
            if (it != reuse->end()) { owned.push_back({ *it, {} }); reuse->erase(it); use = &owned.back(); }
        }
        if (!use) {
            auto c = OpenCursor(spec, n, logTag);
            if (!c) continue;
            owned.push_back({ std::move(c), {} });
            use = &owned.back();
        }
        use->spans.push_back({ lo, hi });
        decoders.push_back({ spec, use->cursor });
    }
    return decoders;
}

namespace {

// Aspect-fit + center a decoded frame (rotation baked in) into a BGRA buffer at
// (rasterW x rasterH). Overwrites its fitted rect (opaque); leaves letterboxed
// regions untouched so a lower track shows through.
// #418 scale quality: the fitted rect resamples with a box filter on downscale
// (area-correct, no shimmer on a 1080p source in a small preview) and bilinear
// on upscale - matching the quality class of Mac's AVFoundation compositor
// (was nearest-neighbor both ways). A same-size fit copies exactly.
// `premultiplied`: a live-filtered frame, drawn source-over with its own alpha.
void BlitFit(std::vector<uint8_t>& buf, int rasterW, int rasterH,
             const BgraFrame& frame, int rotation, bool premultiplied = false) {
    if (frame.bgra.empty() || frame.w <= 0 || frame.h <= 0) return;
    int rw = frame.w, rh = frame.h;
    std::vector<uint8_t> rot = Rotate4(frame.bgra, rw, rh, rotation);

    const double scale = std::min((double)rasterW / rw, (double)rasterH / rh);
    const int dw = std::max(1, (int)std::llround(rw * scale));
    const int dh = std::max(1, (int)std::llround(rh * scale));
    const int dx = (rasterW - dw) / 2;
    const int dy = (rasterH - dh) / 2;

    // Only the taken ternary branch evaluates, so the same-size move never
    // races the resample branches' reads. Aspect-fit scales both axes
    // together; a rounding-induced mixed magnify/minify lands in box, which
    // handles it correctly too.
    std::vector<uint8_t> scaled =
        (dw == rw && dh == rh) ? std::move(rot)
        : (dw < rw || dh < rh) ? ResampleBoxRGBA(rot, rw, rh, dw, dh)
                               : ResampleBilinear4(rot, rw, rh, dw, dh);

    for (int y = 0; y < dh; y++) {
        const int ty = dy + y;
        if (ty < 0 || ty >= rasterH) continue;
        for (int x = 0; x < dw; x++) {
            const int tx = dx + x;
            if (tx < 0 || tx >= rasterW) continue;
            const uint8_t* p = &scaled[((size_t)y * dw + x) * 4];
            uint8_t* o = &buf[((size_t)ty * rasterW + tx) * 4];
            if (premultiplied) {
                const int ia = 255 - p[3];
                for (int ch = 0; ch < 4; ch++) o[ch] = (uint8_t)std::min(255, p[ch] + (o[ch] * ia + 127) / 255);
            } else {
                o[0] = p[0]; o[1] = p[1]; o[2] = p[2]; o[3] = 255;
            }
        }
    }
}

}  // namespace

// #419 V1: a clip's opacity at session time t = base * linear fade multiplier.
// Kinks at timelineStart+fadeIn and clipEnd-fadeOut; evaluated per output frame so
// the kinks are exact (no single-ramp-across-a-kink). Mirrors the AppleVideoEngine
// opacityAt math.
double ClipOpacityAt(const ClipSpec& c, double t) {
    double m = 1.0;
    const double clipStart = c.timelineStart;
    const double clipEnd = c.timelineStart + c.duration;
    if (c.fadeInSec > 1e-6) {
        const double local = t - clipStart;
        if (local < c.fadeInSec) m = std::min(m, std::max(0.0, local / c.fadeInSec));
    }
    if (c.fadeOutSec > 1e-6) {
        const double fromEnd = clipEnd - t;
        if (fromEnd < c.fadeOutSec) m = std::min(m, std::max(0.0, fromEnd / c.fadeOutSec));
    }
    return c.opacity * std::max(0.0, std::min(1.0, m));
}

// Volume envelope (#448 L1a): the audible gain contributed by the (t, v)
// points at clip-relative time t. Lerp between neighbouring points; HOLD the
// endpoint value before the first / after the last (matches AppleVideoEngine's
// envAt). Windows mixes per sample, so this is evaluated directly per frame -
// the TRUE piecewise-linear envelope, not the union-breakpoint linearization
// AVAudioMix needs on Mac (audibly identical, and exact at the breakpoints).
// Caller guarantees a non-empty, sorted `pts`.
double VolumeEnvelopeAt(const std::vector<std::pair<double, double>>& pts, double t) {
    if (t <= pts.front().first) return pts.front().second;
    if (t >= pts.back().first) return pts.back().second;
    for (size_t k = 0; k + 1 < pts.size(); k++) {
        if (t >= pts[k].first && t <= pts[k + 1].first) {
            const double span = pts[k + 1].first - pts[k].first;
            if (span <= 1e-9) return pts[k + 1].second;
            return pts[k].second + (pts[k + 1].second - pts[k].second) * ((t - pts[k].first) / span);
        }
    }
    return pts.back().second;
}

// Transform keyframes (#448 L1b): interpolated [x, y, scale, rotationDeg,
// opacity] at session time t for a keyed clip (clip-relative tc = t - clipStart).
// Lerp between adjacent keys; HOLD before the first / after the last. Mirrors
// AppleVideoEngine's MagerieKeyedTransformAt. Caller guarantees `transformKeys`
// is non-empty and sorted by t.
void KeyedTransformAt(const ClipSpec& c, double t, double out[5]) {
    const auto& k = c.transformKeys;
    const size_t n = k.size();
    const double tc = t - c.timelineStart;
    if (tc <= k.front()[0]) { for (int f = 0; f < 5; f++) out[f] = k.front()[f + 1]; return; }
    if (tc >= k.back()[0])  { for (int f = 0; f < 5; f++) out[f] = k.back()[f + 1];  return; }
    for (size_t i = 0; i + 1 < n; i++) {
        if (tc >= k[i][0] && tc <= k[i + 1][0]) {
            const double span = k[i + 1][0] - k[i][0];
            const double f = span <= 1e-9 ? 1.0 : (tc - k[i][0]) / span;
            for (int j = 0; j < 5; j++) out[j] = k[i][j + 1] + (k[i + 1][j + 1] - k[i][j + 1]) * f;
            return;
        }
    }
    for (int f = 0; f < 5; f++) out[f] = k.back()[f + 1];
}

namespace {

// True when a clip needs nothing beyond today's aspect-fit + opaque blit, so
// BlitFit's exact (byte-identical) path can be used. `alpha` is the per-frame
// opacity from ClipOpacityAt. Keyed clips always take the transform path.
bool ClipIsDefaultBlit(const ClipSpec& c, double alpha) {
    return c.fit == "fit" && std::abs(c.tx) < 1e-9 && std::abs(c.ty) < 1e-9 &&
           std::abs(c.scale - 1.0) < 1e-9 && std::abs(c.rotation) < 1e-9 &&
           alpha >= 1.0 - 1e-6;
}

// Hermite smoothstep, matching HLSL/MSL `smoothstep(e0, e1, x)` (used for the
// edge-coverage AA ramp below). Degenerate window -> a hard step at e0.
static inline double SmoothStep01(double e0, double e1, double x) {
    if (e1 <= e0) return x < e0 ? 0.0 : 1.0;
    double t = (x - e0) / (e1 - e0);
    t = t < 0.0 ? 0.0 : (t > 1.0 ? 1.0 : t);
    return t * t * (3.0 - 2.0 * t);
}

// #419 V1: general per-clip composite - fit mode (fit/fill/stretch/source) + a
// user transform (scale + rotation about the render center, then a raster-fraction
// offset) + opacity alpha-blend. Inverse-maps each output pixel back through the
// composed affine to the source and BILINEAR-samples it (4-tap, clamp-to-edge) so
// scaled/rotated clips read smooth instead of jagged, matching the bilinear-ish
// quality of Mac's AVFoundation compositor. The forward transform mirrors
// AppleVideoEngine's ClipLayerTransform. The default path stays on BlitFit
// (byte-identical), so this only runs for non-default clips.
// `matte` (#419 V2b): optional luma-matte frame decoded from the clip's matte
// sibling. When present, each output pixel's alpha becomes clipOpacity x matte
// luma (Rec.601 from the decoded RGB - the matte is grayscale by construction,
// so this equals its gray value while staying robust to 4:2:0 chroma noise),
// sampled bilinearly at the same normalized source position as the color. The
// matte may be a different resolution than the color frame (proxy color +
// original matte): normalized coordinates handle that.
// `xform` (#448 L1b): when non-null, the interpolated [x, y, scale, rotationDeg]
// from the clip's transform keyframes REPLACES the static c.tx/ty/scale/rotation
// for this frame (fit still frames the base rect from c.fit). Null = the static
// path, byte-identical to before keyframes.
// `premultiplied` (#1060): a live-filtered frame keeps its own alpha, scaled by
// opacity x coverage x matte and drawn source-over, as on the Mac.
void BlitClipTransform(std::vector<uint8_t>& buf, int rasterW, int rasterH,
                       const BgraFrame& frame, int rotation,
                       const ClipSpec& c, double alpha,
                       const BgraFrame* matte = nullptr, int matteRotation = 0,
                       const double* xform = nullptr, bool premultiplied = false) {
    if (frame.bgra.empty() || frame.w <= 0 || frame.h <= 0 || alpha <= 0.0) return;
    int rw = frame.w, rh = frame.h;
    std::vector<uint8_t> rot = Rotate4(frame.bgra, rw, rh, rotation);
    if (rw <= 0 || rh <= 0) return;

    // Rotation-baked matte plane (empty = opaque). Rotated once per blit like
    // the color frame.
    std::vector<uint8_t> mrot;
    int mw = 0, mh = 0;
    if (matte && !matte->bgra.empty() && matte->w > 0 && matte->h > 0) {
        mw = matte->w; mh = matte->h;
        mrot = Rotate4(matte->bgra, mw, mh, matteRotation);
        if (mw <= 0 || mh <= 0) mrot.clear();
    }
    const bool hasMatte = !mrot.empty();

    // Fit-mode scale of the (rotation-baked) frame into the raster.
    double sfx = 1.0, sfy = 1.0;
    const double fx = (double)rasterW / rw, fy = (double)rasterH / rh;
    if (c.fit == "fill")         sfx = sfy = std::max(fx, fy);
    else if (c.fit == "stretch") { sfx = fx; sfy = fy; }
    else if (c.fit == "source")  sfx = sfy = 1.0;
    else                         sfx = sfy = std::min(fx, fy);  // "fit"
    const double fdw = rw * sfx, fdh = rh * sfy;
    const double fdx = (rasterW - fdw) / 2.0, fdy = (rasterH - fdh) / 2.0;

    // #448 L1b: keyed clips feed interpolated [x, y, scale, rotationDeg] here;
    // static clips read the clip's fixed transform (byte-identical when null).
    const double uTx  = xform ? xform[0] : c.tx;
    const double uTy  = xform ? xform[1] : c.ty;
    const double userScale = xform ? xform[2] : c.scale;
    const double uRotDeg = xform ? xform[3] : c.rotation;
    if (std::abs(userScale) < 1e-6) return;  // scaled to nothing
    const double cx = rasterW / 2.0, cy = rasterH / 2.0;
    const double ocx = cx + uTx * rasterW, ocy = cy + uTy * rasterH;
    const double rad = uRotDeg * 3.14159265358979 / 180.0;
    const double cosR = std::cos(rad), sinR = std::sin(rad);
    const float a = (float)std::max(0.0, std::min(1.0, alpha));

    // #419 V3a quality (mirrors AppleVideoEngine's magerie_matte_fragment):
    // the footprint of one output pixel in SOURCE PIXELS. The inverse map is a
    // constant affine per clip, so the derivative is exact - d(px)/d(output) has
    // magnitude 1/(sfx*|userScale|) (the rotation is orthonormal, length 1). This
    // drives BOTH the edge-coverage AA ramp and the downscale supersample test.
    const double fpx = 1.0 / (sfx * std::abs(userScale));
    const double fpy = 1.0 / (sfy * std::abs(userScale));
    // Downscale detection: when one output pixel spans > ~1.25 source texels a
    // single bilinear tap undersamples (shimmer), so area-approximate with a
    // 4-tap rotated grid inside the footprint.
    const bool supersample = std::max(fpx, fpy) > 1.25;

    // Bilinear color sample, clamp-to-edge. Video frames are opaque BGRA
    // straight from decode (alpha 255), so interpolate the colour channels
    // directly - no premultiply round-trip. A premultiplied frame adds alpha.
    const int nch = premultiplied ? 4 : 3;
    auto sampleColorBGR = [&](double sx, double sy, double outc[4]) {
        sx = sx < 0.0 ? 0.0 : (sx > rw - 1 ? rw - 1 : sx);
        sy = sy < 0.0 ? 0.0 : (sy > rh - 1 ? rh - 1 : sy);
        const int x0 = (int)sx, y0 = (int)sy;
        const int x1 = (x0 + 1 < rw) ? x0 + 1 : rw - 1;
        const int y1 = (y0 + 1 < rh) ? y0 + 1 : rh - 1;
        const double fxw = sx - x0, fyw = sy - y0;
        const double w00 = (1.0 - fxw) * (1.0 - fyw), w10 = fxw * (1.0 - fyw);
        const double w01 = (1.0 - fxw) * fyw,         w11 = fxw * fyw;
        const uint8_t* p00 = &rot[((size_t)y0 * rw + x0) * 4];
        const uint8_t* p10 = &rot[((size_t)y0 * rw + x1) * 4];
        const uint8_t* p01 = &rot[((size_t)y1 * rw + x0) * 4];
        const uint8_t* p11 = &rot[((size_t)y1 * rw + x1) * 4];
        for (int ch = 0; ch < nch; ch++)
            outc[ch] = p00[ch] * w00 + p10[ch] * w10 + p01[ch] * w01 + p11[ch] * w11;
    };
    // Bilinear matte sample at the SAME normalized source position (its own
    // raster), Rec.601 luma -> per-pixel alpha. Soft matte edges stay soft.
    auto sampleMatteLuma = [&](double sx, double sy) -> double {
        double mx = sx * mw / rw, my = sy * mh / rh;
        mx = mx < 0.0 ? 0.0 : (mx > mw - 1 ? mw - 1 : mx);
        my = my < 0.0 ? 0.0 : (my > mh - 1 ? mh - 1 : my);
        const int mx0 = (int)mx, my0 = (int)my;
        const int mx1 = (mx0 + 1 < mw) ? mx0 + 1 : mw - 1;
        const int my1 = (my0 + 1 < mh) ? my0 + 1 : mh - 1;
        const double mfx = mx - mx0, mfy = my - my0;
        const double n00 = (1.0 - mfx) * (1.0 - mfy), n10 = mfx * (1.0 - mfy);
        const double n01 = (1.0 - mfx) * mfy,         n11 = mfx * mfy;
        const uint8_t* q00 = &mrot[((size_t)my0 * mw + mx0) * 4];
        const uint8_t* q10 = &mrot[((size_t)my0 * mw + mx1) * 4];
        const uint8_t* q01 = &mrot[((size_t)my1 * mw + mx0) * 4];
        const uint8_t* q11 = &mrot[((size_t)my1 * mw + mx1) * 4];
        const double mb = q00[0] * n00 + q10[0] * n10 + q01[0] * n01 + q11[0] * n11;
        const double mg = q00[1] * n00 + q10[1] * n10 + q01[1] * n01 + q11[1] * n11;
        const double mr = q00[2] * n00 + q10[2] * n10 + q01[2] * n01 + q11[2] * n11;
        return (0.299 * mr + 0.587 * mg + 0.114 * mb) / 255.0;
    };

    for (int oy = 0; oy < rasterH; oy++) {
        for (int ox = 0; ox < rasterW; ox++) {
            // Inverse of: output = ocenter + R(rot) * (userScale * (fitted - center)).
            const double relx = ox - ocx, rely = oy - ocy;
            const double urx =  cosR * relx + sinR * rely;   // R(-rot)
            const double ury = -sinR * relx + cosR * rely;
            const double px = ((urx / userScale + cx) - fdx) / sfx;
            const double py = ((ury / userScale + cy) - fdy) / sfy;
            // Edge-coverage AA: ramp alpha over one output-pixel footprint at each
            // source boundary instead of a binary in/out cutoff (the old hard step
            // was the user-reported jagged rotated/scaled borders). Fully-outside
            // still exits early; interior (fp < px < rw-fp ...) keeps cov == 1, so
            // this stays byte-identical away from the clip edge.
            if (px < -fpx || py < -fpy || px >= rw + fpx || py >= rh + fpy) continue;
            const double covx = SmoothStep01(-fpx, 0.0, px) * (1.0 - SmoothStep01(rw - fpx, (double)rw, px));
            const double covy = SmoothStep01(-fpy, 0.0, py) * (1.0 - SmoothStep01(rh - fpy, (double)rh, py));
            const double cov = covx * covy;
            if (cov <= 0.0) continue;

            double col[4];
            double matteLuma = 1.0;
            if (supersample) {
                // 4-tap rotated grid over the footprint (fp*(+-0.25,+-0.25)*0.5).
                const double o1x = fpx * 0.125, o1y = fpy * 0.125;
                const double o2x = -fpx * 0.125, o2y = fpy * 0.125;
                double s0[4], s1[4];
                sampleColorBGR(px + o1x, py + o1y, col);
                sampleColorBGR(px - o1x, py - o1y, s0); for (int k = 0; k < nch; k++) col[k] += s0[k];
                sampleColorBGR(px + o2x, py + o2y, s1); for (int k = 0; k < nch; k++) col[k] += s1[k];
                sampleColorBGR(px - o2x, py - o2y, s0); for (int k = 0; k < nch; k++) col[k] = (col[k] + s0[k]) * 0.25;
                if (hasMatte) {
                    matteLuma = 0.25 * (sampleMatteLuma(px + o1x, py + o1y) + sampleMatteLuma(px - o1x, py - o1y)
                                      + sampleMatteLuma(px + o2x, py + o2y) + sampleMatteLuma(px - o2x, py - o2y));
                }
            } else {
                sampleColorBGR(px, py, col);
                if (hasMatte) matteLuma = sampleMatteLuma(px, py);
            }

            const float aPx = (float)(a * cov * matteLuma);
            if (aPx <= 0.0f) continue;  // matte black / zero coverage: lower layers show through
            uint8_t* o = &buf[((size_t)oy * rasterW + ox) * 4];
            if (premultiplied) {
                const float sa = (float)(col[3] / 255.0) * aPx;
                const float isa = 1.0f - sa;
                for (int ch = 0; ch < 3; ch++)
                    o[ch] = (uint8_t)std::min(255.0, col[ch] * aPx + o[ch] * isa + 0.5);
                o[3] = (uint8_t)std::min(255.0f, sa * 255.0f + o[3] * isa + 0.5f);
                continue;
            }
            const float iaPx = 1.0f - aPx;
            for (int ch = 0; ch < 3; ch++)
                o[ch] = (uint8_t)(col[ch] * aPx + o[ch] * iaPx + 0.5);
            // Alpha accumulates with the same "over" operator (#419 V2n): over the
            // opaque-black clear this stays exactly 255; over a preview session's
            // TRANSPARENT clear it carries the true coverage, so soft matte AND
            // AA edges read correctly against the checkerboard. The RGB math above
            // is the premultiplied "over" (straight source x alpha + premul dest x
            // inverse), so the buffer stays premul-consistent.
            o[3] = (uint8_t)(aPx * 255.0f + o[3] * iaPx + 0.5f);
        }
    }
}

}  // namespace

namespace {

// Composite one active clip's held frame into `buf` at session time `t`: per-frame
// opacity/fade (ClipOpacityAt) + fit-mode + user transform. Default clips (fit +
// identity + fully opaque) take the byte-identical BlitFit fast path; everything
// else goes through the bilinear BlitClipTransform. Shared by the playback decode
// loop and the export loop so a rotated/scaled/faded clip looks the same scrubbing
// as it does encoded (and both match the Apple engine, which applies the layer
// transform + opacity to preview and export alike).
// `liveFrame` (#455): when non-null, the main-thread JS filter output REPLACES
// the clip's decoded source for this frame (same dims/orientation as held); a
// miss/degrade passes null so the unfiltered held frame composites. It flows
// through whichever path (fit / transform / keyed) the clip would normally take.
void BlitActiveClip(std::vector<uint8_t>& buf, int rasterW, int rasterH,
                    const ClipDecoder& active, double t, const BgraFrame* liveFrame = nullptr) {
    DecodeCursor& cur = *active.cursor;
    const BgraFrame* own = liveFrame ? liveFrame : HeldFrame(cur);
    if (!own) return;
    const ClipSpec& c = active.spec;
    // The frame to composite: the live-filtered output when served, else the
    // clip's own decoded frame. Same size + orientation, so fit/transform/matte
    // all apply identically; a filtered one is premultiplied and keeps its alpha.
    const BgraFrame& frame = *own;
    const bool premultiplied = liveFrame != nullptr;
    // #419 V2b: a matted clip needs per-pixel alpha, so it can never take the
    // opaque-overwrite BlitFit fast path (opaque clips keep it byte-identical).
    const BgraFrame* matte = cur.matte ? HeldFrame(*cur.matte) : nullptr;
    // #448 L1b: a keyed clip interpolates its transform + opacity per frame and
    // ALWAYS takes the custom compositor path (so preview == export). The keyed
    // opacity REPLACES the static base; the fade-in/out ramp still multiplies on
    // top (fadeMul = the ramp with the static base opacity divided back out).
    // Mirrors AppleVideoEngine's renderRequest keyed branch.
    if (!c.transformKeys.empty()) {
        double kv[5];
        KeyedTransformAt(c, t, kv);   // [x, y, scale, rotationDeg, opacity]
        const double fadeMul = c.opacity > 1e-9 ? ClipOpacityAt(c, t) / c.opacity : 0.0;
        const double alpha = kv[4] * fadeMul;
        if (alpha <= 0.0 && !matte) return;   // fully transparent this frame
        const double xform[4] = { kv[0], kv[1], kv[2], kv[3] };
        BlitClipTransform(buf, rasterW, rasterH, frame, cur.rotation, c, alpha,
                          matte, matte ? cur.matte->rotation : 0, xform, premultiplied);
        return;
    }
    const double alpha = ClipOpacityAt(c, t);
    if (alpha <= 0.0) return;  // fully transparent (mid-fade at 0) - draw nothing
    if (!matte && ClipIsDefaultBlit(c, alpha))
        BlitFit(buf, rasterW, rasterH, frame, cur.rotation, premultiplied);
    else
        BlitClipTransform(buf, rasterW, rasterH, frame, cur.rotation, c, alpha,
                          matte, matte ? cur.matte->rotation : 0, nullptr, premultiplied);
}

void BlitActiveClipLive(std::vector<uint8_t>& buf, int rasterW, int rasterH,
                        const ClipDecoder& active, double t, LiveServe& serve, ComposeCost* cost) {
    const ClipSpec& c = active.spec;
    const BgraFrame* frame = c.liveFilter.empty() ? nullptr : HeldFrame(*active.cursor);
    LiveAsk ask;
    ask.ref = c.liveFilter;
    if (frame && LiveDue(serve, ask, t)) {
        ask.src[0].bgra = frame->bgra.data();
        ask.w = frame->w;
        ask.h = frame->h;
        ask.time = (t - c.timelineStart) * c.speed + c.sourceIn;
        LiveFrame filtered;
        if (ServeLive(serve, std::move(ask), t, filtered, cost)) {
            BlitActiveClip(buf, rasterW, rasterH, active, t, &filtered.bytes);
            return;
        }
    }
    BlitActiveClip(buf, rasterW, rasterH, active, t);
}

}  // namespace

// ── Custom transition graphs (#456 / #419 V3b) ──────────────────────────────

namespace {

// Render one clip's held frame ALONE onto a transparent raster at FULL alpha:
// what the default compositor would show for this clip at t, minus the fade
// ramps (the crossfade fade-in is the FALLBACK mechanism, not part of the
// graph's input contract). This is the fit-conform the 2-input serve feeds.
void ConformClipFrameToRaster(std::vector<uint8_t>& dst, int rasterW, int rasterH,
                              const ClipDecoder& d, double t) {
    std::fill(dst.begin(), dst.end(), (uint8_t)0);
    DecodeCursor& cur = *d.cursor;
    const BgraFrame* frame = HeldFrame(cur);
    if (!frame) return;
    const ClipSpec& c = d.spec;
    if (!c.transformKeys.empty()) {
        double kv[5];
        KeyedTransformAt(c, t, kv);
        const double xform[4] = { kv[0], kv[1], kv[2], kv[3] };
        BlitClipTransform(dst, rasterW, rasterH, *frame, cur.rotation, c, /*alpha=*/1.0,
                          nullptr, 0, xform);
    } else if (ClipIsDefaultBlit(c, 1.0)) {
        BlitFit(dst, rasterW, rasterH, *frame, cur.rotation);
    } else {
        BlitClipTransform(dst, rasterW, rasterH, *frame, cur.rotation, c, /*alpha=*/1.0,
                          nullptr, 0);
    }
}

// Premultiplied source-over of a raster-sized served frame onto the
// composite buffer (the served output may carry transparent margins where
// neither side of the pair had content).
void OverlayFrameOnto(std::vector<uint8_t>& buf, int rasterW, int rasterH, const BgraFrame& f) {
    if (f.w != rasterW || f.h != rasterH || f.bgra.size() < (size_t)rasterW * rasterH * 4) return;
    for (size_t i = 0; i < (size_t)rasterW * rasterH * 4; i += 4) {
        const uint8_t* s = &f.bgra[i];
        uint8_t* o = &buf[i];
        const float ia = 1.0f - s[3] / 255.0f;
        o[0] = (uint8_t)std::min(255.0f, s[0] + o[0] * ia + 0.5f);
        o[1] = (uint8_t)std::min(255.0f, s[1] + o[1] * ia + 0.5f);
        o[2] = (uint8_t)std::min(255.0f, s[2] + o[2] * ia + 0.5f);
        o[3] = (uint8_t)std::min(255.0f, s[3] + o[3] * ia + 0.5f);
    }
}

IVideoEngineTestHooks::LaneCostForTests& LaneOf(ComposeCost& cost, int track) {
    for (auto& l : cost.lanes) if (l.track == track) return l;
    cost.lanes.emplace_back();
    cost.lanes.back().track = track;
    return cost.lanes.back();
}

void AddCost(ComposeCost& into, const ComposeCost& c) {
    into.composites += c.composites;
    into.gpuComposites += c.gpuComposites;
    into.composeMs += c.composeMs;
    into.liveCpuHops += c.liveCpuHops;
    into.shows += c.shows;
    into.cpuShows += c.cpuShows;
    into.showMs += c.showMs;
    into.hotFrames += c.hotFrames;
    into.gpuWaits += c.gpuWaits;
    for (const auto& l : c.lanes) {
        auto& to = LaneOf(into, l.track);
        to.reads += l.reads;
        to.copies += l.copies;
        to.readMs += l.readMs;
        to.blitMs += l.blitMs;
    }
}

// MAGERIE_VIDEO_PERF=1: the per-lane cost of every 60 composites on stderr.
void PrintCost(const std::string& sessionId, const ComposeCost& c) {
    const double n = (double)std::max<int64_t>(1, c.composites);
    fprintf(stderr, "[video-perf] session %s: %lld composites (%lld GPU), %.1f ms each, %lld live CPU hops\n",
            sessionId.c_str(), (long long)c.composites, (long long)c.gpuComposites, c.composeMs / n,
            (long long)c.liveCpuHops);
    for (const auto& l : c.lanes)
        fprintf(stderr, "[video-perf]   track %d: %.1f reads, %.1f copies, read %.1f ms, blit %.1f ms per composite\n",
                l.track, l.reads / n, l.copies / n, l.readMs / n, l.blitMs / n);
    fflush(stderr);
}

}  // namespace

CursorTotals TotalsOf(const DecodeCursor& c) {
    CursorTotals t{ c.reads, c.copies, c.readMs };
    if (c.matte) { t.reads += c.matte->reads; t.copies += c.matte->copies; t.readMs += c.matte->readMs; }
    return t;
}

void AddLaneCost(ComposeCost& cost, int track, const CursorTotals& before, const CursorTotals& after, double blitMs) {
    auto& lane = LaneOf(cost, track);
    lane.reads += after.reads - before.reads;
    lane.copies += after.copies - before.copies;
    lane.readMs += after.readMs - before.readMs;
    lane.blitMs += blitMs;
}

ClipDecoder* TransitionIncoming(std::vector<ClipDecoder>& decoders, const ClipDecoder& tail, double t) {
    const ClipSpec& c = tail.spec;
    if (c.transitionGraphRef.empty() || t < c.timelineStart - 1e-6 || t >= c.timelineStart + c.duration - 1e-6)
        return nullptr;
    for (ClipDecoder& e : decoders)
        if (e.spec.clipId == c.transitionIncomingClipId) return &e;
    return nullptr;
}

LiveAsk TransitionAsk(const ClipDecoder& tail, double t, int rasterW, int rasterH) {
    const ClipSpec& c = tail.spec;
    LiveAsk ask;
    ask.ref = c.transitionGraphRef;
    ask.transition = true;
    ask.time = std::clamp((t - c.transitionStart) / std::max(c.transitionDur, 1e-6), 0.0, 1.0);
    ask.durationSec = c.transitionDur;
    ask.w = rasterW;
    ask.h = rasterH;
    return ask;
}

// Composite every track at composition time t into buf (bottom-to-top, top
// wins) - the shared per-frame body of the playback decode loop and both
// export loops (preview == export by construction).
//
// Custom transition pairs (#456): a pass over active transition TAILS first
// serves each pair's graph (both sides decoded + fit-conformed, progress
// across the window, same cooldown/no-budget policy as live filters, keyed
// "transition:<ref>" so a filter with the same token can't collide). A served
// pair draws the blended frame at the tail's z and SKIPS the incoming clip's
// own draw; a miss renders the pair exactly as lowered (opaque tail +
// incoming fade-in) = the plain-dissolve fallback the leg requires.
// `owner` (realtime only, #768): the session's liveness, carried by each live
// request so one still in flight after the session is gone never reaches the
// provider. `cost` (optional): each lane's reads, copies and blit time added in.
void CompositeTracksAt(std::vector<uint8_t>& buf, int rasterW, int rasterH,
                       std::vector<ClipDecoder>& decoders, int trackCount, double t,
                       std::unordered_map<std::string, double>& cooldown, bool realtime,
                       LiveMissReport* report, int budgetMs,
                       const std::shared_ptr<std::atomic<bool>>& owner, ComposeCost* cost) {
    LiveServe serve{ &cooldown, realtime, report, budgetMs, owner };
    std::vector<int> replacedClipIds;
    std::vector<std::pair<int, BgraFrame>> servedByTailId;
    for (ClipDecoder& d : decoders) {
        ClipDecoder* incoming = TransitionIncoming(decoders, d, t);
        if (!incoming) continue;
        LiveAsk ask = TransitionAsk(d, t, rasterW, rasterH);
        if (!LiveDue(serve, ask, t)) continue;
        DecodeClipAt(d, d.spec.sourceIn + (t - d.spec.timelineStart) * d.spec.speed);
        DecodeClipAt(*incoming, incoming->spec.sourceIn +
                     (t - incoming->spec.timelineStart) * incoming->spec.speed);
        if (!d.cursor->hasHeld || !incoming->cursor->hasHeld) continue;
        std::vector<uint8_t> confA((size_t)rasterW * rasterH * 4);
        std::vector<uint8_t> confB((size_t)rasterW * rasterH * 4);
        ConformClipFrameToRaster(confA, rasterW, rasterH, d, t);
        ConformClipFrameToRaster(confB, rasterW, rasterH, *incoming, t);
        ask.src[0].bgra = confA.data();
        ask.src[1].bgra = confB.data();
        LiveFrame served;
        if (ServeLive(serve, std::move(ask), t, served, cost)) {
            servedByTailId.push_back({ d.spec.clipId, std::move(served.bytes) });
            replacedClipIds.push_back(incoming->spec.clipId);
        }
    }

    for (int tr = 0; tr < trackCount; tr++) {
        if (owner && !owner->load(std::memory_order_acquire)) return;   // retired: the next generation waits on its cursors
        ClipDecoder* active = ActiveClipAt(decoders, tr, t);
        if (!active) continue;
        // Pair partner of a served transition: its content is inside the
        // served blend already.
        bool replaced = false;
        for (int id : replacedClipIds) if (id == active->spec.clipId) { replaced = true; break; }
        if (replaced) continue;
        bool drewServed = false;
        for (auto& sv : servedByTailId) {
            if (sv.first == active->spec.clipId) {
                OverlayFrameOnto(buf, rasterW, rasterH, sv.second);
                drewServed = true;
                break;
            }
        }
        if (drewServed) continue;
        const double srcTime = active->spec.sourceIn + (t - active->spec.timelineStart) * active->spec.speed;
        const CursorTotals before = TotalsOf(*active->cursor);
        DecodeClipAt(*active, srcTime);
        const auto b0 = std::chrono::steady_clock::now();
        BlitActiveClipLive(buf, rasterW, rasterH, *active, t, serve, cost);
        if (cost) AddLaneCost(*cost, tr, before, TotalsOf(*active->cursor),
                              std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - b0).count());
    }
}

// The per-session decode loop. Runs on its own MTA thread; touches no renderer
// state. Each time the session time changes it decodes every active track and
// composites them (opaque black, then bottom-to-top so the top track wins) into
// one finished BGRA frame, published atomically to the session mailbox. The
// GPU compositor draws it on the video device when the clips allow (#1052).
void DecodeLoop(WinVideoSession* s) {
    ComMtaScope com;
    // Normal priority, on purpose (#681). This thread used to drop to
    // BELOW_NORMAL so a post-drop decode burst could not lag the UI (#418), but
    // under full CPU load Windows then barely ran it: the preview never
    // composited and playback stopped. The UI is protected from the other side
    // instead - the main thread runs ABOVE_NORMAL (WinMain.cpp) - which also
    // covers Media Foundation's own decoder threads, which a lowered decode
    // thread never did.

    // TEST ONLY (#1043): an open made slow, as a loaded machine makes it.
    if (const int stallMs = g_openStallMsForTests.exchange(0)) {
        const auto until = std::chrono::steady_clock::now() + std::chrono::milliseconds(stallMs);
        while (s->alive->load() && std::chrono::steady_clock::now() < until) {
            std::this_thread::sleep_for(std::chrono::milliseconds(5));
        }
    }
    // #1053: the generation this one replaced hands its cursors over once its
    // loop has returned, so unchanged sources open nothing.
    CursorPool reuse;
    if (s->handoffIn) reuse = s->handoffIn->Take(std::chrono::milliseconds(2000));
    if (!s->alive->load()) {
        if (s->handoffOut) s->handoffOut->Give(std::move(reuse));
        return;
    }
    std::vector<ClipDecoder> decoders = BuildClipDecoders(s->clipSpecs, "session " + s->id,
                                                          s->rasterW, s->rasterH, &reuse);
    reuse.clear();
    std::unique_ptr<GpuCompositor> gpu;
    auto pickCompositor = [&] {
        if (s->cpuCompositor || !GpuDrawable(decoders)) gpu.reset();
        else if (!gpu) gpu = std::make_unique<GpuCompositor>();
    };
    pickCompositor();

    // Sized by the composite that fills it: a GPU composite the renderer
    // shares (#1052 b2) never needs the raster in CPU memory.
    std::vector<uint8_t> local;
    const SharedFrame* lastShared = nullptr;   // compared only (hotFrames)
    // #475: recompose is quantized to OUTPUT frame indices, not raw clock
    // deltas. The loop polls every 4ms while the playback clock advances
    // continuously, so a raw |t - lastTime| trigger composited ~250x/sec
    // against a 30fps composition - ~8x redundant full-raster CPU work that
    // mostly re-rendered identical held frames (and hammered the live-filter
    // serve path per composite, not per frame). frameIdx = FrameIdxAt(t, fps)
    // (a floor with float slack) gates recompose to one per output frame;
    // seeks still force a recompose at unchanged t via seekEpoch. The frame
    // is composited at the RAW t, not the quantized boundary, so seek
    // content semantics (at-or-before held-frame selection since #687,
    // transition progress) do not depend on the quantization.
    const double fps = s->fps > 0 ? s->fps : 30.0;
    int64_t lastFrameIdx = INT64_MIN;
    uint64_t lastEpoch = ~0ull;
    // #455 live-filter degrade hysteresis: per-ref cooldown, DecodeLoop-local so
    // it resets on a SetDescriptor restart (fresh compositor = fresh cooldown,
    // matching Mac) yet persists across seeks within one session.
    std::unordered_map<std::string, double> liveCooldown;
    // Paused live-filter retry (core/video/LiveRetryClock.h): live budget
    // timeouts composed by this loop, the filter refs that missed, and the
    // policy. A seek (epoch) or a play starts over; a due retry clears the
    // cooldowns and composes the same time again under the paused budget; a
    // give-up lists the refs in LiveFailedRefs (cleared at the next start
    // over and when the loop ends).
    uint64_t liveMissGen = 0;
    std::vector<std::string> liveMissedRefs;
    LiveRetryClock liveRetry;
    bool wasPlaying = false;
    static const bool s_perf = []() { const char* e = std::getenv("MAGERIE_VIDEO_PERF"); return e && *e; }();
    ComposeCost perf;
    const auto loopStart = std::chrono::steady_clock::now();
    while (s->alive->load()) {
        double t, duration;
        bool playing, onClock;
        {
            std::lock_guard<std::mutex> lk(s->clockMtx);
            t = ComputeTime(*s);
            duration = s->duration;
            playing = s->playing;
            onClock = s->clockMode;
        }
        uint64_t epoch = s->seekEpoch.load();
        const int64_t frameIdx = FrameIdxAt(t, fps);
        // #1053: a video-only SetDescriptor. The clips change in place, on the
        // cursors this loop already holds, and compose as a swap would: fresh
        // cooldowns and retry, at the same time.
        bool respec = false;
        if (s->specsPending.load()) {
            std::vector<ClipSpec> specs;
            {
                std::lock_guard<std::mutex> lk(s->specMtx);
                specs = std::move(s->pendingSpecs);
                s->specsPending.store(false);
            }
            CursorPool held = CursorsOf(decoders);
            decoders = BuildClipDecoders(specs, "session " + s->id, s->rasterW, s->rasterH, &held);
            pickCompositor();
            liveCooldown.clear();
            respec = true;
        }
        // IVideoEngine::RecomposeLive: as a seek to where it stands.
        const bool recompose = s->recomposeLive.exchange(false) && !playing && !onClock && HasLiveClips(decoders);
        if (recompose) liveCooldown.clear();
        if (epoch != lastEpoch || (playing && !wasPlaying) || respec || recompose) {
            liveRetry.Reset();
            liveMissedRefs.clear();
            LiveFailedRefs::Get().Clear(s);
        }
        wasPlaying = playing;
        const double nowSec = std::chrono::duration<double>(std::chrono::steady_clock::now() - loopStart).count();
        // Never on the playback clock (the recorder waits on every frame).
        const LiveRetryClock::Step step = liveRetry.Next(liveMissGen, !playing && !onClock, nowSec);
        const bool retry = step == LiveRetryClock::Step::Retry;
        if (retry) liveCooldown.clear();
        if (step == LiveRetryClock::Step::GiveUp) LiveFailedRefs::Get().Set(s, liveMissedRefs);
        const bool changed = frameIdx != lastFrameIdx || epoch != lastEpoch || retry || respec || recompose;
        if (changed) {
            // #456 replay fix: miss cooldowns are COMPOSITION-TIME keyed
            // (t + 0.5), so after a backward jump (replay seek, loop wrap)
            // a stale expiry sits in the playhead's future and would park
            // the serve for the whole window on every replay - the user
            // sees the transition once, then plain dissolve forever (export
            // unaffected; it never cooldowns). A backward jump is explicit
            // "show me this again", so retry. FORWARD seeks keep their
            // cooldowns - the #455 hysteresis (seek within the window does
            // not re-ask) is pinned behavior. Compared on quantized frame
            // indices (#475): a backward jump within one output frame keeps
            // its cooldowns, which is inside the pinned forward-seek rule.
            if (frameIdx < lastFrameIdx) liveCooldown.clear();
            lastFrameIdx = frameIdx;
            lastEpoch = epoch;
            // The composition's end shows its LAST frame, as on the Mac (#687):
            // a clip's end is exclusive, so composing at t = duration drew
            // nothing, and a paused seek to the end or a finished playback
            // (ComputeTime clamps to duration) sat on black. Compose just
            // inside the end instead; at-or-before selection then holds the
            // last frame. A trailing gap stays a gap.
            const double tc = (duration > 0 && t >= duration - 1e-6) ? std::max(0.0, duration - 1e-4) : t;
            LiveMissReport misses;
            const int liveBudgetMs = liveRetry.Retrying() ? LivePausedBudgetMs() : -1;
            LiveServe live{ &liveCooldown, true, &misses, liveBudgetMs, s->alive };
            ComposeCost cost;
            const auto c0 = std::chrono::steady_clock::now();
            // On the GPU, into a frame the renderer's device opens (#1052 b2),
            // else read back into `local`; on the CPU from here if both fail.
            std::shared_ptr<SharedFrame> shared;
            if (gpu) shared = gpu->ComposeShared(s->rasterW, s->rasterH, s->previewTransparent,
                                                 decoders, s->trackCount, tc, &live, &cost);
            if (gpu && !shared && !gpu->ComposeAt(local, s->rasterW, s->rasterH, s->previewTransparent,
                                                  decoders, s->trackCount, tc, &live, &cost)) gpu.reset();
            if (shared && shared.get() == lastShared) cost.hotFrames = 1;
            lastShared = shared.get();
            if (!gpu) {
                // Clear, then each track bottom-to-top (top wins). Preview
                // sessions clear TRANSPARENT so alpha survives to the
                // checkerboard behind the preview Image; everything else opaque
                // black (#419 V2n). local may hold a swapped-out mailbox buffer
                // (#475 below), so re-size before the clear.
                local.resize((size_t)s->rasterW * s->rasterH * 4);
                const uint8_t clearA = s->previewTransparent ? 0 : 255;
                for (size_t i = 0; i < local.size(); i += 4) {
                    local[i] = 0; local[i + 1] = 0; local[i + 2] = 0; local[i + 3] = clearA;
                }
                CompositeTracksAt(local, s->rasterW, s->rasterH, decoders, s->trackCount,
                                  tc, liveCooldown, /*realtime=*/true, &misses, liveBudgetMs, s->alive, &cost);
            }
            cost.composites = 1;
            cost.gpuComposites = gpu ? 1 : 0;
            cost.composeMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - c0).count();
            {
                std::lock_guard<std::mutex> lk(s->laneCostMtx);
                AddCost(s->laneCost, cost);
            }
            if (s_perf) {
                AddCost(perf, cost);
                if (perf.composites == 60) { PrintCost(s->id, perf); perf = {}; }
            }
            liveMissGen += (uint64_t)misses.timeouts;
            for (const std::string& r : misses.filterRefs) {
                if (std::find(liveMissedRefs.begin(), liveMissedRefs.end(), r) == liveMissedRefs.end())
                    liveMissedRefs.push_back(r);
            }
            std::shared_ptr<SharedFrame> unread;
            {
                // #475: swap, don't copy - the full-raster assignment was an
                // 8MB memcpy per frame at 1080p. The prior mailbox buffer
                // lands in `local`, whose content the next composite clears
                // anyway. frameDirty keeps Tick from reading a stale swap-out.
                // A shared frame Tick never took comes back to be drawn again.
                std::lock_guard<std::mutex> lk(s->frameMtx);
                unread = std::move(s->frameShared);
                if (shared) s->frameShared = std::move(shared);
                else s->frameBgra.swap(local);
                s->frameDirty = true;
                s->mailboxFrameIdx = frameIdx;
            }
            if (unread && gpu) gpu->Reclaim(*unread);
            s->composites.fetch_add(1, std::memory_order_relaxed);
            // A frame waits (visible now the lock is released): Tick uploads
            // it, so wake the loop. A paused session asks for no frames
            // until this says so (WantsTick).
            mainloop::Wake();
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(4));
    }
    if (s->handoffOut) s->handoffOut->Give(CursorsOf(decoders));
    LiveFailedRefs::Get().Clear(s);
}

}  // namespace winvideo
}  // namespace magerie
