// Private to the Apple video engine (platform/apple/shared): the per-frame
// stage trace (#762). Off unless MAGERIE_VIDEO_TRACE is set; off, a stamp
// costs one load and a branch, and its arguments are never evaluated.
//
// On, each stage of a played frame prints one stderr line,
// "STAGE <host ms> <stage> key=value ...", keyed by composition time:
//   C0 t=  the compositor was asked (qos= of the asking thread)
//   C1 t=  its render block ran (qos=)
//   L0 ct= a live filter ask was posted, L1 ct= the provider ran on main,
//   L2 ct= the answer came back (timedOut=)
//   LD ct= main dropped an ask nobody waits for any more (#768: abandoned=1,
//          or 0 = its composition is gone); M t= ref= the compositor recorded
//          a miss for a null answer of a live composition (timedOut=)
//   C2 t=  the compositor finished the frame
//   R pts= the playback reader delivered it (read= ms in copyNextSampleBuffer,
//          qos=, depth= frames in the ring after the push); RE = it ran out
//   S t= shown=   a playing Tick showed a frame; E t= next= a playing Tick
//          had nothing due (depth=, busy= the reader is reading)
// R, RE, S and E come from playback only (export has no Tick). scripts/analyze-video-trace.mjs
// reads a log and says which stage a stall waited in.
#pragma once

#import <CoreMedia/CoreMedia.h>

#include <pthread.h>
#include <pthread/qos.h>
#include <cstdio>
#include <cstdlib>

namespace magerie {
namespace avf {

inline bool VideoTraceOn() {
    static const bool on = std::getenv("MAGERIE_VIDEO_TRACE") != nullptr;
    return on;
}

inline double VideoTraceNowMs() {
    return CMTimeGetSeconds(CMClockGetTime(CMClockGetHostTimeClock())) * 1000.0;
}

// The calling thread's QoS class (0x21 user-interactive, 0x19 user-initiated,
// 0x15 default, 0x11 utility, 0x09 background).
inline unsigned VideoTraceQos() {
    qos_class_t q = QOS_CLASS_UNSPECIFIED;
    int rel = 0;
    pthread_get_qos_class_np(pthread_self(), &q, &rel);
    return (unsigned)q;
}

}  // namespace avf
}  // namespace magerie

#define MAGERIE_VIDEO_STAGE(fmt, ...)                                                       \
    do {                                                                                    \
        if (::magerie::avf::VideoTraceOn())                                                 \
            fprintf(stderr, "STAGE %.3f " fmt "\n", ::magerie::avf::VideoTraceNowMs(), ##__VA_ARGS__); \
    } while (0)
