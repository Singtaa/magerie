#pragma once

// Where an MP4/MOV/M4A file's sound and picture start and end, read from the
// container (no decode). A track's edit list names what its presentation skips
// and a delay before it. Media Foundation takes the skip off the timestamps it
// hands out on Windows 11 and mostly adds it on Windows 10 (#1536), so this reads it
// and the readers decide from their first timestamp (video/EditListStamps.h).
//
// Sound: AAC encoders prepend priming samples (the
// encoder delay, 1024 to 2112) and append padding to fill the last frame; a
// file says which samples are real in one of two ways:
//
//   - an audio edit list (elst) whose media time skips the priming, with a
//     duration that stops before the padding (ffmpeg, most muxers). The end
//     is ours to apply on every Windows.
//   - an iTunSMPB tag (" 00000000 <delay> <padding> <length>", hex, in
//     samples), Apple's gapless metadata for .m4a. Media Foundation ignores
//     it, so both the start and the end are ours to apply.
//
// AVFoundation honours both on the Mac; the Windows engine reads this and
// places decoded audio by presentation time, so a clip has no priming
// silence at its start, after a seek, or at a loop's wrap.

#include "video/EditListStamps.h"

#include <limits>
#include <string>

namespace magerie {

struct Mp4AudioTiming {
    // Seconds to subtract from Media Foundation's audio timestamps to get
    // presentation time: the iTunSMPB delay, else 0.
    double startOffsetSec = 0.0;
    // What the track's edit list skips and delays (nothing with an iTunSMPB
    // tag, or with more than one media entry).
    editlist::Edits edits;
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

// Reads the first video track's edits, with the same defaults.
editlist::Edits ReadMp4PictureEdits(const std::wstring& path);

}  // namespace magerie
