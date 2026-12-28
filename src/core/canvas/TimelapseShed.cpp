#include "canvas/TimelapseShed.h"

#include <algorithm>

namespace magerie {

namespace {

bool Overlaps(const TimelapseShed::Rect& a, const TimelapseShed::Rect& b) {
    return a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
}

void Unite(TimelapseShed::Rect& a, const TimelapseShed::Rect& b) {
    a.x0 = std::min(a.x0, b.x0); a.y0 = std::min(a.y0, b.y0);
    a.x1 = std::max(a.x1, b.x1); a.y1 = std::max(a.y1, b.y1);
}

int64_t Area(const TimelapseShed::Rect& r) {
    return int64_t(r.x1 - r.x0) * int64_t(r.y1 - r.y0);
}

} // namespace

void TimelapseShed::Grow(Rect& box) const {
    for (bool grew = true; grew;) {
        grew = false;
        for (const Rect& r : _rects) {
            if (!Overlaps(box, r)) continue;
            if (r.x0 < box.x0 || r.y0 < box.y0 || r.x1 > box.x1 || r.y1 > box.y1) {
                Unite(box, r);
                grew = true;
            }
        }
    }
}

void TimelapseShed::DropWithin(const Rect& box) {
    _rects.erase(std::remove_if(_rects.begin(), _rects.end(),
                                [&](const Rect& r) { return Overlaps(box, r); }),
                 _rects.end());
}

void TimelapseShed::Add(Rect box) {
    DropWithin(box);
    _rects.push_back(box);
    while (_rects.size() > kMax) {
        size_t bi = 0, bj = 1;
        int64_t best = -1;
        for (size_t i = 0; i < _rects.size(); i++) {
            for (size_t j = i + 1; j < _rects.size(); j++) {
                Rect u = _rects[i];
                Unite(u, _rects[j]);
                const int64_t cost = Area(u) - Area(_rects[i]) - Area(_rects[j]);
                if (best < 0 || cost < best) { best = cost; bi = i; bj = j; }
            }
        }
        Rect u = _rects[bi];
        Unite(u, _rects[bj]);
        _rects.erase(_rects.begin() + static_cast<std::ptrdiff_t>(bj));
        _rects.erase(_rects.begin() + static_cast<std::ptrdiff_t>(bi));
        Grow(u);
        DropWithin(u);
        _rects.push_back(u);
    }
}

} // namespace magerie
