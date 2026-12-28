#pragma once

// A composition descriptor as written (#819): the JSON contract
// VideoCompositionDesc of js/src/video/types.ts, field for field, before any
// rule is applied. Absent fields hold the contract's defaults, so a reader
// only fills what it finds. LowerDescriptor turns it into what plays
// (LoweredComposition.h).

#include "video/LoweredComposition.h"

#include <functional>
#include <string>
#include <string_view>
#include <vector>

namespace magerie {

struct DescriptorSourceRef {
    std::string path;
    std::string proxyPath;     // empty = none
    std::string mattePath;     // empty = opaque
};

struct DescriptorRampPoint { double t = 0, v = 1; };

struct DescriptorTransformKey {
    double t = 0, x = 0, y = 0, scale = 1, rotation = 0, opacity = 1;
};

struct DescriptorFilter {
    std::string ref;
    bool enabled = true;
};

struct DescriptorClip {
    bool hasSourceRef = false;
    DescriptorSourceRef sourceRef;
    std::string kind;          // "video" | "audio" | "" (absent: the track's, else video)
    double timelineStart = 0;
    double duration = 0;
    double sourceIn = 0;
    double speed = 1;
    double volume = 1;
    bool muted = false;
    bool audioEnabled = true;
    std::string fit = "fit";
    double tx = 0, ty = 0, scale = 1, rotation = 0, opacity = 1;
    double fadeInSec = 0;
    double fadeOutSec = 0;
    std::vector<DescriptorRampPoint> volumeRamps;
    std::vector<DescriptorTransformKey> transformKeys;
    std::string liveFilter;    // raw token (tests); `filters` replaces it when it has enabled refs
    bool hasFilters = false;
    std::vector<DescriptorFilter> filters;
    // transitionOut: type "dissolve" | "custom" (custom needs graphRef); other
    // types are ignored (a hard cut).
    std::string transitionType;
    double transitionDurationSec = 0;
    std::string transitionGraphRef;
};

struct DescriptorTrack {
    std::string kind;          // legacy: "audio" makes a kind-less clip audio
    std::vector<DescriptorClip> clips;
};

struct Descriptor {
    double width = 0;
    double height = 0;
    double fps = 30;
    double duration = 0;
    bool previewTransparent = false;   // __previewTransparent (#419 V2n)
    bool forceCustomCompositor = false; // __forceCustomCompositor (test only, Mac)
    bool cpuCompositor = false;         // __cpuCompositor (test only, Windows #1052)
    // The video's own filter steps (#1060): a filter fed a video adds one.
    // They run on every video clip, after the clip's own.
    std::vector<DescriptorFilter> filters;
    std::vector<DescriptorTrack> tracks;
};

// Reads descriptor JSON (DescriptorRead.cpp). False with `error` set when the
// text is not JSON (the byte offset is in the message) or not an object.
// Fields of the wrong type read as absent.
bool ReadDescriptor(std::string_view json, Descriptor& out, std::string& error);

// What plays (DescriptorLowering.cpp, #819). The rules, from the JS model
// (js/src/video/timelineOps.ts and the timeline executor), decided on #819:
//   - Source: an existing proxy when `useProxies` (a session), else the
//     original; a clip whose resolved file does not exist is left out (a
//     video clip left out so sets droppedMissingSource). A missing matte
//     file composites the clip opaque.
//   - Kind: the clip's own; a kind-less clip takes its track's legacy kind,
//     else video. A video clip composites, and its embedded sound plays unless
//     its audioEnabled is false; an audio clip sounds (audioEnabled is a
//     video-clip field and is ignored on audio clips). Muted silences.
//   - Volume and envelope points clamp to [0, 2]; envelope points and
//     transform keys sort by time; key opacity clamps to [0, 1].
//   - A track sorts by start. Where a clip starts before an earlier one on the
//     same track ends, the covered part of the earlier clip is gone, picture
//     and sound (an overwrite edit); a remainder past the later clip's end
//     plays after it.
//   - A junction dissolve or custom transition lowers to a tail of the
//     outgoing clip on a lane just below its own (opaque picture, sound
//     fading out over T) plus a fade-in of T on the incoming clip, picture
//     and sound; T is capped at the incoming clip's duration.
// The result is NormalizeLowered. `fileExists` answers for resolved paths.
LoweredComposition LowerDescriptor(const Descriptor& desc, bool useProxies,
                                   const std::function<bool(const std::string&)>& fileExists);

}  // namespace magerie
