#pragma once

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>

namespace magerie {

class App;

// Mouse (device-rate trail #395, wheel scroll-else-zoom), Windows Ink pens
// (#397), Wintab pens with Ink off (#898). Impossible-speed Move held one
// sample, dropped if the next returns (#564). Driver mouse swallowed while a
// pen is down.
// true: handled, answer in *out; false: DefWindowProc.
bool HandlePointerMessage(HWND hwnd, App* app, UINT msg, WPARAM wParam, LPARAM lParam, LRESULT* out);

// Focus or capture lost: no pen down.
void PointerContactLost();

// Once per frame, before App::Update (MAGERIE_STROKE_DIAG=1 samples here).
void PointerFrame(HWND hwnd);

// The OS cursor in logical client px: the fake one under --test (#966).
bool CursorClientPos(HWND hwnd, float* x, float* y);

// --test pen and Wintab ops (WindowsTestInput.h), the fake pen the WM_POINTER
// reads see. false: not a pointer op, or kTestInputReset (WinMain resets the rest).
bool HandlePointerTestInput(HWND hwnd, WPARAM op, LPARAM lParam);

} // namespace magerie
