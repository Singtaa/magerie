#include "video/EditListStamps.h"

#include <algorithm>
#include <cmath>

namespace magerie::editlist {

std::optional<double> StampOffsetSec(double firstStampSec, const Edits& e) {
    // Under a millisecond there is nothing to tell apart, or to hear.
    if (!(e.skipSec >= 1e-3)) return 0.0;
    // A resampled stamp is up to 0.7 ms off, a movie timescale rounds to 1 ms.
    const double slack = std::min(e.skipSec / 4, 0.005);
    const auto is = [&](double stampSec) { return std::fabs(firstStampSec - (e.emptySec + stampSec)) <= slack; };
    // Taken off. A piece inside the skip then comes stamped at the start, or
    // (after an empty entry, where there is room for it) before it.
    if (is(e.firstSec - e.skipSec) || is(std::max(0.0, e.firstSec - e.skipSec))) return 0.0;
    if (is(e.firstSec)) return e.skipSec;
    if (is(e.firstSec + e.skipSec)) return 2 * e.skipSec;
    return std::nullopt;
}

} // namespace magerie::editlist
