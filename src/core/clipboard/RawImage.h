// Raw image bytes another app put on the clipboard (#520). An animated GIF,
// APNG or WebP keeps its frames only when it is pasted byte for byte; the
// platform bitmap a copy also carries is its first frame. Pure functions, so
// both platforms' suites pin them; the Windows reader calls them.
#pragma once

#include <string>
#include <vector>

namespace magerie {
namespace clipboard {

enum class RawImageKind { None, Gif, Png, WebP };

// What the bytes are, by their signature, not the format they came under.
RawImageKind SniffRawImage(const std::string& bytes);

// The candidate to paste: a GIF before a PNG before a WebP (the Mac reader's
// flavour order), each judged by its bytes. -1 when none is one of them.
int PickRawImage(const std::vector<std::string>& candidates);

}  // namespace clipboard
}  // namespace magerie
