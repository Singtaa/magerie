#import "platform/apple/shared/PenLatency.h"
#import <Cocoa/Cocoa.h>
#import <Metal/Metal.h>
#import <QuartzCore/QuartzCore.h>
#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <mutex>
#include <vector>

// See PenLatency.h. Every time here is host time in seconds, the clock of
// CACurrentMediaTime, MTLCommandBuffer GPUEndTime, MTLDrawable presentedTime
// and NSEvent timestamp. The numbers and the line: core/runtime/PenLatencyStats.

namespace magerie::penlat {
namespace {

double HostNow() { return CACurrentMediaTime(); }

struct Tracked {
    uint32_t gesture = 0;
    int second = 0;       // 1 = the gesture's first second, by build start
    FrameTimes frame;
    bool gpuDone = false;
    bool shownDone = false;
};

std::mutex g_mutex;                                // the handlers' threads vs main
std::vector<std::shared_ptr<Tracked>> g_live;      // committed, not yet printed

// Main thread only.
PointerArrivals g_carry;                      // moves no frame has shown yet
Tracked g_armed;
bool g_isArmed = false;
bool g_inGesture = false;
uint32_t g_gesture = 0;
double g_gestureStart = 0;
double g_gestureEnd = 0;
int g_nextSecond = 1;
int g_lastSecond = 0;                              // the latest second a frame was built in
double g_refreshSec = 1.0 / 60.0;
Span g_first, g_rest;

// MAGERIE_PEN_LATENCY=front: an occluded window is never composited, so its
// drawables report presentedTime 0. Each press orders the window above the
// other apps, without activating the app (no key focus taken). For a
// measuring run on a Mac nobody is using.
bool Front() {
    static const bool on = [] { const char* e = std::getenv("MAGERIE_PEN_LATENCY"); return e && std::strcmp(e, "front") == 0; }();
    return on;
}

// Prints each second of the gesture whose frames have all had time to show.
// final: the gesture ended a while ago; print what is left and the summary.
void Flush(bool final) {
    const double now = HostNow();
    std::vector<std::shared_ptr<Tracked>> mine;
    {
        std::lock_guard<std::mutex> lock(g_mutex);
        for (auto& t : g_live) if (t->gesture == g_gesture) mine.push_back(t);
        g_live.clear();   // an older gesture's frame still here never reported: dropped
    }
    std::vector<std::shared_ptr<Tracked>> keep;
    while (g_nextSecond <= g_lastSecond) {
        const int sec = g_nextSecond;
        if (!final && now < g_gestureStart + sec + 0.2) break;
        Span span;
        keep.clear();
        for (auto& t : mine) {
            if (t->second > sec) { keep.push_back(t); continue; }
            if (t->second < sec) continue;   // its second printed before it was committed
            FrameTimes f;
            { std::lock_guard<std::mutex> lock(g_mutex); f = t->frame; f.reported = t->shownDone; }
            span.Add(f);
            (sec == 1 ? g_first : g_rest).Add(f);
        }
        mine.swap(keep);
        char head[64];
        std::snprintf(head, sizeof(head), "[pen-lat] g=%u t=%d", g_gesture, sec);
        std::fprintf(stderr, "%s\n", span.Line(head, g_refreshSec).c_str());
        g_nextSecond++;
    }
    {
        std::lock_guard<std::mutex> lock(g_mutex);
        g_live.insert(g_live.end(), mine.begin(), mine.end());
    }
    if (final) {
        char head[96];
        std::snprintf(head, sizeof(head), "[pen-lat] g=%u end %.1f s first 1 s:", g_gesture, g_gestureEnd - g_gestureStart);
        std::fprintf(stderr, "%s\n", g_first.Line(head, g_refreshSec).c_str());
        std::snprintf(head, sizeof(head), "[pen-lat] g=%u end rest:", g_gesture);
        std::fprintf(stderr, "%s\n", g_rest.Line(head, g_refreshSec).c_str());
        // No frame showed: say whether the window could be seen, the usual cause.
        if (g_first.Samples() + g_rest.Samples() > 0 && !g_first.AnyShown() && !g_rest.AnyShown()) {
            for (NSWindow* w in NSApp.windows) {
                if (!w.isVisible) continue;
                std::fprintf(stderr, "[pen-lat] g=%u no frame showed: window %.0fx%.0f visible=%d onScreen=%d key=%d appActive=%d\n", g_gesture,
                    w.frame.size.width, w.frame.size.height, (w.occlusionState & NSWindowOcclusionStateVisible) ? 1 : 0,
                    w.isOnActiveSpace ? 1 : 0, w.isKeyWindow ? 1 : 0, NSApp.isActive ? 1 : 0);
            }
        }
        std::lock_guard<std::mutex> lock(g_mutex);
        g_live.clear();
    }
}

void BeginGesture(double at) {
    g_refreshSec = 1.0 / 60.0;
    for (NSWindow* w in NSApp.windows) {
        if (!w.isVisible) continue;
        if (Front()) [w orderFrontRegardless];
        const NSInteger hz = (w.screen ?: NSScreen.mainScreen).maximumFramesPerSecond;
        if (hz > 0) g_refreshSec = 1.0 / static_cast<double>(hz);
    }
    g_inGesture = true;
    g_gesture++;
    g_gestureStart = at;
    g_nextSecond = 1;
    g_lastSecond = 0;
    g_first = Span();
    g_rest = Span();
}

void EndGesture() {
    g_inGesture = false;
    g_gestureEnd = HostNow();
    const uint32_t ended = g_gesture;
    // Its last frames show within a few refreshes.
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 300 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
        if (g_gesture == ended && !g_inGesture) Flush(true);
    });
}

}  // namespace

