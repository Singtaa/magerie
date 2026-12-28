// A headless export's video file (core/record/VideoFileWriter.h). Windows has
// no headless export yet (the Mac's is AppleVideoFileWriter.mm, AVAssetWriter;
// a Media Foundation sink writer fed offline would be its twin), so there is
// no writer: OffscreenTakeVideo::Start says so.

#include "record/VideoFileWriter.h"

namespace magerie {

std::unique_ptr<IVideoFileWriter> CreateVideoFileWriter() {
    return nullptr;
}

}  // namespace magerie
