#pragma once

// A drag from another app over the window (a Finder file on its way to the
// board), as the platform's drag destination sees it. While it runs the OS
// owns the pointer: the app gets no pointer events, and the OS draws the
// cursor (the arrow and the operation's badge), the dragged items' images
// and their count. Record Mode records it from here so a replay's video can
// draw what the OS drew (docs/design/record-mode.md, "A drag from another
// app"). The drop itself still comes through App::OnFileDrop.

#include <cstdint>
#include <string>
#include <vector>

namespace magerie {

// One dragged item's image where the OS draws it, relative to the pointer.
struct ExternalDragImage {
    std::vector<uint8_t> rgba;  // straight alpha, row-major, top row first
    int width = 0, height = 0;  // pixels
    float x = 0, y = 0;         // its top left, points from the pointer
    float w = 0, h = 0;         // its size in points
};

struct ExternalDrag {
    enum class Phase { Enter, Move, Exit };
    Phase phase = Phase::Enter;
    float x = 0, y = 0;  // the pointer, window points
    // The operation the window answered, which picks the OS's badge:
    // "copy" (the green plus), "link" (the curved arrow), "move" or
    // "generic" (the arrow alone), "none" (the drop is refused).
    std::string op = "none";
    int count = 0;  // items the drop would take (the count badge)
    // Enter only: the items' images, at most kMaxImages.
    std::vector<ExternalDragImage> images;
    static constexpr int kMaxImages = 8;
};

}  // namespace magerie
