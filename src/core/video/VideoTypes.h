#pragma once

#include <string>

namespace magerie {

// Result of probing a media container's metadata.
struct VideoSourceInfo {
    bool ok = false;
    std::string error;        // set when !ok ("file not found", "no video track", ...)
    double duration = 0.0;    // seconds
    double fps = 0.0;         // nominal frame rate
    int width = 0;            // coded pixel dimensions (pre-rotation)
    int height = 0;
    int rotation = 0;         // display rotation from container metadata: 0/90/180/270
    bool hasAudio = false;
    std::string codec;        // e.g. "avc1", "hvc1"
};

// Snapshot of a playback session, polled by JS for transport UI.
struct VideoSessionStatus {
    bool ok = false;          // false = unknown session id
    double time = 0.0;        // current position, seconds
    double duration = 0.0;    // composition length, seconds
    bool playing = false;
    int width = 0;            // composition raster size
    int height = 0;
    std::string textureId;    // TextureRegistry id the session renders into
    // Debug (#475): frames landed in the session texture since it opened: a
    // test checks playback recomposes once per output frame, not per clock
    // poll, and tells a composite from the blank a session opens with. Both
    // engines report it; -1 = no such session (the JS binding omits it).
    long long composeCount = -1;
    // Debug: the volume the OS reports for this session's sound output stream
    // (1 = full), while one is open. -1 when there is none, and on an engine
    // that does not report it (Apple); the JS binding omits the field then.
    // Windows test and golden-path runs play at a -160 dB stream volume
    // (MAGERIE_MUTE_OUTPUT), and a test reads it here.
    double outputVolume = -1;
    // Playback clock override only (PlaybackClockOverrideMs): true while the
    // frame for the CURRENT clock has not landed in the session texture yet.
    // Always false with the override off.
    bool clockPending = false;
    // Why the session's sound stopped for good ("" while it plays, and on an
    // engine that does not report it): its decoder did not answer within
    // audioread's bound (#1094, Windows: for good), or a read is past that
    // bound now (#1099, Mac: the sound joins if it returns). The JS binding
    // omits it when "".
    std::string soundFailure;
    // Why the session's picture stopped ("" while it reads, and on an engine
    // that does not report it): its frame reader failed every try (#1476,
    // Mac). A seek, an edit, a play or a pause tries again. The JS binding
    // omits it when "".
    std::string frameFailure;
    // Mac: a frame for where the session stands is still being read, so its
    // composeCount or frameFailure can still change while it is paused.
    bool reading = false;
};

} // namespace magerie
