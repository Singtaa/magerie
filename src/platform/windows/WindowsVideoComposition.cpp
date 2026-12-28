// WindowsVideoComposition.cpp - the descriptor, read and lowered by the shared
// core and adapted to what this engine composes. Split out of
// WindowsVideoEngine.cpp (#819 item 6).

#include "platform/windows/WindowsVideoInternal.h"

namespace magerie {
namespace winvideo {

// ── The composition the engine composes (from the shared core) ─────────

// The descriptor through the shared core (#819, video/Descriptor.h):
// ReadDescriptor + LowerDescriptor decide everything (kinds, gains, the proxy
// preference, sorting, overwrite edits, transition lowering), so playback,
// export and thumbnails share one set of rules with the Mac engine. Lanes are
// dense from 0 (bottom); a clip's id is its index in the lowered video list.
ParsedComposition ParseDescriptor(const std::string& json, bool useProxies) {
    ParsedComposition out;
    Descriptor desc;
    if (!ReadDescriptor(json, desc, out.error)) return out;
    const LoweredComposition low = LowerDescriptor(desc, useProxies, [](const std::string& path) {
        return FileExistsW(OsWidePath(path));
    });
    out.ok = low.ok;
    out.error = low.error;
    out.width = low.width;
    out.height = low.height;
    out.fps = low.fps;
    out.duration = low.duration;
    out.previewTransparent = low.previewTransparent;
    out.cpuCompositor = low.cpuCompositor;
    out.droppedMissingSource = low.droppedMissingSource;
    if (!low.ok) return out;
    for (size_t i = 0; i < low.video.size(); i++) {
        const LoweredVideoClip& v = low.video[i];
        ClipSpec cs;
        cs.path = v.path;
        cs.timelineStart = v.timelineStart;
        cs.duration = v.duration;
        cs.sourceIn = v.sourceIn;
        cs.speed = v.speed;
        cs.trackIndex = v.lane;
        cs.fit = v.fit;
        cs.tx = v.tx; cs.ty = v.ty; cs.scale = v.scale; cs.rotation = v.rotation; cs.opacity = v.opacity;
        cs.fadeInSec = v.fadeInSec;
        cs.fadeOutSec = v.fadeOutSec;
        cs.transitionGraphRef = v.transitionGraphRef;
        cs.transitionStart = v.transitionStart;
        cs.transitionDur = v.transitionDur;
        cs.transitionIncomingClipId = v.transitionIncoming;   // an index into low.video
        cs.clipId = (int)i;
        cs.mattePath = v.mattePath;
        cs.transformKeys = v.transformKeys;
        cs.liveFilter = v.liveFilter;
        out.trackCount = std::max(out.trackCount, v.lane + 1);
        out.videoClips.push_back(std::move(cs));
    }
    for (const LoweredAudioClip& a : low.audio) {
        AudioClipSpec as;
        as.path = a.path;
        as.timelineStart = a.timelineStart;
        as.duration = a.duration;
        as.sourceIn = a.sourceIn;
        as.speed = a.speed;
        as.gain = (float)a.gain;
        as.fadeInSec = a.fadeInSec;
        as.fadeOutSec = a.fadeOutSec;
        as.volumeRamps = a.volumeRamps;
        out.audioClips.push_back(std::move(as));
    }
    return out;
}

// TEST ONLY (#819, IVideoEngineTestHooks::LowerDescriptorForTests): what the engine
// composes, back in the shared model. The compositor draws videoClips by
// trackIndex as they are, and the mix plays audioClips at their gain, so this
// is a copy that pins the adapter above.
LoweredComposition LowerParsedForTests(const ParsedComposition& comp) {
    LoweredComposition out;
    out.ok = comp.ok;
    out.error = comp.error;
    out.width = comp.width;
    out.height = comp.height;
    out.fps = comp.fps;
    out.duration = comp.duration;
    out.previewTransparent = comp.previewTransparent;
    out.cpuCompositor = comp.cpuCompositor;
    out.droppedMissingSource = comp.droppedMissingSource;
    for (const ClipSpec& c : comp.videoClips) {
        LoweredVideoClip v;
        v.lane = c.trackIndex;
        v.path = c.path;
        v.mattePath = c.mattePath;
        v.timelineStart = c.timelineStart;
        v.duration = c.duration;
        v.sourceIn = c.sourceIn;
        v.speed = c.speed;
        v.fit = c.fit;
        v.tx = c.tx;
        v.ty = c.ty;
        v.scale = c.scale;
        v.rotation = c.rotation;
        v.opacity = c.opacity;
        v.fadeInSec = c.fadeInSec;
        v.fadeOutSec = c.fadeOutSec;
        v.transformKeys = c.transformKeys;
        v.liveFilter = c.liveFilter;
        v.transitionGraphRef = c.transitionGraphRef;
        v.transitionStart = c.transitionStart;
        v.transitionDur = c.transitionDur;
        v.transitionIncoming = c.transitionIncomingClipId;
        v.clipId = c.clipId;
        out.video.push_back(std::move(v));
    }
    for (const AudioClipSpec& c : comp.audioClips) {
        LoweredAudioClip a;
        a.path = c.path;
        a.timelineStart = c.timelineStart;
        a.duration = c.duration;
        a.sourceIn = c.sourceIn;
        a.speed = c.speed;
        a.gain = c.gain;
        a.fadeInSec = c.fadeInSec;
        a.fadeOutSec = c.fadeOutSec;
        a.volumeRamps = c.volumeRamps;
        out.audio.push_back(std::move(a));
    }
    NormalizeLowered(out);
    return out;
}

}  // namespace winvideo
}  // namespace magerie
