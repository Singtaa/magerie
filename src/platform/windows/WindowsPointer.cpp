#include "platform/windows/WindowsPointer.h"

#include "platform/windows/WindowsKeyboard.h"
#include "platform/windows/WindowsTestInput.h"
#include "platform/windows/WintabInput.h"
#include "app/App.h"
#include "runtime/TestConfig.h"
#include "input/PointerEvent.h"

#include <windowsx.h>

#include <algorithm>
#include <climits>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <string>
#include <vector>

namespace magerie {

namespace {

bool Handled(LRESULT* out, LRESULT value) {
    *out = value;
    return true;
}

// The window the last pointer message or frame named (the stroke diag reads
// the live cursor against it).
HWND g_window = nullptr;

// Build a PointerEvent from a Win32 mouse message. lParam carries the
// client-area position in physical pixels; wParam carries the post-event
// button mask (MK_LBUTTON / MK_RBUTTON / MK_MBUTTON) and modifier flags.
// `triggerButton` is which button triggered this event (0=left, 1=middle,
// 2=right) — irrelevant for Move events but the field is harmless there.
PointerEvent BuildPointerEvent(HWND hwnd, WPARAM wParam, LPARAM lParam,
                                PointerEventType type, uint32_t triggerButton) {
    UINT dpi = GetDpiForWindow(hwnd);
    float dpiScale = dpi / 96.0f;

    PointerEvent ev;
    ev.type = type;
    ev.x = GET_X_LPARAM(lParam) / dpiScale;
    ev.y = GET_Y_LPARAM(lParam) / dpiScale;
    ev.pointerId = 0;
    ev.pointerType = PointerType::Mouse;
    ev.button = triggerButton;
    ev.buttons = 0;
    if (wParam & MK_LBUTTON) ev.buttons |= MouseButton::Left;
    if (wParam & MK_RBUTTON) ev.buttons |= MouseButton::Right;
    if (wParam & MK_MBUTTON) ev.buttons |= MouseButton::Middle;
    ev.modifiers = magerie::ModifiersNow();
    // A mouse has no pressure, so it paints at full pressure, as on the Mac
    // (NSEvent.pressure is 1.0 for a mouse button held down, #861). A pen's
    // real pressure comes through the WM_POINTER path (BuildPenPointerEvent).
    ev.pressure = 1.0f;
    // Monotonic per-sample time in SECONDS via QueryPerformanceCounter, so the
    // brush smoothing / velocity estimator + replay get a sub-millisecond dt
    // (matching macOS NSEvent.timestamp; Date.now() is only ms-coarse). Only
    // deltas within a stroke matter.
    LARGE_INTEGER qpc, freq;
    if (QueryPerformanceCounter(&qpc) && QueryPerformanceFrequency(&freq) && freq.QuadPart) {
        ev.timestamp = static_cast<double>(qpc.QuadPart) / static_cast<double>(freq.QuadPart);
    }
    return ev;
}

// ── In-stroke spike rejection (#564 round 2) ──────────────────────────────
//
// One-sample deferred confirmation on every stroke Move dispatched to the
// app. Round 1 (the plausibility gates below) only filtered HARVESTED
// history samples; the field spike recurred within a minute on a Wacom
// Intuos Pro, so the bad coordinate arrives as a message's own PRIMARY
// sample (a known Wacom-driver-on-Windows glitch class: a single packet
// jumps toward a screen corner and back). Physics makes the general filter
// safe: while in contact, consecutive device samples are ~4-8 ms apart and
// a real hand cannot travel ~1000 px away and back in two samples. So any
// Move whose implied velocity is implausible is HELD one sample: the next
// sample either confirms the new location (real motion — both dispatch, in
// order, ~4 ms added latency for that one sample) or lands back near the
// pre-jump position (the held sample was a spike — dropped, logged).
// Consecutive spikes to one location would self-confirm; the log exists to
// catch that residual. Coordinates are LOGICAL client px (post-DPI), the
// space PointerEvent carries.
struct StrokeSpikeFilter {
    bool active = false;     // Down seen, Up not yet
    float lastX = 0.0f, lastY = 0.0f;   // last dispatched Move/Down position
    double lastT = 0.0;      // its timestamp (QPC seconds)
    bool holding = false;    // an unconfirmed far sample is held back
    PointerEvent held{};
};
StrokeSpikeFilter g_spikeFilter;

// ── Stroke delivery diag (#890: the Windows twin of MetalView.mm's #488 line) ─
//
// MAGERIE_STROKE_DIAG=1 prints one line per stroke when its Up arrives: the
// Mac's fields, then two Windows ones (docs/stroke-input-pipeline.md):
//
//   [STROKE-DIAG] nativeDrags=N movedDuringDrag=0 liveLeadMax=Npx
//                 dragAgeMax=Nms upAge=Nms frameLeadMax=Npx laggedFrames=L/F
//
//   liveLeadMax  - the live cursor (GetCursorPos) ahead of each stroke sample
//                  as it is dispatched, logical px. A coalesced history replay
//                  reads its whole span here even when it all paints in one
//                  frame, so a stall shows up whether or not it drains.
//   dragAgeMax / upAge - how old a sample is when the app gets it: the later
//                  of its own QPC stamp (a pen sample's, a harvested mouse
//                  trail point's) and the message's GetMessageTime (~16 ms
//                  ticks). upAge is how long after the lift the stroke ends.
//   frameLeadMax / laggedFrames - once per frame, before Update, the live
//                  cursor ahead of the NEWEST sample the app has, and in how
//                  many of the stroke's frames it led by more than the
//                  catch-up's 24 px activation (paintLivePointer.ts). A paced
//                  backlog (macOS 26.2+) keeps this lead up for the rest of the
//                  stroke; a backlog Windows drains at once leaves one frame.
//                  Both cursor fields need a cursor that follows the input: a
//                  synthetic pen injected without feedback never moves it.
//   frameAgeMax / staleFrames - the same frame read on the clock instead: the
//                  age of the newest sample, and in how many frames it was older
//                  than the catch-up's 60 ms replay age (STALE_AGE_S).
//   movedDuringDrag - the Mac counts hover moves inside a drag; Windows has no
//                  such event and prints 0.
//
// Fed by the spike filter's begin / move / end, which every stroke path (the
// mouse, Windows Ink, Wintab) already goes through.
struct StrokeDeliveryDiag {
    bool active = false;
    int drags = 0;
    double liveLeadMax = 0.0;
    double dragAgeMaxMs = 0.0;
    double frameLeadMax = 0.0;
    double frameAgeMaxMs = 0.0;
    int frames = 0;
    int laggedFrames = 0;
    int staleFrames = 0;
    float newestX = 0.0f, newestY = 0.0f;   // newest sample, logical client px
    double newestBornS = 0.0;               // when it was taken, QPC seconds
};
StrokeDeliveryDiag g_strokeDiag;
constexpr double kStrokeDiagLagPx = 24.0;     // paintLivePointer.ts LEAD_ACTIVATE_PX
constexpr double kStrokeDiagStaleMs = 60.0;   // paintLivePointer.ts STALE_AGE_S

double StrokeDiagNowS() {
    LARGE_INTEGER qpc, freq;
    if (QueryPerformanceCounter(&qpc) && QueryPerformanceFrequency(&freq) && freq.QuadPart) {
        return static_cast<double>(qpc.QuadPart) / static_cast<double>(freq.QuadPart);
    }
    return 0.0;
}

bool StrokeDiagOn() {
    static const bool on = [] {
        const char* e = ::getenv("MAGERIE_STROKE_DIAG");
        return e && e[0] == '1';
    }();
    return on;
}

// The live cursor in PointerEvent.x/y space (logical client px).
bool StrokeDiagLiveCursor(float* x, float* y) {
    POINT p;
    if (!g_window || !GetCursorPos(&p) || !ScreenToClient(g_window, &p)) return false;
    const float dpiScale = GetDpiForWindow(g_window) / 96.0f;
    *x = p.x / dpiScale;
    *y = p.y / dpiScale;
    return true;
}

// A sample's age at dispatch, ms. Called inside the message's own handler, so
// GetMessageTime is that message's.
double StrokeDiagAgeMs(const PointerEvent& ev) {
    double age = 0.0;
    const double now = StrokeDiagNowS();
    if (ev.timestamp > 0.0 && now > 0.0) {
        const double qpcAge = (now - ev.timestamp) * 1000.0;
        if (qpcAge > age && qpcAge < 10000.0) age = qpcAge;
    }
    const int32_t tickAge = static_cast<int32_t>(GetTickCount() - static_cast<DWORD>(GetMessageTime()));
    if (tickAge > age && tickAge < 10000) age = tickAge;
    return age;
}

void StrokeDiagBegin(const PointerEvent& down) {
    if (!StrokeDiagOn()) return;
    g_strokeDiag = StrokeDeliveryDiag{};
    g_strokeDiag.active = true;
    g_strokeDiag.newestX = down.x;
    g_strokeDiag.newestY = down.y;
    g_strokeDiag.newestBornS = StrokeDiagNowS() - StrokeDiagAgeMs(down) / 1000.0;
}

void StrokeDiagMove(const PointerEvent& ev) {
    if (!g_strokeDiag.active) return;
    ++g_strokeDiag.drags;
    float lx, ly;
    if (StrokeDiagLiveCursor(&lx, &ly)) {
        g_strokeDiag.liveLeadMax = std::max(g_strokeDiag.liveLeadMax,
            std::hypot(static_cast<double>(lx - ev.x), static_cast<double>(ly - ev.y)));
    }
    const double age = StrokeDiagAgeMs(ev);
    g_strokeDiag.dragAgeMaxMs = std::max(g_strokeDiag.dragAgeMaxMs, age);
    g_strokeDiag.newestX = ev.x;
    g_strokeDiag.newestY = ev.y;
    g_strokeDiag.newestBornS = std::max(g_strokeDiag.newestBornS, StrokeDiagNowS() - age / 1000.0);
}

// Once per frame, before App::Update drains the frame's samples into the stroke.
void StrokeDiagFrame() {
    if (!g_strokeDiag.active) return;
    ++g_strokeDiag.frames;
    const double ageMs = (StrokeDiagNowS() - g_strokeDiag.newestBornS) * 1000.0;
    g_strokeDiag.frameAgeMaxMs = std::max(g_strokeDiag.frameAgeMaxMs, ageMs);
    if (ageMs > kStrokeDiagStaleMs) ++g_strokeDiag.staleFrames;
    float lx, ly;
    if (!StrokeDiagLiveCursor(&lx, &ly)) return;
    const double lead = std::hypot(static_cast<double>(lx - g_strokeDiag.newestX),
                                   static_cast<double>(ly - g_strokeDiag.newestY));
    g_strokeDiag.frameLeadMax = std::max(g_strokeDiag.frameLeadMax, lead);
    if (lead > kStrokeDiagLagPx) ++g_strokeDiag.laggedFrames;
}

void StrokeDiagEnd(const PointerEvent* up) {
    if (!g_strokeDiag.active) return;
    g_strokeDiag.active = false;
    fprintf(stderr, "[STROKE-DIAG] nativeDrags=%d movedDuringDrag=0 liveLeadMax=%.0fpx"
            " dragAgeMax=%.0fms upAge=%s frameLeadMax=%.0fpx laggedFrames=%d/%d"
            " frameAgeMax=%.0fms staleFrames=%d/%d\n",
            g_strokeDiag.drags, g_strokeDiag.liveLeadMax, g_strokeDiag.dragAgeMaxMs,
            up ? (std::to_string(static_cast<int>(StrokeDiagAgeMs(*up) + 0.5)) + "ms").c_str() : "none(lost)",
            g_strokeDiag.frameLeadMax, g_strokeDiag.laggedFrames, g_strokeDiag.frames,
            g_strokeDiag.frameAgeMaxMs, g_strokeDiag.staleFrames, g_strokeDiag.frames);
}

// Max plausible travel between two in-contact samples dt seconds apart:
// 30 000 logical px/s sustained (a violent full-screen flick is ~13 000 on
// a 4K/150% desktop) + 200 px slack for timestamp jitter.
double SpikeAllowPx(double dtSeconds) {
    const double dt = (dtSeconds > 0.0 && dtSeconds < 0.25) ? dtSeconds : 0.25;
    return 200.0 + 30000.0 * dt;
}

void SpikeFilterBegin(const PointerEvent& ev) {
    g_spikeFilter.active = true;
    g_spikeFilter.lastX = ev.x;
    g_spikeFilter.lastY = ev.y;
    g_spikeFilter.lastT = ev.timestamp;
    g_spikeFilter.holding = false;
    StrokeDiagBegin(ev);
}

// Route one stroke Move through the filter; dispatches 0, 1, or 2 events.
void SpikeFilterMoveDispatch(magerie::App* app, const PointerEvent& ev) {
    StrokeSpikeFilter& f = g_spikeFilter;
    if (!f.active) {   // hover / non-stroke move: no filtering
        app->OnPointerEvent(ev);
        return;
    }
    StrokeDiagMove(ev);
    const double jump = std::hypot(static_cast<double>(ev.x - f.lastX),
                                   static_cast<double>(ev.y - f.lastY));
    const double allow = SpikeAllowPx(ev.timestamp - f.lastT);
    if (f.holding) {
        const double fromHeld = std::hypot(static_cast<double>(ev.x - f.held.x),
                                           static_cast<double>(ev.y - f.held.y));
        if (fromHeld <= SpikeAllowPx(ev.timestamp - f.held.timestamp)) {
            // Confirmed relocation: the held sample was real motion.
            f.holding = false;
            app->OnPointerEvent(f.held);
            app->OnPointerEvent(ev);
            f.lastX = ev.x; f.lastY = ev.y; f.lastT = ev.timestamp;
            return;
        }
        if (jump <= allow) {
            // Came back near the pre-jump position: the held sample was a
            // one-sample spike. Drop it.
            fprintf(stderr,
                    "[input] #564 spike dropped: held=(%.0f,%.0f) last=(%.0f,%.0f) "
                    "next=(%.0f,%.0f)\n",
                    f.held.x, f.held.y, f.lastX, f.lastY, ev.x, ev.y);
            f.holding = false;
            app->OnPointerEvent(ev);
            f.lastX = ev.x; f.lastY = ev.y; f.lastT = ev.timestamp;
            return;
        }
        // Far from both — replace the held sample with the newer suspect.
        fprintf(stderr,
                "[input] #564 spike dropped (chained): held=(%.0f,%.0f) "
                "next-held=(%.0f,%.0f)\n",
                f.held.x, f.held.y, ev.x, ev.y);
        f.held = ev;
        return;
    }
    if (jump <= allow) {
        app->OnPointerEvent(ev);
        f.lastX = ev.x; f.lastY = ev.y; f.lastT = ev.timestamp;
        return;
    }
    // Implausible velocity: hold for one-sample confirmation.
    if (::getenv("MAGERIE_STROKE_DIAG")) {
        fprintf(stderr,
                "[STROKE-DIAG] #564 holding suspicious jump: (%.0f,%.0f) -> "
                "(%.0f,%.0f) allow=%.0f\n",
                f.lastX, f.lastY, ev.x, ev.y, allow);
    }
    f.holding = true;
    f.held = ev;
}

// Resolve any held sample against the Up position, then deactivate. The
// caller dispatches the Up itself afterwards.
void SpikeFilterEnd(magerie::App* app, const PointerEvent& upEv) {
    StrokeSpikeFilter& f = g_spikeFilter;
    if (f.active && f.holding) {
        const double fromHeld = std::hypot(static_cast<double>(upEv.x - f.held.x),
                                           static_cast<double>(upEv.y - f.held.y));
        if (fromHeld <= SpikeAllowPx(upEv.timestamp - f.held.timestamp)) {
            app->OnPointerEvent(f.held);   // lift confirmed the location
        } else {
            fprintf(stderr,
                    "[input] #564 spike dropped at lift: held=(%.0f,%.0f) "
                    "up=(%.0f,%.0f)\n",
                    f.held.x, f.held.y, upEv.x, upEv.y);
        }
    }
    f.holding = false;
    f.active = false;
    StrokeDiagEnd(&upEv);
}

// The stroke ended without an Up (capture or focus lost, #767): drop any held
// sample and stop filtering, so hover moves after the loss are not held back
// as an unconfirmed jump of a stroke that no longer exists.
void SpikeFilterCancel() {
    g_spikeFilter.holding = false;
    g_spikeFilter.active = false;
    StrokeDiagEnd(nullptr);
}

// ── WM_MOUSEMOVE device-rate trail harvest (#395 P1c, mouse twin) ─────────
//
// Windows queue-coalesces WM_MOUSEMOVE: every device sample between two
// message-pump visits collapses into one message carrying only the newest
// position, so mouse stroke GEOMETRY is sampled at pump-visit rate — fast
// curves flatten into polylines exactly when a frame runs long. Pens
// already replay their coalesced history (GetPointerPenInfoHistory below);
// this is the mouse equivalent via the OS's global 64-deep mouse trail
// (GetMouseMovePointsEx), and the Win32 analogue of macOS turning mouse
// coalescing OFF during strokes (#395). Active only while a paint stroke
// holds low-latency input (App::IsLowLatencyInput) so hover/drag JS
// dispatch isn't amplified.
//
// The fence records the newest (time, screen pos) already dispatched; the
// harvest replays only strictly-newer trail entries, oldest-first, each
// stamped with its historical time mapped into the QPC-seconds domain so
// the JS velocity estimator + smoothing see true per-sample dt.
// WM_LBUTTONDOWN resets the fence to "now" so a stroke never ingests
// pre-press hover trail.

DWORD g_mouseTrailFenceTime = 0;
LONG g_mouseTrailFenceX = LONG_MIN;
LONG g_mouseTrailFenceY = LONG_MIN;

void ResetMouseTrailFence(HWND hwnd, LPARAM lParam) {
    POINT screen = { GET_X_LPARAM(lParam), GET_Y_LPARAM(lParam) };
    ClientToScreen(hwnd, &screen);
    g_mouseTrailFenceTime = static_cast<DWORD>(GetMessageTime());
    g_mouseTrailFenceX = screen.x;
    g_mouseTrailFenceY = screen.y;
}

// Sign-fold a 16-bit-truncated GetMouseMovePointsEx coordinate back into
// signed screen space (the API's documented multi-monitor contract).
LONG FoldTrailCoord(int v) {
    return (v > 32767) ? (v - 65536) : v;
}

void DispatchMouseMoveWithTrail(HWND hwnd, magerie::App* app,
                                       WPARAM wParam, LPARAM lParam) {
    const DWORD msgTime = static_cast<DWORD>(GetMessageTime());
    POINT screen = { GET_X_LPARAM(lParam), GET_Y_LPARAM(lParam) };
    ClientToScreen(hwnd, &screen);

    // The harvest needs a valid fence to validate candidates against; low-
    // latency mode implies an in-progress stroke, whose WM_LBUTTONDOWN reset
    // the fence, so this only skips a stray pre-press edge case.
    if (app->IsLowLatencyInput() && g_mouseTrailFenceX != LONG_MIN) {
        MOUSEMOVEPOINT seed = {};
        seed.x = screen.x & 0xFFFF;
        seed.y = screen.y & 0xFFFF;
        seed.time = msgTime;
        MOUSEMOVEPOINT hist[64];
        int n = GetMouseMovePointsEx(sizeof(MOUSEMOVEPOINT), &seed, hist,
                                     64, GMMP_USE_DISPLAY_POINTS);
        if (n <= 0) {
            // Seed (pos, time) not found verbatim in the trail buffer —
            // retry matching on position alone (documented fallback).
            seed.time = 0;
            n = GetMouseMovePointsEx(sizeof(MOUSEMOVEPOINT), &seed, hist,
                                     64, GMMP_USE_DISPLAY_POINTS);
        }
        if (n > 1) {
            // PLAUSIBILITY GATE (field report 2026-08-19: intermittent one-
            // sample spikes painting a straight line across the canvas and
            // back, Windows-only, while scrubbing). The global trail buffer
            // is NOT guaranteed to hold display-pixel entries: absolute-
            // coordinate devices (pen tablets in mouse-emulation mode,
            // SendInput injectors) log points in 0..65535 virtual-desktop
            // space, GetMouseMovePointsEx returns them RAW, and no per-entry
            // flag distinguishes the encodings — the same pathology that
            // drove Chromium and Firefox off this API. Interpreted as screen
            // pixels such an entry lands thousands of px away. Defense: a
            // real coalesced sample lies near the segment the pump actually
            // observed (fence -> this message); discard anything far from
            // BOTH endpoints. A rejected point just means pump-rate sampling
            // for this message — the pre-#395 behavior.
            const double segLen = std::hypot(
                static_cast<double>(screen.x - g_mouseTrailFenceX),
                static_cast<double>(screen.y - g_mouseTrailFenceY));
            const double trailAllow = segLen * 3.0 + 96.0;
            // hist[0] is the seed (this message). Find how deep the
            // strictly-newer-than-fence range reaches; signed tick deltas
            // keep the comparison wrap-safe.
            int end = n;
            for (int i = 1; i < n; ++i) {
                const int32_t dt = static_cast<int32_t>(hist[i].time - g_mouseTrailFenceTime);
                const LONG hx = FoldTrailCoord(hist[i].x);
                const LONG hy = FoldTrailCoord(hist[i].y);
                if (dt < 0 || (dt == 0 && hx == g_mouseTrailFenceX && hy == g_mouseTrailFenceY)) {
                    end = i;
                    break;
                }
            }
            if (end > 1) {
                LARGE_INTEGER qpc, freq;
                double nowSec = 0.0;
                if (QueryPerformanceCounter(&qpc) && QueryPerformanceFrequency(&freq) && freq.QuadPart) {
                    nowSec = static_cast<double>(qpc.QuadPart) / static_cast<double>(freq.QuadPart);
                }
                LONG prevX = LONG_MIN, prevY = LONG_MIN;
                for (int i = end - 1; i >= 1; --i) {
                    const LONG hx = FoldTrailCoord(hist[i].x);
                    const LONG hy = FoldTrailCoord(hist[i].y);
                    if (hx == prevX && hy == prevY) continue;   // device repeat
                    const double dFence = std::hypot(
                        static_cast<double>(hx - g_mouseTrailFenceX),
                        static_cast<double>(hy - g_mouseTrailFenceY));
                    const double dCur = std::hypot(
                        static_cast<double>(hx - screen.x),
                        static_cast<double>(hy - screen.y));
                    if (dFence > trailAllow && dCur > trailAllow) {
                        // Wrong-coordinate-space trail entry (see gate note).
                        if (::getenv("MAGERIE_STROKE_DIAG")) {
                            fprintf(stderr,
                                    "[STROKE-DIAG] trail spike rejected: (%ld,%ld) "
                                    "fence=(%ld,%ld) cur=(%ld,%ld) allow=%.0f\n",
                                    hx, hy, g_mouseTrailFenceX, g_mouseTrailFenceY,
                                    screen.x, screen.y, trailAllow);
                        }
                        continue;
                    }
                    prevX = hx;
                    prevY = hy;
                    POINT client = { hx, hy };
                    ScreenToClient(hwnd, &client);
                    PointerEvent ev = BuildPointerEvent(
                        hwnd, wParam,
                        MAKELPARAM(client.x & 0xFFFF, client.y & 0xFFFF),
                        PointerEventType::Move, 0);
                    // Historical sample: swap the fresh QPC stamp for the
                    // trail time mapped into the same seconds domain.
                    const int32_t ageMs = static_cast<int32_t>(msgTime - hist[i].time);
                    if (nowSec > 0.0 && ageMs > 0) {
                        ev.timestamp = nowSec - static_cast<double>(ageMs) / 1000.0;
                    }
                    SpikeFilterMoveDispatch(app, ev);
                }
            }
        }
    }

    g_mouseTrailFenceTime = msgTime;
    g_mouseTrailFenceX = screen.x;
    g_mouseTrailFenceY = screen.y;
    SpikeFilterMoveDispatch(app, BuildPointerEvent(hwnd, wParam, lParam,
                                                   PointerEventType::Move, 0));
}

// ── WM_POINTER pen path (#397 / #395 P1c) ─────────────────────────────────
//
// Pens deliver WM_POINTERDOWN/UPDATE/UP with real pressure; the legacy
// WM_MOUSE* path only ever sees the synthesized mouse messages (flat 0.5).
// We handle pointer messages ONLY for PT_PEN: handling one suppresses the
// system's mouse synthesis for that input, so a pen stroke arrives exactly
// once, with pressure. Every other pointer type (mouse/touch/touchpad) falls
// through to DefWindowProc, which keeps synthesizing the legacy mouse
// messages the existing path handles - zero behavior change off-pen.
//
// The pen's trigger button is remembered from Down to Up (a barrel-button
// press maps to right-click like other Windows apps); tilt/twist flow into
// PointerEvent's stylus fields (#399) - see BuildPenPointerEvent for the
// degrees -> normalized-vector conversion.

// Pen contact state: trigger button captured at Down (pointerFlags on Up no
// longer carry the pressed button), single active pen assumed (multi-pen
// hardware is out of scope until PointerEvent grows per-id tracking).
uint32_t g_penTriggerButton = 0;

// Last dispatched pen position (screen px), for the coalesced-history
// plausibility gate below — the pen twin of the mouse-trail fence.
LONG g_penLastScreenX = LONG_MIN;
LONG g_penLastScreenY = LONG_MIN;

// The pen in contact (0 = none): a WM_POINTERLEAVE from any OTHER pointer (a
// palm or touch contact lifting mid-stroke) must not end the pen's contact
// state (#767 W3).
UINT32 g_penPointerId = 0;

// The last pen sample dispatched to the app, so an Up whose own sample cannot
// be read still ends the stroke where it was (#767 W1).
PointerEvent g_penLastEvent{};
bool g_penHasLastEvent = false;

// The OS cursor follows the Windows Ink pen (#966). Windows moves the cursor
// for a pen only when it promotes the pen to mouse input, and Magerie takes
// the pen's WM_POINTER messages itself, so the cursor stayed where the mouse
// had left it. A Wacom trace (MAGERIE_CURSOR_DIAG): Windows
// never hid it either. Over chrome the arrow showed there, away from the pen,
// and every lift's capture-release WM_MOUSEMOVE, which Windows sends at the
// cursor, came from there: taken as the mouse, it flashed the ring bitmap.
// Now each pen sample puts the cursor on the pen, as promotion would. The
// moves that follow, and a capture's end, land where the pen put it, so a
// move at one of the pen's recent spots is the pen's own; a real mouse moves
// the cursor off them, and the first such move forgets them. Under --test the
// cursor is a fake one: a run never moves the person's.
constexpr int kPenSpots = 8;
POINT g_penSpots[kPenSpots] = {};
int g_penSpotCount = 0;  // valid entries, newest at g_penSpots[0]
POINT g_testCursor = {};

bool CursorPos(POINT* p) {
    if (g_testConfig.testMode) {
        *p = g_testCursor;
        return true;
    }
    return GetCursorPos(p) != FALSE;
}

void NotePenSpot(POINT screen) {
    if (g_penSpotCount > 0 && g_penSpots[0].x == screen.x && g_penSpots[0].y == screen.y) return;
    for (int i = std::min(g_penSpotCount, kPenSpots - 1); i > 0; --i) g_penSpots[i] = g_penSpots[i - 1];
    g_penSpots[0] = screen;
    g_penSpotCount = std::min(g_penSpotCount + 1, kPenSpots);
    if (g_testConfig.testMode) g_testCursor = screen;
    else SetCursorPos(screen.x, screen.y);
}

bool MouseMoveIsPensOwn(HWND hwnd, LPARAM lParam) {
    POINT p = { GET_X_LPARAM(lParam), GET_Y_LPARAM(lParam) };
    ClientToScreen(hwnd, &p);
    for (int i = 0; i < g_penSpotCount; ++i) {
        const LONG dx = p.x - g_penSpots[i].x;
        const LONG dy = p.y - g_penSpots[i].y;
        if (dx >= -1 && dx <= 1 && dy >= -1 && dy <= 1) return true;
    }
    g_penSpotCount = 0;
    return false;
}

// ── Device provenance: mouse input is swallowed while the pen is in
// contact (#564 round 3, the ACTUAL root cause). Field repro: pressing a
// Wacom ExpressKey mid-stroke pops the driver's on-screen overlay, whose
// show/hide makes Windows re-report the idle PHYSICAL MOUSE — a genuine
// WM_MOUSEMOVE at the mouse's resting position (exactly where the stray
// lines pointed: "where the mouse cursor last was before I picked up the
// pen"). Two+ such samples at one spot defeat any coordinate-plausibility
// filter (they self-confirm — round 2's documented residual). The correct
// invariant is provenance, not plausibility: we handle WM_POINTER for
// pens, which suppresses the system's mouse synthesis for pen input, so
// every WM_MOUSE* arriving between pen-down and pen-up is from a DIFFERENT
// device and must not steer the stroke. Touch falls through to mouse
// synthesis, so this also palm-rejects while inking. Failsafes clear the
// flag on pen-up, pointer-leave, capture loss, and focus loss so a lost
// pen-up can never wedge the mouse dead.
bool g_penInContact = false;
bool g_penSwallowLogged = false;

bool SwallowMouseDuringPenContact(const char* what, LPARAM lParam) {
    if (!g_penInContact) return false;
    if (!g_penSwallowLogged) {
        g_penSwallowLogged = true;
        fprintf(stderr,
                "[input] #564 %s during pen contact swallowed at (%d,%d)\n",
                what, GET_X_LPARAM(lParam), GET_Y_LPARAM(lParam));
    }
    return true;
}

// ── Wintab pen path (#898) ────────────────────────────────────────────────
//
// A driver with Windows Ink off sends the pen as Wintab packets plus
// synthesized mouse messages (WintabInput.h). The packets drive the board:
// tip down, move and tip up as pen events, hover as pen moves. The driver's
// mouse messages for the same pen are swallowed while it is in range: the
// provenance rule above, widened from contact to range, because its
// synthesized moves would double the hover and its click the press.
//
// Windows Ink wins: the first WM_POINTER pen message latches it, ends any
// Wintab stroke and closes the context, so a driver that serves both paints
// through the WM_POINTER path alone.
//
// Failsafe: a driver's mouse message comes with its packet, so a mouse
// message more than kWintabQuietSec after the last packet is another device,
// or a pen that left without saying so. It ends the Wintab state (the stroke
// at its last sample, #767 W1) and goes through. Measured on an XP-Pen Deco 01
// V3 (2026-10-18, MAGERIE_WINTAB_DIAG): its mouse messages came at most 4.7 ms
// after their packet (p99 2.6 ms, n 2001; packets every 4 ms, p99 8 ms), so
// 250 ms is ~50x margin and still frees a real mouse at once to the eye.
constexpr double kWintabQuietSec = 0.25;
constexpr UINT32 kWintabPointerId = 0x898;
bool g_wintabInRange = false;
bool g_wintabInContact = false;
double g_wintabLastPacketSec = 0.0;  // QPC seconds the last packet arrived
double g_wintabLastSampleSec = 0.0;  // the last sample's timestamp (monotonic)
uint32_t g_wintabTriggerButton = 0;
bool g_inkLatched = false;
// The pen's end for this visit (#899): decided on the first packet in range
// and kept until the pen leaves. A pen's end changes only when it leaves and
// comes back; a driver's TPS_INVERT that flickers or sticks mid-hover or
// mid-stroke switched the tool on every packet, a whole-tree render inside
// the pointer dispatch each time.
bool g_wintabEndKnown = false;
bool g_wintabEraserEnd = false;

// End a Wintab stroke at `up` (the lift's own sample) or, without one, at the
// last sample the app saw.
void EndWintabContact(magerie::App* app, const PointerEvent* up) {
    if (!g_wintabInContact) return;
    g_wintabInContact = false;
    PointerEvent ev;
    bool haveUp = true;
    if (up) {
        ev = *up;
    } else if (g_penHasLastEvent) {
        ev = g_penLastEvent;
        ev.type = PointerEventType::Up;
        ev.button = g_wintabTriggerButton;
        ev.buttons = 0;
        ev.pressure = 0.0f;
        ev.modifiers = magerie::ModifiersNow();
        ev.timestamp = magerie::InputEventSeconds();
    } else {
        haveUp = false;
    }
    if (app && haveUp) {
        SpikeFilterEnd(app, ev);
        app->OnPointerEvent(ev);
    } else {
        SpikeFilterCancel();
    }
    g_wintabTriggerButton = 0;
    g_penHasLastEvent = false;
    ReleaseCapture();
}

// True: a mouse message that belongs to the Wintab pen, to swallow.
bool WintabOwnsMouse(magerie::App* app, const char* what) {
    if (!g_wintabInRange && !g_wintabInContact) return false;
    const double quietMs = (magerie::InputEventSeconds() - g_wintabLastPacketSec) * 1000.0;
    if (quietMs <= kWintabQuietSec * 1000.0) {
        magerie::wintab::Diag("mouse %s quiet=%.1fms swallowed", what, quietMs);
        return true;
    }
    magerie::wintab::Diag("mouse %s quiet=%.1fms releases the pen", what, quietMs);
    EndWintabContact(app, nullptr);
    g_wintabInRange = false;
    return false;
}

// Build a PointerEvent from one POINTER_PEN_INFO sample. Screen px -> client
// logical points; pressure 0-1024 normalized to 0-1; tilt degrees -> the
// normalized sin() vector; twist degrees verbatim. A pen without
// PEN_MASK_PRESSURE has no pressure: in contact it paints at 1.0 like a mouse
// (#861), hovering 0. A pressure pen's 0 is a real 0: Windows Ink sends one
// in contact as the tip lifts, and 1.0 there was a full dab at the stroke's end.
PointerEvent BuildPenPointerEvent(HWND hwnd, const POINTER_PEN_INFO& pi,
                                         PointerEventType type, uint32_t triggerButton) {
    UINT dpi = GetDpiForWindow(hwnd);
    const float dpiScale = dpi / 96.0f;

    PointerEvent ev;
    ev.type = type;
    POINT pt = pi.pointerInfo.ptPixelLocation;
    ScreenToClient(hwnd, &pt);
    ev.x = pt.x / dpiScale;
    ev.y = pt.y / dpiScale;
    ev.pointerId = pi.pointerInfo.pointerId;
    ev.pointerType = PointerType::Pen;
    ev.button = triggerButton;
    ev.buttons = 0;
    if (pi.pointerInfo.pointerFlags & POINTER_FLAG_FIRSTBUTTON) ev.buttons |= MouseButton::Left;
    if (pi.pointerInfo.pointerFlags & POINTER_FLAG_SECONDBUTTON) ev.buttons |= MouseButton::Right;
    ev.modifiers = magerie::ModifiersNow();
    const bool inContact = (pi.pointerInfo.pointerFlags & POINTER_FLAG_INCONTACT) != 0;
    ev.pressure = (pi.penMask & PEN_MASK_PRESSURE) ? static_cast<float>(pi.pressure) / 1024.0f
                                                   : (inContact ? 1.0f : 0.0f);
    // Tilt: POINTER_PEN_INFO reports each axis in DEGREES from vertical
    // (-90..90), valid only under the corresponding PEN_MASK_TILT_* bit.
    // PointerEvent wants the macOS NSEvent.tilt form (see PointerEvent.h): a
    // normalized [-1, 1] vector, magnitude ~ sin(tilt angle) per axis, so
    // convert with tiltNorm = sin(radians(tiltDeg)). Axes without the mask
    // bit stay 0 (= reported upright).
    constexpr float kDegToRad = 3.14159265358979323846f / 180.0f;
    if (pi.penMask & PEN_MASK_TILT_X) {
        ev.tiltX = std::sin(static_cast<float>(pi.tiltX) * kDegToRad);
    }
    if (pi.penMask & PEN_MASK_TILT_Y) {
        ev.tiltY = std::sin(static_cast<float>(pi.tiltY) * kDegToRad);
    }
    // Twist: barrel rotation in degrees (0..359, art pens) - the same unit
    // PointerEvent.twist carries from Mac's NSEvent.rotation. 0 when absent.
    if (pi.penMask & PEN_MASK_ROTATION) {
        ev.twist = static_cast<float>(pi.rotation);
    }
    // The eraser end (#899): INVERTED while it hovers, ERASER once it
    // touches (some drivers set only ERASER).
    ev.eraser = (pi.penFlags & (PEN_FLAG_INVERTED | PEN_FLAG_ERASER)) != 0;
    // Same QPC time domain as the mouse path: POINTER_INFO.PerformanceCount
    // is the QPC tick of the SAMPLE (not the message), so coalesced history
    // replays with true per-sample dt for the brush velocity estimator.
    LARGE_INTEGER freq;
    if (QueryPerformanceFrequency(&freq) && freq.QuadPart) {
        ev.timestamp = static_cast<double>(pi.pointerInfo.PerformanceCount) /
                       static_cast<double>(freq.QuadPart);
    }
    return ev;
}

struct TestPen {
    bool active = false;
    bool inContact = false;
    bool failNextRead = false;
    bool hasPressure = true;                 // PEN_MASK_PRESSURE on the samples
    UINT32 pressure = 512;                   // raw POINTER_PEN_INFO pressure while in contact
    PEN_FLAGS penFlags = PEN_FLAG_NONE;
    std::vector<POINTER_PEN_INFO> samples;   // this message's samples, oldest first
};
TestPen g_testPen;

struct TestWintab {
    uint32_t pressure = 512;
    uint32_t buttons = 0;
    int azimuth = 0;
    int altitude = 900;  // upright
    bool inverted = false;
    double lastScreenX = 0, lastScreenY = 0;
};
TestWintab g_testWintab;

bool TestPenOwns(UINT32 pointerId) {
    return g_testPen.active && pointerId == kTestPenPointerId;
}

bool PenPointerType(UINT32 pointerId, POINTER_INPUT_TYPE* type) {
    if (TestPenOwns(pointerId)) {
        *type = PT_PEN;
        return true;
    }
    return GetPointerType(pointerId, type) != FALSE;
}

bool PenInfo(UINT32 pointerId, POINTER_PEN_INFO* pi) {
    if (TestPenOwns(pointerId)) {
        if (g_testPen.failNextRead) {
            g_testPen.failNextRead = false;
            return false;
        }
        if (g_testPen.samples.empty()) return false;
        *pi = g_testPen.samples.back();
        return true;
    }
    return GetPointerPenInfo(pointerId, pi) != FALSE;
}

// Same contract as GetPointerPenInfoHistory: a null buffer asks for the
// count; the samples come back newest first. A buffer smaller than the
// history gets the newest entries, and *count still comes back as the TOTAL
// available, not the number written (#909).
bool PenInfoHistory(UINT32 pointerId, UINT32* count, POINTER_PEN_INFO* out) {
    if (TestPenOwns(pointerId)) {
        const UINT32 n = static_cast<UINT32>(g_testPen.samples.size());
        if (!out) {
            *count = n;
            return true;
        }
        const UINT32 m = std::min(*count, n);
        for (UINT32 i = 0; i < m; ++i) out[i] = g_testPen.samples[n - 1 - i];
        *count = n;
        return true;
    }
    return GetPointerPenInfoHistory(pointerId, count, out) != FALSE;
}

// Every pen sample the app sees goes through here, so an Up whose own sample
// cannot be read can still end the stroke at the last one (W1).
void DispatchPenMove(magerie::App* app, const PointerEvent& ev) {
    g_penLastEvent = ev;
    g_penHasLastEvent = true;
    SpikeFilterMoveDispatch(app, ev);
}

// The first WM_POINTER pen message: the driver serves Windows Ink, which wins
// over Wintab for the rest of the run (#898).
void LatchWindowsInk(magerie::App* app) {
    if (g_inkLatched) return;
    g_inkLatched = true;
    if (!magerie::wintab::IsOpen()) return;
    magerie::wintab::Diag("windows ink latched: wintab closed");
    EndWintabContact(app, nullptr);
    g_wintabInRange = false;
    magerie::wintab::Close();
}

// Handle a WM_POINTERDOWN/UPDATE/UP for a pen. Returns true when the message
// was a pen's and was dispatched (caller returns 0, suppressing mouse
// synthesis); false for every other pointer type (caller falls through to
// DefWindowProc).
bool HandlePenPointerMessage(HWND hwnd, magerie::App* app, UINT msg, WPARAM wParam) {
    const UINT32 pointerId = GET_POINTERID_WPARAM(wParam);
    POINTER_INPUT_TYPE ptype = PT_POINTER;
    if (!PenPointerType(pointerId, &ptype) || ptype != PT_PEN) return false;
    LatchWindowsInk(app);
    if (!app) return true;  // pen input before the app exists: swallow

    switch (msg) {
        case WM_POINTERDOWN: {
            POINTER_PEN_INFO pi;
            if (!PenInfo(pointerId, &pi)) return true;
            // Keep GetCapture() == hwnd true during pen strokes so the gates
            // built on it (hot-reload deferral in the main loop) hold; the
            // pointer contact itself is implicitly captured by the system.
            SetCapture(hwnd);
            g_penInContact = true;
            g_penPointerId = pointerId;
            g_penSwallowLogged = false;
            g_penTriggerButton =
                (pi.pointerInfo.pointerFlags & POINTER_FLAG_SECONDBUTTON) ? 2u : 0u;
            g_penLastScreenX = pi.pointerInfo.ptPixelLocation.x;
            g_penLastScreenY = pi.pointerInfo.ptPixelLocation.y;
            NotePenSpot(pi.pointerInfo.ptPixelLocation);
            {
                PointerEvent down = BuildPenPointerEvent(hwnd, pi, PointerEventType::Down,
                                                         g_penTriggerButton);
                SpikeFilterBegin(down);
                g_penLastEvent = down;
                g_penHasLastEvent = true;
                app->OnPointerEvent(down);
            }
            return true;
        }
        case WM_POINTERUPDATE: {
            // #395 P1c coalesced harvest: pens sample faster (up to 240Hz)
            // than the message pump delivers; Windows coalesces the extras
            // into per-pointer history. In contact, replay ALL samples
            // oldest-first so the brush integrates the full path with true
            // per-sample timestamps (the Mac gets the same density by turning
            // event coalescing off for the stroke, MetalView.mm). Capped at
            // the kPenHistoryCap newest samples as a cost bound (#399): about
            // 1 s of a 240 Hz pen, where the old 64 (~270 ms) drew any longer
            // hitch's oldest stretch as a straight line (#909). A HOVERING pen
            // dispatches only the newest sample: each replayed one is a full
            // hit-test and JS pointer move, and hover paints nothing (#767 W2).
            // So does any drag outside a stroke (#965): the replay is the
            // stroke's low-latency input, as for the mouse trail and the
            // Mac; a slider fed 256 samples a message froze for a minute.
            constexpr UINT32 kPenHistoryCap = 256;
            UINT32 count = 0;
            if (g_penInContact && app->IsLowLatencyInput()) PenInfoHistory(pointerId, &count, nullptr);
            if (count > 1) {
                std::vector<POINTER_PEN_INFO> hist(std::min(count, kPenHistoryCap));
                count = static_cast<UINT32>(hist.size());
                // The read sets count to the TOTAL history, which can exceed
                // the buffer; only the buffer's worth is filled (#909).
                if (PenInfoHistory(pointerId, &count, hist.data()) && count > 0) {
                    count = std::min(count, static_cast<UINT32>(hist.size()));
                    // History is newest-first; dispatch oldest-first.
                    //
                    // PLAUSIBILITY GATE (pen twin of the mouse-trail gate
                    // above; field report 2026-08-19: intermittent one-sample
                    // spikes painting a straight line and back). hist[0] is
                    // this message's own sample; every OLDER entry is a
                    // coalesced in-between and must lie near the segment
                    // [last dispatched -> hist[0]]. Anything far from BOTH
                    // endpoints is discarded as corrupt history. Rejection
                    // just loses one in-between sample.
                    const POINT cur = hist[0].pointerInfo.ptPixelLocation;
                    double allow = 1e9;
                    if (g_penLastScreenX != LONG_MIN) {
                        allow = std::hypot(
                            static_cast<double>(cur.x - g_penLastScreenX),
                            static_cast<double>(cur.y - g_penLastScreenY)) * 3.0 + 96.0;
                    }
                    for (UINT32 i = count; i-- > 0;) {
                        if (i > 0 && g_penLastScreenX != LONG_MIN) {
                            const POINT p = hist[i].pointerInfo.ptPixelLocation;
                            const double dLast = std::hypot(
                                static_cast<double>(p.x - g_penLastScreenX),
                                static_cast<double>(p.y - g_penLastScreenY));
                            const double dCur = std::hypot(
                                static_cast<double>(p.x - cur.x),
                                static_cast<double>(p.y - cur.y));
                            if (dLast > allow && dCur > allow) {
                                if (::getenv("MAGERIE_STROKE_DIAG")) {
                                    fprintf(stderr,
                                            "[STROKE-DIAG] pen history spike rejected: "
                                            "(%ld,%ld) last=(%ld,%ld) cur=(%ld,%ld) allow=%.0f\n",
                                            p.x, p.y, g_penLastScreenX, g_penLastScreenY,
                                            cur.x, cur.y, allow);
                                }
                                continue;
                            }
                        }
                        DispatchPenMove(app, BuildPenPointerEvent(
                            hwnd, hist[i], PointerEventType::Move, 0));
                    }
                    g_penLastScreenX = cur.x;
                    g_penLastScreenY = cur.y;
                    NotePenSpot(cur);
                    return true;
                }
            }
            POINTER_PEN_INFO pi;
            if (PenInfo(pointerId, &pi)) {
                g_penLastScreenX = pi.pointerInfo.ptPixelLocation.x;
                g_penLastScreenY = pi.pointerInfo.ptPixelLocation.y;
                NotePenSpot(pi.pointerInfo.ptPixelLocation);
                DispatchPenMove(app, BuildPenPointerEvent(
                    hwnd, pi, PointerEventType::Move, 0));
            }
            return true;
        }
        case WM_POINTERUP: {
            // The Up always reaches the app (#767 W1). When its own sample
            // cannot be read, it ends the stroke at the last sample the app
            // saw: dropping it left the stroke live, painting on hover, until
            // the next press threw the whole stroke away.
            POINTER_PEN_INFO pi;
            PointerEvent up;
            bool haveUp = false;
            if (PenInfo(pointerId, &pi)) {
                up = BuildPenPointerEvent(hwnd, pi, PointerEventType::Up, g_penTriggerButton);
                NotePenSpot(pi.pointerInfo.ptPixelLocation);
                haveUp = true;
            } else if (g_penHasLastEvent) {
                up = g_penLastEvent;
                up.type = PointerEventType::Up;
                up.button = g_penTriggerButton;
                up.buttons = 0;
                up.pressure = 0.0f;
                up.modifiers = magerie::ModifiersNow();
                LARGE_INTEGER qpc, freq;
                if (QueryPerformanceCounter(&qpc) && QueryPerformanceFrequency(&freq) && freq.QuadPart) {
                    up.timestamp = static_cast<double>(qpc.QuadPart) / static_cast<double>(freq.QuadPart);
                }
                haveUp = true;
            }
            if (haveUp) {
                SpikeFilterEnd(app, up);
                app->OnPointerEvent(up);
            } else {
                SpikeFilterCancel();
            }
            g_penTriggerButton = 0;
            g_penInContact = false;
            g_penPointerId = 0;
            g_penHasLastEvent = false;
            ReleaseCapture();
            return true;
        }
        default:
            return false;
    }
}

// A PointerEvent from one Wintab sample: screen physical px -> client logical
// points, as BuildPenPointerEvent maps a WM_POINTER sample.
PointerEvent BuildWintabPointerEvent(HWND hwnd, const magerie::wintab::Sample& s,
                                            PointerEventType type, uint32_t triggerButton,
                                            double timestamp) {
    const double dpiScale = GetDpiForWindow(hwnd) / 96.0;
    POINT origin = {0, 0};
    ClientToScreen(hwnd, &origin);
    PointerEvent ev;
    ev.type = type;
    ev.x = static_cast<float>((s.screenX - origin.x) / dpiScale);
    ev.y = static_cast<float>((s.screenY - origin.y) / dpiScale);
    ev.pointerId = kWintabPointerId;
    ev.pointerType = PointerType::Pen;
    ev.button = triggerButton;
    ev.buttons = 0;
    if (s.buttons & 1u) ev.buttons |= MouseButton::Left;
    if (s.buttons & 2u) ev.buttons |= MouseButton::Right;
    ev.modifiers = magerie::ModifiersNow();
    ev.pressure = s.pressure;
    ev.tiltX = s.tiltX;
    ev.tiltY = s.tiltY;
    ev.twist = s.twist;
    ev.eraser = s.eraser;
    ev.timestamp = timestamp;
    return ev;
}

// WT_PACKET: every queued packet, oldest first. In a stroke each is a move;
// hovering or in any other drag, only the newest of a run (the WM_POINTER
// path's rule, #767 W2, #965). Low latency is read per packet: the stroke
// turns it on inside its own down's dispatch.
void HandleWintabPacket(HWND hwnd, magerie::App* app, LPARAM ctx) {
    std::vector<magerie::wintab::Sample> samples;
    if (!magerie::wintab::Drain(static_cast<uintptr_t>(ctx), samples) || samples.empty()) return;
    const double now = magerie::InputEventSeconds();
    g_wintabLastPacketSec = now;
    // The driver's packet clock (ms) anchored to the newest packet's arrival,
    // kept monotonic, so the brush sees true per-sample spacing.
    const uint32_t newestMs = samples.back().timeMs;
    for (size_t i = 0; i < samples.size(); ++i) {
        magerie::wintab::Sample s = samples[i];
        double ts = now - static_cast<double>(newestMs - s.timeMs) / 1000.0;
        if (ts <= g_wintabLastSampleSec) ts = g_wintabLastSampleSec + 1e-6;
        g_wintabLastSampleSec = ts;
        if (magerie::wintab::DiagEnabled()) {
            POINT cursor = {0, 0};
            GetCursorPos(&cursor);
            magerie::wintab::Diag("packet pk=%u screen=(%.2f,%.2f) cursor=(%ld,%ld) buttons=%u pressure=%.3f tilt=(%.2f,%.2f) eraser=%d leaving=%d",
                                  s.timeMs, s.screenX, s.screenY, cursor.x, cursor.y, s.buttons,
                                  s.pressure, s.tiltX, s.tiltY, s.eraser ? 1 : 0, s.leaving ? 1 : 0);
        }
        if (s.leaving) {
            EndWintabContact(app, nullptr);
            g_wintabInRange = false;
            continue;
        }
        // The first packet of a visit decides its end (the trace above logs
        // each packet's own bit). Every way out of range clears it: a leaving
        // packet, WT_PROXIMITY, and the quiet failsafe in WintabOwnsMouse.
        if (!g_wintabInRange) g_wintabEndKnown = false;
        if (!g_wintabEndKnown) {
            g_wintabEraserEnd = s.eraser;
            g_wintabEndKnown = true;
        }
        s.eraser = g_wintabEraserEnd;
        g_wintabInRange = true;
        if (!app) continue;
        const bool tip = (s.buttons & 1u) != 0;
        if (tip && !g_wintabInContact) {
            // Capture for the stroke, as the WM_POINTER path does: the gates
            // built on GetCapture() (hot-reload deferral) hold.
            SetCapture(hwnd);
            g_wintabInContact = true;
            g_wintabTriggerButton = (s.buttons & 2u) ? 2u : 0u;
            PointerEvent down = BuildWintabPointerEvent(hwnd, s, PointerEventType::Down,
                                                        g_wintabTriggerButton, ts);
            SpikeFilterBegin(down);
            g_penLastEvent = down;
            g_penHasLastEvent = true;
            app->OnPointerEvent(down);
        } else if (!tip && g_wintabInContact) {
            PointerEvent up = BuildWintabPointerEvent(hwnd, s, PointerEventType::Up,
                                                      g_wintabTriggerButton, ts);
            EndWintabContact(app, &up);
        } else {
            // A run of moves ends at the last packet; in contact also before a
            // leave or a lift, so the drag ends where the pen did.
            const bool runEnds = i + 1 == samples.size() ||
                                 (g_wintabInContact && (samples[i + 1].leaving ||
                                                        (samples[i + 1].buttons & 1u) == 0));
            if ((g_wintabInContact && app->IsLowLatencyInput()) || runEnds) {
                DispatchPenMove(app, BuildWintabPointerEvent(hwnd, s, PointerEventType::Move, 0, ts));
            }
        }
    }
}

// WT_PROXIMITY: LOWORD(lParam) is entering the context. Leaving ends a stroke
// still down at its last sample.
void HandleWintabProximity(magerie::App* app, WPARAM ctx, LPARAM lParam) {
    if (!magerie::wintab::IsOurContext(static_cast<uintptr_t>(ctx))) return;
    const bool entering = LOWORD(lParam) != 0;
    magerie::wintab::Diag("proximity %s", entering ? "in" : "out");
    // In or out, the next packet decides the pen's end afresh (#899).
    g_wintabEndKnown = false;
    if (entering) {
        g_wintabInRange = true;
        g_wintabLastPacketSec = magerie::InputEventSeconds();
    } else {
        EndWintabContact(app, nullptr);
        g_wintabInRange = false;
    }
}

} // namespace

bool HandlePointerMessage(HWND hwnd, App* app, UINT uMsg, WPARAM wParam, LPARAM lParam, LRESULT* out) {
    g_window = hwnd;
    switch (uMsg) {
        // #397: pen input arrives here with real pressure; handling it
        // suppresses the synthesized mouse messages for that stroke. Non-pen
        // pointers break to DefWindowProc, which synthesizes the legacy
        // WM_MOUSE* input the cases below handle - mice are untouched.
        case WM_POINTERDOWN:
        case WM_POINTERUPDATE:
        case WM_POINTERUP: {
            if (HandlePenPointerMessage(hwnd, app, uMsg, wParam)) return Handled(out, 0);
            break;
        }

        // #898: a Wintab pen (the driver's Windows Ink off). The driver's
        // mouse messages for it are swallowed below (WintabOwnsMouse).
        case magerie::wintab::kMsgPacket: {
            HandleWintabPacket(hwnd, app, lParam);
            return Handled(out, 0);
        }
        case magerie::wintab::kMsgProximity: {
            HandleWintabProximity(app, wParam, lParam);
            return Handled(out, 0);
        }
        case WM_ACTIVATE: {
            magerie::wintab::SetActive(LOWORD(wParam) != WA_INACTIVE);
            return Handled(out, DefWindowProc(hwnd, uMsg, wParam, lParam));
        }

        case WM_MOUSEMOVE: {
            if (g_testConfig.testMode) {
                // A mouse move is where the cursor is.
                g_testCursor = { GET_X_LPARAM(lParam), GET_Y_LPARAM(lParam) };
                ClientToScreen(hwnd, &g_testCursor);
            }
            if (WintabOwnsMouse(app, "move")) return Handled(out, 0);
            if (SwallowMouseDuringPenContact("mouse move", lParam)) return Handled(out, 0);
            if (MouseMoveIsPensOwn(hwnd, lParam)) return Handled(out, 0);
            if (app) {
                DispatchMouseMoveWithTrail(hwnd, app, wParam, lParam);
            }
            return Handled(out, 0);
        }

        case WM_LBUTTONDOWN: {
            if (WintabOwnsMouse(app, "down")) return Handled(out, 0);
            if (SwallowMouseDuringPenContact("mouse down", lParam)) return Handled(out, 0);
            SetCapture(hwnd);
            // Fence the mouse trail at the press so a paint stroke that
            // enables low-latency input never replays pre-press hover trail.
            ResetMouseTrailFence(hwnd, lParam);
            if (app) {
                PointerEvent down = BuildPointerEvent(hwnd, wParam, lParam,
                                                      PointerEventType::Down, 0);
                SpikeFilterBegin(down);
                app->OnPointerEvent(down);
            }
            return Handled(out, 0);
        }

        case WM_LBUTTONUP: {
            if (WintabOwnsMouse(app, "up")) return Handled(out, 0);
            if (SwallowMouseDuringPenContact("mouse up", lParam)) return Handled(out, 0);
            if (app) {
                PointerEvent up = BuildPointerEvent(hwnd, wParam, lParam,
                                                    PointerEventType::Up, 0);
                SpikeFilterEnd(app, up);
                app->OnPointerEvent(up);
            }
            // Release only when no buttons remain pressed — keeps capture
            // alive through a multi-button drag (e.g. release left while
            // still holding right for a context-menu drag).
            if ((wParam & (MK_LBUTTON | MK_RBUTTON | MK_MBUTTON)) == 0) {
                ReleaseCapture();
            }
            return Handled(out, 0);
        }

        case WM_RBUTTONDOWN: {
            // A barrel button the driver maps to right-click: the pen's
            // trigger button at contact carries it (g_wintabTriggerButton).
            if (WintabOwnsMouse(app, "right down")) return Handled(out, 0);
            SetCapture(hwnd);
            if (app) {
                app->OnPointerEvent(BuildPointerEvent(hwnd, wParam, lParam,
                                                      PointerEventType::Down, 2));
            }
            return Handled(out, 0);
        }

        case WM_RBUTTONUP: {
            if (WintabOwnsMouse(app, "right up")) return Handled(out, 0);
            if (app) {
                app->OnPointerEvent(BuildPointerEvent(hwnd, wParam, lParam,
                                                      PointerEventType::Up, 2));
            }
            if ((wParam & (MK_LBUTTON | MK_RBUTTON | MK_MBUTTON)) == 0) {
                ReleaseCapture();
            }
            return Handled(out, 0);
        }

        case WM_MBUTTONDOWN: {
            if (WintabOwnsMouse(app, "middle down")) return Handled(out, 0);
            SetCapture(hwnd);
            if (app) {
                app->OnPointerEvent(BuildPointerEvent(hwnd, wParam, lParam,
                                                      PointerEventType::Down, 1));
            }
            return Handled(out, 0);
        }

        case WM_MBUTTONUP: {
            if (WintabOwnsMouse(app, "middle up")) return Handled(out, 0);
            if (app) {
                app->OnPointerEvent(BuildPointerEvent(hwnd, wParam, lParam,
                                                      PointerEventType::Up, 1));
            }
            if ((wParam & (MK_LBUTTON | MK_RBUTTON | MK_MBUTTON)) == 0) {
                ReleaseCapture();
            }
            return Handled(out, 0);
        }

        case WM_MOUSEWHEEL: {
            // Vertical scroll. WM_MOUSEWHEEL delivers screen coords (not
            // client coords like the button messages), so convert first.
            int x = GET_X_LPARAM(lParam);
            int y = GET_Y_LPARAM(lParam);
            POINT pt = {x, y};
            ScreenToClient(hwnd, &pt);
            int delta = GET_WHEEL_DELTA_WPARAM(wParam);

            if (app) {
                UINT dpi = GetDpiForWindow(hwnd);
                float dpiScale = dpi / 96.0f;
                float lx = pt.x / dpiScale;
                float ly = pt.y / dpiScale;

                // Mouse wheel zooms the board (no modifier needed). Windows
                // mice can't emit pinch gestures, so the wheel is the zoom
                // control. We try scroll first: if the cursor is over a
                // scrollable element (panel, list, dropdown, multiline input)
                // it consumes the wheel and we don't zoom. Only an unconsumed
                // wheel — over the node-graph canvas (opts out of
                // scroll-to-pan on Windows) or an element that DECLINED the
                // scroll (onScroll returned false, e.g. the Video Timeline's
                // vertical wheel) — falls through to zoom toward the cursor.
                // One WHEEL_DELTA notch → 40 px scroll or 0.1 magnification,
                // sign-preserved so wheel-up zooms in.
                //
                // Shift+wheel = horizontal scroll (standard Windows
                // convention): deliver the delta on the X axis so horizontal
                // scrollables (the Video Timeline lanes, horizontal lists)
                // pan with it. Wheel-up = scroll left, matching
                // Explorer/browsers (positive deltaX pans the view left in
                // our Mac-natural-scroll pipeline).
                float deltaY = static_cast<float>(delta) / WHEEL_DELTA * 40.0f;
                // GET_KEYSTATE_WPARAM (not GetKeyState): synchronized with
                // this message, immune to queue/async races.
                bool shift = (GET_KEYSTATE_WPARAM(wParam) & MK_SHIFT) != 0;
                bool consumed = shift ? app->OnScroll(deltaY, 0, lx, ly, true)
                                      : app->OnScroll(0, deltaY, lx, ly, true);
                if (!consumed) {
                    float magnification = static_cast<float>(delta) / WHEEL_DELTA * 0.1f;
                    app->OnMagnify(magnification, lx, ly);
                }
                // No inline Render() here: like pointer events, wheel input just
                // marks dirty and the main loop's Update() -> Render() paints the
                // next frame. Rendering directly (before any Update) painted
                // stale Yoga rects AND consumed _layoutDirty, so a magnify's
                // React commit (timeline wheel-zoom) never got laid out until
                // the next unrelated interaction.
            }
            return Handled(out, 0);
        }

        case WM_MOUSEHWHEEL: {
            // Horizontal scroll (tilt wheel / touchpad horizontal pan).
            // Windows convention: positive = tilt RIGHT = scroll right (view
            // moves right, content left). Our shared pipeline uses
            // Mac-natural-scroll deltas where POSITIVE deltaX pans the view
            // LEFT, so negate. (The vertical axis needs no flip: wheel-up is
            // positive on both models.)
            int x = GET_X_LPARAM(lParam);
            int y = GET_Y_LPARAM(lParam);
            POINT pt = {x, y};
            ScreenToClient(hwnd, &pt);
            int delta = GET_WHEEL_DELTA_WPARAM(wParam);
            float deltaX = -(static_cast<float>(delta) / WHEEL_DELTA * 40.0f);

            if (app) {
                UINT dpi = GetDpiForWindow(hwnd);
                float dpiScale = dpi / 96.0f;
                app->OnScroll(deltaX, 0, pt.x / dpiScale, pt.y / dpiScale, true);
                // No inline Render() — see WM_MOUSEWHEEL.
            }
            return Handled(out, 0);
        }

        case WM_POINTERLEAVE: {
            // The pen left our window mid-anything: a lost pen-up must not
            // wedge the mouse-swallow (provenance flag) on. Only the pen's
            // own leave: a palm or touch contact lifting mid-stroke must not
            // switch the swallow off while the pen is still down (#767 W3).
            if (g_penInContact && GET_POINTERID_WPARAM(wParam) == g_penPointerId) {
                g_penInContact = false;
                g_penPointerId = 0;
            }
            return Handled(out, DefWindowProc(hwnd, uMsg, wParam, lParam));
        }
    }
    return false;
}

void PointerContactLost() {
    g_penInContact = false;
    g_penPointerId = 0;
    g_wintabInContact = false;
    SpikeFilterCancel();
}

void PointerFrame(HWND hwnd) {
    g_window = hwnd;
    StrokeDiagFrame();
}

bool CursorClientPos(HWND hwnd, float* x, float* y) {
    POINT p;
    if (!CursorPos(&p) || !ScreenToClient(hwnd, &p)) return false;
    const float dpiScale = GetDpiForWindow(hwnd) / 96.0f;
    *x = p.x / dpiScale;
    *y = p.y / dpiScale;
    return true;
}

bool HandlePointerTestInput(HWND hwnd, WPARAM op, LPARAM lParam) {
    switch (op) {
        case kTestInputReset:
            g_testPen = TestPen{};
            // A test that failed mid-stroke must not leave the next one's
            // mouse swallowed.
            g_penInContact = false;
            g_penPointerId = 0;
            g_penSpotCount = 0;
            g_testWintab = TestWintab{};
            magerie::wintab::Close();
            g_wintabInRange = false;
            g_wintabInContact = false;
            g_wintabEndKnown = false;
            g_inkLatched = false;
            return false;   // WinMain resets the rest
        case kTestPenContact:
            g_testPen.active = true;
            g_testPen.inContact = lParam != 0;
            return true;
        case kTestPenFrame:
            g_testPen.samples.clear();
            return true;
        case kTestPenSample: {
            g_testPen.active = true;
            const float scale = GetDpiForWindow(hwnd) / 96.0f;
            POINT pt = { static_cast<LONG>(std::lround((lParam & 0xFFFF) * scale)),
                         static_cast<LONG>(std::lround(((lParam >> 16) & 0xFFFF) * scale)) };
            ClientToScreen(hwnd, &pt);
            POINTER_PEN_INFO pi{};
            pi.pointerInfo.pointerType = PT_PEN;
            pi.pointerInfo.pointerId = kTestPenPointerId;
            pi.pointerInfo.ptPixelLocation = pt;
            pi.pointerInfo.pointerFlags = POINTER_FLAG_INRANGE;
            if (g_testPen.inContact) {
                pi.pointerInfo.pointerFlags |= POINTER_FLAG_INCONTACT | POINTER_FLAG_FIRSTBUTTON;
            }
            LARGE_INTEGER qpc;
            QueryPerformanceCounter(&qpc);
            pi.pointerInfo.PerformanceCount = static_cast<UINT64>(qpc.QuadPart);
            pi.penMask = g_testPen.hasPressure ? PEN_MASK_PRESSURE : PEN_MASK_NONE;
            pi.pressure = g_testPen.inContact && g_testPen.hasPressure ? g_testPen.pressure : 0;
            pi.penFlags = g_testPen.penFlags;
            g_testPen.samples.push_back(pi);
            return true;
        }
        case kTestWheel: {
            const uint64_t bits = static_cast<uint64_t>(lParam);
            const float scale = GetDpiForWindow(hwnd) / 96.0f;
            POINT pt = { static_cast<LONG>(std::lround((bits & 0xFFFF) * scale)),
                         static_cast<LONG>(std::lround(((bits >> 16) & 0xFFFF) * scale)) };
            ClientToScreen(hwnd, &pt);
            const WORD delta = static_cast<WORD>((bits >> 32) & 0xFFFF);
            const WORD keys = static_cast<WORD>((bits >> 48) & 0xFFFF);
            SendMessage(hwnd, WM_MOUSEWHEEL, MAKEWPARAM(keys, delta), MAKELPARAM(pt.x, pt.y));
            return true;
        }
        case kTestPenFailNextRead:
            g_testPen.failNextRead = true;
            return true;
        case kTestPenPressure:
            g_testPen.pressure = static_cast<UINT32>(lParam);
            return true;
        case kTestPenHasPressure:
            g_testPen.hasPressure = lParam != 0;
            return true;
        case kTestWintabOpen:
            g_inkLatched = false;
            magerie::wintab::OpenFakeForTests(hwnd);
            return true;
        case kTestWintabPressure:
            g_testWintab.pressure = static_cast<uint32_t>(lParam);
            return true;
        case kTestWintabButtons:
            g_testWintab.buttons = static_cast<uint32_t>(lParam);
            return true;
        case kTestWintabTilt:
            g_testWintab.azimuth = static_cast<int>(lParam & 0xFFFF);
            g_testWintab.altitude = static_cast<int>((lParam >> 16) & 0xFFFF);
            return true;
        case kTestWintabPacket: {
            const double scale = GetDpiForWindow(hwnd) / 96.0;
            POINT origin = {0, 0};
            ClientToScreen(hwnd, &origin);
            g_testWintab.lastScreenX = origin.x + (lParam & 0xFFFF) * scale;
            g_testWintab.lastScreenY = origin.y + ((lParam >> 16) & 0xFFFF) * scale;
            magerie::wintab::PushFakePacketForTests(g_testWintab.lastScreenX, g_testWintab.lastScreenY,
                                                   g_testWintab.pressure, g_testWintab.buttons,
                                                   g_testWintab.azimuth, g_testWintab.altitude,
                                                   g_testWintab.inverted, false);
            return true;
        }
        case kTestWintabLeave:
            magerie::wintab::PushFakePacketForTests(g_testWintab.lastScreenX, g_testWintab.lastScreenY,
                                                   0, 0, g_testWintab.azimuth, g_testWintab.altitude,
                                                   g_testWintab.inverted, true);
            return true;
        case kTestWintabAge:
            g_wintabLastPacketSec -= static_cast<double>(lParam) / 1000.0;
            return true;
        case kTestPenFlags:
            g_testPen.penFlags = static_cast<PEN_FLAGS>(lParam);
            return true;
        case kTestWintabInverted:
            g_testWintab.inverted = lParam != 0;
            return true;
        case kTestCursorMove: {
            POINT p = g_testCursor;
            ScreenToClient(hwnd, &p);
            SendMessage(hwnd, WM_MOUSEMOVE, 0, MAKELPARAM(p.x, p.y));
            return true;
        }
        default:
            return false;
    }
}

} // namespace magerie
