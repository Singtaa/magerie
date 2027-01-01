#pragma once

// A track's edit list against the timestamps a platform reader hands out
// (#1536). An MP4 track names what its presentation skips at the start (an
// AAC encoder's priming; the two frames a B-frame film's first picture sits
// into the file; a trim) as its edit list's media time, and a real delay as
// an empty entry before it. What the reader did with the skip is read from
// its first stamp, never from the system's version. Measured on two PCs, 30
// Dec 2026: Media Foundation on Windows 11 (22631) takes the skip off. On
// Windows 10 (19045) it ADDS it, so sound and picture came two skips late,
// at every start and loop join and in every export; but in a file with a delay
// Windows 10 takes it off too.
//
// Pure, so the cases run without a PC (js/tests/edit-list-stamps.test.tsx).
// The Windows engine's PlacedAudioReader and VideoReader are the users;
// AVFoundation does this itself.

#include <optional>

namespace magerie::editlist {

// What a track's edit list says, in seconds.
struct Edits {
    double skipSec = 0;     // the media time the presentation starts at
    double emptySec = 0;    // the empty entry before it: a delay that stays
    double firstSec = 0;    // where the track's first piece lies in the file
};

// Seconds to take off every stamp to get presentation time, from the stamp of
// the track's first piece, read from the file's start: 0 when the reader took
// the skip off already, one skip when it left the stamps as the pieces lie in
// the file, two when it added it. nullopt: the stamp is none of these, so
// nothing may be changed.
//
// Sound begins at the file's start, inside the skip, where the first two both
// read 0; that counts as taken off.
std::optional<double> StampOffsetSec(double firstStampSec, const Edits& edits);

} // namespace magerie::editlist
