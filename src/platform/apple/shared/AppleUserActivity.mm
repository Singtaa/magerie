// AppleUserActivity - the macOS side of core/power (UserActivity.h, LongJob.h).
//
// A user-initiated activity keeps App Nap off for as long as it is held, and
// NSActivityUserInitiatedAllowingIdleSystemSleep leaves idle system sleep
// allowed, so an agent hold never keeps the Mac awake. A long job's hold is
// NSActivityUserInitiated, which adds NSActivityIdleSystemSleepDisabled: no
// idle system sleep while an export or a Render runs (#941). Neither touches
// display sleep or the screen lock. Built with ARC.

#import <Foundation/Foundation.h>

#include "power/LongJob.h"
#include "power/UserActivity.h"

namespace magerie {
namespace useractivity {

static id<NSObject> g_activity = nil;

void PlatformBegin() {
    if (g_activity) return;
    g_activity = [[NSProcessInfo processInfo]
        beginActivityWithOptions:NSActivityUserInitiatedAllowingIdleSystemSleep
                          reason:@"Magerie agent request"];
}

void PlatformEnd() {
    if (!g_activity) return;
    [[NSProcessInfo processInfo] endActivity:g_activity];
    g_activity = nil;
}

}  // namespace useractivity

namespace longjob {

static id<NSObject> g_jobActivity = nil;

void PlatformBegin() {
    if (g_jobActivity) return;
    g_jobActivity = [[NSProcessInfo processInfo]
        beginActivityWithOptions:NSActivityUserInitiated
                          reason:@"Magerie export or render"];
}

void PlatformEnd() {
    if (!g_jobActivity) return;
    [[NSProcessInfo processInfo] endActivity:g_jobActivity];
    g_jobActivity = nil;
}

}  // namespace longjob
}  // namespace magerie
