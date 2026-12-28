// The conform's finger fit (Digits.h).
#include "mesh/retarget/Digits.h"

#include <algorithm>
#include <cmath>
#include <utility>

namespace magerie::mesh::retarget {

namespace {

V3 Minus(const V3& a, const V3& b) { return {a[0] - b[0], a[1] - b[1], a[2] - b[2]}; }
double DotOf(const V3& a, const V3& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
V3 CrossOf(const V3& a, const V3& b) { return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]}; }
V3 UnitOf(const V3& v) {
    const double n = std::sqrt(DotOf(v, v));
    return n > 1e-12 ? V3{v[0] / n, v[1] / n, v[2] / n} : V3{0, 0, 0};
}

// The eigenvectors of a symmetric 3x3 (Jacobi), largest eigenvalue first;
// `values` the eigenvalues in that order.
std::array<V3, 3> Axes(double a[3][3], std::array<double, 3>* values = nullptr) {
    double v[3][3] = {{1, 0, 0}, {0, 1, 0}, {0, 0, 1}};
    for (int sweep = 0; sweep < 50; ++sweep) {
        const double off = std::fabs(a[0][1]) + std::fabs(a[0][2]) + std::fabs(a[1][2]);
        if (off < 1e-30) break;
        for (int p = 0; p < 2; ++p) {
            for (int q = p + 1; q < 3; ++q) {
                if (std::fabs(a[p][q]) < 1e-300) continue;
                const double theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
                const double t = (theta >= 0 ? 1.0 : -1.0) / (std::fabs(theta) + std::sqrt(theta * theta + 1));
                const double c = 1 / std::sqrt(t * t + 1), s = t * c;
                for (int k = 0; k < 3; ++k) {
                    const double akp = a[k][p], akq = a[k][q];
                    a[k][p] = c * akp - s * akq;
                    a[k][q] = s * akp + c * akq;
                }
                for (int k = 0; k < 3; ++k) {
                    const double apk = a[p][k], aqk = a[q][k];
                    a[p][k] = c * apk - s * aqk;
                    a[q][k] = s * apk + c * aqk;
                }
                for (int k = 0; k < 3; ++k) {
                    const double vkp = v[k][p], vkq = v[k][q];
                    v[k][p] = c * vkp - s * vkq;
                    v[k][q] = s * vkp + c * vkq;
                }
            }
        }
    }
    int order[3] = {0, 1, 2};
    std::sort(order, order + 3, [&](int x, int y) { return a[x][x] > a[y][y]; });
    std::array<V3, 3> out;
    for (int i = 0; i < 3; ++i) out[static_cast<size_t>(i)] = V3{v[0][order[i]], v[1][order[i]], v[2][order[i]]};
    if (values) for (int i = 0; i < 3; ++i) (*values)[static_cast<size_t>(i)] = a[order[i]][order[i]];
    return out;
}

// The spread of points about their mean.
std::array<V3, 3> AxesOf(const std::vector<V3>& points, V3& mean, std::array<double, 3>* values = nullptr) {
    mean = {0, 0, 0};
    for (const V3& p : points) for (size_t k = 0; k < 3; ++k) mean[k] += p[k] / static_cast<double>(points.size());
    double c[3][3] = {};
    for (const V3& p : points) {
        const V3 d = Minus(p, mean);
        for (int i = 0; i < 3; ++i) for (int j = 0; j < 3; ++j) c[i][j] += d[static_cast<size_t>(i)] * d[static_cast<size_t>(j)];
    }
    return Axes(c, values);
}

double WeightOn(const Weights4& w, size_t joint) {
    double s = 0;
    for (int k = 0; k < 4; ++k) if (w.joint[k] == joint) s += w.weight[k];
    return s;
}

} // namespace

