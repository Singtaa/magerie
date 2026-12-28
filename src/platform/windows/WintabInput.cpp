// Wintab pen input (#898): see WintabInput.h.
//
// The Wintab declarations below are the subset of the public Wintab 1.4 spec
// (wintab.h / pktdef.h) this file uses. The headers are not in the Windows
// SDK; each driver vendor ships wintab32.dll into System32.

#include "platform/windows/WintabInput.h"

#include <cmath>
#include <cstdarg>
#include <cstdio>
#include <cstdlib>
#include <deque>

namespace magerie::wintab {
namespace {

// ── Wintab 1.4 subset ──────────────────────────────────────────────────────

using HCTX = HANDLE;
using WTPKT = DWORD;
using FIX32 = DWORD;

constexpr int kLcNameLen = 40;

struct LOGCONTEXTW {
    WCHAR lcName[kLcNameLen];
    UINT lcOptions;
    UINT lcStatus;
    UINT lcLocks;
    UINT lcMsgBase;
    UINT lcDevice;
    UINT lcPktRate;
    WTPKT lcPktData;
    WTPKT lcPktMode;
    WTPKT lcMoveMask;
    DWORD lcBtnDnMask;
    DWORD lcBtnUpMask;
    LONG lcInOrgX, lcInOrgY, lcInOrgZ;
    LONG lcInExtX, lcInExtY, lcInExtZ;
    LONG lcOutOrgX, lcOutOrgY, lcOutOrgZ;
    LONG lcOutExtX, lcOutExtY, lcOutExtZ;
    FIX32 lcSensX, lcSensY, lcSensZ;
    BOOL lcSysMode;
    int lcSysOrgX, lcSysOrgY;
    int lcSysExtX, lcSysExtY;
    FIX32 lcSysSensX, lcSysSensY;
};

struct AXIS {
    LONG axMin;
    LONG axMax;
    UINT axUnits;
    FIX32 axResolution;
};

struct ORIENTATION {
    int orAzimuth;   // tenths of a degree, clockwise from the tablet's top
    int orAltitude;  // tenths of a degree above the surface; negative = inverted
    int orTwist;     // tenths of a degree
};

constexpr UINT WTI_DEFSYSCTX = 4;
constexpr UINT WTI_DEVICES = 100;
constexpr UINT DVC_NPRESSURE = 15;
constexpr UINT DVC_ORIENTATION = 17;

constexpr UINT CXO_SYSTEM = 0x0001;
constexpr UINT CXO_MESSAGES = 0x0004;

constexpr UINT WT_DEFBASE = 0x7FF0;

constexpr WTPKT PK_STATUS = 0x0002;
constexpr WTPKT PK_TIME = 0x0004;
constexpr WTPKT PK_CURSOR = 0x0020;
constexpr WTPKT PK_BUTTONS = 0x0040;
constexpr WTPKT PK_X = 0x0080;
constexpr WTPKT PK_Y = 0x0100;
constexpr WTPKT PK_NORMAL_PRESSURE = 0x0400;
constexpr WTPKT PK_ORIENTATION = 0x1000;

constexpr UINT TPS_PROXIMITY = 0x0001;
constexpr UINT TPS_INVERT = 0x0010;  // the cursor is the pen's eraser end

// The packet for exactly these fields, in pktdef.h's field order. All
// absolute (lcPktMode 0): pkButtons is the current button state.
constexpr WTPKT kPacketData = PK_STATUS | PK_TIME | PK_CURSOR | PK_BUTTONS | PK_X | PK_Y |
                              PK_NORMAL_PRESSURE | PK_ORIENTATION;
struct Packet {
    UINT pkStatus;
    DWORD pkTime;
    UINT pkCursor;
    DWORD pkButtons;
    LONG pkX;
    LONG pkY;
    UINT pkNormalPressure;
    ORIENTATION pkOrientation;
};

// Output scale: the context reports kSubPixel units per screen pixel.
constexpr LONG kSubPixel = 8;

// ── The API, real or fake ──────────────────────────────────────────────────

struct Api {
    UINT(WINAPI* InfoW)(UINT, UINT, LPVOID) = nullptr;
    HCTX(WINAPI* OpenW)(HWND, LOGCONTEXTW*, BOOL) = nullptr;
    BOOL(WINAPI* CloseCtx)(HCTX) = nullptr;
    int(WINAPI* PacketsGet)(HCTX, int, LPVOID) = nullptr;
    BOOL(WINAPI* Enable)(HCTX, BOOL) = nullptr;
    BOOL(WINAPI* Overlap)(HCTX, BOOL) = nullptr;
    BOOL(WINAPI* QueueSizeSet)(HCTX, int) = nullptr;
};

struct State {
    Api api;
    HMODULE dll = nullptr;
    HCTX ctx = nullptr;
    LOGCONTEXTW lc{};
    AXIS pressure{};
    AXIS orientation[3]{};
    bool hasOrientation = false;
};
State g;

// The fake driver: one context, a packet queue, the context it was opened with.
constexpr uintptr_t kFakeContext = 0x898;
std::deque<Packet> g_fakeQueue;
LOGCONTEXTW g_fakeOpened{};

UINT WINAPI FakeInfoW(UINT category, UINT index, LPVOID out) {
    if (category == WTI_DEFSYSCTX) {
        if (out) {
            LOGCONTEXTW lc{};
            lc.lcOptions = CXO_SYSTEM;
            lc.lcSysOrgX = GetSystemMetrics(SM_XVIRTUALSCREEN);
            lc.lcSysOrgY = GetSystemMetrics(SM_YVIRTUALSCREEN);
            lc.lcSysExtX = GetSystemMetrics(SM_CXVIRTUALSCREEN);
            lc.lcSysExtY = GetSystemMetrics(SM_CYVIRTUALSCREEN);
            *static_cast<LOGCONTEXTW*>(out) = lc;
        }
        return sizeof(LOGCONTEXTW);
    }
    if (category == WTI_DEVICES && index == DVC_NPRESSURE) {
        if (out) *static_cast<AXIS*>(out) = AXIS{0, 1023, 0, 0};
        return sizeof(AXIS);
    }
    if (category == WTI_DEVICES && index == DVC_ORIENTATION) {
        if (out) {
            auto* axes = static_cast<AXIS*>(out);
            axes[0] = AXIS{0, 3599, 0, 0};
            axes[1] = AXIS{-900, 900, 0, 0};
            axes[2] = AXIS{0, 3599, 0, 0};
        }
        return 3 * sizeof(AXIS);
    }
    return 0;
}

HCTX WINAPI FakeOpenW(HWND, LOGCONTEXTW* lc, BOOL) {
    g_fakeOpened = *lc;
    g_fakeQueue.clear();
    return reinterpret_cast<HCTX>(kFakeContext);
}

BOOL WINAPI FakeClose(HCTX) {
    g_fakeQueue.clear();
    return TRUE;
}

int WINAPI FakePacketsGet(HCTX, int max, LPVOID out) {
    int n = 0;
    auto* packets = static_cast<Packet*>(out);
    while (n < max && !g_fakeQueue.empty()) {
        packets[n++] = g_fakeQueue.front();
        g_fakeQueue.pop_front();
    }
    return n;
}

BOOL WINAPI FakeTrue(HCTX, BOOL) { return TRUE; }
BOOL WINAPI FakeQueueSizeSet(HCTX, int) { return TRUE; }

template <typename F>
bool Resolve(HMODULE dll, const char* name, F& out) {
    out = reinterpret_cast<F>(reinterpret_cast<void*>(GetProcAddress(dll, name)));
    return out != nullptr;
}

double QpcMs() {
    LARGE_INTEGER qpc, freq;
    if (!QueryPerformanceCounter(&qpc) || !QueryPerformanceFrequency(&freq) || !freq.QuadPart) return 0;
    return static_cast<double>(qpc.QuadPart) * 1000.0 / static_cast<double>(freq.QuadPart);
}

FILE* DiagFile() {
    static FILE* f = [] {
        const char* path = std::getenv("MAGERIE_WINTAB_DIAG");
        return (path && *path) ? std::fopen(path, "a") : nullptr;
    }();
    return f;
}

// Open a context on hwnd through g.api: the driver's default system context
// (its own screen mapping, and it keeps moving the cursor) plus messages, our
// packet fields, and output in kSubPixel units per screen pixel, y down.
bool OpenContext(HWND hwnd) {
    LOGCONTEXTW lc{};
    if (!g.api.InfoW(WTI_DEFSYSCTX, 0, &lc)) {
        Diag("open: no default system context");
        return false;
    }
    wcsncpy_s(lc.lcName, L"Magerie", _TRUNCATE);
    lc.lcOptions |= CXO_MESSAGES | CXO_SYSTEM;
    lc.lcMsgBase = WT_DEFBASE;
    lc.lcPktData = kPacketData;
    lc.lcPktMode = 0;
    lc.lcMoveMask = kPacketData;
    lc.lcOutOrgX = 0;
    lc.lcOutOrgY = 0;
    lc.lcOutExtX = lc.lcSysExtX * kSubPixel;
    lc.lcOutExtY = -(lc.lcSysExtY * kSubPixel);  // negative extent: y grows down
    HCTX ctx = g.api.OpenW(hwnd, &lc, TRUE);
    if (!ctx) {
        Diag("open: WTOpenW failed");
        return false;
    }
    for (int size = 128; size >= 8; size /= 2) {
        if (g.api.QueueSizeSet(ctx, size)) break;
    }
    g.ctx = ctx;
    g.lc = lc;
    if (!g.api.InfoW(WTI_DEVICES, DVC_NPRESSURE, &g.pressure)) g.pressure = AXIS{};
    g.hasOrientation = g.api.InfoW(WTI_DEVICES, DVC_ORIENTATION, g.orientation) != 0 &&
                       g.orientation[1].axMax > g.orientation[1].axMin;
    Diag("open: ok sysOrg=(%d,%d) sysExt=(%d,%d) pressure=[%ld,%ld] orientation=%d",
         lc.lcSysOrgX, lc.lcSysOrgY, lc.lcSysExtX, lc.lcSysExtY,
         g.pressure.axMin, g.pressure.axMax, g.hasOrientation ? 1 : 0);
    return true;
}

Sample Decode(const Packet& p) {
    Sample s;
    s.screenX = g.lc.lcSysOrgX + static_cast<double>(p.pkX) / kSubPixel;
    s.screenY = g.lc.lcSysOrgY + static_cast<double>(p.pkY) / kSubPixel;
    s.buttons = p.pkButtons;
    s.leaving = (p.pkStatus & TPS_PROXIMITY) != 0;
    s.eraser = (p.pkStatus & TPS_INVERT) != 0;
    s.timeMs = p.pkTime;
    const LONG range = g.pressure.axMax - g.pressure.axMin;
    if ((p.pkButtons & 1) == 0) {
        // The tip is up: hovering, whatever the pressure axis still reads.
        s.pressure = 0.0f;
    } else if (range > 0) {
        const double raw = static_cast<double>(static_cast<LONG>(p.pkNormalPressure) - g.pressure.axMin);
        s.pressure = static_cast<float>(std::fmin(1.0, std::fmax(0.0, raw / range)));
    } else {
        // No pressure axis: the tip down is full pressure, as a mouse (#861).
        s.pressure = 1.0f;
    }
    if (g.hasOrientation) {
        // Altitude above the surface, azimuth clockwise from the tablet's top
        // (the pen leaning toward the top = 0). PointerEvent wants the
        // Windows Ink form: x toward the right, y toward the user, each
        // ~ sin(lean), so the vector is cos(altitude) along the azimuth.
        constexpr double kTenthDegToRad = 3.14159265358979323846 / 1800.0;
        const double altitude = std::fabs(static_cast<double>(p.pkOrientation.orAltitude)) * kTenthDegToRad;
        const double azimuth = static_cast<double>(p.pkOrientation.orAzimuth) * kTenthDegToRad;
        const double lean = std::cos(altitude);
        s.tiltX = static_cast<float>(lean * std::sin(azimuth));
        s.tiltY = static_cast<float>(-lean * std::cos(azimuth));
        s.twist = static_cast<float>(p.pkOrientation.orTwist / 10.0);
    }
    return s;
}

}  // namespace

bool Open(HWND hwnd) {
    if (g.ctx) return true;
    // System32 only: a wintab32.dll beside the exe or in the working
    // directory is never loaded.
    HMODULE dll = LoadLibraryExW(L"wintab32.dll", nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
    if (!dll) {
        Diag("open: no wintab32.dll in System32");
        return false;
    }
    Api api;
    const bool resolved = Resolve(dll, "WTInfoW", api.InfoW) && Resolve(dll, "WTOpenW", api.OpenW) &&
                          Resolve(dll, "WTClose", api.CloseCtx) && Resolve(dll, "WTPacketsGet", api.PacketsGet) &&
                          Resolve(dll, "WTEnable", api.Enable) && Resolve(dll, "WTOverlap", api.Overlap) &&
                          Resolve(dll, "WTQueueSizeSet", api.QueueSizeSet);
    if (!resolved) {
        Diag("open: wintab32.dll lacks an entry point");
        FreeLibrary(dll);
        return false;
    }
    g.api = api;
    g.dll = dll;
    if (!OpenContext(hwnd)) {
        g.api = Api{};
        g.dll = nullptr;
        FreeLibrary(dll);
        return false;
    }
    return true;
}

void Close() {
    if (g.ctx && g.api.CloseCtx) g.api.CloseCtx(g.ctx);
    if (g.dll) FreeLibrary(g.dll);
    g = State{};
    Diag("close");
}

bool IsOpen() { return g.ctx != nullptr; }

bool IsOurContext(uintptr_t ctx) {
    return g.ctx != nullptr && reinterpret_cast<uintptr_t>(g.ctx) == ctx;
}

void SetActive(bool active) {
    if (!g.ctx) return;
    g.api.Enable(g.ctx, active ? TRUE : FALSE);
    if (active) g.api.Overlap(g.ctx, TRUE);
}

bool Drain(uintptr_t ctx, std::vector<Sample>& out) {
    if (!IsOurContext(ctx)) return false;
    Packet buf[64];
    for (;;) {
        const int n = g.api.PacketsGet(g.ctx, 64, buf);
        for (int i = 0; i < n; ++i) out.push_back(Decode(buf[i]));
        if (n < 64) break;
    }
    return true;
}

bool DiagEnabled() { return DiagFile() != nullptr; }

void Diag(const char* fmt, ...) {
    FILE* f = DiagFile();
    if (!f) return;
    std::fprintf(f, "%.3f ", QpcMs());
    va_list args;
    va_start(args, fmt);
    std::vfprintf(f, fmt, args);
    va_end(args);
    std::fputc('\n', f);
    std::fflush(f);
}

void OpenFakeForTests(HWND hwnd) {
    Close();
    g.api = Api{FakeInfoW, FakeOpenW, FakeClose, FakePacketsGet, FakeTrue, FakeTrue, FakeQueueSizeSet};
    OpenContext(hwnd);
}

uintptr_t FakeContextForTests() { return kFakeContext; }

void PushFakePacketForTests(double screenX, double screenY, uint32_t rawPressure,
                            uint32_t buttons, int azimuth, int altitude, bool inverted, bool leaving) {
    // What a driver honouring the opened context reports: kSubPixel units
    // from the system origin, y down.
    Packet p{};
    p.pkStatus = (leaving ? TPS_PROXIMITY : 0) | (inverted ? TPS_INVERT : 0);
    p.pkTime = GetTickCount();
    p.pkButtons = buttons;
    p.pkX = std::lround((screenX - g_fakeOpened.lcSysOrgX) * kSubPixel);
    p.pkY = std::lround((screenY - g_fakeOpened.lcSysOrgY) * kSubPixel);
    p.pkNormalPressure = rawPressure;
    p.pkOrientation = ORIENTATION{azimuth, altitude, 0};
    g_fakeQueue.push_back(p);
}

}  // namespace magerie::wintab
