#pragma once

#include "renderer/IRenderer.h"

#include <chrono>
#include <cstdint>
#include <cstdio>
#include <cstdlib>

namespace magerie::renderprofile {

// A frame render's breakdown by element kind (#1116), for MAGERIE_RENDER_PROFILE=1.
// Each element kind's Render opens a Scope; a kind's time is its SELF time
// (the scope's time minus the scopes nested in it), so the kinds add up to
// the draw walk. SceneRenderer times the frame's three phases around it, and
// App::Render prints one [RENDER-PROFILE] line per frame it would print a
// [RENDER-SPIKE] line for (every frame when MAGERIE_UPDATE_SPIKE_US is unset).
//
// Off, a Scope is one load and a branch. On, it reads the clock twice per
// element, so the profile's own cost is in its numbers: use it to find where a
// frame goes, and the [RENDER-SPIKE] line (profile off) to time a fix.
// Main thread only, like the draw walk.

enum class Kind : int {
    Box, Text, TextInput, Image, Path, Icon, Grid, Ruler, PixelGrid, Terminal, Spreadsheet, Other,
    Count,
};

inline const char* KindName(Kind k) {
    static const char* const names[] = {
        "box", "text", "textInput", "image", "path", "icon", "grid", "ruler", "pixelGrid", "terminal", "spreadsheet", "other",
    };
    return names[static_cast<int>(k)];
}

inline bool Enabled() {
    static const bool s_on = []() {
        const char* env = std::getenv("MAGERIE_RENDER_PROFILE");
        return env && *env && *env != '0';
    }();
    return s_on;
}

inline int64_t NowNs() {
    return std::chrono::duration_cast<std::chrono::nanoseconds>(
        std::chrono::steady_clock::now().time_since_epoch()).count();
}

struct Frame {
    int64_t selfNs[static_cast<int>(Kind::Count)] = {};
    int count[static_cast<int>(Kind::Count)] = {};
    // SceneRenderer's phases: BeginFrame (frame slot wait, drawable, buffer
    // pool), the element walk, EndFrame (the last flushes, commit).
    int64_t beginNs = 0, walkNs = 0, endNs = 0;
};

// The frame being drawn, and the time of the scopes nested in the open one.
inline Frame g_frame;
inline int64_t g_childNs = 0;

inline void BeginFrame() {
    g_frame = Frame();
    g_childNs = 0;
}

class Scope {
public:
    explicit Scope(Kind kind) : _on(Enabled()) {
        if (!_on) return;
        _kind = kind;
        _savedChildNs = g_childNs;
        g_childNs = 0;
        _startNs = NowNs();
    }
    ~Scope() {
        if (!_on) return;
        const int64_t inclusive = NowNs() - _startNs;
        const int k = static_cast<int>(_kind);
        g_frame.selfNs[k] += inclusive - g_childNs;
        g_frame.count[k]++;
        g_childNs = _savedChildNs + inclusive;
    }
    Scope(const Scope&) = delete;
    Scope& operator=(const Scope&) = delete;

private:
    bool _on;
    Kind _kind = Kind::Other;
    int64_t _startNs = 0;
    int64_t _savedChildNs = 0;
};

// The [RENDER-PROFILE] line for the frame just drawn: the phases, each kind's
// count and self time, and the renderer's batch flushes by type (a textured
// flush binds one texture, so textured= is the texture binds).
inline void Print(int64_t renderUs, const RenderStats& stats) {
    const auto ms = [](int64_t ns) { return static_cast<double>(ns) / 1e6; };
    char kinds[1024];
    int at = 0;
    kinds[0] = '\0';
    for (int k = 0; k < static_cast<int>(Kind::Count) && at < static_cast<int>(sizeof(kinds)); ++k) {
        if (!g_frame.count[k]) continue;
        at += snprintf(kinds + at, sizeof(kinds) - at, " %s=%d/%.2fms", KindName(static_cast<Kind>(k)), g_frame.count[k], ms(g_frame.selfNs[k]));
    }
    fprintf(stderr, "[RENDER-PROFILE] render=%lldus begin=%.2fms walk=%.2fms end=%.2fms |%s | draws=%d regular=%d sdf=%d gradient=%d textured=%d vertices=%d clips=%d\n",
            static_cast<long long>(renderUs), ms(g_frame.beginNs), ms(g_frame.walkNs), ms(g_frame.endNs), kinds,
            stats.drawCalls, stats.drawCallsRegular, stats.drawCallsSDF, stats.drawCallsGradient, stats.drawCallsTextured,
            stats.totalVertices, stats.clipOperations);
    fflush(stderr);
}

}  // namespace magerie::renderprofile
