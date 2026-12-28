#pragma once

// CanvasRecorder's internals, shared by the files that define its members:
// CanvasRecorder.cpp and CanvasRecorderMirror.cpp (the mirror, #1141). Not
// for use outside them.

#include <atomic>
#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

namespace magerie::recorder {

// Test switches (CanvasRecorder::Set*ForTests), defined in CanvasRecorder.cpp.
extern std::atomic<bool> g_maskedPatches;
extern std::atomic<bool> g_mirrorOffMain;

// CaptureStats counters the mirror bumps, defined in CanvasRecorder.cpp.
extern std::atomic<uint64_t> g_mainTileHashes;
extern std::atomic<uint64_t> g_refusedTileSeeds;
extern std::atomic<uint64_t> g_tileCopies;
extern std::atomic<uint64_t> g_tileCopyBytes;
extern std::atomic<uint64_t> g_mainMirrorWrites;
extern std::atomic<uint64_t> g_mainMirrorBytes;

// A w x h RGBA8 patch's bytes.
inline size_t PatchBytes(int32_t w, int32_t h) {
    return static_cast<size_t>(w) * static_cast<size_t>(h) * 4;
}

// The frame hash from its tile digests in row order (CanvasRecorderMirror.cpp).
std::string CombineTileDigests(uint32_t w, uint32_t h, const std::vector<std::string>& digests);

} // namespace magerie::recorder
