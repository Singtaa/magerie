#include "mesh/MeshLoops.h"

#include <algorithm>
#include <cmath>

namespace magerie::mesh {

namespace {

double Wrap(double d) { while (d < 0) d += 360; while (d >= 360) d -= 360; return d; }

} // namespace

std::vector<std::vector<int32_t>> ZipLoops(const PartLoop& a, const PartLoop& b) {
    const int na = static_cast<int>(a.vert.size()), nb = static_cast<int>(b.vert.size());
    // Both from the points nearest one turn, rising once round.
    int startB = 0;
    double best = 1e9;
    for (int j = 0; j < nb; ++j) {
        const double off = std::fabs(Wrap(b.phi[static_cast<size_t>(j)] - a.phi[0] + 180) - 180);
        if (off < best) { best = off; startB = j; }
    }
    std::vector<double> pa(static_cast<size_t>(na)), pb(static_cast<size_t>(nb));
    for (int i = 0; i < na; ++i) pa[static_cast<size_t>(i)] = a.phi[0] + Wrap(a.phi[static_cast<size_t>(i)] - a.phi[0]);
    const double b0 = a.phi[0] + Wrap(b.phi[static_cast<size_t>(startB)] - a.phi[0] + 180) - 180;
    std::vector<int32_t> vb(static_cast<size_t>(nb));
    for (int j = 0; j < nb; ++j) {
        const int k = (startB + j) % nb;
        vb[static_cast<size_t>(j)] = b.vert[static_cast<size_t>(k)];
        pb[static_cast<size_t>(j)] = b0 + Wrap(b.phi[static_cast<size_t>(k)] - b.phi[static_cast<size_t>(startB)]);
    }
    auto ta = [&](int i) { return i == na ? pa[0] + 360 : pa[static_cast<size_t>(i)]; };
    auto tb = [&](int j) { return j == nb ? pb[0] + 360 : pb[static_cast<size_t>(j)]; };
    std::vector<std::vector<int32_t>> faces;
    int i = 0, j = 0;
    while (i < na || j < nb) {
        bool stepA = true, stepB = true;
        if (i == na) stepA = false;
        else if (j == nb) stepB = false;
        else {
            const double nextA = ta(i + 1), nextB = tb(j + 1);
            const bool quad = std::fabs(nextA - nextB) < std::min(std::fabs(nextA - tb(j)), std::fabs(nextB - ta(i)));
            if (!quad) {
                stepA = nextA < nextB;
                stepB = !stepA;
            }
        }
        std::vector<int32_t> f{a.vert[static_cast<size_t>(i % na)]};
        if (stepA) f.push_back(a.vert[static_cast<size_t>((i + 1) % na)]);
        if (stepB) f.push_back(vb[static_cast<size_t>((j + 1) % nb)]);
        f.push_back(vb[static_cast<size_t>(j % nb)]);
        i += stepA ? 1 : 0;
        j += stepB ? 1 : 0;
        faces.push_back(std::move(f));
    }
    return faces;
}

} // namespace magerie::mesh
