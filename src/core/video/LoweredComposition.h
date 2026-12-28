#pragma once

// A composition descriptor after parsing and transition lowering: what the
// compositor draws and the mixer plays, in one platform-neutral model (#819).
//
// LowerDescriptor (Descriptor.h) produces it, and both engines compose from it
// (ParseDescriptor in AppleVideoEngine.mm and WindowsVideoEngine.cpp adapt it).
// Each engine also reports what it would play in this model through
// IVideoEngineTestHooks::LowerDescriptorForTests, so js/tests/video-descriptor-parity
// can feed both the same descriptors and compare.
//
// Rules folded in (what plays, not how it was spelled):
//   - video: the clips that composite, with the fades the compositor applies
//     (a dissolve tail's video stays opaque, so its video fades are 0);
//   - audio: the clips that sound, with the gain they play at (muted, or a
//     video clip whose audio is off, does not sound and is not listed).
// NormalizeLowered then puts both engines' output in one order: lanes dense
// from 0 (bottom), video by lane then start, audio by start, and a custom
// transition's incoming clip as an index into `video`.

#include <array>
#include <string>
#include <utility>
#include <vector>

namespace magerie {

struct LoweredVideoClip {
    int lane = 0;                  // composite order, 0 = bottom
    std::string path;              // resolved source (proxy when preferred)
    std::string mattePath;         // luma-matte sibling; empty = opaque
    double timelineStart = 0;
    double duration = 0;
    double sourceIn = 0;
    double speed = 1;
    std::string fit = "fit";
    double tx = 0, ty = 0, scale = 1, rotation = 0, opacity = 1;
    double fadeInSec = 0;          // opacity ramps the compositor applies
    double fadeOutSec = 0;
    std::vector<std::array<double, 6>> transformKeys;   // [t, x, y, scale, rotation, opacity]
    std::string liveFilter;
    // A custom transition's tail: the pair is served over
    // [transitionStart, transitionStart + transitionDur).
    std::string transitionGraphRef;
    double transitionStart = 0;
    double transitionDur = 0;
    // Before NormalizeLowered: the incoming clip's clipId. After: its index
    // in LoweredComposition::video. -1 = none.
    int transitionIncoming = -1;
    int clipId = -1;               // engine pairing key; -1 after normalizing
};

struct LoweredAudioClip {
    std::string path;
    double timelineStart = 0;
    double duration = 0;
    double sourceIn = 0;
    double speed = 1;
    double gain = 1;               // flat gain; ignored where volumeRamps is set
    double fadeInSec = 0;
    double fadeOutSec = 0;
    std::vector<std::pair<double, double>> volumeRamps;   // clip-relative (t, gain)
};

struct LoweredComposition {
    bool ok = false;
    std::string error;
    int width = 0;
    int height = 0;
    double fps = 30;
    double duration = 0;
    bool previewTransparent = false;
    bool cpuCompositor = false;   // Descriptor's (test only, Windows #1052)
    // A video clip was left out because its source file does not exist, so an
    // export with no video left can say the source is missing (#449 leg 3).
    bool droppedMissingSource = false;
    std::vector<LoweredVideoClip> video;
    std::vector<LoweredAudioClip> audio;
};

// Drops silent audio, renumbers lanes densely, sorts both lists and maps
// transitionIncoming from a clipId to an index (see the header comment).
void NormalizeLowered(LoweredComposition& comp);

}  // namespace magerie
