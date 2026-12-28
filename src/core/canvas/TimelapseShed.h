#pragma once

// TimelapseShed: the regions of timelapse captures shed at the capture
// memory ceiling (#921), canvas space, disjoint. A later capture over a
// region grows to cover it, so the replay resyncs there exactly; regions
// elsewhere stay owed. Kept a few apart, not one box: one box over distant
// strokes nears the whole canvas, and every capture grown to it sheds too.

#include <cstddef>
#include <cstdint>
#include <vector>

namespace magerie {

class TimelapseShed {
public:
    struct Rect { int32_t x0 = 0, y0 = 0, x1 = 0, y1 = 0; };

    bool Empty() const { return _rects.empty(); }
    size_t Size() const { return _rects.size(); }
    const Rect& Oldest() const { return _rects.front(); }
    void Clear() { _rects.clear(); }

    // Grows `box` over every region it overlaps, until none more does.
    void Grow(Rect& box) const;
    // Drops the regions `box` overlaps: a capture of `box` covered them.
    void DropWithin(const Rect& box);
    // Adds a grown `box`. Past kMax, the pair whose union adds the least
    // area merges.
    void Add(Rect box);

private:
    static constexpr size_t kMax = 8;
    std::vector<Rect> _rects;
};

} // namespace magerie
