#include "video/FrameSequence.h"

#include "fs/FileSystem.h"

#include <cctype>
#include <cstdio>
#include <variant>

namespace magerie {

namespace {

std::string TempPathFor(const std::string& framePath) {
    return framePath + ".tmp";
}

}  // namespace

FrameSequence::FrameSequence(const std::string& outPath) : _base(outPath) {
    if (_base.size() > 4) {
        std::string tail = _base.substr(_base.size() - 4);
        for (char& c : tail) c = (char)std::tolower((unsigned char)c);
        if (tail == ".png") _base.resize(_base.size() - 4);
    }
}

std::string FrameSequence::NextTempPath() {
    char name[32];
    snprintf(name, sizeof(name), "_%05zu.png", _frames.size() + 1);
    _frames.push_back(_base + name);
    return TempPathFor(_frames.back());
}

void FrameSequence::Discard() {
    IFileSystem& fs = GetFileSystem();
    for (const std::string& frame : _frames) {
        const std::string tmp = TempPathFor(frame);
        if (fs.Exists(tmp)) fs.Delete(tmp);
    }
    _frames.clear();
}

FrameSequence::Published FrameSequence::Publish() {
    IFileSystem& fs = GetFileSystem();
    Published out;
    for (const std::string& frame : _frames) {
        auto published = fs.PublishFile(TempPathFor(frame), frame);
        const auto* p = std::get_if<PublishOutcome>(&published);
        if (!p) { out.failed++; continue; }
        if (p->keptAside && out.firstKeptAside.empty()) out.firstKeptAside = p->path;
    }
    return out;
}

}  // namespace magerie