DigitFit FitDigits(const std::vector<int32_t>& parents, const std::vector<bool>& eligible, const std::vector<bool>& ownSkin, const std::vector<float>& rest,
                   const std::vector<bool>& shown, const std::vector<std::array<int32_t, 2>>& edges, const std::vector<Weights4>& weights,
                   std::vector<V3>& places) {
    DigitFit out;
    const size_t nj = parents.size();
    out.joint.assign(places.size(), false);
    std::vector<std::vector<size_t>> children(nj);
    for (size_t j = 0; j < nj; ++j) if (parents[j] >= 0 && eligible[j]) children[static_cast<size_t>(parents[j])].push_back(j);
    // A chain down from `c`: one eligible child a joint, ending at a leaf.
    const auto chainFrom = [&](size_t c) {
        std::vector<size_t> chain{c};
        while (!children[chain.back()].empty()) {
            if (children[chain.back()].size() > 1) return std::vector<size_t>{};
            chain.push_back(children[chain.back()][0]);
        }
        return chain.size() >= 2 ? chain : std::vector<size_t>{};
    };
    const size_t nv = std::min(rest.size() / 3, weights.size());
    const auto at = [&](size_t v) { return V3{rest[v * 3], rest[v * 3 + 1], rest[v * 3 + 2]}; };
    const auto isShown = [&](size_t v) { return v >= shown.size() || shown[v]; };
    for (size_t h = 0; h < nj; ++h) {
        std::vector<std::vector<size_t>> digits;
        for (size_t c : children[h]) {
            std::vector<size_t> chain = chainFrom(c);
            if (!chain.empty()) digits.push_back(std::move(chain));
        }
        if (digits.size() < 3) continue;
        out.chains += static_cast<uint32_t>(digits.size());
        // A vertex's weight on each digit, and on the hand with all of them.
        std::vector<std::vector<double>> onDigit(digits.size(), std::vector<double>(nv, 0));
        std::vector<double> onHand(nv, 0);
        for (size_t v = 0; v < nv; ++v) {
            onHand[v] = WeightOn(weights[v], h);
            for (size_t d = 0; d < digits.size(); ++d) {
                for (size_t j : digits[d]) onDigit[d][v] += WeightOn(weights[v], j);
            }
        }
        // Each digit's own vertices, their middle and the line they run on.
        struct Line {
            bool ok = false;
            std::vector<V3> points;
            V3 centre{0, 0, 0}, along{0, 0, 0};
        };
        std::vector<Line> lines(digits.size());
        for (size_t d = 0; d < digits.size(); ++d) {
            const std::vector<size_t>& chain = digits[d];
            Line& line = lines[d];
            // A digit whose skin it shares with another (a mitten's four
            // knuckles from one finger bone) has no skin of its own to fit.
            if (!ownSkin[chain[0]]) continue;
            for (size_t v = 0; v < nv; ++v) if (isShown(v) && onDigit[d][v] >= 0.5) line.points.push_back(at(v));
            if (line.points.size() < 3) continue;
            std::array<double, 3> spread{};
            line.along = AxesOf(line.points, line.centre, &spread)[0];
            if (DotOf(line.along, Minus(line.centre, places[h])) < 0) line.along = V3{-line.along[0], -line.along[1], -line.along[2]};
            // A digit is longer than it is wide, and runs the way its
            // chain does: else its skin says nothing of its line.
            const V3 chainWay = UnitOf(Minus(places[chain.back()], places[chain[0]]));
            line.ok = spread[0] >= 2 * spread[1] && DotOf(line.along, chainWay) >= 0.5;
        }
        // The hand's flat, from its digits: across them (the spread of their
        // middles) and down them (their lines together); its normal runs from
        // the palm to the back. A hand's own skin does not say it: a round
        // wrist is as thick as it is wide.
        // A digit off the others' way (a thumb, 30 degrees or more) is left
        // out of it.
        V3 down{0, 0, 0};
        for (const Line& line : lines) if (line.ok) for (size_t k = 0; k < 3; ++k) down[k] += line.along[k];
        down = UnitOf(down);
        std::vector<V3> middles;
        V3 way{0, 0, 0};
        for (const Line& line : lines) {
            if (!line.ok || DotOf(line.along, down) < std::cos(30 * 3.14159265358979323846 / 180)) continue;
            middles.push_back(line.centre);
            for (size_t k = 0; k < 3; ++k) way[k] += line.along[k];
        }
        down = UnitOf(way);
        V3 palmNormal{0, 0, 1};
        if (middles.size() >= 2) {
            V3 mean;
            const V3 across = AxesOf(middles, mean)[0];
            palmNormal = UnitOf(CrossOf(UnitOf(down), across));
        }
        for (size_t d = 0; d < digits.size(); ++d) {
            const std::vector<size_t>& chain = digits[d];
            if (!lines[d].ok || DotOf(palmNormal, palmNormal) < 0.5) {
                out.skipped.push_back(static_cast<int32_t>(chain[0]));
                continue;
            }
            const std::vector<V3>& ownPoints = lines[d].points;
            const V3 centre = lines[d].centre, along = lines[d].along;
            V3 normal = Minus(palmNormal, V3{along[0] * DotOf(palmNormal, along), along[1] * DotOf(palmNormal, along), along[2] * DotOf(palmNormal, along)});
            if (std::sqrt(DotOf(normal, normal)) < 0.3) normal = CrossOf(along, std::fabs(along[0]) < 0.9 ? V3{1, 0, 0} : V3{0, 1, 0});
            normal = UnitOf(normal);
            const V3 side = UnitOf(CrossOf(along, normal));
            const auto coords = [&](const V3& p) {
                const V3 r = Minus(p, centre);
                return V3{DotOf(r, along), DotOf(r, side), DotOf(r, normal)};
            };
            // The digit's sides, a quarter of its width wider each way: the
            // band its cross sections are taken in.
            double sideLo = 1e300, sideHi = -1e300, tip = -1e300;
            for (const V3& p : ownPoints) {
                const V3 q = coords(p);
                sideLo = std::min(sideLo, q[1]);
                sideHi = std::max(sideHi, q[1]);
                tip = std::max(tip, q[0]);
            }
            const double width = std::max(sideHi - sideLo, 1e-6);
            sideLo -= 0.25 * width;
            sideHi += 0.25 * width;
            // The knuckle: the middle of the ring where the digit's own skin
            // meets the hand's, the hand's vertices on an edge with the
            // digit's own (another digit's knuckle aside). Read from the skin,
            // not down the digit's line: a finger curls from its knuckle.
            bool haveKnuckle = false;
            V3 knuckle{0, 0, 0};
            {
                std::vector<char> mine(nv, 0);
                for (size_t v = 0; v < nv; ++v) mine[v] = isShown(v) && onDigit[d][v] >= 0.5;
                std::vector<char> meets(nv, 0);
                for (const auto& e : edges) {
                    if (e[0] < 0 || e[1] < 0 || static_cast<size_t>(e[0]) >= nv || static_cast<size_t>(e[1]) >= nv) continue;
                    const size_t a = static_cast<size_t>(e[0]), b = static_cast<size_t>(e[1]);
                    if (mine[a] && !mine[b]) meets[b] = 1;
                    if (mine[b] && !mine[a]) meets[a] = 1;
                }
                V3 sum{0, 0, 0};
                size_t count = 0;
                for (size_t v = 0; v < nv; ++v) {
                    if (!meets[v] || !isShown(v) || onHand[v] <= 0) continue;
                    bool others = false;
                    for (size_t e = 0; e < digits.size() && !others; ++e) others = e != d && onDigit[e][v] > onHand[v];
                    if (others) continue;
                    for (size_t c = 0; c < 3; ++c) sum[c] += at(v)[c];
                    ++count;
                }
                if (count >= 3) {
                    for (size_t c = 0; c < 3; ++c) knuckle[c] = sum[c] / static_cast<double>(count);
                    haveKnuckle = true;
                }
            }
            // Each joint's station along the digit.
            std::vector<double> station(chain.size());
            bool atTip = false;
            for (size_t k = 0; k < chain.size(); ++k) {
                const size_t before = k == 0 ? h : chain[k - 1], self = chain[k];
                const double floorShare = k == 0 ? 0.1 : 0.15;
                double sum = 0, mass = 0, carried = 0;
                for (size_t v = 0; v < nv; ++v) {
                    if (!isShown(v)) continue;
                    const double a = WeightOn(weights[v], before), b = WeightOn(weights[v], self);
                    carried += b;
                    if (a < floorShare || b < floorShare) continue;
                    const double m = std::min(a, b);
                    sum += m * coords(at(v))[0];
                    mass += m;
                }
                if (k == 0 && haveKnuckle) station[k] = coords(knuckle)[0];
                else if (mass > 0) station[k] = sum / mass;
                else if (k + 1 == chain.size() && k > 0 && carried == 0) {
                    station[k] = tip;
                    atTip = true;
                } else station[k] = coords(places[self])[0];
            }
            // Stations run toward the tip, else the evidence is not a digit's.
            bool ordered = true;
            for (size_t k = 1; k < chain.size(); ++k) if (!(station[k] > station[k - 1])) ordered = false;
            if (!ordered) {
                out.skipped.push_back(static_cast<int32_t>(chain[0]));
                continue;
            }
            // The middle of the cross section at a station: between the
            // digit's (and the hand's) back and front, and between its sides,
            // over the vertices near that station.
            const double length = std::max(tip - station[0], 1e-6);
            // The digit's own vertices first; where it has none near (a
            // knuckle whose skin is the hand's), the hand's with them.
            const auto middleAt = [&](double s) {
                const std::array<std::pair<double, bool>, 4> passes{{{0.15, false}, {0.15, true}, {0.3, true}, {0.6, true}}};
                for (const auto& [reach, withHand] : passes) {
                    double lo1 = 1e300, hi1 = -1e300, lo2 = 1e300, hi2 = -1e300;
                    size_t n = 0;
                    for (size_t v = 0; v < nv; ++v) {
                        if (!isShown(v) || (withHand ? onHand[v] + onDigit[d][v] : onDigit[d][v]) < 0.5) continue;
                        // Another digit's skin (its own knuckle on the hand) is not this one's.
                        bool others = false;
                        for (size_t e = 0; e < digits.size() && !others; ++e) others = e != d && onDigit[e][v] > onDigit[d][v];
                        if (others) continue;
                        const V3 q = coords(at(v));
                        if (std::fabs(q[0] - s) > reach * length || q[1] < sideLo || q[1] > sideHi) continue;
                        lo1 = std::min(lo1, q[1]);
                        hi1 = std::max(hi1, q[1]);
                        lo2 = std::min(lo2, q[2]);
                        hi2 = std::max(hi2, q[2]);
                        ++n;
                    }
                    if (n >= 2) return std::array<double, 2>{(lo1 + hi1) / 2, (lo2 + hi2) / 2};
                }
                return std::array<double, 2>{0, 0};
            };
            ++out.fitted;
            if (atTip) ++out.tips;
            for (size_t k = 0; k < chain.size(); ++k) {
                const std::array<double, 2> m = middleAt(station[k]);
                V3 p;
                for (size_t c = 0; c < 3; ++c) p[c] = centre[c] + station[k] * along[c] + m[0] * side[c] + m[1] * normal[c];
                if (k == 0 && haveKnuckle) p = knuckle;
                const V3 moved = Minus(p, places[chain[k]]);
                const double by = std::sqrt(DotOf(moved, moved));
                // A joint already within a quarter of the digit's width of
                // its place stays: a rig that fits its fingers is left alone.
                if (by <= 0.25 * width) continue;
                places[chain[k]] = p;
                if (by > 1e-4) {
                    ++out.moved;
                    out.joint[chain[k]] = true;
                }
                if (by > out.worst) {
                    out.worst = by;
                    out.worstJoint = static_cast<int32_t>(chain[k]);
                }
            }
        }
    }
    return out;
}

} // namespace magerie::mesh::retarget