bool Enabled() {
    static const bool on = [] { const char* e = std::getenv("MAGERIE_PEN_LATENCY"); return e && *e && e[0] != '0'; }();
    return on;
}

double (*ArrivalClock())() { return Enabled() ? &HostNow : nullptr; }

void Frame(const PointerArrivals& a, double buildStart, bool willRender) {
    if (!Enabled()) return;
    if (a.count > 0) {
        if (g_carry.count == 0) g_carry.oldest = a.oldest;
        g_carry.newest = a.newest;
        g_carry.osNewest = a.osNewest;
        g_carry.count += a.count;
    }
    if (a.presses > 0 && g_inGesture) EndGesture();
    if (a.presses > 0 || (!g_inGesture && a.count > 0)) BeginGesture(a.count > 0 ? a.oldest : buildStart);
    if (g_inGesture) {
        // Every frame of a gesture is followed, for fps and the gaps; the
        // ones that show a new move are also the delay's samples.
        if (willRender) {
            g_armed = Tracked();
            g_armed.gesture = g_gesture;
            g_armed.second = static_cast<int>(buildStart - g_gestureStart) + 1;
            g_lastSecond = std::max(g_lastSecond, g_armed.second);
            g_armed.frame.build = buildStart;
            if (g_carry.count > 0) {
                g_armed.frame.hasMove = true;
                g_armed.frame.arrival = g_carry.newest;
                g_armed.frame.oldest = g_carry.oldest;
                g_armed.frame.os = g_carry.osNewest;
                g_carry = PointerArrivals();
            }
            g_isArmed = true;
        }
        Flush(false);
    } else {
        g_carry = PointerArrivals();
    }
    if (a.releases > 0 && g_inGesture) EndGesture();
}

void OnCommit(void* commandBuffer, void* drawable) {
    if (!g_isArmed) return;
    g_isArmed = false;
    auto t = std::make_shared<Tracked>(g_armed);
    t->frame.commit = HostNow();
    if (!drawable) t->shownDone = true;
    {
        std::lock_guard<std::mutex> lock(g_mutex);
        g_live.push_back(t);
    }
    id<MTLCommandBuffer> cb = (__bridge id<MTLCommandBuffer>)commandBuffer;
    [cb addCompletedHandler:^(id<MTLCommandBuffer> done) {
        std::lock_guard<std::mutex> lock(g_mutex);
        t->frame.gpuEnd = done.GPUEndTime;
        t->gpuDone = true;
    }];
    if (drawable) {
        id<MTLDrawable> d = (__bridge id<MTLDrawable>)drawable;
        [d addPresentedHandler:^(id<MTLDrawable> shown) {
            std::lock_guard<std::mutex> lock(g_mutex);
            t->frame.shown = shown.presentedTime;
            t->shownDone = true;
        }];
    }
}

void EndFrame() {
    g_isArmed = false;
}

}  // namespace magerie::penlat
