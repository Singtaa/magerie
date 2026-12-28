#pragma once

// What every part the bodyPart op builds shares, the Weapon and the body
// parts alike: a part's dials read and written back, and its build into a
// mesh of its own.

#include "json/Json.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <functional>
#include <memory>
#include <string>
#include <vector>

namespace magerie::mesh {

class MeshData;
struct OpOutcome;

/** Marks kSeam on every edge the part's UVs are cut along: an edge whose
 *  two faces give either of its ends a different UV. The designed islands
 *  then read as seams downstream (Unwrap, Pack, Bake, the UV view). A seam
 *  already there stays; an open rim is not marked. */
void MarkUvSeams(MeshData& m);

/** Builds a part alone into an empty mesh holding `mesh`'s next ids, so the
 *  node's last build is never grown on; what it made and its undo go into
 *  `out`. Null when `build` fails. */
std::shared_ptr<MeshData> BuildPart(const MeshData& mesh, OpOutcome& out, const std::function<bool(MeshData&)>& build);

namespace body {

inline std::string Num(double v) {
    char buf[32];
    std::snprintf(buf, sizeof buf, "%.10g", v);
    return buf;
}

inline double Clamp(double v, double lo, double hi) { return std::min(hi, std::max(lo, v)); }

// A part's dials by their settings keys: each key, the member it sets, its
// range; a whole number with choices takes the nearest one. One reader for
// every part, so each says a bad key and a bad value alike.
template <class S> struct RealDial { const char* name; double S::* member; double lo, hi; };
template <class S> struct IntDial { const char* name; int S::* member; int lo, hi; std::vector<int> choices; };

/** Reads `v` (null: the defaults) into `s` from its defaults; `part` names
 *  it in a message ("arm"). False with `error` on a key it has not, or a
 *  value that is not a number. */
template <class S>
bool ReadDials(const json::Value* v, const char* part, const std::vector<RealDial<S>>& reals, const std::vector<IntDial<S>>& ints, S& s, std::string& error) {
    s = S{};
    if (!v || v->IsNull()) return true;
    for (const auto& [key, value] : v->AsObject()) {
        bool known = false;
        for (const RealDial<S>& k : reals) {
            if (key != k.name) continue;
            known = true;
            if (!value.IsNumber() || !std::isfinite(value.AsNumber())) {
                error = std::string("bodyPart: the ") + part + "'s " + key + " is a number, " + Num(k.lo) + " to " + Num(k.hi);
                return false;
            }
            s.*k.member = Clamp(value.AsNumber(), k.lo, k.hi);
        }
        for (const IntDial<S>& k : ints) {
            if (key != k.name) continue;
            known = true;
            if (!value.IsNumber() || !std::isfinite(value.AsNumber())) {
                error = std::string("bodyPart: the ") + part + "'s " + key + " is a whole number, " + std::to_string(k.lo) + " to " + std::to_string(k.hi);
                return false;
            }
            int n = static_cast<int>(std::floor(Clamp(value.AsNumber(), k.lo, k.hi) + 0.5));
            if (!k.choices.empty()) {
                int best = k.choices[0];
                for (int c : k.choices) if (std::abs(c - n) < std::abs(best - n)) best = c;
                n = best;
            }
            s.*k.member = n;
        }
        if (!known) {
            std::string all;
            for (const RealDial<S>& k : reals) all += (all.empty() ? "" : ", ") + std::string(k.name);
            for (const IntDial<S>& k : ints) all += (all.empty() ? "" : ", ") + std::string(k.name);
            error = std::string("bodyPart: the ") + part + " has no setting \"" + key + "\" (its settings: " + all + ")";
            return false;
        }
    }
    return true;
}

/** The dials read back, as the op's facts say them: {"length":1,...}. */
template <class S>
std::string DialsJson(const S& s, const std::vector<RealDial<S>>& reals, const std::vector<IntDial<S>>& ints) {
    std::string out = "{";
    for (const RealDial<S>& k : reals) out += (out.size() > 1 ? "," : "") + json::Quote(k.name) + ":" + Num(s.*k.member);
    for (const IntDial<S>& k : ints) out += (out.size() > 1 ? "," : "") + json::Quote(k.name) + ":" + std::to_string(s.*k.member);
    return out + "}";
}

} // namespace body
} // namespace magerie::mesh
