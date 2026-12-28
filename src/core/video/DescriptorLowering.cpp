#include "video/Descriptor.h"

#include <algorithm>
#include <cmath>

namespace magerie {

namespace {

constexpr double kEps = 1e-6;          // clips exactly touching are not overlapping
constexpr double kJunctionEps = 1e-4;  // a flush next clip, across JSON doubles

// One clip after its fields are resolved, before the lowering places it.
struct Placed {
    int clipId = -1;
    bool isAudio = false;
    std::string path;
    std::string mattePath;
    double start = 0, duration = 0, sourceIn = 0, speed = 1;
    double volume = 1;
    bool muted = false;
    bool audioEnabled = true;
    std::string fit;
    double tx = 0, ty = 0, scale = 1, rotation = 0, opacity = 1;
    double fadeInSec = 0, fadeOutSec = 0;
    std::vector<std::pair<double, double>> volumeRamps;
    std::vector<std::array<double, 6>> transformKeys;
    std::string liveFilter;
    double transitionSec = 0;          // requested junction transition, 0 = none
    std::string transitionGraph;       // non-empty = custom
    double End() const { return start + duration; }
};

double Clamp(double v, double lo, double hi) { return std::max(lo, std::min(hi, v)); }

// The enabled refs, newline-joined after what the token already holds.
void AppendFilters(std::string& token, const std::vector<DescriptorFilter>& filters) {
    for (const DescriptorFilter& f : filters) {
        if (!f.enabled || f.ref.empty()) continue;
        if (!token.empty()) token += "\n";
        token += f.ref;
    }
}

// The descriptor clip as it plays, or false when it does not play at all;
// `missingSource` says it was left out because its file does not exist.
bool Resolve(const DescriptorClip& c, const std::string& trackKind, bool useProxies,
             const std::function<bool(const std::string&)>& fileExists, Placed& p, bool& missingSource) {
    missingSource = false;
    if (!c.hasSourceRef) return false;
    if (c.duration <= 0 || c.speed <= 0) return false;
    p.isAudio = c.kind == "audio" || (c.kind.empty() && trackKind == "audio");
    const DescriptorSourceRef& s = c.sourceRef;
    if (useProxies && !s.proxyPath.empty() && fileExists(s.proxyPath)) p.path = s.proxyPath;
    else if (!s.path.empty() && fileExists(s.path)) p.path = s.path;
    else { missingSource = true; return false; }
    if (!s.mattePath.empty() && fileExists(s.mattePath)) p.mattePath = s.mattePath;
    p.start = c.timelineStart;
    p.duration = c.duration;
    p.sourceIn = c.sourceIn;
    p.speed = c.speed;
    p.volume = Clamp(c.volume, 0, 2);
    p.muted = c.muted;
    p.audioEnabled = c.audioEnabled;
    p.fit = c.fit;
    p.tx = c.tx; p.ty = c.ty; p.scale = c.scale; p.rotation = c.rotation; p.opacity = c.opacity;
    p.fadeInSec = c.fadeInSec;
    p.fadeOutSec = c.fadeOutSec;
    for (const DescriptorRampPoint& r : c.volumeRamps) p.volumeRamps.push_back({ r.t, Clamp(r.v, 0, 2) });
    std::sort(p.volumeRamps.begin(), p.volumeRamps.end());
    for (const DescriptorTransformKey& k : c.transformKeys)
        p.transformKeys.push_back({ k.t, k.x, k.y, k.scale, k.rotation, Clamp(k.opacity, 0, 1) });
    std::stable_sort(p.transformKeys.begin(), p.transformKeys.end(),
                     [](const std::array<double, 6>& a, const std::array<double, 6>& b) { return a[0] < b[0]; });
    p.liveFilter = c.liveFilter;
    if (c.hasFilters) {
        std::string joined;
        AppendFilters(joined, c.filters);
        if (!joined.empty()) p.liveFilter = std::move(joined);
    }
    if (c.transitionType == "dissolve") {
        p.transitionSec = std::max(0.0, c.transitionDurationSec);
    } else if (c.transitionType == "custom" && !c.transitionGraphRef.empty()) {
        p.transitionSec = std::max(0.0, c.transitionDurationSec);
        p.transitionGraph = c.transitionGraphRef;
    }
    return true;
}

// The part of `p` over [from, to) of its own timeline span: source, envelope
// and keys shift with it. A cut edge is a hard cut, so the fade on that side
// goes; a transition stays with the segment that keeps the original end.
Placed Segment(const Placed& p, double from, double to) {
    Placed s = p;
    const double shift = from - p.start;
    s.start = from;
    s.duration = to - from;
    s.sourceIn = p.sourceIn + shift * p.speed;
    for (auto& r : s.volumeRamps) r.first -= shift;
    for (auto& k : s.transformKeys) k[0] -= shift;
    if (from > p.start + kEps) s.fadeInSec = 0;
    if (to < p.End() - kEps) { s.fadeOutSec = 0; s.transitionSec = 0; s.transitionGraph.clear(); }
    s.fadeInSec = std::min(s.fadeInSec, s.duration);
    s.fadeOutSec = std::min(s.fadeOutSec, s.duration);
    return s;
}

// A track's clips in start order with every overlap resolved as an overwrite
// edit: a clip that starts inside an earlier one removes the covered part.
std::vector<Placed> OverwriteTrack(std::vector<Placed> clips, int& nextClipId) {
    std::stable_sort(clips.begin(), clips.end(), [](const Placed& a, const Placed& b) { return a.start < b.start; });
    std::vector<Placed> placed;
    for (Placed& n : clips) {
        std::vector<Placed> kept;
        for (Placed& s : placed) {
            if (n.start >= s.End() - kEps || n.End() <= s.start + kEps) { kept.push_back(std::move(s)); continue; }
            if (n.start > s.start + kEps) kept.push_back(Segment(s, s.start, n.start));
            if (n.End() < s.End() - kEps) {
                Placed rest = Segment(s, n.End(), s.End());
                rest.clipId = nextClipId++;
                kept.push_back(std::move(rest));
            }
        }
        kept.push_back(std::move(n));
        placed = std::move(kept);
    }
    std::stable_sort(placed.begin(), placed.end(), [](const Placed& a, const Placed& b) { return a.start < b.start; });
    return placed;
}

LoweredVideoClip ToVideo(const Placed& p, int lane) {
    LoweredVideoClip v;
    v.lane = lane;
    v.path = p.path;
    v.mattePath = p.mattePath;
    v.timelineStart = p.start;
    v.duration = p.duration;
    v.sourceIn = p.sourceIn;
    v.speed = p.speed;
    v.fit = p.fit;
    v.tx = p.tx; v.ty = p.ty; v.scale = p.scale; v.rotation = p.rotation; v.opacity = p.opacity;
    v.fadeInSec = p.fadeInSec;
    v.fadeOutSec = p.fadeOutSec;
    v.transformKeys = p.transformKeys;
    v.liveFilter = p.liveFilter;
    v.clipId = p.clipId;
    return v;
}

// The clip's sound, or false when it makes none.
bool ToAudio(const Placed& p, LoweredAudioClip& a) {
    if (!p.isAudio && !p.audioEnabled) return false;
    a.path = p.path;
    a.timelineStart = p.start;
    a.duration = p.duration;
    a.sourceIn = p.sourceIn;
    a.speed = p.speed;
    a.gain = p.muted ? 0.0 : p.volume;
    a.fadeInSec = p.fadeInSec;
    a.fadeOutSec = p.fadeOutSec;
    if (!p.muted) a.volumeRamps = p.volumeRamps;
    return a.gain > 0.0 || !a.volumeRamps.empty();
}

}  // namespace

LoweredComposition LowerDescriptor(const Descriptor& desc, bool useProxies,
                                   const std::function<bool(const std::string&)>& fileExists) {
    LoweredComposition out;
    out.width = (int)desc.width;
    out.height = (int)desc.height;
    out.fps = desc.fps;
    out.duration = desc.duration;
    out.previewTransparent = desc.previewTransparent;
    out.cpuCompositor = desc.cpuCompositor;
    if (out.width <= 0 || out.height <= 0) {
        out.error = "descriptor has no raster size";
        return out;
    }

    // Resolve every clip, then each track's overwrite edits. Ids are parse
    // order; a remainder split off by an overwrite takes a fresh one.
    std::vector<std::vector<Placed>> tracks;
    int nextClipId = 0;
    for (const DescriptorTrack& t : desc.tracks) {
        std::vector<Placed> clips;
        for (const DescriptorClip& c : t.clips) {
            Placed p;
            bool missing = false;
            if (!Resolve(c, t.kind, useProxies, fileExists, p, missing)) {
                if (missing && !p.isAudio) out.droppedMissingSource = true;
                continue;
            }
            if (!p.isAudio) AppendFilters(p.liveFilter, desc.filters);
            p.clipId = nextClipId++;
            clips.push_back(std::move(p));
        }
        tracks.push_back(std::move(clips));
    }
    for (auto& clips : tracks) clips = OverwriteTrack(std::move(clips), nextClipId);

    // Lanes: track ti composites at 2*ti + 1, its transition tails at 2*ti, so
    // a tail sits just below its own lane and above every lane under it.
    for (size_t ti = 0; ti < tracks.size(); ti++) {
        const std::vector<Placed>& clips = tracks[ti];
        const int lane = 2 * (int)ti + 1;
        std::vector<size_t> videoIdx;
        for (size_t i = 0; i < clips.size(); i++) if (!clips[i].isAudio) videoIdx.push_back(i);

        std::vector<double> fadeInFloor(clips.size(), 0.0);   // raised by an incoming transition
        for (size_t i : videoIdx) {
            const Placed& a = clips[i];
            if (a.transitionSec <= kEps) continue;
            const Placed* b = nullptr;
            size_t bi = 0;
            for (size_t j : videoIdx) {
                if (j != i && std::fabs(clips[j].start - a.End()) <= kJunctionEps) { b = &clips[j]; bi = j; break; }
            }
            if (!b) continue;
            const double T = std::min(a.transitionSec, b->duration);
            if (T <= kEps) continue;
            Placed tail = a;
            tail.start = a.End();
            tail.duration = T;
            tail.sourceIn = a.sourceIn + a.duration * a.speed;
            tail.fadeInSec = 0;
            tail.fadeOutSec = 0;
            tail.clipId = nextClipId++;
            LoweredVideoClip tv = ToVideo(tail, lane - 1);
            if (!a.transitionGraph.empty()) {
                tv.transitionGraphRef = a.transitionGraph;
                tv.transitionStart = a.End();
                tv.transitionDur = T;
                tv.transitionIncoming = b->clipId;
            }
            out.video.push_back(std::move(tv));
            tail.fadeOutSec = T;   // the sound fades out; the picture stays opaque
            LoweredAudioClip ta;
            if (ToAudio(tail, ta)) out.audio.push_back(std::move(ta));
            fadeInFloor[bi] = std::max(fadeInFloor[bi], T);
        }
        for (size_t i = 0; i < clips.size(); i++) {
            Placed p = clips[i];
            p.fadeInSec = std::max(p.fadeInSec, fadeInFloor[i]);
            if (!p.isAudio) out.video.push_back(ToVideo(p, lane));
            LoweredAudioClip a;
            if (ToAudio(p, a)) out.audio.push_back(std::move(a));
        }
    }

    out.ok = true;
    NormalizeLowered(out);
    return out;
}

}  // namespace magerie
