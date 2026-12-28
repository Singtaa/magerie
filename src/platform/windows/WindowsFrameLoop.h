#pragma once

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>

namespace magerie {

class App;
class D2DRenderer;

// The main loop (core/runtime/MainLoop.h): frames only for drawing. Paced on the
// DWM vblank grid behind the frame-latency waitable; a timer clock while the
// display sleeps; idle waits on a wake event, a deadline or input.

// Before App: mainloop::Wake() sets the event the idle loop waits on.
void InstallFrameWake();
// Last, once nothing can Wake().
void RemoveFrameWake();

// The vsync source follows hwnd's display: console display power, the
// display-asleep probe, the frame-driver test hooks.
void InstallVsyncSource(HWND hwnd);
void RemoveVsyncSource();
// A display mode changed: rebind to hwnd's display.
void RebindVsyncSource(HWND hwnd);
// WM_POWERBROADCAST: a resume rebinds; display off stops vsync, on restarts it.
void VsyncPowerBroadcast(HWND hwnd, WPARAM wParam, LPARAM lParam);

// Something to draw outside App's dirty bits (resize, DPI change).
void MarkFrameDirty();

// Until WM_QUIT; returns its wParam.
int RunFrameLoop(HWND hwnd, App* app, D2DRenderer* renderer);

} // namespace magerie
