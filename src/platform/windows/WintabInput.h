#pragma once

// Wintab pen input (#898): the device half. A tablet driver with its
// "Windows Ink" option off delivers the pen to Win32 only as synthesized mouse
// messages (no pressure, no tilt) plus Wintab packets. This file loads the
// driver's wintab32.dll (System32 only), opens a system context on the
// window, and decodes its packets into Samples in screen physical pixels.
// What the samples MEAN (down / move / up, the mouse swallow, Windows Ink
// winning) is WinMain's, next to the WM_POINTER pen path.
//
// No DLL, or a context that will not open: Open returns false and nothing
// else changes. Under --test the real DLL is never loaded; OpenFakeForTests
// serves packets the suite pushes through WM_MAGERIE_TEST_INPUT, through the
// same decode as a real driver's.

#include <windows.h>

#include <cstdint>
#include <vector>

namespace magerie::wintab {

// One packet, decoded.
struct Sample {
    double screenX = 0, screenY = 0;  // screen PHYSICAL px, sub-pixel
    float pressure = 0;               // 0-1; 1.0 on a device with no pressure axis
    float tiltX = 0, tiltY = 0;       // PointerEvent's normalized vector (0,0 upright)
    float twist = 0;                  // degrees
    uint32_t buttons = 0;             // bit 0 tip, bit 1 lower barrel, bit 2 upper barrel
    bool eraser = false;              // the pen's eraser end (TPS_INVERT, #899)
    bool leaving = false;             // the packet that reports leaving the context
    uint32_t timeMs = 0;              // the driver's packet time
};

// The context's messages (lcMsgBase = WT_DEFBASE).
constexpr UINT kMsgPacket = 0x7FF0;     // wParam serial, lParam context
constexpr UINT kMsgProximity = 0x7FF5;  // wParam context, LOWORD(lParam) entering

// Load wintab32.dll from System32 and open a system context on hwnd. False
// leaves Wintab off for this run.
bool Open(HWND hwnd);
void Close();
bool IsOpen();
// The message's context is the one this file opened.
bool IsOurContext(uintptr_t ctx);
// WM_ACTIVATE: the context takes packets while the window is active.
void SetActive(bool active);
// Every queued packet of ctx, oldest first. False when ctx is not ours.
bool Drain(uintptr_t ctx, std::vector<Sample>& out);

// MAGERIE_WINTAB_DIAG=<file>: each packet, proximity change, mouse decision
// and Windows Ink latch, appended to that file. Off when unset.
bool DiagEnabled();
void Diag(const char* fmt, ...);

// Test seam (--test only). A fake context on hwnd, mapped to the virtual
// screen; the suite then sends kMsgPacket / kMsgProximity with
// FakeContextForTests() as the context.
void OpenFakeForTests(HWND hwnd);
uintptr_t FakeContextForTests();
// Queue one packet at a screen physical position, as a driver would report it.
void PushFakePacketForTests(double screenX, double screenY, uint32_t rawPressure,
                            uint32_t buttons, int azimuth, int altitude, bool inverted, bool leaving);

}  // namespace magerie::wintab
