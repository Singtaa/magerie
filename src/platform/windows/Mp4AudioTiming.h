#pragma once

// Where an MP4/MOV/M4A audio track's presentation starts and ends, read from
// the container (no decode). AAC encoders prepend priming samples (the
// encoder delay, 1024 to 2112) and append padding to fill the last frame; a
// file says which samples are real in one of two ways:
//
//   - an audio edit list (elst) whose media time skips the priming, with a
//     duration that stops before the padding (ffmpeg, most muxers). Media
//     Foundation already applies the media time to the timestamps it hands
//     out, so only the end is left to us.
//   - an iTunSMPB tag (" 00000000 <delay> <padding> <length>", hex, in
//     samples), Apple's gapless metadata for .m4a. Media Foundation ignores
//     it, so both the start and the end are ours to apply.
//
// AVFoundation honours both on the Mac; the Windows engine reads this and
// places decoded audio by presentation time, so a clip has no priming
// silence at its start, after a seek, or at a loop's wrap.

#include <limits>
#include <string>

namespace magerie {

struct Mp4AudioTiming {
    // Seconds to subtract from Media Foundation's audio timestamps to get
    // presentation time: the iTunSMPB delay, or 0 (an edit list's media time
    // is already applied by MF).
    double startOffsetSec = 0.0;
    // Presentation end in seconds (the padding trimmed off), or infinity when
    // the file says nothing.
    double endSec = std::numeric_limits<double>::infinity();
    // The end came from an iTunSMPB tag. Media Foundation's duration then
    // still counts the priming and padding, so a probe corrects it.
    bool fromItunSmpb = false;
};

// Reads the first audio track's timing. Returns the defaults for a file that
// is not ISO-BMFF, has no audio track, or signals nothing.
Mp4AudioTiming ReadMp4AudioTiming(const std::wstring& path);

}  // namespace magerie
