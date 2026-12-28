// MAGERIE_PRESENT_STATS=1: each Present's result and the gaps between
// presents, printed at shutdown (the hidden-test-window A/B). Split out of
// D2DRenderer.cpp, which is at its size cap. And FrameStatisticsLive (#1305).

#include "platform/windows/D2DRenderer.h"
#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <cstdlib>

namespace magerie {

static bool PresentStatsWanted() {
    static const bool on = [] { const char* v = std::getenv("MAGERIE_PRESENT_STATS"); return v && v[0] == '1'; }();
    return on;
}

void D2DRenderer::NotePresent(HRESULT hr) {
    if (!PresentStatsWanted()) return;
    auto& s = _presentStats;
    if (hr == S_OK) ++s.ok;
    else if (hr == DXGI_STATUS_OCCLUDED) ++s.occluded;
    else ++s.other;
    const auto now = std::chrono::high_resolution_clock::now();
    if (s.last.time_since_epoch().count() != 0)
        s.gapsUs.push_back((uint32_t)std::min<int64_t>(std::chrono::duration_cast<std::chrono::microseconds>(now - s.last).count(), UINT32_MAX));
    s.last = now;
}

void D2DRenderer::PrintPresentStats() {
    if (!PresentStatsWanted()) return;
    auto g = _presentStats.gapsUs;
    std::sort(g.begin(), g.end());
    auto at = [&g](double q) { return g.empty() ? 0u : g[std::min(g.size() - 1, (size_t)(q * g.size()))]; };
    fprintf(stderr, "[present-stats] presents ok=%llu occluded=%llu other=%llu; gap us p50=%u p95=%u p99=%u max=%u (n=%zu)\n",
            (unsigned long long)_presentStats.ok, (unsigned long long)_presentStats.occluded, (unsigned long long)_presentStats.other,
            at(0.5), at(0.95), at(0.99), g.empty() ? 0u : g.back(), g.size());
}

bool D2DRenderer::FrameStatisticsLive(int* lag) const {
    *lag = -1;
    if (!_swapChain) return false;
    UINT last = 0;
    DXGI_FRAME_STATISTICS st{};
    if (FAILED(_swapChain->GetLastPresentCount(&last)) || FAILED(_swapChain->GetFrameStatistics(&st))) return false;
    *lag = static_cast<int>(last - st.PresentCount);
    return *lag >= 0 && *lag <= 3;
}

} // namespace magerie
