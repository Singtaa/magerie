#include "clipboard/RawImage.h"

#include <cstring>

namespace magerie {
namespace clipboard {

namespace {

bool StartsWith(const std::string& bytes, size_t at, const char* sig, size_t n) {
    return bytes.size() >= at + n && std::memcmp(bytes.data() + at, sig, n) == 0;
}

// Lower is pasted first.
int Rank(RawImageKind kind) {
    switch (kind) {
        case RawImageKind::Gif: return 0;
        case RawImageKind::Png: return 1;
        case RawImageKind::WebP: return 2;
        case RawImageKind::None: break;
    }
    return -1;
}

}  // namespace

RawImageKind SniffRawImage(const std::string& bytes) {
    if (StartsWith(bytes, 0, "GIF87a", 6) || StartsWith(bytes, 0, "GIF89a", 6)) return RawImageKind::Gif;
    if (StartsWith(bytes, 0, "\x89PNG\r\n\x1a\n", 8)) return RawImageKind::Png;
    if (StartsWith(bytes, 0, "RIFF", 4) && StartsWith(bytes, 8, "WEBP", 4)) return RawImageKind::WebP;
    return RawImageKind::None;
}

int PickRawImage(const std::vector<std::string>& candidates) {
    int best = -1;
    int bestRank = 0;
    for (size_t i = 0; i < candidates.size(); i++) {
        const int rank = Rank(SniffRawImage(candidates[i]));
        if (rank < 0) continue;
        if (best < 0 || rank < bestRank) {
            best = static_cast<int>(i);
            bestRank = rank;
        }
    }
    return best;
}

}  // namespace clipboard
}  // namespace magerie
