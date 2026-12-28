#pragma once

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>

namespace magerie {

// WM_MAGERIE_TEST_INPUT (#767), --test only, via magerie._sendNativeMessageForTests.
// A real pen can't be driven (WM_POINTER* carries only an id; an injected pen
// moves the person's cursor), so ops program a fake pen and Wintab context,
// the thread key state, and the video sound output (#762).
// Pen and Wintab ops: WindowsPointer. The rest: WinMain.
constexpr UINT WM_MAGERIE_TEST_INPUT = WM_APP + 0x767;
constexpr UINT32 kTestPenPointerId = 0x767;
enum TestInputOp : WPARAM {
    kTestInputReset = 0,        // forget the fake pen, release every key in the thread state
    kTestPenContact = 1,        // lParam 1: the pen touches the surface; 0: it hovers
    kTestPenFrame = 2,          // start the next message's samples (clears the history)
    kTestPenSample = 3,         // lParam: logical client x | y << 16, the newest sample
    kTestPenFailNextRead = 4,   // the next GetPointerPenInfo fails
    kTestKeyState = 5,          // lParam: vk | down << 8, in this thread's key state
    kTestVideoOutputLost = 6,   // every open video playback stream loses its device (#762)
    kTestVideoOutputDevice = 7, // lParam 0: no default output device; 1: the real one again (#762)
    kTestPenPressure = 8,       // lParam: the raw pressure of in-contact samples, 0-1024
    // A fake Wintab context (#898): open it, then queue packets the suite
    // delivers with WT_PACKET / WT_PROXIMITY on wintab::FakeContextForTests().
    kTestWintabOpen = 9,        // open the fake context (and forget the Windows Ink latch)
    kTestWintabPressure = 10,   // lParam: raw pressure of the next packets, 0-1023
    kTestWintabButtons = 11,    // lParam: button bits of the next packets (bit 0 tip, bit 1 barrel)
    kTestWintabTilt = 12,       // lParam: azimuth | altitude << 16, tenths of a degree
    kTestWintabPacket = 13,     // lParam: logical client x | y << 16, one queued packet
    kTestWintabLeave = 14,      // queue a packet that reports leaving the context
    kTestWintabAge = 15,        // lParam: ms to age the last packet's arrival by (the quiet failsafe)
    // The pen's eraser end (#899).
    kTestPenFlags = 16,         // lParam: POINTER_PEN_INFO.penFlags of the next samples
    kTestWintabInverted = 17,   // lParam 1: the next packets report TPS_INVERT (the eraser end)
    // lParam: the Text size percent (100-225) the next WM_SETTINGCHANGE reads
    // instead of the registry (#889); a test run starts pinned at 100.
    kTestTextScale = 18,
    kTestPenHasPressure = 19,   // lParam 0: samples carry no PEN_MASK_PRESSURE (a pen with none, #861); 1: they do
    // The fake OS cursor (#966): a mouse move puts it there, and so does a
    // pen sample when the cursor follows the pen.
    kTestCursorMove = 20,       // Windows' own WM_MOUSEMOVE at the cursor, as at a capture's end
    kTestHoldBackBuffer = 21,   // lParam 1: hold a back-buffer reference, so ResizeBuffers fails (#983); 0: let go
    // One WM_MOUSEWHEEL as Windows sends it: screen coordinates, the wheel
    // delta and the MK_ key state in wParam, through the window procedure.
    // lParam: logical client x | y << 16 | (delta & 0xFFFF) << 32 | MK_ keys << 48.
    kTestWheel = 22,
    // The video players' WebView2 renderers end, as in a renderer crash: the
    // app's own child processes only, so the real ProcessFailed path runs.
    kTestWebVideoRendererExit = 23,
    // The per-frame lag pin: 24 starts it (lParam: frames to hold each commit,
    // 0 for none; the red check), 25 reports it as a player's frameReport.
    kTestWebVideoLagPinStart = 24,
    kTestWebVideoLagPinReport = 25,
    // A DPI change for the video players: 26 sets their window scale (lParam:
    // percent, 0 for the window's real DPI), 27 reports each one's placement.
    kTestWebVideoScale = 26,
    kTestWebVideoPlacementReport = 27,
    // The players' WebView2 GPU process ends, as a GPU reset ends it.
    kTestWebVideoGpuExit = 28,
    // lParam: vk | down << 8 in this thread's key state as Windows' own sync
    // writes it: a key held in another app, which the test does not hold.
    kTestKeyStateFromOS = 29,
    // lParam: vk | down << 8 as Windows' sync writes it, landing once, right
    // after the next test send pins the modifiers: a key pressed or released
    // in another app, which Windows syncs in at this thread's next GetKeyState.
    kTestKeySyncAfterPin = 30,
};

} // namespace magerie
