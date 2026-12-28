// The sequential frame reader (#440): a bake reads a video forward, frame by
// frame, through one of these. Private to the Apple video engine
// (platform/apple/shared), which keeps the readers by id. Objective-C++ only.
// Contract, threading and the decode bound (#1091): AppleVideoFrameReader.mm.
#pragma once

#include <functional>
#include <memory>
#include <string>

namespace magerie {
class TaskQueue;
class TextureRegistry;

namespace avf {

struct FrameReader;

// MAIN. A reader on the file's video, decoding at most maxDim on the longest
// edge (0 = full res); null when the file has no readable video track.
std::shared_ptr<FrameReader> OpenFrameReader(const std::string& path, int maxDim);
// MAIN. IVideoEngine::ReadFrameUpTo for one reader: onDone runs on the main
// thread with a texture id (the caller owns one ref) and its size, or "" for
// no frame. Reads run one at a time, in the order issued.
void ReadFrameUpTo(const std::shared_ptr<FrameReader>& fr, double timeSec, TaskQueue& queue,
                   TextureRegistry* textures, std::function<void(const std::string&, int, int)> onDone);
// MAIN. Stops the reader; the caller then drops its ref.
void CloseFrameReader(FrameReader& fr);
// MAIN. Why the reader answers no frame for good, "" while it serves.
std::string FrameReaderFailure(const FrameReader& fr);
// TEST ONLY (IVideoEngineTestHooks::FailFrameReadsForTests).
void FailFrameReadsForTests(int afterFrames);

}  // namespace avf
}  // namespace magerie
