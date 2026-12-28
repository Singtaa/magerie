#pragma once

// A PNG-sequence export's frames (#879). Each frame is written under a temp
// name beside its destination ("<frame>.png.tmp"), and only a finished export
// puts them in place, each with IFileSystem::PublishFile (#872). A cancel or
// a failed frame discards the temps alone, so the previous export's frames
// stay as they were. Both engines write through it (AppleVideoEngine,
// WindowsVideoExport).

#include <string>
#include <vector>

namespace magerie {

class FrameSequence {
public:
    // `outPath` is the base the person chose: "<dir>/<name>.png" (a trailing
    // ".png" in any case) gives frames "<dir>/<name>_00001.png" and on.
    explicit FrameSequence(const std::string& outPath);

    // Where the next frame is written while the export runs. Recorded at
    // once, so Discard also removes a frame whose write failed part-way.
    std::string NextTempPath();

    size_t Count() const { return _frames.size(); }

    // Remove every temp written: the destination is left as it was.
    void Discard();

    struct Published {
        std::string firstKeptAside;   // "" when every frame is at its name
        int failed = 0;               // frames whose temp was gone
    };
    // Put every frame in place. A name that cannot be replaced (a folder, a
    // file another program holds) is left as it was and the new frame is kept
    // beside it, as PublishFile does for one file.
    Published Publish();

private:
    std::string _base;                  // outPath without ".png"
    std::vector<std::string> _frames;   // final paths, in order
};

}  // namespace magerie
