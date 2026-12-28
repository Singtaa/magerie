// WindowsUserActivity - the Windows side of core/power (UserActivity.h, LongJob.h).
//
// The agent hold is a no-op on purpose. Windows was measured with no background
// throttling on AC: a minimized or covered Magerie kept its 2-4 ms main-thread
// agent floor, and opting out of EXECUTION_SPEED / IGNORE_TIMER_RESOLUTION
// recovered nothing. If a battery run ever shows throttling, the body is
// SetProcessInformation(ProcessPowerThrottling) opting out for the hold and
// back to system-managed on end.
//
// A long job's hold (#941) keeps the system out of idle sleep while an export
// or a Render runs: ES_SYSTEM_REQUIRED without ES_DISPLAY_REQUIRED, so the
// display still sleeps and locks. The state belongs to the calling thread,
// which is why LongJob calls these on the main thread alone.

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include "power/LongJob.h"
#include "power/UserActivity.h"

#include <windows.h>

namespace magerie {
namespace useractivity {

void PlatformBegin() {}

void PlatformEnd() {}

}  // namespace useractivity

namespace longjob {

void PlatformBegin() {
    SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED);
}

void PlatformEnd() {
    SetThreadExecutionState(ES_CONTINUOUS);
}

}  // namespace longjob
}  // namespace magerie
