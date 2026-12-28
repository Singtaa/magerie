#include "mesh/MeshSides.h"

#include "json/Json.h"
#include "mesh/MeshRig.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <limits>

namespace magerie::mesh {

namespace {

char OtherSide(char c) {
    switch (c) {
        case 'L': return 'R';
        case 'R': return 'L';
        case 'l': return 'r';
        case 'r': return 'l';
        default: return '\0';
    }
}

bool Separator(char c) { return c == '.' || c == '_' || c == '-' || c == ' ' || c == ':'; }
bool Digit(char c) { return c >= '0' && c <= '9'; }
bool Lower(char c) { return c >= 'a' && c <= 'z'; }

} // namespace

std::string MirrorName(const std::string& name) {
    static const std::pair<const char*, const char*> kWords[] = {{"Left", "Right"}, {"left", "right"}, {"LEFT", "RIGHT"}};
    std::string out;
    bool swapped = false;
    for (size_t i = 0; i < name.size();) {
        bool hit = false;
        for (const auto& [a, b] : kWords) {
            for (const auto& [from, to] : {std::pair<const char*, const char*>{a, b}, {b, a}}) {
                const size_t n = std::char_traits<char>::length(from);
                if (name.compare(i, n, from) == 0) {
                    out += to;
                    i += n;
                    hit = swapped = true;
                    break;
                }
            }
            if (hit) break;
        }
        if (!hit) out += name[i++];
    }
    if (swapped) return out;
    // Side tokens: a run between separators (or an end) that is a side
    // letter and digits, in a name of more than one run.
    std::string s = name;
    bool several = false;
    for (char c : name) several = several || Separator(c);
    if (several) {
        for (size_t i = 0; i < s.size();) {
            if (Separator(s[i])) {
                ++i;
                continue;
            }
            size_t j = i;
            while (j < s.size() && !Separator(s[j])) ++j;
            bool side = OtherSide(s[i]) != '\0';
            for (size_t k = i + 1; k < j && side; ++k) side = Digit(s[k]);
            if (side) {
                s[i] = OtherSide(s[i]);
                swapped = true;
            }
            i = j;
        }
        if (swapped) return s;
    }
    // A capital side letter ending a camel-case name: ThighL.
    const size_t n = name.size();
    if (n >= 3 && (name[n - 1] == 'L' || name[n - 1] == 'R') && (Lower(name[n - 2]) || Digit(name[n - 2]))) {
        s = name;
        s[n - 1] = OtherSide(name[n - 1]);
        return s;
    }
    return name;
}

JointPairs PairJoints(const Rig& rig, int axis) {
    JointPairs out;
    const size_t count = rig.joints.size();
    out.twin.resize(count);
    for (size_t j = 0; j < count; ++j) out.twin[j] = static_cast<uint16_t>(j);
    std::vector<char> paired(count, 0);
    // By name.
    for (size_t j = 0; j < count; ++j) {
        if (paired[j]) continue;
        const std::string other = MirrorName(rig.joints[j].name);
        if (other == rig.joints[j].name) continue;
        const int32_t t = rig.JointIndex(other);
        if (t < 0 || static_cast<size_t>(t) == j || paired[static_cast<size_t>(t)]) continue;
        out.twin[j] = static_cast<uint16_t>(t);
        out.twin[static_cast<size_t>(t)] = static_cast<uint16_t>(j);
        paired[j] = paired[static_cast<size_t>(t)] = 1;
        out.byName += 2;
    }
    // The tolerance: a share of the skeleton's size.
    double lo[3] = {0, 0, 0}, hi[3] = {0, 0, 0};
    for (size_t j = 0; j < count; ++j)
        for (int a = 0; a < 3; ++a) {
            const double v = rig.joints[j].at[a];
            lo[a] = j == 0 ? v : std::min(lo[a], v);
            hi[a] = j == 0 ? v : std::max(hi[a], v);
        }
    const double size = std::max({hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]});
    out.tolerance = std::max(1e-4, size * 0.002);
    const double tol2 = out.tolerance * out.tolerance;
    // By place, among the rest: the nearest to the mirror, both ways.
    auto nearest = [&](size_t j) {
        double best = std::numeric_limits<double>::max();
        int32_t at = -1;
        for (size_t k = 0; k < count; ++k) {
            if (paired[k] || k == j) continue;
            double d2 = 0;
            for (int a = 0; a < 3; ++a) {
                const double m = a == axis ? -rig.joints[j].at[a] : rig.joints[j].at[a];
                d2 += (m - rig.joints[k].at[a]) * (m - rig.joints[k].at[a]);
            }
            if (d2 < best) {
                best = d2;
                at = static_cast<int32_t>(k);
            }
        }
        return best <= tol2 ? at : -1;
    };
    for (size_t j = 0; j < count; ++j) {
        if (paired[j] || std::fabs(rig.joints[j].at[axis]) > out.tolerance) continue;
        paired[j] = 1;
        ++out.centre;
    }
    for (size_t j = 0; j < count; ++j) {
        if (paired[j]) continue;
        const int32_t k = nearest(j);
        if (k < 0 || nearest(static_cast<size_t>(k)) != static_cast<int32_t>(j)) continue;
        out.twin[j] = static_cast<uint16_t>(k);
        out.twin[static_cast<size_t>(k)] = static_cast<uint16_t>(j);
        paired[j] = paired[static_cast<size_t>(k)] = 1;
        out.byPosition += 2;
    }
    for (size_t j = 0; j < count; ++j) {
        if (paired[j]) continue;
        ++out.unpaired;
        out.unpairedNames.push_back(rig.joints[j].name);
    }
    return out;
}

std::string JointPairsJson(const JointPairs& pairs) {
    std::string names = "[";
    for (size_t i = 0; i < pairs.unpairedNames.size() && i < 20; ++i)
        names += (i ? "," : "") + json::Quote(pairs.unpairedNames[i]);
    char tol[32];
    std::snprintf(tol, sizeof tol, "%.6g", pairs.tolerance);
    return "\"pairs\":{\"byName\":" + std::to_string(pairs.byName) + ",\"byPosition\":" + std::to_string(pairs.byPosition) +
           ",\"centre\":" + std::to_string(pairs.centre) + ",\"unpaired\":" + std::to_string(pairs.unpaired) +
           ",\"unpairedNames\":" + names + "],\"tolerance\":" + tol + "}";
}

} // namespace magerie::mesh
