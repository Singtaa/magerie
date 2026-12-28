#include "platform/windows/D2DRenderer.h"
#include "fs/LongPath.h"  // OsWidePath: image files past MAX_PATH (#952)
#include "os/WinString.h"
#include "platform/windows/D2DRendererInternal.h"
#include "canvas/DabTileBins.h"
#include "imaging/IccProfile.h"
#include "platform/windows/WicFactory.h"
#include "platform/windows/WindowsAnimatedImage.h"
#include "renderer/StraightAlpha.h"
#include "renderer/CropRect.h"
#include "renderer/BlurPlan.h"
#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <functional>
#include <iostream>
#include <limits>
#include <memory>
#include <regex>
#include <vector>
#include <d2d1effects_2.h>  // CLSID_D2D1GaussianBlur — backdropBlur
#include <d3dcompiler.h>
#include <d3d11shader.h>
#include <d3d11_4.h>         // ID3D11Multithread — serialize context across threads (#308)
#include <d3d11sdklayers.h>  // ID3D11InfoQueue — opt-in GPU validation (#308 / W1.5)
#include <wincodec.h>
#include <webp/encode.h>
// NB: d3d11.h pulls d3d11sdklayers.h while windows.h's GetMessage->GetMessageW
// macro is active, so ID3D11InfoQueue's member is literally GetMessageW. Call
// it by that name below (calling GetMessage would need the macro live).

#pragma comment(lib, "d3d11.lib")
#pragma comment(lib, "d2d1.lib")
#pragma comment(lib, "dwrite.lib")
#pragma comment(lib, "dxgi.lib")
#pragma comment(lib, "d3dcompiler.lib")
#pragma comment(lib, "windowscodecs.lib")

namespace magerie {

using d2d::AllocBitmap;
using d2d::ComputeFormatMatchingInput;
using d2d::GetBackingTexture;
using d2d::UploadPremulRGBA;
using d2d::UploadRGBA;

// ── Opt-in D3D11 GPU validation (#308 / W1.5) ────────────────────────────────
// Set when MAGERIE_D3D_DEBUG=1 and the debug layer is installed. The test-log
// crash tracer drains this at a fault, and EndFrame drains it each frame, so a
// GPU-driver AV is preceded in the log by the debug layer's exact diagnosis
// (e.g. "resource used after Release", "context used from the wrong thread").
// Raw: a static ComPtr would Release at exit, maybe after d3d11 unloads.
// Released with the device (ReleaseDeviceResources).
static ID3D11InfoQueue* g_d3dDebugInfoQueue = nullptr;
// Last fetched compute kernel: tags drained messages.
static const char* g_d3dDebugLastKernel = nullptr;

// Writes to std::cerr (test mode swaps its rdbuf to magerie_test_output.txt;
// the C stderr FILE is a different stream and would be lost).
void DrainD3DDebugMessagesToStderr() {
    if (!g_d3dDebugInfoQueue) return;
    const UINT64 n = g_d3dDebugInfoQueue->GetNumStoredMessages();
    std::vector<char> buf;
    for (UINT64 i = 0; i < n; i++) {
        SIZE_T len = 0;
        if (FAILED(g_d3dDebugInfoQueue->GetMessageW(i, nullptr, &len)) || len == 0) continue;
        buf.resize(len);
        auto* msg = reinterpret_cast<D3D11_MESSAGE*>(buf.data());
        if (FAILED(g_d3dDebugInfoQueue->GetMessageW(i, msg, &len))) continue;
        const char* sev = "?";
        switch (msg->Severity) {
            case D3D11_MESSAGE_SEVERITY_CORRUPTION: sev = "CORRUPTION"; break;
            case D3D11_MESSAGE_SEVERITY_ERROR:      sev = "ERROR";      break;
            case D3D11_MESSAGE_SEVERITY_WARNING:    sev = "WARNING";    break;
            case D3D11_MESSAGE_SEVERITY_INFO:       sev = "INFO";       break;
            case D3D11_MESSAGE_SEVERITY_MESSAGE:    sev = "MESSAGE";    break;
        }
        std::cerr << "[d3d-debug][" << sev << "] id=" << (int)msg->ID
                  << " kernel=" << (g_d3dDebugLastKernel ? g_d3dDebugLastKernel : "-") << " "
                  << (msg->pDescription ? msg->pDescription : "") << "\n";
    }
    g_d3dDebugInfoQueue->ClearStoredMessages();
    std::cerr.flush();
}

namespace {
// RAII per-primitive timer. Reads QPC at construction, adds elapsed
// microseconds to *us and increments *calls at destruction. Used to
// answer "the frame's render time spent how much in which call?".
struct PrimAccum {
    int64_t* us;
    int* calls;
    std::chrono::high_resolution_clock::time_point t0;
    PrimAccum(int64_t* u, int* c)
        : us(u), calls(c), t0(std::chrono::high_resolution_clock::now()) {}
    ~PrimAccum() {
        auto t1 = std::chrono::high_resolution_clock::now();
        *us += std::chrono::duration_cast<std::chrono::microseconds>(t1 - t0).count();
        ++*calls;
    }
};
}  // namespace

#define D2D_TIME(field) PrimAccum _accum(&_curPrim.field##Us, &_curPrim.field##Calls)

D2DRenderer::D2DRenderer() {
    _currentTransform = D2D1::Matrix3x2F::Identity();
    _currentOpacity = 1.0f;
}

D2D1_COLOR_F D2DRenderer::ApplyOpacity(const Color& color) const {
    return D2D1::ColorF(color.r, color.g, color.b, color.a * _currentOpacity);
}

// Debug Visualization

void D2DRenderer::SetDebugMode(DebugMode mode) {
    _debugMode = mode;
}

DebugMode D2DRenderer::GetDebugMode() const {
    return _debugMode;
}

void D2DRenderer::ToggleDebugMode() {
    switch (_debugMode) {
        case DebugMode::None:
            _debugMode = DebugMode::ShowBounds;
            break;
        case DebugMode::ShowBounds:
            _debugMode = DebugMode::All;
            break;
        default:
            _debugMode = DebugMode::None;
            break;
    }
}

// 7-segment display patterns for digits 0-9 (matches MetalRenderer).
// Each segment: top, top-right, bottom-right, bottom, bottom-left, top-left, middle
static const bool kSegmentPatterns[10][7] = {
    {1, 1, 1, 1, 1, 1, 0}, // 0
    {0, 1, 1, 0, 0, 0, 0}, // 1
    {1, 1, 0, 1, 1, 0, 1}, // 2
    {1, 1, 1, 1, 0, 0, 1}, // 3
    {0, 1, 1, 0, 0, 1, 1}, // 4
    {1, 0, 1, 1, 0, 1, 1}, // 5
    {1, 0, 1, 1, 1, 1, 1}, // 6
    {1, 1, 1, 0, 0, 0, 0}, // 7
    {1, 1, 1, 1, 1, 1, 1}, // 8
    {1, 1, 1, 1, 0, 1, 1}, // 9
};

static Color DebugBatchTypeColor(BatchType type) {
    switch (type) {
        case BatchType::Regular:  return Color(0.2f, 0.6f, 1.0f, 0.8f);  // Blue
        case BatchType::SDF:      return Color(0.2f, 1.0f, 0.4f, 0.8f);  // Green
        case BatchType::Gradient: return Color(1.0f, 0.9f, 0.2f, 0.8f);  // Yellow
        case BatchType::Textured: return Color(1.0f, 0.5f, 0.2f, 0.8f);  // Orange
        default:                  return Color(1.0f, 1.0f, 1.0f, 0.8f);  // White
    }
}

void D2DRenderer::RecordDebugDraw(const Rect& bounds, BatchType batchType) {
    if (_debugMode == DebugMode::None) return;
    DebugDrawInfo info;
    info.bounds = bounds;
    info.transform = _currentTransform;  // logical (pre-DPI) matrix at draw time
    info.batchType = batchType;
    info.drawOrder = _debugDrawOrder++;
    _debugDrawCalls.push_back(info);
}

void D2DRenderer::RenderDebugOverlay() {
    if (!_d2dContext || !_brush) return;

    // The overlay is screen-space: logical (point) coordinates with only DPI
    // applied. This replaces whatever per-element transform the tree walk
    // left on the context (it should be identity after balanced push/pop,
    // but we set it explicitly to be safe). Element-bounds outlines bake
    // their own recorded transform into the corner positions below, so they
    // still track rotated / scaled / panned elements. Not restored — the
    // next BeginFrame resets the context transform.
    _d2dContext->SetTransform(D2D1::Matrix3x2F::Scale(_dpiScale, _dpiScale));

    auto fill = [&](const Rect& r, const Color& c) {
        _brush->SetColor(D2D1::ColorF(c.r, c.g, c.b, c.a));
        _d2dContext->FillRectangle(
            D2D1::RectF(r.x, r.y, r.x + r.width, r.y + r.height), _brush.Get());
    };

    // --- Element bounds (ShowBounds / ShowDrawOrder, colour-keyed by ShowBatchType) ---
    // Apply each draw's recorded logical transform to its bounds corners by
    // hand, then draw in logical screen space. Drawing the transformed
    // corners (rather than setting the matrix and stroking the rect) keeps
    // the outline a constant 1px regardless of element scale — matching
    // MetalRenderer's fixed perpendicular-offset line quads.
    auto xf = [](const D2D1_MATRIX_3X2_F& m, float x, float y) {
        return D2D1::Point2F(m._11 * x + m._21 * y + m._31,
                             m._12 * x + m._22 * y + m._32);
    };
    for (const auto& info : _debugDrawCalls) {
        Color color = hasFlag(_debugMode, DebugMode::ShowBatchType)
            ? DebugBatchTypeColor(info.batchType)
            : Color(1.0f, 0.3f, 0.3f, 0.7f);  // Default red

        const Rect& r = info.bounds;
        D2D1_POINT_2F c0 = xf(info.transform, r.x, r.y);
        D2D1_POINT_2F c1 = xf(info.transform, r.x + r.width, r.y);
        D2D1_POINT_2F c2 = xf(info.transform, r.x + r.width, r.y + r.height);
        D2D1_POINT_2F c3 = xf(info.transform, r.x, r.y + r.height);

        if (hasFlag(_debugMode, DebugMode::ShowBounds)) {
            _brush->SetColor(D2D1::ColorF(color.r, color.g, color.b, color.a));
            _d2dContext->DrawLine(c0, c1, _brush.Get(), 1.0f);  // Top
            _d2dContext->DrawLine(c1, c2, _brush.Get(), 1.0f);  // Right
            _d2dContext->DrawLine(c2, c3, _brush.Get(), 1.0f);  // Bottom
            _d2dContext->DrawLine(c3, c0, _brush.Get(), 1.0f);  // Left
        }

        if (hasFlag(_debugMode, DebugMode::ShowDrawOrder)) {
            float intensity = std::min(1.0f, static_cast<float>(info.drawOrder) / 20.0f);
            Color orderColor(intensity, intensity, intensity, 0.9f);

            float size = 8.0f;
            Rect orderRect(c0.x + 2, c0.y + 2, size, size);
            fill(orderRect, orderColor);

            Color borderColor = DebugBatchTypeColor(info.batchType);
            float bw = 1.0f;
            fill(Rect(orderRect.x - bw, orderRect.y - bw, orderRect.width + 2*bw, bw), borderColor);
            fill(Rect(orderRect.x - bw, orderRect.y + orderRect.height, orderRect.width + 2*bw, bw), borderColor);
            fill(Rect(orderRect.x - bw, orderRect.y, bw, orderRect.height), borderColor);
            fill(Rect(orderRect.x + orderRect.width, orderRect.y, bw, orderRect.height), borderColor);
        }
    }

    // --- FPS counter (ShowFPS) ---
    if (hasFlag(_debugMode, DebugMode::ShowFPS)) {
        float logicalWidth = _width / _dpiScale;  // _width is physical px

        // Draw FPS in top-right corner using 7-segment display style
        float digitWidth = 12.0f;
        float digitHeight = 20.0f;
        float segmentThickness = 2.0f;
        float digitSpacing = 4.0f;
        float padding = 10.0f;
        float topPadding = 38.0f;  // Account for native titlebar

        int fps = static_cast<int>(_currentFPS + 0.5f);
        if (fps > 999) fps = 999;
        if (fps < 0) fps = 0;

        int numDigits = 1;
        if (fps >= 10) numDigits = 2;
        if (fps >= 100) numDigits = 3;

        float totalWidth = numDigits * digitWidth + (numDigits - 1) * digitSpacing;
        float startX = logicalWidth - padding - totalWidth;
        float startY = topPadding;

        // Background
        Color bgColor(0.0f, 0.0f, 0.0f, 0.6f);
        fill(Rect(startX - 6, startY - 4, totalWidth + 12, digitHeight + 8), bgColor);

        // Colour by FPS (green = good, yellow = ok, red = bad)
        Color fpsColor;
        if (fps >= 55)      fpsColor = Color(0.0f, 1.0f, 0.3f, 1.0f);  // Green
        else if (fps >= 30) fpsColor = Color(1.0f, 0.8f, 0.0f, 1.0f);  // Yellow
        else                fpsColor = Color(1.0f, 0.2f, 0.2f, 1.0f);  // Red

        int tempFps = fps;
        for (int d = numDigits - 1; d >= 0; d--) {
            int digit = tempFps % 10;
            tempFps /= 10;

            float x = startX + d * (digitWidth + digitSpacing);
            float y = startY;
            float hh = digitHeight / 2;
            float t = segmentThickness;
            const bool* seg = kSegmentPatterns[digit];

            if (seg[0]) fill(Rect(x + t, y, digitWidth - 2*t, t), fpsColor);
            if (seg[1]) fill(Rect(x + digitWidth - t, y + t, t, hh - t), fpsColor);
            if (seg[2]) fill(Rect(x + digitWidth - t, y + hh, t, hh - t), fpsColor);
            if (seg[3]) fill(Rect(x + t, y + digitHeight - t, digitWidth - 2*t, t), fpsColor);
            if (seg[4]) fill(Rect(x, y + hh, t, hh - t), fpsColor);
            if (seg[5]) fill(Rect(x, y + t, t, hh - t), fpsColor);
            if (seg[6]) fill(Rect(x + t, y + hh - t/2, digitWidth - 2*t, t), fpsColor);
        }

        // Frame timing below FPS (layout / render time in ms), smaller 7-seg.
        float smallDigitWidth = 8.0f;
        float smallDigitHeight = 12.0f;
        float smallSegmentThickness = 1.5f;
        float smallDigitSpacing = 2.0f;
        float timingY = startY + digitHeight + 12.0f;

        int layoutMs = static_cast<int>((_lastLayoutTimeUs + 500) / 1000);
        if (layoutMs > 99) layoutMs = 99;
        int renderMs = static_cast<int>((_lastRenderTimeUs + 500) / 1000);
        if (renderMs > 99) renderMs = 99;

        float timingTotalWidth = 80.0f;
        float timingStartX = logicalWidth - padding - timingTotalWidth;

        fill(Rect(timingStartX - 4, timingY - 2, timingTotalWidth + 8, smallDigitHeight + 4), bgColor);

        auto getTimingColor = [](int ms) -> Color {
            if (ms <= 2) return Color(0.0f, 1.0f, 0.3f, 1.0f);  // Green
            if (ms <= 8) return Color(1.0f, 0.8f, 0.0f, 1.0f);  // Yellow
            return Color(1.0f, 0.2f, 0.2f, 1.0f);               // Red
        };
        Color layoutColor = getTimingColor(layoutMs);
        Color renderColor = getTimingColor(renderMs);

        // "L" indicator
        float lx = timingStartX;
        fill(Rect(lx, timingY, smallSegmentThickness, smallDigitHeight), layoutColor);
        fill(Rect(lx, timingY + smallDigitHeight - smallSegmentThickness, 5.0f, smallSegmentThickness), layoutColor);

        // Layout time digits
        float layoutDigitX = lx + 8.0f;
        for (int d = 1; d >= 0; d--) {
            int digit = (d == 1) ? (layoutMs / 10) : (layoutMs % 10);
            float x = layoutDigitX + (1 - d) * (smallDigitWidth + smallDigitSpacing);
            float y = timingY;
            float hh = smallDigitHeight / 2;
            float t = smallSegmentThickness;
            const bool* seg = kSegmentPatterns[digit];

            if (seg[0]) fill(Rect(x + t, y, smallDigitWidth - 2*t, t), layoutColor);
            if (seg[1]) fill(Rect(x + smallDigitWidth - t, y + t, t, hh - t), layoutColor);
            if (seg[2]) fill(Rect(x + smallDigitWidth - t, y + hh, t, hh - t), layoutColor);
            if (seg[3]) fill(Rect(x + t, y + smallDigitHeight - t, smallDigitWidth - 2*t, t), layoutColor);
            if (seg[4]) fill(Rect(x, y + hh, t, hh - t), layoutColor);
            if (seg[5]) fill(Rect(x, y + t, t, hh - t), layoutColor);
            if (seg[6]) fill(Rect(x + t, y + hh - t/2, smallDigitWidth - 2*t, t), layoutColor);
        }

        // "R" indicator (vertical line + small hook)
        float rx = timingStartX + 42.0f;
        fill(Rect(rx, timingY, smallSegmentThickness, smallDigitHeight), renderColor);
        fill(Rect(rx, timingY, 5.0f, smallSegmentThickness), renderColor);
        fill(Rect(rx + 4.0f, timingY, smallSegmentThickness, smallDigitHeight/2), renderColor);
        fill(Rect(rx, timingY + smallDigitHeight/2 - smallSegmentThickness/2, 5.0f, smallSegmentThickness), renderColor);

        // Render time digits
        float renderDigitX = rx + 8.0f;
        for (int d = 1; d >= 0; d--) {
            int digit = (d == 1) ? (renderMs / 10) : (renderMs % 10);
            float x = renderDigitX + (1 - d) * (smallDigitWidth + smallDigitSpacing);
            float y = timingY;
            float hh = smallDigitHeight / 2;
            float t = smallSegmentThickness;
            const bool* seg = kSegmentPatterns[digit];

            if (seg[0]) fill(Rect(x + t, y, smallDigitWidth - 2*t, t), renderColor);
            if (seg[1]) fill(Rect(x + smallDigitWidth - t, y + t, t, hh - t), renderColor);
            if (seg[2]) fill(Rect(x + smallDigitWidth - t, y + hh, t, hh - t), renderColor);
            if (seg[3]) fill(Rect(x + t, y + smallDigitHeight - t, smallDigitWidth - 2*t, t), renderColor);
            if (seg[4]) fill(Rect(x, y + hh, t, hh - t), renderColor);
            if (seg[5]) fill(Rect(x, y + t, t, hh - t), renderColor);
            if (seg[6]) fill(Rect(x + t, y + hh - t/2, smallDigitWidth - 2*t, t), renderColor);
        }
    }
}

D2DRenderer::~D2DRenderer() {
    PrintPresentStats();
    Shutdown();
}

bool D2DRenderer::Initialize(HWND hwnd) {
    _hwnd = hwnd;

    // Get window size (physical pixels with DPI awareness)
    RECT rc;
    GetClientRect(hwnd, &rc);
    _width = rc.right - rc.left;
    _height = rc.bottom - rc.top;

    // Get per-monitor DPI for crisp high-DPI rendering
    UINT dpi = GetDpiForWindow(hwnd);
    _dpiScale = dpi / 96.0f;
    return CreateFactoryAndDevice();
}

bool D2DRenderer::CreateFactoryAndDevice() {
    // Create D2D factory
    D2D1_FACTORY_OPTIONS options = {};
#ifdef _DEBUG
    options.debugLevel = D2D1_DEBUG_LEVEL_INFORMATION;
#endif
    // MULTI_THREADED: GPU node executors run raw D3D11 compute on a pipeline
    // WORKER thread while the main thread drives D2D, both against the shared
    // D3D11 immediate context. A single-threaded factory makes D2D assume it
    // owns the context alone, so a worker-thread compute op corrupts D2D's
    // internal device-context-state (the SwapDeviceContextState 'out of range'
    // crash in FlushMeshBatch; #417 order-dependent black). A multi-threaded
    // factory makes D2D take its own ID2D1Multithread critical section around
    // every internal op; our raw D3D11 takes the same lock (D3DImmediateContext)
    // so it serializes against D2D's state swaps.
    HRESULT hr = D2D1CreateFactory(
        D2D1_FACTORY_TYPE_MULTI_THREADED,
        options,
        _d2dFactory.GetAddressOf()
    );
    if (FAILED(hr)) return false;
    ComPtr<ID2D1Multithread> d2dLock;
    _d2dFactory->QueryInterface(IID_PPV_ARGS(d2dLock.GetAddressOf()));
    _d3dContext.SetLock(std::move(d2dLock));

    // Create device resources
    if (!CreateDeviceResources()) return false;

    return true;
}

void D2DRenderer::Shutdown() {
    StopMeshViewShaderPrewarm();
    ReleaseDeviceResources();
    _d2dFactory.Reset();
}

bool D2DRenderer::CreateDeviceResources() {
    // Create D3D11 device
    D3D_FEATURE_LEVEL featureLevels[] = {
        D3D_FEATURE_LEVEL_11_1,
        D3D_FEATURE_LEVEL_11_0,
    };

    UINT creationFlags = D3D11_CREATE_DEVICE_BGRA_SUPPORT;
#ifdef _DEBUG
    creationFlags |= D3D11_CREATE_DEVICE_DEBUG;
#endif
    // Opt-in GPU validation in Release for diagnosing driver-side AVs
    // (#308 / W1.5). MAGERIE_D3D_DEBUG=1 turns on the D3D11 debug layer;
    // if the layer isn't installed the create fails and we retry without it.
    bool wantD3DDebug = false;
    {
        char envBuf[8] = {};
        size_t envLen = 0;
        if (getenv_s(&envLen, envBuf, sizeof(envBuf), "MAGERIE_D3D_DEBUG") == 0 &&
            envLen > 0 && envBuf[0] == '1') {
            wantD3DDebug = true;
            creationFlags |= D3D11_CREATE_DEVICE_DEBUG;
        }
    }

    D3D_FEATURE_LEVEL featureLevel;
    ComPtr<ID3D11DeviceContext> context;
    // --light: WARP, the CPU rasterizer; the graphics card is never opened.
    const D3D_DRIVER_TYPE driverType = _cpuDevice ? D3D_DRIVER_TYPE_WARP : D3D_DRIVER_TYPE_HARDWARE;
    HRESULT hr = D3D11CreateDevice(
        nullptr,
        driverType,
        nullptr,
        creationFlags,
        featureLevels,
        ARRAYSIZE(featureLevels),
        D3D11_SDK_VERSION,
        _d3dDevice.GetAddressOf(),
        &featureLevel,
        context.GetAddressOf()
    );
    if (FAILED(hr) && (creationFlags & D3D11_CREATE_DEVICE_DEBUG)) {
        // Debug layer not installed (DXGI_ERROR_SDK_COMPONENT_MISSING): retry
        // without it so a machine lacking Graphics Tools still runs.
        creationFlags &= ~D3D11_CREATE_DEVICE_DEBUG;
        wantD3DDebug = false;
        hr = D3D11CreateDevice(
            nullptr, driverType, nullptr, creationFlags,
            featureLevels, ARRAYSIZE(featureLevels), D3D11_SDK_VERSION,
            _d3dDevice.GetAddressOf(), &featureLevel, context.GetAddressOf());
    }
    if (FAILED(hr)) return false;

    // Make the D3D11 immediate context (and D2D, which shares it internally)
    // safe to touch from the main render thread AND a pipeline TaskQueue worker
    // at the same time. The cross-platform pipeline runs GPU node executors on
    // a worker thread (Pipeline.cpp RunSliceBody -> ExecuteNoise ->
    // GenerateNoiseTexture -> compute Map); Metal's queue is thread-safe so
    // macOS is fine, but the D3D11 immediate context is single-threaded and
    // concurrent use corrupts memory -> the NVIDIA driver later AVs reading -1
    // (the -1073741819 full-suite crash + the order-dependent "Noise renders as
    // checker" garbage + 180s timeouts; #308 / #411 W1.5). SetMultithreadProtected
    // serializes every device/context call (ours + D2D's) behind D3D11's own
    // critical section, which is exactly the remedy the debug layer names.
    ComPtr<ID3D11Multithread> multithread;
    if (SUCCEEDED(context.As(&multithread)) && multithread) {
        multithread->SetMultithreadProtected(TRUE);
    }
    _d3dContext.Reset(std::move(context));

    if (wantD3DDebug && SUCCEEDED(_d3dDevice->QueryInterface(IID_PPV_ARGS(&g_d3dDebugInfoQueue))) && g_d3dDebugInfoQueue) {
        // Break on CORRUPTION only (the class that actually kills the driver)
        // so the misuse stops on the MAIN thread at its call site (the test-log
        // crash tracer prints our stack + drains the message) instead of the
        // driver faulting async later. ERROR/WARNING are logged, not broken on,
        // since some are benign and would falsely halt the run early.
        g_d3dDebugInfoQueue->SetBreakOnSeverity(D3D11_MESSAGE_SEVERITY_CORRUPTION, TRUE);
        // Store only the classes worth reading so the queue can't evict them.
        D3D11_MESSAGE_SEVERITY keep[] = {
            D3D11_MESSAGE_SEVERITY_CORRUPTION,
            D3D11_MESSAGE_SEVERITY_ERROR,
            D3D11_MESSAGE_SEVERITY_WARNING,
        };
        D3D11_INFO_QUEUE_FILTER filter = {};
        filter.AllowList.NumSeverities = ARRAYSIZE(keep);
        filter.AllowList.pSeverityList = keep;
        g_d3dDebugInfoQueue->PushStorageFilter(&filter);
        std::cerr << "[d3d-debug] D3D11 debug layer active (break on CORRUPTION)\n";
        std::cerr.flush();
    }

    // The compute-shader warm-up (#594) and the mesh view's stages, each on a
    // thread, the moment a device exists. Not headless: a run is over in a
    // second or two, and its exit waited 0.37 s on a compile mid-table.
    if (!_offscreen) {
        StartComputeShaderPrewarm();
        StartMeshViewShaderPrewarm();
    }

    // Get DXGI device
    hr = _d3dDevice.As(&_dxgiDevice);
    if (FAILED(hr)) return false;

    // Max frame latency is set on the swap chain instead (via
    // IDXGISwapChain2::SetMaximumFrameLatency after the FRAME_LATENCY_WAITABLE
    // swap chain is created in CreateSwapChain). When the waitable flag is
    // active the device-level setter is ignored / undefined, so we keep the
    // tuning point in one place.

    // Create D2D device
    hr = _d2dFactory->CreateDevice(_dxgiDevice.Get(), _d2dDevice.GetAddressOf());
    if (FAILED(hr)) return false;

    // Create D2D device context
    hr = _d2dDevice->CreateDeviceContext(
        D2D1_DEVICE_CONTEXT_OPTIONS_NONE,
        _d2dContext.GetAddressOf()
    );
    if (FAILED(hr)) return false;

    // Create swap chain (a headless host: its offscreen texture instead)
    if (_offscreen ? !CreateOffscreenTarget() : !CreateSwapChain()) return false;

    // Create render target
    if (!CreateRenderTarget()) return false;

    // Create reusable brush
    _d2dContext->CreateSolidColorBrush(D2D1::ColorF(1, 1, 1, 1), _brush.GetAddressOf());

    // How this device's float stores round, which decides how the fused dab
    // stamp rounds between dabs (#767). Every device, so a device-lost
    // recreate re-probes; logged as "[Magerie] GPU float stores (...)".
    ProbeStoreRounding();
    // Have a float blur ready before the first interactive draft. The tiled
    // variant is much slower to compile and can still be warming in background.
    if (!_offscreen) GetOrCompileComputeShader(kSeparableBlurHLSL, "csSeparableBlur");

    return true;
}

bool D2DRenderer::CreateRenderTarget() {
    // Get back buffer (headless: the offscreen texture's surface)
    ComPtr<IDXGISurface> surface;
    HRESULT hr = _offscreen
        ? (_offscreenTexture ? _offscreenTexture.As(&surface) : E_FAIL)
        : _swapChain->GetBuffer(0, IID_PPV_ARGS(surface.GetAddressOf()));
    if (FAILED(hr)) return false;

    // Create bitmap at 96 DPI - we handle scaling via transform
    D2D1_BITMAP_PROPERTIES1 bitmapProps = {};
    bitmapProps.pixelFormat.format = DXGI_FORMAT_B8G8R8A8_UNORM;
    bitmapProps.pixelFormat.alphaMode = D2D1_ALPHA_MODE_PREMULTIPLIED;
    bitmapProps.dpiX = 96.0f;
    bitmapProps.dpiY = 96.0f;
    // The swap chain's buffer can only be drawn into; the offscreen one can
    // be read as well (it is never discarded by a Present).
    bitmapProps.bitmapOptions = _offscreen ? D2D1_BITMAP_OPTIONS_TARGET
                                           : D2D1_BITMAP_OPTIONS_TARGET | D2D1_BITMAP_OPTIONS_CANNOT_DRAW;

    hr = _d2dContext->CreateBitmapFromDxgiSurface(
        surface.Get(),
        &bitmapProps,
        _targetBitmap.GetAddressOf()
    );
    if (FAILED(hr)) return false;

    _d2dContext->SetTarget(_targetBitmap.Get());

    return true;
}

void D2DRenderer::ReleaseDeviceResources() {
    _brush.Reset();
    _imageTintEffect.Reset();
    _checkerBrush.Reset();
    if (_d2dContext) {
        _d2dContext->SetTarget(nullptr);
    }
    _targetBitmap.Reset();
    _readbackBitmap.Reset();
    // The frozen-backdrop cache holds ID2D1Bitmap1s created by the device being
    // torn down here. Drop them: after a device-lost recreate the cache match
    // is dimension-only, so a stale same-size entry would otherwise DrawImage a
    // foreign-device bitmap (cross-device error -> persistently broken backdrop
    // blur). Mirrors MetalRenderer clearing _frozenBackdropCache on release.
    _frozenBackdropCache.clear();
    // Pictures are the old device's bitmaps too.
    PurgeRetainedLayers(true);
    // Close the waitable handle BEFORE releasing the swap chain. The handle
    // came from IDXGISwapChain2::GetFrameLatencyWaitableObject which docs
    // require us to CloseHandle when done; releasing the swap chain first
    // would orphan the kernel object.
    if (_frameLatencyWaitable) {
        CloseHandle(_frameLatencyWaitable);
        _frameLatencyWaitable = nullptr;
    }
    // A slot belongs to this swap chain's semaphore; the next one starts with
    // its own count.
    _frameSlotHeld = false;
    _heldBackBufferForTests.Reset();
    _swapChain.Reset();
    _offscreenTexture.Reset();
    // Join the warm-up before dropping the caches it writes into (#594).
    StopComputeShaderPrewarm();
    _prewarmedBytecode.clear();
    _computeShaderCache.clear();
    _computeConstantBuffer.Reset();
    // The store probe describes the device going away; the next device is
    // probed afresh (CreateDeviceResources, FusedRoundMode's backstop).
    _storeProbeDevice = nullptr;
    // Staging textures belong to the device; tickets still in flight poll
    // as Failed, and the recorder bridges past them (#766).
    _readbackStore.reset();
    // Mesh D3D11 pipeline (DrawTrianglesWithAlpha) — back-buffer-tied
    // resources go now; shader/state objects survive because they're
    // device-scoped, not swap-chain-scoped.
    _meshBackBufferRTV.Reset();
    _meshTexture.Reset();
    _meshRTV.Reset();
    _meshBitmap.Reset();
    _meshTextureWidth = 0;
    _meshTextureHeight = 0;
    // A new device gets a fresh try at the offscreen target. (`Resize`
    // keeps the same device and only touches the back-buffer-tied
    // resources.)
    _meshOffscreenFailed = false;
    _meshVS.Reset();
    _meshPS.Reset();
    _meshInputLayout.Reset();
    _meshVertexBuffer.Reset();
    _meshIndexBuffer.Reset();
    _meshUniformBuffer.Reset();
    _meshBlendState.Reset();
    _meshRasterizerState.Reset();
    _glow = {};
    _meshViewPipelines.reset();   // the mesh view pass (D2DRenderer+Mesh.cpp)
    _meshVertexCapacity = 0;
    _meshIndexCapacity = 0;
    _d2dContext.Reset();
    _d2dDevice.Reset();
    _dxgiDevice.Reset();
    _d3dContext.Reset();
    if (g_d3dDebugInfoQueue) {
        g_d3dDebugInfoQueue->Release();
        g_d3dDebugInfoQueue = nullptr;
    }
    _d3dDevice.Reset();
}

// HLSL compute pipeline (#162)
//
// The Mac side runs ~30 Metal compute kernels for noise/blur/blend/SDF/brush
// ops. Windows is mid-port — each kernel gets an HLSL twin compiled lazily
// via D3DCompiler. The infrastructure is shared:
//
//   * GetOrCompileComputeShader — D3DCompile + cache by source hash.
//   * UploadComputeConstants — single 256-byte constant buffer reused
//     across dispatches (each kernel's params struct fills it).
//   * AllocComputeBitmap — D3D11 R8G8B8A8_UNORM texture with the bind
//     flags compute needs (UAV+SRV+RT), wrapped as a D2D bitmap so the
//     rest of the renderer treats it like any other texture.
//   * CreateUAVForBitmap / CreateSRVForBitmap — per-dispatch view
//     creation. Texture lifetime is tied to the D2D bitmap; views are
//     transient.
//
// Existing CPU-fallback ops (ApplyBlur etc.) still allocate BGRA bitmaps
// via the `AllocBitmap` helper in the anonymous namespace below; those
// stay CPU-bound until each kernel is ported. ReadTextureData /
// UploadRGBA are pixel-format-aware so both formats coexist.

bool D2DRenderer::IsUnormUavFormat(DXGI_FORMAT f) {
    return f == DXGI_FORMAT_R8G8B8A8_UNORM || f == DXGI_FORMAT_B8G8R8A8_UNORM;
}

D2DRenderer::UavTypes D2DRenderer::UavTypesOf(List<ID2D1Bitmap1*> slots) {
    UavTypes t;
    int slot = 0;
    for (ID2D1Bitmap1* b : slots) {
        if (b && slot < 8) {
            if (IsUnormUavFormat(b->GetPixelFormat().format)) t.unormMask |= uint8_t(1u << slot);
        }
        slot++;
    }
    return t;
}

std::string D2DRenderer::WithUavTypes(const std::string& src, UavTypes uav) {
    const bool floatU0 = !(uav.unormMask & 1u) && src.find("roundForU0") != std::string::npos;
    const std::string hlsl = floatU0 ? "#define MAGERIE_U0_FLOAT 1\n" + src : src;
    if (!uav.unormMask) return hlsl;
    static const std::regex kTypedUav(R"(RWTexture2D<float4>(\s+\w+\s*:\s*register\(u([0-7])\)))");
    std::string out;
    size_t last = 0;
    for (auto it = std::sregex_iterator(hlsl.begin(), hlsl.end(), kTypedUav); it != std::sregex_iterator(); ++it) {
        const std::smatch& m = *it;
        const int slot = m[2].str()[0] - '0';
        out.append(hlsl, last, static_cast<size_t>(m.position(0)) - last);
        out += (uav.unormMask & (1u << slot)) ? "RWTexture2D<unorm float4>" + m[1].str() : m[0].str();
        last = static_cast<size_t>(m.position(0) + m.length(0));
    }
    out.append(hlsl, last, std::string::npos);
    return out;
}

// Kernels that compile IEEE-strict, the one list (#1130, #1156). Without the
// flag fxc marks the bytecode refactoring-allowed and the driver may
// reassociate and contract the float math as it recompiles, so one kernel on
// one input can answer a few ulps apart between two runs in one process.
//
// Rule for joining: a kernel whose output a Record Mode replay re-runs and
// compares bytes on (the take and executors sweeps), where a few ulps can
// cross a rounding step: a divide, a floor to pick a texel, a 16F store. Each
// entry is checked against kernel-parity first. Not every kernel: strict on
// all of them moved the compositor off Metal's pixels (compositor-blend-
// parity), which the default matches.
//   csBrushStamp*   : dabs into a 16F stroke buffer (#1130)
//   csApplyScatter  : "over" divides by the new alpha; the nearest texel is
//                     a floor of a rotated coordinate (#1156)
//   shaderMain      : every JS kernel (compileAndRunShader). The lit preview
//                     landed one level apart at one pixel after a drag, so a
//                     drag's last picture differed from a fresh engine's (#1315)
//   csKeyRegions    : Flood Fill to Gradient's ramp divides, as the
//                     shaderMain it replaced did (#1306)
static bool CompilesIEEEStrict(const char* entry) {
    static const char* const kPrefixes[] = { "csBrushStamp", "csApplyScatter", "shaderMain", "csKeyRegions" };
    for (const char* p : kPrefixes) {
        if (std::strncmp(entry, p, std::strlen(p)) == 0) return true;
    }
    return false;
}

static UINT ComputeCompileFlags(const char* entry) {
    const UINT strict = CompilesIEEEStrict(entry) ? D3DCOMPILE_IEEE_STRICTNESS : 0u;
#ifdef _DEBUG
    return D3DCOMPILE_DEBUG | D3DCOMPILE_SKIP_OPTIMIZATION | strict;
#else
    return D3DCOMPILE_OPTIMIZATION_LEVEL3 | strict;
#endif
}

ID3D11ComputeShader* D2DRenderer::GetOrCompileComputeShader(
    const std::string& hlsl, const char* entryPoint, UavTypes uav, bool prewarmedOnly) {
    std::string ignoredError;
    return GetOrCompileComputeShaderWithError(hlsl, entryPoint, ignoredError, uav, prewarmedOnly);
}

ID3D11ComputeShader* D2DRenderer::GetOrCompileComputeShaderWithError(
    const std::string& hlsl, const char* entryPoint, std::string& errorOut, UavTypes uav, bool prewarmedOnly) {
    // Main thread and pipeline workers share the cache.
    const auto d3d = _d3dContext.Lock();
    errorOut.clear();
    if (!_d3dDevice || hlsl.empty() || !entryPoint) {
        errorOut = "invalid device or empty source";
        return nullptr;
    }
    // Queued messages belong to the previous kernel.
    if (g_d3dDebugInfoQueue) {
        DrainD3DDebugMessagesToStderr();
        g_d3dDebugLastKernel = entryPoint;
    }

    const size_t key = ComputeShaderCacheKey(hlsl, entryPoint, uav);

    auto it = _computeShaderCache.find(key);
    if (it != _computeShaderCache.end()) return it->second.Get();

    // Pre-warmed bytecode (#594)? Then D3DCompile already ran on the warm-up
    // thread and this first use only pays CreateComputeShader.
    ComPtr<ID3DBlob> bytecode;
    {
        std::lock_guard<std::mutex> lock(_prewarmMutex);
        auto pw = _prewarmedBytecode.find(key);
        if (pw != _prewarmedBytecode.end()) bytecode = pw->second;
    }
    if (bytecode) {
        ComPtr<ID3D11ComputeShader> warm;
        HRESULT hrWarm = _d3dDevice->CreateComputeShader(
            bytecode->GetBufferPointer(), bytecode->GetBufferSize(),
            nullptr, warm.GetAddressOf());
        if (SUCCEEDED(hrWarm) && warm) {
            RememberComputeKernel(warm.Get(), bytecode.Get(), entryPoint);
            return _computeShaderCache.emplace(key, warm).first->second.Get();
        }
        bytecode.Reset();  // fall through to a normal compile
    }
    if (prewarmedOnly) return nullptr;

    ComPtr<ID3DBlob> errorBlob;
    const UINT compileFlags = ComputeCompileFlags(entryPoint);

    const std::string source = WithUavTypes(hlsl, uav);
    const auto compileStart = std::chrono::high_resolution_clock::now();
    HRESULT hr = D3DCompile(
        source.c_str(), source.size(),
        nullptr, nullptr, nullptr,
        entryPoint, "cs_5_0",
        compileFlags, 0,
        bytecode.GetAddressOf(),
        errorBlob.GetAddressOf()
    );
    if (std::getenv("MAGERIE_SHADER_DIAG")) {
        const auto compileEnd = std::chrono::high_resolution_clock::now();
        // "MISSED-PREWARM" means the warm-up had already finished the whole
        // table and this kernel still was not in it: the table in
        // StartComputeShaderPrewarm has drifted from this call site.
        fprintf(stderr, "[SHADER-COMPILE] %s (unorm mask 0x%02x) took %.1fms (src=%zu bytes)%s\n",
                entryPoint, uav.unormMask,
                std::chrono::duration_cast<std::chrono::microseconds>(compileEnd - compileStart).count() / 1000.0,
                source.size(),
                _prewarmDone.load() ? "  MISSED-PREWARM" : "");
        fflush(stderr);
    }
    if (FAILED(hr)) {
        if (errorBlob && errorBlob->GetBufferSize() > 0) {
            errorOut = std::string(static_cast<const char*>(errorBlob->GetBufferPointer()),
                                    errorBlob->GetBufferSize() - 1);
            fprintf(stderr, "[D2DRenderer] HLSL compile failed for '%s': %s\n",
                    entryPoint, errorOut.c_str());
        } else {
            char buf[128];
            snprintf(buf, sizeof(buf),
                     "compile failed (HRESULT 0x%08lX)",
                     static_cast<unsigned long>(hr));
            errorOut = buf;
            fprintf(stderr, "[D2DRenderer] HLSL compile failed for '%s' (HRESULT 0x%08lX)\n",
                    entryPoint, hr);
        }
        return nullptr;
    }

    ComPtr<ID3D11ComputeShader> shader;
    hr = _d3dDevice->CreateComputeShader(
        bytecode->GetBufferPointer(), bytecode->GetBufferSize(),
        nullptr, shader.GetAddressOf());
    if (FAILED(hr) || !shader) {
        errorOut = "CreateComputeShader failed";
        return nullptr;
    }

    RememberComputeKernel(shader.Get(), bytecode.Get(), entryPoint);
    auto inserted = _computeShaderCache.emplace(key, shader);
    return inserted.first->second.Get();
}

bool D2DRenderer::UploadComputeConstants(const void* data, UINT size) {
    const auto d3d = _d3dContext.Lock();
    if (!d3d || !data || size == 0) return false;
    if (size > kComputeConstantBufferSize) return false;
    // CB sizes must be a multiple of 16 bytes.
    if (size % 16 != 0) return false;

    if (!_computeConstantBuffer) {
        D3D11_BUFFER_DESC desc = {};
        desc.ByteWidth = kComputeConstantBufferSize;
        desc.Usage = D3D11_USAGE_DYNAMIC;
        desc.BindFlags = D3D11_BIND_CONSTANT_BUFFER;
        desc.CPUAccessFlags = D3D11_CPU_ACCESS_WRITE;
        HRESULT hr = _d3dDevice->CreateBuffer(&desc, nullptr,
                                              _computeConstantBuffer.GetAddressOf());
        if (FAILED(hr)) return false;
    }

    D3D11_MAPPED_SUBRESOURCE mapped;
    HRESULT hr = d3d->Map(_computeConstantBuffer.Get(), 0,
                          D3D11_MAP_WRITE_DISCARD, 0, &mapped);
    if (FAILED(hr)) return false;
    memcpy(mapped.pData, data, size);
    d3d->Unmap(_computeConstantBuffer.Get(), 0);
    _computeUploadBytes = size;
    return true;
}

void D2DRenderer::RememberComputeKernel(ID3D11ComputeShader* shader, ID3DBlob* bytecode, const char* entry) {
    ComputeKernelInfo info;
    info.entry = entry ? entry : "";
    ComPtr<ID3D11ShaderReflection> refl;
    if (bytecode && SUCCEEDED(D3DReflect(bytecode->GetBufferPointer(), bytecode->GetBufferSize(),
                                         IID_PPV_ARGS(refl.GetAddressOf())))) {
        D3D11_SHADER_INPUT_BIND_DESC bind = {};
        for (UINT i = 0; SUCCEEDED(refl->GetResourceBindingDesc(i, &bind)); ++i) {
            if (bind.Type != D3D_SIT_CBUFFER || bind.BindPoint != 0) continue;
            D3D11_SHADER_BUFFER_DESC cb = {};
            if (SUCCEEDED(refl->GetConstantBufferByName(bind.Name)->GetDesc(&cb))) info.b0Bytes = cb.Size;
            break;
        }
    }
    _computeKernels[shader] = std::move(info);
}

void D2DRenderer::DispatchCompute(ID3D11ComputeShader* shader, UINT x, UINT y, UINT z) {
    const auto d3d = _d3dContext.Lock();
    auto it = _computeKernels.find(shader);
    if (it != _computeKernels.end() && it->second.b0Bytes > _computeUploadBytes) {
        if (!it->second.reported) {
            it->second.reported = true;
            std::cerr << "[compute-cb] " << it->second.entry << " reads a " << it->second.b0Bytes
                      << " B cbuffer, " << _computeUploadBytes << " B uploaded: not dispatched\n";
            std::cerr.flush();
        }
        return;
    }
    d3d->CSSetShader(shader, nullptr, 0);
    d3d->Dispatch(x, y, z);
}

bool D2DRenderer::RunCompute(const ComputePass& pass, const void* params, UINT size, int w, int h) {
    // Fixed arrays: brush kernels run per dab, so no allocation here.
    constexpr size_t kMaxUav = D3D11_PS_CS_UAV_REGISTER_COUNT, kMaxSrv = 16, kMaxSampler = 4;
    const UINT nu = static_cast<UINT>(pass.out.size());
    const UINT ns = static_cast<UINT>(pass.in.size() + pass.views.size());
    const UINT nsamp = static_cast<UINT>(pass.samplers.size());
    const auto d3d = _d3dContext.Lock();
    if (!d3d || w <= 0 || h <= 0 || nu > kMaxUav || ns > kMaxSrv || nsamp > kMaxSampler) return false;
    std::array<ComPtr<ID3D11UnorderedAccessView>, kMaxUav> uavs;
    std::array<ID3D11UnorderedAccessView*, kMaxUav> uavPtrs{};
    UINT i = 0;
    for (ID2D1Bitmap1* b : pass.out) {
        if (b) {
            uavs[i] = CreateUAVForBitmap(b);
            if (!uavs[i]) return false;
            uavPtrs[i] = uavs[i].Get();
        }
        i++;
    }
    std::array<ComPtr<ID3D11ShaderResourceView>, kMaxSrv> srvs;
    std::array<ID3D11ShaderResourceView*, kMaxSrv> srvPtrs{};
    i = 0;
    for (ID2D1Bitmap1* b : pass.in) {
        if (b) {
            srvs[i] = CreateSRVForBitmap(b);
            if (!srvs[i]) return false;
            srvPtrs[i] = srvs[i].Get();
        }
        i++;
    }
    for (ID3D11ShaderResourceView* v : pass.views) srvPtrs[i++] = v;
    auto* shader = GetOrCompileComputeShader(pass.hlsl, pass.entry, UavTypesOf(pass.out), pass.prewarmedOnly);
    if (!shader || !UploadComputeConstants(params, size)) return false;

    const std::array<UINT, kMaxUav> initialCounts{};
    d3d->CSSetUnorderedAccessViews(0, nu, uavPtrs.data(), initialCounts.data());
    if (ns) d3d->CSSetShaderResources(0, ns, srvPtrs.data());
    if (nsamp) d3d->CSSetSamplers(0, nsamp, pass.samplers.items.data());
    ID3D11Buffer* cbs[] = { _computeConstantBuffer.Get() };
    d3d->CSSetConstantBuffers(0, 1, cbs);
    const UINT g = pass.groupSize;
    DispatchCompute(shader, (static_cast<UINT>(w) + g - 1) / g, (static_cast<UINT>(h) + g - 1) / g, 1);

    // Unbound, so D2D can draw to these bitmaps again and a later pass can
    // bind one the other way round.
    const std::array<ID3D11UnorderedAccessView*, kMaxUav> noUavs{};
    const std::array<ID3D11ShaderResourceView*, kMaxSrv> noSrvs{};
    const std::array<ID3D11SamplerState*, kMaxSampler> noSamplers{};
    d3d->CSSetUnorderedAccessViews(0, nu, noUavs.data(), initialCounts.data());
    if (ns) d3d->CSSetShaderResources(0, ns, noSrvs.data());
    if (nsamp) d3d->CSSetSamplers(0, nsamp, noSamplers.data());
    return true;
}

namespace d2d {

// Pull the underlying ID3D11Texture2D out of a D2D bitmap that was created
// via CreateBitmapFromDxgiSurface (i.e., AllocComputeBitmap). Returns null
// for bitmaps allocated via the legacy D2D-only `CreateBitmap` path.
ComPtr<ID3D11Texture2D> GetBackingTexture(ID2D1Bitmap1* bitmap) {
    if (!bitmap) return nullptr;
    ComPtr<IDXGISurface> surface;
    if (FAILED(bitmap->GetSurface(surface.GetAddressOf())) || !surface) {
        return nullptr;
    }
    ComPtr<ID3D11Texture2D> tex;
    if (SUCCEEDED(surface.As(&tex)) && tex) return tex;
    // Mipped image bitmaps (CreateMippedBitmapFromWIC) wrap a SUBRESOURCE
    // surface, which does not QI to the texture — recover the parent via
    // IDXGISurface2::GetResource. Without this every SRV on a mipped image
    // failed and the brush kernels silently fell back to CPU (2026-08-19).
    ComPtr<IDXGISurface2> surface2;
    if (SUCCEEDED(surface.As(&surface2)) && surface2) {
        UINT subresource = 0;
        if (SUCCEEDED(surface2->GetResource(IID_PPV_ARGS(tex.GetAddressOf()), &subresource))) {
            return tex;
        }
    }
    return nullptr;
}

// A compute output's format for `input`: a float format kept, any other RGBA8.
DXGI_FORMAT ComputeFormatMatchingInput(ID2D1Bitmap1* input) {
    if (!input) return DXGI_FORMAT_R8G8B8A8_UNORM;
    const DXGI_FORMAT fmt = input->GetPixelFormat().format;
    return (fmt == DXGI_FORMAT_R16G16B16A16_FLOAT ||
            fmt == DXGI_FORMAT_R32G32B32A32_FLOAT)
        ? fmt
        : DXGI_FORMAT_R8G8B8A8_UNORM;
}

}  // namespace d2d

namespace {

bool TextureHasBindFlag(ID3D11Texture2D* tex, UINT flag) {
    if (!tex) return false;
    D3D11_TEXTURE2D_DESC desc;
    tex->GetDesc(&desc);
    return (desc.BindFlags & flag) != 0;
}

// #429: output format for a compute op that should PRESERVE the input's
// precision (Levels / Invert / Blur). A 16F/32F input keeps its format so a
// 16F height chain isn't re-quantized to 8-bit passing through; everything
// else (RGBA8, legacy BGRA8) allocates the standard RGBA8 compute format.
// #574 Phase B: does a store to this destination quantize to 8 bits?
//
// The brush stamp kernels round explicitly (roundHalfUpUNORM) before writing,
// because on an 8-bit canvas that reproduces Metal's hardware store rounding at
// .5 ties. That round is CORRECT for an
// 8-bit destination and WRONG for a float one: it snaps the value to 1/255
// before it ever reaches the buffer, so a sub-LSB dab is zero no matter how
// wide the destination is. That is exactly what defeated the 16F stroke buffer
// on Windows while the Mac twin worked - Metal has no equivalent line, it gets
// quantization from the hardware store and therefore not at all on a 16F target.
//
// Conservative default: an unknown or null destination keeps the historical
// rounding, so only a destination we positively identify as float skips it.
bool DestinationQuantizesTo8Bit(ID2D1Bitmap1* dst) {
    if (!dst) return true;
    const DXGI_FORMAT f = dst->GetPixelFormat().format;
    return !(f == DXGI_FORMAT_R16G16B16A16_FLOAT || f == DXGI_FORMAT_R32G32B32A32_FLOAT);
}

// 2 for RGBA32F, 1 for RGBA16F, 0 for every 8-bit format.
int FloatFormatRank(DXGI_FORMAT f) {
    return f == DXGI_FORMAT_R32G32B32A32_FLOAT ? 2 : (f == DXGI_FORMAT_R16G16B16A16_FLOAT ? 1 : 0);
}

// ComputeFormatMatchingInput over several inputs: the widest float format among
// them, RGBA8 when every input is 8-bit or null (docs/design/height-precision.md
// rule 1). Twin of MagerieWidestFloatFormat.
DXGI_FORMAT ComputeFormatWidestInput(std::initializer_list<ID2D1Bitmap1*> inputs) {
    DXGI_FORMAT out = DXGI_FORMAT_R8G8B8A8_UNORM;
    for (ID2D1Bitmap1* b : inputs) {
        const DXGI_FORMAT f = ComputeFormatMatchingInput(b);
        if (FloatFormatRank(f) > FloatFormatRank(out)) out = f;
    }
    return out;
}

}  // namespace

// Twin of MetalRenderer::GetTextureFormat.
IRenderer::ShaderOutputFormat D2DRenderer::GetTextureFormat(void* texture) {
    auto* bitmap = static_cast<ID2D1Bitmap1*>(texture);
    if (!bitmap) return ShaderOutputFormat::RGBA8;
    const DXGI_FORMAT f = bitmap->GetPixelFormat().format;
    if (f == DXGI_FORMAT_R32G32B32A32_FLOAT) return ShaderOutputFormat::RGBA32F;
    if (f == DXGI_FORMAT_R16G16B16A16_FLOAT) return ShaderOutputFormat::RGBA16F;
    return ShaderOutputFormat::RGBA8;
}

ComPtr<ID3D11UnorderedAccessView> D2DRenderer::CreateUAVForBitmap(ID2D1Bitmap1* bitmap) {
    if (!_d3dDevice) return nullptr;
    ComPtr<ID3D11Texture2D> tex = GetBackingTexture(bitmap);
    if (!TextureHasBindFlag(tex.Get(), D3D11_BIND_UNORDERED_ACCESS)) {
        const uint32_t n = _uavRefusals.fetch_add(1) + 1;
        // MAGERIE_UAV_REFUSAL_LOG: one stderr line per refusal, so a full run's
        // log names the tests that still write a bitmap the GPU cannot (#801).
        if (std::getenv("MAGERIE_UAV_REFUSAL_LOG")) {
            D3D11_TEXTURE2D_DESC d = {};
            if (tex) tex->GetDesc(&d);
            fprintf(stderr, "[UAV-REFUSED] #%u %ux%u format %d bind 0x%x\n", n, d.Width, d.Height, (int)d.Format, d.BindFlags);
        }
        return nullptr;
    }

    D3D11_TEXTURE2D_DESC desc;
    tex->GetDesc(&desc);
    D3D11_UNORDERED_ACCESS_VIEW_DESC uavDesc = {};
    uavDesc.Format = desc.Format;
    uavDesc.ViewDimension = D3D11_UAV_DIMENSION_TEXTURE2D;
    uavDesc.Texture2D.MipSlice = 0;
    ComPtr<ID3D11UnorderedAccessView> uav;
    HRESULT hr = _d3dDevice->CreateUnorderedAccessView(tex.Get(), &uavDesc, uav.GetAddressOf());
    if (FAILED(hr)) return nullptr;
    return uav;
}

ComPtr<ID3D11ShaderResourceView> D2DRenderer::CreateSRVForBitmap(ID2D1Bitmap1* bitmap) {
    if (!_d3dDevice) return nullptr;
    ComPtr<ID3D11Texture2D> tex = GetBackingTexture(bitmap);
    if (!TextureHasBindFlag(tex.Get(), D3D11_BIND_SHADER_RESOURCE)) return nullptr;

    D3D11_TEXTURE2D_DESC desc;
    tex->GetDesc(&desc);
    D3D11_SHADER_RESOURCE_VIEW_DESC srvDesc = {};
    srvDesc.Format = desc.Format;
    srvDesc.ViewDimension = D3D11_SRV_DIMENSION_TEXTURE2D;
    srvDesc.Texture2D.MostDetailedMip = 0;
    // Expose the WHOLE chain, not just level 0 (#309). Mipped shape textures
    // (CreateMippedBitmapFromWIC) are useless to the textured-stamp kernel if
    // the view truncates them — SampleLevel(lod) would silently clamp to 0 and
    // the stair-stepping would survive the fix. `desc.MipLevels` is 1 for every
    // other texture in the system, so this is a no-op for them.
    srvDesc.Texture2D.MipLevels = desc.MipLevels;
    ComPtr<ID3D11ShaderResourceView> srv;
    HRESULT hr = _d3dDevice->CreateShaderResourceView(tex.Get(), &srvDesc, srv.GetAddressOf());
    if (FAILED(hr)) return nullptr;
    return srv;
}

// Linear/mip-linear, clamp-to-edge sampler for the textured-stamp shape fetch
// (#309). Mirrors the MSL `constexpr sampler shapeSampler(coord::normalized,
// address::clamp_to_edge, filter::linear, mip_filter::linear)`. Created once
// and cached — sampler objects are immutable state, not per-dispatch.
ID3D11SamplerState* D2DRenderer::GetLinearClampSampler() {
    if (_linearClampSampler) return _linearClampSampler.Get();
    if (!_d3dDevice) return nullptr;
    D3D11_SAMPLER_DESC sd = {};
    sd.Filter = D3D11_FILTER_MIN_MAG_MIP_LINEAR;
    sd.AddressU = D3D11_TEXTURE_ADDRESS_CLAMP;
    sd.AddressV = D3D11_TEXTURE_ADDRESS_CLAMP;
    sd.AddressW = D3D11_TEXTURE_ADDRESS_CLAMP;
    sd.ComparisonFunc = D3D11_COMPARISON_NEVER;
    sd.MinLOD = 0.0f;
    sd.MaxLOD = D3D11_FLOAT32_MAX;
    if (FAILED(_d3dDevice->CreateSamplerState(&sd, _linearClampSampler.GetAddressOf()))) {
        return nullptr;
    }
    return _linearClampSampler.Get();
}

// WRAP twin of the clamp sampler — tileable grain sampled band-limited in
// height mode (#552). Mirrors the MSL `constexpr sampler` with
// address::repeat in sampleGrainLod.
ID3D11SamplerState* D2DRenderer::GetLinearWrapSampler() {
    if (_linearWrapSampler) return _linearWrapSampler.Get();
    if (!_d3dDevice) return nullptr;
    D3D11_SAMPLER_DESC sd = {};
    sd.Filter = D3D11_FILTER_MIN_MAG_MIP_LINEAR;
    sd.AddressU = D3D11_TEXTURE_ADDRESS_WRAP;
    sd.AddressV = D3D11_TEXTURE_ADDRESS_WRAP;
    sd.AddressW = D3D11_TEXTURE_ADDRESS_WRAP;
    sd.ComparisonFunc = D3D11_COMPARISON_NEVER;
    sd.MinLOD = 0.0f;
    sd.MaxLOD = D3D11_FLOAT32_MAX;
    if (FAILED(_d3dDevice->CreateSamplerState(&sd, _linearWrapSampler.GetAddressOf()))) {
        return nullptr;
    }
    return _linearWrapSampler.Get();
}

ID2D1Bitmap1* D2DRenderer::AllocComputeBitmap(int width, int height,
                                               D2D1_ALPHA_MODE alphaMode,
                                               DXGI_FORMAT format) {
    if (!_d3dDevice || !_d2dContext || width <= 0 || height <= 0) return nullptr;

    // Default RGBA8_UNORM (not BGRA): RGBA8 supports typed UAV stores on every
    // FL11+ GPU we care about; BGRA8 UAV stores require checking
    // CheckFormatSupport2 and aren't universal. R16G16B16A16_FLOAT /
    // R32G32B32A32_FLOAT (#429/#430 data intermediates) both have mandatory
    // UAV-store + RTV support at FL11.
    D3D11_TEXTURE2D_DESC texDesc = {};
    texDesc.Width = static_cast<UINT>(width);
    texDesc.Height = static_cast<UINT>(height);
    texDesc.MipLevels = 1;
    texDesc.ArraySize = 1;
    texDesc.Format = format;
    texDesc.SampleDesc.Count = 1;
    texDesc.SampleDesc.Quality = 0;
    texDesc.Usage = D3D11_USAGE_DEFAULT;
    texDesc.BindFlags = D3D11_BIND_SHADER_RESOURCE |
                        D3D11_BIND_UNORDERED_ACCESS |
                        D3D11_BIND_RENDER_TARGET;
    texDesc.CPUAccessFlags = 0;
    texDesc.MiscFlags = 0;

    ComPtr<ID3D11Texture2D> tex;
    HRESULT hr = _d3dDevice->CreateTexture2D(&texDesc, nullptr, tex.GetAddressOf());
    if (FAILED(hr) || !tex) return nullptr;

    ComPtr<IDXGISurface> surface;
    if (FAILED(tex.As(&surface)) || !surface) return nullptr;

    D2D1_BITMAP_PROPERTIES1 props = {};
    props.pixelFormat = D2D1::PixelFormat(format, alphaMode);
    props.dpiX = 96.0f;
    props.dpiY = 96.0f;
    // D2D rejects BITMAP_OPTIONS_TARGET unless alphaMode is PREMULTIPLIED.
    // For IGNORE (used by mask textures from CreateTextureFromAlphaBytes,
    // which want byte-exact (a,a,a,a) preserved on readback), the bitmap
    // is source-only — still usable as compute SRV/UAV via the underlying
    // D3D11 texture's bind flags.
    // Float formats also skip TARGET: they are compute-only intermediates
    // (SRV/UAV + readback + D2D source draws), never D2D draw targets, and
    // skipping it sidesteps per-hardware D2D float-target support questions.
    const bool isFloatFormat = (format == DXGI_FORMAT_R16G16B16A16_FLOAT ||
                                format == DXGI_FORMAT_R32G32B32A32_FLOAT);
    props.bitmapOptions = (alphaMode == D2D1_ALPHA_MODE_PREMULTIPLIED && !isFloatFormat)
        ? D2D1_BITMAP_OPTIONS_TARGET
        : D2D1_BITMAP_OPTIONS_NONE;

    ID2D1Bitmap1* bitmap = nullptr;
    hr = _d2dContext->CreateBitmapFromDxgiSurface(surface.Get(), &props, &bitmap);
    if (FAILED(hr) || !bitmap) return nullptr;
    return bitmap;
}

// Frame lifecycle

// Push the user-space transform plus the DPI scale to D2D. The user-space
// transform is in LOGICAL (point) coordinates; DPI scale converts those to
// PHYSICAL (device) pixels at draw time. Apply DPI as the final right
// multiplication so PushTransform translates / rotations stay logical even on
// high-DPI displays — without this, a 50% scale on a 1.5× DPI monitor
// shipped translations in physical pixels and a logical pan of 1600 px
// landed children 2400 physical pixels away (regression: viewport-culling
// `panning reveals offscreen children`).
void D2DRenderer::ApplyCurrentTransformToContext() {
    auto finalMatrix = _currentTransform * D2D1::Matrix3x2F::Scale(_dpiScale, _dpiScale);
    _d2dContext->SetTransform(finalMatrix);
}

bool D2DRenderer::BeginFrame() {
    // Device-lost recovery. A prior EndFrame/Resize hit D2DERR_RECREATE_TARGET
    // or DXGI_ERROR_DEVICE_REMOVED/RESET and ran ReleaseDeviceResources() +
    // CreateDeviceResources(); if that recreate FAILED (transient driver-reset
    // window), every COM pointer is null. Re-attempt here, and if it still
    // fails, return false so SceneRenderer skips the element draw walk and
    // EndFrame — otherwise the immediate-mode D2D primitives in root->Render()
    // would dereference a null _d2dContext / _brush and crash. A later frame
    // retries; the transient device-lost window normally closes within one or
    // two frames.
    if (!_d2dContext || !_targetBitmap || !_brush) {
        // Release first: a second swap chain on the same HWND fails (#983).
        ReleaseDeviceResources();
        if (!CreateDeviceResources()) return false;
    }

    // `_currentTransform` holds the user-space (logical) matrix; identity
    // starts the chain. DPI scaling is appended in `ApplyCurrentTransformToContext`.
    _currentTransform = D2D1::Matrix3x2F::Identity();
    _currentOpacity = 1.0f;
    while (!_transformStack.empty()) _transformStack.pop();
    _clipRectsPx.clear();
    while (!_opacityStack.empty()) _opacityStack.pop();

    // Reset per-frame counters; timing/fps carry over from the last
    // SetFPS / SetFrameTiming call (App pushes these post-EndFrame).
    _currentStats = RenderStats();
    _currentStats.layoutTimeUs = static_cast<float>(_lastLayoutTimeUs);
    _currentStats.renderTimeUs = static_cast<float>(_lastRenderTimeUs);
    _currentStats.fps          = _currentFPS;
    _curPrim.Reset();
    _retainFrame++;
    PurgeRetainedLayers(false);
    TrimMeshTargets();   // D2DRenderer+Mesh.cpp (#1279)

    // Debug overlay: start a fresh per-frame draw-call record.
    _debugDrawCalls.clear();
    _debugDrawOrder = 0;

    _d2dContext->BeginDraw();
    _inFrame = true;
    _d2dContext->Clear(D2D1::ColorF(0.1f, 0.1f, 0.18f, 1.0f));
    ApplyCurrentTransformToContext();
    return true;
}

void D2DRenderer::EndFrame() {
    // Defensive: SceneRenderer skips EndFrame when BeginFrame returned false,
    // but never run the frame teardown against a null context regardless.
    if (!_d2dContext) return;
    // Flush any GPU-validation messages this frame produced (no-op unless
    // MAGERIE_D3D_DEBUG is on). CORRUPTION already broke at the call site;
    // ERROR and WARNING are only logged, so this is where they surface.
    if (g_d3dDebugInfoQueue) DrainD3DDebugMessagesToStderr();
    // Final flush of any mesh appended after the last back-buffer primitive
    // (e.g. an icon drawn as the very last element). Without this, the
    // batch would carry over to the next frame.
    FlushMeshBatch();
    _inFrame = false;
    // Snapshot the per-frame counters so JS-side captureFrame() sees a
    // stable view that survives until the next BeginFrame reset.
    _lastStats = _currentStats;
    _lastPrim = _curPrim;

    // Debug overlay (element bounds + FPS counter). Drawn AFTER the stats
    // snapshot so overlay primitives don't inflate the reported draw-call /
    // primitive counts, but BEFORE EndDraw so it lands in this frame's back
    // buffer (and the readback mirror). Mirrors MetalRenderer::EndFrame.
    if (_debugMode != DebugMode::None) {
        RenderDebugOverlay();
    }

    auto t0 = std::chrono::high_resolution_clock::now();
    HRESULT hr = _d2dContext->EndDraw();
    auto t1 = std::chrono::high_resolution_clock::now();
    _lastEndDrawUs = std::chrono::duration_cast<std::chrono::microseconds>(t1 - t0).count();

    // After EndDraw, the back buffer holds this frame's pixels. The swap
    // chain uses DXGI_SWAP_EFFECT_FLIP_DISCARD, so they're about to be
    // discarded by Present(). Mirror them into _readbackBitmap now if a
    // readback was requested — ReadPixel / screenshot / texture export
    // sample from that mirror.
    if (_readbackRequested && _targetBitmap && SUCCEEDED(hr)) {
        D2D1_SIZE_U size = _targetBitmap->GetPixelSize();
        bool needRecreate = !_readbackBitmap;
        if (_readbackBitmap) {
            D2D1_SIZE_U rbSize = _readbackBitmap->GetPixelSize();
            if (rbSize.width != size.width || rbSize.height != size.height) {
                needRecreate = true;
                _readbackBitmap.Reset();
            }
        }
        if (needRecreate) {
            D2D1_BITMAP_PROPERTIES1 props = {};
            props.pixelFormat = _targetBitmap->GetPixelFormat();
            props.dpiX = 96.0f;
            props.dpiY = 96.0f;
            props.bitmapOptions = D2D1_BITMAP_OPTIONS_TARGET;
            _d2dContext->CreateBitmap(size, nullptr, 0, props, _readbackBitmap.GetAddressOf());
        }
        if (_readbackBitmap) {
            // CopyFromBitmap on an ID2D1Bitmap1 is a synchronous CPU/GPU
            // copy; no BeginDraw/EndDraw bracket required.
            D2D1_POINT_2U destPoint = { 0, 0 };
            _readbackBitmap->CopyFromBitmap(&destPoint, _targetBitmap.Get(), nullptr);
        }
        _readbackRequested = false;
    }

    if (hr == D2DERR_RECREATE_TARGET) {
        ReleaseDeviceResources();
        CreateDeviceResources();
        return;
    }

    // Headless: the frame is in the offscreen target, and stays there for
    // a readback; nothing to present.
    if (_offscreen) {
        _frameSlotHeld = false;
        _lastPresentUs = 0;
        if (_d3dDevice) {
            const HRESULT removed = _d3dDevice->GetDeviceRemovedReason();
            if (removed == DXGI_ERROR_DEVICE_REMOVED || removed == DXGI_ERROR_DEVICE_RESET) {
                ReleaseDeviceResources();
                CreateDeviceResources();
            }
        }
        return;
    }

    auto pt0 = std::chrono::high_resolution_clock::now();
    // Sync interval 0 when the frame-latency waitable is active: Present must
    // NOT block on vblank, because the frame loop already does the vsync wait
    // on the waitable (max latency 1) where the message pump stays alive.
    // Blocking inside Present (interval 1) strands input behind a dead pump —
    // and once a slow frame (e.g. a zoom's React re-render) knocks the app out
    // of the "1 frame queued" phase, max-latency-1 can't get back ahead, so
    // Present stays blocked ~vsync every frame (the post-zoom drag-lag bug:
    // present jumps 38us -> 14ms with identical draw work). Windowed FLIP under
    // DWM composites at vblank, so interval 0 doesn't tear. Fall back to
    // interval 1 (Present self-paces) only when the waitable is unavailable.
    UINT syncInterval = _frameLatencyWaitable ? 0 : 1;
    hr = _swapChain->Present(syncInterval, 0);
    ++_presentCount;
    NotePresent(hr);
    if (_presentObserverForTests) _presentObserverForTests((unsigned)_presentCount, _swapChain.Get());
    _frameSlotHeld = false;   // this Present used the slot (FrameSlotHeld)
    _releasedSinceFlush.store(0);   // Present submitted what was released (#1277)
    auto pt1 = std::chrono::high_resolution_clock::now();
    _lastPresentUs = std::chrono::duration_cast<std::chrono::microseconds>(pt1 - pt0).count();

    if (hr == DXGI_ERROR_DEVICE_REMOVED || hr == DXGI_ERROR_DEVICE_RESET) {
        ReleaseDeviceResources();
        CreateDeviceResources();
        return;
    }
}

void D2DRenderer::Resize(int width, int height) {
    const auto d3d = _d3dContext.Lock();
    if (width <= 0 || height <= 0) return;
    if (width == _width && height == _height) return;  // No change

    const int oldWidth = _width, oldHeight = _height;
    _width = width;
    _height = height;

    // Update DPI scale for the current monitor (headless: the host's scale
    // stays; there is no monitor)
    if (!_offscreen) {
        UINT dpi = GetDpiForWindow(_hwnd);
        _dpiScale = dpi / 96.0f;
    }
    // No device (a failed recreate): BeginFrame's retry builds it at this size.
    if ((!_offscreen && !_swapChain) || !_d2dContext) return;

    // If we're in the middle of a frame, end it first
    if (_inFrame) {
        _d2dContext->EndDraw();
        _inFrame = false;
        // This aborts the frame without running EndFrame, so the debug
        // overlay never consumed this frame's draw records. Drop them so the
        // "_debugDrawCalls is per-frame" invariant holds even across an
        // aborted frame (BeginFrame also clears, but don't rely on that being
        // the only consumer as the renderer evolves).
        _debugDrawCalls.clear();
        _debugDrawOrder = 0;
    }

    // Release render target before resizing
    _d2dContext->SetTarget(nullptr);
    _targetBitmap.Reset();
    // Readback mirror sizes match the back buffer — drop it so EndFrame
    // recreates at the new dimensions on the next readback.
    _readbackBitmap.Reset();
    // Drop back-buffer-tied D3D11 RTV so the next mesh draw refreshes it
    // against the new swap-chain texture. The offscreen mesh target is
    // also dropped because it's sized to the previous back-buffer;
    // EnsureMeshOffscreenResources reallocates at the new physical size
    // on the next draw.
    _meshBackBufferRTV.Reset();
    _meshTexture.Reset();
    _meshRTV.Reset();
    _meshBitmap.Reset();
    _meshTextureWidth = 0;
    _meshTextureHeight = 0;

    // Flush GPU work
    d3d->Flush();

    // Headless: a new offscreen target at the new size.
    if (_offscreen) {
        if (!CreateOffscreenTarget() || !CreateRenderTarget()) {
            fprintf(stderr, "[D2DRenderer] offscreen resize to %dx%d failed; keeping %dx%d\n", width, height,
                    oldWidth, oldHeight);
            _width = oldWidth;
            _height = oldHeight;
            if (CreateOffscreenTarget()) CreateRenderTarget();
        }
        return;
    }

    // Resize swap chain buffers. SwapChainFlags MUST repeat the creation
    // flag — passing 0 would clear FRAME_LATENCY_WAITABLE_OBJECT and the
    // waitable handle would stop signalling correctly.
    HRESULT hr = _swapChain->ResizeBuffers(
        0,
        static_cast<UINT>(width),
        static_cast<UINT>(height),
        DXGI_FORMAT_UNKNOWN,
        DXGI_SWAP_CHAIN_FLAG_FRAME_LATENCY_WAITABLE_OBJECT
    );

    if (SUCCEEDED(hr)) {
        CreateRenderTarget();
    } else if (hr == DXGI_ERROR_DEVICE_REMOVED || hr == DXGI_ERROR_DEVICE_RESET) {
        ReleaseDeviceResources();
        CreateDeviceResources();
    } else {
        // A back buffer still referenced (#983): the old buffers stay valid,
        // so draw into them; the next WM_SIZE tries again.
        fprintf(stderr, "[D2DRenderer] ResizeBuffers %dx%d failed (0x%08lX); kept the %dx%d buffers\n",
                width, height, static_cast<unsigned long>(hr), oldWidth, oldHeight);
        _width = oldWidth;
        _height = oldHeight;
        CreateRenderTarget();
    }
}

void D2DRenderer::HoldBackBufferForTests(bool hold) {
    _heldBackBufferForTests.Reset();
    if (hold && _swapChain) _swapChain->GetBuffer(0, IID_PPV_ARGS(_heldBackBufferForTests.GetAddressOf()));
}

Size D2DRenderer::GetFramebufferSize() const {
    // The target bitmap's own size, the one IsRectOutsideDrawArea reads: after
    // a refused ResizeBuffers it is the kept buffer's, not the window's.
    const float s = _dpiScale > 0.0f ? _dpiScale : 1.0f;
    if (_targetBitmap) {
        const D2D1_SIZE_U px = _targetBitmap->GetPixelSize();
        return Size(px.width / s, px.height / s);
    }
    return Size(_width / s, _height / s);
}

// Primitives

// Each draw call counts one CPU-side dispatch + a quad's worth of vertices.
// D2D is not a vertex-shader API, but the IRenderer/RenderStats interface
// is shared with the Metal path so we report comparable numbers to JS.
static constexpr int kVerticesPerQuad = 4;
static constexpr int kIndicesPerQuad  = 6;

// Snap a logical-space rect onto the physical pixel grid (#513).
//
// D2D antialiases with analytic COVERAGE, not multisampling: a shared edge
// landing at a fractional device coordinate blends the junction pixel TWICE
// (backdrop -> quad A at partial alpha -> quad B at partial alpha), so two
// abutting translucent fills leak the backdrop as a bright hairline (crop
// overlay dim bands: 142 instead of a flat 128). Metal renders into an MSAA
// target where each subsample belongs to exactly one quad, so the identical
// geometry is watertight there - this is the Windows twin of the Mac
// hairline arc, and the contract is js/tests/sdf-border-aa.test.tsx.
//
// Rounding each CORNER independently in device space (rather than rounding
// origin + size) is what makes junctions watertight: siblings sharing an
// edge arrive as identical floats, round to the identical integer, and the
// junction pixel ends up owned wholly by one of them. The result is mapped
// back into logical space because the caller draws with `m` still on the
// context.
//
// Two cases keep the plain coverage-AA path: non-axis-aligned transforms
// (rounding corners of a rotated quad would deform it), and rects whose
// device extent rounds away to nothing - a sub-pixel hairline should stay a
// faint feather rather than vanish.
static bool SnapRectToDeviceGrid(const D2D1_MATRIX_3X2_F& m, const Rect& rect, D2D1_RECT_F& out) {
    constexpr float kEps = 1e-6f;
    if (std::fabs(m.m12) > kEps || std::fabs(m.m21) > kEps) return false;
    if (std::fabs(m.m11) < kEps || std::fabs(m.m22) < kEps) return false;

    const float dx0 = m.m11 * rect.x + m.dx;
    const float dy0 = m.m22 * rect.y + m.dy;
    const float dx1 = m.m11 * (rect.x + rect.width) + m.dx;
    const float dy1 = m.m22 * (rect.y + rect.height) + m.dy;

    const float sx0 = std::roundf(dx0), sx1 = std::roundf(dx1);
    const float sy0 = std::roundf(dy0), sy1 = std::roundf(dy1);
    if (sx0 == sx1 && dx0 != dx1) return false;
    if (sy0 == sy1 && dy0 != dy1) return false;

    // Mapping back through the same axis-aligned matrix preserves edge
    // ordering even when a scale is negative, so no min/max swap is needed.
    out = D2D1::RectF((sx0 - m.dx) / m.m11, (sy0 - m.dy) / m.m22,
                      (sx1 - m.dx) / m.m11, (sy1 - m.dy) / m.m22);
    return true;
}

void D2DRenderer::FillRect(const Rect& rect, const Color& color) {
    FlushMeshBatch();
    D2D_TIME(fillRect);
    RecordDebugDraw(rect, BatchType::Regular);
    _brush->SetColor(ApplyOpacity(color));
    D2D1_RECT_F r = D2D1::RectF(rect.x, rect.y, rect.x + rect.width, rect.y + rect.height);
    // #513: abutting fills must be watertight. Leaves `r` untouched when the
    // transform is rotated/skewed or the rect is sub-pixel.
    SnapRectToDeviceGrid(_currentTransform * D2D1::Matrix3x2F::Scale(_dpiScale, _dpiScale), rect, r);
    _d2dContext->FillRectangle(r, _brush.Get());
    _currentStats.drawCalls++;
    _currentStats.drawCallsRegular++;
    _currentStats.totalVertices += kVerticesPerQuad;
    _currentStats.verticesRegular += kVerticesPerQuad;
    _currentStats.totalIndices += kIndicesPerQuad;
    _currentStats.primitiveCount++;
}

// CSS-style corner clamp: an oversized radius caps at min(w, h)/2 so a wide
// rect keeps CIRCULAR end caps (a stadium/pill). Do NOT rely on
// D2D1_ROUNDED_RECT's own clamp — it is PER-AXIS (radiusX -> w/2,
// radiusY -> h/2), which turns a `radiusFull` (9999) pill into a full
// ELLIPSE. Metal has clamped this way since #487; every uniform-radius
// entry point below clamps at entry so the two renderers agree. Pinned by
// js/tests/rounded-rect-pill.test.tsx.
static float ClampedCornerRadius(const Rect& rect, float radius) {
    float maxR = std::max(0.0f, std::min(rect.width, rect.height) * 0.5f);
    return std::min(radius, maxR);
}

// Each corner clamped on its own, as MetalRenderer::AddSDFRoundedRect does.
static CornerRadii ClampedCornerRadii(const Rect& rect, const CornerRadii& radii) {
    return CornerRadii(ClampedCornerRadius(rect, radii.topLeft), ClampedCornerRadius(rect, radii.topRight),
                       ClampedCornerRadius(rect, radii.bottomRight), ClampedCornerRadius(rect, radii.bottomLeft));
}

// D2D1_ROUNDED_RECT has one radius: mixed corners need a path. Uniform radii
// skip it.
static ComPtr<ID2D1PathGeometry> PerCornerRoundedRectGeometry(ID2D1Factory* factory, const D2D1_RECT_F& r,
                                                              const CornerRadii& radii) {
    ComPtr<ID2D1PathGeometry> path;
    if (!factory || FAILED(factory->CreatePathGeometry(path.GetAddressOf()))) return nullptr;
    ComPtr<ID2D1GeometrySink> sink;
    if (FAILED(path->Open(sink.GetAddressOf()))) return nullptr;
    auto arc = [&](float x, float y, float radius) {
        if (radius <= 0.0f) return;
        sink->AddArc(D2D1::ArcSegment(D2D1::Point2F(x, y), D2D1::SizeF(radius, radius), 0.0f,
                                      D2D1_SWEEP_DIRECTION_CLOCKWISE, D2D1_ARC_SIZE_SMALL));
    };
    sink->BeginFigure(D2D1::Point2F(r.left + radii.topLeft, r.top), D2D1_FIGURE_BEGIN_FILLED);
    sink->AddLine(D2D1::Point2F(r.right - radii.topRight, r.top));
    arc(r.right, r.top + radii.topRight, radii.topRight);
    sink->AddLine(D2D1::Point2F(r.right, r.bottom - radii.bottomRight));
    arc(r.right - radii.bottomRight, r.bottom, radii.bottomRight);
    sink->AddLine(D2D1::Point2F(r.left + radii.bottomLeft, r.bottom));
    arc(r.left, r.bottom - radii.bottomLeft, radii.bottomLeft);
    sink->AddLine(D2D1::Point2F(r.left, r.top + radii.topLeft));
    arc(r.left + radii.topLeft, r.top, radii.topLeft);
    sink->EndFigure(D2D1_FIGURE_END_CLOSED);
    if (FAILED(sink->Close())) return nullptr;
    return path;
}

void D2DRenderer::FillRoundedShape(const D2D1_RECT_F& r, const CornerRadii& radii, ID2D1Brush* brush) {
    if (radii.IsUniform()) {
        _d2dContext->FillRoundedRectangle(D2D1::RoundedRect(r, radii.topLeft, radii.topLeft), brush);
        return;
    }
    if (ComPtr<ID2D1PathGeometry> path = PerCornerRoundedRectGeometry(_d2dFactory.Get(), r, radii)) {
        _d2dContext->FillGeometry(path.Get(), brush);
    }
}

void D2DRenderer::FillRoundedRect(const Rect& rect, float radius, const Color& color) {
    FillRoundedRect(rect, CornerRadii(radius), color);
}

void D2DRenderer::FillRoundedRect(const Rect& rect, const CornerRadii& radii, const Color& color) {
    FlushMeshBatch();
    D2D_TIME(fillRoundedRect);
    RecordDebugDraw(rect, BatchType::SDF);
    _brush->SetColor(ApplyOpacity(color));
    D2D1_RECT_F r = D2D1::RectF(rect.x, rect.y, rect.x + rect.width, rect.y + rect.height);
    FillRoundedShape(r, ClampedCornerRadii(rect, radii), _brush.Get());
    _currentStats.drawCalls++;
    _currentStats.drawCallsSDF++;
    _currentStats.totalVertices += kVerticesPerQuad;
    _currentStats.verticesSDF += kVerticesPerQuad;
    _currentStats.totalIndices += kIndicesPerQuad;
    _currentStats.primitiveCount++;
}

// Borders are INSET: the band lies inside the rect, from the edge inward by
// strokeWidth. That is the Metal SDF contract (stroke mode keeps
// dist in [-borderWidth, 0], MetalRenderer.mm) and what BoxElement relies on
// when it hands the full layout rect over. D2D's DrawRectangle /
// DrawRoundedRectangle centre the stroke ON the geometry edge, so the
// geometry is pulled in by half the width first (radius shrinks with it, so
// the inner and outer arcs stay concentric). Caught by
// js/tests/frame-chrome-z.test.tsx: a 2 px selected Frame outline read one
// pixel to the left of the Mac position (#641 verification).
namespace {
D2D1_RECT_F InsetStrokeRect(const Rect& rect, float strokeWidth) {
    // A stroke wider than the box collapses to the box centre rather than
    // inverting the rect.
    const float hw = std::min(strokeWidth * 0.5f, std::min(rect.width, rect.height) * 0.5f);
    return D2D1::RectF(rect.x + hw, rect.y + hw,
                       rect.x + rect.width - hw, rect.y + rect.height - hw);
}
} // namespace

void D2DRenderer::StrokeRect(const Rect& rect, float strokeWidth, const Color& color) {
    FlushMeshBatch();
    D2D_TIME(strokeRect);
    RecordDebugDraw(rect, BatchType::Regular);
    _brush->SetColor(ApplyOpacity(color));
    _d2dContext->DrawRectangle(InsetStrokeRect(rect, strokeWidth), _brush.Get(), strokeWidth);
    _currentStats.drawCalls++;
    _currentStats.drawCallsRegular++;
    _currentStats.totalVertices += kVerticesPerQuad;
    _currentStats.verticesRegular += kVerticesPerQuad;
    _currentStats.totalIndices += kIndicesPerQuad;
    _currentStats.primitiveCount++;
}

void D2DRenderer::StrokeRoundedRect(const Rect& rect, float radius, float strokeWidth, const Color& color) {
    StrokeRoundedRect(rect, CornerRadii(radius), strokeWidth, color);
}

void D2DRenderer::StrokeRoundedRect(const Rect& rect, const CornerRadii& radii, float strokeWidth, const Color& color) {
    FlushMeshBatch();
    D2D_TIME(strokeRoundedRect);
    RecordDebugDraw(rect, BatchType::SDF);
    const CornerRadii outer = ClampedCornerRadii(rect, radii);
    _brush->SetColor(ApplyOpacity(color));
    // Inset (see InsetStrokeRect): the stroke's centreline radius is the outer
    // radius less half the width, floored at 0 for a sharp-ish outer corner.
    auto centreline = [&](float r) { return std::max(0.0f, r - strokeWidth * 0.5f); };
    const CornerRadii inner(centreline(outer.topLeft), centreline(outer.topRight),
                            centreline(outer.bottomRight), centreline(outer.bottomLeft));
    const D2D1_RECT_F r = InsetStrokeRect(rect, strokeWidth);
    if (inner.IsUniform()) {
        _d2dContext->DrawRoundedRectangle(D2D1::RoundedRect(r, inner.topLeft, inner.topLeft), _brush.Get(), strokeWidth);
    } else if (ComPtr<ID2D1PathGeometry> path = PerCornerRoundedRectGeometry(_d2dFactory.Get(), r, inner)) {
        _d2dContext->DrawGeometry(path.Get(), _brush.Get(), strokeWidth);
    }
    _currentStats.drawCalls++;
    _currentStats.drawCallsSDF++;
    _currentStats.totalVertices += kVerticesPerQuad;
    _currentStats.verticesSDF += kVerticesPerQuad;
    _currentStats.totalIndices += kIndicesPerQuad;
    _currentStats.primitiveCount++;
}

// Clipping

// Device-pixel bounds of a logical rect under the context transform
// (`_currentTransform * Scale(_dpiScale)`). For a rotated or skewed transform
// this is the AABB of the four corners - which is also what D2D clips to when
// PushAxisAlignedClip meets a non-axis-preserving transform.
static D2D1_RECT_F DeviceBoundsOf(const Rect& rect, const D2D1_MATRIX_3X2_F& t, float dpiScale) {
    // Row-vector: p' = (p * t) * Scale(dpiScale).
    auto map = [&](float x, float y) {
        return D2D1::Point2F((x * t._11 + y * t._21 + t._31) * dpiScale,
                             (x * t._12 + y * t._22 + t._32) * dpiScale);
    };
    const D2D1_POINT_2F c[4] = {
        map(rect.x, rect.y),
        map(rect.x + rect.width, rect.y),
        map(rect.x, rect.y + rect.height),
        map(rect.x + rect.width, rect.y + rect.height),
    };
    D2D1_RECT_F r = D2D1::RectF(c[0].x, c[0].y, c[0].x, c[0].y);
    for (const auto& p : c) {
        r.left = std::min(r.left, p.x); r.top = std::min(r.top, p.y);
        r.right = std::max(r.right, p.x); r.bottom = std::max(r.bottom, p.y);
    }
    return r;
}

void D2DRenderer::PushClip(const Rect& rect) {
    FlushMeshBatch();
    D2D_TIME(pushClip);
    D2D1_RECT_F r = D2D1::RectF(rect.x, rect.y, rect.x + rect.width, rect.y + rect.height);
    _d2dContext->PushAxisAlignedClip(r, D2D1_ANTIALIAS_MODE_PER_PRIMITIVE);
    D2D1_RECT_F px = DeviceBoundsOf(rect, _currentTransform, _dpiScale);
    if (!_clipRectsPx.empty()) {
        const D2D1_RECT_F& parent = _clipRectsPx.back();
        px.left = std::max(px.left, parent.left);
        px.top = std::max(px.top, parent.top);
        px.right = std::min(px.right, parent.right);
        px.bottom = std::min(px.bottom, parent.bottom);
    }
    _clipRectsPx.push_back(px);
}

void D2DRenderer::PopClip() {
    FlushMeshBatch();
    _d2dContext->PopAxisAlignedClip();
    if (!_clipRectsPx.empty()) _clipRectsPx.pop_back();
}

bool D2DRenderer::IsRectOutsideDrawArea(const Rect& localRect) const {
    // MetalRenderer::IsRectOutsideDrawArea is the spec (#679, #685): true only
    // when the transformed rect lies wholly outside the target and the
    // rectangular clip. Rounded clips and layer masks are ignored; they only
    // narrow the rect clip, so skipping them can keep a draw, never lose one.
    //
    // A blend layer (#642) points the context at its own content bitmap, in
    // that region's pixel space, and clips pushed inside it live in that space
    // too. Never cull there: the conservative answer costs a draw, a wrong one
    // loses text.
    if (!_targetBitmap) return false;
    for (const auto& layer : _blendLayers) {
        if (layer.active) return false;
    }
    const D2D1_RECT_F s = DeviceBoundsOf(localRect, _currentTransform, _dpiScale);
    const D2D1_SIZE_U size = _targetBitmap->GetPixelSize();
    float x1 = 0.0f, y1 = 0.0f;
    float x2 = static_cast<float>(size.width), y2 = static_cast<float>(size.height);
    if (!_clipRectsPx.empty()) {
        const D2D1_RECT_F& c = _clipRectsPx.back();
        x1 = std::max(x1, c.left);
        y1 = std::max(y1, c.top);
        x2 = std::min(x2, c.right);
        y2 = std::min(y2, c.bottom);
    }
    return s.right <= x1 || s.left >= x2 || s.bottom <= y1 || s.top >= y2;
}

void D2DRenderer::PushRoundedClip(const Rect& rect, float cornerRadius) {
    FlushMeshBatch();
    D2D_TIME(pushRoundedClip);
    cornerRadius = ClampedCornerRadius(rect, cornerRadius);
    // Create a rounded rectangle geometry for the clip
    ComPtr<ID2D1RoundedRectangleGeometry> geometry;
    D2D1_ROUNDED_RECT roundedRect = D2D1::RoundedRect(
        D2D1::RectF(rect.x, rect.y, rect.x + rect.width, rect.y + rect.height),
        cornerRadius, cornerRadius
    );
    _d2dFactory->CreateRoundedRectangleGeometry(roundedRect, geometry.GetAddressOf());

    // Pass nullptr as the ID2D1Layer — D2D 1.1+ on a DeviceContext pools
    // layer resources internally. Allocating a fresh layer per push (the
    // old code) was the dominant cost on Windows: nested overflow:hidden +
    // group opacity means dozens of layers per frame, each one a GPU
    // off-screen surface allocation. Push a null ComPtr as a sentinel so
    // PopRoundedClip still knows there's a layer to pop.
    _d2dContext->PushLayer(
        D2D1::LayerParameters(D2D1::InfiniteRect(), geometry.Get()),
        nullptr
    );
    _layerStack.push(ComPtr<ID2D1Layer>{});
}

void D2DRenderer::PopRoundedClip() {
    FlushMeshBatch();
    if (!_layerStack.empty()) {
        _d2dContext->PopLayer();
        _layerStack.pop();
    }
}

// Transformations
//
// CONVENTION: D2D matrices are ROW-vector (point' = point * M), so "apply
// child then ancestor" composes as `child * ancestor` — the child is the
// LEFT operand, and accumulation is `_currentTransform = childMatrix *
// _currentTransform`. This is the OPPOSITE operand order from core/Metal,
// which use column-vector `Mat3` (`_currentTransform = _currentTransform *
// childMatrix`; see MetalRenderer::PushTransform and Transform2D::ToMatrix).
// Get it backwards and a nested transform (e.g. a node dragged on a zoomed
// board) renders in the wrong space while hit-testing — which rides the core
// column-vector path — stays correct, so it "half-works" and is easy to miss.
// Any new D2D code that hand-multiplies a Matrix3x2F against _currentTransform
// must keep the child on the LEFT.

void D2DRenderer::PushTransform(const Transform2D& transform, const Rect& elementRect) {
    _transformStack.push(_currentTransform);

    if (!transform.IsIdentity()) {
        // Transform pivot in WORLD coordinates. elementRect is world-space
        // (IRenderer.h), so the pivot must include elementRect.x/y — otherwise
        // scale/rotate of a positioned element pivots around the world origin
        // instead of its own centre. Matches Transform2D::ToMatrix (Types.h),
        // the Metal reference.
        float centerX = elementRect.x + elementRect.width * transform.originX;
        float centerY = elementRect.y + elementRect.height * transform.originY;
        D2D1_POINT_2F center = D2D1::Point2F(centerX, centerY);

        // Build transform matrix: translate to origin, apply transforms, translate back
        D2D1_MATRIX_3X2_F transformMatrix = D2D1::Matrix3x2F::Identity();

        // Apply scale around center
        if (transform.scaleX != 1.0f || transform.scaleY != 1.0f) {
            transformMatrix = transformMatrix * D2D1::Matrix3x2F::Scale(transform.scaleX, transform.scaleY, center);
        }

        // Apply skew around center
        if (transform.skewX != 0.0f || transform.skewY != 0.0f) {
            // Convert radians to degrees for D2D
            float skewXDeg = transform.skewX * 180.0f / 3.14159265358979f;
            float skewYDeg = transform.skewY * 180.0f / 3.14159265358979f;
            transformMatrix = transformMatrix * D2D1::Matrix3x2F::Skew(skewXDeg, skewYDeg, center);
        }

        // Apply rotation around center (D2D uses degrees)
        if (transform.rotation != 0.0f) {
            float rotationDeg = transform.rotation * 180.0f / 3.14159265358979f;
            transformMatrix = transformMatrix * D2D1::Matrix3x2F::Rotation(rotationDeg, center);
        }

        // Apply translation
        if (transform.translateX != 0.0f || transform.translateY != 0.0f) {
            transformMatrix = transformMatrix * D2D1::Matrix3x2F::Translation(transform.translateX, transform.translateY);
        }

        // Child transform is INNERMOST: a local-space point is mapped by this
        // element's transform first, then by its ancestors. D2D matrices are
        // row-vector (p' = p * M), so "apply A then B" == A * B and the child
        // must be the LEFT operand. The previous `_currentTransform *
        // transformMatrix` applied the child OUTERMOST (in screen space), so a
        // child's translate did not inherit an ancestor's scale: dragging a node
        // on a zoomed board moved it `offset` px instead of `offset * scale` px.
        // (Metal's Mat3 is column-vector, where the equivalent order is the
        // reverse — see MetalRenderer::PushTransform.)
        _currentTransform = transformMatrix * _currentTransform;
    }

    ApplyCurrentTransformToContext();
}

void D2DRenderer::PopTransform() {
    if (!_transformStack.empty()) {
        _currentTransform = _transformStack.top();
        _transformStack.pop();
        ApplyCurrentTransformToContext();
    }
}

// Opacity

void D2DRenderer::PushOpacity(float opacity) {
    _opacityStack.push(_currentOpacity);
    _currentOpacity *= std::clamp(opacity, 0.0f, 1.0f);
}

void D2DRenderer::PopOpacity() {
    if (!_opacityStack.empty()) {
        _currentOpacity = _opacityStack.top();
        _opacityStack.pop();
    }
}

float D2DRenderer::GetCurrentOpacity() const {
    return _currentOpacity;
}

bool D2DRenderer::TryApplyBackdropBlur(const Rect& elementRect, float blurRadius,
                                        bool frozen, const void* cacheKey,
                                        float effectiveOpacity,
                                        DeferredBackdrop* deferred) {
    if (!_d2dContext || !_targetBitmap || blurRadius <= 0.0f) return false;
    if (effectiveOpacity <= 0.004f) return true;  // < 1/255: nothing visible (#482)
    const bool fullOpacity = effectiveOpacity >= 0.999f;

    // 1. Project the element's logical rect through the current transform
    //    chain (caller's matrix × DPI scale) into physical back-buffer
    //    pixel coords. Only handles translation + uniform scale — rotated
    //    elements get the axis-aligned bounding box of the transformed
    //    corners, which is correct for the union but slightly oversized
    //    for the blur capture region (the extra pixels just get the same
    //    blur treatment, so no visual artifact).
    auto m = _currentTransform * D2D1::Matrix3x2F::Scale(_dpiScale, _dpiScale);
    auto xform = [&](float x, float y) {
        return D2D1::Point2F(m.m11 * x + m.m21 * y + m.dx,
                             m.m12 * x + m.m22 * y + m.dy);
    };
    D2D1_POINT_2F p0 = xform(elementRect.x,                       elementRect.y);
    D2D1_POINT_2F p1 = xform(elementRect.x + elementRect.width,   elementRect.y);
    D2D1_POINT_2F p2 = xform(elementRect.x,                       elementRect.y + elementRect.height);
    D2D1_POINT_2F p3 = xform(elementRect.x + elementRect.width,   elementRect.y + elementRect.height);

    float minX = std::min({p0.x, p1.x, p2.x, p3.x});
    float minY = std::min({p0.y, p1.y, p2.y, p3.y});
    float maxX = std::max({p0.x, p1.x, p2.x, p3.x});
    float maxY = std::max({p0.y, p1.y, p2.y, p3.y});

    D2D1_SIZE_U bbSize = _targetBitmap->GetPixelSize();
    int ix = std::max(0, static_cast<int>(std::floor(minX)));
    int iy = std::max(0, static_cast<int>(std::floor(minY)));
    int ex = std::min<int>(bbSize.width,  static_cast<int>(std::ceil(maxX)));
    int ey = std::min<int>(bbSize.height, static_cast<int>(std::ceil(maxY)));
    int regionW = ex - ix;
    int regionH = ey - iy;
    if (regionW < 1 || regionH < 1) return false;

    // Save the transform / AA state used for the final blit-back below
    // — also used by the cache-hit fast path so both branches restore
    // identically.
    auto rawBlit = [&](auto&& draw) {
        D2D1_MATRIX_3X2_F savedTransform;
        _d2dContext->GetTransform(&savedTransform);
        D2D1_ANTIALIAS_MODE savedAA = _d2dContext->GetAntialiasMode();
        _d2dContext->SetTransform(D2D1::Matrix3x2F::Identity());
        _d2dContext->SetAntialiasMode(D2D1_ANTIALIAS_MODE_ALIASED);
        draw();
        _d2dContext->SetAntialiasMode(savedAA);
        _d2dContext->SetTransform(savedTransform);
    };
    auto blitBack = [&](ID2D1Image* image) {
        rawBlit([&] {
            D2D1_POINT_2F drawPt = { static_cast<float>(ix), static_cast<float>(iy) };
            _d2dContext->DrawImage(image, &drawPt);
        });
    };
    // Cache-hit variant for effectiveOpacity < 1 — DrawBitmap carries the
    // opacity multiplier directly (#482).
    auto blitBackModulated = [&](ID2D1Bitmap1* bitmap) {
        rawBlit([&] {
            D2D1_RECT_F dest = D2D1::RectF(static_cast<float>(ix), static_cast<float>(iy),
                                           static_cast<float>(ex), static_cast<float>(ey));
            D2D1_RECT_F src = D2D1::RectF(0.0f, 0.0f,
                                          static_cast<float>(regionW),
                                          static_cast<float>(regionH));
            _d2dContext->DrawBitmap(bitmap, &dest, effectiveOpacity,
                                    D2D1_INTERPOLATION_MODE_NEAREST_NEIGHBOR, &src);
        });
    };
    // `image` at effectiveOpacity: a ColorMatrix scaling all four
    // (premultiplied) channels, the same as compositing it at that opacity.
    // Null when the effect cannot be made.
    auto faded = [&](ID2D1Image* image) {
        ComPtr<ID2D1Image> out;
        ComPtr<ID2D1Effect> fade;
        if (FAILED(_d2dContext->CreateEffect(CLSID_D2D1ColorMatrix, fade.GetAddressOf()))) return out;
        fade->SetInput(0, image);
        const float a = effectiveOpacity;
        D2D1_MATRIX_5X4_F cm = {
            a, 0, 0, 0,
            0, a, 0, 0,
            0, 0, a, 0,
            0, 0, 0, a,
            0, 0, 0, 0,
        };
        fade->SetValue(D2D1_COLORMATRIX_PROP_COLOR_MATRIX, cm);
        fade->SetValue(D2D1_COLORMATRIX_PROP_ALPHA_MODE,
                       D2D1_COLORMATRIX_ALPHA_MODE_PREMULTIPLIED);
        fade->GetOutput(out.GetAddressOf());
        return out;
    };
    // Hands the backdrop to the caller instead of drawing it. Can't modulate:
    // nothing, since a full-strength backdrop would be the #482 ghost.
    auto handBack = [&](ID2D1Image* image) {
        deferred->image = fullOpacity ? ComPtr<ID2D1Image>(image) : faded(image);
        deferred->at = { static_cast<float>(ix), static_cast<float>(iy) };
        return true;
    };

    // Cache lookup fast path: a hit skips both the capture and the
    // Gaussian effect entirely — we DrawImage the cached blurred
    // bitmap at the element's current pixel position. Mirrors
    // `MetalRenderer.mm:5706` exactly: match on dimensions only, NOT
    // position — a frozen element that animates position keeps reusing
    // the first-frame backdrop drawn at wherever the element now sits
    // (that's what "freeze" means: snapshot the backdrop, not pin to a
    // screen position). A resize invalidates the entry on the next call.
    if (frozen && cacheKey) {
        auto it = _frozenBackdropCache.find(cacheKey);
        if (it != _frozenBackdropCache.end()
            && it->second.bitmap
            && it->second.width == regionW
            && it->second.height == regionH) {
            if (deferred) return handBack(it->second.bitmap.Get());
            if (fullOpacity) {
                blitBack(it->second.bitmap.Get());
            } else {
                blitBackModulated(it->second.bitmap.Get());
            }
            return true;
        }
    }

    // 2. Allocate offscreen bitmap (matches back-buffer pixel format).
    //    CopyFromBitmap requires the dest to be either CPU-readable
    //    (CANNOT_DRAW) or a TARGET bitmap. We need to use it as an
    //    Effect input later, which works on TARGET bitmaps.
    D2D1_BITMAP_PROPERTIES1 props = {};
    props.pixelFormat = _targetBitmap->GetPixelFormat();
    props.dpiX = 96.0f;
    props.dpiY = 96.0f;
    props.bitmapOptions = D2D1_BITMAP_OPTIONS_TARGET;

    ComPtr<ID2D1Bitmap1> captured;
    D2D1_SIZE_U sz = { static_cast<UINT>(regionW), static_cast<UINT>(regionH) };
    if (FAILED(_d2dContext->CreateBitmap(sz, nullptr, 0, props, captured.GetAddressOf()))) {
        return false;
    }

    // 3. Flush so the back buffer reflects everything drawn before this
    //    element; CopyFromBitmap then snapshots the under-element pixels.
    _d2dContext->Flush();

    D2D1_POINT_2U destPoint = { 0, 0 };
    D2D1_RECT_U srcRect = { static_cast<UINT>(ix), static_cast<UINT>(iy),
                            static_cast<UINT>(ex), static_cast<UINT>(ey) };
    if (FAILED(captured->CopyFromBitmap(&destPoint, _targetBitmap.Get(), &srcRect))) {
        return false;
    }

    // 4. Gaussian blur effect. StandardDeviation is in DIPs; D2D's
    //    convention matches Mac's `radius / 3` (≈ 3σ covers the kernel).
    ComPtr<ID2D1Effect> blur;
    if (FAILED(_d2dContext->CreateEffect(CLSID_D2D1GaussianBlur, blur.GetAddressOf()))) {
        return false;
    }
    blur->SetInput(0, captured.Get());
    blur->SetValue(D2D1_GAUSSIANBLUR_PROP_STANDARD_DEVIATION, blurRadius / 3.0f);
    // SOFT quality covers up to ~250px radius without artifacts; we cap
    // sigma well below that.
    blur->SetValue(D2D1_GAUSSIANBLUR_PROP_OPTIMIZATION, D2D1_GAUSSIANBLUR_OPTIMIZATION_QUALITY);

    // 5. Draw the blurred image back at the captured position via the
    //    shared blitBack helper. ID2D1Effect isn't an ID2D1Image, so
    //    bridge through ID2D1Effect::GetOutput. At effectiveOpacity < 1,
    //    chain a ColorMatrix that scales all four (premultiplied)
    //    channels by the opacity — equivalent to compositing the blur
    //    at that opacity, which is what Metal gets by drawing the
    //    backdrop inside the compositing layer (#482).
    ComPtr<ID2D1Image> blurred;
    blur->GetOutput(blurred.GetAddressOf());
    if (deferred) return handBack(blurred.Get());
    ComPtr<ID2D1Image> blurOutput = fullOpacity ? blurred : faded(blurred.Get());
    // Can't modulate: drawing full-strength would resurrect the #482 ghost
    // mid-fade, so draw nothing (blur appears at α=1).
    if (!blurOutput) return true;
    blitBack(blurOutput.Get());

    // 6. Cache the blurred output if requested. Read it back from the
    //    region we just drew into so subsequent frames can DrawImage it
    //    straight in without re-running the Gaussian. We have to Flush
    //    so the DrawImage hits the target before CopyFromBitmap reads.
    //
    //    Caching the post-blur bitmap (rather than the pre-blur capture)
    //    matches Mac's `_frozenBackdropCache` semantics — a hit skips
    //    the Gaussian entirely, not just the capture.
    //
    //    Only populate at full opacity: at α < 1 the target region holds
    //    sharp-background × (1-α) + blur × α, and freezing that mix would
    //    replay it at full strength forever. A frozen element fading IN
    //    re-blurs per frame until it first reaches α = 1, then caches.
    if (frozen && cacheKey && fullOpacity) {
        _d2dContext->Flush();
        ComPtr<ID2D1Bitmap1> cached;
        if (SUCCEEDED(_d2dContext->CreateBitmap(sz, nullptr, 0, props, cached.GetAddressOf()))
            && SUCCEEDED(cached->CopyFromBitmap(&destPoint, _targetBitmap.Get(), &srcRect))) {
            FrozenBackdrop entry;
            entry.bitmap = cached;
            entry.width = regionW;
            entry.height = regionH;
            _frozenBackdropCache[cacheKey] = std::move(entry);
        }
        // CopyFromBitmap failure leaves the old entry (if any) untouched —
        // next frame we'll try again. Cache miss falls through to the slow
        // path, so this is just a perf hit, not a correctness issue.
    }

    return true;
}

void D2DRenderer::InvalidateFrozenBackdrop(const void* cacheKey) {
    if (!cacheKey) return;
    _frozenBackdropCache.erase(cacheKey);
}

void D2DRenderer::PushCompositingLayer(const CompositingLayerSpec& spec) {
    const float opacity = spec.opacity;
    const float backdropBlurRadius = spec.backdropBlurRadius;
    const Rect& elementRect = spec.elementRect;
    const bool backdropBlurFrozen = spec.backdropBlurFrozen;
    const void* cacheKey = spec.cacheKey;

    FlushMeshBatch();
    D2D_TIME(pushLayer);

    // Backdrop blur: capture what is behind the element and blur it, BEFORE
    // the PushLayer below (the capture reads the parent target). Frozen +
    // cacheKey reuse the blurred output, as Metal's _frozenBackdropCache.
    // Corner radii are not honoured: the blur covers the axis-aligned rect
    // and the rounded bg on top masks the corners.
    //
    // Where it is drawn follows Metal, which draws the backdrop inside the
    // compositing layer and composites the whole layer once (#482):
    // - a faded layer (opacity < 1): inside the layer, first, at the
    //   PushOpacity chain alone; the layer applies the element's opacity.
    //   Drawn on the parent at alpha instead, the board showed through the
    //   layer's translucent content a second time, so a fading frost mixed
    //   sharp and blurred board by more than the fade (action-bar-look).
    // - an opaque or blended layer: on the parent, at the element's opacity
    //   times the chain; the same pixels, and a blend's own backdrop capture
    //   wants the blur in it. Ancestor layers already nest around this draw.
    const float layerOpacity = std::clamp(opacity, 0.0f, 1.0f);
    DeferredBackdrop backdropInLayer;
    if (backdropBlurRadius > 0.0f) {
        if (spec.blendMode == 0 && layerOpacity < 0.999f) {
            if (layerOpacity > 0.004f) {
                TryApplyBackdropBlur(elementRect, backdropBlurRadius,
                                      backdropBlurFrozen, cacheKey, _currentOpacity, &backdropInLayer);
            }
        } else {
            TryApplyBackdropBlur(elementRect, backdropBlurRadius,
                                  backdropBlurFrozen, cacheKey, layerOpacity * _currentOpacity);
        }
    }

    // Use D2D's PushLayer with opacity — it allocates an offscreen surface,
    // accumulates all child draws there, and applies the group opacity at
    // PopLayer time. This matches Mac's MSAA-pass + post-composite blit:
    // overlapping children get a single opacity application instead of one
    // per draw call, so a 50% group of two overlapping red rects produces
    // (127, 0, 0) everywhere inside instead of (127, 0, 0) outside the
    // overlap and (191, 0, 0) inside it.
    //
    // We deliberately do NOT also bake opacity into `_currentOpacity` — the
    // layer's `opacity` field handles the group-level multiply at composite,
    // and per-draw opacity (from `PushOpacity`) still composes via the
    // nested layer's effective alpha. Foreground blur / corner-radius /
    // cache-key are not honoured yet (D2D effects pipeline work).
    // Pass nullptr as the ID2D1Layer — same DeviceContext pool optimisation
    // as PushRoundedClip. Without this, every group-opacity (any
    // PushCompositingLayer call site) was allocating a fresh off-screen GPU
    // surface per frame.
    // Layer mask (#638): D2D masks a layer natively through `opacityBrush` -
    // the brush's ALPHA scales the layer as it composites, which is exactly
    // what a mask is. The coverage texture is premultiplied (rgb = a =
    // coverage, see docs/archive/design/ui-layer-masks-design.md), so its alpha IS the
    // coverage and no luminance-to-alpha conversion is needed.
    //
    // The brush is built per push rather than cached: the mask texture is
    // rebuilt by the caller whenever the mask morphs or the zoom changes the
    // device scale, so a cache keyed on the bitmap pointer would miss on every
    // animating frame anyway. The brush maps the bitmap across the layer's
    // SCREEN BOUNDS, matching the Metal contract.
    ComPtr<ID2D1BitmapBrush1> maskBrush;
    if (spec.maskTexture && _d2dContext) {
        ID2D1Bitmap* maskBitmap = static_cast<ID2D1Bitmap*>(spec.maskTexture);
        D2D1_SIZE_F maskSize = maskBitmap->GetSize();
        if (maskSize.width > 0 && maskSize.height > 0) {
            D2D1_BITMAP_BRUSH_PROPERTIES1 brushProps = D2D1::BitmapBrushProperties1(
                D2D1_EXTEND_MODE_CLAMP, D2D1_EXTEND_MODE_CLAMP,
                D2D1_INTERPOLATION_MODE_LINEAR);
            // Map the bitmap across `bounds` exactly - the same contract the
            // Metal path honours (IRenderer::CompositingLayerSpec::maskTexture).
            // GetSize() is DIPs, which is the space `bounds` is in.
            D2D1_BRUSH_PROPERTIES base = D2D1::BrushProperties(
                1.0f,
                D2D1::Matrix3x2F::Scale(spec.bounds.width / maskSize.width,
                                        spec.bounds.height / maskSize.height) *
                D2D1::Matrix3x2F::Translation(spec.bounds.x, spec.bounds.y));
            // ID2D1DeviceContext::CreateBitmapBrush takes the two property
            // blocks BY POINTER.
            HRESULT hr = _d2dContext->CreateBitmapBrush(maskBitmap, &brushProps, &base, &maskBrush);
            if (FAILED(hr)) {
                // A null brush degrades to "no mask", which on screen looks
                // like the feature doing nothing rather than failing - say so
                // once so a masked layer that paints unmasked is diagnosable
                // (the likely cause is a source bitmap the device context will
                // not brush from; see #641).
                static bool warned = false;
                if (!warned) {
                    warned = true;
                    fprintf(stderr, "[D2DRenderer] layer mask: CreateBitmapBrush failed (HRESULT 0x%08lX); masked layers will paint UNMASKED\n",
                            static_cast<unsigned long>(hr));
                }
                maskBrush.Reset();
            }
        }
    }

    // Blend mode (#642). A blended layer cannot go through PushLayer: the
    // blend needs the layer's own pixels in ISOLATION, and PushLayer only ever
    // hands back the layer already composited onto what it sat on. So the
    // content is drawn into its own target instead, and the composite at pop
    // is TryComputeBlendTextures(backdrop, content) - the SAME compute
    // `BlendTextures` runs, so this backend gets no second implementation of
    // the blend maths. BeginBlendLayer leaves nothing pushed when it declines,
    // so a layer it cannot blend just takes the ordinary path below.
    BlendLayerState blendState;
    if (spec.blendMode != 0 && BeginBlendLayer(spec, blendState, maskBrush.Get())) {
        _blendLayers.push_back(std::move(blendState));
        _compositingFallback.push(false);
        return;
    }
    _blendLayers.push_back(BlendLayerState{});

    D2D1_LAYER_PARAMETERS params = D2D1::LayerParameters(
        D2D1::InfiniteRect(),
        nullptr,
        D2D1_ANTIALIAS_MODE_PER_PRIMITIVE,
        D2D1::Matrix3x2F::Identity(),
        std::clamp(opacity, 0.0f, 1.0f),
        maskBrush.Get(),
        D2D1_LAYER_OPTIONS_NONE);
    _d2dContext->PushLayer(params, nullptr);
    _layerStack.push(ComPtr<ID2D1Layer>{});
    _compositingFallback.push(false);
    if (backdropInLayer.image) {
        D2D1_MATRIX_3X2_F savedTransform;
        _d2dContext->GetTransform(&savedTransform);
        D2D1_ANTIALIAS_MODE savedAA = _d2dContext->GetAntialiasMode();
        _d2dContext->SetTransform(D2D1::Matrix3x2F::Identity());
        _d2dContext->SetAntialiasMode(D2D1_ANTIALIAS_MODE_ALIASED);
        _d2dContext->DrawImage(backdropInLayer.image.Get(), &backdropInLayer.at);
        _d2dContext->SetAntialiasMode(savedAA);
        _d2dContext->SetTransform(savedTransform);
    }
    // The group opacity and the mask are applied as the layer composites back,
    // so only those make the children draw into an intermediate surface; an
    // opaque, unmasked layer has nothing to composite at PopLayer.
    _layerComposites.push(params.opacity < 1.0f || maskBrush.Get() != nullptr);
}

/**
 * The parent target's pixels under a physical-pixel region, as a fresh
 * compute-capable bitmap (#642).
 *
 * Two hops, and the first one is not optional. The back buffer is created
 * `TARGET | CANNOT_DRAW` (the swap-chain surface always is), so it can be
 * COPIED from but never used as a DrawBitmap SOURCE - a one-hop
 * SetTarget + DrawBitmap silently draws nothing and the region comes back
 * transparent. So: CopyFromBitmap into a format-matching staging bitmap, which
 * IS drawable, then draw that into an AllocComputeBitmap. The second hop is
 * what the blend kernel actually needs, since it binds its inputs as SRVs and
 * a D2D-allocated BGRA bitmap carries no SHADER_RESOURCE bind flag; D2D does
 * the BGRA -> RGBA channel conversion on the way, so no CPU round trip in
 * either direction.
 *
 * Caller must have flushed; the source must not be the current target.
 */
ComPtr<ID2D1Bitmap1> D2DRenderer::CaptureTargetRegion(ID2D1Bitmap1* source, int ix, int iy,
                                                       int rw, int rh) {
    ComPtr<ID2D1Bitmap1> out;
    if (!source || !_d2dContext || rw <= 0 || rh <= 0) return out;

    // Hop 1: copy the region out of the (possibly CANNOT_DRAW) source.
    D2D1_BITMAP_PROPERTIES1 stagingProps = {};
    stagingProps.pixelFormat = source->GetPixelFormat();
    stagingProps.dpiX = 96.0f;
    stagingProps.dpiY = 96.0f;
    stagingProps.bitmapOptions = D2D1_BITMAP_OPTIONS_TARGET;
    ComPtr<ID2D1Bitmap1> staging;
    const D2D1_SIZE_U size = { static_cast<UINT>(rw), static_cast<UINT>(rh) };
    if (FAILED(_d2dContext->CreateBitmap(size, nullptr, 0, stagingProps, staging.GetAddressOf()))
        || !staging) {
        return out;
    }
    const D2D1_POINT_2U destPoint = { 0, 0 };
    const D2D1_RECT_U srcRect = { static_cast<UINT>(ix), static_cast<UINT>(iy),
                                  static_cast<UINT>(ix + rw), static_cast<UINT>(iy + rh) };
    if (FAILED(staging->CopyFromBitmap(&destPoint, source, &srcRect))) return out;

    // Hop 2: into a compute-capable RGBA8 bitmap the blend kernel can read.
    ID2D1Bitmap1* raw = AllocComputeBitmap(rw, rh);
    if (!raw) return out;
    out.Attach(raw);

    ComPtr<ID2D1Image> savedTarget;
    _d2dContext->GetTarget(savedTarget.GetAddressOf());
    D2D1_MATRIX_3X2_F savedXf;
    _d2dContext->GetTransform(&savedXf);
    const D2D1_ANTIALIAS_MODE savedAA = _d2dContext->GetAntialiasMode();

    _d2dContext->SetTarget(out.Get());
    _d2dContext->SetTransform(D2D1::Matrix3x2F::Identity());
    _d2dContext->SetAntialiasMode(D2D1_ANTIALIAS_MODE_ALIASED);
    const D2D1_RECT_F dest = D2D1::RectF(0.0f, 0.0f, static_cast<float>(rw), static_cast<float>(rh));
    // COPY, not source-over: the region is taken verbatim, including alpha.
    _d2dContext->SetPrimitiveBlend(D2D1_PRIMITIVE_BLEND_COPY);
    _d2dContext->DrawBitmap(staging.Get(), &dest, 1.0f,
                            D2D1_BITMAP_INTERPOLATION_MODE_NEAREST_NEIGHBOR, nullptr);
    _d2dContext->SetPrimitiveBlend(D2D1_PRIMITIVE_BLEND_SOURCE_OVER);

    _d2dContext->SetAntialiasMode(savedAA);
    _d2dContext->SetTransform(savedXf);
    _d2dContext->SetTarget(savedTarget.Get());
    _d2dContext->Flush();
    return out;
}

bool D2DRenderer::BeginBlendLayer(const CompositingLayerSpec& spec, BlendLayerState& out,
                                  ID2D1BitmapBrush1* maskBrush) {
    // Only inside a frame: everything below reads and re-targets the surface
    // the element tree is being drawn into.
    if (!_d2dContext || !_inFrame) return false;

    // The parent target - the back buffer, or an enclosing blended layer's
    // content bitmap. Reading the CURRENT target rather than `_targetBitmap`
    // is what makes a blended layer inside another blended layer see the right
    // backdrop, and its pixel size is the right clamp for the region too.
    ComPtr<ID2D1Image> targetImage;
    _d2dContext->GetTarget(targetImage.GetAddressOf());
    ComPtr<ID2D1Bitmap1> parent;
    if (!targetImage || FAILED(targetImage.As(&parent)) || !parent) return false;

    // Project the layer's bounds into the parent target's PIXELS, the way the
    // backdrop-blur capture does: the draw transform chain is
    // `_currentTransform * Scale(_dpiScale)`, so a rotated layer contributes
    // the axis-aligned box of its transformed corners.
    const auto m = _currentTransform * D2D1::Matrix3x2F::Scale(_dpiScale, _dpiScale);
    auto xform = [&](float x, float y) {
        return D2D1::Point2F(m.m11 * x + m.m21 * y + m.dx,
                             m.m12 * x + m.m22 * y + m.dy);
    };
    const Rect& b = spec.bounds;
    const D2D1_POINT_2F p0 = xform(b.x, b.y);
    const D2D1_POINT_2F p1 = xform(b.x + b.width, b.y);
    const D2D1_POINT_2F p2 = xform(b.x, b.y + b.height);
    const D2D1_POINT_2F p3 = xform(b.x + b.width, b.y + b.height);
    const D2D1_SIZE_U parentSize = parent->GetPixelSize();
    const int ix = std::max(0, static_cast<int>(std::floor(std::min({p0.x, p1.x, p2.x, p3.x}))));
    const int iy = std::max(0, static_cast<int>(std::floor(std::min({p0.y, p1.y, p2.y, p3.y}))));
    const int ex = std::min<int>(parentSize.width, static_cast<int>(std::ceil(std::max({p0.x, p1.x, p2.x, p3.x}))));
    const int ey = std::min<int>(parentSize.height, static_cast<int>(std::ceil(std::max({p0.y, p1.y, p2.y, p3.y}))));
    const int rw = ex - ix;
    const int rh = ey - iy;
    if (rw < 1 || rh < 1) return false;

    // Everything drawn so far has to be in the parent bitmap before it is read.
    FlushMeshBatch();
    _d2dContext->Flush();

    ComPtr<ID2D1Bitmap1> backdrop = CaptureTargetRegion(parent.Get(), ix, iy, rw, rh);
    if (!backdrop) return false;
    ID2D1Bitmap1* rawContent = AllocComputeBitmap(rw, rh);
    if (!rawContent) return false;
    ComPtr<ID2D1Bitmap1> content;
    content.Attach(rawContent);

    out.active = true;
    out.backdrop = backdrop;
    out.content = content;
    out.savedTarget = targetImage;
    out.savedTransform = _currentTransform;
    out.savedOpacity = _currentOpacity;
    out.blendMode = spec.blendMode;
    // The group opacity rides the BLEND, not the draw: a translucent multiply
    // has to fade toward the backdrop, not toward nothing. So the content is
    // drawn at full strength and the opacity goes to the kernel at pop.
    out.opacity = std::clamp(spec.opacity, 0.0f, 1.0f) * _currentOpacity;
    out.ix = ix; out.iy = iy; out.rw = rw; out.rh = rh;

    _d2dContext->SetTarget(content.Get());
    _d2dContext->Clear(D2D1::ColorF(0, 0, 0, 0));
    _currentOpacity = 1.0f;
    // Offset the child draws into the region's space. The chain is
    // `_currentTransform * Scale(_dpiScale)` and the shift is a whole number of
    // PIXELS, so in the logical space `_currentTransform` ends in it is
    // (ix, iy) / _dpiScale - which is the DIP-vs-physical conversion this
    // needed. Post-multiplying is what puts the shift outside the element's
    // own transform, where a screen-space offset belongs.
    const float sx = _dpiScale != 0.0f ? _dpiScale : 1.0f;
    _currentTransform = _currentTransform *
        D2D1::Matrix3x2F::Translation(-static_cast<float>(ix) / sx, -static_cast<float>(iy) / sx);

    // A mask rides INSIDE the content target, so a layer can carry both (#638
    // + #642). The brush maps the coverage through the context transform, so
    // it has to see the offset one.
    if (maskBrush) {
        _d2dContext->SetTransform(_currentTransform * D2D1::Matrix3x2F::Scale(_dpiScale, _dpiScale));
        D2D1_LAYER_PARAMETERS params = D2D1::LayerParameters(
            D2D1::InfiniteRect(), nullptr, D2D1_ANTIALIAS_MODE_PER_PRIMITIVE,
            D2D1::Matrix3x2F::Identity(), 1.0f, maskBrush, D2D1_LAYER_OPTIONS_NONE);
        _d2dContext->PushLayer(params, nullptr);
        out.pushedMaskLayer = true;
    }
    return true;
}

void D2DRenderer::EndBlendLayer(BlendLayerState& state) {
    FlushMeshBatch();
    if (state.pushedMaskLayer) _d2dContext->PopLayer();
    _d2dContext->Flush();
    _d2dContext->SetTarget(state.savedTarget.Get());
    _currentTransform = state.savedTransform;
    _currentOpacity = state.savedOpacity;

    // The blend the Blend node runs, on the layer instead of two node inputs.
    ID2D1Bitmap1* rawResult = AllocComputeBitmap(state.rw, state.rh);
    ComPtr<ID2D1Bitmap1> result;
    if (rawResult) result.Attach(rawResult);
    const bool blended = result && TryComputeBlendTextures(result.Get(), state.backdrop.Get(),
                                                           state.content.Get(), state.blendMode,
                                                           state.opacity, state.rw, state.rh);

    D2D1_MATRIX_3X2_F savedXf;
    _d2dContext->GetTransform(&savedXf);
    const D2D1_ANTIALIAS_MODE savedAA = _d2dContext->GetAntialiasMode();
    _d2dContext->SetTransform(D2D1::Matrix3x2F::Identity());
    _d2dContext->SetAntialiasMode(D2D1_ANTIALIAS_MODE_ALIASED);
    const D2D1_RECT_F dest = D2D1::RectF(static_cast<float>(state.ix), static_cast<float>(state.iy),
                                         static_cast<float>(state.ix + state.rw),
                                         static_cast<float>(state.iy + state.rh));
    const D2D1_RECT_F src = D2D1::RectF(0.0f, 0.0f,
                                        static_cast<float>(state.rw), static_cast<float>(state.rh));
    if (blended) {
        // The result already CONTAINS the backdrop, so it replaces the region.
        // Source-over would add the backdrop a second time wherever it is not
        // fully opaque.
        _d2dContext->SetPrimitiveBlend(D2D1_PRIMITIVE_BLEND_COPY);
        _d2dContext->DrawBitmap(result.Get(), &dest, 1.0f,
                                D2D1_BITMAP_INTERPOLATION_MODE_NEAREST_NEIGHBOR, &src);
        _d2dContext->SetPrimitiveBlend(D2D1_PRIMITIVE_BLEND_SOURCE_OVER);
    } else {
        // No blend available (compute declined): put the content back the
        // ordinary way rather than dropping the element entirely. The backdrop
        // is still underneath, untouched.
        _d2dContext->DrawBitmap(state.content.Get(), &dest, state.opacity,
                                D2D1_BITMAP_INTERPOLATION_MODE_NEAREST_NEIGHBOR, &src);
    }
    CountTexturedQuad();   // the layer's composite, either way
    _d2dContext->SetAntialiasMode(savedAA);
    _d2dContext->SetTransform(savedXf);
}

void D2DRenderer::PopCompositingLayer() {
    FlushMeshBatch();
    D2D_TIME(popLayer);
    if (_compositingFallback.empty()) return;
    // Blend mode (#642): an active entry means this layer's content went to its
    // own target instead of a PushLayer, so the composite happens here.
    if (!_blendLayers.empty()) {
        BlendLayerState blendState = std::move(_blendLayers.back());
        _blendLayers.pop_back();
        if (blendState.active) {
            _compositingFallback.pop();
            EndBlendLayer(blendState);
            return;
        }
    }
    const bool wasFallback = _compositingFallback.top();
    _compositingFallback.pop();
    if (wasFallback) {
        if (!_opacityStack.empty()) {
            _currentOpacity = _opacityStack.top();
            _opacityStack.pop();
        }
        return;
    }
    if (!_layerStack.empty()) {
        _d2dContext->PopLayer();
        _layerStack.pop();
    }
    // PopLayer composites the layer's surface back at the group opacity,
    // through its mask (why overlapping children get ONE opacity application,
    // compositing.test.tsx "group opacity"): a textured draw, the
    // DrawTexturedQuad MetalRenderer composites a layer with.
    if (!_layerComposites.empty()) {
        if (_layerComposites.top()) CountTexturedQuad();
        _layerComposites.pop();
    }
}

// Shadows and Effects

void D2DRenderer::FillRoundedRectShadow(const Rect& rect, float radius, const BoxShadow& shadow) {
    FlushMeshBatch();
    radius = ClampedCornerRadius(rect, radius);
    if (shadow.inset) {
        // Inset shadow: the visible region is (element interior) \ (shadow shape),
        // where shadow shape = element rect offset by (offsetX, offsetY) and shrunk
        // by spread. Blur softens the inner edge by fading the shadow inward across
        // `blurRadius` px. We approximate the blur by stacking source-over rings
        // whose inner contour erodes the shadow shape progressively inward; the
        // outer contour stays at the element bounds. Each ring is built as a
        // GeometryGroup with ALTERNATE fill so the inner contour punches a hole.
        D2D1_RECT_F elemRect = D2D1::RectF(rect.x, rect.y, rect.x + rect.width, rect.y + rect.height);
        D2D1_ROUNDED_RECT elemRR = D2D1::RoundedRect(elemRect, radius, radius);
        Microsoft::WRL::ComPtr<ID2D1RoundedRectangleGeometry> outerGeom;
        _d2dFactory->CreateRoundedRectangleGeometry(elemRR, &outerGeom);
        if (!outerGeom) return;

        Rect shadowRect(
            rect.x + shadow.offsetX + shadow.spreadRadius,
            rect.y + shadow.offsetY + shadow.spreadRadius,
            rect.width - shadow.spreadRadius * 2,
            rect.height - shadow.spreadRadius * 2
        );
        float shadowRadius = std::max(0.0f, radius - shadow.spreadRadius);

        // Clip to element bounds so a shadow shape that pokes outside (e.g. a large
        // positive offset) doesn't bleed outside the element.
        _d2dContext->PushLayer(D2D1::LayerParameters(D2D1::InfiniteRect(), outerGeom.Get()), nullptr);

        float blurSteps = std::max(shadow.blurRadius, 1.0f);
        for (float i = 0; i <= blurSteps; i += 2.0f) {
            float shrink = i;
            float alpha = shadow.color.a * (1.0f - i / (blurSteps + 1.0f)) * 0.3f * _currentOpacity;
            _brush->SetColor(D2D1::ColorF(shadow.color.r, shadow.color.g, shadow.color.b, alpha));

            float innerW = shadowRect.width - shrink * 2;
            float innerH = shadowRect.height - shrink * 2;
            if (innerW <= 0.0f || innerH <= 0.0f) {
                // Eroded shadow shape vanished — the ring is the full element.
                _d2dContext->FillRoundedRectangle(elemRR, _brush.Get());
                continue;
            }

            D2D1_RECT_F innerR = D2D1::RectF(
                shadowRect.x + shrink,
                shadowRect.y + shrink,
                shadowRect.x + shadowRect.width - shrink,
                shadowRect.y + shadowRect.height - shrink
            );
            float innerRadius = std::max(0.0f, shadowRadius - shrink);
            D2D1_ROUNDED_RECT innerRR = D2D1::RoundedRect(innerR, innerRadius, innerRadius);
            Microsoft::WRL::ComPtr<ID2D1RoundedRectangleGeometry> innerGeom;
            _d2dFactory->CreateRoundedRectangleGeometry(innerRR, &innerGeom);
            if (!innerGeom) continue;

            ID2D1Geometry* geoms[2] = { outerGeom.Get(), innerGeom.Get() };
            Microsoft::WRL::ComPtr<ID2D1GeometryGroup> ring;
            _d2dFactory->CreateGeometryGroup(D2D1_FILL_MODE_ALTERNATE, geoms, 2, &ring);
            if (!ring) continue;

            _d2dContext->FillGeometry(ring.Get(), _brush.Get());
        }

        _d2dContext->PopLayer();
        return;
    }

    // Simple shadow approximation: draw offset, blurred rounded rect
    // For proper blur, would need ID2D1Effect with gaussian blur
    Rect shadowRect(
        rect.x + shadow.offsetX - shadow.spreadRadius,
        rect.y + shadow.offsetY - shadow.spreadRadius,
        rect.width + shadow.spreadRadius * 2,
        rect.height + shadow.spreadRadius * 2
    );

    // Draw multiple layers with decreasing opacity for blur effect
    float blurSteps = std::min(shadow.blurRadius, 10.0f);
    for (float i = blurSteps; i >= 0; i -= 2.0f) {
        float expand = i;
        float alpha = shadow.color.a * (1.0f - i / (blurSteps + 1.0f)) * 0.3f * _currentOpacity;
        Rect expandedRect(
            shadowRect.x - expand,
            shadowRect.y - expand,
            shadowRect.width + expand * 2,
            shadowRect.height + expand * 2
        );
        _brush->SetColor(D2D1::ColorF(shadow.color.r, shadow.color.g, shadow.color.b, alpha));
        D2D1_RECT_F r = D2D1::RectF(expandedRect.x, expandedRect.y,
                                     expandedRect.x + expandedRect.width,
                                     expandedRect.y + expandedRect.height);
        D2D1_ROUNDED_RECT rr = D2D1::RoundedRect(r, radius + expand, radius + expand);
        _d2dContext->FillRoundedRectangle(rr, _brush.Get());
    }
}

void D2DRenderer::FillRoundedRectGlow(const Rect& rect, float radius, const Glow& glow) {
    FlushMeshBatch();
    // Clamp against the ELEMENT rect; the +expand below then keeps circular
    // caps on the expanded ring exactly (r+e vs a rect grown by 2e).
    radius = ClampedCornerRadius(rect, radius);
    if (glow.radius <= 0.0f || glow.color.a * _currentOpacity <= 0.0f) return;
    // The distance field, as Metal draws it (#601).
    if (DrawGlowSDF(rect, radius, glow)) return;
    // No D3D11 path: expanding layers, dimmer and shorter than the field.
    float glowSteps = std::min(glow.radius, 10.0f);
    for (float i = glowSteps; i >= 0; i -= 2.0f) {
        float expand = i;
        float alpha = glow.color.a * (1.0f - i / (glowSteps + 1.0f)) * 0.2f * _currentOpacity;
        Rect expandedRect(
            rect.x - expand,
            rect.y - expand,
            rect.width + expand * 2,
            rect.height + expand * 2
        );
        _brush->SetColor(D2D1::ColorF(glow.color.r, glow.color.g, glow.color.b, alpha));
        D2D1_RECT_F r = D2D1::RectF(expandedRect.x, expandedRect.y,
                                     expandedRect.x + expandedRect.width,
                                     expandedRect.y + expandedRect.height);
        D2D1_ROUNDED_RECT rr = D2D1::RoundedRect(r, radius + expand, radius + expand);
        _d2dContext->FillRoundedRectangle(rr, _brush.Get());
    }
}

// Gradients

void D2DRenderer::FillRoundedRectLinearGradient(const Rect& rect, float radius, const LinearGradient& gradient) {
    FillRoundedRectLinearGradient(rect, CornerRadii(radius), gradient);
}

void D2DRenderer::FillRoundedRectLinearGradient(const Rect& rect, const CornerRadii& radii, const LinearGradient& gradient) {
    FlushMeshBatch();
    D2D_TIME(fillGradient);
    if (gradient.stopCount < 2) return;
    RecordDebugDraw(rect, BatchType::Gradient);

    // Create gradient brush
    const float pi = 3.14159265358979f;
    float angleRad = gradient.angle * pi / 180.0f;

    // Calculate gradient start and end points
    float centerX = rect.x + rect.width / 2;
    float centerY = rect.y + rect.height / 2;
    // Gradient-line endpoints, matching the Mac twin exactly. MetalRenderer's
    // gradientFragmentShader works in NORMALIZED rect space:
    //     dir = (cos a, sin a);  t = dot(uv - 0.5, dir) + 0.5
    // with uv spanning 0..1 across the rect, so t hits 0 and 1 exactly at the
    // rect bounds for an axis-aligned angle. Scaling the half-extent PER AXIS
    // reproduces that in D2D's user space.
    //
    // This was the half-DIAGONAL on both axes, which stretched the gradient
    // line past the box on every non-square rect: a vertical fade on a 100x140
    // box ran over 172pt instead of 140, so it never finished inside the
    // element. That is what failed the #578 pin on Windows - the fade stopped
    // 13 levels short of the backdrop instead of settling on it. The
    // premultiplied interpolation below was already correct and is untouched.
    float halfX = std::cos(angleRad) * rect.width / 2;
    float halfY = std::sin(angleRad) * rect.height / 2;

    D2D1_POINT_2F startPoint = D2D1::Point2F(centerX - halfX, centerY - halfY);
    D2D1_POINT_2F endPoint = D2D1::Point2F(centerX + halfX, centerY + halfY);

    // Create gradient stops
    D2D1_GRADIENT_STOP stops[2];
    stops[0].position = gradient.stops[0].position;
    stops[0].color = D2D1::ColorF(gradient.stops[0].color.r, gradient.stops[0].color.g,
                                   gradient.stops[0].color.b, gradient.stops[0].color.a * _currentOpacity);
    stops[1].position = gradient.stops[gradient.stopCount - 1].position;
    stops[1].color = D2D1::ColorF(gradient.stops[gradient.stopCount - 1].color.r,
                                   gradient.stops[gradient.stopCount - 1].color.g,
                                   gradient.stops[gradient.stopCount - 1].color.b,
                                   gradient.stops[gradient.stopCount - 1].color.a * _currentOpacity);

    // PREMULTIPLIED interpolation (#578). The 2-argument overload defaults to
    // STRAIGHT alpha, which drags RGB toward the end stop's colour as its alpha
    // falls: `linear-gradient(#fff, transparent)` - CSS defines `transparent`
    // as rgba(0,0,0,0) - darkens before it disappears instead of fading
    // cleanly. The Mac twin does the same premultiply by hand in
    // gradientFragmentShader; here D2D owns the interpolation, so it is a mode
    // flag. Falls back to the simple overload if the ...1 interface is
    // unavailable, so an older D2D still renders (just with the old dip).
    ComPtr<ID2D1GradientStopCollection> stopCollection;
    {
        ComPtr<ID2D1GradientStopCollection1> stops1;
        HRESULT hr = _d2dContext->CreateGradientStopCollection(
            stops, 2,
            D2D1_COLOR_SPACE_SRGB, D2D1_COLOR_SPACE_SRGB,
            D2D1_BUFFER_PRECISION_8BPC_UNORM,
            D2D1_EXTEND_MODE_CLAMP,
            D2D1_COLOR_INTERPOLATION_MODE_PREMULTIPLIED,
            stops1.GetAddressOf());
        if (SUCCEEDED(hr) && stops1) {
            stops1.As(&stopCollection);
        } else {
            _d2dContext->CreateGradientStopCollection(stops, 2, stopCollection.GetAddressOf());
        }
    }

    ComPtr<ID2D1LinearGradientBrush> gradientBrush;
    _d2dContext->CreateLinearGradientBrush(
        D2D1::LinearGradientBrushProperties(startPoint, endPoint),
        stopCollection.Get(),
        gradientBrush.GetAddressOf()
    );
    // Guard against an unchecked-HRESULT failure (OOM / null stopCollection): a
    // null brush makes FillRoundedRectangle silently drop the primitive (D2D
    // defers the error to EndDraw, which can trigger a device-recreate). Skip.
    if (!gradientBrush) return;

    // Draw rounded rect with gradient
    D2D1_RECT_F r = D2D1::RectF(rect.x, rect.y, rect.x + rect.width, rect.y + rect.height);
    FillRoundedShape(r, ClampedCornerRadii(rect, radii), gradientBrush.Get());
    _currentStats.drawCalls++;
    _currentStats.drawCallsGradient++;
    _currentStats.totalVertices += kVerticesPerQuad;
    _currentStats.verticesGradient += kVerticesPerQuad;
    _currentStats.totalIndices += kIndicesPerQuad;
    _currentStats.primitiveCount++;
}

void D2DRenderer::FillRoundedRectRadialGradient(const Rect& rect, float radius, const RadialGradient& gradient) {
    FillRoundedRectRadialGradient(rect, CornerRadii(radius), gradient);
}

void D2DRenderer::FillRoundedRectRadialGradient(const Rect& rect, const CornerRadii& radii, const RadialGradient& gradient) {
    FlushMeshBatch();
    D2D_TIME(fillGradient);
    if (gradient.stopCount < 2) return;
    RecordDebugDraw(rect, BatchType::Gradient);

    // Calculate center and radii
    float centerX = rect.x + rect.width * gradient.centerX;
    float centerY = rect.y + rect.height * gradient.centerY;
    float radiusX = rect.width * gradient.radiusX;
    float radiusY = rect.height * gradient.radiusY;

    // Create gradient stops
    D2D1_GRADIENT_STOP stops[2];
    stops[0].position = gradient.stops[0].position;
    stops[0].color = D2D1::ColorF(gradient.stops[0].color.r, gradient.stops[0].color.g,
                                   gradient.stops[0].color.b, gradient.stops[0].color.a * _currentOpacity);
    stops[1].position = gradient.stops[gradient.stopCount - 1].position;
    stops[1].color = D2D1::ColorF(gradient.stops[gradient.stopCount - 1].color.r,
                                   gradient.stops[gradient.stopCount - 1].color.g,
                                   gradient.stops[gradient.stopCount - 1].color.b,
                                   gradient.stops[gradient.stopCount - 1].color.a * _currentOpacity);

    // PREMULTIPLIED interpolation (#578). The 2-argument overload defaults to
    // STRAIGHT alpha, which drags RGB toward the end stop's colour as its alpha
    // falls: `linear-gradient(#fff, transparent)` - CSS defines `transparent`
    // as rgba(0,0,0,0) - darkens before it disappears instead of fading
    // cleanly. The Mac twin does the same premultiply by hand in
    // gradientFragmentShader; here D2D owns the interpolation, so it is a mode
    // flag. Falls back to the simple overload if the ...1 interface is
    // unavailable, so an older D2D still renders (just with the old dip).
    ComPtr<ID2D1GradientStopCollection> stopCollection;
    {
        ComPtr<ID2D1GradientStopCollection1> stops1;
        HRESULT hr = _d2dContext->CreateGradientStopCollection(
            stops, 2,
            D2D1_COLOR_SPACE_SRGB, D2D1_COLOR_SPACE_SRGB,
            D2D1_BUFFER_PRECISION_8BPC_UNORM,
            D2D1_EXTEND_MODE_CLAMP,
            D2D1_COLOR_INTERPOLATION_MODE_PREMULTIPLIED,
            stops1.GetAddressOf());
        if (SUCCEEDED(hr) && stops1) {
            stops1.As(&stopCollection);
        } else {
            _d2dContext->CreateGradientStopCollection(stops, 2, stopCollection.GetAddressOf());
        }
    }

    ComPtr<ID2D1RadialGradientBrush> gradientBrush;
    _d2dContext->CreateRadialGradientBrush(
        D2D1::RadialGradientBrushProperties(
            D2D1::Point2F(centerX, centerY),
            D2D1::Point2F(0, 0),
            radiusX,
            radiusY
        ),
        stopCollection.Get(),
        gradientBrush.GetAddressOf()
    );
    // Guard against an unchecked-HRESULT failure (OOM / null stopCollection): a
    // null brush makes FillRoundedRectangle silently drop the primitive (D2D
    // defers the error to EndDraw, which can trigger a device-recreate). Skip.
    if (!gradientBrush) return;

    // Draw rounded rect with gradient
    D2D1_RECT_F r = D2D1::RectF(rect.x, rect.y, rect.x + rect.width, rect.y + rect.height);
    FillRoundedShape(r, ClampedCornerRadii(rect, radii), gradientBrush.Get());
    _currentStats.drawCalls++;
    _currentStats.drawCallsGradient++;
    _currentStats.totalVertices += kVerticesPerQuad;
    _currentStats.verticesGradient += kVerticesPerQuad;
    _currentStats.totalIndices += kIndicesPerQuad;
    _currentStats.primitiveCount++;
}

// Text

void D2DRenderer::DrawTexturedQuad(const Rect& rect, void* texture, const Color& tint, bool luminanceAsAlpha, TextureFilter filter) {
    FlushMeshBatch();
    D2D_TIME(drawTexturedQuad);
    if (!texture) return;
    RecordDebugDraw(rect, BatchType::Textured);

    ID2D1Bitmap* bitmap = static_cast<ID2D1Bitmap*>(texture);
    D2D1_RECT_F destRect = D2D1::RectF(rect.x, rect.y, rect.x + rect.width, rect.y + rect.height);

    // Apply opacity to the tint
    float opacity = tint.a * _currentOpacity;

    // Resolve nearest-vs-linear (#336), mirroring MetalRenderer::DrawTexturedQuad.
    // DEFAULT keeps the device-scale heuristic (text + every legacy caller stay
    // linear on <=2x displays, matching Mac), so a magnified Default image is
    // bilinear (the "default bilinear smears the edge" pin). PIXELATED computes
    // the true on-screen magnification and goes nearest from the threshold UP,
    // so a zoomed-OUT pixelated image still samples linearly (un-aliased
    // downscale). The old Windows path keyed BOTH modes off magnification, which
    // wrongly made Default nearest under zoom.
    bool useNearest = (_dpiScale > 2.0f);
    if (filter == TextureFilter::Pixelated) {
        D2D1::Matrix3x2F transform;
        _d2dContext->GetTransform(&transform);
        D2D1_SIZE_U pixelSize = bitmap->GetPixelSize();
        float sx = sqrtf(transform._11 * transform._11 + transform._21 * transform._21);
        float sy = sqrtf(transform._12 * transform._12 + transform._22 * transform._22);
        float magX = (rect.width * sx) / static_cast<float>(pixelSize.width);
        float magY = (rect.height * sy) / static_cast<float>(pixelSize.height);
        float magScale = (magX > magY) ? magX : magY;
        useNearest = magScale >= kPixelatedMagnificationThreshold;
    }
    auto interpMode = useNearest
        ? D2D1_BITMAP_INTERPOLATION_MODE_NEAREST_NEIGHBOR
        : D2D1_BITMAP_INTERPOLATION_MODE_LINEAR;

    // A tint or luminanceAsAlpha (#986): D2DRenderer+TexturedQuad.cpp.
    if ((tint.r != 1.0f || tint.g != 1.0f || tint.b != 1.0f || luminanceAsAlpha)
        && DrawTintedBitmap(bitmap, destRect, tint, opacity, luminanceAsAlpha, useNearest)) {
        CountTexturedQuad();
        return;
    }

    _d2dContext->DrawBitmap(
        bitmap,
        destRect,
        opacity,
        interpMode
    );
    CountTexturedQuad();
}

void D2DRenderer::CountTexturedQuad() {
    _currentStats.drawCalls++;
    _currentStats.drawCallsTextured++;
    _currentStats.totalVertices += kVerticesPerQuad;
    _currentStats.verticesTextured += kVerticesPerQuad;
    _currentStats.totalIndices += kIndicesPerQuad;
    _currentStats.primitiveCount++;
}

void D2DRenderer::DrawText(const Rect& rect, void* textLayout, const Color& color) {
    FlushMeshBatch();
    D2D_TIME(drawText);
    if (!textLayout) return;
    RecordDebugDraw(rect, BatchType::Textured);

    IDWriteTextLayout* layout = static_cast<IDWriteTextLayout*>(textLayout);
    _brush->SetColor(ApplyOpacity(color));
    _d2dContext->DrawTextLayout(
        D2D1::Point2F(rect.x, rect.y),
        layout,
        _brush.Get()
    );
    _currentStats.drawCalls++;
    _currentStats.drawCallsSDF++;        // text is SDF-rendered on Mac; report similarly
    _currentStats.totalVertices += kVerticesPerQuad;
    _currentStats.verticesSDF += kVerticesPerQuad;
    _currentStats.totalIndices += kIndicesPerQuad;
    _currentStats.primitiveCount++;
}

void D2DRenderer::DrawGlyphRun(float baselineX, float baselineY, const void* glyphRun,
                               int measuringMode, const Color& color) {
    FlushMeshBatch();
    D2D_TIME(drawText);
    if (!glyphRun || !_d2dContext || !_brush) return;

    _brush->SetColor(ApplyOpacity(color));
    _d2dContext->DrawGlyphRun(
        D2D1::Point2F(baselineX, baselineY),
        static_cast<const DWRITE_GLYPH_RUN*>(glyphRun),
        _brush.Get(),
        static_cast<DWRITE_MEASURING_MODE>(measuringMode));

    _currentStats.drawCalls++;
    _currentStats.drawCallsSDF++;        // text is SDF-rendered on Mac; report similarly
    _currentStats.totalVertices += kVerticesPerQuad;
    _currentStats.verticesSDF += kVerticesPerQuad;
    _currentStats.totalIndices += kIndicesPerQuad;
    _currentStats.primitiveCount++;
}

// Image Loading

// =========================================================================
// Colour management on import (#790)
// =========================================================================
//
// Magerie works in sRGB. A decoded image whose file carries a non-sRGB colour
// context (an ICC profile: Display P3 on every iPhone photo, Adobe RGB; or
// EXIF colour space 2, Adobe RGB) converts to sRGB once, here: a matrix-shaper
// profile in-house (ConvertMatrixShaper), anything else through WIC's colour
// transform. Mirrors the Mac, whose decoders draw into an sRGB-tagged bitmap
// (08f94cdaf), clipping out-of-gamut colour. An untagged file, EXIF sRGB or uncalibrated, or an sRGB
// profile copies its bytes unchanged: no transform runs, so a .mage saved on
// the Mac (its PNGs carry an sRGB profile) reopens byte-exact.
//
// Not read: PNG gAMA / cHRM without an iCCP chunk (WIC reports no colour
// context for them). Pinned by js/tests/import-wide-gamut.test.tsx.
namespace {

// Adobe RGB (1998), for a file that says so only through EXIF colour space 2:
// D50-adapted colorants and gamma 563/256, from Adobe's specification.
const double kAdobeRGBColorantsD50[3][3] = {
    {0.60974, 0.31111, 0.01947},
    {0.20528, 0.62567, 0.06087},
    {0.14919, 0.06322, 0.74457},
};
const double kAdobeRGBGamma = 563.0 / 256.0;

// A matrix-shaper source, ready to convert 8-bit pixels to sRGB: each
// channel's tone curve as a 256-entry table to linear light, and the 3x3 that
// takes the source's linear RGB to sRGB's (inverse(sRGB) * source, both
// through D50 XYZ).
struct MatrixShaper {
    float toLinear[3][256];
    double toSRGB[3][3];
};

bool Invert3x3(const double m[3][3], double out[3][3]) {
    const double det =
        m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) -
        m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) +
        m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
    if (std::fabs(det) < 1e-12) return false;
    const double k = 1.0 / det;
    out[0][0] = (m[1][1] * m[2][2] - m[1][2] * m[2][1]) * k;
    out[0][1] = (m[0][2] * m[2][1] - m[0][1] * m[2][2]) * k;
    out[0][2] = (m[0][1] * m[1][2] - m[0][2] * m[1][1]) * k;
    out[1][0] = (m[1][2] * m[2][0] - m[1][0] * m[2][2]) * k;
    out[1][1] = (m[0][0] * m[2][2] - m[0][2] * m[2][0]) * k;
    out[1][2] = (m[0][2] * m[1][0] - m[0][0] * m[1][2]) * k;
    out[2][0] = (m[1][0] * m[2][1] - m[1][1] * m[2][0]) * k;
    out[2][1] = (m[0][1] * m[2][0] - m[0][0] * m[2][1]) * k;
    out[2][2] = (m[0][0] * m[1][1] - m[0][1] * m[1][0]) * k;
    return true;
}

// `colorants` holds the source's columns (colorants[c] = channel c's XYZ), so
// the source matrix is its transpose; the same for sRGB.
bool BuildToSRGB(const double colorants[3][3], double out[3][3]) {
    double src[3][3], srgb[3][3], srgbInv[3][3];
    for (int r = 0; r < 3; r++) {
        for (int c = 0; c < 3; c++) {
            src[r][c] = colorants[c][r];
            srgb[r][c] = kSRGBColorantsD50[c][r];
        }
    }
    if (!Invert3x3(srgb, srgbInv)) return false;
    for (int r = 0; r < 3; r++) {
        for (int c = 0; c < 3; c++) {
            out[r][c] = srgbInv[r][0] * src[0][c] + srgbInv[r][1] * src[1][c] + srgbInv[r][2] * src[2][c];
        }
    }
    return true;
}

// True, with `out` filled, when `icc` is an RGB matrix-shaper profile: data
// colour space RGB, PCS XYZ, the three colorant tags and three readable tone
// curves. Display P3, Adobe RGB and the profiles phones and cameras embed are
// all this kind. A LUT-based profile is not, and returns false.
bool ReadMatrixShaper(const std::vector<uint8_t>& icc, MatrixShaper* out) {
    if (icc.size() < 132) return false;
    if (IccU32(&icc[16]) != IccU32(reinterpret_cast<const uint8_t*>("RGB ")) ||
        IccU32(&icc[20]) != IccU32(reinterpret_cast<const uint8_t*>("XYZ "))) {
        return false;
    }
    double colorants[3][3];
    const char* xyzTags[3] = {"rXYZ", "gXYZ", "bXYZ"};
    const char* trcTags[3] = {"rTRC", "gTRC", "bTRC"};
    for (int c = 0; c < 3; c++) {
        uint32_t size = 0;
        const uint8_t* t = IccTag(icc, xyzTags[c], &size);
        if (!t || size < 20) return false;
        for (int i = 0; i < 3; i++) colorants[c][i] = IccS15(t + 8 + i * 4);
        const uint8_t* trc = IccTag(icc, trcTags[c], &size);
        if (!trc) return false;
        for (int v = 0; v < 256; v++) {
            // -1 is "unreadable"; a parametric curve may also dip a hair below
            // 0 near black, so only a value clearly below is a failure.
            const double y = IccCurveAt(trc, size, v / 255.0);
            if (y < -0.5) return false;
            out->toLinear[c][v] = static_cast<float>(std::min(1.0, std::max(0.0, y)));
        }
    }
    return BuildToSRGB(colorants, out->toSRGB);
}

void AdobeRGBShaper(MatrixShaper* out) {
    for (int v = 0; v < 256; v++) {
        const float y = static_cast<float>(std::pow(v / 255.0, kAdobeRGBGamma));
        for (int c = 0; c < 3; c++) out->toLinear[c][v] = y;
    }
    BuildToSRGB(kAdobeRGBColorantsD50, out->toSRGB);
}

// Linear light -> 8-bit sRGB, indexed by round(linear * 65535): fine enough
// that its step is under a twentieth of a level, even on the linear toe.
const uint8_t* SRGBEncodeTable() {
    static const std::vector<uint8_t> table = [] {
        std::vector<uint8_t> t(65536);
        for (size_t i = 0; i < t.size(); i++) {
            const double v = i / 65535.0;
            const double e = v <= 0.0031308 ? 12.92 * v : 1.055 * std::pow(v, 1.0 / 2.4) - 0.055;
            t[i] = static_cast<uint8_t>(std::floor(std::min(1.0, std::max(0.0, e)) * 255.0 + 0.5));
        }
        return t;
    }();
    return table.data();
}

// The frame's pixels converted to sRGB through `shaper`, as straight-alpha
// 32bppBGRA, or null on any WIC failure. Relative colorimetric with clipping,
// as the Mac's draw into an sRGB bitmap does: a colour outside sRGB lands on
// its edge, channel by channel (WIC's IWICColorTransform takes no intent and
// compressed the gamut instead: up to 19 levels apart, measured).
ComPtr<IWICBitmapSource> ConvertMatrixShaper(IWICImagingFactory* wic, IWICBitmapFrameDecode* frame,
                                             const MatrixShaper& shaper) {
    ComPtr<IWICFormatConverter> toBGRA;
    if (FAILED(wic->CreateFormatConverter(toBGRA.GetAddressOf())) ||
        FAILED(toBGRA->Initialize(frame, GUID_WICPixelFormat32bppBGRA, WICBitmapDitherTypeNone,
                                  nullptr, 0.0f, WICBitmapPaletteTypeMedianCut))) {
        return nullptr;
    }
    UINT w = 0, h = 0;
    if (FAILED(toBGRA->GetSize(&w, &h)) || w == 0 || h == 0 || w > 0x3FFFFFFF / 4) return nullptr;
    const UINT stride = w * 4;
    std::vector<uint8_t> px(static_cast<size_t>(stride) * h);
    if (FAILED(toBGRA->CopyPixels(nullptr, stride, static_cast<UINT>(px.size()), px.data()))) return nullptr;

    const uint8_t* encode = SRGBEncodeTable();
    float m[3][3];
    for (int r = 0; r < 3; r++) {
        for (int c = 0; c < 3; c++) m[r][c] = static_cast<float>(shaper.toSRGB[r][c]);
    }
    auto toByte = [encode](float v) {
        v = v < 0.0f ? 0.0f : (v > 1.0f ? 1.0f : v);
        return encode[static_cast<size_t>(v * 65535.0f + 0.5f)];
    };
    for (size_t i = 0; i < px.size(); i += 4) {
        const float r = shaper.toLinear[0][px[i + 2]];
        const float g = shaper.toLinear[1][px[i + 1]];
        const float b = shaper.toLinear[2][px[i]];
        px[i + 2] = toByte(m[0][0] * r + m[0][1] * g + m[0][2] * b);
        px[i + 1] = toByte(m[1][0] * r + m[1][1] * g + m[1][2] * b);
        px[i]     = toByte(m[2][0] * r + m[2][1] * g + m[2][2] * b);
    }
    ComPtr<IWICBitmap> bitmap;
    if (FAILED(wic->CreateBitmapFromMemory(w, h, GUID_WICPixelFormat32bppBGRA, stride,
                                           static_cast<UINT>(px.size()), px.data(), bitmap.GetAddressOf()))) {
        return nullptr;
    }
    return bitmap;
}

} // namespace

// The frame as an sRGB source: the frame itself when its file carries no
// colour context or an sRGB one, otherwise its pixels converted to sRGB, as
// straight-alpha 32bppBGRA (the conversion must see unpremultiplied colour;
// the caller's converter premultiplies after). A matrix-shaper profile or
// EXIF Adobe RGB converts in-house (ConvertMatrixShaper); anything else
// through WIC's colour transform. The conversion is run here,
// into a bitmap, so a profile WIC accepts at Initialize but fails on at
// CopyPixels still imports. Any WIC failure keeps the frame: the image
// imports unconverted, as before #790, rather than not at all.
ComPtr<IWICBitmapSource> SRGBSourceForFrame(IWICImagingFactory* wic, IWICBitmapFrameDecode* frame) {
    ComPtr<IWICBitmapSource> unchanged(frame);
    UINT count = 0;
    if (FAILED(frame->GetColorContexts(0, nullptr, &count)) || count == 0) return unchanged;
    std::vector<ComPtr<IWICColorContext>> owned(count);
    std::vector<IWICColorContext*> contexts(count);
    for (UINT i = 0; i < count; i++) {
        if (FAILED(wic->CreateColorContext(owned[i].GetAddressOf()))) return unchanged;
        contexts[i] = owned[i].Get();
    }
    if (FAILED(frame->GetColorContexts(count, contexts.data(), &count)) || count == 0) return unchanged;

    // A profile wins over an EXIF colour space: an iPhone JPEG carries a
    // Display P3 profile beside EXIF 65535 (uncalibrated).
    IWICColorContext* source = nullptr;
    for (UINT i = 0; i < count && !source; i++) {
        WICColorContextType type = WICColorContextUninitialized;
        if (SUCCEEDED(contexts[i]->GetType(&type)) && type == WICColorContextProfile) source = contexts[i];
    }
    MatrixShaper shaper;
    bool haveShaper = false;
    if (source) {
        UINT size = 0;
        if (FAILED(source->GetProfileBytes(0, nullptr, &size)) || size == 0) return unchanged;
        std::vector<uint8_t> icc(size);
        if (FAILED(source->GetProfileBytes(size, icc.data(), &size))) return unchanged;
        icc.resize(size);
        if (IsSRGBProfile(icc)) return unchanged;
        haveShaper = ReadMatrixShaper(icc, &shaper);
    } else {
        // EXIF: 1 is sRGB, 65535 uncalibrated (read as sRGB), 2 Adobe RGB.
        for (UINT i = 0; i < count && !source; i++) {
            UINT space = 0;
            if (SUCCEEDED(contexts[i]->GetExifColorSpace(&space)) && space == 2) source = contexts[i];
        }
        if (!source) return unchanged;
        AdobeRGBShaper(&shaper);
        haveShaper = true;
    }

    // A matrix-shaper source (nearly every RGB profile) converts here, with
    // ColorSync's clipping; only a LUT-based or CMYK profile goes to WIC.
    if (haveShaper) {
        ComPtr<IWICBitmapSource> converted = ConvertMatrixShaper(wic, frame, shaper);
        return converted ? converted : unchanged;
    }

    ComPtr<IWICColorContext> srgb;
    if (FAILED(wic->CreateColorContext(srgb.GetAddressOf())) ||
        FAILED(srgb->InitializeFromExifColorSpace(1))) {
        return unchanged;
    }

    // CMYK goes to the transform as it is (its profile describes CMYK);
    // anything else first becomes straight 8-bit BGRA.
    WICPixelFormatGUID format = {};
    if (FAILED(frame->GetPixelFormat(&format))) return unchanged;
    ComPtr<IWICBitmapSource> input = unchanged;
    if (!IsEqualGUID(format, GUID_WICPixelFormat32bppCMYK) &&
        !IsEqualGUID(format, GUID_WICPixelFormat32bppBGRA)) {
        ComPtr<IWICFormatConverter> toBGRA;
        if (FAILED(wic->CreateFormatConverter(toBGRA.GetAddressOf())) ||
            FAILED(toBGRA->Initialize(frame, GUID_WICPixelFormat32bppBGRA, WICBitmapDitherTypeNone,
                                      nullptr, 0.0f, WICBitmapPaletteTypeMedianCut))) {
            return unchanged;
        }
        input = toBGRA;
    }

    ComPtr<IWICColorTransform> transform;
    if (FAILED(wic->CreateColorTransformer(transform.GetAddressOf())) ||
        FAILED(transform->Initialize(input.Get(), source, srgb.Get(), GUID_WICPixelFormat32bppBGRA))) {
        return unchanged;
    }
    ComPtr<IWICBitmap> converted;
    if (FAILED(wic->CreateBitmapFromSource(transform.Get(), WICBitmapCacheOnLoad, converted.GetAddressOf()))) {
        return unchanged;
    }
    return converted;
}

// Build a D2D bitmap backed by a D3D11 texture with a FULL MIP CHAIN from a
// WIC source (#309). Brush shape textures are stamped at 25-50x minification;
// a point/level-0 fetch stair-steps every clean edge. The textured-stamp
// kernel derives a LOD from the minification ratio and samples that mip, which
// only works if the mips exist — `CreateBitmapFromWicBitmap` produces a
// single-level bitmap, so the texture has to be built by hand.
//
// Mirrors MetalRenderer::LoadImageFromFile, which creates its texture
// `mipmapped:YES` and generates the chain at load.
//
// Returns nullptr on any failure; both callers fall back to the plain
// single-level `CreateBitmapFromWicBitmap` path, which still renders and still
// samples (the kernel clamps to level 0 = bilinear). Mips are a quality win,
// never a correctness requirement.
static ID2D1Bitmap1* CreateMippedBitmapFromWIC(ID3D11Device* d3dDevice,
                                               const D3DImmediateContext& d3dContext,
                                               ID2D1DeviceContext* d2dContext,
                                               IWICBitmapSource* src) {
    if (!d3dDevice || !d3dContext || !d2dContext || !src) return nullptr;

    UINT w = 0, h = 0;
    if (FAILED(src->GetSize(&w, &h)) || w == 0 || h == 0) return nullptr;

    // WIC gave us 32bppPBGRA — premultiplied BGRA, matching the D2D convention.
    const UINT stride = w * 4;
    std::vector<uint8_t> pixels(static_cast<size_t>(stride) * h);
    if (FAILED(src->CopyPixels(nullptr, stride,
                               static_cast<UINT>(pixels.size()), pixels.data()))) {
        return nullptr;
    }

    // MipLevels = 0 asks D3D11 for the full chain. GENERATE_MIPS additionally
    // requires RENDER_TARGET binding — the driver renders each level.
    D3D11_TEXTURE2D_DESC desc = {};
    desc.Width = w;
    desc.Height = h;
    desc.MipLevels = 0;
    desc.ArraySize = 1;
    desc.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
    desc.SampleDesc.Count = 1;
    desc.Usage = D3D11_USAGE_DEFAULT;
    desc.BindFlags = D3D11_BIND_SHADER_RESOURCE | D3D11_BIND_RENDER_TARGET;
    desc.MiscFlags = D3D11_RESOURCE_MISC_GENERATE_MIPS;

    // No initial data: a GENERATE_MIPS texture must be created empty and then
    // have level 0 written, because the lower levels do not exist yet.
    ComPtr<ID3D11Texture2D> tex;
    if (FAILED(d3dDevice->CreateTexture2D(&desc, nullptr, tex.GetAddressOf()))) return nullptr;
    const auto d3d = d3dContext.Lock();
    d3d->UpdateSubresource(tex.Get(), 0, nullptr, pixels.data(), stride, 0);

    // Full-chain SRV (MipLevels = -1 means "all levels from MostDetailedMip").
    // GenerateMips fills levels 1..N by successive downsampling of level 0.
    D3D11_SHADER_RESOURCE_VIEW_DESC srvDesc = {};
    srvDesc.Format = desc.Format;
    srvDesc.ViewDimension = D3D11_SRV_DIMENSION_TEXTURE2D;
    srvDesc.Texture2D.MostDetailedMip = 0;
    srvDesc.Texture2D.MipLevels = static_cast<UINT>(-1);
    ComPtr<ID3D11ShaderResourceView> srv;
    if (FAILED(d3dDevice->CreateShaderResourceView(tex.Get(), &srvDesc, srv.GetAddressOf()))) {
        return nullptr;
    }
    d3d->GenerateMips(srv.Get());

    // Wrap level 0 as the D2D bitmap; the mips live on the underlying
    // ID3D11Texture2D for the compute sampler to reach. A multi-mip texture
    // does NOT QI to IDXGISurface (that only works for single-subresource
    // textures), so the level-0 surface must come from
    // IDXGIResource1::CreateSubresourceSurface. The old `tex.As(&surface)`
    // failed here for EVERY mipped load, silently dropping the whole #309
    // mip chain via the single-level fallback — found 2026-08-19 while
    // chasing LOD-inert grain sampling (#552).
    ComPtr<IDXGIResource1> dxgiRes;
    if (FAILED(tex.As(&dxgiRes))) return nullptr;
    ComPtr<IDXGISurface2> surface;
    if (FAILED(dxgiRes->CreateSubresourceSurface(0, surface.GetAddressOf()))) return nullptr;

    D2D1_BITMAP_PROPERTIES1 props = {};
    props.pixelFormat = D2D1::PixelFormat(DXGI_FORMAT_B8G8R8A8_UNORM,
                                          D2D1_ALPHA_MODE_PREMULTIPLIED);
    props.dpiX = 96.0f;
    props.dpiY = 96.0f;
    props.bitmapOptions = D2D1_BITMAP_OPTIONS_TARGET;

    ID2D1Bitmap1* bitmap = nullptr;
    if (FAILED(d2dContext->CreateBitmapFromDxgiSurface(surface.Get(), &props, &bitmap))) {
        return nullptr;
    }
    return bitmap;
}

void* D2DRenderer::LoadImageFromFile(const std::string& path) {
    const std::wstring widePath = OsWidePath(path);  // \\?\ past MAX_PATH (#952)

    // This thread's WIC factory (joins a COM apartment if needed: WicFactory.h)
    ComPtr<IWICImagingFactory> wicFactory = ThreadWicFactory();
    if (!wicFactory) return nullptr;
    HRESULT hr = S_OK;

    // Create decoder from file
    ComPtr<IWICBitmapDecoder> decoder;
    hr = wicFactory->CreateDecoderFromFilename(
        widePath.c_str(),
        nullptr,
        GENERIC_READ,
        WICDecodeMetadataCacheOnLoad,
        decoder.GetAddressOf()
    );
    if (FAILED(hr)) return nullptr;

    // Get first frame
    ComPtr<IWICBitmapFrameDecode> frame;
    hr = decoder->GetFrame(0, frame.GetAddressOf());
    if (FAILED(hr)) return nullptr;

    // A tagged wide-gamut image converts to sRGB first (#790).
    ComPtr<IWICBitmapSource> srgbSource = SRGBSourceForFrame(wicFactory.Get(), frame.Get());

    // Convert to 32bppPBGRA format
    ComPtr<IWICFormatConverter> converter;
    hr = wicFactory->CreateFormatConverter(converter.GetAddressOf());
    if (FAILED(hr)) return nullptr;

    hr = converter->Initialize(
        srgbSource.Get(),
        GUID_WICPixelFormat32bppPBGRA,
        WICBitmapDitherTypeNone,
        nullptr,
        0.0f,
        WICBitmapPaletteTypeMedianCut
    );
    if (FAILED(hr)) return nullptr;

    // As it is shown: the photo's EXIF orientation applied (#1372).
    ComPtr<IWICBitmapSource> shown = OrientedWicSource(wicFactory.Get(), frame.Get(), converter.Get());

    // Mipped path first (#309) — brush shape textures get minified hard by the
    // textured-stamp kernel and need real mips to sample. Falls back to the
    // plain single-level bitmap if the manual texture build fails.
    if (ID2D1Bitmap1* mipped = CreateMippedBitmapFromWIC(
            _d3dDevice.Get(), _d3dContext, _d2dContext.Get(), shown.Get())) {
        return mipped;
    }

    // Create D2D bitmap from WIC bitmap
    ID2D1Bitmap* bitmap = nullptr;
    hr = _d2dContext->CreateBitmapFromWicBitmap(shown.Get(), nullptr, &bitmap);
    if (FAILED(hr)) return nullptr;

    return bitmap;
}

void* D2DRenderer::LoadImageFromData(const uint8_t* data, size_t length) {
    // This thread's WIC factory (joins a COM apartment if needed: WicFactory.h)
    ComPtr<IWICImagingFactory> wicFactory = ThreadWicFactory();
    if (!wicFactory) return nullptr;
    HRESULT hr = S_OK;

    // Create stream from memory
    ComPtr<IWICStream> stream;
    hr = wicFactory->CreateStream(stream.GetAddressOf());
    if (FAILED(hr)) return nullptr;

    hr = stream->InitializeFromMemory(const_cast<uint8_t*>(data), static_cast<DWORD>(length));
    if (FAILED(hr)) return nullptr;

    // Create decoder from stream
    ComPtr<IWICBitmapDecoder> decoder;
    hr = wicFactory->CreateDecoderFromStream(
        stream.Get(),
        nullptr,
        WICDecodeMetadataCacheOnLoad,
        decoder.GetAddressOf()
    );
    if (FAILED(hr)) return nullptr;

    // Get first frame
    ComPtr<IWICBitmapFrameDecode> frame;
    hr = decoder->GetFrame(0, frame.GetAddressOf());
    if (FAILED(hr)) return nullptr;

    // A tagged wide-gamut image converts to sRGB first (#790).
    ComPtr<IWICBitmapSource> srgbSource = SRGBSourceForFrame(wicFactory.Get(), frame.Get());

    // Convert to 32bppPBGRA format
    ComPtr<IWICFormatConverter> converter;
    hr = wicFactory->CreateFormatConverter(converter.GetAddressOf());
    if (FAILED(hr)) return nullptr;

    hr = converter->Initialize(
        srgbSource.Get(),
        GUID_WICPixelFormat32bppPBGRA,
        WICBitmapDitherTypeNone,
        nullptr,
        0.0f,
        WICBitmapPaletteTypeMedianCut
    );
    if (FAILED(hr)) return nullptr;

    // As it is shown: the photo's EXIF orientation applied (#1372).
    ComPtr<IWICBitmapSource> shown = OrientedWicSource(wicFactory.Get(), frame.Get(), converter.Get());

    // Mipped path first (#309) — brush shape textures get minified hard by the
    // textured-stamp kernel and need real mips to sample. Falls back to the
    // plain single-level bitmap if the manual texture build fails.
    if (ID2D1Bitmap1* mipped = CreateMippedBitmapFromWIC(
            _d3dDevice.Get(), _d3dContext, _d2dContext.Get(), shown.Get())) {
        return mipped;
    }

    // Create D2D bitmap from WIC bitmap
    ID2D1Bitmap* bitmap = nullptr;
    hr = _d2dContext->CreateBitmapFromWicBitmap(shown.Get(), nullptr, &bitmap);
    if (FAILED(hr)) return nullptr;

    return bitmap;
}

Size D2DRenderer::GetTextureSize(void* texture) {
    if (!texture) return Size(0, 0);

    ID2D1Bitmap* bitmap = static_cast<ID2D1Bitmap*>(texture);
    D2D1_SIZE_F size = bitmap->GetSize();
    return Size(size.width, size.height);
}

// =========================================================================
// Async image decode/upload (thread-safe decode, main-thread upload)
// =========================================================================

DecodedImage D2DRenderer::DecodeImageFromFile(const std::string& path) {
    DecodedImage result;

    const std::wstring widePath = OsWidePath(path);  // \\?\ past MAX_PATH (#952)

    // Runs on TaskQueue workers: the thread's own factory (WicFactory.h).
    ComPtr<IWICImagingFactory> wicFactory = ThreadWicFactory();
    if (!wicFactory) return result;
    HRESULT hr = S_OK;

    ComPtr<IWICBitmapDecoder> decoder;
    hr = wicFactory->CreateDecoderFromFilename(widePath.c_str(), nullptr, GENERIC_READ,
                                                WICDecodeMetadataCacheOnLoad, decoder.GetAddressOf());
    if (FAILED(hr)) return result;

    ComPtr<IWICBitmapFrameDecode> frame;
    hr = decoder->GetFrame(0, frame.GetAddressOf());
    if (FAILED(hr)) return result;

    // A tagged wide-gamut image converts to sRGB first (#790).
    ComPtr<IWICBitmapSource> srgbSource = SRGBSourceForFrame(wicFactory.Get(), frame.Get());

    ComPtr<IWICFormatConverter> converter;
    hr = wicFactory->CreateFormatConverter(converter.GetAddressOf());
    if (FAILED(hr)) return result;

    hr = converter->Initialize(srgbSource.Get(), GUID_WICPixelFormat32bppPBGRA,
                                WICBitmapDitherTypeNone, nullptr, 0.0f, WICBitmapPaletteTypeMedianCut);
    if (FAILED(hr)) return result;

    // As it is shown: the photo's EXIF orientation applied (#1372).
    ComPtr<IWICBitmapSource> shown = OrientedWicSource(wicFactory.Get(), frame.Get(), converter.Get());

    UINT width = 0, height = 0;
    shown->GetSize(&width, &height);
    if (width == 0 || height == 0) return result;

    result.width = (int)width;
    result.height = (int)height;
    size_t stride = width * 4;
    result.pixels.resize(stride * height);
    hr = shown->CopyPixels(nullptr, (UINT)stride, (UINT)result.pixels.size(), result.pixels.data());
    if (FAILED(hr)) {
        result.pixels.clear();
        result.width = result.height = 0;
    }

    return result;
}

DecodedImage D2DRenderer::DecodeImageFromData(const uint8_t* data, size_t length) {
    DecodedImage result;
    if (!data || length == 0) return result;

    // Runs on TaskQueue workers: the thread's own factory (WicFactory.h).
    ComPtr<IWICImagingFactory> wicFactory = ThreadWicFactory();
    if (!wicFactory) return result;
    HRESULT hr = S_OK;

    ComPtr<IWICStream> stream;
    hr = wicFactory->CreateStream(stream.GetAddressOf());
    if (FAILED(hr)) return result;

    hr = stream->InitializeFromMemory(const_cast<uint8_t*>(data), static_cast<DWORD>(length));
    if (FAILED(hr)) return result;

    ComPtr<IWICBitmapDecoder> decoder;
    hr = wicFactory->CreateDecoderFromStream(stream.Get(), nullptr, WICDecodeMetadataCacheOnLoad,
                                              decoder.GetAddressOf());
    if (FAILED(hr)) return result;

    ComPtr<IWICBitmapFrameDecode> frame;
    hr = decoder->GetFrame(0, frame.GetAddressOf());
    if (FAILED(hr)) return result;

    // A tagged wide-gamut image converts to sRGB first (#790).
    ComPtr<IWICBitmapSource> srgbSource = SRGBSourceForFrame(wicFactory.Get(), frame.Get());

    ComPtr<IWICFormatConverter> converter;
    hr = wicFactory->CreateFormatConverter(converter.GetAddressOf());
    if (FAILED(hr)) return result;

    hr = converter->Initialize(srgbSource.Get(), GUID_WICPixelFormat32bppPBGRA,
                                WICBitmapDitherTypeNone, nullptr, 0.0f, WICBitmapPaletteTypeMedianCut);
    if (FAILED(hr)) return result;

    // As it is shown: the photo's EXIF orientation applied (#1372).
    ComPtr<IWICBitmapSource> shown = OrientedWicSource(wicFactory.Get(), frame.Get(), converter.Get());

    UINT width = 0, height = 0;
    shown->GetSize(&width, &height);
    if (width == 0 || height == 0) return result;

    result.width = (int)width;
    result.height = (int)height;
    size_t stride = width * 4;
    result.pixels.resize(stride * height);
    hr = shown->CopyPixels(nullptr, (UINT)stride, (UINT)result.pixels.size(), result.pixels.data());
    if (FAILED(hr)) {
        result.pixels.clear();
        result.width = result.height = 0;
    }

    return result;
}

std::vector<AnimatedImageFrame> D2DRenderer::DecodeAnimatedImageFrames(const uint8_t* data, size_t length, int maxFrames) {
    return DecodeAnimatedImage(data, length, maxFrames);
}

void* D2DRenderer::UploadTexture(const DecodedImage& image) {
    if (!image.valid() || !_d2dContext) return nullptr;

    D2D1_BITMAP_PROPERTIES props = D2D1::BitmapProperties(
        D2D1::PixelFormat(DXGI_FORMAT_B8G8R8A8_UNORM, D2D1_ALPHA_MODE_PREMULTIPLIED));

    ID2D1Bitmap* bitmap = nullptr;
    HRESULT hr = _d2dContext->CreateBitmap(
        D2D1::SizeU(image.width, image.height),
        image.pixels.data(),
        image.width * 4,
        props,
        &bitmap);

    if (FAILED(hr)) return nullptr;
    return bitmap;
}

// Path Rendering

void D2DRenderer::DrawTriangles(const float* vertices, size_t vertexCount,
                                 const uint32_t* indices, size_t indexCount,
                                 const Color& color, float offsetX, float offsetY) {
    FlushMeshBatch();
    D2D_TIME(drawTriangles);
    if (vertexCount < 3 || indexCount < 3) return;

    // Create path geometry from triangles
    ComPtr<ID2D1PathGeometry> pathGeometry;
    _d2dFactory->CreatePathGeometry(pathGeometry.GetAddressOf());

    ComPtr<ID2D1GeometrySink> sink;
    pathGeometry->Open(sink.GetAddressOf());

    // Add triangles to the path
    for (size_t i = 0; i + 2 < indexCount; i += 3) {
        uint32_t i0 = indices[i];
        uint32_t i1 = indices[i + 1];
        uint32_t i2 = indices[i + 2];

        if (i0 * 2 + 1 >= vertexCount * 2 ||
            i1 * 2 + 1 >= vertexCount * 2 ||
            i2 * 2 + 1 >= vertexCount * 2) continue;

        D2D1_POINT_2F p0 = D2D1::Point2F(vertices[i0 * 2] + offsetX, vertices[i0 * 2 + 1] + offsetY);
        D2D1_POINT_2F p1 = D2D1::Point2F(vertices[i1 * 2] + offsetX, vertices[i1 * 2 + 1] + offsetY);
        D2D1_POINT_2F p2 = D2D1::Point2F(vertices[i2 * 2] + offsetX, vertices[i2 * 2 + 1] + offsetY);

        sink->BeginFigure(p0, D2D1_FIGURE_BEGIN_FILLED);
        sink->AddLine(p1);
        sink->AddLine(p2);
        sink->EndFigure(D2D1_FIGURE_END_CLOSED);
    }

    sink->Close();

    // Draw the geometry
    _brush->SetColor(ApplyOpacity(color));
    _d2dContext->FillGeometry(pathGeometry.Get(), _brush.Get());
    _currentStats.drawCalls++;
    _currentStats.drawCallsRegular++;
    _currentStats.totalVertices += static_cast<int>(vertexCount);
    _currentStats.verticesRegular += static_cast<int>(vertexCount);
    _currentStats.totalIndices += static_cast<int>(indexCount);
    _currentStats.primitiveCount += static_cast<int>(indexCount / 3);
}

// ---------------------------------------------------------------------
// D3D11 direct-rendering path for tessellated meshes with per-vertex
// alpha. Mirrors the macOS Metal pipeline in shaders/metal/Primitives.metal —
// the vertex shader passes per-vertex color (RGB + alpha-from-tessellator-
// fringe) through, the pixel shader outputs premultiplied color, and
// rasterization interpolates the alpha across edge triangles → smooth
// silhouettes. Falls back to ID2D1Mesh aliased on any failure.
// ---------------------------------------------------------------------

namespace {

// HLSL VS+PS. Compiled at the FIRST DrawTrianglesWithAlpha call; the
// compiled shader objects live for the renderer's lifetime. cbuffer at
// b0 carries the viewport size (in logical pixels — the same units the
// caller passes in). PS premultiplies so the blend state can be the
// standard (ONE, INV_SRC_ALPHA) for the BGRA-premul back buffer.
constexpr const char* kMeshHLSL = R"HLSL(
    cbuffer Uniforms : register(b0) {
        float2 viewportSize;
        float2 _pad;
    };
    struct VSIn {
        float2 position : POSITION;
        float4 color    : COLOR;
    };
    struct VSOut {
        float4 position : SV_Position;
        float4 color    : COLOR;
    };
    VSOut VSMain(VSIn input) {
        VSOut o;
        float2 clip = (input.position / viewportSize) * 2.0 - 1.0;
        clip.y = -clip.y;
        o.position = float4(clip, 0.0, 1.0);
        o.color = input.color;
        return o;
    }
    float4 PSMain(VSOut input) : SV_Target {
        float4 c = input.color;
        c.rgb *= c.a;   // premultiply for BGRA-premul back buffer
        return c;
    }
)HLSL";

// MeshVertex lives on D2DRenderer (D2DRenderer.h) so the deferred
// batch vector type is visible to both the class and free-namespace
// callers in this file.

}  // namespace

bool D2DRenderer::EnsureMeshD3D11Pipeline() {
    if (_meshVS && _meshPS && _meshInputLayout && _meshBlendState &&
        _meshRasterizerState && _meshUniformBuffer) {
        return true;
    }
    if (!_d3dDevice) return false;

    // Compile VS.
    ComPtr<ID3DBlob> vsBlob, vsErr;
    HRESULT hr = D3DCompile(kMeshHLSL, strlen(kMeshHLSL), "mesh.hlsl", nullptr,
                            nullptr, "VSMain", "vs_5_0", 0, 0,
                            vsBlob.GetAddressOf(), vsErr.GetAddressOf());
    if (FAILED(hr) || !vsBlob) {
        if (vsErr) {
            fprintf(stderr, "[mesh-d3d11] VS compile failed: %s\n",
                    static_cast<const char*>(vsErr->GetBufferPointer()));
        }
        return false;
    }
    hr = _d3dDevice->CreateVertexShader(vsBlob->GetBufferPointer(),
                                        vsBlob->GetBufferSize(), nullptr,
                                        _meshVS.GetAddressOf());
    if (FAILED(hr)) return false;

    // Compile PS.
    ComPtr<ID3DBlob> psBlob, psErr;
    hr = D3DCompile(kMeshHLSL, strlen(kMeshHLSL), "mesh.hlsl", nullptr,
                    nullptr, "PSMain", "ps_5_0", 0, 0,
                    psBlob.GetAddressOf(), psErr.GetAddressOf());
    if (FAILED(hr) || !psBlob) {
        if (psErr) {
            fprintf(stderr, "[mesh-d3d11] PS compile failed: %s\n",
                    static_cast<const char*>(psErr->GetBufferPointer()));
        }
        return false;
    }
    hr = _d3dDevice->CreatePixelShader(psBlob->GetBufferPointer(),
                                       psBlob->GetBufferSize(), nullptr,
                                       _meshPS.GetAddressOf());
    if (FAILED(hr)) return false;

    // Input layout: POSITION (float2) + COLOR (float4).
    D3D11_INPUT_ELEMENT_DESC layout[] = {
        { "POSITION", 0, DXGI_FORMAT_R32G32_FLOAT,       0, 0,                            D3D11_INPUT_PER_VERTEX_DATA, 0 },
        { "COLOR",    0, DXGI_FORMAT_R32G32B32A32_FLOAT, 0, D3D11_APPEND_ALIGNED_ELEMENT, D3D11_INPUT_PER_VERTEX_DATA, 0 },
    };
    hr = _d3dDevice->CreateInputLayout(layout, 2,
                                       vsBlob->GetBufferPointer(),
                                       vsBlob->GetBufferSize(),
                                       _meshInputLayout.GetAddressOf());
    if (FAILED(hr)) return false;

    // Blend state: standard premul source-over.
    D3D11_BLEND_DESC bd = {};
    bd.RenderTarget[0].BlendEnable           = TRUE;
    bd.RenderTarget[0].SrcBlend              = D3D11_BLEND_ONE;
    bd.RenderTarget[0].DestBlend             = D3D11_BLEND_INV_SRC_ALPHA;
    bd.RenderTarget[0].BlendOp               = D3D11_BLEND_OP_ADD;
    bd.RenderTarget[0].SrcBlendAlpha         = D3D11_BLEND_ONE;
    bd.RenderTarget[0].DestBlendAlpha        = D3D11_BLEND_INV_SRC_ALPHA;
    bd.RenderTarget[0].BlendOpAlpha          = D3D11_BLEND_OP_ADD;
    bd.RenderTarget[0].RenderTargetWriteMask = D3D11_COLOR_WRITE_ENABLE_ALL;
    hr = _d3dDevice->CreateBlendState(&bd, _meshBlendState.GetAddressOf());
    if (FAILED(hr)) return false;

    // Rasterizer state: no cull, no scissor. Our tessellation can emit
    // either winding; cull-none avoids surprises. Both targets the batch
    // can draw into are single-sample (see EnsureMeshOffscreenResources),
    // so triangles rasterise at the pixel center and the edge AA comes
    // from the tessellator's alpha fringe.
    D3D11_RASTERIZER_DESC rd = {};
    rd.FillMode = D3D11_FILL_SOLID;
    rd.CullMode = D3D11_CULL_NONE;
    rd.FrontCounterClockwise = FALSE;
    rd.DepthClipEnable = TRUE;
    rd.ScissorEnable = FALSE;
    rd.MultisampleEnable = FALSE;
    rd.AntialiasedLineEnable = FALSE;
    hr = _d3dDevice->CreateRasterizerState(&rd, _meshRasterizerState.GetAddressOf());
    if (FAILED(hr)) return false;

    // Uniform buffer (b0): viewport size, 16 bytes (float2 + padding).
    D3D11_BUFFER_DESC ubd = {};
    ubd.ByteWidth = 16;
    ubd.Usage = D3D11_USAGE_DYNAMIC;
    ubd.BindFlags = D3D11_BIND_CONSTANT_BUFFER;
    ubd.CPUAccessFlags = D3D11_CPU_ACCESS_WRITE;
    hr = _d3dDevice->CreateBuffer(&ubd, nullptr, _meshUniformBuffer.GetAddressOf());
    if (FAILED(hr)) return false;

    // The glow's shaders compile here (#601), at startup, not at the first
    // selection, where a compile is a stutter (#594).
    EnsureGlowPipeline();
    return true;
}

bool D2DRenderer::EnsureMeshBackBufferRTV() {
    if (_meshBackBufferRTV) return true;
    if (!_d3dDevice || (!_swapChain && !_offscreenTexture)) return false;

    ComPtr<ID3D11Texture2D> backBuffer = _offscreenTexture;
    HRESULT hr = backBuffer ? S_OK : _swapChain->GetBuffer(0, IID_PPV_ARGS(backBuffer.GetAddressOf()));
    if (FAILED(hr) || !backBuffer) return false;

    hr = _d3dDevice->CreateRenderTargetView(backBuffer.Get(), nullptr,
                                            _meshBackBufferRTV.GetAddressOf());
    return SUCCEEDED(hr);
}

bool D2DRenderer::EnsureMeshOffscreenResources(UINT width, UINT height) {
    if (!_d3dDevice || !_d2dContext || width == 0 || height == 0) return false;
    if (_meshOffscreenFailed) return false;

    // One single-sample texture is both what the batch draws into and,
    // wrapped as a D2D bitmap, what the DrawBitmap composite reads. Not
    // multisampled: hardware MSAA here was measured not to be bit-stable
    // (see the comment on the mesh members in D2DRenderer.h). Grow on
    // demand (never shrink) so a brief window resize doesn't churn
    // allocations. The bitmap is at 96 DPI so a DrawBitmap with destRect
    // in target-pixel coords maps 1:1.
    if (_meshTexture && width <= _meshTextureWidth && height <= _meshTextureHeight) return true;

    const UINT w = std::max(width,  _meshTextureWidth);
    const UINT h = std::max(height, _meshTextureHeight);
    auto fail = [this](const char* what, HRESULT hr) {
        fprintf(stderr, "[mesh] %s failed: 0x%08x; falling back to the direct-RTV path\n",
                what, static_cast<unsigned>(hr));
        _meshOffscreenFailed = true;
        return false;
    };

    ComPtr<ID3D11Texture2D> tex;
    D3D11_TEXTURE2D_DESC desc = {};
    desc.Width  = w;
    desc.Height = h;
    desc.MipLevels = 1;
    desc.ArraySize = 1;
    desc.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
    desc.SampleDesc.Count   = 1;
    desc.SampleDesc.Quality = 0;
    desc.Usage = D3D11_USAGE_DEFAULT;
    desc.BindFlags = D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE;
    HRESULT hr = _d3dDevice->CreateTexture2D(&desc, nullptr, tex.GetAddressOf());
    if (FAILED(hr)) return fail("CreateTexture2D", hr);

    ComPtr<ID3D11RenderTargetView> rtv;
    hr = _d3dDevice->CreateRenderTargetView(tex.Get(), nullptr, rtv.GetAddressOf());
    if (FAILED(hr)) return fail("CreateRenderTargetView", hr);

    ComPtr<IDXGISurface> dxgiSurface;
    hr = tex.As(&dxgiSurface);
    if (FAILED(hr)) return fail("QI IDXGISurface", hr);

    // Consumed by DrawBitmap only, so no TARGET option. Premul to match
    // the back-buffer's alpha mode and the (ONE, INV_SRC_ALPHA) blend
    // already produced by the PS.
    D2D1_BITMAP_PROPERTIES1 bmpProps = D2D1::BitmapProperties1(
        D2D1_BITMAP_OPTIONS_NONE,
        D2D1::PixelFormat(DXGI_FORMAT_B8G8R8A8_UNORM,
                          D2D1_ALPHA_MODE_PREMULTIPLIED),
        96.0f, 96.0f);
    ComPtr<ID2D1Bitmap1> bitmap;
    hr = _d2dContext->CreateBitmapFromDxgiSurface(dxgiSurface.Get(), &bmpProps,
                                                  bitmap.GetAddressOf());
    if (FAILED(hr)) return fail("CreateBitmapFromDxgiSurface", hr);

    _meshTexture       = tex;
    _meshRTV           = rtv;
    _meshBitmap        = bitmap;
    _meshTextureWidth  = w;
    _meshTextureHeight = h;
    return true;
}

bool D2DRenderer::EnsureMeshBuffers(UINT wantedVertices, UINT wantedIndices) {
    if (!_d3dDevice) return false;

    if (wantedVertices > _meshVertexCapacity) {
        // Grow to next power of two for amortised reallocation cost.
        UINT cap = _meshVertexCapacity ? _meshVertexCapacity : 256;
        while (cap < wantedVertices) cap *= 2;
        D3D11_BUFFER_DESC vbd = {};
        vbd.ByteWidth = cap * sizeof(MeshVertex);
        vbd.Usage = D3D11_USAGE_DYNAMIC;
        vbd.BindFlags = D3D11_BIND_VERTEX_BUFFER;
        vbd.CPUAccessFlags = D3D11_CPU_ACCESS_WRITE;
        ComPtr<ID3D11Buffer> vb;
        HRESULT hr = _d3dDevice->CreateBuffer(&vbd, nullptr, vb.GetAddressOf());
        if (FAILED(hr)) return false;
        _meshVertexBuffer = vb;
        _meshVertexCapacity = cap;
    }
    if (wantedIndices > _meshIndexCapacity) {
        UINT cap = _meshIndexCapacity ? _meshIndexCapacity : 768;
        while (cap < wantedIndices) cap *= 2;
        D3D11_BUFFER_DESC ibd = {};
        ibd.ByteWidth = cap * sizeof(uint32_t);
        ibd.Usage = D3D11_USAGE_DYNAMIC;
        ibd.BindFlags = D3D11_BIND_INDEX_BUFFER;
        ibd.CPUAccessFlags = D3D11_CPU_ACCESS_WRITE;
        ComPtr<ID3D11Buffer> ib;
        HRESULT hr = _d3dDevice->CreateBuffer(&ibd, nullptr, ib.GetAddressOf());
        if (FAILED(hr)) return false;
        _meshIndexBuffer = ib;
        _meshIndexCapacity = cap;
    }
    return true;
}

void D2DRenderer::FlushMeshBatch() {
    if (_meshBatchVertices.empty()) return;
    // The mesh path does raw D3D11 (OMSetRenderTargets/Draw) then re-enters D2D
    // for the DrawBitmap composite; bracket it in D2D's critical section so it
    // serializes against D2D's internal device-context-state swaps (the crash
    // site for the #417 corruption when a worker-thread pipeline op raced it).
    const auto d3d = _d3dContext.Lock();
    // Attribute the GPU work back to the drawTriAlpha counter — the
    // batch is conceptually the deferred half of every
    // DrawTrianglesWithAlpha call this frame. Without this, mesh flush
    // time would be credited to whichever primitive method triggered
    // the flush (FillRect, DrawText, etc), which is misleading.
    D2D_TIME(drawTriAlpha);

    const size_t vertexCount = _meshBatchVertices.size();
    const size_t indexCount  = _meshBatchIndices.size();
    // Snapshot+reset bbox up front so any early return clears it for
    // the next batch. We need it locally for the DrawBitmap composite.
    const float bMinX = _meshBatchBboxMinX;
    const float bMinY = _meshBatchBboxMinY;
    const float bMaxX = _meshBatchBboxMaxX;
    const float bMaxY = _meshBatchBboxMaxY;
    auto resetBatch = [this]() {
        _meshBatchVertices.clear();
        _meshBatchIndices.clear();
        _meshBatchBboxMinX =  std::numeric_limits<float>::infinity();
        _meshBatchBboxMinY =  std::numeric_limits<float>::infinity();
        _meshBatchBboxMaxX = -std::numeric_limits<float>::infinity();
        _meshBatchBboxMaxY = -std::numeric_limits<float>::infinity();
    };

    // Current D2D target pixel size: the offscreen texture is sized to at
    // least this, so the composite maps it 1:1.
    const D2D1_SIZE_U pxSize = _targetBitmap ? _targetBitmap->GetPixelSize()
                                             : D2D1_SIZE_U{ (UINT)_width, (UINT)_height };
    if (pxSize.width == 0 || pxSize.height == 0) { resetBatch(); return; }

    // Draw offscreen and composite through D2D. If the offscreen target
    // cannot be created, fall back to the direct back-buffer RTV path:
    // same shader/blend, but outside D2D's clips and layers.
    const bool offscreen = EnsureMeshOffscreenResources(pxSize.width, pxSize.height);

    if (!EnsureMeshD3D11Pipeline() ||
        (!offscreen && !EnsureMeshBackBufferRTV()) ||
        !EnsureMeshBuffers(static_cast<UINT>(vertexCount),
                           static_cast<UINT>(indexCount))) {
        // Pipeline/buffer init failed: drop the batch. The FillMesh
        // fallback path inside DrawTrianglesWithAlpha catches the
        // per-call case when EnsureMeshD3D11Pipeline returns false at
        // append time, so reaching this branch means the pipeline was
        // healthy at append but failed at flush (rare; out-of-memory or
        // device-removed).
        resetBatch();
        return;
    }

    D3D11_MAPPED_SUBRESOURCE mapped;
    HRESULT hr = d3d->Map(_meshVertexBuffer.Get(), 0,
                          D3D11_MAP_WRITE_DISCARD, 0, &mapped);
    if (FAILED(hr)) { resetBatch(); return; }
    memcpy(mapped.pData, _meshBatchVertices.data(), vertexCount * sizeof(MeshVertex));
    d3d->Unmap(_meshVertexBuffer.Get(), 0);

    hr = d3d->Map(_meshIndexBuffer.Get(), 0,
                  D3D11_MAP_WRITE_DISCARD, 0, &mapped);
    if (FAILED(hr)) { resetBatch(); return; }
    memcpy(mapped.pData, _meshBatchIndices.data(), indexCount * sizeof(uint32_t));
    d3d->Unmap(_meshIndexBuffer.Get(), 0);

    // Viewport size in physical pixels (matches the RTV). Uploaded per
    // flush rather than per append so resize between draws is respected;
    // in practice it only changes once per Resize().
    hr = d3d->Map(_meshUniformBuffer.Get(), 0,
                  D3D11_MAP_WRITE_DISCARD, 0, &mapped);
    if (FAILED(hr)) { resetBatch(); return; }
    float* uOut = static_cast<float*>(mapped.pData);
    uOut[0] = static_cast<float>(pxSize.width);
    uOut[1] = static_cast<float>(pxSize.height);
    uOut[2] = 0.0f;
    uOut[3] = 0.0f;
    d3d->Unmap(_meshUniformBuffer.Get(), 0);

    // Flush D2D's batched commands so they hit the GPU BEFORE our D3D11
    // work: the target's earlier draws, and the previous batch's
    // DrawBitmap, which reads the offscreen texture we are about to clear.
    // After our Draw, D2D's next call re-binds whatever state it needs;
    // we don't have to restore the D3D11 bindings.
    _d2dContext->Flush();

    // Bind RTV (offscreen texture or back-buffer) and shared shader state.
    ID3D11RenderTargetView* rtv =
        offscreen ? _meshRTV.Get() : _meshBackBufferRTV.Get();
    d3d->OMSetRenderTargets(1, &rtv, nullptr);

    // The batch's box in physical pixels, clamped to the target: the fringe
    // quads' outer vertices sit 0.5-1 px outside the silhouette geometry, so
    // it is padded by 1 px on each side to take in the whole AA ramp. Every
    // pixel the batch draws lies inside it, and it is all the composite
    // below reads back.
    const float targetW = static_cast<float>(pxSize.width);
    const float targetH = static_cast<float>(pxSize.height);
    const float bx0 = std::max(0.0f,     std::floor(bMinX) - 1.0f);
    const float by0 = std::max(0.0f,     std::floor(bMinY) - 1.0f);
    const float bx1 = std::min(targetW,  std::ceil (bMaxX) + 1.0f);
    const float by1 = std::min(targetH,  std::ceil (bMaxY) + 1.0f);

    if (offscreen) {
        // Clear before drawing: the texture still holds the previous batch,
        // and the composite reads this batch's box straight from it, so
        // anything left inside the box would come back as a ghost
        // (mesh-batch-clear.test). Only the box is read, so only the box is
        // cleared (#767): a full ClearRenderTargetView wrote the whole
        // window-sized texture once per batch, several times a frame.
        const float clearColor[4] = { 0.0f, 0.0f, 0.0f, 0.0f };
        ComPtr<ID3D11DeviceContext1> ctx1;
        if (bx1 > bx0 && by1 > by0 && SUCCEEDED(d3d->QueryInterface(IID_PPV_ARGS(ctx1.GetAddressOf())))) {
            const D3D11_RECT box = { static_cast<LONG>(bx0), static_cast<LONG>(by0),
                                     static_cast<LONG>(bx1), static_cast<LONG>(by1) };
            ctx1->ClearView(_meshRTV.Get(), clearColor, &box, 1);
        } else {
            d3d->ClearRenderTargetView(_meshRTV.Get(), clearColor);
        }
    }

    D3D11_VIEWPORT vp = {};
    vp.Width  = static_cast<float>(pxSize.width);
    vp.Height = static_cast<float>(pxSize.height);
    vp.MaxDepth = 1.0f;
    d3d->RSSetViewports(1, &vp);
    d3d->RSSetState(_meshRasterizerState.Get());

    const float blendFactor[4] = {0, 0, 0, 0};
    d3d->OMSetBlendState(_meshBlendState.Get(), blendFactor, 0xffffffff);
    d3d->IASetInputLayout(_meshInputLayout.Get());
    d3d->IASetPrimitiveTopology(D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST);

    UINT stride = sizeof(MeshVertex);
    UINT vbOffset = 0;
    ID3D11Buffer* vb = _meshVertexBuffer.Get();
    d3d->IASetVertexBuffers(0, 1, &vb, &stride, &vbOffset);
    d3d->IASetIndexBuffer(_meshIndexBuffer.Get(), DXGI_FORMAT_R32_UINT, 0);

    d3d->VSSetShader(_meshVS.Get(), nullptr, 0);
    ID3D11Buffer* cb = _meshUniformBuffer.Get();
    d3d->VSSetConstantBuffers(0, 1, &cb);
    d3d->PSSetShader(_meshPS.Get(), nullptr, 0);

    d3d->DrawIndexed(static_cast<UINT>(indexCount), 0, 0);

    if (offscreen) {
        // Unbind the RTV so D2D can read the texture as a bitmap. (D2D
        // will rebind its own state anyway, but explicit unbind is cheap
        // defensive hygiene.)
        ID3D11RenderTargetView* nullRtv = nullptr;
        d3d->OMSetRenderTargets(1, &nullRtv, nullptr);

        // Composite the offscreen bitmap onto the current D2D target 1:1
        // in physical pixels. D2D's transform is currently
        // `_currentTransform * dpiScale`, which maps logical coords into
        // physical pixels: exactly what we DON'T want here, because the
        // bitmap is already in physical coords (we pre-applied
        // finalMatrix per-vertex). Temporarily pin the transform to
        // identity, draw, then restore.
        //
        // We pass an explicit source+dest rect = the batch's padded box
        // (above). DrawBitmap's rasterisation cost is proportional to
        // destRect pixels, so a batch carrying one 22-px icon composites
        // ~22x22 pixels instead of the back-buffer's ~2M; the box was
        // cleared before the draw, so it holds this batch alone.
        //
        // destRect is in D2D coords (here = physical pixels, since the
        // device context is at 96 DPI and the bitmap is at 96 DPI).
        // NEAREST because the bitmap's pixel grid is already aligned
        // to the target's, so no resampling is needed.
        if (bx1 > bx0 && by1 > by0) {
            D2D1_MATRIX_3X2_F prevTransform;
            _d2dContext->GetTransform(&prevTransform);
            _d2dContext->SetTransform(D2D1::Matrix3x2F::Identity());
            D2D1_RECT_F dst = D2D1::RectF(bx0, by0, bx1, by1);
            D2D1_RECT_F src = D2D1::RectF(bx0, by0, bx1, by1);
            _d2dContext->DrawBitmap(_meshBitmap.Get(), &dst, 1.0f,
                                    D2D1_INTERPOLATION_MODE_NEAREST_NEIGHBOR,
                                    &src);
            _d2dContext->SetTransform(prevTransform);
        }
    }

    resetBatch();
}

void D2DRenderer::DrawTrianglesWithAlpha(const float* vertices, const float* alphas, size_t vertexCount,
                                          const uint32_t* indices, size_t indexCount,
                                          const Color& color, float offsetX, float offsetY) {
    D2D_TIME(drawTriAlpha);
    if (vertexCount < 3 || indexCount < 3) return;

    // Preferred path: append into the deferred batch (mirrors how
    // MetalRenderer::DrawTrianglesWithAlpha works). The actual GPU upload
    // + draw call happens once per FlushMeshBatch() — typically a handful
    // of times per frame instead of per icon/connection. Falls back to
    // ID2D1Mesh aliased per-call only if the D3D11 pipeline can't init
    // (driver bug etc), so the app still renders.
    if (EnsureMeshD3D11Pipeline() && EnsureMeshBackBufferRTV()) {
        // CPU-side transform + opacity bake matches what
        // MetalRenderer::DrawTrianglesWithAlpha does — keeps the vertex
        // shader trivial (just pixel-coord → NDC) and lets vertices from
        // multiple calls (each under different transforms) coexist in
        // one batch since they're already in screen space. While
        // transforming we also accumulate this draw's contribution into
        // the per-batch AABB, used at FlushMeshBatch time to bound the
        // DrawBitmap composite.
        auto finalMatrix = _currentTransform * D2D1::Matrix3x2F::Scale(_dpiScale, _dpiScale);
        const float baseA = color.a * _currentOpacity;
        uint32_t baseVertex = static_cast<uint32_t>(_meshBatchVertices.size());
        if (baseVertex == 0) {
            // Initialise the batch-level bbox to +/-inf on the first
            // append; subsequent appends accumulate.
            _meshBatchBboxMinX =  std::numeric_limits<float>::infinity();
            _meshBatchBboxMinY =  std::numeric_limits<float>::infinity();
            _meshBatchBboxMaxX = -std::numeric_limits<float>::infinity();
            _meshBatchBboxMaxY = -std::numeric_limits<float>::infinity();
        }
        _meshBatchVertices.reserve(_meshBatchVertices.size() + vertexCount);
        _meshBatchIndices.reserve(_meshBatchIndices.size() + indexCount);
        for (size_t i = 0; i < vertexCount; ++i) {
            float x = vertices[i * 2]     + offsetX;
            float y = vertices[i * 2 + 1] + offsetY;
            float tx = finalMatrix.m11 * x + finalMatrix.m21 * y + finalMatrix.dx;
            float ty = finalMatrix.m12 * x + finalMatrix.m22 * y + finalMatrix.dy;
            _meshBatchVertices.push_back({
                tx, ty,
                color.r, color.g, color.b, alphas[i] * baseA
            });
            if (tx < _meshBatchBboxMinX) _meshBatchBboxMinX = tx;
            if (ty < _meshBatchBboxMinY) _meshBatchBboxMinY = ty;
            if (tx > _meshBatchBboxMaxX) _meshBatchBboxMaxX = tx;
            if (ty > _meshBatchBboxMaxY) _meshBatchBboxMaxY = ty;
        }
        for (size_t i = 0; i < indexCount; ++i) {
            _meshBatchIndices.push_back(baseVertex + indices[i]);
        }
        _currentStats.drawCalls++;
        _currentStats.drawCallsRegular++;
        _currentStats.totalVertices += static_cast<int>(vertexCount);
        _currentStats.verticesRegular += static_cast<int>(vertexCount);
        _currentStats.totalIndices += static_cast<int>(indexCount);
        _currentStats.primitiveCount += static_cast<int>(indexCount / 3);
        return;
    }

    // Fallback: ID2D1Mesh aliased. No per-vertex alpha but always
    // available. Same code path as 2026-05-18 baseline.
    ComPtr<ID2D1Mesh> mesh;
    HRESULT hr = _d2dContext->CreateMesh(mesh.GetAddressOf());
    if (FAILED(hr)) return;

    ComPtr<ID2D1TessellationSink> sink;
    hr = mesh->Open(sink.GetAddressOf());
    if (FAILED(hr)) return;

    std::vector<D2D1_TRIANGLE> tris;
    tris.reserve(indexCount / 3);
    for (size_t i = 0; i + 2 < indexCount; i += 3) {
        uint32_t i0 = indices[i];
        uint32_t i1 = indices[i + 1];
        uint32_t i2 = indices[i + 2];
        if (i0 >= vertexCount || i1 >= vertexCount || i2 >= vertexCount) continue;

        D2D1_TRIANGLE tri = {
            D2D1::Point2F(vertices[i0 * 2] + offsetX, vertices[i0 * 2 + 1] + offsetY),
            D2D1::Point2F(vertices[i1 * 2] + offsetX, vertices[i1 * 2 + 1] + offsetY),
            D2D1::Point2F(vertices[i2 * 2] + offsetX, vertices[i2 * 2 + 1] + offsetY),
        };
        tris.push_back(tri);
    }

    if (!tris.empty()) {
        sink->AddTriangles(tris.data(), static_cast<UINT32>(tris.size()));
    }
    sink->Close();
    if (tris.empty()) return;

    D2D1_ANTIALIAS_MODE prevAA = _d2dContext->GetAntialiasMode();
    _d2dContext->SetAntialiasMode(D2D1_ANTIALIAS_MODE_ALIASED);
    _brush->SetColor(ApplyOpacity(color));
    _d2dContext->FillMesh(mesh.Get(), _brush.Get());
    _d2dContext->SetAntialiasMode(prevAA);
    (void)alphas;  // unused in fallback path

    _currentStats.drawCalls++;
    _currentStats.drawCallsRegular++;
    _currentStats.totalVertices += static_cast<int>(vertexCount);
    _currentStats.verticesRegular += static_cast<int>(vertexCount);
    _currentStats.totalIndices += static_cast<int>(indexCount);
    _currentStats.primitiveCount += static_cast<int>(tris.size());
}

bool D2DRenderer::CaptureScreenshot(const std::string& path) {
    if (!_d2dContext) return false;

    // Prefer the readback mirror. The swap chain is FLIP_DISCARD, so
    // _targetBitmap is UNDEFINED after Present() (returns garbage / zeros);
    // EndFrame mirrors the drawn pixels into _readbackBitmap when a readback
    // was requested, which forceRender() does before screenshot / readPixel.
    // Mirror ReadPixel's source selection; fall back to _targetBitmap only for
    // a mid-frame capture before any Present.
    ComPtr<ID2D1Bitmap1> bitmap = _readbackBitmap ? _readbackBitmap : _targetBitmap;
    if (!bitmap) return false;

    D2D1_SIZE_U size = bitmap->GetPixelSize();
    UINT width = size.width;
    UINT height = size.height;

    // Create a CPU-readable bitmap to copy to
    D2D1_BITMAP_PROPERTIES1 props = {};
    props.pixelFormat = bitmap->GetPixelFormat();
    props.dpiX = 96.0f;
    props.dpiY = 96.0f;
    props.bitmapOptions = D2D1_BITMAP_OPTIONS_CPU_READ | D2D1_BITMAP_OPTIONS_CANNOT_DRAW;

    ComPtr<ID2D1Bitmap1> cpuBitmap;
    HRESULT hr = _d2dContext->CreateBitmap(size, nullptr, 0, props, cpuBitmap.GetAddressOf());
    if (FAILED(hr)) return false;

    // Copy from GPU to CPU bitmap
    D2D1_POINT_2U destPoint = {0, 0};
    D2D1_RECT_U srcRect = {0, 0, width, height};
    hr = cpuBitmap->CopyFromBitmap(&destPoint, bitmap.Get(), &srcRect);
    if (FAILED(hr)) return false;

    // Map the bitmap to access pixels
    D2D1_MAPPED_RECT mapped;
    hr = cpuBitmap->Map(D2D1_MAP_OPTIONS_READ, &mapped);
    if (FAILED(hr)) return false;

    // This thread's WIC factory (WicFactory.h)
    ComPtr<IWICImagingFactory> wicFactory = ThreadWicFactory();
    if (!wicFactory) {
        cpuBitmap->Unmap();
        return false;
    }

    // Create a WIC bitmap from the pixel data
    ComPtr<IWICBitmap> wicBitmap;
    hr = wicFactory->CreateBitmapFromMemory(width, height, GUID_WICPixelFormat32bppBGRA,
                                            mapped.pitch, height * mapped.pitch,
                                            mapped.bits, wicBitmap.GetAddressOf());
    cpuBitmap->Unmap();
    if (FAILED(hr)) return false;

    // Create a file stream
    ComPtr<IWICStream> stream;
    hr = wicFactory->CreateStream(stream.GetAddressOf());
    if (FAILED(hr)) return false;

    const std::wstring wpath = OsWidePath(path);  // \\?\ past MAX_PATH (#952)

    hr = stream->InitializeFromFilename(wpath.c_str(), GENERIC_WRITE);
    if (FAILED(hr)) return false;

    // Create PNG encoder
    ComPtr<IWICBitmapEncoder> encoder;
    hr = wicFactory->CreateEncoder(GUID_ContainerFormatPng, nullptr, encoder.GetAddressOf());
    if (FAILED(hr)) return false;

    hr = encoder->Initialize(stream.Get(), WICBitmapEncoderNoCache);
    if (FAILED(hr)) return false;

    // Create frame
    ComPtr<IWICBitmapFrameEncode> frame;
    hr = encoder->CreateNewFrame(frame.GetAddressOf(), nullptr);
    if (FAILED(hr)) return false;

    hr = frame->Initialize(nullptr);
    if (FAILED(hr)) return false;

    hr = frame->SetSize(width, height);
    if (FAILED(hr)) return false;

    WICPixelFormatGUID format = GUID_WICPixelFormat32bppBGRA;
    hr = frame->SetPixelFormat(&format);
    if (FAILED(hr)) return false;

    hr = frame->WriteSource(wicBitmap.Get(), nullptr);
    if (FAILED(hr)) return false;

    hr = frame->Commit();
    if (FAILED(hr)) return false;

    hr = encoder->Commit();
    if (FAILED(hr)) return false;

    return true;
}

bool D2DRenderer::ReadPixel(int x, int y, uint8_t* rgba) {
    // Logical point -> the physical pixel at its top-left.
    return ReadDevicePixel(static_cast<int>(x * _dpiScale), static_cast<int>(y * _dpiScale), rgba);
}

bool D2DRenderer::ReadbackFrame(std::vector<uint8_t>& bgra, int& width, int& height) {
    // The side-buffer mirror EndFrame filled (see ReadDevicePixel): after
    // Present + FLIP_DISCARD the back buffer itself is undefined.
    if (!_d2dContext || !_readbackBitmap) return false;
    ID2D1Bitmap1* src = _readbackBitmap.Get();
    const D2D1_SIZE_U size = src->GetPixelSize();
    D2D1_BITMAP_PROPERTIES1 props = {};
    props.pixelFormat = src->GetPixelFormat();
    props.dpiX = 96.0f;
    props.dpiY = 96.0f;
    props.bitmapOptions = D2D1_BITMAP_OPTIONS_CPU_READ | D2D1_BITMAP_OPTIONS_CANNOT_DRAW;
    ComPtr<ID2D1Bitmap1> cpuBitmap;
    if (FAILED(_d2dContext->CreateBitmap(size, nullptr, 0, props, cpuBitmap.GetAddressOf()))) return false;
    const D2D1_POINT_2U destPoint = {0, 0};
    const D2D1_RECT_U srcRect = {0, 0, size.width, size.height};
    if (FAILED(cpuBitmap->CopyFromBitmap(&destPoint, src, &srcRect))) return false;
    D2D1_MAPPED_RECT mapped;
    if (FAILED(cpuBitmap->Map(D2D1_MAP_OPTIONS_READ, &mapped))) return false;
    width = static_cast<int>(size.width);
    height = static_cast<int>(size.height);
    const size_t rowBytes = static_cast<size_t>(size.width) * 4;
    bgra.resize(rowBytes * size.height);
    for (UINT32 y = 0; y < size.height; y++) {
        memcpy(bgra.data() + y * rowBytes, mapped.bits + static_cast<size_t>(y) * mapped.pitch, rowBytes);
    }
    cpuBitmap->Unmap();
    return true;
}

bool D2DRenderer::ReadDevicePixel(int px, int py, uint8_t* rgba) {
    if (!_d2dContext) return false;

    // Prefer the side-buffer mirror when EndFrame populated one this frame.
    // After Present + FLIP_DISCARD the back buffer is undefined; the mirror
    // preserves what was actually drawn so JS tests / capture see stable
    // pixels. Falls back to _targetBitmap for the rare case ReadPixel runs
    // mid-frame (before EndFrame) or before any readback was requested.
    ID2D1Bitmap1* src = _readbackBitmap ? _readbackBitmap.Get() : _targetBitmap.Get();
    if (!src) return false;

    D2D1_SIZE_U size = src->GetPixelSize();
    if (px < 0 || px >= (int)size.width || py < 0 || py >= (int)size.height) {
        return false;
    }

    // Create a 1x1 CPU-readable bitmap
    D2D1_BITMAP_PROPERTIES1 props = {};
    props.pixelFormat = src->GetPixelFormat();
    props.dpiX = 96.0f;
    props.dpiY = 96.0f;
    props.bitmapOptions = D2D1_BITMAP_OPTIONS_CPU_READ | D2D1_BITMAP_OPTIONS_CANNOT_DRAW;

    D2D1_SIZE_U pixelSize = {1, 1};
    ComPtr<ID2D1Bitmap1> cpuBitmap;
    HRESULT hr = _d2dContext->CreateBitmap(pixelSize, nullptr, 0, props, cpuBitmap.GetAddressOf());
    if (FAILED(hr)) return false;

    // Copy single pixel
    D2D1_POINT_2U destPoint = {0, 0};
    D2D1_RECT_U srcRect = {(UINT32)px, (UINT32)py, (UINT32)(px + 1), (UINT32)(py + 1)};
    hr = cpuBitmap->CopyFromBitmap(&destPoint, src, &srcRect);
    if (FAILED(hr)) return false;

    // Map and read
    D2D1_MAPPED_RECT mapped;
    hr = cpuBitmap->Map(D2D1_MAP_OPTIONS_READ, &mapped);
    if (FAILED(hr)) return false;

    // BGRA format - convert to RGBA
    rgba[0] = mapped.bits[2];  // R
    rgba[1] = mapped.bits[1];  // G
    rgba[2] = mapped.bits[0];  // B
    rgba[3] = mapped.bits[3];  // A

    cpuBitmap->Unmap();
    return true;
}

// Real implementation: D2D bitmaps don't expose their pixel data directly,
// so we route through a CPU-readable staging bitmap (same pattern as the
// existing ReadPixel above). Used by gpu.readbackTexture (tests + paint
// roundtrip), TextureRegistry::ExportTextureToFile, and the snapshot path.
namespace {

// IEEE 754 half -> float (handles subnormals / inf / NaN). Local bit-twiddle so
// the readback path doesn't pull in DirectXMath just for the conversion.
inline float HalfToFloat(uint16_t h) {
    const uint32_t sign = static_cast<uint32_t>(h & 0x8000u) << 16;
    uint32_t exp = (h >> 10) & 0x1Fu;
    uint32_t mant = h & 0x3FFu;
    uint32_t bits;
    if (exp == 0) {
        if (mant == 0) {
            bits = sign;  // signed zero
        } else {
            // Subnormal half: renormalize into float's exponent range.
            exp = 127 - 15 + 1;
            while (!(mant & 0x400u)) { mant <<= 1; --exp; }
            mant &= 0x3FFu;
            bits = sign | (exp << 23) | (mant << 13);
        }
    } else if (exp == 31) {
        bits = sign | 0x7F800000u | (mant << 13);  // inf / NaN
    } else {
        bits = sign | ((exp - 15 + 127) << 23) | (mant << 13);
    }
    float out;
    std::memcpy(&out, &bits, sizeof(out));
    return out;
}

inline uint8_t FloatToByteClamped(float v) {
    v = v < 0.0f ? 0.0f : (v > 1.0f ? 1.0f : v);
    return static_cast<uint8_t>(v * 255.0f + 0.5f);
}

}  // namespace

// A CPU-readable copy of `src`, mapped: a staging bitmap with CPU-read
// access (CANNOT_DRAW is required alongside CPU_READ, D2D rejects the
// combination otherwise). The caller unmaps `cpuBitmap`.
static bool MapBitmapForCPURead(ID2D1DeviceContext* ctx, ID2D1Bitmap1* src, int width, int height,
                                ComPtr<ID2D1Bitmap1>& cpuBitmap, D2D1_MAPPED_RECT& mapped,
                                D2D1_PIXEL_FORMAT& srcFormat) {
    D2D1_SIZE_U srcSize = src->GetPixelSize();
    if (static_cast<int>(srcSize.width) != width ||
        static_cast<int>(srcSize.height) != height) {
        return false;
    }
    srcFormat = src->GetPixelFormat();
    D2D1_BITMAP_PROPERTIES1 props = {};
    props.pixelFormat = srcFormat;
    props.dpiX = 96.0f;
    props.dpiY = 96.0f;
    props.bitmapOptions = D2D1_BITMAP_OPTIONS_CPU_READ | D2D1_BITMAP_OPTIONS_CANNOT_DRAW;

    HRESULT hr = ctx->CreateBitmap(srcSize, nullptr, 0, props, &cpuBitmap);
    if (FAILED(hr)) return false;

    D2D1_POINT_2U destPoint = {0, 0};
    hr = cpuBitmap->CopyFromBitmap(&destPoint, src, nullptr);
    if (FAILED(hr)) return false;

    hr = cpuBitmap->Map(D2D1_MAP_OPTIONS_READ, &mapped);
    return SUCCEEDED(hr);
}

bool D2DRenderer::ReadTextureDataFloat(void* texture, int width, int height, float* out) {
    if (!_d2dContext || !texture || !out || width <= 0 || height <= 0) return false;
    ComPtr<ID2D1Bitmap1> cpuBitmap;
    D2D1_MAPPED_RECT mapped;
    D2D1_PIXEL_FORMAT srcFormat;
    if (!MapBitmapForCPURead(_d2dContext.Get(), static_cast<ID2D1Bitmap1*>(texture), width, height,
                             cpuBitmap, mapped, srcFormat)) {
        return false;
    }
    // Float formats exactly; 8-bit ones as byte / 255, BGRA swapped to RGBA
    // (IRenderer::ReadTextureDataFloat, the same as MetalRenderer's).
    bool ok = true;
    for (int y = 0; y < height && ok; ++y) {
        const uint8_t* row = mapped.bits + static_cast<size_t>(y) * mapped.pitch;
        float* dst = out + static_cast<size_t>(y) * width * 4;
        switch (srcFormat.format) {
            case DXGI_FORMAT_R16G16B16A16_FLOAT: {
                const uint16_t* half = reinterpret_cast<const uint16_t*>(row);
                for (int i = 0; i < width * 4; ++i) dst[i] = HalfToFloat(half[i]);
                break;
            }
            case DXGI_FORMAT_R32G32B32A32_FLOAT:
                memcpy(dst, row, static_cast<size_t>(width) * 16);
                break;
            case DXGI_FORMAT_R8G8B8A8_UNORM:
            case DXGI_FORMAT_B8G8R8A8_UNORM: {
                const bool bgra = srcFormat.format == DXGI_FORMAT_B8G8R8A8_UNORM;
                for (int x = 0; x < width; ++x) {
                    dst[x * 4 + 0] = row[x * 4 + (bgra ? 2 : 0)] / 255.0f;
                    dst[x * 4 + 1] = row[x * 4 + 1] / 255.0f;
                    dst[x * 4 + 2] = row[x * 4 + (bgra ? 0 : 2)] / 255.0f;
                    dst[x * 4 + 3] = row[x * 4 + 3] / 255.0f;
                }
                break;
            }
            default:
                ok = false;
        }
    }
    cpuBitmap->Unmap();
    return ok;
}

bool D2DRenderer::ReadTextureData(void* texture, int width, int height, uint8_t* pixelData) {
    if (!_d2dContext || !texture || !pixelData || width <= 0 || height <= 0) return false;

    ComPtr<ID2D1Bitmap1> cpuBitmap;
    D2D1_MAPPED_RECT mapped;
    D2D1_PIXEL_FORMAT srcFormat;
    if (!MapBitmapForCPURead(_d2dContext.Get(), static_cast<ID2D1Bitmap1*>(texture), width, height,
                             cpuBitmap, mapped, srcFormat)) {
        return false;
    }

    // Source format is BGRA8_UNORM (legacy D2D-only bitmaps), RGBA8_UNORM
    // (compute-capable bitmaps from AllocComputeBitmap, #162), or a float
    // format (#429/#430 data intermediates: R16G16B16A16_FLOAT height ramps,
    // R32G32B32A32_FLOAT AEDT seeds). 8-bit formats return raw stored bytes —
    // matching MetalRenderer (which uses `[tex getBytes:...]` with no
    // transform). For PREMULTIPLIED bitmaps (the default for D2D/D3D11
    // compute output) callers receive premul RGBA; for IGNORE/STRAIGHT
    // bitmaps they receive what was stored. Channel-swap only for BGRA.
    // Float formats CONVERT to 8-bit with clamp — readback / export / node
    // thumbnails are display/verify reads, so the 8-bit round is acceptable
    // (mirrors MetalRenderer's ReadTexelsFormatAware, #429); the precise
    // path is the GPU-to-GPU chain that never routes through here.
    // Callers that need straight alpha un-premultiply themselves
    // (`ExportTextureToFile`, Canvas pull buffer, etc.) — see #206 for why
    // the alignment with Mac matters.
    if (srcFormat.format == DXGI_FORMAT_R16G16B16A16_FLOAT) {
        for (int y = 0; y < height; ++y) {
            const uint16_t* srcRow = reinterpret_cast<const uint16_t*>(
                mapped.bits + static_cast<size_t>(y) * mapped.pitch);
            uint8_t* dstRow = pixelData + static_cast<size_t>(y) * width * 4;
            for (int i = 0; i < width * 4; ++i) {
                dstRow[i] = FloatToByteClamped(HalfToFloat(srcRow[i]));
            }
        }
    } else if (srcFormat.format == DXGI_FORMAT_R32G32B32A32_FLOAT) {
        for (int y = 0; y < height; ++y) {
            const float* srcRow = reinterpret_cast<const float*>(
                mapped.bits + static_cast<size_t>(y) * mapped.pitch);
            uint8_t* dstRow = pixelData + static_cast<size_t>(y) * width * 4;
            for (int i = 0; i < width * 4; ++i) {
                dstRow[i] = FloatToByteClamped(srcRow[i]);
            }
        }
    } else {
        const bool isBGRA = (srcFormat.format == DXGI_FORMAT_B8G8R8A8_UNORM);
        for (int y = 0; y < height; ++y) {
            const uint8_t* srcRow = mapped.bits + static_cast<size_t>(y) * mapped.pitch;
            uint8_t* dstRow = pixelData + static_cast<size_t>(y) * width * 4;
            for (int x = 0; x < width; ++x) {
                uint8_t c0 = srcRow[x * 4 + 0];
                uint8_t c1 = srcRow[x * 4 + 1];
                uint8_t c2 = srcRow[x * 4 + 2];
                uint8_t a  = srcRow[x * 4 + 3];
                dstRow[x * 4 + 0] = isBGRA ? c2 : c0;
                dstRow[x * 4 + 1] = c1;
                dstRow[x * 4 + 2] = isBGRA ? c0 : c2;
                dstRow[x * 4 + 3] = a;
            }
        }
    }

    cpuBitmap->Unmap();
    return true;
}

// First HLSL compute kernel (#162 infrastructure proof). Allocates a
// compute-capable RGBA8 bitmap and clears it via a 1-line CS, exercising
// the full pipeline: D3DCompile → ID3D11ComputeShader cache → UAV
// creation → CSSetUnorderedAccessViews → Dispatch.
//
// The CPU fallback (D2D Clear() through SetTarget/BeginDraw) is the
// branch taken when the compute path fails to compile/dispatch — keeps
// callers like Canvas::AddLayer working even if a future D3D driver
// rejects the shader.
namespace {

// Round-HALF-UP pre-rounding for RGBA8 UNORM stores. On D3D11 GPUs the
// implicit UNORM tie-break for exactly 0.5 lands on byte 127, while Metal
// rounds half up. Pre-rounding to an exact N/255 float removes the
// ambiguity at the GPU's UNORM conversion — feed it N/255 and every GPU
// stores byte N unambiguously. The kernel becomes platform-independent at
// the byte level, which matters for a paint app where strokes accumulate
// over hundreds of UNORM round-trips per minute and Mac↔Windows `.mage`
// portability otherwise silently drifts. See #206 for the original
// investigation.
//
// WAS round-half-to-EVEN until #574, and that was the wrong mode. Metal's
// store was measured directly on Mac — exact .5 values written straight to
// an RGBA8 target, nothing between them and the store conversion:
//
//     input   126.5  127.5  128.5    0.5  254.5
//     Metal     127    128    129      1    255     <- half up
//     to-even   126    128    128      0    254
//
// Half-to-even matched Metal at 127.5 and NOWHERE ELSE. 127.5 is also the
// only tie #206 cites, and it is the one case where the two modes are
// indistinguishable — so the mode was inferred from the single sample that
// could not reveal it, and this helper then MANUFACTURED a divergence at
// every even-floor tie, in the opposite direction to its purpose.
//
// The mechanism #206 identified is sound and is kept: pre-round so the
// GPU's own tie-break never fires. Only the mode changed. Prepended at compile time to
// every kernel that writes to RGBA8 UNORM (clear / blend / blit / future
// compositeLayers).
constexpr const char* kUNORMRoundHLSL = R"hlsl(
float4 roundHalfUpUNORM(float4 v) {
    float4 x = saturate(v) * 255.0;
    float4 f = floor(x);
    float4 up = step(0.5, x - f);   // 1 iff frac >= 0.5
    return (f + up) / 255.0;
}
// u0's write: Metal's half-up store on 8-bit, the float as it is on 16F / 32F
// (MAGERIE_U0_FLOAT, from WithUavTypes; docs/windows/compute-kernels.md).
#ifdef MAGERIE_U0_FLOAT
float4 roundForU0(float4 v) { return v; }
#else
float4 roundForU0(float4 v) { return roundHalfUpUNORM(v); }
#endif
)hlsl";

constexpr const char* kClearTextureHLSL = R"hlsl(
RWTexture2D<float4> OutTex : register(u0);

cbuffer Params : register(b0) {
    float4 ClearColor;   // straight RGBA; we premultiply below
    uint   Width;
    uint   Height;
    uint   _pad0;
    uint   _pad1;
};

[numthreads(8, 8, 1)]
void csMain(uint3 gid : SV_DispatchThreadID) {
    if (gid.x >= Width || gid.y >= Height) return;
    float4 c = ClearColor;
    c.rgb *= c.a;  // D2D bitmap is premultiplied
    OutTex[gid.xy] = roundHalfUpUNORM(c);
}
)hlsl";

struct ClearTextureParams {
    float r, g, b, a;
    uint32_t width, height, _pad0, _pad1;
};
static_assert(sizeof(ClearTextureParams) % 16 == 0,
              "ClearTextureParams must be 16-byte aligned for cbuffer upload");

}  // namespace

bool D2DRenderer::TryComputeClear(ID2D1Bitmap1* bitmap, float r, float g, float b, float a) {
    if (!bitmap) return false;
    const D2D1_SIZE_U size = bitmap->GetPixelSize();
    const ClearTextureParams params{ r, g, b, a, size.width, size.height, 0u, 0u };
    return RunCompute({ .hlsl = std::string(kUNORMRoundHLSL) + kClearTextureHLSL, .entry = "csMain", .out = { bitmap } },
                      params, int(size.width), int(size.height));
}

// BlendTextures + BlendTexturesRegion (HLSL, #162)
//
// Direct port of MetalRenderer.mm's `blendTextures` and
// `blendTexturesRegion` kernels with all 23 blend modes + W3C non-
// separable (hue / saturation / color / luminosity). The full helper
// library is shared between both entry points — same source string,
// compiled twice with different entry-point names, two cached pipelines.
//
// Compute requires both base/top to be SRV-capable and output (or dest,
// for the region variant) to be UAV-capable. Caller falls back to the
// existing CPU `BlendOver` path otherwise — typically because one input
// is a WIC-loaded BGRA8 bitmap without the BIND_SHADER_RESOURCE flag.
namespace {

// Shared blend-mode + composite helpers — prepended to every kernel
// source that performs RGBA composition. Issue #193 Wave E #14 lifted
// these out of two near-identical copies (kBlendTexturesHLSL and
// kBlitTextureHLSL) so a future blend kernel doesn't add a third.
// D3DCompile doesn't traverse `#include`; we std::string-concatenate
// at shader-build time so each kernel's source-hash cache key remains
// unique while the helpers live in exactly one place.
constexpr const char* kBlendHelpersHLSL = R"hlsl(
// --- per-channel separable blend helpers ---------------------------------

float overlayChannel(float base, float blend) {
    return (base < 0.5)
        ? 2.0 * base * blend
        : 1.0 - 2.0 * (1.0 - base) * (1.0 - blend);
}

float softLightChannel(float base, float blend) {
    if (blend <= 0.5) {
        return base - (1.0 - 2.0 * blend) * base * (1.0 - base);
    }
    float d = (base <= 0.25)
        ? ((16.0 * base - 12.0) * base + 4.0) * base
        : sqrt(base);
    return base + (2.0 * blend - 1.0) * (d - base);
}

float hardLightChannel(float base, float blend) {
    return (blend < 0.5)
        ? 2.0 * base * blend
        : 1.0 - 2.0 * (1.0 - base) * (1.0 - blend);
}

float colorDodgeChannel(float base, float blend) {
    if (base <= 0.0) return 0.0;
    if (blend >= 1.0) return 1.0;
    return min(1.0, base / (1.0 - blend));
}

float colorBurnChannel(float base, float blend) {
    if (base >= 1.0) return 1.0;
    if (blend <= 0.0) return 0.0;
    return 1.0 - min(1.0, (1.0 - base) / blend);
}

float vividLightChannel(float base, float blend) {
    return (blend <= 0.5)
        ? colorBurnChannel(base, 2.0 * blend)
        : colorDodgeChannel(base, 2.0 * (blend - 0.5));
}

float linearLightChannel(float base, float blend) {
    return clamp(base + 2.0 * blend - 1.0, 0.0, 1.0);
}

float pinLightChannel(float base, float blend) {
    return (blend <= 0.5)
        ? min(base, 2.0 * blend)
        : max(base, 2.0 * blend - 1.0);
}

// --- W3C non-separable helpers ------------------------------------------

float lumW3C(float3 c) {
    return 0.299 * c.r + 0.587 * c.g + 0.114 * c.b;
}

// l lies between n and x, so l == n (or x == l) means every channel is
// already l: leave c alone, the limit of the division. Unguarded it is 0/0,
// a NaN that composite() carries even through a fully transparent top and
// the store turns into black (#802). Same guard in MetalRenderer.mm.
float3 clipColor(float3 c) {
    float l = lumW3C(c);
    float n = min(c.r, min(c.g, c.b));
    float x = max(c.r, max(c.g, c.b));
    if (n < 0.0 && l > n)  c = l + (c - l) * l / (l - n);
    if (x > 1.0 && x > l)  c = l + (c - l) * (1.0 - l) / (x - l);
    return c;
}

float3 setLum(float3 c, float l) {
    float d = l - lumW3C(c);
    return clipColor(c + d);
}

float satW3C(float3 c) {
    return max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b));
}

float3 setSat(float3 c, float s) {
    float cmin = min(c.r, min(c.g, c.b));
    float cmax = max(c.r, max(c.g, c.b));
    if (cmax == cmin) return float3(0.0, 0.0, 0.0);
    return (c - cmin) * s / (cmax - cmin);
}

// --- blend-mode dispatch (matches MSL applyBlendMode 1-22) --------------

float3 applyBlendMode(float3 trueBase, float3 trueTop, int mode) {
    if (mode == 1)  return trueBase * trueTop;                                          // multiply
    if (mode == 2)  return 1.0 - (1.0 - trueBase) * (1.0 - trueTop);                    // screen
    if (mode == 3)  return float3(overlayChannel(trueBase.r, trueTop.r),
                                   overlayChannel(trueBase.g, trueTop.g),
                                   overlayChannel(trueBase.b, trueTop.b));              // overlay
    if (mode == 4)  return clamp(trueBase + trueTop, 0.0, 1.0);                         // add
    if (mode == 5)  return clamp(trueBase - trueTop, 0.0, 1.0);                         // subtract
    if (mode == 7)  return float3(softLightChannel(trueBase.r, trueTop.r),
                                   softLightChannel(trueBase.g, trueTop.g),
                                   softLightChannel(trueBase.b, trueTop.b));            // soft light
    if (mode == 8)  return float3(hardLightChannel(trueBase.r, trueTop.r),
                                   hardLightChannel(trueBase.g, trueTop.g),
                                   hardLightChannel(trueBase.b, trueTop.b));            // hard light
    if (mode == 9)  return float3(colorDodgeChannel(trueBase.r, trueTop.r),
                                   colorDodgeChannel(trueBase.g, trueTop.g),
                                   colorDodgeChannel(trueBase.b, trueTop.b));           // color dodge
    if (mode == 10) return float3(colorBurnChannel(trueBase.r, trueTop.r),
                                   colorBurnChannel(trueBase.g, trueTop.g),
                                   colorBurnChannel(trueBase.b, trueTop.b));            // color burn
    if (mode == 11) return min(trueBase, trueTop);                                      // darken
    if (mode == 12) return max(trueBase, trueTop);                                      // lighten
    if (mode == 13) return abs(trueBase - trueTop);                                     // difference
    if (mode == 14) return trueBase + trueTop - 2.0 * trueBase * trueTop;               // exclusion
    if (mode == 15) return setLum(setSat(trueTop, satW3C(trueBase)), lumW3C(trueBase)); // hue
    if (mode == 16) return setLum(setSat(trueBase, satW3C(trueTop)), lumW3C(trueBase)); // saturation
    if (mode == 17) return setLum(trueTop, lumW3C(trueBase));                           // color
    if (mode == 18) return setLum(trueBase, lumW3C(trueTop));                           // luminosity
    if (mode == 19) return float3(vividLightChannel(trueBase.r, trueTop.r),
                                   vividLightChannel(trueBase.g, trueTop.g),
                                   vividLightChannel(trueBase.b, trueTop.b));           // vivid light
    if (mode == 20) return float3(linearLightChannel(trueBase.r, trueTop.r),
                                   linearLightChannel(trueBase.g, trueTop.g),
                                   linearLightChannel(trueBase.b, trueTop.b));          // linear light
    if (mode == 21) return float3(pinLightChannel(trueBase.r, trueTop.r),
                                   pinLightChannel(trueBase.g, trueTop.g),
                                   pinLightChannel(trueBase.b, trueTop.b));             // pin light
    if (mode == 22) return clamp(trueBase + trueTop - 1.0, 0.0, 1.0);                   // linear burn
    return trueTop;
}

// `base` and `top` are premultiplied RGBA, opacity already folded into `top`.
// Mirrors MSL `blendTextures` body — Normal / Erase fast paths plus the
// general "unpremul → blend → recomposite with W3C source-over fallback".
float4 composite(float4 base, float4 top, int mode) {
    if (mode == 0) {
        return float4(top.rgb + base.rgb * (1.0 - top.a),
                       top.a + base.a * (1.0 - top.a));
    }
    if (mode == 6) {
        return base * (1.0 - top.a);
    }
    float3 trueBase = base.a > 0.001 ? base.rgb / base.a : float3(0.0, 0.0, 0.0);
    float3 trueTop  = top.a  > 0.001 ? top.rgb  / top.a  : float3(0.0, 0.0, 0.0);
    float3 blended  = applyBlendMode(trueBase, trueTop, mode);

    // W3C source-over fallback: where base is transparent, the source
    // color comes through un-blended.
    float3 compBlend = trueTop * (1.0 - base.a) + blended * base.a;
    float  outA     = top.a + base.a * (1.0 - top.a);
    float3 outRGB   = compBlend * top.a + base.rgb * (1.0 - top.a);
    return float4(outRGB, outA);
}
)hlsl";

constexpr const char* kBlendTexturesHLSL = R"hlsl(
Texture2D<float4>    BaseTex : register(t0);
Texture2D<float4>    TopTex  : register(t1);
Texture2D<float4>    MaskTex : register(t2);  // csBlendTexturesMasked only
RWTexture2D<float4>  RWDst   : register(u0);

cbuffer Params : register(b0) {
    int   BlendMode;
    float Opacity;
    uint  Width;     // BlendTextures: output dims. Region: dest dims.
    uint  Height;
    int   OriginX;   // BlendTexturesRegion only: top-left of write rect.
    int   OriginY;
    uint  RegionW;   // BlendTexturesRegion only: rect dimensions.
    uint  RegionH;
    // Aliasing flags (region kernel only): D3D11 disallows binding the
    // same resource as UAV and SRV in one dispatch. When `base` or `top`
    // is the same texture as `dest`, the C++ side leaves the SRV slot
    // null and sets the matching flag so the kernel reads from RWDst.
    uint  BaseIsDest;
    uint  TopIsDest;
    int   MaskMode;  // csBlendTexturesMasked: 0=clip, 1=alphaLock, 2=clip by the mask's luma.
    uint  _pad1;
};

// Blend-mode + composite helpers live in kBlendHelpersHLSL (above) and
// are std::string-prepended to this kernel source at GetOrCompileComputeShader
// time. Adding a new kernel that uses applyBlendMode / composite should
// concatenate the same prelude — see the kBlitTextureHLSL caller below.

// Entry: full-rect blend, fresh output texture.
[numthreads(8, 8, 1)]
void csBlendTextures(uint3 gid : SV_DispatchThreadID) {
    if (gid.x >= Width || gid.y >= Height) return;
    float4 base = BaseTex.Load(int3(gid.xy, 0));
    float4 top  = TopTex.Load(int3(gid.xy, 0));
    top *= Opacity;
    RWDst[gid.xy] = roundForU0(composite(base, top, BlendMode));
}

// Entry: in-place region blend onto dest. Grid is (regionW, regionH);
// pixel = origin + gid.
[numthreads(8, 8, 1)]
void csBlendTexturesRegion(uint3 gid : SV_DispatchThreadID) {
    if (gid.x >= RegionW || gid.y >= RegionH) return;
    int2 pixel = int2(OriginX, OriginY) + int2(gid.xy);
    if (pixel.x < 0 || pixel.y < 0 ||
        uint(pixel.x) >= Width || uint(pixel.y) >= Height) return;
    // Aliased reads (base/top == dest): pull from the RW resource
    // instead of the (unbound) SRV, since D3D11 disallows the same
    // texture as UAV + SRV in one dispatch.
    float4 base = (BaseIsDest != 0)
        ? RWDst[uint2(pixel)]
        : BaseTex.Load(int3(pixel, 0));
    float4 top  = (TopIsDest != 0)
        ? RWDst[uint2(pixel)]
        : TopTex.Load(int3(pixel, 0));
    top *= Opacity;
    RWDst[pixel] = roundForU0(composite(base, top, BlendMode));
}

// Entry: blend(base, top) into fresh output, masked by MaskTex.a.
//   MaskMode 0 = clip: lerp(base, blendResult, maskA). Where mask is 0,
//     the base passes through; where mask is 1, the blend takes over.
//   MaskMode 1 = alphaLock: unpremultiply the blend, then re-premultiply
//     with mask.a. The output alpha is locked to the mask, so strokes
//     can't expand the layer's transparent region. When the blend is
//     fully transparent (e.g. erase mode), fall back to the base colour
//     — alphaLock means the pixel can't be erased.
// The mask's weight: its alpha, or its luma for MaskMode 2 (Blend's Mask; Metal's maskWeight).
float maskWeight(float4 m) { return MaskMode == 2 ? dot(m.rgb, float3(0.299, 0.587, 0.114)) : m.a; }
// One masked-blend pixel, before the store's rounding: shared by every
// masked entry so they write the same bytes for the same base, top and mask
// (#452; the twin of MetalRenderer.mm's blendMaskedPixel).
float4 blendMaskedPixel(float4 base, float4 top, float maskA) {
    top *= Opacity;
    float4 blendResult = composite(base, top, BlendMode);
    if (MaskMode != 1) return lerp(base, blendResult, maskA);
    float3 straightRGB = blendResult.a > 0.001
        ? blendResult.rgb / blendResult.a
        : (base.a > 0.001 ? base.rgb / base.a : float3(0.0, 0.0, 0.0));
    return float4(straightRGB * maskA, maskA);
}

// Region form (live-preview wash blur): writes only the OriginX/Y +
// RegionW/H rect of RWDst; other pixels are untouched.
[numthreads(8, 8, 1)]
void csBlendTexturesMaskedRegion(uint3 tid : SV_DispatchThreadID) {
    if (tid.x >= RegionW || tid.y >= RegionH) return;
    uint3 gid = uint3(tid.x + uint(OriginX), tid.y + uint(OriginY), 0u);
    if (gid.x >= Width || gid.y >= Height) return;
    float4 base = BaseTex.Load(int3(gid.xy, 0));
    float4 top  = TopTex.Load(int3(gid.xy, 0));
    float maskA = maskWeight(MaskTex.Load(int3(gid.xy, 0)));
    RWDst[gid.xy] = roundForU0(blendMaskedPixel(base, top, maskA));
}

// In place over one rect (#452): RWDst is the base and the output, TopTex
// and MaskTex are rect-sized (their (0,0) at OriginX/Y). Base is read from
// the UAV: D3D11 cannot bind dest as an SRV too.
[numthreads(8, 8, 1)]
void csBlendTexturesMaskedRect(uint3 tid : SV_DispatchThreadID) {
    if (tid.x >= RegionW || tid.y >= RegionH) return;
    uint2 at = uint2(tid.x + uint(OriginX), tid.y + uint(OriginY));
    if (at.x >= Width || at.y >= Height) return;
    float4 base = RWDst[at];
    float4 top  = TopTex.Load(int3(tid.xy, 0));
    float maskA = maskWeight(MaskTex.Load(int3(tid.xy, 0)));
    RWDst[at] = roundForU0(blendMaskedPixel(base, top, maskA));
}

[numthreads(8, 8, 1)]
void csBlendTexturesMasked(uint3 gid : SV_DispatchThreadID) {
    if (gid.x >= Width || gid.y >= Height) return;
    float4 base = BaseTex.Load(int3(gid.xy, 0));
    float4 top  = TopTex.Load(int3(gid.xy, 0));
    float maskA = maskWeight(MaskTex.Load(int3(gid.xy, 0)));
    RWDst[gid.xy] = roundForU0(blendMaskedPixel(base, top, maskA));
}
)hlsl";

// Single cbuffer struct shared by all three entry points. Each kernel
// reads what it needs; unused fields are dead-stripped per pipeline.
// 12 × 4 bytes = 48 bytes, multiple of 16 — fine.
struct BlendTexturesParams {
    int32_t  blendMode;
    float    opacity;
    uint32_t width;
    uint32_t height;
    int32_t  originX;
    int32_t  originY;
    uint32_t regionW;
    uint32_t regionH;
    uint32_t baseIsDest;  // region only: 1 → read base from RWDst
    uint32_t topIsDest;   // region only: 1 → read top from RWDst
    int32_t  maskMode;    // masked only: 0=clip, 1=alphaLock
    uint32_t _pad1;
};
static_assert(sizeof(BlendTexturesParams) % 16 == 0,
              "BlendTexturesParams must be 16-byte aligned for cbuffer upload");

}  // namespace

bool D2DRenderer::TryComputeBlendTextures(ID2D1Bitmap1* output, ID2D1Bitmap1* base,
                                           ID2D1Bitmap1* top, int blendMode,
                                           float opacity, int w, int h) {
    if (!output || !base || !top) return false;
    const BlendTexturesParams params{ .blendMode = blendMode, .opacity = std::max(0.0f, std::min(1.0f, opacity)),
                                      .width = uint32_t(w), .height = uint32_t(h) };
    return RunCompute({ .hlsl = std::string(kUNORMRoundHLSL) + kBlendHelpersHLSL + kBlendTexturesHLSL,
                        .entry = "csBlendTextures", .out = { output }, .in = { base, top } },
                      params, w, h);
}

bool D2DRenderer::BlendTexturesMaskedRegion(void* destTexture, void* topTexture, void* maskTexture,
                                            int blendMode, float opacity, int maskMode,
                                            int regionX, int regionY) {
    const auto d3d = _d3dContext.Lock();
    if (!destTexture || !topTexture || !maskTexture || !d3d) return false;
    auto* dest = static_cast<ID2D1Bitmap1*>(destTexture);
    auto* top  = static_cast<ID2D1Bitmap1*>(topTexture);
    auto* mask = static_cast<ID2D1Bitmap1*>(maskTexture);
    if (dest == top || dest == mask) return false;
    const D2D1_SIZE_U ds = dest->GetPixelSize();
    const D2D1_SIZE_U ts = top->GetPixelSize();
    const D2D1_SIZE_U ms = mask->GetPixelSize();
    const int w = static_cast<int>(ts.width), h = static_cast<int>(ts.height);
    if (w <= 0 || h <= 0 || ms.width != ts.width || ms.height != ts.height) return false;
    if (regionX < 0 || regionY < 0 ||
        regionX + w > static_cast<int>(ds.width) || regionY + h > static_cast<int>(ds.height)) return false;

    BlendTexturesParams params = {};
    params.blendMode = blendMode;
    params.opacity = std::max(0.0f, std::min(1.0f, opacity));
    params.width = ds.width;
    params.height = ds.height;
    params.originX = regionX;
    params.originY = regionY;
    params.regionW = static_cast<uint32_t>(w);
    params.regionH = static_cast<uint32_t>(h);
    params.maskMode = maskMode;

    // D2D may still hold batched draws into dest: land them before the
    // compute reads it.
    FlushFrameDraws();
    // t0 (base) stays empty: the kernel reads the base from RWDst. A dest
    // that cannot be a UAV (a D2D-native BGRA bitmap, a loaded image) fails,
    // and the caller takes BlendTexturesMasked.
    return RunCompute({ .hlsl = std::string(kUNORMRoundHLSL) + kBlendHelpersHLSL + kBlendTexturesHLSL,
                        .entry = "csBlendTexturesMaskedRect", .out = { dest }, .in = { nullptr, top, mask } },
                      params, w, h);
}

// ApplyColorAdjust (HLSL, #162)
//
// Direct port of MetalRenderer.mm's `colorAdjust` kernel. Single-input
// single-output filter pattern — the template for the other Apply*
// kernels (ApplyGradientMap, ApplyTile, etc.). Brightness adds;
// contrast multiplies around 0.5; hue rotates in HSL space; saturation
// multiplies on HSL.y.
//
// IRenderer contract: brightness (-1..1), contrast (0..2 / 1=identity),
// saturation (0..2 / 1=identity), hue (degrees -180..180). Identity is
// (0, 1, 1, 0) — not (0, 0, 0, 0) like the previous CPU fallback assumed.
namespace {

constexpr const char* kApplyColorAdjustHLSL = R"hlsl(
Texture2D<float4>    InTex  : register(t0);
RWTexture2D<float4>  OutTex : register(u0);

cbuffer Params : register(b0) {
    float Brightness;
    float Contrast;
    float Saturation;
    float Hue;        // degrees
    uint  Width;
    uint  Height;
    uint  _pad0;
    uint  _pad1;
};

float3 rgb2hsl(float3 c) {
    float maxC = max(max(c.r, c.g), c.b);
    float minC = min(min(c.r, c.g), c.b);
    float l = (maxC + minC) / 2.0;
    if (maxC == minC) return float3(0.0, 0.0, l);
    float d = maxC - minC;
    float s = (l > 0.5) ? d / (2.0 - maxC - minC) : d / (maxC + minC);
    float h;
    if (maxC == c.r) {
        h = (c.g - c.b) / d + ((c.g < c.b) ? 6.0 : 0.0);
    } else if (maxC == c.g) {
        h = (c.b - c.r) / d + 2.0;
    } else {
        h = (c.r - c.g) / d + 4.0;
    }
    h /= 6.0;
    return float3(h, s, l);
}

float hue2rgb(float p, float q, float t) {
    if (t < 0.0) t += 1.0;
    if (t > 1.0) t -= 1.0;
    if (t < 1.0/6.0) return p + (q - p) * 6.0 * t;
    if (t < 1.0/2.0) return q;
    if (t < 2.0/3.0) return p + (q - p) * (2.0/3.0 - t) * 6.0;
    return p;
}

float3 hsl2rgb(float3 hsl) {
    if (hsl.y == 0.0) return float3(hsl.z, hsl.z, hsl.z);
    float q = (hsl.z < 0.5) ? hsl.z * (1.0 + hsl.y)
                            : hsl.z + hsl.y - hsl.z * hsl.y;
    float p = 2.0 * hsl.z - q;
    return float3(
        hue2rgb(p, q, hsl.x + 1.0/3.0),
        hue2rgb(p, q, hsl.x),
        hue2rgb(p, q, hsl.x - 1.0/3.0)
    );
}

[numthreads(8, 8, 1)]
void csApplyColorAdjust(uint3 gid : SV_DispatchThreadID) {
    if (gid.x >= Width || gid.y >= Height) return;
    float4 pixel = InTex.Load(int3(gid.xy, 0));
    // Unpremultiply to straight for color adjustment.
    float3 color = (pixel.a > 0.001) ? pixel.rgb / pixel.a : float3(0.0, 0.0, 0.0);

    color += Brightness;
    color = (color - 0.5) * Contrast + 0.5;

    float3 hsl = rgb2hsl(clamp(color, 0.0, 1.0));
    hsl.x = frac(hsl.x + Hue / 360.0);  // any number of turns (#1199)
    hsl.y = clamp(hsl.y * Saturation, 0.0, 1.0);

    color = hsl2rgb(hsl);
    color = clamp(color, 0.0, 1.0);

    // Repack to premultiplied.
    OutTex[gid.xy] = float4(color * pixel.a, pixel.a);
}
)hlsl";

struct ApplyColorAdjustParams {
    float    brightness;
    float    contrast;
    float    saturation;
    float    hue;
    uint32_t width;
    uint32_t height;
    uint32_t _pad0;
    uint32_t _pad1;
};
static_assert(sizeof(ApplyColorAdjustParams) % 16 == 0,
              "ApplyColorAdjustParams must be 16-byte aligned for cbuffer upload");

}  // namespace

// ApplyCrop (HLSL, #162)
//
// Direct port of MetalRenderer.mm's `applyCrop` kernel. Each thread copies
// one pixel from (srcX + gid.x, srcY + gid.y) into (gid.x, gid.y). The
// public ApplyCrop resolves normalized [0,1] coords to integer offsets
// + sizes before dispatch, matching MetalRenderer::ApplyCrop's clamp.
namespace {

constexpr const char* kApplyCropHLSL = R"hlsl(
Texture2D<float4>    InTex  : register(t0);
RWTexture2D<float4>  OutTex : register(u0);

cbuffer Params : register(b0) {
    int   SrcX;
    int   SrcY;
    uint  SrcWidth;
    uint  SrcHeight;
    uint  DstWidth;
    uint  DstHeight;
    uint  _pad0;
    uint  _pad1;
};

[numthreads(8, 8, 1)]
void csApplyCrop(uint3 gid : SV_DispatchThreadID) {
    if (gid.x >= DstWidth || gid.y >= DstHeight) return;
    uint sx = min(uint(SrcX) + gid.x, SrcWidth - 1);
    uint sy = min(uint(SrcY) + gid.y, SrcHeight - 1);
    OutTex[gid.xy] = InTex.Load(int3(sx, sy, 0));
}
)hlsl";

struct ApplyCropParams {
    int32_t  srcX;
    int32_t  srcY;
    uint32_t srcWidth;
    uint32_t srcHeight;
    uint32_t dstWidth;
    uint32_t dstHeight;
    uint32_t _pad0;
    uint32_t _pad1;
};
static_assert(sizeof(ApplyCropParams) == 32,
              "ApplyCropParams must be 32 bytes");
static_assert(sizeof(ApplyCropParams) % 16 == 0,
              "ApplyCropParams must be 16-byte aligned for cbuffer upload");

}  // namespace

// ApplyGradientMap (HLSL, #162)
//
// Direct port of MetalRenderer.mm's `applyGradientMap` kernel. Same
// single-output filter pattern as ApplyColorAdjust. Luminance lookup
// into a piecewise-linear gradient defined by up to 32 stops, where
// each stop is `(position, r, g, b)` in 0-1 range.
//
// The cbuffer fits the entire gradient inline (16-byte header + 32 ×
// 16 bytes = 528 bytes). kComputeConstantBufferSize was bumped to
// 1024 to make room.
namespace {

constexpr int kGradientMapMaxStops = 32;

constexpr const char* kApplyGradientMapHLSL = R"hlsl(
Texture2D<float4>    InTex  : register(t0);
RWTexture2D<float4>  OutTex : register(u0);

cbuffer Params : register(b0) {
    uint  Width;
    uint  Height;
    int   StopCount;
    uint  _pad0;
    float4 Stops[32];   // (position, r, g, b)
    float4 Alphas[8];   // stop i's alpha at Alphas[i / 4][i % 4] (#1212)
};

// Stop i premultiplied: (r, g, b) * a, a.
float4 GradientMapStop(int i) {
    float a = Alphas[i / 4][i % 4];
    return float4(Stops[i].yzw * a, a);
}

[numthreads(8, 8, 1)]
void csApplyGradientMap(uint3 gid : SV_DispatchThreadID) {
    if (gid.x >= Width || gid.y >= Height) return;
    float4 pixel = InTex.Load(int3(gid.xy, 0));
    // Unpremultiply to straight for luminance computation.
    float3 color = (pixel.a > 0.001) ? pixel.rgb / pixel.a : float3(0.0, 0.0, 0.0);
    float lum = 0.299 * color.r + 0.587 * color.g + 0.114 * color.b;

    // Premultiplied, as the Gradient node interpolates (#578, #1212).
    float4 grad = float4(0.0, 0.0, 0.0, 0.0);
    if (StopCount == 1) {
        grad = GradientMapStop(0);
    } else if (StopCount >= 2) {
        if (lum <= Stops[0].x) {
            grad = GradientMapStop(0);
        } else if (lum >= Stops[StopCount - 1].x) {
            grad = GradientMapStop(StopCount - 1);
        } else {
            grad = GradientMapStop(StopCount - 1);
            for (int i = 0; i < StopCount - 1; i++) {
                if (lum >= Stops[i].x && lum <= Stops[i + 1].x) {
                    float range = Stops[i + 1].x - Stops[i].x;
                    float t = (range > 0.0) ? (lum - Stops[i].x) / range : 0.0;
                    grad = lerp(GradientMapStop(i), GradientMapStop(i + 1), t);
                    break;
                }
            }
        }
    }

    // Premultiplied out, scaled by the input's alpha. Opaque stops give
    // (colour * pixel.a, pixel.a), as before #1212.
    OutTex[gid.xy] = grad * pixel.a;
}
)hlsl";

struct ApplyGradientMapParams {
    uint32_t width;
    uint32_t height;
    int32_t  stopCount;
    uint32_t _pad0;
    // Each stop is (position, r, g, b) — matches the float4 Stops[32]
    // layout in the HLSL cbuffer. Then float4 Alphas[8], one alpha per
    // stop (#1212). Total = 16 + 32 * 16 + 8 * 16 = 656 bytes.
    float    stops[kGradientMapMaxStops * 4];
    float    alphas[kGradientMapMaxStops];
};
static_assert(sizeof(ApplyGradientMapParams) % 16 == 0,
              "ApplyGradientMapParams must be 16-byte aligned for cbuffer upload");

}  // namespace

// ApplyFloodFillRandomGrayscale (HLSL, #443)
//
// Direct port of MetalRenderer.mm's `applyFloodFillRandomGrayscale`
// kernel. Per-pixel: hash the stored (R,G,B) bytes with `seed`
// (mulberry32, discard-first-sample contract), map the second sample to
// a gray in [bias - range/2, bias + range/2] clamped to [0,1].
// Alpha == 0 -> transparent black, everything else opaque gray. The key
// is hashed from the RAW stored bytes (premultiplied) exactly like the
// MSL kernel — do not unpremultiply before hashing.
namespace {

constexpr const char* kApplyFloodFillRandomGrayscaleHLSL = R"hlsl(
Texture2D<float4>    InTex  : register(t0);
RWTexture2D<float4>  OutTex : register(u0);

cbuffer Params : register(b0) {
    uint  Width;
    uint  Height;
    float Bias;
    float Range;
    uint  Seed;
    uint  _pad0;
    uint  _pad1;
    uint  _pad2;
};

uint mulberry32Next(inout uint s) {
    s = s + 0x6D2B79F5u;
    uint t = (s ^ (s >> 15)) * (1u | s);
    t = (t + ((t ^ (t >> 7)) * (61u | t))) ^ t;
    return t ^ (t >> 14);
}

[numthreads(8, 8, 1)]
void csApplyFloodFillRandomGrayscale(uint3 gid : SV_DispatchThreadID) {
    if (gid.x >= Width || gid.y >= Height) return;

    float4 pixel = InTex.Load(int3(gid.xy, 0));

    // Alpha == 0 means "no component" per the FloodFill contract.
    if (pixel.a < (0.5 / 255.0)) {
        OutTex[gid.xy] = float4(0.0, 0.0, 0.0, 0.0);
        return;
    }

    // Recover 0..255 byte values for a stable hash key.
    uint r = uint(pixel.r * 255.0 + 0.5);
    uint g = uint(pixel.g * 255.0 + 0.5);
    uint b = uint(pixel.b * 255.0 + 0.5);
    uint key = (r << 16) | (g << 8) | b;

    // Mulberry32 contract: discard first, use second sample.
    uint state = (Seed * 0xF3A1u) ^ (key * 0x9E3779B1u);
    mulberry32Next(state);
    uint r1 = mulberry32Next(state);

    float rand01 = float(r1) / 4294967296.0;
    float lo     = Bias - Range * 0.5;
    float v      = clamp(lo + rand01 * Range, 0.0, 1.0);

    OutTex[gid.xy] = float4(v, v, v, 1.0);
}
)hlsl";

struct ApplyFloodFillRandomGrayscaleParams {
    uint32_t width;
    uint32_t height;
    float    bias;
    float    range;
    uint32_t seed;
    uint32_t _pad0;
    uint32_t _pad1;
    uint32_t _pad2;
};
static_assert(sizeof(ApplyFloodFillRandomGrayscaleParams) % 16 == 0,
              "cbuffer size must be a multiple of 16");

// C++ twin of the kernel's mulberry32 (shared by the CPU fallback).
inline uint32_t Mulberry32Next(uint32_t& s) {
    s = s + 0x6D2B79F5u;
    uint32_t t = (s ^ (s >> 15)) * (1u | s);
    t = (t + ((t ^ (t >> 7)) * (61u | t))) ^ t;
    return t ^ (t >> 14);
}

} // namespace

// ApplyTile (HLSL, #162)
//
// Direct port of MetalRenderer.mm's `applyTile` kernel. Single-input
// single-output filter pattern. Output is the SAME size as input —
// "tile" means repeat the source content N×M times across the output,
// not stretch to a new size.
namespace {

constexpr const char* kApplyTileHLSL = R"hlsl(
Texture2D<float4>    InTex  : register(t0);
RWTexture2D<float4>  OutTex : register(u0);

cbuffer Params : register(b0) {
    int   RepeatX;
    int   RepeatY;
    int   Mirror;
    int   _pad0;
    float OffsetX;
    float OffsetY;
    uint  Width;
    uint  Height;
    uint  SrcWidth;
    uint  SrcHeight;
    uint  _pad1;
    uint  _pad2;
};

[numthreads(8, 8, 1)]
void csApplyTile(uint3 gid : SV_DispatchThreadID) {
    if (gid.x >= Width || gid.y >= Height) return;

    // Tile-space coordinates. The offset is SUBTRACTED from the sampled
    // coordinate, so +X moves the content right and +Y down (#718).
    float tx = (float(gid.x) / float(Width)) * float(RepeatX) - OffsetX;
    float ty = (float(gid.y) / float(Height)) * float(RepeatY) - OffsetY;

    int tileIdxX = int(floor(tx));
    int tileIdxY = int(floor(ty));

    float fx = tx - float(tileIdxX);
    float fy = ty - float(tileIdxY);
    // HLSL frac handles negatives differently from MSL's manual wrap.
    // Mirror MSL exactly: ensure 0 <= fx,fy < 1.
    if (fx < 0.0) fx += 1.0;
    if (fy < 0.0) fy += 1.0;

    if (Mirror != 0) {
        if (((tileIdxX % 2) + 2) % 2 == 1) {
            fx = max(0.0, 1.0 - fx - float(RepeatX) / float(Width));
        }
        if (((tileIdxY % 2) + 2) % 2 == 1) {
            fy = max(0.0, 1.0 - fy - float(RepeatY) / float(Height));
        }
    }

    // Sample source pixel (nearest neighbour).
    int sx = min(int(fx * float(SrcWidth)), int(SrcWidth) - 1);
    int sy = min(int(fy * float(SrcHeight)), int(SrcHeight) - 1);

    OutTex[gid.xy] = InTex.Load(int3(sx, sy, 0));
}
)hlsl";

struct ApplyTileParams {
    int32_t  repeatX;
    int32_t  repeatY;
    int32_t  mirror;
    int32_t  _pad0;
    float    offsetX;
    float    offsetY;
    uint32_t width;
    uint32_t height;
    uint32_t srcWidth;
    uint32_t srcHeight;
    uint32_t _pad1;
    uint32_t _pad2;
};
static_assert(sizeof(ApplyTileParams) % 16 == 0,
              "ApplyTileParams must be 16-byte aligned for cbuffer upload");

}  // namespace

//
// Direct port of MetalRenderer.mm's `blitTexture` and `blitTextureMasked`
// kernels. Unlike BlendTexturesRegion, the src and dst rects are
// independent — dest and src can have different sizes and the blit picks
// a sub-rect of each. Three textures bound (dest UAV at u0, src SRV at
// t0, mask SRV at t1 — mask slot unused by csBlitTexture).
//
// Shared helpers (applyBlendMode + composite) live in kBlendHelpersHLSL
// (declared with kBlendTexturesHLSL) and are std::string-prepended at
// shader-build time. D3DCompile doesn't traverse #include, but
// concatenating two constant strings before compilation preserves
// per-kernel cache key uniqueness while keeping the helpers in one place.
//
// Aliasing limitation: dest != src and dest != mask are required for the
// compute path. Lasso in-place translation (dest == src) and the rare
// "blit a mask onto itself" case fall back to the CPU path. Mac Metal
// allows this aliasing via access::read_write but D3D11 doesn't.
namespace {

constexpr const char* kBlitTextureHLSL = R"hlsl(
RWTexture2D<float4>  RWDst   : register(u0);
Texture2D<float4>    SrcTex  : register(t0);
Texture2D<float4>    MaskTex : register(t1);

cbuffer Params : register(b0) {
    int   BlendMode;
    float Opacity;
    int   DstX;
    int   DstY;
    int   SrcX;
    int   SrcY;
    uint  RectW;
    uint  RectH;
};

// Blend-mode + composite helpers live in kBlendHelpersHLSL (above) and
// are std::string-prepended to this kernel source at GetOrCompileComputeShader
// time. Keeping the inline copy out keeps drift between this and
// kBlendTexturesHLSL from growing.

// csBlitTexture: copy (RectW × RectH) from SrcTex at (SrcX, SrcY) into
// RWDst at (DstX, DstY). Dispatched grid is (RectW, RectH); caller is
// responsible for pre-clamping the rect to src/dest bounds.
[numthreads(8, 8, 1)]
void csBlitTexture(uint3 gid : SV_DispatchThreadID) {
    if (gid.x >= RectW || gid.y >= RectH) return;
    int2 dstPixel = int2(DstX, DstY) + int2(gid.xy);
    int2 srcPixel = int2(SrcX, SrcY) + int2(gid.xy);
    float4 base = RWDst[uint2(dstPixel)];
    float4 top  = SrcTex.Load(int3(srcPixel, 0));
    top *= Opacity;
    RWDst[uint2(dstPixel)] = roundForU0(composite(base, top, BlendMode));
}

// csBlitTextureMasked: like csBlitTexture but multiplies the source's
// alpha by MaskTex.a sampled at the SAME source pixel. Mirrors the MSL
// `blitTextureMasked` kernel — used by lasso lift to extract
// (source × per-node-mask) into a fresh layer.
[numthreads(8, 8, 1)]
void csBlitTextureMasked(uint3 gid : SV_DispatchThreadID) {
    if (gid.x >= RectW || gid.y >= RectH) return;
    int2 dstPixel = int2(DstX, DstY) + int2(gid.xy);
    int2 srcPixel = int2(SrcX, SrcY) + int2(gid.xy);
    float4 base = RWDst[uint2(dstPixel)];
    float4 top  = SrcTex.Load(int3(srcPixel, 0));
    float maskAlpha = MaskTex.Load(int3(srcPixel, 0)).a;
    top *= maskAlpha * Opacity;
    RWDst[uint2(dstPixel)] = roundForU0(composite(base, top, BlendMode));
}
)hlsl";

// Rotated/scaled affine blit. Direct port of MetalRenderer.mm's
// `blitTextureAffine` kernel: 4x rotated-grid SSAA, per-tap inside/outside
// coverage, bilinear src sampling via a linear-clamp sampler, then the shared
// premul `composite()`. `roundHalfUpUNORM` + `composite` come from the prepended
// kUNORMRoundHLSL + kBlendHelpersHLSL prelude (same as kBlitTextureHLSL).
//
// dest is read_write (u0); src is sampled (t0 + sampler s0). The dispatched
// grid is the dst-rect (DstW x DstH); the caller pre-clamps it to dest bounds
// and passes the LOGICAL (unclamped) centre so sampling doesn't drift when the
// rect overflows dest.
constexpr const char* kBlitTextureAffineHLSL = R"hlsl(
RWTexture2D<float4>  RWDst       : register(u0);
Texture2D<float4>    SrcTex      : register(t0);
Texture2D<float4>    ClipTex     : register(t1);   // dest-sized; read only when UseClip
SamplerState         LinearClamp : register(s0);

cbuffer Params : register(b0) {
    int   DstX;
    int   DstY;
    int   DstW;
    int   DstH;
    int   SrcW;
    int   SrcH;
    float CentreX;   // logical (unclamped) dst-rect centre, dest coords
    float CentreY;
    float ScaleX;    // src px per dst px, per axis
    float ScaleY;
    float Rotation;  // radians, around the dst-rect centre
    int   BlendMode;
    float Opacity;
    int   UseClip;
    float _pad1;
    float _pad2;
};

[numthreads(16, 16, 1)]
void csBlitTextureAffine(uint3 gid : SV_DispatchThreadID) {
    if (gid.x >= (uint)DstW || gid.y >= (uint)DstH) return;
    int2 dstPixel = int2(DstX + (int)gid.x, DstY + (int)gid.y);

    // Rotated-grid sub-pixel offsets (one tap per row + column of the 4x4
    // matrix) — minimises horizontal/vertical edge aliasing vs a 2x2 grid.
    const float2 offsets[4] = {
        float2(0.125, 0.375),
        float2(0.625, 0.125),
        float2(0.875, 0.625),
        float2(0.375, 0.875)
    };

    float cosR = cos(-Rotation);
    float sinR = sin(-Rotation);
    float2 srcCentre = float2((float)SrcW, (float)SrcH) * 0.5;
    float2 srcDims   = float2((float)SrcW, (float)SrcH);

    float4 accum = float4(0.0, 0.0, 0.0, 0.0);
    int hits = 0;
    [unroll]
    for (int i = 0; i < 4; i++) {
        float2 dstSample = float2((float)dstPixel.x + offsets[i].x,
                                  (float)dstPixel.y + offsets[i].y);
        float2 dstLocal = dstSample - float2(CentreX, CentreY);
        // Inverse transform: rotation^-1 first, then divide by per-axis scale.
        float2 unrot = float2(dstLocal.x * cosR - dstLocal.y * sinR,
                              dstLocal.x * sinR + dstLocal.y * cosR);
        // Signed scale: a negative axis mirrors the piece (Free Transform
        // Flip); only the magnitude is floored.
        float2 srcLocal = float2(unrot.x / (abs(ScaleX) < 1e-6 ? 1e-6 : ScaleX),
                                 unrot.y / (abs(ScaleY) < 1e-6 ? 1e-6 : ScaleY));
        float2 srcPx = srcLocal + srcCentre;
        // Hard per-tap inside/outside; the 4-tap average becomes coverage.
        if (srcPx.x < 0.0 || srcPx.x > srcDims.x ||
            srcPx.y < 0.0 || srcPx.y > srcDims.y) continue;
        float2 srcUV = srcPx / srcDims;
        accum += SrcTex.SampleLevel(LinearClamp, clamp(srcUV, 0.0, 1.0), 0);
        hits++;
    }

    if (hits == 0) return;

    // Average over the 4 NOMINAL samples (skipped taps contribute 0 -> alpha
    // attenuation = hits/4 at edges). Matches the MSL kernel exactly.
    float4 top = accum * 0.25;
    // The clip as applyMask reads it, in float (#1078).
    if (UseClip != 0) {
        float4 c = ClipTex.Load(int3(dstPixel, 0));
        float3 tc = c.a > 0.001 ? c.rgb / c.a : float3(0.0, 0.0, 0.0);
        top *= (0.299 * tc.r + 0.587 * tc.g + 0.114 * tc.b) * c.a;
    }
    top *= Opacity;
    float4 base = RWDst[uint2(dstPixel)];
    RWDst[uint2(dstPixel)] = roundForU0(composite(base, top, BlendMode));
}
)hlsl";

struct BlitAffineParams {
    int32_t dstX, dstY, dstW, dstH;
    int32_t srcW, srcH;
    float   centreX, centreY;
    float   scaleX, scaleY;
    float   rotation;
    int32_t blendMode;
    float   opacity;
    int32_t useClip;
    float   _pad1, _pad2;
};
static_assert(sizeof(BlitAffineParams) % 16 == 0,
              "BlitAffineParams must be 16-byte aligned for cbuffer upload");

struct BlitTextureParams {
    int32_t  blendMode;
    float    opacity;
    int32_t  dstX;
    int32_t  dstY;
    int32_t  srcX;
    int32_t  srcY;
    uint32_t rectW;
    uint32_t rectH;
};
static_assert(sizeof(BlitTextureParams) % 16 == 0,
              "BlitTextureParams must be 16-byte aligned for cbuffer upload");

// Clamp a (dstRect, srcRect, w, h) blit to both dest and src bounds.
// Mirrors MetalRenderer's `finalDstX / finalSrcX / finalW / finalH`
// computation — same offset bookkeeping so a clip on one side
// shifts the other in lockstep.
struct ClampedBlitRect {
    int dstX, dstY;
    int srcX, srcY;
    int w, h;
    bool empty() const { return w <= 0 || h <= 0; }
};

ClampedBlitRect ClampBlitRect(int dstX, int dstY, int srcX, int srcY,
                                int w, int h,
                                int destW, int destH,
                                int srcWFull, int srcHFull) {
    const int dstClampMinX = std::max(0, dstX);
    const int dstClampMinY = std::max(0, dstY);
    const int srcShiftX = dstClampMinX - dstX;
    const int srcShiftY = dstClampMinY - dstY;
    const int srcClampMinX = std::max(0, srcX + srcShiftX);
    const int srcClampMinY = std::max(0, srcY + srcShiftY);
    const int dstShiftX = srcClampMinX - (srcX + srcShiftX);
    const int dstShiftY = srcClampMinY - (srcY + srcShiftY);
    ClampedBlitRect r;
    r.dstX = dstClampMinX + dstShiftX;
    r.dstY = dstClampMinY + dstShiftY;
    r.srcX = srcClampMinX;
    r.srcY = srcClampMinY;
    r.w = std::min({w - srcShiftX - dstShiftX, destW - r.dstX, srcWFull - r.srcX});
    r.h = std::min({h - srcShiftY - dstShiftY, destH - r.dstY, srcHFull - r.srcY});
    return r;
}

}  // namespace

bool D2DRenderer::TryComputeBlitTextureAffine(ID2D1Bitmap1* dest, ID2D1Bitmap1* src, ID2D1Bitmap1* clip,
                                               int dstX, int dstY, int dstW, int dstH,
                                               float scaleX, float scaleY, float rotation,
                                               int blendMode, float opacity) {
    const auto d3d = _d3dContext.Lock();
    if (!dest || !src || !d3d || !_d3dDevice || dstW <= 0 || dstH <= 0) return false;
    if (dest == src || dest == clip) return false;  // read_write dest + read inputs must differ

    const D2D1_SIZE_U destSize = dest->GetPixelSize();
    if (clip && (clip->GetPixelSize().width != destSize.width || clip->GetPixelSize().height != destSize.height)) return false;
    const D2D1_SIZE_U srcSize  = src->GetPixelSize();
    const int destW = static_cast<int>(destSize.width);
    const int destH = static_cast<int>(destSize.height);

    // Logical (unclamped) rect centre — the shader pivots affine sampling
    // around this in dest coords, so it must survive clamping (matches Metal).
    const float centreX = static_cast<float>(dstX) + static_cast<float>(dstW) * 0.5f;
    const float centreY = static_cast<float>(dstY) + static_cast<float>(dstH) * 0.5f;

    // Clamp the dispatched rect to dest bounds; per-pixel src-sampling clamps
    // happen in the kernel (transparent outside src UV).
    const int minX = std::max(0, dstX);
    const int minY = std::max(0, dstY);
    const int maxX = std::min(destW, dstX + dstW);
    const int maxY = std::min(destH, dstY + dstH);
    const int finalW = maxX - minX;
    const int finalH = maxY - minY;
    // Fully clipped: nothing to draw, but report handled so the caller skips
    // the (expensive) full-texture CPU readback fallback for a no-op.
    if (finalW <= 0 || finalH <= 0) return true;

    ID3D11SamplerState* linear = GetLinearClampSampler();
    if (!linear) return false;
    const BlitAffineParams params{ .dstX = minX, .dstY = minY, .dstW = finalW, .dstH = finalH,
                                   .srcW = int32_t(srcSize.width), .srcH = int32_t(srcSize.height),
                                   .centreX = centreX, .centreY = centreY, .scaleX = scaleX, .scaleY = scaleY,
                                   .rotation = rotation, .blendMode = blendMode,
                                   .opacity = std::max(0.0f, std::min(1.0f, opacity)), .useClip = clip ? 1 : 0 };
    ID2D1Bitmap1* const ins[2] = { src, clip };
    return RunCompute({ .hlsl = std::string(kUNORMRoundHLSL) + kBlendHelpersHLSL + kBlitTextureAffineHLSL,
                        .entry = "csBlitTextureAffine", .out = { dest }, .in = std::span<ID2D1Bitmap1* const>(ins, clip ? 2 : 1), .samplers = { linear },
                        .groupSize = 16 },
                      params, finalW, finalH);
}

// =========================================================================
// CompositeLayers (#203) — HLSL twin of the Metal compositeLayers kernel.
// Walks a stack of ≤16 layers in one dispatch, accumulating each into a
// premultiplied float4 accumulator. Math mirrors the per-pass blendTextures
// kernel (shared `composite()` from kBlendHelpersHLSL) — byte-identical
// parity with Mac.
//
// SM 5.0 doesn't support dynamic Texture2D array indexing, so the per-
// layer texture access is a 16-case switch over the loop index. Each case
// expands at compile time to a distinct SRV load — no runtime cost beyond
// the branch.
// =========================================================================
namespace {

constexpr const char* kCompositeLayersHLSL = R"hlsl(
RWTexture2D<float4>  OutTex     : register(u0);

Texture2D<float4>    LayerTex0  : register(t0);
Texture2D<float4>    LayerTex1  : register(t1);
Texture2D<float4>    LayerTex2  : register(t2);
Texture2D<float4>    LayerTex3  : register(t3);
Texture2D<float4>    LayerTex4  : register(t4);
Texture2D<float4>    LayerTex5  : register(t5);
Texture2D<float4>    LayerTex6  : register(t6);
Texture2D<float4>    LayerTex7  : register(t7);
Texture2D<float4>    LayerTex8  : register(t8);
Texture2D<float4>    LayerTex9  : register(t9);
Texture2D<float4>    LayerTex10 : register(t10);
Texture2D<float4>    LayerTex11 : register(t11);
Texture2D<float4>    LayerTex12 : register(t12);
Texture2D<float4>    LayerTex13 : register(t13);
Texture2D<float4>    LayerTex14 : register(t14);
Texture2D<float4>    LayerTex15 : register(t15);

struct CompositeLayerParam {
    float opacity;
    int   blendMode;
    int   clippingMask;  // 0 or 1
    int   clipBaseIdx;   // -1 if not a clip
};

cbuffer Params : register(b0) {
    int    LayerCount;
    uint   Width;
    uint   Height;
    uint   LayerIsDestMask;  // bit i: layer i is aliased to OutTex (UAV)
    // Region clip (#215). RegionW/RegionH > 0 ⇒ kernel writes only
    // pixels inside [RegionX, RegionX+RegionW) × [RegionY, RegionY+RegionH).
    // The dispatch grid matches the region size; gid is region-local
    // and the kernel offsets to absolute pixel coords before sampling /
    // writing. Full-canvas mode passes (0,0,Width,Height) → gid IS the
    // absolute pixel (byte-identical to pre-#215).
    int    RegionX;
    int    RegionY;
    int    RegionW;
    int    RegionH;
    CompositeLayerParam Layers[16];
};

// Sample layer `i` at pixel `gid`. If the layer is aliased to OutTex
// (the C++ side detected base or top == destTexture and left the SRV
// slot null), read from the UAV instead — D3D11 forbids simultaneous
// UAV+SRV on the same resource within one dispatch.
float4 sampleLayer(int i, uint2 gid) {
    uint isAliased = (LayerIsDestMask >> uint(i)) & 1u;
    if (isAliased != 0u) return OutTex[gid];
    switch (i) {
        case 0:  return LayerTex0.Load(int3(int2(gid), 0));
        case 1:  return LayerTex1.Load(int3(int2(gid), 0));
        case 2:  return LayerTex2.Load(int3(int2(gid), 0));
        case 3:  return LayerTex3.Load(int3(int2(gid), 0));
        case 4:  return LayerTex4.Load(int3(int2(gid), 0));
        case 5:  return LayerTex5.Load(int3(int2(gid), 0));
        case 6:  return LayerTex6.Load(int3(int2(gid), 0));
        case 7:  return LayerTex7.Load(int3(int2(gid), 0));
        case 8:  return LayerTex8.Load(int3(int2(gid), 0));
        case 9:  return LayerTex9.Load(int3(int2(gid), 0));
        case 10: return LayerTex10.Load(int3(int2(gid), 0));
        case 11: return LayerTex11.Load(int3(int2(gid), 0));
        case 12: return LayerTex12.Load(int3(int2(gid), 0));
        case 13: return LayerTex13.Load(int3(int2(gid), 0));
        case 14: return LayerTex14.Load(int3(int2(gid), 0));
        case 15: return LayerTex15.Load(int3(int2(gid), 0));
        default: return float4(0.0, 0.0, 0.0, 0.0);
    }
}

[numthreads(8, 8, 1)]
void csCompositeLayers(uint3 gid : SV_DispatchThreadID) {
    // Drop fringe threads from the threadgroup grid (region size is
    // rarely a multiple of 8).
    if (gid.x >= uint(RegionW) || gid.y >= uint(RegionH)) return;

    // Map region-local gid to absolute pixel for reads / write.
    uint2 pix = uint2(uint(RegionX) + gid.x, uint(RegionY) + gid.y);
    if (pix.x >= Width || pix.y >= Height) return;

    // Premultiplied accumulator starts fully transparent.
    float4 acc = float4(0.0, 0.0, 0.0, 0.0);

    for (int i = 0; i < LayerCount; ++i) {
        CompositeLayerParam lp = Layers[i];
        float4 top = sampleLayer(i, pix);
        top *= lp.opacity;

        // Clipping mask: attenuate top by alpha of layer `clipBaseIdx`.
        if (lp.clippingMask != 0
            && lp.clipBaseIdx >= 0
            && lp.clipBaseIdx < LayerCount) {
            float maskA = sampleLayer(lp.clipBaseIdx, pix).a;
            top *= maskA;
        }

        // Shared composite() from kBlendHelpersHLSL — byte-identical to
        // the per-pass blendTextures kernel.
        acc = composite(acc, top, lp.blendMode);
    }

    OutTex[pix] = roundHalfUpUNORM(acc);
}
)hlsl";

struct CompositeLayerParamHLSL {
    float    opacity;
    int32_t  blendMode;
    int32_t  clippingMask;
    int32_t  clipBaseIdx;
};
static_assert(sizeof(CompositeLayerParamHLSL) == 16,
              "CompositeLayerParamHLSL must be 16 bytes (matches cbuffer layout)");

struct CompositeLayersParams {
    int32_t                  layerCount;
    uint32_t                 width;
    uint32_t                 height;
    uint32_t                 layerIsDestMask;
    int32_t                  regionX;
    int32_t                  regionY;
    int32_t                  regionW;
    int32_t                  regionH;
    CompositeLayerParamHLSL  layers[16];  // 16 × 16 = 256 bytes
};
static_assert(sizeof(CompositeLayersParams) == 288,
              "CompositeLayersParams must be 288 bytes (16-byte header + 16-byte region block + 256-byte layer array)");
static_assert(sizeof(CompositeLayersParams) % 16 == 0,
              "CompositeLayersParams must be 16-byte aligned for cbuffer upload");

}  // namespace

bool D2DRenderer::TryComputeCompositeLayers(ID2D1Bitmap1* output,
                                              const LayerCompositeInput* layers,
                                              int layerCount,
                                              int width, int height,
                                              const CompositeRegion* region) {
    static constexpr int kMaxLayers = 16;
    if (!output || !layers || layerCount <= 0 || layerCount > kMaxLayers) return false;
    if (width <= 0 || height <= 0) return false;
    for (int i = 0; i < layerCount; ++i) {
        if (!layers[i].texture) return false;
    }

    // Resolve region (null → full canvas). Clamp to canvas bounds; an
    // empty post-clamp region is a no-op success (caller's contract:
    // "non-null return → success", and "nothing to update" is success).
    int regionX = 0, regionY = 0;
    int regionW = width, regionH = height;
    if (region) {
        regionX = (std::max)(0, region->x);
        regionY = (std::max)(0, region->y);
        const int rxEnd = (std::min)(width,  region->x + region->w);
        const int ryEnd = (std::min)(height, region->y + region->h);
        regionW = (std::max)(0, rxEnd - regionX);
        regionH = (std::max)(0, ryEnd - regionY);
        if (regionW == 0 || regionH == 0) return true;
    }

    // A layer that is the output binds nothing (the kernel reads RWDst);
    // slots past layerCount stay empty, the kernel's loop never reads them.
    uint32_t layerIsDestMask = 0;
    std::array<ID2D1Bitmap1*, kMaxLayers> inputs{};
    for (int i = 0; i < layerCount; ++i) {
        if (layers[i].texture == output) layerIsDestMask |= (1u << i);
        else inputs[i] = static_cast<ID2D1Bitmap1*>(layers[i].texture);
    }

    // Pack params. Unused layer slots get safe defaults so the cap doesn't
    // surface as undefined behaviour if the kernel were modified to read
    // beyond layerCount.
    CompositeLayersParams params{};
    params.layerCount = layerCount;
    params.width = static_cast<uint32_t>(width);
    params.height = static_cast<uint32_t>(height);
    params.layerIsDestMask = layerIsDestMask;
    params.regionX = regionX;
    params.regionY = regionY;
    params.regionW = regionW;
    params.regionH = regionH;
    for (int i = 0; i < kMaxLayers; ++i) {
        if (i < layerCount) {
            params.layers[i].opacity      = std::max(0.0f, std::min(1.0f, layers[i].opacity));
            params.layers[i].blendMode    = layers[i].blendMode;
            params.layers[i].clippingMask = layers[i].clippingMask ? 1 : 0;
            params.layers[i].clipBaseIdx  = layers[i].clipBaseIdx;
        } else {
            params.layers[i].opacity      = 0.0f;
            params.layers[i].blendMode    = 0;
            params.layers[i].clippingMask = 0;
            params.layers[i].clipBaseIdx  = -1;
        }
    }
    // The grid covers the region only (gid is region-local in the kernel).
    return RunCompute({ .hlsl = std::string(kUNORMRoundHLSL) + kBlendHelpersHLSL + kCompositeLayersHLSL,
                        .entry = "csCompositeLayers", .out = { output }, .in = std::span<ID2D1Bitmap1* const>(inputs) },
                      params, regionW, regionH);
}

void* D2DRenderer::CreateBlankTextureF16(int width, int height, float r, float g, float b, float a) {
    if (!_d2dContext || width <= 0 || height <= 0) return nullptr;

    // #574 Phase B: RGBA16F for the in-flight stroke buffer, so sub-LSB dab
    // increments accumulate instead of rounding to zero. R16G16B16A16_FLOAT has
    // mandatory UAV-store support at FL11 (see AllocComputeBitmap), and the
    // stamp kernel is RWTexture2D<float4> over a format-inheriting UAV, so no
    // kernel changes are needed.
    //
    // NO legacy fallback, deliberately, unlike CreateBlankTexture: that path
    // allocates a plain BGRA8 D2D target, which would silently hand back an
    // 8-bit buffer and reintroduce the exact rounding this exists to remove.
    // A null return lets the caller fall back to the 8-bit path explicitly.
    ID2D1Bitmap1* bitmap = AllocComputeBitmap(width, height, D2D1_ALPHA_MODE_PREMULTIPLIED,
                                              DXGI_FORMAT_R16G16B16A16_FLOAT);
    if (bitmap && TryComputeClear(bitmap, r, g, b, a)) {
        return bitmap;
    }
    if (bitmap) bitmap->Release();
    return nullptr;
}

void* D2DRenderer::CreateBlankTexture(int width, int height, float r, float g, float b, float a) {
    if (!_d2dContext || width <= 0 || height <= 0) return nullptr;

    // Compute-capable RGBA8 bitmap (UAV+SRV+RT bind flags). Falls back to
    // legacy BGRA D2D-only allocation if the compute path is unavailable.
    ID2D1Bitmap1* bitmap = AllocComputeBitmap(width, height);
    if (bitmap && TryComputeClear(bitmap, r, g, b, a)) {
        return bitmap;
    }
    if (bitmap) {
        bitmap->Release();
        bitmap = nullptr;
    }

    // Legacy path — D2D Clear() into a plain BGRA target bitmap.
    D2D1_BITMAP_PROPERTIES1 props = {};
    props.pixelFormat = D2D1::PixelFormat(DXGI_FORMAT_B8G8R8A8_UNORM,
                                          D2D1_ALPHA_MODE_PREMULTIPLIED);
    props.dpiX = 96.0f;
    props.dpiY = 96.0f;
    props.bitmapOptions = D2D1_BITMAP_OPTIONS_TARGET;

    D2D1_SIZE_U size = { static_cast<UINT32>(width), static_cast<UINT32>(height) };
    HRESULT hr = _d2dContext->CreateBitmap(size, nullptr, 0, props, &bitmap);
    if (FAILED(hr) || !bitmap) return nullptr;

    ComPtr<ID2D1Image> oldTarget;
    _d2dContext->GetTarget(oldTarget.GetAddressOf());
    _d2dContext->SetTarget(bitmap);
    bool reEnterDrawn = false;
    if (!_inFrame) {
        _d2dContext->BeginDraw();
        reEnterDrawn = true;
    }
    _d2dContext->Clear(D2D1::ColorF(r, g, b, a));
    if (reEnterDrawn) {
        _d2dContext->EndDraw();
    }
    _d2dContext->SetTarget(oldTarget.Get());
    return bitmap;  // Caller owns the AddRef; ReleaseTexture handles Release.
}

// Image export via WIC (PNG/JPEG/TIFF) + libwebp (WebP). Mirrors the Mac
// `MetalRenderer::ExportTextureToFile` (ImageIO + libwebp) algorithmically,
// substituting Windows-native encoders. EXR is deferred — that needs the
// vendored OpenEXR dep Mac uses, which isn't linked on Windows yet.
//
// `ReadTextureData` returns raw stored bytes — premultiplied RGBA for the
// default D2D bitmap format (matches MetalRenderer). PNG/TIFF/WebP encoders
// expect STRAIGHT alpha (feeding premultiplied darkens semi-transparent
// pixels — "black halo"), so we un-premultiply here. JPEG keeps premul
// because it bakes alpha into RGB anyway (no alpha channel in JPEG). A float
// texture going to PNG / TIFF / WebP is divided by alpha in float instead
// (StraightAlpha.h, as MetalRenderer+Export.mm), so low alpha keeps its colour.
// `straightSource` (the Image Exporter's Alpha pack): RGB is already straight,
// so nothing is divided and the colour survives alpha 0.
bool D2DRenderer::ExportTextureToFile(void* texture, int width, int height,
                                       const std::string& path, const std::string& format,
                                       int quality, bool straightSource) {
    if (!texture || width <= 0 || height <= 0 || path.empty()) return false;

    const size_t pixelCount = static_cast<size_t>(width) * static_cast<size_t>(height);
    std::vector<uint8_t> rgba(pixelCount * 4);
    // `straightReady`: rgba already holds the file's straight pixels.
    const DXGI_FORMAT texFormat = static_cast<ID2D1Bitmap1*>(texture)->GetPixelFormat().format;
    const bool floatSource =
        texFormat == DXGI_FORMAT_R16G16B16A16_FLOAT || texFormat == DXGI_FORMAT_R32G32B32A32_FLOAT;
    const bool floatDivide = floatSource && !straightSource && (format == "png" || format == "tiff" || format == "webp");
    const bool straightReady = straightSource || floatDivide;
    if (floatSource && straightReady) {
        std::vector<float> floats(pixelCount * 4);
        if (!ReadTextureDataFloat(texture, width, height, floats.data())) return false;
        if (straightSource) Straight8FromStraightFloat(floats.data(), pixelCount, rgba.data());
        else StraightFromPremultipliedFloat(floats.data(), pixelCount, rgba.data());
    } else if (!ReadTextureData(texture, width, height, rgba.data())) {
        return false;
    }

    // For the Win32 file APIs: \\?\ past MAX_PATH (#952).
    const std::wstring widePath = OsWidePath(path);
    if (widePath.empty()) return false;

    // WebP path — libwebp. Un-premultiply into a scratch buffer (libwebp
    // expects straight RGBA; feeding premul produces a black halo at
    // semi-transparent edges — mirrors MetalRenderer's WebP branch).
    if (format == "webp") {
        std::vector<uint8_t> straight(rgba.size());
        for (size_t i = 0; i < pixelCount; ++i) {
            uint8_t r = rgba[i * 4 + 0];
            uint8_t g = rgba[i * 4 + 1];
            uint8_t b = rgba[i * 4 + 2];
            uint8_t a = rgba[i * 4 + 3];
            if (!straightReady && a < 255) {
                const int aa = a;
                auto unpre = [aa](uint8_t c) -> uint8_t {
                    int v = aa ? (static_cast<int>(c) * 255 + aa / 2) / aa : 0;  // alpha 0: no colour, as Metal
                    return static_cast<uint8_t>(v > 255 ? 255 : v);
                };
                r = unpre(r); g = unpre(g); b = unpre(b);
            }
            straight[i * 4 + 0] = r;
            straight[i * 4 + 1] = g;
            straight[i * 4 + 2] = b;
            straight[i * 4 + 3] = a;
        }
        uint8_t* webpOut = nullptr;
        size_t webpSize = 0;
        const int stride = width * 4;
        if (quality >= 100) {
            webpSize = WebPEncodeLosslessRGBA(straight.data(), width, height, stride, &webpOut);
        } else {
            webpSize = WebPEncodeRGBA(straight.data(), width, height, stride,
                                       static_cast<float>(quality), &webpOut);
        }
        if (webpSize == 0 || !webpOut) {
            if (webpOut) WebPFree(webpOut);
            return false;
        }
        HANDLE hFile = ::CreateFileW(widePath.c_str(), GENERIC_WRITE, 0, nullptr,
                                     CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
        bool ok = false;
        if (hFile != INVALID_HANDLE_VALUE) {
            DWORD written = 0;
            ok = ::WriteFile(hFile, webpOut, static_cast<DWORD>(webpSize), &written, nullptr) != 0
                 && written == static_cast<DWORD>(webpSize);
            ::CloseHandle(hFile);
        }
        WebPFree(webpOut);
        return ok;
    }

    // WIC path — PNG / JPEG / TIFF. WIC expects BGRA; one in-place swap.
    GUID containerFormat = GUID_NULL;
    bool isLossy = false;
    if (format == "png")                          containerFormat = GUID_ContainerFormatPng;
    else if (format == "jpeg" || format == "jpg") { containerFormat = GUID_ContainerFormatJpeg; isLossy = true; }
    else if (format == "tiff")                    containerFormat = GUID_ContainerFormatTiff;
    else                                          return false;  // exr, unknown, etc.

    Microsoft::WRL::ComPtr<IWICImagingFactory> wic = ThreadWicFactory();
    if (!wic) return false;

    // JPEG can't carry an alpha channel; the Mac side passes premultiplied
    // pixels to ImageIO so alpha is baked into the RGB (semi-transparent
    // regions darken toward black). The roundtrip test `gpu.exportTexture
    // — non-trivial alpha` checks that opaque and 50%-alpha blocks of the
    // same RGB produce different JPEG sizes — only holds if alpha is
    // reflected in the encoded data. ReadTextureData already returns
    // premultiplied RGBA, so JPEG just swaps to BGRA. PNG/TIFF need
    // STRAIGHT alpha (the alpha channel survives encoding) → un-premul
    // on the way out.
    std::vector<uint8_t> bgra(rgba.size());
    for (size_t i = 0; i < pixelCount; ++i) {
        uint8_t r = rgba[i * 4 + 0];
        uint8_t g = rgba[i * 4 + 1];
        uint8_t b = rgba[i * 4 + 2];
        uint8_t a = rgba[i * 4 + 3];
        if (!isLossy && !straightReady && a < 255) {
            const int aa = a;
            auto unpre = [aa](uint8_t c) -> uint8_t {
                int v = aa ? (static_cast<int>(c) * 255 + aa / 2) / aa : 0;  // alpha 0: no colour, as Metal
                return static_cast<uint8_t>(v > 255 ? 255 : v);
            };
            r = unpre(r); g = unpre(g); b = unpre(b);
        }
        bgra[i * 4 + 0] = b;
        bgra[i * 4 + 1] = g;
        bgra[i * 4 + 2] = r;
        bgra[i * 4 + 3] = a;
    }

    Microsoft::WRL::ComPtr<IWICStream> outStream;
    if (FAILED(wic->CreateStream(&outStream))) return false;
    if (FAILED(outStream->InitializeFromFilename(widePath.c_str(), GENERIC_WRITE))) return false;

    Microsoft::WRL::ComPtr<IWICBitmapEncoder> encoder;
    if (FAILED(wic->CreateEncoder(containerFormat, nullptr, &encoder))) return false;
    if (FAILED(encoder->Initialize(outStream.Get(), WICBitmapEncoderNoCache))) return false;

    Microsoft::WRL::ComPtr<IWICBitmapFrameEncode> frame;
    Microsoft::WRL::ComPtr<IPropertyBag2> options;
    if (FAILED(encoder->CreateNewFrame(&frame, &options))) return false;

    // JPEG quality (0.0–1.0). PROPBAG2 name comes from the WIC spec.
    if (isLossy && options) {
        PROPBAG2 prop = {};
        prop.pstrName = const_cast<LPOLESTR>(L"ImageQuality");
        VARIANT var; ::VariantInit(&var);
        var.vt = VT_R4;
        var.fltVal = static_cast<float>(std::max(0, std::min(quality, 100))) / 100.0f;
        options->Write(1, &prop, &var);
        ::VariantClear(&var);
    }

    if (FAILED(frame->Initialize(options.Get()))) return false;
    if (FAILED(frame->SetSize(static_cast<UINT>(width), static_cast<UINT>(height)))) return false;

    // JPEG can't encode 32bpp with alpha — request 24bppBGR and let WIC drop the channel
    // via WriteSource. For PNG/TIFF, keep BGRA.
    WICPixelFormatGUID requestedFormat = isLossy ? GUID_WICPixelFormat24bppBGR
                                                  : GUID_WICPixelFormat32bppBGRA;
    if (FAILED(frame->SetPixelFormat(&requestedFormat))) return false;

    if (isLossy) {
        // JPEG can't carry alpha; strip it to BGR24 by hand. WIC's
        // FormatConverter from BGRA→BGR works in theory, but in practice
        // it returned WINCODEC_ERR_COMPONENTNOTFOUND for textures with
        // non-255 alpha during testing — likely WIC was attempting an
        // alpha-aware conversion that requires a registered codec we
        // don't have. Manual drop sidesteps that entirely and matches
        // what the premultiply pass above already prepared.
        std::vector<uint8_t> bgr(pixelCount * 3);
        for (size_t i = 0; i < pixelCount; ++i) {
            bgr[i * 3 + 0] = bgra[i * 4 + 0];  // B
            bgr[i * 3 + 1] = bgra[i * 4 + 1];  // G
            bgr[i * 3 + 2] = bgra[i * 4 + 2];  // R
        }
        const UINT stride = static_cast<UINT>(width) * 3;
        if (FAILED(frame->WritePixels(static_cast<UINT>(height), stride,
                                      static_cast<UINT>(bgr.size()), bgr.data()))) return false;
    } else {
        // PNG / TIFF: write the BGRA pixels straight through.
        const UINT stride = static_cast<UINT>(width) * 4;
        if (FAILED(frame->WritePixels(static_cast<UINT>(height), stride,
                                      static_cast<UINT>(bgra.size()), bgra.data()))) return false;
    }

    if (FAILED(frame->Commit())) return false;
    if (FAILED(encoder->Commit())) return false;
    return true;
}

// =========================================================================
// Brush stamping and texture-mutation operations
//
// Mac implements these via Metal compute shaders that walk per-pixel
// inside a thread group and apply hardness falloff, grain modulation,
// premultiplied-alpha blending, and lasso-mask gating. The HLSL twin
// for that pipeline is tracked under issue #162; until that lands, we
// substitute a CPU-side fallback that's good enough to make paint /
// canvas tests measure "did pixels change" — what most assertion
// patterns actually check ("center is non-transparent", "alpha > 0",
// "stroke painted SOMETHING"). Hardness falloff and grain are
// approximated; blend modes other than the default 0 (normal) are
// applied via simple per-channel rules; lasso `maskTex` is honored.
//
// The functions all share a `WithReadback` helper that pulls the texture
// to a CPU buffer, hands it to a lambda, then re-uploads. That's much
// slower than a real shader but each call is bounded by the texture
// size (32x32 in tests) and runs in microseconds.
// =========================================================================

namespace {

struct CpuTextureView {
    std::vector<uint8_t> rgba;  // straight RGBA, width*height*4 bytes
    int width = 0;
    int height = 0;
};

// Per-pixel premultiplied alpha blend ("source over"). Both operands are
// straight RGBA; result is straight RGBA. Used by the brush dab when
// `blendMode == 0` (normal). The other Mac blend modes (multiply / screen
// / overlay / erase) hand-roll a couple of common cases — anything we
// don't recognize falls through to "normal".
inline void BlendOver(uint8_t& dr, uint8_t& dg, uint8_t& db, uint8_t& da,
                       uint8_t sr, uint8_t sg, uint8_t sb, uint8_t sa) {
    if (sa == 0) return;
    if (da == 0) {
        dr = sr; dg = sg; db = sb; da = sa;
        return;
    }
    // out_a = src_a + dst_a * (1 - src_a)
    const float s = sa / 255.0f;
    const float d = da / 255.0f;
    const float oa = s + d * (1.0f - s);
    if (oa <= 0.0f) { dr = dg = db = da = 0; return; }
    auto comp = [&](uint8_t srcC, uint8_t dstC) -> uint8_t {
        const float sc = srcC / 255.0f;
        const float dc = dstC / 255.0f;
        const float oc = (sc * s + dc * d * (1.0f - s)) / oa;
        int v = static_cast<int>(oc * 255.0f + 0.5f);
        return static_cast<uint8_t>(v < 0 ? 0 : v > 255 ? 255 : v);
    };
    dr = comp(sr, dr);
    dg = comp(sg, dg);
    db = comp(sb, db);
    da = static_cast<uint8_t>(oa * 255.0f + 0.5f);
}

inline void BlendErase(uint8_t& dr, uint8_t& dg, uint8_t& db, uint8_t& da,
                       uint8_t sa) {
    // Multiply destination alpha by (1 - src_a). Mac's brush eraser path.
    const float keep = 1.0f - (sa / 255.0f);
    int na = static_cast<int>(da * keep + 0.5f);
    da = static_cast<uint8_t>(na < 0 ? 0 : na > 255 ? 255 : na);
    if (da == 0) { dr = dg = db = 0; }
    (void)dr; (void)dg; (void)db;
}

} // anonymous namespace

// Read the bitmap to CPU (staging CopyFromBitmap + Map), run
// `mutate(rgba, w, h)`, upload with CopyFromMemory onto the bitmap itself.
//
// Format-aware: handles both legacy BGRA8 (channel-swap on read/write) and
// compute-capable RGBA8 (passthrough). The mutate callback always sees
// straight RGBA, regardless of the bitmap's underlying pixel format.
static bool WithReadback(ID2D1DeviceContext* ctx, void* texture,
                          const std::function<void(uint8_t*, int, int)>& mutate) {
    if (!ctx || !texture) return false;
    auto* dst = static_cast<ID2D1Bitmap1*>(texture);
    D2D1_SIZE_U size = dst->GetPixelSize();
    if (size.width == 0 || size.height == 0) return false;
    const D2D1_PIXEL_FORMAT dstFormat = dst->GetPixelFormat();
    // Read-modify-write assumes 4 bytes/px both ways. Float bitmaps (#429/#430
    // data intermediates) fail cleanly instead of mis-striding — callers fall
    // through to their compute path / null return.
    if (dstFormat.format == DXGI_FORMAT_R16G16B16A16_FLOAT ||
        dstFormat.format == DXGI_FORMAT_R32G32B32A32_FLOAT) {
        return false;
    }
    const bool isBGRA = (dstFormat.format == DXGI_FORMAT_B8G8R8A8_UNORM);
    const bool isPremul = (dstFormat.alphaMode == D2D1_ALPHA_MODE_PREMULTIPLIED);

    // Read out to CPU.
    D2D1_BITMAP_PROPERTIES1 readProps = {};
    readProps.pixelFormat = dstFormat;
    readProps.dpiX = 96.0f;
    readProps.dpiY = 96.0f;
    readProps.bitmapOptions = D2D1_BITMAP_OPTIONS_CPU_READ | D2D1_BITMAP_OPTIONS_CANNOT_DRAW;
    Microsoft::WRL::ComPtr<ID2D1Bitmap1> readBmp;
    if (FAILED(ctx->CreateBitmap(size, nullptr, 0, readProps, &readBmp))) return false;

    D2D1_POINT_2U origin = {0, 0};
    if (FAILED(readBmp->CopyFromBitmap(&origin, dst, nullptr))) return false;

    D2D1_MAPPED_RECT mapped;
    if (FAILED(readBmp->Map(D2D1_MAP_OPTIONS_READ, &mapped))) return false;

    const int w = static_cast<int>(size.width);
    const int h = static_cast<int>(size.height);
    std::vector<uint8_t> rgba(static_cast<size_t>(w) * h * 4);
    for (int y = 0; y < h; ++y) {
        const uint8_t* srcRow = mapped.bits + static_cast<size_t>(y) * mapped.pitch;
        uint8_t* dstRow = rgba.data() + static_cast<size_t>(y) * w * 4;
        for (int x = 0; x < w; ++x) {
            uint8_t c0 = srcRow[x*4+0], c1 = srcRow[x*4+1], c2 = srcRow[x*4+2], a = srcRow[x*4+3];
            uint8_t r = isBGRA ? c2 : c0;
            uint8_t g = c1;
            uint8_t b = isBGRA ? c0 : c2;
            // Unpremultiply to straight (D2D stores premul, our buffer is straight).
            // Skip for STRAIGHT bitmaps (e.g., mask textures).
            if (isPremul && a != 0 && a != 255) {
                auto unpre = [a](uint8_t c) -> uint8_t {
                    int v = (c * 255 + a / 2) / a;
                    return static_cast<uint8_t>(v > 255 ? 255 : v);
                };
                r = unpre(r); g = unpre(g); b = unpre(b);
            }
            dstRow[x*4+0] = r;
            dstRow[x*4+1] = g;
            dstRow[x*4+2] = b;
            dstRow[x*4+3] = a;
        }
    }
    readBmp->Unmap();

    // Mutate in-place (always straight RGBA in the callback).
    mutate(rgba.data(), w, h);

    // Re-premultiply and upload, swapping to BGRA only if the bitmap is
    // BGRA8_UNORM. STRAIGHT bitmaps skip the premultiply. Inlined (rather
    // than calling UploadRGBA below) because this function predates the
    // anon-namespace helpers in source order.
    std::vector<uint8_t> staging(rgba.size());
    for (int i = 0; i < w * h; ++i) {
        uint8_t r = rgba[i*4+0], g = rgba[i*4+1], b = rgba[i*4+2], a = rgba[i*4+3];
        if (isPremul && a != 0 && a != 255) {
            r = static_cast<uint8_t>((r * a + 127) / 255);
            g = static_cast<uint8_t>((g * a + 127) / 255);
            b = static_cast<uint8_t>((b * a + 127) / 255);
        }
        if (isBGRA) {
            staging[i*4+0] = b; staging[i*4+1] = g; staging[i*4+2] = r;
        } else {
            staging[i*4+0] = r; staging[i*4+1] = g; staging[i*4+2] = b;
        }
        staging[i*4+3] = a;
    }
    D2D1_RECT_U dstRect = {0, 0, size.width, size.height};
    return SUCCEEDED(dst->CopyFromMemory(&dstRect, staging.data(), static_cast<UINT32>(w * 4)));
}

// BrushStamp + BrushStampTextured (HLSL, #162)
//
// Direct port of MetalRenderer.mm's `brushStamp` and `brushStampTextured`
// MSL kernels. Canvas is bound as a UAV (RWTexture2D<float4>) — the dab
// reads existing pixels and writes back to the same texture in one
// dispatch, scoped to the brush bbox so a 32-px dab on a 4096-px canvas
// touches ~1024 pixels instead of 16M. Same falloff / blend / stroke-
// layer semantics as Mac, including paper-texture (grain) modulation.
// The textured kernel samples shape.r — for BGRA8-loaded shapes that's
// the blue channel (brush shapes are grayscale in practice, so this is
// invisible).
namespace {

// Shared brush helpers (stroke-layer compositing across the 6 watercolor
// renderingModes — Glaze family 0..3, Blending family 4..5; grain
// paper-texture sampling for round + textured stamps). Concatenated into
// each kernel source string so D3DCompile sees one unit (no #include).
constexpr const char* kBrushHelpersHLSL = R"hlsl(
float4 compositeStrokeLayer(float4 existing, float stampAlpha, float ceilAlpha, float depositAlpha,
                            float3 color, int renderingMode, float pressure) {
    // renderingMode: 0..3 = Glaze (flat envelope + optional capped buildup),
    // 4..5 = Blending. Matches MetalRenderer.mm.
    if (renderingMode < 4) {
        // Glaze: max-alpha (the envelope of overlapping dabs) with a per-mode
        // intensity boost. Max-alpha is ripple-free; summing sub-saturating
        // dabs (Porter-Duff over) beads the soft fringe into visible stripes.
        // boost: 1.0, 1.15, 1.30, 1.45.
        float boost = 1.0 + float(renderingMode) * 0.15;
        float newAlpha = max(existing.a, min(1.0, stampAlpha * boost));
        // Preserve existing colour when it had higher alpha (overlapping dabs
        // keep the first-down colour rather than replacing it).
        float3 outRGB = (stampAlpha * boost >= existing.a)
            ? color * newAlpha
            : existing.rgb;
        // Buildup (#552 Procreate scrub-to-solid): each dab additionally
        // deposits ONCE (final fires only — growth re-stamps pass deposit 0,
        // keeping them idempotent) via Porter-Duff accumulation CAPPED at the
        // dab's un-grained envelope (ceilAlpha). Pixels already at envelope
        // no-op (no self-crossing deepening, no fringe striping); grain /
        // tip-texture holes climb toward the envelope with repeated passes.
        // depositAlpha == 0 leaves this branch bit-identical to the flat path.
        if (depositAlpha > 0.0) {
            float target = max(existing.a, min(1.0, ceilAlpha * boost));
            float accum = min(existing.a + min(1.0, depositAlpha * boost) * (1.0 - existing.a), target);
            if (accum > newAlpha) {
                // Re-derive the pixel DIRECTLY from the brush colour at the
                // new alpha — never incrementally from the stored bytes. The
                // stroke layer is mono-colour per stroke (pull-tinted dabs
                // aside), so this is exact. Both incremental forms fail in
                // RGBA8: unpremultiplying the stored bytes amplifies the
                // quantization error at small alpha (a purple scrub grew
                // pink/blue patches — field report 2026-08-19), and blending
                // a tiny deposit stalls low channels whose per-pass float
                // increment rounds to zero forever.
                outRGB = color * accum;
                newAlpha = accum;
            }
        }
        return float4(outRGB, newAlpha);
    }
    // Blending (4 = Uniform, 5 = Intense): pressure-gated blend of max-alpha
    // (flat, won't saturate at light/low-flow) and Porter-Duff "over" (builds
    // up as the stroke crosses itself). Build-up only engages at HARD pressure;
    // normal/medium pressure stays flat (k~0, pure max-alpha). Hard pressure ->
    // mostly over (a continuous back-and-forth stroke builds toward solid).
    // Intense engages a bit earlier than Uniform.
    float a = clamp(stampAlpha, 0.0, 1.0);
    float maxA = max(existing.a, a);
    float overA = a + existing.a * (1.0 - a);
    // Uniform: ramp 0.40 -> 0.85 ; Intense: 0.30 -> 0.80 (engages a bit
    // earlier). Moderate-hard pressure (~0.6-0.7) already builds up strongly;
    // normal/light (<=0.4) stays flat (k~0).
    float k = (renderingMode == 5)
        ? smoothstep(0.30, 0.80, pressure)
        : smoothstep(0.40, 0.85, pressure);
    float outA = lerp(maxA, overA, k);
    float3 outRGB = color * outA;
    return float4(outRGB, outA);
}

// Deterministic per-(pixel, dab) hash in [0,1) for the stochastically
// quantized wear deposits (#552 structured fill): the wanted per-dab wear is
// far below RGBA8 resolution and plain round-to-nearest would stall it at
// zero forever, so a 2/255 quantum is deposited with the matching
// probability instead. Dab centre in the inputs decorrelates passes (real
// scrubbing never repeats an exact sub-pixel centre). Identical arithmetic
// on Metal — cross-platform byte-exact for identical dab streams.
float hash01(uint2 pix, float cx, float cy) {
    uint h = pix.x * 374761393u + pix.y * 668265263u
           + uint(abs(cx) * 128.0) * 2246822519u
           + uint(abs(cy) * 128.0) * 3266489917u;
    h = (h ^ (h >> 13)) * 1274126177u;
    h = h ^ (h >> 16);
    return float(h & 0xFFFFu) / 65536.0;
}

// The grain under a pixel, graded, in [0,1] (0 recess, 1 peak). Multiply
// mode applies lerp(1, g, GrainDepth); height mode cuts it into a stencil.
// UV is canvas-anchored, so a stroke's overlapping dabs share one tooth;
// grainMode 0 (moving) adds a per-stroke offset, minus grainMovement x the
// dab centre (1 = pinned to the dab: smears along the stroke); 1
// (texturized) stays on the page. Band-limited: trilinear at the minification LOD, so a grain
// shrunk below a pixel averages instead of aliasing into full-contrast
// speckle (#552). The sampler must WRAP (UV passed unwrapped). Textures
// without mips clamp to level 0 = bilinear (#309).
float sampleGrainLod(
    Texture2D<float4> grainTex, SamplerState grainSamp,
    float2 pos,
    int grainMode, float grainScale, float grade, float grainDetail,
    uint grainW, uint grainH,
    float grainOffsetX, float grainOffsetY,
    float2 center, float grainMovement
) {
    float2 grainOff = (grainMode == 0) ? float2(grainOffsetX, grainOffsetY) - grainMovement * center : float2(0.0, 0.0);
    float2 uv = (pos + grainOff) / (max(grainScale, 0.01) * float2(float(grainW), float(grainH)));
    // Grain Detail: mip bias below the Nyquist LOD, 0..1 -> 0..-2 mips.
    // Sharper-than-Nyquist is SAFE under the subtract law — the residual
    // aliasing renders as granular tonal noise, not thresholded speckle
    // (same philosophy as the #309 shape bias). 0.5 = the tuned -1 default;
    // 0 = exact-band (soft, watery); 1 = -2 (max tooth).
    float lod = max(0.0, log2(1.0 / max(grainScale, 0.01)) - grainDetail * 2.0);
    float grainVal = grainTex.SampleLevel(grainSamp, uv, lod).r;
    if (grade > 0.0) {
        grainVal = pow(grainVal, 1.0 / (1.0 + grade * 4.0));
    }
    return grainVal;
}
)hlsl";

// Rounding a pixel between two dabs of the fused stamp exactly as the
// target's float store would (#767, docs/brush-stamp-batch.md point 4). D3D11
// does not pin down how a typed float16 UAV store rounds, so it is measured
// once per device (ProbeStoreRounding runs these same functions beside the
// store it probes), and a fused kernel rounds in registers only in a mode the
// probe matched. Exact integer and power-of-two arithmetic only: HLSL promises
// nothing about how f32tof16 rounds, and fxc may lower a divide to a
// reciprocal. Twin of magerieRoundAsStore in MetalRenderer.mm, whose
// nearest-even is half4(); the probe test holds both to the same JS
// references. A literal macro so the brush stamp sources and the probe source
// splice in ONE definition (as MAGERIE_DITHER_HLSL does).
#define MAGERIE_STORE_ROUND_HLSL R"hlsl(
float magerieHalfTowardZero(float x) {
    uint u = asuint(x);
    if ((u & 0x7F800000u) == 0x7F800000u) return x;             // inf, NaN pass through
    uint sign = u & 0x80000000u;
    float ax = asfloat(u & 0x7FFFFFFFu);
    if (ax >= 65536.0) return asfloat(sign | 0x477FE000u);      // 65504: toward zero never overflows
    if (ax < 6.103515625e-05) {                                 // half subnormals: 2^-24 steps
        return asfloat(sign | asuint(floor(ax * 16777216.0) * 5.9604644775390625e-08));
    }
    return asfloat(u & 0xFFFFE000u);
}
float magerieHalfNearestEven(float x) {
    uint u = asuint(x);
    if ((u & 0x7F800000u) == 0x7F800000u) return x;
    uint sign = u & 0x80000000u;
    uint mag = u & 0x7FFFFFFFu;
    if (mag >= 0x477FF000u) return asfloat(sign | 0x7F800000u); // 65520 and up round past 65504
    if (mag < 0x38800000u) {                                    // half subnormals: 2^-24 steps
        float r = asfloat(mag) * 16777216.0;                    // exact, below 1024
        float n = floor(r);
        float f = r - n;                                        // exact
        if (f > 0.5 || (f == 0.5 && (uint(n) & 1u) != 0u)) n += 1.0;
        return asfloat(sign | asuint(n * 5.9604644775390625e-08));
    }
    return asfloat(sign | ((mag + 0xFFFu + ((mag >> 13) & 1u)) & 0xFFFFE000u));
}
// mode: 1 = toward zero, 2 = nearest even, 3 = none (a 32F store that is exact).
float4 magerieRoundAsStore(float4 v, int mode) {
    if (mode == 3) return v;
    // Zero and the normal half range [2^-14, 65504], all paint values but the
    // faintest: one unsigned compare per channel (below 2^-14 wraps above it),
    // then bit operations. Subnormals, overflow, inf and NaN take the exact
    // scalar path.
    uint4 u = asuint(v);
    uint4 mag = u & 0x7FFFFFFFu;
    bool inRange = all((mag == 0u ? 0u : mag - 0x38800000u) <= 0x0EFFE000u);
    if (mode == 1) {
        if (inRange) return asfloat(u & 0xFFFFE000u);
        return float4(magerieHalfTowardZero(v.x), magerieHalfTowardZero(v.y),
                      magerieHalfTowardZero(v.z), magerieHalfTowardZero(v.w));
    }
    if (inRange) return asfloat((u + 0xFFFu + ((u >> 13) & 1u)) & 0xFFFFE000u);
    return float4(magerieHalfNearestEven(v.x), magerieHalfNearestEven(v.y),
                  magerieHalfNearestEven(v.z), magerieHalfNearestEven(v.w));
}
)hlsl"

// The fused stamp kernels are compiled once per rounding mode (FusedRoundMode):
// one of these is prepended to the brush stamp source, so a register-rounding
// kernel carries no texture round trip at all (the D3D11 twin of Metal's
// function constant; with the fence merely behind a runtime branch the
// register path lost to per-dab on Metal). The fused entry points exist only
// under a mode define, so a compile without one fails instead of quietly
// becoming the fence.
constexpr const char* kFusedRoundFenceHLSL       = "#define MAGERIE_FUSED_ROUND_MODE 0\n";
constexpr const char* kFusedRoundTowardZeroHLSL  = "#define MAGERIE_FUSED_ROUND_MODE 1\n";
constexpr const char* kFusedRoundNearestEvenHLSL = "#define MAGERIE_FUSED_ROUND_MODE 2\n";
constexpr const char* kFusedRoundExactHLSL       = "#define MAGERIE_FUSED_ROUND_MODE 3\n";

// The float-store rounding probe (#767): each thread stores one pixel of the
// probe values into an RGBA16F and an RGBA32F texture and writes the shader's
// two emulations beside it, so the host compares the store with exactly what
// a register-rounding fused kernel would compute (renderer/StoreRoundingProbe.h
// classifies the readback).
constexpr const char* kStoreRoundingProbeHLSL = MAGERIE_STORE_ROUND_HLSL R"hlsl(
RWTexture2D<float4>        Out16       : register(u0);
RWTexture2D<float4>        Out32       : register(u1);
RWStructuredBuffer<float4> TowardZero  : register(u2);
RWStructuredBuffer<float4> NearestEven : register(u3);
StructuredBuffer<float4>   Inputs      : register(t0);

cbuffer Params : register(b0) {
    uint Pixels;
    uint _pad0;
    uint _pad1;
    uint _pad2;
};

[numthreads(64, 1, 1)]
void csStoreRoundingProbe(uint3 gid : SV_DispatchThreadID) {
    if (gid.x >= Pixels) return;
    float4 v = Inputs[gid.x];
    Out16[uint2(gid.x, 0)] = v;
    Out32[uint2(gid.x, 0)] = v;
    TowardZero[gid.x] = magerieRoundAsStore(v, 1);
    NearestEven[gid.x] = magerieRoundAsStore(v, 2);
}
)hlsl";

struct StoreRoundingProbeParams {
    uint32_t pixels;
    uint32_t _pad0, _pad1, _pad2;
};
static_assert(sizeof(StoreRoundingProbeParams) % 16 == 0,
              "StoreRoundingProbeParams must be 16-byte aligned for cbuffer upload");

constexpr const char* kBrushStampHLSL = MAGERIE_STORE_ROUND_HLSL R"hlsl(
RWTexture2D<float4> Canvas   : register(u0);
Texture2D<float4>   MaskTex  : register(t0);
Texture2D<float4>   GrainTex : register(t1);
// Band-limited grain fetch (#552), both grain modes. Linear + mip + WRAP.
SamplerState        GrainSampler : register(s0);

cbuffer Params : register(b0) {
    float CenterX;
    float CenterY;
    float Radius;
    float Hardness;
    float ColorR;
    float ColorG;
    float ColorB;
    float ColorA;
    float Opacity;
    int   BlendMode;
    uint  Width;
    uint  Height;
    int   OriginX;
    int   OriginY;
    int   RenderingMode;
    uint  HasMask;
    uint  HasGrain;
    float GrainDepth;
    float GrainScale;
    float Grade;
    int   GrainMode;
    uint  GrainW;
    uint  GrainH;
    float GrainOffsetX;
    float GrainOffsetY;
    float Buildup;
    uint  GrainApply;   // 0 = multiply (soft alpha modulation), 1 = height/stencil
    float GrainDetail;  // grain mip bias: 0..1 -> 0..-2 mips (0.5 = tuned -1)
    float GrainDepthMin; // pressure-crush depth floor; < 0 = follow Depth
    uint  Quantize8;     // #574: 1 = 8-bit destination, round before store
    uint  AliasedShape;  // the Pixel brush: 0 = antialiased, 1 = round, 2 = square
    float GrainMovement;
    // Fused batch only (#767, csBrushStampBatchFused); unread by csBrushStamp.
    uint  FusedRegionW;
    uint  FusedRegionH;
    uint  FusedTilesX;     // bins across
    uint  FusedBinTile;    // bin edge in pixels (DabTileBins.h FusedBinTile)
};

// One round dab's effect on one pixel: the whole per-pixel math of a stamp,
// shared by csBrushStamp and csBrushStampBatchFused so the two cannot drift
// (#767, docs/brush-stamp-batch.md). The per-dab inputs are parameters that
// shadow the cbuffer fields of the same name; everything else is batch-wide.
// `px` is the pixel as the target holds it; returns false where the dab
// does not touch the pixel, else sets `px` to what the store would receive.
bool stampRoundPixel(uint2 texCoord, inout float4 px,
                     float CenterX, float CenterY, float Radius,
                     float Opacity, float Buildup) {

    float2 pos = float2(texCoord) + 0.5;
    float2 center = float2(CenterX, CenterY);
    float dist = length(pos - center);
    float falloff = 1.0;
    if (AliasedShape != 0u) {
        // The Pixel brush (docs/brush-pixel.md): the pixel is in or out, by
        // its centre. Whole-pixel centres and radii never tie on the edge.
        // Mirrors stampRoundPixel in MetalRenderer.mm.
        float2 off = abs(pos - center);
        bool inside = (AliasedShape == 2u) ? max(off.x, off.y) < Radius
                                           : dot(off, off) < Radius * Radius;
        if (!inside) return false;
    } else {
        if (dist > Radius) return false;

        // Hardness falloff: the soft inner core fades to 0 at the rim. Mirrors
        // brushStamp in MetalRenderer.mm so cross-platform parity holds.
        float t = dist / Radius;
        float falloffWidth = max(1.0 - Hardness, 0.001);
        float falloffT = saturate((t - Hardness) / falloffWidth);
        float shape = 1.0 - smoothstep(0.0, 1.0, falloffT);

        float pixelWidth = 1.0 / max(Radius, 1.0);
        float aa = 1.0 - smoothstep(1.0 - pixelWidth, 1.0, t);
        falloff = shape * aa;
    }

    // Canvas is PREMULTIPLIED RGBA8 — read returns premul, blend in premul
    // space, write back premul. Read EARLY: height-mode grain reads the
    // stroke's own accumulated alpha as WEAR. Matches Mac.
    float4 existing = px;

    // preGrain = the dab's UN-GRAINED envelope (shape falloff included, so
    // soft edges stay soft under buildup). Grain / mask modulate on top.
    float preGrain = ColorA * Opacity * falloff;
    float grainMul = 1.0;
    bool heightGrain = false;
    float pen = saturate(Opacity);

    // Grain (paper-texture) modulation — applied BEFORE the mask so the
    // grain shows even inside a tight selection. Same order as Mac.
    if (HasGrain != 0u) {
        if (GrainApply == 1u) {
            // AMPLIFIED SUBTRACT height model (#552 v2, after the Krita/
            // Photoshop reference formulas: Height = clamp(w*dab - tex)).
            // The grain recess (1-g)*depth is SUBTRACTED from an AMPLIFIED
            // pressure term, giving GRADED ink everywhere the lead clears
            // the tooth: a light touch leaves sparse, LIGHT-VALUED marks on
            // the peaks (the "can draw light" law); the 1.8x amplification
            // makes full pressure saturate to solid; mid pressure renders
            // rich noise-like tonal texture. No threshold, no band: the
            // subtract IS the gradation.
            float g = sampleGrainLod(
                GrainTex, GrainSampler, pos,
                GrainMode, GrainScale, Grade, GrainDetail,
                GrainW, GrainH,
                GrainOffsetX, GrainOffsetY,
                float2(CenterX, CenterY), GrainMovement);
            float lift = 1.8 * pen;
            // Scrub-to-solid: the coherent per-dab bite ADDS lift on final
            // fires, revisit-gated so a clean single pass stays put and
            // scrubbing deepens from existing marks outward.
            if (Buildup > 0.0) {
                // FREQUENT-SHALLOW (field 2026-08-19: the earlier rare-deep
                // tuning, amplitude 0.55 / exponent 10, made ~2 percent of dabs
                // bite hard enough to read as scattered dark DOTS). Same
                // average fill rate, redistributed: ~3x more frequent, 3x
                // shallower - individual bites sink below visibility and
                // overlapping shallow domes merge into cloud deepening that
                // the subtract law grades along the grain.
                float bite = pow(hash01(uint2(0u, 0u), CenterX, CenterY),
                                 3.0 / max(Buildup * (0.5 + pen), 0.05));
                float gate = 0.15 + 0.85 * smoothstep(0.0, 0.25, existing.a);
                // Capped, texture-modulated AND radially faded: a bitten
                // patch darkens like a pressure dwell — soft-centered, tooth
                // intact — never a hard-edged stamp (the tip silhouette was
                // cropping flat rectangles out of un-faded bites).
                float biteRadial = 1.0 - saturate(dist / Radius);
                lift += 0.15 * bite * gate * (0.4 + 0.6 * g) * biteRadial * biteRadial;
            }
            // PRESSURE CRUSH (Depth Min, #552): hard press flattens the
            // tooth. Effective depth slides from Depth to Depth Min over the
            // TOP ~30% of the pressure range (gate moved 0.5 -> 0.7, field
            // 2026-08-20: opening at mid pressure smoothed the whole working
            // range into a watery marker feel), so "press as hard as I can"
            // reaches SOLID while light AND mid marks keep the full grain.
            // GrainDepthMin < 0 = follow Depth (no crush; the default).
            float dmin = (GrainDepthMin < 0.0) ? GrainDepth : GrainDepthMin;
            float depth = lerp(GrainDepth, dmin, smoothstep(0.7, 1.0, pen));
            grainMul = saturate(lift - (1.0 - g) * depth);
            preGrain = ColorA * falloff;
            heightGrain = true;
        } else {
            float g = sampleGrainLod(
                GrainTex, GrainSampler, pos,
                GrainMode, GrainScale, Grade, GrainDetail,
                GrainW, GrainH,
                GrainOffsetX, GrainOffsetY,
                float2(CenterX, CenterY), GrainMovement);
            grainMul = lerp(1.0, g, GrainDepth);
        }
    }
    float maskMul = 1.0;
    if (HasMask != 0u) {
        maskMul = MaskTex.Load(int3(int(texCoord.x), int(texCoord.y), 0)).r;
    }
    float stampAlpha = preGrain * grainMul * maskMul;
    // Multiply-mode buildup (#552): grain floored at 0.05 so a pure-black
    // grain valley still fills under scrubbing; ceiling = the un-grained
    // envelope, mask-clamped. Height mode needs no deposit — the flip
    // lottery in the grain branch does all the accumulating, at full
    // opacity through the ordinary stamp path.
    float depositA = 0.0;
    if (Buildup > 0.0 && !heightGrain) {
        depositA = preGrain * max(grainMul, 0.05) * maskMul * Buildup;
    }
    if (stampAlpha <= 0.0 && depositA <= 0.0) return false;

    float4 result;

    if (BlendMode == 1) {
        // Erase — scale all channels by (1 - stampAlpha).
        result = existing * (1.0 - stampAlpha);
    } else if (BlendMode == 2) {
        result = compositeStrokeLayer(
            existing, stampAlpha, preGrain * maskMul, depositA,
            float3(ColorR, ColorG, ColorB),
            RenderingMode, Opacity);
    } else {
        // Normal — premultiplied Porter-Duff over.
        float3 brushColor = float3(ColorR, ColorG, ColorB);
        float outA = stampAlpha + existing.a * (1.0 - stampAlpha);
        float3 outRGB = brushColor * stampAlpha + existing.rgb * (1.0 - stampAlpha);
        result = float4(outRGB, outA);
    }

    // #574: round ONLY for an 8-bit destination. On the 16F stroke buffer this
    // round would snap the value to 1/255 before storage, which is precisely
    // what made a sub-LSB dab deposit nothing on Windows while Metal - which has
    // no explicit round and takes quantization from the hardware store - worked.
    px = Quantize8 ? roundHalfUpUNORM(result) : result;
    return true;
}

[numthreads(8, 8, 1)]
void csBrushStamp(uint3 gid : SV_DispatchThreadID) {
    uint2 texCoord = uint2(gid.x + uint(OriginX), gid.y + uint(OriginY));
    if (texCoord.x >= Width || texCoord.y >= Height) return;
    float4 px = Canvas[texCoord];
    if (!stampRoundPixel(texCoord, px, CenterX, CenterY, Radius, Opacity, Buildup)) return;
    Canvas[texCoord] = px;
}

// Fused round-dab batch (#767 finding 11, docs/brush-stamp-batch.md): ONE
// dispatch over the batch's union rect instead of one per dab. A thread owns
// one pixel, reads it once, applies its tile's dabs in batch order with the
// single-dab math, and rounds between dabs exactly as the per-dab path's
// store does, so the result is byte-identical: in registers where the store
// probe matched a mode (MAGERIE_FUSED_ROUND_MODE 1-3), else THROUGH the target
// (mode 0: write, read back). 16x16 groups = kFusedDabTile
// (src/core/canvas/DabTileBins.h) over the region; a pixel's dabs come from
// its BIN, binTile pixels on a side.
#ifdef MAGERIE_FUSED_ROUND_MODE
struct FusedDab {
    float x;
    float y;
    float radius;
    float opacity;
    float buildup;
};
StructuredBuffer<FusedDab> FusedDabs     : register(t2);
StructuredBuffer<uint2>    FusedRanges   : register(t3);  // per tile: (offset, count)
StructuredBuffer<uint>     FusedTileDabs : register(t4);

[numthreads(16, 16, 1)]
void csBrushStampBatchFused(uint3 gid : SV_DispatchThreadID) {
    if (gid.x >= FusedRegionW || gid.y >= FusedRegionH) return;
    uint2 texCoord = uint2(gid.x + uint(OriginX), gid.y + uint(OriginY));
    if (texCoord.x >= Width || texCoord.y >= Height) return;
    uint2 range = FusedRanges[(gid.y / FusedBinTile) * FusedTilesX + gid.x / FusedBinTile];
    if (range.y == 0) return;
    float4 px = Canvas[texCoord];
#if MAGERIE_FUSED_ROUND_MODE != 0
    bool touched = false;
#endif
    for (uint k = 0; k < range.y; ++k) {
        FusedDab d = FusedDabs[FusedTileDabs[range.x + k]];
        if (stampRoundPixel(texCoord, px, d.x, d.y, d.radius, d.opacity, d.buildup)) {
#if MAGERIE_FUSED_ROUND_MODE == 0
            // Round through the target exactly as the per-dab store does:
            // write, fence, read back (Metal: write, fence(), read). The fence
            // is load-bearing: without it fxc forwards the stored register to
            // the reload (no ld_uav_typed in the loop), the next dab reads the
            // UNROUNDED value, and Blending / buildup land one 8-bit step off.
            Canvas[texCoord] = px;
            DeviceMemoryBarrier();
            px = Canvas[texCoord];
#else
            px = magerieRoundAsStore(px, MAGERIE_FUSED_ROUND_MODE);
            touched = true;
#endif
        }
    }
#if MAGERIE_FUSED_ROUND_MODE != 0
    // Already rounded as the store rounds, so this store is exact.
    if (touched) Canvas[texCoord] = px;
#endif
}
#endif
)hlsl";

constexpr const char* kBrushStampTexturedHLSL = MAGERIE_STORE_ROUND_HLSL R"hlsl(
RWTexture2D<float4> Canvas   : register(u0);
Texture2D<float4>   ShapeTex : register(t0);
Texture2D<float4>   MaskTex  : register(t1);
Texture2D<float4>   GrainTex : register(t2);

// SHAPE sampler (clamp); grain is band-limited through GrainSampler (WRAP).
SamplerState        ShapeSampler : register(s0);
SamplerState        GrainSampler : register(s1);

cbuffer Params : register(b0) {
    float CenterX;
    float CenterY;
    float Radius;
    float Hardness;
    float ColorR;
    float ColorG;
    float ColorB;
    float ColorA;
    float Opacity;
    int   BlendMode;
    uint  Width;
    uint  Height;
    int   OriginX;
    int   OriginY;
    uint  ShapeW;
    uint  ShapeH;
    float Rotation;
    int   RenderingMode;
    uint  HasMask;
    uint  HasGrain;
    float GrainDepth;
    float GrainScale;
    float Grade;
    int   GrainMode;
    uint  GrainW;
    uint  GrainH;
    float GrainOffsetX;
    float GrainOffsetY;
    float Roundness;
    uint  FlipX;
    uint  FlipY;
    float Buildup;
    uint  GrainApply;   // 0 = multiply, 1 = height/stencil
    float GrainDetail;  // grain mip bias: 0..1 -> 0..-2 mips (0.5 = tuned -1)
    float GrainDepthMin; // pressure-crush depth floor; < 0 = follow Depth
    uint  Quantize8;     // #574: 1 = 8-bit destination, round before store
    float GrainMovement;
    uint  _padM0, _padM1, _padM2;
    // Fused batch only (#767, csBrushStampTexturedBatchFused).
    uint  FusedRegionW;
    uint  FusedRegionH;
    uint  FusedTilesX;     // bins across
    uint  FusedBinTile;    // bin edge in pixels (DabTileBins.h FusedBinTile)
};

// Per-dab constants of the textured stamp (#767): everything
// stampTexturedPixelK derives from the dab alone, not the pixel. The fused
// kernel computes them once per dab per thread group instead of once per
// pixel x dab; the single-dab kernel computes them per pixel through the same
// function, so the two cannot drift. MetalRenderer.mm's TexDabK twin. Per-dab
// inputs shadow the cbuffer fields of the same name.
struct TexDabK {
    float cosR;        // rotation into shape space
    float sinR;
    float shapeLod;    // shape mip level for the minification
    float duv;         // 0.25 canvas px in shape UV
    float pixelWidth;  // 1 canvas px of the AA ramp, in radii
};

TexDabK texDabK(float Radius, float Rotation) {
    TexDabK k;
    k.cosR = cos(-Rotation);
    k.sinR = sin(-Rotation);
    float texelsPerPixel = float(max(ShapeW, ShapeH)) / max(Radius * 2.0, 1.0);
    // Height mode samples the tip FULL-band (+0.25): see stampTexturedPixelK.
    bool heightField = (HasGrain != 0u && GrainApply == 1u);
    k.shapeLod = heightField
        ? max(0.0, log2(texelsPerPixel) + 0.25)
        : max(0.0, log2(texelsPerPixel) - 1.0);
    k.duv = 0.25 / max(Radius * 2.0, 1.0);
    k.pixelWidth = 1.0 / max(Radius, 1.0);
    return k;
}

// One textured dab's effect on one pixel, given the dab's texDabK; the body
// of csBrushStampTextured and csBrushStampTexturedBatchFused (#767,
// docs/brush-stamp-batch.md). Returns false where the dab does not touch the
// pixel.
bool stampTexturedPixelK(TexDabK kc, uint2 texCoord, inout float4 px,
                         float CenterX, float CenterY, float Radius,
                         float Opacity, float Buildup, float DabRoundness) {

    float2 pos = float2(texCoord) + 0.5;
    float2 center = float2(CenterX, CenterY);
    float2 delta = pos - center;

    // Square bounds early-out — keeps us inside the texCoord-to-shape
    // mapping range. Mac kernel does the same.
    if (abs(delta.x) > Radius || abs(delta.y) > Radius) return false;

    // Rotate the dab-local offset into the shape texture's UV frame.
    float cosR = kc.cosR;
    float sinR = kc.sinR;
    float2 rotated = float2(
        delta.x * cosR - delta.y * sinR,
        delta.x * sinR + delta.y * cosR);

    // Roundness squashes the minor axis into an ellipse; flips mirror the
    // shape. roundness=1 + no flip collapses `shaped` to `rotated`, so the
    // footprint is byte-identical to the circular case. Matches Mac.
    float2 shaped = float2(rotated.x, rotated.y / max(DabRoundness, 0.001));
    if (FlipX != 0u) shaped.x = -shaped.x;
    if (FlipY != 0u) shaped.y = -shaped.y;

    // Map shaped offset (in [-Radius, Radius]) to UV (in [0, 1]).
    float2 uv = shaped / (Radius * 2.0) + 0.5;
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return false;

    // .r assumes the shape texture is RGBA8 (pipeline-noise output) or
    // grayscale BGRA8 (loaded image). For BGRA8 colour shapes the
    // channel swap would matter — brushes are grayscale alpha masks in
    // practice, so this is fine.
    //
    // #309: filtered, not Load(). A 1024px shape stamped at a 20-40px dab is
    // 25-50x minification, and a point fetch stair-steps any clean edge.
    // Compute has no implicit derivatives, so the LOD comes from the
    // minification ratio; a single trilinear tap there still quantizes the
    // edge to the mip-texel grid, so take a 2x2 stratified average one level
    // sharper. Shapes without mips (pipeline outputs) clamp to level 0 =
    // bilinear, which is still better than truncation. Line-for-line the same
    // arithmetic as MetalRenderer.mm's brushStampTextured.
    // Height mode samples the tip FULL-band (+0.25): its interior speckle
    // joins a thresholded field, and the #309 sharp bias re-rolls aliased
    // noise per dab (ca8cd97a; this kernel missed it until 2026-10-10).
    float shapeLod = kc.shapeLod;
    // 0.25 canvas px in UV units; the uv axes are a rotation of the canvas
    // axes, which a box average doesn't care about.
    float duv = kc.duv;
    float shapeAlpha = 0.25 * (
        ShapeTex.SampleLevel(ShapeSampler, uv + float2(-duv, -duv), shapeLod).r +
        ShapeTex.SampleLevel(ShapeSampler, uv + float2( duv, -duv), shapeLod).r +
        ShapeTex.SampleLevel(ShapeSampler, uv + float2(-duv,  duv), shapeLod).r +
        ShapeTex.SampleLevel(ShapeSampler, uv + float2( duv,  duv), shapeLod).r);

    // Hardness acts as a contrast curve on the sampled shape alpha
    // (matches MetalRenderer.mm — hardness 0 = raw, 1 = crisp threshold).
    float contrast = 1.0 + Hardness * 9.0;
    shapeAlpha = saturate(pow(shapeAlpha, 1.0 / contrast));

    // Elliptical AA fringe at the footprint boundary (roundness=1 → circular).
    float dist = length(shaped);
    float pixelWidth = kc.pixelWidth;
    float aa = 1.0 - smoothstep(1.0 - pixelWidth, 1.0, dist / Radius);
    float falloff = shapeAlpha * aa;

    // Read EARLY: height-mode grain reads the stroke's own accumulated
    // alpha as WEAR (see csBrushStamp).
    float4 existing = px;

    float stampAlpha = ColorA * Opacity * falloff;
    float grainMul = 1.0;
    float envOpacity = Opacity;
    bool heightGrain = false;
    float pen = saturate(Opacity);
    float depositTex = shapeAlpha;
    if (HasGrain != 0u) {
        if (GrainApply == 1u) {
            // AMPLIFIED SUBTRACT height model — see csBrushStamp. The tip
            // gates coverage as a normalized SILHOUETTE mask (its interior
            // mips to a mean at dab scale).
            float g = sampleGrainLod(
                GrainTex, GrainSampler, pos,
                GrainMode, GrainScale, Grade, GrainDetail,
                GrainW, GrainH,
                GrainOffsetX, GrainOffsetY,
                float2(CenterX, CenterY), GrainMovement);
            float lift = 1.8 * pen;
            if (Buildup > 0.0) {
                // FREQUENT-SHALLOW (field 2026-08-19: the earlier rare-deep
                // tuning, amplitude 0.55 / exponent 10, made ~2 percent of dabs
                // bite hard enough to read as scattered dark DOTS). Same
                // average fill rate, redistributed: ~3x more frequent, 3x
                // shallower - individual bites sink below visibility and
                // overlapping shallow domes merge into cloud deepening that
                // the subtract law grades along the grain.
                float bite = pow(hash01(uint2(0u, 0u), CenterX, CenterY),
                                 3.0 / max(Buildup * (0.5 + pen), 0.05));
                float gate = 0.15 + 0.85 * smoothstep(0.0, 0.25, existing.a);
                // Capped, texture-modulated AND radially faded: a bitten
                // patch darkens like a pressure dwell — soft-centered, tooth
                // intact — never a hard-edged stamp (the tip silhouette was
                // cropping flat rectangles out of un-faded bites).
                float biteRadial = 1.0 - saturate(dist / Radius);
                lift += 0.15 * bite * gate * (0.4 + 0.6 * g) * biteRadial * biteRadial;
            }
            // PRESSURE CRUSH (Depth Min, #552): hard press flattens the
            // tooth. Effective depth slides from Depth to Depth Min over the
            // TOP ~30% of the pressure range (gate moved 0.5 -> 0.7, field
            // 2026-08-20: opening at mid pressure smoothed the whole working
            // range into a watery marker feel), so "press as hard as I can"
            // reaches SOLID while light AND mid marks keep the full grain.
            // GrainDepthMin < 0 = follow Depth (no crush; the default).
            float dmin = (GrainDepthMin < 0.0) ? GrainDepth : GrainDepthMin;
            float depth = lerp(GrainDepth, dmin, smoothstep(0.7, 1.0, pen));
            float shapeMask = smoothstep(0.15, 0.45, shapeAlpha);
            grainMul = saturate(lift - (1.0 - g) * depth) * shapeMask;
            stampAlpha = ColorA * aa * grainMul;
            envOpacity = 1.0;
            heightGrain = true;
        } else {
            float g = sampleGrainLod(
                GrainTex, GrainSampler, pos,
                GrainMode, GrainScale, Grade, GrainDetail,
                GrainW, GrainH,
                GrainOffsetX, GrainOffsetY,
                float2(CenterX, CenterY), GrainMovement);
            grainMul = lerp(1.0, g, GrainDepth);
            stampAlpha *= grainMul;
            depositTex = shapeAlpha * grainMul;
        }
    }
    float maskMul = 1.0;
    if (HasMask != 0u) {
        maskMul = MaskTex.Load(int3(int(texCoord.x), int(texCoord.y), 0)).r;
        stampAlpha *= maskMul;
    }
    float quadEnv = ColorA * envOpacity * aa * maskMul;
    // Multiply-mode buildup (#552): ceiling is the QUAD envelope (tip
    // texture excluded — scrubbing fills the tip's own speckle holes toward
    // a solid footprint); the deposit carries texture x grain, floored so
    // near-black texels still fill gradually. Height mode needs no deposit —
    // the flip lottery does all the accumulating.
    float depositA = 0.0;
    if (Buildup > 0.0 && !heightGrain) {
        depositA = quadEnv * max(depositTex, 0.05) * Buildup;
    }
    if (stampAlpha <= 0.0 && depositA <= 0.0) return false;

    float4 result;

    if (BlendMode == 1) {
        result = existing * (1.0 - stampAlpha);
    } else if (BlendMode == 2) {
        result = compositeStrokeLayer(
            existing, stampAlpha, quadEnv, depositA,
            float3(ColorR, ColorG, ColorB),
            RenderingMode, Opacity);
    } else {
        float3 brushColor = float3(ColorR, ColorG, ColorB);
        float outA = stampAlpha + existing.a * (1.0 - stampAlpha);
        float3 outRGB = brushColor * stampAlpha + existing.rgb * (1.0 - stampAlpha);
        result = float4(outRGB, outA);
    }

    // #574: round ONLY for an 8-bit destination. On the 16F stroke buffer this
    // round would snap the value to 1/255 before storage, which is precisely
    // what made a sub-LSB dab deposit nothing on Windows while Metal - which has
    // no explicit round and takes quantization from the hardware store - worked.
    px = Quantize8 ? roundHalfUpUNORM(result) : result;
    return true;
}
)hlsl" R"hlsl(
bool stampTexturedPixel(uint2 texCoord, inout float4 px,
                        float CenterX, float CenterY, float Radius,
                        float Opacity, float Buildup, float Rotation) {
    TexDabK kc = texDabK(Radius, Rotation);
    return stampTexturedPixelK(kc, texCoord, px, CenterX, CenterY, Radius, Opacity, Buildup, Roundness);
}

[numthreads(8, 8, 1)]
void csBrushStampTextured(uint3 gid : SV_DispatchThreadID) {
    uint2 texCoord = uint2(gid.x + uint(OriginX), gid.y + uint(OriginY));
    if (texCoord.x >= Width || texCoord.y >= Height) return;
    float4 px = Canvas[texCoord];
    if (!stampTexturedPixel(texCoord, px, CenterX, CenterY, Radius, Opacity, Buildup, Rotation)) return;
    Canvas[texCoord] = px;
}

// Fused textured-dab batch: csBrushStampBatchFused's twin, with a per-dab
// rotation and roundness (the stroke's, times the dab's tilt oval),
// compiled per rounding mode the same way.
#ifdef MAGERIE_FUSED_ROUND_MODE
struct FusedTexturedDab {
    float x;
    float y;
    float radius;
    float opacity;
    float buildup;
    float rotation;
    float roundness;
};
StructuredBuffer<FusedTexturedDab> FusedDabs     : register(t3);
StructuredBuffer<uint2>            FusedRanges   : register(t4);
StructuredBuffer<uint>             FusedTileDabs : register(t5);

// Threads in a fused-stamp group: kFusedDabTile^2 (DabTileBins.h), asserted
// where the textured fused batch is dispatched.
static const uint kFusedGroupThreads = 256;
groupshared FusedTexturedDab tgDabs[kFusedGroupThreads];
groupshared TexDabK tgK[kFusedGroupThreads];

[numthreads(16, 16, 1)]
void csBrushStampTexturedBatchFused(uint3 gid : SV_DispatchThreadID,
                                    uint3 groupId : SV_GroupID,
                                    uint lid : SV_GroupIndex) {
    // Each dab's constants (texDabK) are computed once per group, not once
    // per pixel: the group shares one bin, so one list. Every thread stays to
    // the end for the barriers; threads outside the region or canvas just do
    // not stamp. The bin comes from the group's origin, which names the same
    // bin as any of its pixels (the bin edge is a power of two from
    // kFusedDabTile up) and keeps the loop bound group-uniform, as fxc
    // requires around a GroupMemoryBarrierWithGroupSync.
    uint2 texCoord = uint2(gid.x + uint(OriginX), gid.y + uint(OriginY));
    uint2 groupOrigin = groupId.xy * 16u;
    uint2 range = FusedRanges[(groupOrigin.y / FusedBinTile) * FusedTilesX + groupOrigin.x / FusedBinTile];
    const bool active = gid.x < FusedRegionW && gid.y < FusedRegionH &&
                        texCoord.x < Width && texCoord.y < Height;
    float4 px = float4(0.0, 0.0, 0.0, 0.0);
    if (active && range.y > 0) px = Canvas[texCoord];
#if MAGERIE_FUSED_ROUND_MODE != 0
    bool touched = false;
#endif
    for (uint chunkStart = 0; chunkStart < range.y; chunkStart += kFusedGroupThreads) {
        const uint n = min(kFusedGroupThreads, range.y - chunkStart);
        GroupMemoryBarrierWithGroupSync();
        if (lid < n) {
            FusedTexturedDab d = FusedDabs[FusedTileDabs[range.x + chunkStart + lid]];
            tgDabs[lid] = d;
            tgK[lid] = texDabK(d.radius, d.rotation);
        }
        GroupMemoryBarrierWithGroupSync();
        if (active) {
            for (uint k = 0; k < n; ++k) {
                FusedTexturedDab d = tgDabs[k];
                if (stampTexturedPixelK(tgK[k], texCoord, px, d.x, d.y, d.radius, d.opacity, d.buildup, d.roundness)) {
#if MAGERIE_FUSED_ROUND_MODE == 0
                    // Round through the target exactly as the per-dab store
                    // does: write, fence, read back (Metal: write, fence(),
                    // read). The fence is load-bearing: without it fxc
                    // forwards the stored register to the reload (no
                    // ld_uav_typed in the loop), the next dab reads the
                    // UNROUNDED value, and Blending / buildup land one 8-bit
                    // step off.
                    Canvas[texCoord] = px;
                    DeviceMemoryBarrier();
                    px = Canvas[texCoord];
#else
                    px = magerieRoundAsStore(px, MAGERIE_FUSED_ROUND_MODE);
                    touched = true;
#endif
                }
            }
        }
    }
#if MAGERIE_FUSED_ROUND_MODE != 0
    // Already rounded as the store rounds, so this store is exact.
    if (active && touched) Canvas[texCoord] = px;
#endif
}
#endif
)hlsl";

struct BrushStampParams {
    float x, y;
    float radius;
    float hardness;
    float r, g, b, a;
    float opacity;
    int32_t blendMode;
    uint32_t width, height;
    int32_t originX, originY;
    int32_t renderingMode;
    uint32_t hasMask;
    uint32_t hasGrain;
    float grainDepth;
    float grainScale;
    float grade;
    int32_t grainMode;
    uint32_t grainW, grainH;
    float grainOffsetX, grainOffsetY;
    float buildup;
    uint32_t grainApply;
    float grainDetail;
    float grainDepthMin;
    uint32_t quantize8;   // #574: mirrors cbuffer Quantize8
    uint32_t aliasedShape;  // mirrors cbuffer AliasedShape (the Pixel brush)
    float grainMovement;
    // Fused batch only (#767); 0 for a single dab.
    uint32_t fusedRegionW, fusedRegionH;
    uint32_t fusedTilesX;
    uint32_t fusedBinTile;
};
static_assert(sizeof(BrushStampParams) % 16 == 0,
              "BrushStampParams must be 16-byte aligned for cbuffer upload");

struct BrushStampTexturedParams {
    float x, y;
    float radius;
    float hardness;
    float r, g, b, a;
    float opacity;
    int32_t blendMode;
    uint32_t width, height;
    int32_t originX, originY;
    uint32_t shapeW, shapeH;
    float rotation;
    int32_t renderingMode;
    uint32_t hasMask;
    uint32_t hasGrain;
    float grainDepth;
    float grainScale;
    float grade;
    int32_t grainMode;
    uint32_t grainW, grainH;
    float grainOffsetX, grainOffsetY;
    float roundness;
    uint32_t flipX, flipY;
    float buildup;
    uint32_t grainApply;
    float grainDetail;
    float grainDepthMin;
    uint32_t quantize8;   // #574: mirrors cbuffer Quantize8
    float grainMovement;
    uint32_t _padM0, _padM1, _padM2;
    // Fused batch only (#767); 0 for a single dab.
    uint32_t fusedRegionW, fusedRegionH;
    uint32_t fusedTilesX;
    uint32_t fusedBinTile;
};
static_assert(sizeof(BrushStampTexturedParams) % 16 == 0,
              "BrushStampTexturedParams must be 16-byte aligned for cbuffer upload");

// An immutable StructuredBuffer SRV over `count` elements of `stride` bytes.
ComPtr<ID3D11ShaderResourceView> CreateStructuredSRV(ID3D11Device* device, const void* data,
                                                     UINT stride, UINT count) {
    if (!device || !data || stride == 0 || count == 0) return nullptr;
    D3D11_BUFFER_DESC bd = {};
    bd.ByteWidth = stride * count;
    bd.Usage = D3D11_USAGE_IMMUTABLE;
    bd.BindFlags = D3D11_BIND_SHADER_RESOURCE;
    bd.MiscFlags = D3D11_RESOURCE_MISC_BUFFER_STRUCTURED;
    bd.StructureByteStride = stride;
    D3D11_SUBRESOURCE_DATA init = {};
    init.pSysMem = data;
    ComPtr<ID3D11Buffer> buffer;
    if (FAILED(device->CreateBuffer(&bd, &init, buffer.GetAddressOf()))) return nullptr;
    D3D11_SHADER_RESOURCE_VIEW_DESC srvDesc = {};
    srvDesc.Format = DXGI_FORMAT_UNKNOWN;
    srvDesc.ViewDimension = D3D11_SRV_DIMENSION_BUFFER;
    srvDesc.Buffer.FirstElement = 0;
    srvDesc.Buffer.NumElements = count;
    ComPtr<ID3D11ShaderResourceView> srv;
    if (FAILED(device->CreateShaderResourceView(buffer.Get(), &srvDesc, srv.GetAddressOf()))) return nullptr;
    return srv;
}

// The single-dab dispatch region of BrushStampBatch / BrushStampTexturedBatch
// (the fused batch must cover exactly these pixels per dab).
bool SingleDabRegionD3D(float cx, float cy, float radius, int W, int H, FusedDabRect& out) {
    if (radius <= 0.0f) return false;
    out.minX = std::max(0, static_cast<int>(std::floor(cx - radius)));
    out.minY = std::max(0, static_cast<int>(std::floor(cy - radius)));
    out.maxX = std::min(W, static_cast<int>(std::ceil(cx + radius)) + 1);
    out.maxY = std::min(H, static_cast<int>(std::ceil(cy + radius)) + 1);
    return out.maxX - out.minX > 0 && out.maxY - out.minY > 0;
}

}  // namespace

// ---- Float-store rounding probe (#767) --------------------------------------
// Measures how this GPU's typed float UAV stores round, so the fused dab stamp
// can round between dabs in registers exactly as the store would
// (docs/brush-stamp-batch.md point 4). The probe values, the classifier and
// the log line are platform-free and shared with the Metal renderer
// (renderer/StoreRoundingProbe.h); this is the D3D11 dispatch and readback.
// CreateDeviceResources runs it for every device, so a device-lost recreate
// re-probes. A failure, a timeout or anything short of a clean match keeps
// the fused stamp on the texture round trip (the fence).
void D2DRenderer::ProbeStoreRounding() {
    const auto d3d = _d3dContext.Lock();
    StoreRoundingProbe probe;
    probe.half = StoreRoundingProbe::Half::Failed;
    _storeProbeDevice = _d3dDevice.Get();

    ComPtr<IDXGIDevice> dxgiDevice;
    ComPtr<IDXGIAdapter> adapter;
    DXGI_ADAPTER_DESC adapterDesc = {};
    if (_d3dDevice && SUCCEEDED(_d3dDevice.As(&dxgiDevice)) &&
        SUCCEEDED(dxgiDevice->GetAdapter(adapter.GetAddressOf())) &&
        SUCCEEDED(adapter->GetDesc(&adapterDesc))) {
        probe.device = os::WideToUtf8(adapterDesc.Description);
    }

    auto finish = [&]() {
        _storeProbe = std::move(probe);
        const bool registers16 = FusedRoundMode(DXGI_FORMAT_R16G16B16A16_FLOAT) != 0;
        const bool registers32 = FusedRoundMode(DXGI_FORMAT_R32G32B32A32_FLOAT) != 0;
        fprintf(stderr, "[Magerie] %s\n",
                storeprobe::Describe(_storeProbe, registers16, registers32).c_str());
        fflush(stderr);
    };
    if (!_d3dDevice || !d3d) {
        probe.detail = "no device";
        return finish();
    }
    ID3D11ComputeShader* shader = GetOrCompileComputeShader(kStoreRoundingProbeHLSL, "csStoreRoundingProbe");
    if (!shader) {
        probe.detail = "the probe kernel did not compile";
        return finish();
    }

    const std::vector<float> inputs = storeprobe::Inputs();
    const UINT pixels = static_cast<UINT>(inputs.size() / 4);

    // The two stores under test, and a staging copy of each to read back.
    D3D11_TEXTURE2D_DESC td = {};
    td.Width = pixels;
    td.Height = 1;
    td.MipLevels = 1;
    td.ArraySize = 1;
    td.SampleDesc.Count = 1;
    td.Usage = D3D11_USAGE_DEFAULT;
    td.BindFlags = D3D11_BIND_UNORDERED_ACCESS;
    D3D11_TEXTURE2D_DESC sd = td;
    sd.Usage = D3D11_USAGE_STAGING;
    sd.BindFlags = 0;
    sd.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
    ComPtr<ID3D11Texture2D> t16, t32, s16, s32;
    td.Format = sd.Format = DXGI_FORMAT_R16G16B16A16_FLOAT;
    const bool textures16 = SUCCEEDED(_d3dDevice->CreateTexture2D(&td, nullptr, t16.GetAddressOf())) &&
                            SUCCEEDED(_d3dDevice->CreateTexture2D(&sd, nullptr, s16.GetAddressOf()));
    td.Format = sd.Format = DXGI_FORMAT_R32G32B32A32_FLOAT;
    const bool textures32 = SUCCEEDED(_d3dDevice->CreateTexture2D(&td, nullptr, t32.GetAddressOf())) &&
                            SUCCEEDED(_d3dDevice->CreateTexture2D(&sd, nullptr, s32.GetAddressOf()));

    // The shader's two emulations, one float4 per probe pixel.
    D3D11_BUFFER_DESC bd = {};
    bd.ByteWidth = pixels * 16;
    bd.Usage = D3D11_USAGE_DEFAULT;
    bd.BindFlags = D3D11_BIND_UNORDERED_ACCESS;
    bd.MiscFlags = D3D11_RESOURCE_MISC_BUFFER_STRUCTURED;
    bd.StructureByteStride = 16;
    D3D11_BUFFER_DESC sbd = bd;
    sbd.Usage = D3D11_USAGE_STAGING;
    sbd.BindFlags = 0;
    sbd.MiscFlags = 0;
    sbd.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
    ComPtr<ID3D11Buffer> tz, ne, stz, sne;
    const bool buffers = SUCCEEDED(_d3dDevice->CreateBuffer(&bd, nullptr, tz.GetAddressOf())) &&
                         SUCCEEDED(_d3dDevice->CreateBuffer(&bd, nullptr, ne.GetAddressOf())) &&
                         SUCCEEDED(_d3dDevice->CreateBuffer(&sbd, nullptr, stz.GetAddressOf())) &&
                         SUCCEEDED(_d3dDevice->CreateBuffer(&sbd, nullptr, sne.GetAddressOf()));

    D3D11_UNORDERED_ACCESS_VIEW_DESC bufferUav = {};
    bufferUav.Format = DXGI_FORMAT_UNKNOWN;
    bufferUav.ViewDimension = D3D11_UAV_DIMENSION_BUFFER;
    bufferUav.Buffer.NumElements = pixels;
    ComPtr<ID3D11UnorderedAccessView> u16, u32, utz, une;
    ComPtr<ID3D11ShaderResourceView> inputSRV;
    const bool views = textures16 && textures32 && buffers &&
        SUCCEEDED(_d3dDevice->CreateUnorderedAccessView(t16.Get(), nullptr, u16.GetAddressOf())) &&
        SUCCEEDED(_d3dDevice->CreateUnorderedAccessView(t32.Get(), nullptr, u32.GetAddressOf())) &&
        SUCCEEDED(_d3dDevice->CreateUnorderedAccessView(tz.Get(), &bufferUav, utz.GetAddressOf())) &&
        SUCCEEDED(_d3dDevice->CreateUnorderedAccessView(ne.Get(), &bufferUav, une.GetAddressOf())) &&
        (inputSRV = CreateStructuredSRV(_d3dDevice.Get(), inputs.data(), 16, pixels)) != nullptr;
    const StoreRoundingProbeParams params = { pixels, 0u, 0u, 0u };
    if (!views || !UploadComputeConstants(&params, sizeof(params))) {
        probe.detail = "could not allocate probe resources";
        return finish();
    }

    ID3D11UnorderedAccessView* uavs[] = { u16.Get(), u32.Get(), utz.Get(), une.Get() };
    UINT initialCounts[] = { 0, 0, 0, 0 };
    d3d->CSSetUnorderedAccessViews(0, 4, uavs, initialCounts);
    ID3D11ShaderResourceView* srvs[] = { inputSRV.Get() };
    d3d->CSSetShaderResources(0, 1, srvs);
    ID3D11Buffer* cbs[] = { _computeConstantBuffer.Get() };
    d3d->CSSetConstantBuffers(0, 1, cbs);
    DispatchCompute(shader, 1, 1, 1);  // one group of 64 covers the 10 probe pixels
    ID3D11UnorderedAccessView* nullUavs[] = { nullptr, nullptr, nullptr, nullptr };
    d3d->CSSetUnorderedAccessViews(0, 4, nullUavs, initialCounts);
    ID3D11ShaderResourceView* nullSrvs[] = { nullptr };
    d3d->CSSetShaderResources(0, 1, nullSrvs);
    d3d->CopyResource(s16.Get(), t16.Get());
    d3d->CopyResource(s32.Get(), t32.Get());
    d3d->CopyResource(stz.Get(), tz.Get());
    d3d->CopyResource(sne.Get(), ne.Get());

    // Wait for the GPU with a deadline, not a blocking Map: a wedged device
    // must leave the fence on, not hang startup.
    D3D11_QUERY_DESC qd = {};
    qd.Query = D3D11_QUERY_EVENT;
    ComPtr<ID3D11Query> done;
    if (FAILED(_d3dDevice->CreateQuery(&qd, done.GetAddressOf()))) {
        probe.detail = "could not create the completion query";
        return finish();
    }
    d3d->End(done.Get());
    d3d->Flush();
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(2);
    for (;;) {
        BOOL finished = FALSE;
        const HRESULT hr = d3d->GetData(done.Get(), &finished, sizeof(finished), 0);
        if (hr == S_OK && finished) break;
        if (FAILED(hr)) {
            char buf[64];
            std::snprintf(buf, sizeof(buf), "completion query failed (HRESULT 0x%08lX)", static_cast<unsigned long>(hr));
            probe.detail = buf;
            return finish();
        }
        if (std::chrono::steady_clock::now() > deadline) {
            probe.detail = "timed out";
            return finish();
        }
        std::this_thread::yield();
    }

    D3D11_MAPPED_SUBRESOURCE m16 = {}, m32 = {}, mtz = {}, mne = {};
    const bool mapped16 = SUCCEEDED(d3d->Map(s16.Get(), 0, D3D11_MAP_READ, 0, &m16));
    const bool mapped32 = SUCCEEDED(d3d->Map(s32.Get(), 0, D3D11_MAP_READ, 0, &m32));
    const bool mappedTz = SUCCEEDED(d3d->Map(stz.Get(), 0, D3D11_MAP_READ, 0, &mtz));
    const bool mappedNe = SUCCEEDED(d3d->Map(sne.Get(), 0, D3D11_MAP_READ, 0, &mne));
    if (mapped16 && mapped32 && mappedTz && mappedNe) {
        storeprobe::Classify(probe, inputs, static_cast<const uint16_t*>(m16.pData),
                             static_cast<const float*>(mtz.pData), static_cast<const float*>(mne.pData),
                             static_cast<const float*>(m32.pData));
    } else {
        probe.detail = "could not map the probe readback";
    }
    if (mapped16) d3d->Unmap(s16.Get(), 0);
    if (mapped32) d3d->Unmap(s32.Get(), 0);
    if (mappedTz) d3d->Unmap(stz.Get(), 0);
    if (mappedNe) d3d->Unmap(sne.Get(), 0);
    finish();
}

int D2DRenderer::FusedRoundMode(DXGI_FORMAT format) {
    if (_forceFusedRoundFence) return 0;
    // CreateDeviceResources probes every device; this is the backstop. The
    // probe binds compute state of its own, so callers ask before binding.
    if (_storeProbeDevice != _d3dDevice.Get()) ProbeStoreRounding();
    if (format == DXGI_FORMAT_R16G16B16A16_FLOAT) {
        switch (_storeProbe.half) {
            case StoreRoundingProbe::Half::TowardZero: return 1;
            case StoreRoundingProbe::Half::NearestEven: return 2;
            default: return 0;   // unprobed, failed or other: the fence
        }
    }
    if (format == DXGI_FORMAT_R32G32B32A32_FLOAT) return _storeProbe.float32Exact ? 3 : 0;
    return 0;
}

// One fused kernel per (round / textured, rounding mode), each a literal
// compile with its own prewarm row (StartComputeShaderPrewarm).
ID3D11ComputeShader* D2DRenderer::FusedStampShader(bool textured, int roundMode) {
    if (textured) {
        switch (roundMode) {
            case 0: return GetOrCompileComputeShader(
                std::string(kFusedRoundFenceHLSL) + kUNORMRoundHLSL + kBrushHelpersHLSL + kBrushStampTexturedHLSL,
                "csBrushStampTexturedBatchFused");
            case 1: return GetOrCompileComputeShader(
                std::string(kFusedRoundTowardZeroHLSL) + kUNORMRoundHLSL + kBrushHelpersHLSL + kBrushStampTexturedHLSL,
                "csBrushStampTexturedBatchFused");
            case 2: return GetOrCompileComputeShader(
                std::string(kFusedRoundNearestEvenHLSL) + kUNORMRoundHLSL + kBrushHelpersHLSL + kBrushStampTexturedHLSL,
                "csBrushStampTexturedBatchFused");
            case 3: return GetOrCompileComputeShader(
                std::string(kFusedRoundExactHLSL) + kUNORMRoundHLSL + kBrushHelpersHLSL + kBrushStampTexturedHLSL,
                "csBrushStampTexturedBatchFused");
            default: return nullptr;
        }
    }
    switch (roundMode) {
        case 0: return GetOrCompileComputeShader(
            std::string(kFusedRoundFenceHLSL) + kUNORMRoundHLSL + kBrushHelpersHLSL + kBrushStampHLSL,
            "csBrushStampBatchFused");
        case 1: return GetOrCompileComputeShader(
            std::string(kFusedRoundTowardZeroHLSL) + kUNORMRoundHLSL + kBrushHelpersHLSL + kBrushStampHLSL,
            "csBrushStampBatchFused");
        case 2: return GetOrCompileComputeShader(
            std::string(kFusedRoundNearestEvenHLSL) + kUNORMRoundHLSL + kBrushHelpersHLSL + kBrushStampHLSL,
            "csBrushStampBatchFused");
        case 3: return GetOrCompileComputeShader(
            std::string(kFusedRoundExactHLSL) + kUNORMRoundHLSL + kBrushHelpersHLSL + kBrushStampHLSL,
            "csBrushStampBatchFused");
        default: return nullptr;
    }
}

bool D2DRenderer::TryComputeBrushStamp(ID2D1Bitmap1* canvas, ID2D1Bitmap1* maskTex,
                                        ID2D1Bitmap1* grainTex,
                                        float x, float y, float radius, float hardness,
                                        float r, float g, float b, float a,
                                        float opacity, int blendMode, int renderingMode,
                                        float grainDepth, float grainScale,
                                        int grainMode, float grade,
                                        float grainOffsetX, float grainOffsetY,
                                        float buildup, int grainApply, float grainDetail, float grainDepthMin,
                                        int aliasedShape, float grainMovement) {
    if (!canvas || radius <= 0.0f) return false;

    D2D1_SIZE_U size = canvas->GetPixelSize();
    const int W = static_cast<int>(size.width);
    const int H = static_cast<int>(size.height);
    if (W <= 0 || H <= 0) return false;

    // Brush bbox — clamp to canvas, then bail if it's empty. Matches the
    // Mac dispatch bounds (avoids dispatching threads that hit the early-
    // out branch unnecessarily on a 4096² canvas with a 32-px dab).
    const int minX = std::max(0, static_cast<int>(std::floor(x - radius)));
    const int minY = std::max(0, static_cast<int>(std::floor(y - radius)));
    const int maxX = std::min(W, static_cast<int>(std::ceil(x + radius)) + 1);
    const int maxY = std::min(H, static_cast<int>(std::ceil(y + radius)) + 1);
    const int regionW = maxX - minX;
    const int regionH = maxY - minY;
    if (regionW <= 0 || regionH <= 0) return true;  // nothing to draw — succeeded trivially

    const D2D1_SIZE_U grainSize = grainTex ? grainTex->GetPixelSize() : D2D1_SIZE_U{ 0, 0 };
    if (grainTex && (grainSize.width == 0 || grainSize.height == 0)) return false;

    BrushStampParams params = {};
    // #574: skip the pre-store round when the destination is float,
    // otherwise the 16F stroke buffer receives values already snapped to 1/255.
    params.quantize8 = DestinationQuantizesTo8Bit(canvas) ? 1u : 0u;
    params.x = x;
    params.y = y;
    params.radius = radius;
    params.hardness = hardness;
    params.r = r;
    params.g = g;
    params.b = b;
    params.a = a;
    params.opacity = opacity;
    params.blendMode = blendMode;
    params.width = static_cast<uint32_t>(W);
    params.height = static_cast<uint32_t>(H);
    params.originX = minX;
    params.originY = minY;
    params.renderingMode = renderingMode;
    params.hasMask = maskTex ? 1u : 0u;
    params.hasGrain = grainTex ? 1u : 0u;
    params.grainDepth = grainDepth;
    params.grainScale = grainScale;
    params.grade = grade;
    params.grainMode = grainMode;
    params.grainW = static_cast<uint32_t>(grainSize.width);
    params.grainH = static_cast<uint32_t>(grainSize.height);
    params.grainOffsetX = grainOffsetX;
    params.grainOffsetY = grainOffsetY;
    params.grainMovement = grainMovement;
    params.buildup = buildup;
    params.grainApply = static_cast<uint32_t>(grainApply);
    params.grainDetail = grainDetail;
    params.grainDepthMin = grainDepthMin;
    params.aliasedShape = static_cast<uint32_t>(aliasedShape);
    // s0: the WRAP sampler for the band-limited grain fetch (#552).
    return RunCompute({ .hlsl = std::string(kUNORMRoundHLSL) + kBrushHelpersHLSL + kBrushStampHLSL,
                        .entry = "csBrushStamp", .out = { canvas }, .in = { maskTex, grainTex },
                        .samplers = { GetLinearWrapSampler() } },
                      params, regionW, regionH);
}

bool D2DRenderer::TryComputeBrushStampTextured(ID2D1Bitmap1* canvas, ID2D1Bitmap1* shapeTex,
                                                ID2D1Bitmap1* maskTex,
                                                ID2D1Bitmap1* grainTex,
                                                float x, float y, float radius, float hardness,
                                                float r, float g, float b, float a,
                                                float opacity, int blendMode, float rotation,
                                                int renderingMode,
                                                float grainDepth, float grainScale,
                                                int grainMode, float grade,
                                                float roundness, bool flipX, bool flipY,
                                                float grainOffsetX, float grainOffsetY,
                                                float buildup, int grainApply, float grainDetail, float grainDepthMin,
                                                float grainMovement) {
    if (!canvas || !shapeTex || radius <= 0.0f) return false;

    D2D1_SIZE_U size = canvas->GetPixelSize();
    const int W = static_cast<int>(size.width);
    const int H = static_cast<int>(size.height);
    if (W <= 0 || H <= 0) return false;

    D2D1_SIZE_U shapeSize = shapeTex->GetPixelSize();
    if (shapeSize.width == 0 || shapeSize.height == 0) return false;

    const int minX = std::max(0, static_cast<int>(std::floor(x - radius)));
    const int minY = std::max(0, static_cast<int>(std::floor(y - radius)));
    const int maxX = std::min(W, static_cast<int>(std::ceil(x + radius)) + 1);
    const int maxY = std::min(H, static_cast<int>(std::ceil(y + radius)) + 1);
    const int regionW = maxX - minX;
    const int regionH = maxY - minY;
    if (regionW <= 0 || regionH <= 0) return true;

    const D2D1_SIZE_U grainSize = grainTex ? grainTex->GetPixelSize() : D2D1_SIZE_U{ 0, 0 };
    if (grainTex && (grainSize.width == 0 || grainSize.height == 0)) return false;

    BrushStampTexturedParams params = {};
    // #574: skip the pre-store round when the destination is float,
    // otherwise the 16F stroke buffer receives values already snapped to 1/255.
    params.quantize8 = DestinationQuantizesTo8Bit(canvas) ? 1u : 0u;
    params.x = x;
    params.y = y;
    params.radius = radius;
    params.hardness = hardness;
    params.r = r;
    params.g = g;
    params.b = b;
    params.a = a;
    params.opacity = opacity;
    params.blendMode = blendMode;
    params.width = static_cast<uint32_t>(W);
    params.height = static_cast<uint32_t>(H);
    params.originX = minX;
    params.originY = minY;
    params.shapeW = static_cast<uint32_t>(shapeSize.width);
    params.shapeH = static_cast<uint32_t>(shapeSize.height);
    params.rotation = rotation;
    params.renderingMode = renderingMode;
    params.hasMask = maskTex ? 1u : 0u;
    params.hasGrain = grainTex ? 1u : 0u;
    params.grainDepth = grainDepth;
    params.grainScale = grainScale;
    params.grade = grade;
    params.grainMode = grainMode;
    params.grainW = static_cast<uint32_t>(grainSize.width);
    params.grainH = static_cast<uint32_t>(grainSize.height);
    params.grainOffsetX = grainOffsetX;
    params.grainOffsetY = grainOffsetY;
    params.grainMovement = grainMovement;
    params.roundness = roundness;
    params.flipX = flipX ? 1u : 0u;
    params.flipY = flipY ? 1u : 0u;
    params.buildup = buildup;
    params.grainApply = static_cast<uint32_t>(grainApply);
    params.grainDetail = grainDetail;
    params.grainDepthMin = grainDepthMin;
    // s0: the shape sampler (#309, clamp); s1: the grain sampler (wrap, the
    // band-limited fetch, #552). The mask uses Load().
    return RunCompute({ .hlsl = std::string(kUNORMRoundHLSL) + kBrushHelpersHLSL + kBrushStampTexturedHLSL,
                        .entry = "csBrushStampTextured", .out = { canvas }, .in = { shapeTex, maskTex, grainTex },
                        .samplers = { GetLinearClampSampler(), GetLinearWrapSampler() } },
                      params, regionW, regionH);
}

void D2DRenderer::BrushStamp(void* texture, float x, float y, float radius, float hardness,
                              float r, float g, float b, float a, float opacity, int blendMode,
                              int renderingMode,
                              void* grainTex, int /*grainW*/, int /*grainH*/,
                              float grainDepth, float grainScale,
                              int grainMode, float grade,
                              void* maskTex,
                              float grainOffsetX, float grainOffsetY,
                              float buildup, int grainApply, float grainDetail, float grainDepthMin,
                              int aliasedShape, float grainMovement) {
    if (!texture || radius <= 0.0f) return;

    // GPU compute path first — the canvas is a compute-capable RGBA8
    // bitmap whenever it came from CreateBlankTexture / CopyTexture
    // (both lift to AllocComputeBitmap). Falls through to the CPU
    // readback-loop-upload path if either the canvas or an auxiliary
    // texture (mask, grain) isn't SRV/UAV-capable, or D3DCompile fails.
    if (TryComputeBrushStamp(static_cast<ID2D1Bitmap1*>(texture),
                              static_cast<ID2D1Bitmap1*>(maskTex),
                              static_cast<ID2D1Bitmap1*>(grainTex),
                              x, y, radius, hardness,
                              r, g, b, a, opacity, blendMode, renderingMode,
                              grainDepth, grainScale, grainMode, grade,
                              grainOffsetX, grainOffsetY, buildup, grainApply, grainDetail, grainDepthMin,
                              aliasedShape, grainMovement)) {
        return;
    }

    // CPU fallback note on `buildup`: the fallback never samples grain
    // (documented degradation), so the dab alpha IS the pre-grain
    // envelope. Buildup accumulation is ceiling-capped at that envelope,
    // which the max-alpha term below already reaches — mathematically a
    // no-op without grain, so no extra code here. Mirrors the GPU kernel
    // exactly for the inputs this path can actually see.
    (void)buildup;

    // Pull mask once if present. We honor lasso clipping so the lasso
    // tests' "stamp clipped to selection" assertions pass.
    std::vector<uint8_t> maskRGBA;
    int maskW = 0, maskH = 0;
    if (maskTex) {
        auto* mTex = static_cast<ID2D1Bitmap1*>(maskTex);
        D2D1_SIZE_U ms = mTex->GetPixelSize();
        maskW = static_cast<int>(ms.width);
        maskH = static_cast<int>(ms.height);
        maskRGBA.resize(static_cast<size_t>(maskW) * maskH * 4);
        ReadTextureData(maskTex, maskW, maskH, maskRGBA.data());
    }

    const float effOpacity = std::max(0.0f, std::min(1.0f, opacity)) *
                              std::max(0.0f, std::min(1.0f, a));
    const float effHardness = std::max(0.0f, std::min(1.0f, hardness));

    WithReadback(_d2dContext.Get(), texture, [&](uint8_t* rgba, int w, int h) {
        const int x0 = static_cast<int>(std::floor(x - radius));
        const int y0 = static_cast<int>(std::floor(y - radius));
        const int x1 = static_cast<int>(std::ceil(x + radius));
        const int y1 = static_cast<int>(std::ceil(y + radius));
        const float r2 = radius * radius;
        const uint8_t cr = static_cast<uint8_t>(r * 255.0f + 0.5f);
        const uint8_t cg = static_cast<uint8_t>(g * 255.0f + 0.5f);
        const uint8_t cb = static_cast<uint8_t>(b * 255.0f + 0.5f);

        for (int py = std::max(0, y0); py < std::min(h, y1); ++py) {
            for (int px = std::max(0, x0); px < std::min(w, x1); ++px) {
                const float dx = static_cast<float>(px) - x;
                const float dy = static_cast<float>(py) - y;
                const float d2 = dx*dx + dy*dy;
                float falloff = 1.0f;
                if (aliasedShape != 0) {
                    // The Pixel brush: in or out by the pixel centre, as the kernel.
                    const float cx = std::fabs(dx + 0.5f), cy = std::fabs(dy + 0.5f);
                    const bool inside = aliasedShape == 2 ? std::max(cx, cy) < radius
                                                          : cx * cx + cy * cy < r2;
                    if (!inside) continue;
                } else {
                    if (d2 > r2) continue;
                    // Hardness falloff: linear from `radius * hardness` to radius.
                    const float dist = std::sqrt(d2);
                    const float innerR = radius * effHardness;
                    if (dist <= innerR) {
                        falloff = 1.0f;
                    } else if (radius - innerR <= 0.0f) {
                        falloff = (dist >= radius) ? 0.0f : 1.0f;
                    } else {
                        falloff = 1.0f - (dist - innerR) / (radius - innerR);
                    }
                }
                float dabAlpha = falloff * effOpacity;
                // Lasso mask: scale alpha by mask.r at the same position.
                if (!maskRGBA.empty() && maskW > 0 && maskH > 0) {
                    int mx = std::min(maskW - 1, std::max(0, px));
                    int my = std::min(maskH - 1, std::max(0, py));
                    uint8_t mAlpha = maskRGBA[(my * maskW + mx) * 4];
                    dabAlpha *= mAlpha / 255.0f;
                }
                if (dabAlpha <= 0.0f) continue;

                uint8_t& dr = rgba[(py * w + px) * 4 + 0];
                uint8_t& dg = rgba[(py * w + px) * 4 + 1];
                uint8_t& db = rgba[(py * w + px) * 4 + 2];
                uint8_t& da = rgba[(py * w + px) * 4 + 3];

                if (blendMode == 1) {
                    // Erase: scale existing alpha by (1 - dabAlpha).
                    const uint8_t sa = static_cast<uint8_t>(dabAlpha * 255.0f + 0.5f);
                    BlendErase(dr, dg, db, da, sa);
                } else if (blendMode == 2) {
                    // Stroke-layer composite — branches on renderingMode.
                    // Mirrors MetalRenderer.mm's `compositeStrokeLayer`:
                    //   0..3 = Glaze family — flat, max-alpha with intensity boost
                    //   4..5 = Blending family — pressure-gated blend of max-alpha
                    //          and Porter-Duff "over" (the per-dab opacity is the
                    //          pressure proxy)
                    // WithReadback passes STRAIGHT RGBA here, so we work in
                    // straight space and let the post-mutate repremul handle
                    // canvas storage.
                    const float er = dr / 255.0f, eg = dg / 255.0f, eb = db / 255.0f;
                    const float ea = da / 255.0f;
                    float outR, outG, outB, newA;
                    if (renderingMode < 4) {
                        const float boost = 1.0f + static_cast<float>(renderingMode) * 0.15f;
                        const float stamped = std::min(1.0f, dabAlpha * boost);
                        newA = std::max(ea, stamped);
                        if (stamped >= ea) {
                            outR = r; outG = g; outB = b;
                        } else {
                            outR = er; outG = eg; outB = eb;
                        }
                    } else {
                        // Pressure-gated mix of max-alpha and Porter-Duff over.
                        // Build-up only engages at HARD pressure (per-dab opacity
                        // as the pressure proxy); normal/medium pressure stays flat
                        // (k~0, pure max-alpha). Intense (5) engages a bit earlier.
                        // Output colour is the brush colour, premul-divided
                        // trivially since outRGB = colour * outA. smoothstep is
                        // expanded by hand to match the MSL/HLSL kernels.
                        const float aSrc = std::max(0.0f, std::min(1.0f, dabAlpha));
                        const float maxA = std::max(ea, aSrc);
                        const float overA = aSrc + ea * (1.0f - aSrc);
                        // Uniform: ramp 0.40 -> 0.85 ; Intense: 0.30 -> 0.80.
                        const float lo = (renderingMode == 5) ? 0.30f : 0.40f;
                        const float hi = (renderingMode == 5) ? 0.80f : 0.85f;
                        const float tt = std::max(0.0f, std::min(1.0f,
                            (opacity - lo) / (hi - lo)));
                        const float k = tt * tt * (3.0f - 2.0f * tt);
                        newA = maxA + (overA - maxA) * k;
                        outR = r; outG = g; outB = b;
                    }
                    auto toU8 = [](float v) -> uint8_t {
                        int iv = static_cast<int>(std::max(0.0f, std::min(1.0f, v)) * 255.0f + 0.5f);
                        return static_cast<uint8_t>(iv);
                    };
                    dr = toU8(outR);
                    dg = toU8(outG);
                    db = toU8(outB);
                    da = toU8(newA);
                } else {
                    // Normal Porter-Duff over (BlendOver works in straight space).
                    const uint8_t sa = static_cast<uint8_t>(dabAlpha * 255.0f + 0.5f);
                    BlendOver(dr, dg, db, da, cr, cg, cb, sa);
                }
            }
        }
    });
}

// Textured dab — tries the HLSL textured kernel first (real shape-texture
// sampling + rotation, parity with Mac's `brushStampTextured`). Falls back
// to the round-brush CPU stamp if the shape texture isn't SRV-capable. The
// fallback drops the texture/rotation but still paints something — enough
// to avoid a hard failure when an unusual shape format reaches the path.
void D2DRenderer::BrushStampTextured(void* texture, void* shapeTex, float x, float y, float radius,
                                      float hardness, float r, float g, float b, float a,
                                      float opacity, int blendMode, float rotation,
                                      int renderingMode,
                                      void* grainTex, int grainW, int grainH,
                                      float grainDepth, float grainScale,
                                      int grainMode, float grade,
                                      void* maskTex,
                                      float roundness, bool flipX, bool flipY,
                                      float grainOffsetX, float grainOffsetY,
                                      float buildup, int grainApply, float grainDetail, float grainDepthMin, float grainMovement) {
    if (!texture || radius <= 0.0f) return;

    if (shapeTex && TryComputeBrushStampTextured(
            static_cast<ID2D1Bitmap1*>(texture),
            static_cast<ID2D1Bitmap1*>(shapeTex),
            static_cast<ID2D1Bitmap1*>(maskTex),
            static_cast<ID2D1Bitmap1*>(grainTex),
            x, y, radius, hardness,
            r, g, b, a, opacity, blendMode, rotation, renderingMode,
            grainDepth, grainScale, grainMode, grade,
            roundness, flipX, flipY,
            grainOffsetX, grainOffsetY, buildup, grainApply, grainDetail, grainDepthMin, grainMovement)) {
        return;
    }

    // Fallback: drop the shape texture and use the round-brush path so the
    // stroke still leaves marks. Better than a silent no-op when an
    // unsupported shape-texture format slips through.
    BrushStamp(texture, x, y, radius, hardness, r, g, b, a, opacity, blendMode,
                renderingMode, grainTex, grainW, grainH,
                grainDepth, grainScale, grainMode, grade, maskTex,
                grainOffsetX, grainOffsetY, buildup, grainApply, grainDetail, grainDepthMin, 0, grainMovement);
}

// Batch: bind UAV (+ optional mask SRV) once, then loop the kernel
// dispatching one dab at a time. Param updates use MAP_WRITE_DISCARD on
// the dynamic cbuffer, so each Dispatch sees fresh constants and D3D11
// implicitly serialises UAV writes between dispatches on the same context.
// Roughly one ID3D11DeviceContext::Dispatch + 16 µs cbuffer rename per
// dab on modern HW, instead of a full canvas readback + CPU loop + upload.
void D2DRenderer::BrushStampBatch(void* texture, int count,
                                   const float* xs, const float* ys,
                                   const float* sizes, const float* opacities,
                                   float hardness,
                                   float r, float g, float b, float a,
                                   int blendMode, int renderingMode,
                                   void* grainTex,
                                   float grainDepth, float grainScale,
                                   int grainMode, float grade,
                                   void* maskTex,
                                   float grainOffsetX, float grainOffsetY,
                                   const float* buildups, int grainApply, float grainDetail, float grainDepthMin,
                                   int aliasedShape, float grainMovement) {
    const auto d3d = _d3dContext.Lock();
    if (!texture || !xs || !ys || !sizes || !opacities || count <= 0) return;

    auto* canvas = static_cast<ID2D1Bitmap1*>(texture);
    auto* mask = static_cast<ID2D1Bitmap1*>(maskTex);

    auto* grain = static_cast<ID2D1Bitmap1*>(grainTex);

    if (d3d) {
        D2D1_SIZE_U size = canvas->GetPixelSize();
        const int W = static_cast<int>(size.width);
        const int H = static_cast<int>(size.height);

        ComPtr<ID3D11UnorderedAccessView> uav = CreateUAVForBitmap(canvas);
        ComPtr<ID3D11ShaderResourceView> maskSRV;
        bool maskOk = true;
        if (mask) {
            maskSRV = CreateSRVForBitmap(mask);
            if (!maskSRV) maskOk = false;
        }

        ComPtr<ID3D11ShaderResourceView> grainSRV;
        D2D1_SIZE_U grainSize = { 0, 0 };
        bool grainOk = true;
        if (grain) {
            grainSRV = CreateSRVForBitmap(grain);
            if (!grainSRV) grainOk = false;
            else {
                grainSize = grain->GetPixelSize();
                if (grainSize.width == 0 || grainSize.height == 0) grainOk = false;
            }
        }

        ID3D11ComputeShader* shader = GetOrCompileComputeShader(
            std::string(kUNORMRoundHLSL) + kBrushHelpersHLSL + kBrushStampHLSL,
            "csBrushStamp", UavTypesOf({ canvas }));
        // Fused batch (#767 finding 11, docs/brush-stamp-batch.md): ONE
        // dispatch over the dabs' union rect instead of one dispatch per dab,
        // whose fixed cost is what a small brush on a big canvas pays hundreds
        // of times a frame. Float targets only (the live stroke buffer is
        // 16F); an 8-bit target keeps the per-dab loop below. The kernel is
        // the one built for the rounding this target's store does
        // (FusedRoundMode), picked BEFORE the bindings below: a re-probe binds
        // compute state of its own.
        ID3D11ComputeShader* fusedShader = (count > 1 && !DestinationQuantizesTo8Bit(canvas))
            ? FusedStampShader(false, FusedRoundMode(canvas->GetPixelFormat().format))
            : nullptr;

        if (uav && maskOk && grainOk && shader && W > 0 && H > 0) {
            ID3D11UnorderedAccessView* uavs[] = { uav.Get() };
            UINT initialCounts[] = { 0 };
            d3d->CSSetUnorderedAccessViews(0, 1, uavs, initialCounts);
            ID3D11ShaderResourceView* srvs[] = { maskSRV.Get(), grainSRV.Get() };
            d3d->CSSetShaderResources(0, 2, srvs);
            ID3D11SamplerState* samplers[] = { GetLinearWrapSampler() };
            d3d->CSSetSamplers(0, 1, samplers);
            ID3D11Buffer* cbs[] = { _computeConstantBuffer.Get() };
            d3d->CSSetConstantBuffers(0, 1, cbs);

            if (fusedShader) {
                struct FusedDab { float x, y, radius, opacity, buildup; };
                std::vector<FusedDab> fusedDabs;
                std::vector<FusedDabRect> rects;
                fusedDabs.reserve(count);
                rects.reserve(count);
                for (int i = 0; i < count; ++i) {
                    FusedDabRect rect;
                    if (!SingleDabRegionD3D(xs[i], ys[i], sizes[i], W, H, rect)) continue;
                    fusedDabs.push_back({xs[i], ys[i], sizes[i], opacities[i], buildups ? buildups[i] : 0.0f});
                    rects.push_back(rect);
                }
                if (fusedDabs.empty()) {
                    ID3D11UnorderedAccessView* nullUavs[] = { nullptr };
                    d3d->CSSetUnorderedAccessViews(0, 1, nullUavs, initialCounts);
                    ID3D11ShaderResourceView* nullSrvs[] = { nullptr, nullptr };
                    d3d->CSSetShaderResources(0, 2, nullSrvs);
                    return;
                }
                const FusedDabBins bins = BinFusedDabs(rects);
                ComPtr<ID3D11ShaderResourceView> dabSRV = CreateStructuredSRV(
                    _d3dDevice.Get(), fusedDabs.data(), sizeof(FusedDab), static_cast<UINT>(fusedDabs.size()));
                ComPtr<ID3D11ShaderResourceView> rangeSRV = CreateStructuredSRV(
                    _d3dDevice.Get(), bins.ranges.data(), 2 * sizeof(uint32_t), static_cast<UINT>(bins.ranges.size() / 2));
                ComPtr<ID3D11ShaderResourceView> listSRV = CreateStructuredSRV(
                    _d3dDevice.Get(), bins.tileDabs.data(), sizeof(uint32_t), static_cast<UINT>(bins.tileDabs.size()));
                BrushStampParams fp = {};
                fp.quantize8 = 0u;
                fp.hardness = hardness;
                fp.r = r; fp.g = g; fp.b = b; fp.a = a;
                fp.blendMode = blendMode;
                fp.width = static_cast<uint32_t>(W);
                fp.height = static_cast<uint32_t>(H);
                fp.originX = bins.originX;
                fp.originY = bins.originY;
                fp.renderingMode = renderingMode;
                fp.hasMask = mask ? 1u : 0u;
                fp.hasGrain = grain ? 1u : 0u;
                fp.grainDepth = grainDepth;
                fp.grainScale = grainScale;
                fp.grade = grade;
                fp.grainMode = grainMode;
                fp.grainW = static_cast<uint32_t>(grainSize.width);
                fp.grainH = static_cast<uint32_t>(grainSize.height);
                fp.grainOffsetX = grainOffsetX;
                fp.grainOffsetY = grainOffsetY;
                fp.grainMovement = grainMovement;
                fp.grainApply = static_cast<uint32_t>(grainApply);
                fp.grainDetail = grainDetail;
                fp.grainDepthMin = grainDepthMin;
                fp.aliasedShape = static_cast<uint32_t>(aliasedShape);
                fp.fusedRegionW = static_cast<uint32_t>(bins.regionW);
                fp.fusedRegionH = static_cast<uint32_t>(bins.regionH);
                fp.fusedTilesX = static_cast<uint32_t>(bins.tilesX);
                fp.fusedBinTile = static_cast<uint32_t>(bins.binTile);
                if (dabSRV && rangeSRV && listSRV && UploadComputeConstants(&fp, sizeof(fp))) {
                    ID3D11ShaderResourceView* fusedSrvs[] = { dabSRV.Get(), rangeSRV.Get(), listSRV.Get() };
                    d3d->CSSetShaderResources(2, 3, fusedSrvs);
                    DispatchCompute(fusedShader, static_cast<UINT>(bins.groupsX), static_cast<UINT>(bins.groupsY), 1);
                    ID3D11UnorderedAccessView* nullUavs[] = { nullptr };
                    d3d->CSSetUnorderedAccessViews(0, 1, nullUavs, initialCounts);
                    ID3D11ShaderResourceView* nullSrvs[] = { nullptr, nullptr, nullptr, nullptr, nullptr };
                    d3d->CSSetShaderResources(0, 5, nullSrvs);
                    return;
                }
                // Anything missing: the per-dab loop below is still exact.
            }

            for (int i = 0; i < count; ++i) {
                const float radius = sizes[i];
                if (radius <= 0.0f) continue;

                const int minX = std::max(0, static_cast<int>(std::floor(xs[i] - radius)));
                const int minY = std::max(0, static_cast<int>(std::floor(ys[i] - radius)));
                const int maxX = std::min(W, static_cast<int>(std::ceil(xs[i] + radius)) + 1);
                const int maxY = std::min(H, static_cast<int>(std::ceil(ys[i] + radius)) + 1);
                const int regionW = maxX - minX;
                const int regionH = maxY - minY;
                if (regionW <= 0 || regionH <= 0) continue;

                BrushStampParams params = {};
                // #574: skip the pre-store round when the destination is float,
                // otherwise the 16F stroke buffer receives values already snapped to 1/255.
                params.quantize8 = DestinationQuantizesTo8Bit(canvas) ? 1u : 0u;
                params.x = xs[i];
                params.y = ys[i];
                params.radius = radius;
                params.hardness = hardness;
                params.r = r;
                params.g = g;
                params.b = b;
                params.a = a;
                params.opacity = opacities[i];
                params.blendMode = blendMode;
                params.width = static_cast<uint32_t>(W);
                params.height = static_cast<uint32_t>(H);
                params.originX = minX;
                params.originY = minY;
                params.renderingMode = renderingMode;
                params.hasMask = mask ? 1u : 0u;
                params.hasGrain = grain ? 1u : 0u;
                params.grainDepth = grainDepth;
                params.grainScale = grainScale;
                params.grade = grade;
                params.grainMode = grainMode;
                params.grainW = static_cast<uint32_t>(grainSize.width);
                params.grainH = static_cast<uint32_t>(grainSize.height);
                params.grainOffsetX = grainOffsetX;
                params.grainOffsetY = grainOffsetY;
                params.grainMovement = grainMovement;
                params.buildup = buildups ? buildups[i] : 0.0f;
                params.grainApply = static_cast<uint32_t>(grainApply);
                params.grainDetail = grainDetail;
                params.grainDepthMin = grainDepthMin;
                params.aliasedShape = static_cast<uint32_t>(aliasedShape);
                if (!UploadComputeConstants(&params, sizeof(params))) continue;

                const UINT groupX = (static_cast<UINT>(regionW) + 7) / 8;
                const UINT groupY = (static_cast<UINT>(regionH) + 7) / 8;
                DispatchCompute(shader, groupX, groupY, 1);
            }

            ID3D11UnorderedAccessView* nullUavs[] = { nullptr };
            d3d->CSSetUnorderedAccessViews(0, 1, nullUavs, initialCounts);
            ID3D11ShaderResourceView* nullSrvs[] = { nullptr, nullptr };
            d3d->CSSetShaderResources(0, 2, nullSrvs);
            return;
        }
    }

    // CPU fallback: same per-dab readback-loop-upload as the legacy path.
    for (int i = 0; i < count; ++i) {
        BrushStamp(texture, xs[i], ys[i], sizes[i], hardness,
                    r, g, b, a, opacities[i], blendMode,
                    renderingMode, grainTex, 0, 0,
                    grainDepth, grainScale, grainMode, grade, maskTex,
                    grainOffsetX, grainOffsetY,
                    buildups ? buildups[i] : 0.0f, grainApply, grainDetail, grainDepthMin,
                    aliasedShape, grainMovement);
    }
}

void D2DRenderer::BrushStampTexturedBatch(void* texture, void* shapeTex, int count,
                                           const float* xs, const float* ys,
                                           const float* sizes, const float* opacities,
                                           const float* rotations,
                                           float hardness,
                                           float r, float g, float b, float a,
                                           int blendMode, int renderingMode,
                                           void* grainTex,
                                           float grainDepth, float grainScale,
                                           int grainMode, float grade,
                                           void* maskTex,
                                           float roundness, bool flipX, bool flipY,
                                           float grainOffsetX, float grainOffsetY,
                                           const float* buildups, int grainApply, float grainDetail, float grainDepthMin,
                                           const float* roundnesses, float grainMovement) {
    const auto d3d = _d3dContext.Lock();
    if (!texture || !shapeTex || !xs || !ys || !sizes || !opacities || count <= 0) return;

    auto* canvas = static_cast<ID2D1Bitmap1*>(texture);
    auto* shape = static_cast<ID2D1Bitmap1*>(shapeTex);
    auto* mask = static_cast<ID2D1Bitmap1*>(maskTex);
    auto* grain = static_cast<ID2D1Bitmap1*>(grainTex);

    if (d3d) {
        D2D1_SIZE_U size = canvas->GetPixelSize();
        const int W = static_cast<int>(size.width);
        const int H = static_cast<int>(size.height);
        D2D1_SIZE_U shapeSize = shape->GetPixelSize();

        ComPtr<ID3D11UnorderedAccessView> uav = CreateUAVForBitmap(canvas);
        ComPtr<ID3D11ShaderResourceView> shapeSRV = CreateSRVForBitmap(shape);
        ComPtr<ID3D11ShaderResourceView> maskSRV;
        bool maskOk = true;
        if (mask) {
            maskSRV = CreateSRVForBitmap(mask);
            if (!maskSRV) maskOk = false;
        }

        ComPtr<ID3D11ShaderResourceView> grainSRV;
        D2D1_SIZE_U grainSize = { 0, 0 };
        bool grainOk = true;
        if (grain) {
            grainSRV = CreateSRVForBitmap(grain);
            if (!grainSRV) grainOk = false;
            else {
                grainSize = grain->GetPixelSize();
                if (grainSize.width == 0 || grainSize.height == 0) grainOk = false;
            }
        }

        ID3D11ComputeShader* shader = GetOrCompileComputeShader(
            std::string(kUNORMRoundHLSL) + kBrushHelpersHLSL + kBrushStampTexturedHLSL,
            "csBrushStampTextured", UavTypesOf({ canvas }));
        // Fused batch (#767 finding 11): see BrushStampBatch. Float targets
        // only; the rounding mode is picked before any binding.
        ID3D11ComputeShader* fusedShader = (count > 1 && !DestinationQuantizesTo8Bit(canvas))
            ? FusedStampShader(true, FusedRoundMode(canvas->GetPixelFormat().format))
            : nullptr;

        if (uav && shapeSRV && maskOk && grainOk && shader && W > 0 && H > 0 &&
            shapeSize.width > 0 && shapeSize.height > 0) {
            ID3D11UnorderedAccessView* uavs[] = { uav.Get() };
            UINT initialCounts[] = { 0 };
            d3d->CSSetUnorderedAccessViews(0, 1, uavs, initialCounts);
            ID3D11ShaderResourceView* srvs[] = { shapeSRV.Get(), maskSRV.Get(), grainSRV.Get() };
            d3d->CSSetShaderResources(0, 3, srvs);
            // Explicit sampler bind (was relying on residual state from the
            // single-dab dispatch): s0 shape clamp, s1 grain wrap (#552).
            ID3D11SamplerState* samplers[] = { GetLinearClampSampler(), GetLinearWrapSampler() };
            d3d->CSSetSamplers(0, 2, samplers);
            ID3D11Buffer* cbs[] = { _computeConstantBuffer.Get() };
            d3d->CSSetConstantBuffers(0, 1, cbs);

            if (fusedShader) {
                struct FusedTexturedDab { float x, y, radius, opacity, buildup, rotation, roundness; };
                std::vector<FusedTexturedDab> fusedDabs;
                std::vector<FusedDabRect> rects;
                fusedDabs.reserve(count);
                rects.reserve(count);
                for (int i = 0; i < count; ++i) {
                    FusedDabRect rect;
                    if (!SingleDabRegionD3D(xs[i], ys[i], sizes[i], W, H, rect)) continue;
                    fusedDabs.push_back({xs[i], ys[i], sizes[i], opacities[i],
                                         buildups ? buildups[i] : 0.0f,
                                         rotations ? rotations[i] : 0.0f,
                                         roundnesses ? roundness * roundnesses[i] : roundness});
                    rects.push_back(rect);
                }
                if (fusedDabs.empty()) {
                    ID3D11UnorderedAccessView* nullUavs[] = { nullptr };
                    d3d->CSSetUnorderedAccessViews(0, 1, nullUavs, initialCounts);
                    ID3D11ShaderResourceView* nullSrvs[] = { nullptr, nullptr, nullptr };
                    d3d->CSSetShaderResources(0, 3, nullSrvs);
                    return;
                }
                const FusedDabBins bins = BinFusedDabs(rects);
                ComPtr<ID3D11ShaderResourceView> dabSRV = CreateStructuredSRV(
                    _d3dDevice.Get(), fusedDabs.data(), sizeof(FusedTexturedDab), static_cast<UINT>(fusedDabs.size()));
                ComPtr<ID3D11ShaderResourceView> rangeSRV = CreateStructuredSRV(
                    _d3dDevice.Get(), bins.ranges.data(), 2 * sizeof(uint32_t), static_cast<UINT>(bins.ranges.size() / 2));
                ComPtr<ID3D11ShaderResourceView> listSRV = CreateStructuredSRV(
                    _d3dDevice.Get(), bins.tileDabs.data(), sizeof(uint32_t), static_cast<UINT>(bins.tileDabs.size()));
                BrushStampTexturedParams fp = {};
                fp.quantize8 = 0u;
                fp.hardness = hardness;
                fp.r = r; fp.g = g; fp.b = b; fp.a = a;
                fp.blendMode = blendMode;
                fp.width = static_cast<uint32_t>(W);
                fp.height = static_cast<uint32_t>(H);
                fp.originX = bins.originX;
                fp.originY = bins.originY;
                fp.shapeW = static_cast<uint32_t>(shapeSize.width);
                fp.shapeH = static_cast<uint32_t>(shapeSize.height);
                fp.renderingMode = renderingMode;
                fp.hasMask = mask ? 1u : 0u;
                fp.hasGrain = grain ? 1u : 0u;
                fp.grainDepth = grainDepth;
                fp.grainScale = grainScale;
                fp.grade = grade;
                fp.grainMode = grainMode;
                fp.grainW = static_cast<uint32_t>(grainSize.width);
                fp.grainH = static_cast<uint32_t>(grainSize.height);
                fp.grainOffsetX = grainOffsetX;
                fp.grainOffsetY = grainOffsetY;
                fp.grainMovement = grainMovement;
                fp.roundness = roundness;
                fp.flipX = flipX ? 1u : 0u;
                fp.flipY = flipY ? 1u : 0u;
                fp.grainApply = static_cast<uint32_t>(grainApply);
                fp.grainDetail = grainDetail;
                fp.grainDepthMin = grainDepthMin;
                fp.fusedRegionW = static_cast<uint32_t>(bins.regionW);
                fp.fusedRegionH = static_cast<uint32_t>(bins.regionH);
                fp.fusedTilesX = static_cast<uint32_t>(bins.tilesX);
                fp.fusedBinTile = static_cast<uint32_t>(bins.binTile);
                if (dabSRV && rangeSRV && listSRV && UploadComputeConstants(&fp, sizeof(fp))) {
                    ID3D11ShaderResourceView* fusedSrvs[] = { dabSRV.Get(), rangeSRV.Get(), listSRV.Get() };
                    d3d->CSSetShaderResources(3, 3, fusedSrvs);
                    // The kernel stages one chunk of a bin's dabs per group
                    // thread (kFusedGroupThreads in the HLSL), and a group
                    // must sit inside one bin.
                    static_assert(kFusedDabTile * kFusedDabTile == 256, "kFusedGroupThreads in csBrushStampTexturedBatchFused");
                    DispatchCompute(fusedShader, static_cast<UINT>(bins.groupsX), static_cast<UINT>(bins.groupsY), 1);
                    ID3D11UnorderedAccessView* nullUavs[] = { nullptr };
                    d3d->CSSetUnorderedAccessViews(0, 1, nullUavs, initialCounts);
                    ID3D11ShaderResourceView* nullSrvs[] = { nullptr, nullptr, nullptr, nullptr, nullptr, nullptr };
                    d3d->CSSetShaderResources(0, 6, nullSrvs);
                    return;
                }
                // Anything missing: the per-dab loop below is still exact.
            }

            for (int i = 0; i < count; ++i) {
                const float radius = sizes[i];
                if (radius <= 0.0f) continue;

                const int minX = std::max(0, static_cast<int>(std::floor(xs[i] - radius)));
                const int minY = std::max(0, static_cast<int>(std::floor(ys[i] - radius)));
                const int maxX = std::min(W, static_cast<int>(std::ceil(xs[i] + radius)) + 1);
                const int maxY = std::min(H, static_cast<int>(std::ceil(ys[i] + radius)) + 1);
                const int regionW = maxX - minX;
                const int regionH = maxY - minY;
                if (regionW <= 0 || regionH <= 0) continue;

                BrushStampTexturedParams params = {};
                // #574: skip the pre-store round when the destination is float,
                // otherwise the 16F stroke buffer receives values already snapped to 1/255.
                params.quantize8 = DestinationQuantizesTo8Bit(canvas) ? 1u : 0u;
                params.x = xs[i];
                params.y = ys[i];
                params.radius = radius;
                params.hardness = hardness;
                params.r = r;
                params.g = g;
                params.b = b;
                params.a = a;
                params.opacity = opacities[i];
                params.blendMode = blendMode;
                params.width = static_cast<uint32_t>(W);
                params.height = static_cast<uint32_t>(H);
                params.originX = minX;
                params.originY = minY;
                params.shapeW = static_cast<uint32_t>(shapeSize.width);
                params.shapeH = static_cast<uint32_t>(shapeSize.height);
                params.rotation = rotations ? rotations[i] : 0.0f;
                params.renderingMode = renderingMode;
                params.hasMask = mask ? 1u : 0u;
                params.hasGrain = grain ? 1u : 0u;
                params.grainDepth = grainDepth;
                params.grainScale = grainScale;
                params.grade = grade;
                params.grainMode = grainMode;
                params.grainW = static_cast<uint32_t>(grainSize.width);
                params.grainH = static_cast<uint32_t>(grainSize.height);
                params.grainOffsetX = grainOffsetX;
                params.grainOffsetY = grainOffsetY;
                params.grainMovement = grainMovement;
                params.roundness = roundnesses ? roundness * roundnesses[i] : roundness;
                params.flipX = flipX ? 1u : 0u;
                params.flipY = flipY ? 1u : 0u;
                params.buildup = buildups ? buildups[i] : 0.0f;
                params.grainApply = static_cast<uint32_t>(grainApply);
                params.grainDetail = grainDetail;
                params.grainDepthMin = grainDepthMin;
                if (!UploadComputeConstants(&params, sizeof(params))) continue;

                const UINT groupX = (static_cast<UINT>(regionW) + 7) / 8;
                const UINT groupY = (static_cast<UINT>(regionH) + 7) / 8;
                DispatchCompute(shader, groupX, groupY, 1);
            }

            ID3D11UnorderedAccessView* nullUavs[] = { nullptr };
            d3d->CSSetUnorderedAccessViews(0, 1, nullUavs, initialCounts);
            ID3D11ShaderResourceView* nullSrvs[] = { nullptr, nullptr, nullptr };
            d3d->CSSetShaderResources(0, 3, nullSrvs);
            return;
        }
    }

    // CPU fallback — round-brush stamp per dab (shape texture is dropped
    // in the fallback, matching BrushStampTextured's degraded path).
    for (int i = 0; i < count; ++i) {
        BrushStampTextured(texture, shapeTex, xs[i], ys[i], sizes[i], hardness,
                            r, g, b, a, opacities[i], blendMode,
                            rotations ? rotations[i] : 0.0f,
                            renderingMode, grainTex, 0, 0,
                            grainDepth, grainScale, grainMode, grade, maskTex,
                            roundnesses ? roundness * roundnesses[i] : roundness, flipX, flipY,
                            grainOffsetX, grainOffsetY,
                            buildups ? buildups[i] : 0.0f, grainApply, grainDetail, grainDepthMin, grainMovement);
    }
}

void* D2DRenderer::CopyTexture(void* texture) {
    if (!texture) return nullptr;
    auto* src = static_cast<ID2D1Bitmap1*>(texture);
    D2D1_SIZE_U size = src->GetPixelSize();
    if (size.width == 0 || size.height == 0) return nullptr;

    // Preserve compute-capability: if the source is RGBA8 (allocated via
    // AllocComputeBitmap), the copy must also be UAV-capable RGBA8.
    // Otherwise fall back to a plain D2D target bitmap matching the source format.
    ID2D1Bitmap1* copy = nullptr;
    const bool srcIsRGBA = (src->GetPixelFormat().format == DXGI_FORMAT_R8G8B8A8_UNORM);
    if (srcIsRGBA) {
        copy = AllocComputeBitmap(static_cast<int>(size.width),
                                   static_cast<int>(size.height));
    }
    if (!copy) {
        D2D1_BITMAP_PROPERTIES1 props = {};
        props.pixelFormat = src->GetPixelFormat();
        props.dpiX = 96.0f;
        props.dpiY = 96.0f;
        props.bitmapOptions = D2D1_BITMAP_OPTIONS_TARGET;
        if (FAILED(_d2dContext->CreateBitmap(size, nullptr, 0, props, &copy))) return nullptr;
    }
    D2D1_POINT_2U origin = {0, 0};
    if (FAILED(copy->CopyFromBitmap(&origin, src, nullptr))) {
        copy->Release();
        return nullptr;
    }
    return copy;
}

void* D2DRenderer::BuildMipChain(void* level0, const std::vector<void*>& authoredLevels) {
    const auto d3d = _d3dContext.Lock();
    if (!level0 || !_d3dDevice || !d3d || !_d2dContext) return nullptr;
    ComPtr<ID3D11Texture2D> srcTex = GetBackingTexture(static_cast<ID2D1Bitmap1*>(level0));
    if (!srcTex) return nullptr;
    D3D11_TEXTURE2D_DESC sd;
    srcTex->GetDesc(&sd);

    // MipLevels = 0 asks for the full chain; GENERATE_MIPS needs RENDER_TARGET
    // (the driver renders each level). Same shape as CreateMippedBitmapFromWIC.
    D3D11_TEXTURE2D_DESC desc = {};
    desc.Width = sd.Width;
    desc.Height = sd.Height;
    desc.MipLevels = 0;
    desc.ArraySize = 1;
    desc.Format = sd.Format;
    desc.SampleDesc.Count = 1;
    desc.Usage = D3D11_USAGE_DEFAULT;
    desc.BindFlags = D3D11_BIND_SHADER_RESOURCE | D3D11_BIND_RENDER_TARGET;
    desc.MiscFlags = D3D11_RESOURCE_MISC_GENERATE_MIPS;
    ComPtr<ID3D11Texture2D> tex;
    if (FAILED(_d3dDevice->CreateTexture2D(&desc, nullptr, tex.GetAddressOf()))) return nullptr;
    tex->GetDesc(&desc);   // MipLevels now holds the chain's real count
    if (authoredLevels.size() + 1 > desc.MipLevels) return nullptr;

    // An authored level must be exactly its level's size and the chain's
    // format: CopySubresourceRegion copies texels, it does not resample.
    std::vector<ComPtr<ID3D11Texture2D>> authored;
    for (size_t i = 0; i < authoredLevels.size(); i++) {
        ComPtr<ID3D11Texture2D> lv = GetBackingTexture(static_cast<ID2D1Bitmap1*>(authoredLevels[i]));
        if (!lv) return nullptr;
        D3D11_TEXTURE2D_DESC ld;
        lv->GetDesc(&ld);
        const UINT level = static_cast<UINT>(i + 1);
        if (ld.Format != sd.Format
            || ld.Width != (std::max)(1u, sd.Width >> level)
            || ld.Height != (std::max)(1u, sd.Height >> level)) {
            return nullptr;
        }
        authored.push_back(lv);
    }

    d3d->CopySubresourceRegion(tex.Get(), 0, 0, 0, 0, srcTex.Get(), 0, nullptr);
    D3D11_SHADER_RESOURCE_VIEW_DESC srvDesc = {};
    srvDesc.Format = desc.Format;
    srvDesc.ViewDimension = D3D11_SRV_DIMENSION_TEXTURE2D;
    srvDesc.Texture2D.MostDetailedMip = 0;
    srvDesc.Texture2D.MipLevels = static_cast<UINT>(-1);
    ComPtr<ID3D11ShaderResourceView> srv;
    if (FAILED(_d3dDevice->CreateShaderResourceView(tex.Get(), &srvDesc, srv.GetAddressOf()))) return nullptr;
    d3d->GenerateMips(srv.Get());
    // Authored levels replace generated ones, after the generation.
    for (size_t i = 0; i < authored.size(); i++) {
        const UINT sub = D3D11CalcSubresource(static_cast<UINT>(i + 1), 0, desc.MipLevels);
        d3d->CopySubresourceRegion(tex.Get(), sub, 0, 0, 0, authored[i].Get(), 0, nullptr);
    }

    // Wrap level 0 as the bitmap; the compute SRV (CreateSRVForBitmap) finds
    // the parent through GetBackingTexture and exposes the whole chain. A
    // multi-mip texture does not QI to IDXGISurface, hence the subresource
    // surface (#552). Compute-only, so no TARGET (float formats reject it).
    ComPtr<IDXGIResource1> dxgiRes;
    if (FAILED(tex.As(&dxgiRes))) return nullptr;
    ComPtr<IDXGISurface2> surface;
    if (FAILED(dxgiRes->CreateSubresourceSurface(0, surface.GetAddressOf()))) return nullptr;
    D2D1_BITMAP_PROPERTIES1 props = {};
    props.pixelFormat = D2D1::PixelFormat(sd.Format, D2D1_ALPHA_MODE_PREMULTIPLIED);
    props.dpiX = 96.0f;
    props.dpiY = 96.0f;
    props.bitmapOptions = D2D1_BITMAP_OPTIONS_NONE;
    ID2D1Bitmap1* bitmap = nullptr;
    if (FAILED(_d2dContext->CreateBitmapFromDxgiSurface(surface.Get(), &props, &bitmap))) return nullptr;
    return bitmap;
}

void D2DRenderer::ClearTexture(void* texture, float r, float g, float b, float a) {
    if (!texture || !_d2dContext) return;
    auto* tex = static_cast<ID2D1Bitmap1*>(texture);

    // Compute path for UAV-capable bitmaps (those allocated via
    // AllocComputeBitmap / CreateBlankTexture). Falls back to D2D Clear()
    // for legacy BGRA bitmaps and image-loaded textures.
    if (TryComputeClear(tex, r, g, b, a)) return;

    Microsoft::WRL::ComPtr<ID2D1Image> oldTarget;
    _d2dContext->GetTarget(oldTarget.GetAddressOf());
    _d2dContext->SetTarget(tex);
    const bool reEnterDraw = !_inFrame;
    if (reEnterDraw) _d2dContext->BeginDraw();
    _d2dContext->Clear(D2D1::ColorF(r, g, b, a));
    if (reEnterDraw) _d2dContext->EndDraw();
    _d2dContext->SetTarget(oldTarget.Get());
}

// =========================================================================
// Procedural / filter / blit operations
//
// Same pattern as the brush ops above — CPU readback + per-pixel work +
// upload, until #162 lands the HLSL compute pipeline. Tests check output
// types and basic shape (non-zero textureId, non-zero pixels, output size
// preserved); pixel-perfect parity against the Mac reference is part of
// the larger compute work.
// =========================================================================

namespace d2d {

// Allocate a fresh BGRA target bitmap of size (w, h). Caller owns the
// AddRef; ReleaseTexture calls Release. Returns nullptr on failure.
ID2D1Bitmap1* AllocBitmap(ID2D1DeviceContext* ctx, int w, int h) {
    if (!ctx || w <= 0 || h <= 0) return nullptr;
    D2D1_BITMAP_PROPERTIES1 props = {};
    props.pixelFormat = D2D1::PixelFormat(DXGI_FORMAT_B8G8R8A8_UNORM,
                                          D2D1_ALPHA_MODE_PREMULTIPLIED);
    props.dpiX = 96.0f;
    props.dpiY = 96.0f;
    props.bitmapOptions = D2D1_BITMAP_OPTIONS_TARGET;
    D2D1_SIZE_U size = { static_cast<UINT32>(w), static_cast<UINT32>(h) };
    ID2D1Bitmap1* bm = nullptr;
    if (FAILED(ctx->CreateBitmap(size, nullptr, 0, props, &bm))) return nullptr;
    return bm;
}

}  // namespace d2d

namespace {

// Convert straight RGBA → premultiplied BGRA in place into `bgra`.
void ToPremulBgra(const uint8_t* rgba, uint8_t* bgra, int count) {
    for (int i = 0; i < count; ++i) {
        uint8_t r = rgba[i*4+0], g = rgba[i*4+1], b = rgba[i*4+2], a = rgba[i*4+3];
        // a==0: premul RGB must be 0 (NOT pass through the input straight
        // RGB). a==255: multiply by 1.0 is a no-op. See #242.
        if (a == 0) {
            r = g = b = 0;
        } else if (a != 255) {
            r = static_cast<uint8_t>((r * a + 127) / 255);
            g = static_cast<uint8_t>((g * a + 127) / 255);
            b = static_cast<uint8_t>((b * a + 127) / 255);
        }
        bgra[i*4+0] = b;
        bgra[i*4+1] = g;
        bgra[i*4+2] = r;
        bgra[i*4+3] = a;
    }
}

// Convert straight RGBA → premultiplied RGBA in place into `out` (no channel swap).
// Used for compute-capable bitmaps allocated via AllocComputeBitmap (#162).
void ToPremulRgba(const uint8_t* rgba, uint8_t* out, int count) {
    for (int i = 0; i < count; ++i) {
        uint8_t r = rgba[i*4+0], g = rgba[i*4+1], b = rgba[i*4+2], a = rgba[i*4+3];
        // a==0: premul RGB must be 0 (NOT pass through the input straight
        // RGB). a==255: multiply by 1.0 is a no-op. See #242.
        if (a == 0) {
            r = g = b = 0;
        } else if (a != 255) {
            r = static_cast<uint8_t>((r * a + 127) / 255);
            g = static_cast<uint8_t>((g * a + 127) / 255);
            b = static_cast<uint8_t>((b * a + 127) / 255);
        }
        out[i*4+0] = r;
        out[i*4+1] = g;
        out[i*4+2] = b;
        out[i*4+3] = a;
    }
}

// Convert straight RGBA → BGRA (no premultiply, just channel swap).
void StraightRgbaToBgra(const uint8_t* rgba, uint8_t* bgra, int count) {
    for (int i = 0; i < count; ++i) {
        bgra[i*4+0] = rgba[i*4+2];  // B from R
        bgra[i*4+1] = rgba[i*4+1];  // G
        bgra[i*4+2] = rgba[i*4+0];  // R from B
        bgra[i*4+3] = rgba[i*4+3];  // A
    }
}

// Bilinear sample of an RGBA buffer at uv ∈ [0,1]². Output goes to `out[4]`.
// Clamps the 4-tap reads at borders (matches MSL's clamp_to_edge sampler
// default). Works on premul or straight bytes — bilinear is a linear
// operation, so the output is in whatever space the input is.
void BilinearSampleRGBA(const uint8_t* rgba, int w, int h,
                         float u, float v, uint8_t out[4]) {
    const float fx = u * static_cast<float>(w) - 0.5f;
    const float fy = v * static_cast<float>(h) - 0.5f;
    const int x0 = static_cast<int>(std::floor(fx));
    const int y0 = static_cast<int>(std::floor(fy));
    const float tx = fx - static_cast<float>(x0);
    const float ty = fy - static_cast<float>(y0);
    const int x1 = x0 + 1, y1 = y0 + 1;
    const int x0c = std::max(0, std::min(w - 1, x0));
    const int x1c = std::max(0, std::min(w - 1, x1));
    const int y0c = std::max(0, std::min(h - 1, y0));
    const int y1c = std::max(0, std::min(h - 1, y1));
    const uint8_t* p00 = &rgba[(y0c * w + x0c) * 4];
    const uint8_t* p10 = &rgba[(y0c * w + x1c) * 4];
    const uint8_t* p01 = &rgba[(y1c * w + x0c) * 4];
    const uint8_t* p11 = &rgba[(y1c * w + x1c) * 4];
    const float w00 = (1.0f - tx) * (1.0f - ty);
    const float w10 = tx          * (1.0f - ty);
    const float w01 = (1.0f - tx) * ty;
    const float w11 = tx          * ty;
    for (int c = 0; c < 4; ++c) {
        const float val = p00[c] * w00 + p10[c] * w10 + p01[c] * w01 + p11[c] * w11;
        out[c] = static_cast<uint8_t>(val + 0.5f);
    }
}

}  // namespace

namespace d2d {

// Upload PREMULTIPLIED RGBA bytes verbatim to `dst` (BGRA-swap only, no
// re-premultiplication). Use this when the kernel already operates in premul
// space and the byte values match what the bitmap should store — passing
// these to UploadRGBA would double-premultiply (UploadRGBA's contract is
// straight RGBA input + premul output). Mirrors MSL's `output.write(premul, gid)`
// behavior on Mac where the texture stores exactly the kernel's premul output.
bool UploadPremulRGBA(ID2D1Bitmap1* dst, const uint8_t* premulRgba, int w, int h) {
    if (!dst || !premulRgba) return false;
    const D2D1_PIXEL_FORMAT pf = dst->GetPixelFormat();
    const bool isBGRA = (pf.format == DXGI_FORMAT_B8G8R8A8_UNORM);
    std::vector<uint8_t> staging(static_cast<size_t>(w) * h * 4);
    if (isBGRA) {
        for (int i = 0; i < w * h; ++i) {
            staging[i*4+0] = premulRgba[i*4+2];
            staging[i*4+1] = premulRgba[i*4+1];
            staging[i*4+2] = premulRgba[i*4+0];
            staging[i*4+3] = premulRgba[i*4+3];
        }
    } else {
        memcpy(staging.data(), premulRgba, static_cast<size_t>(w) * h * 4);
    }
    D2D1_RECT_U rect = { 0, 0, static_cast<UINT32>(w), static_cast<UINT32>(h) };
    return SUCCEEDED(dst->CopyFromMemory(&rect, staging.data(), static_cast<UINT32>(w * 4)));
}


// Upload `rgba` (straight) to `dst`. Picks BGRA-swap or RGBA-passthrough by
// the bitmap's pixel format, and premultiply / pass-through by its alpha
// mode. STRAIGHT bitmaps (e.g., mask textures from CreateTextureFromAlphaBytes)
// skip the premultiplication.
bool UploadRGBA(ID2D1Bitmap1* dst, const uint8_t* rgba, int w, int h) {
    if (!dst || !rgba) return false;
    const D2D1_PIXEL_FORMAT pf = dst->GetPixelFormat();
    const bool isBGRA = (pf.format == DXGI_FORMAT_B8G8R8A8_UNORM);
    const bool isPremul = (pf.alphaMode == D2D1_ALPHA_MODE_PREMULTIPLIED);
    std::vector<uint8_t> staging(static_cast<size_t>(w) * h * 4);
    if (isPremul) {
        if (isBGRA) ToPremulBgra(rgba, staging.data(), w * h);
        else        ToPremulRgba(rgba, staging.data(), w * h);
    } else {
        // Straight alpha: pass through (with channel swap for BGRA).
        if (isBGRA) {
            StraightRgbaToBgra(rgba, staging.data(), w * h);
        } else {
            memcpy(staging.data(), rgba, static_cast<size_t>(w) * h * 4);
        }
    }
    D2D1_RECT_U rect = { 0, 0, static_cast<UINT32>(w), static_cast<UINT32>(h) };
    return SUCCEEDED(dst->CopyFromMemory(&rect, staging.data(), static_cast<UINT32>(w * 4)));
}

}  // namespace d2d

namespace {

// Tiny perlin hash + 2D gradient noise. Quality is "good enough for tests";
// the real shader does FBM with octaves + better permutation tables.
inline int PerlinHash(int x, int y, int seed) {
    int h = x * 374761393 + y * 668265263 + seed * 982451653;
    h = (h ^ (h >> 13)) * 1274126177;
    return h ^ (h >> 16);
}
// periodX / periodY > 0 wrap the lattice ids so the output tiles (CPU twin of
// the kernel's wrapCell); 0 = no wrap.
inline float PerlinNoise2D(float x, float y, int seed, int periodX = 0, int periodY = 0) {
    const int xi = static_cast<int>(std::floor(x));
    const int yi = static_cast<int>(std::floor(y));
    const float xf = x - xi;
    const float yf = y - yi;
    auto smooth = [](float t) { return t * t * t * (t * (t * 6 - 15) + 10); };
    const float u = smooth(xf);
    const float v = smooth(yf);
    auto wrap = [](int c, int period) {
        if (period <= 0) return c;
        int m = c % period;
        return m < 0 ? m + period : m;
    };
    auto grad = [seed, periodX, periodY, wrap](int ix, int iy, float dx, float dy) {
        int h = PerlinHash(wrap(ix, periodX), wrap(iy, periodY), seed) & 7;
        // 8 unit-ish gradients
        static const float gx[8] = { 1, -1, 1, -1, 0.7071f, -0.7071f, 0.7071f, -0.7071f };
        static const float gy[8] = { 0, 0, 0, 0, 0.7071f, 0.7071f, -0.7071f, -0.7071f };
        return gx[h] * dx + gy[h] * dy;
    };
    const float n00 = grad(xi,     yi,     xf,        yf);
    const float n10 = grad(xi + 1, yi,     xf - 1.0f, yf);
    const float n01 = grad(xi,     yi + 1, xf,        yf - 1.0f);
    const float n11 = grad(xi + 1, yi + 1, xf - 1.0f, yf - 1.0f);
    const float lerp1 = n00 + u * (n10 - n00);
    const float lerp2 = n01 + u * (n11 - n01);
    return lerp1 + v * (lerp2 - lerp1);
}

// HLSL twin of Mac's `generateNoise` MSL kernel (MetalRenderer.mm:920+).
// Same algorithm covering Perlin / Simplex / Voronoi (F1, F2, F2-F1) /
// white noise with optional fBM over `octaves`. Translated from
// the Metal kernel: mix to lerp, fract to frac, etc. Dispatch is 8x8 threadgroups
// (the project-wide pattern). Cbuffer NoiseParams fields MUST match the
// `Params` struct in TryComputeGenerateNoise — drift between the two
// silently produces wrong pixels.
constexpr const char* kGenerateNoiseHLSL = R"HLSL(
RWTexture2D<float4> output : register(u0);

cbuffer NoiseParams : register(b0) {
    float scale;
    float scaleY;
    float persistence;
    int   seed;
    int   octaves;
    int   noiseType;
    int   width;
    int   height;
    float offsetX;
    float offsetY;
    int   voronoiMode;
    float lacunarity;
    float warp;
    int   fractal;
    int   tile;
    int   _pad0;
};

// Tileable noise - twin of the MSL note. Period 0 = no wrap. Integer modulo
// on purpose (the float floor(c / period) form is off by one cell at the seam
// under fast-math division; see the MSL note).
float2 wrapCell(float2 c, float2 period) {
    if (period.x <= 0.0) return c;
    int2 ci = (int2)c;
    int2 pi = (int2)period;
    int2 m = ci - pi * (ci / pi);
    m += (m < 0) ? pi : int2(0, 0);
    return (float2)m;
}

// pcg3d lattice hash - twin of the MSL note (#1251). Integer arithmetic,
// so it matches Metal bit for bit.
float hash(float2 p, int seed) {
    uint3 v = uint3((uint)(int)p.x, (uint)(int)p.y, (uint)seed);
    v = v * 1664525u + 1013904223u;
    v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
    v ^= v >> 16u;
    v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
    return (float)(v.x >> 8u) * (1.0 / 16777216.0);
}

float2 grad(int2 i, int seed) {
    float a = hash(float2(i), seed) * 6.28318530718;
    return float2(cos(a), sin(a));
}

float fade(float t) {
    return t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
}

float perlinNoise(float2 p, int seed, float2 period) {
    float2 c = floor(p);
    float2 f = frac(p);

    float2 u = float2(fade(f.x), fade(f.y));

    // Corner ids wrap individually - twin of the MSL note.
    float2 g00 = grad((int2)wrapCell(c + float2(0.0, 0.0), period), seed);
    float2 g10 = grad((int2)wrapCell(c + float2(1.0, 0.0), period), seed);
    float2 g01 = grad((int2)wrapCell(c + float2(0.0, 1.0), period), seed);
    float2 g11 = grad((int2)wrapCell(c + float2(1.0, 1.0), period), seed);

    float n00 = dot(g00, f - float2(0.0, 0.0));
    float n10 = dot(g10, f - float2(1.0, 0.0));
    float n01 = dot(g01, f - float2(0.0, 1.0));
    float n11 = dot(g11, f - float2(1.0, 1.0));

    float nx0 = lerp(n00, n10, u.x);
    float nx1 = lerp(n01, n11, u.x);

    return lerp(nx0, nx1, u.y);
}

float simplexNoise(float2 p, int seed) {
    const float K1 = 0.366025404;
    const float K2 = 0.211324865;

    float2 i = floor(p + (p.x + p.y) * K1);
    float2 a = p - i + (i.x + i.y) * K2;
    float2 o = (a.x > a.y) ? float2(1.0, 0.0) : float2(0.0, 1.0);
    float2 b = a - o + K2;
    float2 c = a - 1.0 + 2.0 * K2;

    float3 h = max(0.5 - float3(dot(a, a), dot(b, b), dot(c, c)), 0.0);
    float3 n = h * h * h * h * float3(
        dot(a, grad((int2)i, seed)),
        dot(b, grad((int2)(i + o), seed)),
        dot(c, grad((int2)(i + 1.0), seed))
    );

    return dot(n, float3(70.0, 70.0, 70.0));
}

float voronoiNoise(float2 p, int seed, int mode, float2 period) {
    float2 i = floor(p);
    float2 f = frac(p);

    float d1 = 1.0;
    float d2 = 1.0;
    float2 nearestCell = i;

    for (int yy = -1; yy <= 1; yy++) {
        for (int xx = -1; xx <= 1; xx++) {
            float2 neighbor = float2((float)xx, (float)yy);
            // Only the hash id wraps - twin of the MSL note.
            float2 cellPos = wrapCell(i + neighbor, period);
            float2 pointPos = neighbor + float2(hash(cellPos, seed), hash(cellPos, seed + 1000));
            float dist = length(f - pointPos);
            if (dist < d1) {
                d2 = d1;
                d1 = dist;
                nearestCell = cellPos;
            } else if (dist < d2) {
                d2 = dist;
            }
        }
    }

    if (mode == 1) return d2;
    if (mode == 2) return d2 - d1;
    // Cell (#588) — twin of the MSL note.
    if (mode == 3) return hash(nearestCell, seed + 7777);
    return d1;
}

float whiteNoise(float2 p, int seed, float2 period) {
    return hash(wrapCell(floor(p), period), seed);
}

// One octave, normalised to 0..1 — twin of the MSL note. A tiled Simplex
// evaluates the Perlin lattice (no rectangular period on the skewed grid).
float noiseOctave(float2 p, int seed, int noiseType, int voronoiMode, float2 period) {
    if (noiseType == 0) return perlinNoise(p, seed, period) * 0.5 + 0.5;
    if (noiseType == 1) {
        if (period.x > 0.0) return perlinNoise(p, seed, period) * 0.5 + 0.5;
        return simplexNoise(p, seed) * 0.5 + 0.5;
    }
    if (noiseType == 2) return voronoiNoise(p, seed, voronoiMode, period);
    return whiteNoise(p, seed, period);
}

// Tileable lattice period for one octave — twin of the MSL note.
float2 tilePeriod(float2 baseScale, float frequency) {
    return max(round(baseScale * frequency), float2(1.0, 1.0));
}

// Fractal shaping applied PER OCTAVE (#588) — twin of the MSL note.
float shapeOctave(float n, int fractal) {
    if (fractal == 1) { float r = 1.0 - abs(2.0 * n - 1.0); return r * r; }
    if (fractal == 2) return abs(2.0 * n - 1.0);
    return n;
}

float fbm(float2 p, int seed, int octaves, float persistence, int noiseType,
          int voronoiMode, float lacunarity, int fractal,
          float2 baseScale, int tile) {
    float value = 0.0;
    float amplitude = 1.0;
    float frequency = 1.0;
    float maxValue = 0.0;

    for (int k = 0; k < octaves; k++) {
        float2 period = float2(0.0, 0.0);
        float2 q = p * frequency;
        if (tile != 0) {
            period = tilePeriod(baseScale, frequency);
            q = p * (period / baseScale);
        }
        float n = noiseOctave(q, seed + k * 1000, noiseType, voronoiMode, period);
        value += shapeOctave(n, fractal) * amplitude;
        maxValue += amplitude;
        amplitude *= persistence;
        frequency *= lacunarity;
    }

    return value / maxValue;
}

// Domain warp (#588) — twin of the MSL note.
float2 warpPosition(float2 p, int seed, float strength, float2 baseScale, int tile) {
    if (strength <= 0.0) return p;
    if (tile != 0) {
        // Tiled displacement field - twin of the MSL note.
        float2 period = tilePeriod(baseScale, 0.5);
        float2 q = p * (period / baseScale);
        float wx = perlinNoise(q + float2(11.3, 5.1), seed + 31337, period);
        float wy = perlinNoise(q + float2(-7.7, 19.4), seed + 92717, period);
        return p + float2(wx, wy) * strength;
    }
    float2 q = p * 0.5;
    float wx = simplexNoise(q + float2(11.3, 5.1), seed + 31337);
    float wy = simplexNoise(q + float2(-7.7, 19.4), seed + 92717);
    return p + float2(wx, wy) * strength;
}

[numthreads(8, 8, 1)]
void csGenerateNoise(uint3 gid : SV_DispatchThreadID) {
    if (gid.x >= (uint)width || gid.y >= (uint)height) return;

    float2 uv = float2(gid.xy) / float2((float)width, (float)height);
    uv.x += offsetX;
    uv.y += offsetY;
    float2 baseScale = float2(scale, scaleY);
    float2 p = uv * baseScale;
    p = warpPosition(p, seed, warp, baseScale, tile);

    float value;
    if (octaves > 1 && noiseType != 3) {
        value = fbm(p, seed, octaves, persistence, noiseType, voronoiMode, lacunarity, fractal,
                    baseScale, tile);
    } else {
        float2 period = float2(0.0, 0.0);
        if (tile != 0) {
            period = tilePeriod(baseScale, 1.0);
            p = p * (period / baseScale);
        }
        value = shapeOctave(noiseOctave(p, seed, noiseType, voronoiMode, period), fractal);
    }

    value = saturate(value);

    // NOT dithered (#574) - noise is a DATA generator read by later passes,
    // and dithering it stipples voronoi Cell's flat facets. See the MSL twin.
    output[gid.xy] = float4(value, value, value, 1.0);
}
)HLSL";

} // anonymous namespace

ID2D1Bitmap1* D2DRenderer::TryComputeGenerateNoise(int width, int height, int noiseType,
                                                    float scale, float scaleY,
                                                    int seed, int octaves, float persistence,
                                                    float offsetX, float offsetY,
                                                    int voronoiMode,
                                                    float lacunarity, float warp, int fractal,
                                                    bool tile, bool float32) {
    if (!_d3dDevice || width <= 0 || height <= 0) return nullptr;

    // RGBA8, or RGBA32F for Bit Depth 32 (the Mac twin's format choice).
    ComPtr<ID2D1Bitmap1> out;
    out.Attach(AllocComputeBitmap(width, height, D2D1_ALPHA_MODE_PREMULTIPLIED,
        float32 ? DXGI_FORMAT_R32G32B32A32_FLOAT : DXGI_FORMAT_R8G8B8A8_UNORM));
    if (!out) return nullptr;

    // Field order MUST match the `cbuffer NoiseParams` in kGenerateNoiseHLSL.
    // Total size 64 bytes (4 × 16) — the two pads keep the cbuffer 16-aligned.
    struct alignas(16) Params {
        float scale;
        float scaleY;
        float persistence;
        int   seed;
        int   octaves;
        int   noiseType;
        int   width;
        int   height;
        float offsetX;
        float offsetY;
        int   voronoiMode;
        float lacunarity;
        float warp;
        int   fractal;
        int   tile;
        int   _pad0;
    };
    static_assert(sizeof(Params) % 16 == 0, "cbuffer must be 16-byte aligned");

    Params p = {};
    p.scale = scale;
    p.scaleY = scaleY;
    // Persistence 0 is the slider minimum and means 0, the base octave alone,
    // as on the Mac (#1144).
    p.persistence = persistence;
    p.seed = seed;
    p.octaves = octaves > 0 ? octaves : 1;
    p.noiseType = noiseType;
    p.width = width;
    p.height = height;
    p.offsetX = offsetX;
    p.offsetY = offsetY;
    p.voronoiMode = voronoiMode;
    // #588. Guard lacunarity: a value <= 1 makes higher octaves coarser than
    // the base and the fBM stops converging, so clamp to the classic 2.0 when
    // an out-of-range value arrives. Twin of the MSL note.
    p.lacunarity = lacunarity > 1.0f ? lacunarity : 2.0f;
    p.warp = warp > 0.0f ? warp : 0.0f;
    p.fractal = fractal;
    p.tile = tile ? 1 : 0;
    if (!RunCompute({ .hlsl = kGenerateNoiseHLSL, .entry = "csGenerateNoise", .out = { out.Get() } }, p, width, height)) {
        return nullptr;
    }
    return out.Detach();
}

void* D2DRenderer::GenerateNoiseTexture(int width, int height, int noiseType,
                                        float scale, float scaleY, int seed, int octaves, float persistence,
                                        float offsetX, float offsetY,
                                        int voronoiMode,
                                        float lacunarity, float warp, int fractal,
                                        bool tile, bool float32) {
    if (width <= 0 || height <= 0) return nullptr;

    // Preferred GPU path — mirrors Mac. Covers Perlin/Simplex/Voronoi/white +
    // fBM + voronoiMode + anisotropic scale. Falls back to the CPU Perlin-
    // only path on any setup failure (no device, shader compile, UAV bind).
    if (auto* gpu = TryComputeGenerateNoise(width, height, noiseType, scale, scaleY,
                                             seed, octaves, persistence,
                                             offsetX, offsetY, voronoiMode,
                                             lacunarity, warp, fractal, tile, float32)) {
        return gpu;
    }
    // The CPU fallback below is 8-bit whatever float32 asks.

    // CPU fallback: Perlin only — voronoiMode, noiseType, and the #588
    // fractal/warp shaping are ignored here. Kept as a safety net for non-compute-capable devices and a
    // bring-up artefact from before the GPU kernel landed. Tiling is honoured
    // (per-octave period snap + lattice wrap) so a seamless graph stays
    // seamless on the fallback too.
    const int oct = octaves > 0 ? octaves : 1;
    const float persist = persistence;   // 0 means 0, twin of the GPU path (#1144)

    std::vector<uint8_t> rgba(static_cast<size_t>(width) * height * 4);
    for (int y = 0; y < height; ++y) {
        for (int x = 0; x < width; ++x) {
            const float ux = static_cast<float>(x) / width + offsetX;
            const float uy = static_cast<float>(y) / height + offsetY;
            float val = 0, amp = 1, total = 0;
            float freq = 1.0f;
            for (int o = 0; o < oct; ++o) {
                float fx = scale * freq, fy = scaleY * freq;
                int px = 0, py = 0;
                if (tile) {
                    px = std::max(1, static_cast<int>(std::lround(fx)));
                    py = std::max(1, static_cast<int>(std::lround(fy)));
                    fx = static_cast<float>(px);
                    fy = static_cast<float>(py);
                }
                val += PerlinNoise2D(ux * fx, uy * fy, seed, px, py) * amp;
                total += amp;
                amp *= persist;
                freq *= 2;
            }
            val /= total;
            // perlin in [-1, 1] → gray in [0, 255]
            int gray = static_cast<int>((val * 0.5f + 0.5f) * 255.0f + 0.5f);
            gray = std::max(0, std::min(255, gray));
            uint8_t g = static_cast<uint8_t>(gray);
            rgba[(y * width + x) * 4 + 0] = g;
            rgba[(y * width + x) * 4 + 1] = g;
            rgba[(y * width + x) * 4 + 2] = g;
            rgba[(y * width + x) * 4 + 3] = 255;
        }
    }
    ID2D1Bitmap1* out = AllocBitmap(_d2dContext.Get(), width, height);
    if (!out) return nullptr;
    if (!UploadRGBA(out, rgba.data(), width, height)) {
        out->Release();
        return nullptr;
    }
    return out;
}

// c3 native-op kernels (ChannelSplit / ChannelMerge / Checkerboard) (#162)
namespace {

constexpr const char* kGenerateCheckerboardHLSL = R"hlsl(
RWTexture2D<float4>  OutTex : register(u0);
cbuffer Params : register(b0) {
    uint  Width;
    uint  Height;
    int   CellSize;
    int   _pad;
    float Lr; float Lg; float Lb; float La;
    float Dr; float Dg; float Db; float Da;
};
[numthreads(8, 8, 1)]
void csGenerateCheckerboard(uint3 gid : SV_DispatchThreadID) {
    if (gid.x >= Width || gid.y >= Height) return;
    int cx = int(gid.x) / CellSize;
    int cy = int(gid.y) / CellSize;
    bool isLight = ((cx + cy) % 2) == 0;
    OutTex[gid.xy] = isLight ? float4(Lr, Lg, Lb, La) : float4(Dr, Dg, Db, Da);
}
)hlsl";

struct GenCheckerboardParams {
    uint32_t width;
    uint32_t height;
    int32_t  cellSize;
    int32_t  _pad;
    float    lr, lg, lb, la;
    float    dr, dg, db, da;
};
static_assert(sizeof(GenCheckerboardParams) % 16 == 0, "GenCheckerboardParams 16-byte aligned");

constexpr const char* kApplyChannelSplitHLSL = R"hlsl(
Texture2D<float4>   InTex : register(t0);
RWTexture2D<float4> OutR  : register(u0);
RWTexture2D<float4> OutG  : register(u1);
RWTexture2D<float4> OutB  : register(u2);
RWTexture2D<float4> OutA  : register(u3);
cbuffer Params : register(b0) { uint Width; uint Height; uint _pad0; uint _pad1; };
[numthreads(8, 8, 1)]
void csApplyChannelSplit(uint3 gid : SV_DispatchThreadID) {
    if (gid.x >= Width || gid.y >= Height) return;
    float4 pixel = InTex.Load(int3(gid.xy, 0));
    float3 color = (pixel.a > 0.001) ? pixel.rgb / pixel.a : float3(0.0, 0.0, 0.0);
    OutR[gid.xy] = float4(color.r, color.r, color.r, 1.0);
    OutG[gid.xy] = float4(color.g, color.g, color.g, 1.0);
    OutB[gid.xy] = float4(color.b, color.b, color.b, 1.0);
    OutA[gid.xy] = float4(pixel.a, pixel.a, pixel.a, 1.0);
}
)hlsl";

constexpr const char* kApplyChannelMergeHLSL = R"hlsl(
Texture2D<float4>   InR : register(t0);
Texture2D<float4>   InG : register(t1);
Texture2D<float4>   InB : register(t2);
Texture2D<float4>   InA : register(t3);
RWTexture2D<float4> OutTex : register(u0);
cbuffer Params : register(b0) { uint Width; uint Height; uint _pad0; uint _pad1; };
[numthreads(8, 8, 1)]
void csApplyChannelMerge(uint3 gid : SV_DispatchThreadID) {
    if (gid.x >= Width || gid.y >= Height) return;
    uint rw, rh, gw, gh, bw, bh, aw, ah;
    InR.GetDimensions(rw, rh);
    InG.GetDimensions(gw, gh);
    InB.GetDimensions(bw, bh);
    InA.GetDimensions(aw, ah);
    float r = InR.Load(int3(int(min(gid.x, rw - 1)), int(min(gid.y, rh - 1)), 0)).r;
    float g = InG.Load(int3(int(min(gid.x, gw - 1)), int(min(gid.y, gh - 1)), 0)).r;
    float b = InB.Load(int3(int(min(gid.x, bw - 1)), int(min(gid.y, bh - 1)), 0)).r;
    float a = InA.Load(int3(int(min(gid.x, aw - 1)), int(min(gid.y, ah - 1)), 0)).r;
    OutTex[gid.xy] = float4(r * a, g * a, b * a, a);
}
)hlsl";

struct ChannelWHParams {
    uint32_t width;
    uint32_t height;
    uint32_t _pad0;
    uint32_t _pad1;
};
static_assert(sizeof(ChannelWHParams) % 16 == 0, "ChannelWHParams 16-byte aligned");

}  // namespace

void* D2DRenderer::GenerateCheckerboardTexture(int width, int height, int cellSize,
                                               const Color& lightColor, const Color& darkColor) {
    if (width <= 0 || height <= 0 || cellSize <= 0) return nullptr;

    // Compute path (#162): GPU checkerboard, CPU fallback below.
    {
        ID2D1Bitmap1* outCompute = AllocComputeBitmap(width, height);
        const GenCheckerboardParams params{ .width = uint32_t(width), .height = uint32_t(height), .cellSize = cellSize,
            .lr = lightColor.r, .lg = lightColor.g, .lb = lightColor.b, .la = lightColor.a,
            .dr = darkColor.r, .dg = darkColor.g, .db = darkColor.b, .da = darkColor.a };
        if (outCompute && RunCompute({ .hlsl = kGenerateCheckerboardHLSL, .entry = "csGenerateCheckerboard", .out = { outCompute } },
                                     params, width, height)) {
            return outCompute;
        }
        if (outCompute) outCompute->Release();
    }

    std::vector<uint8_t> rgba(static_cast<size_t>(width) * height * 4);
    for (int y = 0; y < height; ++y) {
        for (int x = 0; x < width; ++x) {
            const bool light = ((x / cellSize) + (y / cellSize)) % 2 == 0;
            const Color& c = light ? lightColor : darkColor;
            rgba[(y*width+x)*4+0] = static_cast<uint8_t>(c.r * 255.0f);
            rgba[(y*width+x)*4+1] = static_cast<uint8_t>(c.g * 255.0f);
            rgba[(y*width+x)*4+2] = static_cast<uint8_t>(c.b * 255.0f);
            rgba[(y*width+x)*4+3] = static_cast<uint8_t>(c.a * 255.0f);
        }
    }
    ID2D1Bitmap1* out = AllocBitmap(_d2dContext.Get(), width, height);
    if (!out) return nullptr;
    if (!UploadRGBA(out, rgba.data(), width, height)) { out->Release(); return nullptr; }
    return out;
}

// Public CompositeLayers override (#203). Validates inputs, then dispatches
// one or more batches. For ≤16 layers, a single dispatch of the HLSL kernel
// suffices. For >16 layers, the stack is chunked into 16-layer batches
// (batch 0: layers 0..15; batch K>0: previous accumulator + up to 15 new
// layers). Clipping-mask groups must stay within a single batch — if any
// clip layer's base would land in a different batch, returns nullptr so
// the caller falls back to the per-pass blendTextures loop in
// composeLayerRange with its full clip-mask semantics. Mirrors the shape
// of MetalRenderer::CompositeLayers exactly so behaviour stays in sync.
void* D2DRenderer::CompositeLayers(const LayerCompositeInput* layers, int layerCount,
                                    int width, int height,
                                    void* destTexture,
                                    const CompositeRegion* region) {
    static constexpr int kMaxLayers = 16;

    if (!layers || layerCount <= 0) return nullptr;
    if (width <= 0 || height <= 0) return nullptr;
    for (int i = 0; i < layerCount; ++i) {
        if (!layers[i].texture) return nullptr;
    }

    // Region requires in-place mode (a freshly allocated texture has no
    // meaningful starting value outside the region).
    if (region && !destTexture) return nullptr;

    // Run one batch into either a caller-provided dest (in-place) or a
    // fresh AllocComputeBitmap (allocate-mode). Returns nullptr on failure
    // or the output bitmap pointer on success (caller owns the AddRef
    // on allocate-mode; in-place mode just hands back destTexture).
    // `batchRegion` (nullable) — passed through to the kernel. Intermediate
    // batches in the chunked path always pass nullptr (full canvas write
    // into the temp accumulator); only the final batch propagates the
    // user-provided region.
    auto dispatchOneBatch = [&](const LayerCompositeInput* batch, int batchCount,
                                 ID2D1Bitmap1* dest,
                                 const CompositeRegion* batchRegion) -> ID2D1Bitmap1* {
        ID2D1Bitmap1* output = nullptr;
        const bool inPlace = (dest != nullptr);
        if (inPlace) {
            output = dest;
            D2D1_SIZE_U sz = output->GetPixelSize();
            if (static_cast<int>(sz.width) != width ||
                static_cast<int>(sz.height) != height) {
                return nullptr;
            }
        } else {
            output = AllocComputeBitmap(width, height);
            if (!output) return nullptr;
        }
        if (!TryComputeCompositeLayers(output, batch, batchCount, width, height, batchRegion)) {
            if (!inPlace) output->Release();
            return nullptr;
        }
        return output;
    };

    // Single-batch fast path.
    if (layerCount <= kMaxLayers) {
        return dispatchOneBatch(layers, layerCount,
                                 static_cast<ID2D1Bitmap1*>(destTexture),
                                 region);
    }

    // Multi-batch chunked dispatch (matches MetalRenderer's batching).
    auto batchOf = [](int idx) -> int {
        if (idx < kMaxLayers) return 0;
        return 1 + (idx - kMaxLayers) / (kMaxLayers - 1);
    };

    // Clip-mask safety: a clip layer's base must end up in the same batch.
    // If chunking would split a clip group, bail and let the caller fall
    // back to the per-pass loop with its full clip-mask semantics.
    for (int i = 0; i < layerCount; ++i) {
        if (layers[i].clippingMask
            && layers[i].clipBaseIdx >= 0
            && layers[i].clipBaseIdx < layerCount
            && batchOf(i) != batchOf(layers[i].clipBaseIdx)) {
            return nullptr;
        }
    }

    // Batch 0: layers 0..15 → fresh temp output. Always full canvas
    // (region only applies on the final write to destTexture so
    // intermediate accumulators have valid pixels everywhere).
    ID2D1Bitmap1* prev = dispatchOneBatch(layers, kMaxLayers, nullptr, /*region*/ nullptr);
    if (!prev) return nullptr;

    int startIdx = kMaxLayers;
    while (startIdx < layerCount) {
        const int newCount = std::min(kMaxLayers - 1, layerCount - startIdx);
        const bool isFinal = (startIdx + newCount >= layerCount);

        LayerCompositeInput batch[kMaxLayers];
        // Slot 0: previous accumulator. Normal blend at opacity 1 onto
        // a transparent base — composite() lands `acc = prev` byte-for-
        // byte (Normal-mode fast path with base.a=0 ⇒ outRGB = top.rgb).
        batch[0].texture      = prev;
        batch[0].opacity      = 1.0f;
        batch[0].blendMode    = 0;
        batch[0].clippingMask = false;
        batch[0].clipBaseIdx  = -1;
        for (int i = 0; i < newCount; ++i) {
            batch[1 + i] = layers[startIdx + i];
            if (batch[1 + i].clippingMask && batch[1 + i].clipBaseIdx >= 0) {
                // Original idx → batch-local idx: (orig - startIdx + 1).
                // The safety check above guarantees orig is in this batch.
                batch[1 + i].clipBaseIdx = batch[1 + i].clipBaseIdx - startIdx + 1;
            }
        }

        ID2D1Bitmap1* thisDest = isFinal
            ? static_cast<ID2D1Bitmap1*>(destTexture)
            : nullptr;
        // Region clip applies only when writing to the caller's
        // destTexture (the final batch). Intermediate batches always
        // run full-canvas so the next batch's reads have valid data
        // everywhere in the temp accumulator.
        const CompositeRegion* thisRegion = isFinal ? region : nullptr;
        ID2D1Bitmap1* next = dispatchOneBatch(batch, 1 + newCount, thisDest, thisRegion);
        // Release prev — it was an intermediate temp we owned. (The GPU
        // command buffer keeps its own reference until the dispatch
        // completes, so this is safe to release synchronously here.)
        prev->Release();
        if (!next) return nullptr;
        prev = next;
        startIdx += newCount;
    }

    return prev;
}

void* D2DRenderer::BlendTextures(void* baseTexture, void* topTexture, int blendMode, float opacity) {
    if (!baseTexture || !topTexture) return nullptr;
    auto* base = static_cast<ID2D1Bitmap1*>(baseTexture);
    auto* top  = static_cast<ID2D1Bitmap1*>(topTexture);
    D2D1_SIZE_U bs = base->GetPixelSize();
    D2D1_SIZE_U ts = top->GetPixelSize();
    const int w = static_cast<int>(std::max(bs.width, ts.width));
    const int h = static_cast<int>(std::max(bs.height, ts.height));
    if (w <= 0 || h <= 0) return nullptr;

    // Compute path: requires both inputs SRV-capable + output UAV-capable
    // (i.e., all three are RGBA8 bitmaps from AllocComputeBitmap). When
    // either input came from a WIC load or another BGRA-only path, this
    // returns false and we fall back to the per-pixel CPU loop below.
    // #574: allocate at the input's format so a 16F chain survives.
    ID2D1Bitmap1* outCompute = AllocComputeBitmap(
        w, h, D2D1_ALPHA_MODE_PREMULTIPLIED, ComputeFormatWidestInput({ base, top }));
    if (outCompute &&
        TryComputeBlendTextures(outCompute, base, top, blendMode, opacity, w, h)) {
        return outCompute;
    }
    if (outCompute) {
        outCompute->Release();
        outCompute = nullptr;
    }

    // CPU fallback — only implements blendMode == 0 (normal). Other modes
    // collapse to normal; tests that exercise multiply/add/subtract etc.
    // depend on the compute path landing for both inputs.
    std::vector<uint8_t> baseRGBA(static_cast<size_t>(w) * h * 4, 0);
    std::vector<uint8_t> topRGBA(static_cast<size_t>(w) * h * 4, 0);
    ReadTextureData(base, w, h, baseRGBA.data());
    ReadTextureData(top, w, h, topRGBA.data());

    const float op = std::max(0.0f, std::min(1.0f, opacity));
    for (int i = 0; i < w * h; ++i) {
        uint8_t br = baseRGBA[i*4+0], bg = baseRGBA[i*4+1], bb = baseRGBA[i*4+2], ba = baseRGBA[i*4+3];
        uint8_t tr = topRGBA[i*4+0],  tg = topRGBA[i*4+1],  tb = topRGBA[i*4+2],  ta = topRGBA[i*4+3];
        uint8_t scaledA = static_cast<uint8_t>(ta * op + 0.5f);
        (void)blendMode;  // CPU path only does "normal"; non-normal needs compute
        BlendOver(br, bg, bb, ba, tr, tg, tb, scaledA);
        baseRGBA[i*4+0] = br;
        baseRGBA[i*4+1] = bg;
        baseRGBA[i*4+2] = bb;
        baseRGBA[i*4+3] = ba;
    }

    ID2D1Bitmap1* out = AllocBitmap(_d2dContext.Get(), w, h);
    if (!out) return nullptr;
    if (!UploadRGBA(out, baseRGBA.data(), w, h)) { out->Release(); return nullptr; }
    return out;
}

void* D2DRenderer::BlendTexturesMasked(void* baseTexture, void* topTexture, void* maskTexture,
                                        int blendMode, float opacity, int maskMode) {
    if (!baseTexture || !topTexture || !maskTexture) return nullptr;
    auto* base = static_cast<ID2D1Bitmap1*>(baseTexture);
    auto* top  = static_cast<ID2D1Bitmap1*>(topTexture);
    auto* mask = static_cast<ID2D1Bitmap1*>(maskTexture);
    D2D1_SIZE_U bs = base->GetPixelSize();
    D2D1_SIZE_U ts = top->GetPixelSize();
    const int w = static_cast<int>(std::max(bs.width, ts.width));
    const int h = static_cast<int>(std::max(bs.height, ts.height));
    if (w <= 0 || h <= 0) return nullptr;

    // Compute path: all four textures must be compute-capable. Output is
    // fresh so no aliasing possible.
    // #574: allocate at the input's format so a 16F chain survives.
    ID2D1Bitmap1* outCompute = AllocComputeBitmap(
        w, h, D2D1_ALPHA_MODE_PREMULTIPLIED, ComputeFormatWidestInput({ base, top }));
    const BlendTexturesParams params{ .blendMode = blendMode, .opacity = std::max(0.0f, std::min(1.0f, opacity)),
                                      .width = uint32_t(w), .height = uint32_t(h), .maskMode = maskMode };
    if (outCompute &&
        RunCompute({ .hlsl = std::string(kUNORMRoundHLSL) + kBlendHelpersHLSL + kBlendTexturesHLSL,
                     .entry = "csBlendTexturesMasked", .out = { outCompute }, .in = { base, top, mask } },
                   params, w, h)) {
        return outCompute;
    }
    if (outCompute) {
        outCompute->Release();
        outCompute = nullptr;
    }

    // CPU fallback honors the mask but only implements blendMode == 0
    // (matches the other CPU blend paths — anything fancier wants the
    // compute path landed for that combo).
    std::vector<uint8_t> baseRGBA(static_cast<size_t>(w) * h * 4, 0);
    std::vector<uint8_t> topRGBA (static_cast<size_t>(w) * h * 4, 0);
    D2D1_SIZE_U ms = mask->GetPixelSize();
    const int mw = static_cast<int>(ms.width);
    const int mh = static_cast<int>(ms.height);
    std::vector<uint8_t> maskRGBA(static_cast<size_t>(mw) * mh * 4, 0);
    ReadTextureData(base, w, h, baseRGBA.data());
    ReadTextureData(top,  w, h, topRGBA.data());
    ReadTextureData(mask, mw, mh, maskRGBA.data());

    std::vector<uint8_t> outRGBA(static_cast<size_t>(w) * h * 4);

    const float op = std::max(0.0f, std::min(1.0f, opacity));
    for (int y = 0; y < h; ++y) {
        for (int x = 0; x < w; ++x) {
            const int idx = (y * w + x) * 4;
            uint8_t br = baseRGBA[idx + 0], bg = baseRGBA[idx + 1], bb = baseRGBA[idx + 2], ba = baseRGBA[idx + 3];
            uint8_t tr = topRGBA[idx + 0],  tg = topRGBA[idx + 1],  tb = topRGBA[idx + 2],  ta = topRGBA[idx + 3];
            // Mask sampled at the same coord, OOB → 0; its alpha, or its luma for maskMode 2.
            const uint8_t* m = (x < mw && y < mh) ? &maskRGBA[(y * mw + x) * 4] : nullptr;
            const uint8_t maskA = !m ? 0 : maskMode == 2 ? static_cast<uint8_t>(std::min(255.0f, 0.299f * m[0] + 0.587f * m[1] + 0.114f * m[2] + 0.5f)) : m[3];

            // Normal-blend top onto base with opacity (gives blendResult RGBA).
            uint8_t bra = br, bga = bg, bba = bb, baa = ba;
            const uint8_t scaledTopA = static_cast<uint8_t>(ta * op + 0.5f);
            (void)blendMode;  // CPU path only does "normal"
            BlendOver(bra, bga, bba, baa, tr, tg, tb, scaledTopA);
            // bra/bga/bba/baa now hold the normal-blend result.

            uint8_t outR, outG, outB, outA;
            if (maskMode != 1) {
                // Clip (0, and 2 by luma): lerp(base, blendResult, maskA / 255).
                const float t = maskA / 255.0f;
                auto lerp8 = [t](uint8_t a, uint8_t b) -> uint8_t {
                    int v = static_cast<int>(a * (1.0f - t) + b * t + 0.5f);
                    return static_cast<uint8_t>(v < 0 ? 0 : v > 255 ? 255 : v);
                };
                outR = lerp8(br, bra);
                outG = lerp8(bg, bga);
                outB = lerp8(bb, bba);
                outA = lerp8(ba, baa);
            } else {
                // AlphaLock: straight RGB from blend (or base if blend is
                // fully transparent), re-premultiplied with maskA.
                // ReadTextureData already returned straight RGBA — the
                // BlendOver above produced straight too — so no extra
                // unpremul needed here.
                uint8_t srcR, srcG, srcB;
                if (baa > 0) { srcR = bra; srcG = bga; srcB = bba; }
                else         { srcR = br;  srcG = bg;  srcB = bb;  }
                // Output is STRAIGHT (matches the rest of the renderer's
                // contract). The mask alpha becomes the output alpha;
                // RGB stays the straight color.
                outR = srcR; outG = srcG; outB = srcB;
                outA = maskA;
            }

            outRGBA[idx + 0] = outR;
            outRGBA[idx + 1] = outG;
            outRGBA[idx + 2] = outB;
            outRGBA[idx + 3] = outA;
        }
    }

    ID2D1Bitmap1* out = AllocBitmap(_d2dContext.Get(), w, h);
    if (!out) return nullptr;
    if (!UploadRGBA(out, outRGBA.data(), w, h)) { out->Release(); return nullptr; }
    return out;
}

// In-place region blend: `dest = blend(base, top)` over the given
// rectangle. Used by Canvas::CommitStroke to composite the stroke layer
// onto the canvas layer at commit time. Without this, every paint
// stroke commit leaves the destination untouched.
void D2DRenderer::BlendTexturesRegion(void* destTexture, void* baseTexture, void* topTexture,
                                       int blendMode, float opacity,
                                       int regionX, int regionY, int regionW, int regionH) {
    if (!destTexture || !baseTexture || !topTexture) return;
    auto* dst = static_cast<ID2D1Bitmap1*>(destTexture);
    auto* base = static_cast<ID2D1Bitmap1*>(baseTexture);
    auto* top  = static_cast<ID2D1Bitmap1*>(topTexture);
    D2D1_SIZE_U dstSize = dst->GetPixelSize();
    const int dw = static_cast<int>(dstSize.width);
    const int dh = static_cast<int>(dstSize.height);
    if (dw <= 0 || dh <= 0) return;

    // Compute path requires dst/base/top to all be RGBA8 from
    // AllocComputeBitmap (dst needs UAV, base/top need SRV). Falls back
    // to the per-pixel CPU loop below otherwise.
    // D3D11 can't bind one texture as UAV and SRV in a dispatch, and
    // Canvas::CompositeTextureId passes base == dest: an aliased input binds
    // nothing and the kernel reads RWDst.
    const bool baseAlias = base == dst, topAlias = top == dst;
    const BlendTexturesParams params{ .blendMode = blendMode, .opacity = std::max(0.0f, std::min(1.0f, opacity)),
                                      .width = uint32_t(dw), .height = uint32_t(dh),
                                      .originX = regionX, .originY = regionY,
                                      .regionW = uint32_t(regionW), .regionH = uint32_t(regionH),
                                      .baseIsDest = baseAlias ? 1u : 0u, .topIsDest = topAlias ? 1u : 0u };
    if (RunCompute({ .hlsl = std::string(kUNORMRoundHLSL) + kBlendHelpersHLSL + kBlendTexturesHLSL,
                     .entry = "csBlendTexturesRegion", .out = { dst },
                     .in = { baseAlias ? nullptr : base, topAlias ? nullptr : top } },
                   params, regionW, regionH)) {
        return;
    }

    // Read base + top into CPU buffers sized to dst.
    std::vector<uint8_t> baseRGBA(static_cast<size_t>(dw) * dh * 4);
    std::vector<uint8_t> topRGBA(static_cast<size_t>(dw) * dh * 4);
    if (!ReadTextureData(baseTexture, dw, dh, baseRGBA.data())) return;
    if (!ReadTextureData(topTexture,  dw, dh, topRGBA.data()))  return;

    // Start the output buffer from `base`, then blend `top` over inside
    // the region. Mac's compute shader skips pixels outside the region
    // (preserves the destination's current contents); we do the same by
    // copying the dest itself for the un-touched part.
    std::vector<uint8_t> dstRGBA(static_cast<size_t>(dw) * dh * 4);
    if (!ReadTextureData(destTexture, dw, dh, dstRGBA.data())) {
        dstRGBA = baseRGBA;  // Fallback: start from base if dest read fails.
    }
    // Copy `base` into `dst` inside the region.
    const int x0 = std::max(0, regionX);
    const int y0 = std::max(0, regionY);
    const int x1 = std::min(dw, regionX + regionW);
    const int y1 = std::min(dh, regionY + regionH);
    const float op = std::max(0.0f, std::min(1.0f, opacity));

    for (int y = y0; y < y1; ++y) {
        for (int x = x0; x < x1; ++x) {
            const int idx = (y * dw + x) * 4;
            uint8_t br = baseRGBA[idx + 0], bg = baseRGBA[idx + 1], bb = baseRGBA[idx + 2], ba = baseRGBA[idx + 3];
            uint8_t tr = topRGBA[idx + 0],  tg = topRGBA[idx + 1],  tb = topRGBA[idx + 2],  ta = topRGBA[idx + 3];
            uint8_t scaledA = static_cast<uint8_t>(ta * op + 0.5f);
            (void)blendMode;  // CPU path only does "normal" (matches BlendTextures CPU fallback).
            BlendOver(br, bg, bb, ba, tr, tg, tb, scaledA);
            dstRGBA[idx + 0] = br;
            dstRGBA[idx + 1] = bg;
            dstRGBA[idx + 2] = bb;
            dstRGBA[idx + 3] = ba;
        }
    }

    // Upload back to dst.
    UploadRGBA(dst, dstRGBA.data(), dw, dh);
}

// Copy a rectangular region of src into dst. Used by lasso pixel
// translation, paint stroke "live preview" composite, and any other
// rectangular-blit path.
void D2DRenderer::BlitTexture(void* destTexture, void* srcTexture,
                                int dstX, int dstY, int srcX, int srcY,
                                int w, int h,
                                int blendMode, float opacity) {
    if (!destTexture || !srcTexture || w <= 0 || h <= 0) return;
    auto* dst = static_cast<ID2D1Bitmap1*>(destTexture);
    auto* src = static_cast<ID2D1Bitmap1*>(srcTexture);
    D2D1_SIZE_U dstSize = dst->GetPixelSize();
    D2D1_SIZE_U srcSize = src->GetPixelSize();
    const int dw = static_cast<int>(dstSize.width);
    const int dh = static_cast<int>(dstSize.height);
    const int sw = static_cast<int>(srcSize.width);
    const int sh = static_cast<int>(srcSize.height);

    // Clamp src + dst rects to their respective bounds before dispatching —
    // the kernel assumes every gid lands in-bounds (matches Mac).
    const ClampedBlitRect r = ClampBlitRect(dstX, dstY, srcX, srcY, w, h,
                                              dw, dh, sw, sh);
    if (r.empty()) return;

    // Compute path: dest != src (a UAV and an SRV of one texture can't bind together).
    const BlitTextureParams params{ .blendMode = blendMode, .opacity = std::max(0.0f, std::min(1.0f, opacity)),
                                    .dstX = r.dstX, .dstY = r.dstY, .srcX = r.srcX, .srcY = r.srcY,
                                    .rectW = uint32_t(r.w), .rectH = uint32_t(r.h) };
    if (dst != src &&
        RunCompute({ .hlsl = std::string(kUNORMRoundHLSL) + kBlendHelpersHLSL + kBlitTextureHLSL, .entry = "csBlitTexture",
                     .out = { dst }, .in = { src, nullptr } },
                   params, r.w, r.h)) {
        return;
    }

    // CPU fallback: blendMode 0 (normal) and 6 (erase). The compute
    // kernel rejects dest == src, so an in-place erase lands here. Other
    // blend modes need the compute path.
    std::vector<uint8_t> dstRGBA(static_cast<size_t>(dw) * dh * 4);
    std::vector<uint8_t> srcRGBA(static_cast<size_t>(sw) * sh * 4);
    ReadTextureData(destTexture, dw, dh, dstRGBA.data());
    ReadTextureData(srcTexture, sw, sh, srcRGBA.data());

    const float op = std::max(0.0f, std::min(1.0f, opacity));
    for (int y = 0; y < r.h; ++y) {
        for (int x = 0; x < r.w; ++x) {
            const int dxp = r.dstX + x;
            const int dyp = r.dstY + y;
            const int sxp = r.srcX + x;
            const int syp = r.srcY + y;
            const int didx = (dyp * dw + dxp) * 4;
            const int sidx = (syp * sw + sxp) * 4;
            uint8_t dr = dstRGBA[didx + 0], dg = dstRGBA[didx + 1], db = dstRGBA[didx + 2], da = dstRGBA[didx + 3];
            const uint8_t sr = srcRGBA[sidx + 0], sg = srcRGBA[sidx + 1], sb = srcRGBA[sidx + 2];
            const uint8_t sa = static_cast<uint8_t>(srcRGBA[sidx + 3] * op + 0.5f);
            if (blendMode == 6) {
                BlendErase(dr, dg, db, da, sa);
            } else {
                BlendOver(dr, dg, db, da, sr, sg, sb, sa);
            }
            dstRGBA[didx + 0] = dr;
            dstRGBA[didx + 1] = dg;
            dstRGBA[didx + 2] = db;
            dstRGBA[didx + 3] = da;
        }
    }

    UploadRGBA(dst, dstRGBA.data(), dw, dh);
}

void D2DRenderer::BlitTextureMasked(void* destTexture, void* srcTexture, void* maskTexture,
                                      int dstX, int dstY, int srcX, int srcY,
                                      int w, int h,
                                      int blendMode, float opacity) {
    if (!destTexture || !srcTexture || !maskTexture || w <= 0 || h <= 0) return;
    auto* dst  = static_cast<ID2D1Bitmap1*>(destTexture);
    auto* src  = static_cast<ID2D1Bitmap1*>(srcTexture);
    auto* mask = static_cast<ID2D1Bitmap1*>(maskTexture);
    D2D1_SIZE_U dstSize = dst->GetPixelSize();
    D2D1_SIZE_U srcSize = src->GetPixelSize();
    D2D1_SIZE_U maskSize = mask->GetPixelSize();
    const int dw = static_cast<int>(dstSize.width);
    const int dh = static_cast<int>(dstSize.height);
    const int sw = static_cast<int>(srcSize.width);
    const int sh = static_cast<int>(srcSize.height);
    const int mw = static_cast<int>(maskSize.width);
    const int mh = static_cast<int>(maskSize.height);

    // Clamp using src bounds (mask is sampled at src coords; mask & src
    // share the same coordinate space per the Mac contract).
    const ClampedBlitRect r = ClampBlitRect(dstX, dstY, srcX, srcY, w, h,
                                              dw, dh, sw, sh);
    if (r.empty()) return;

    const BlitTextureParams params{ .blendMode = blendMode, .opacity = std::max(0.0f, std::min(1.0f, opacity)),
                                    .dstX = r.dstX, .dstY = r.dstY, .srcX = r.srcX, .srcY = r.srcY,
                                    .rectW = uint32_t(r.w), .rectH = uint32_t(r.h) };
    if (dst != src && dst != mask &&
        RunCompute({ .hlsl = std::string(kUNORMRoundHLSL) + kBlendHelpersHLSL + kBlitTextureHLSL, .entry = "csBlitTextureMasked",
                     .out = { dst }, .in = { src, mask } },
                   params, r.w, r.h)) {
        return;
    }

    // CPU fallback: mask the src alpha by mask.a sampled at the SAME src
    // coords, then normal-blend (only blendMode==0 is correct on CPU; the
    // compute path covers the rest).
    std::vector<uint8_t> dstRGBA(static_cast<size_t>(dw) * dh * 4);
    std::vector<uint8_t> srcRGBA(static_cast<size_t>(sw) * sh * 4);
    std::vector<uint8_t> maskRGBA(static_cast<size_t>(mw) * mh * 4);
    ReadTextureData(destTexture, dw, dh, dstRGBA.data());
    ReadTextureData(srcTexture,  sw, sh, srcRGBA.data());
    ReadTextureData(maskTexture, mw, mh, maskRGBA.data());

    const float op = std::max(0.0f, std::min(1.0f, opacity));
    for (int y = 0; y < r.h; ++y) {
        for (int x = 0; x < r.w; ++x) {
            const int dxp = r.dstX + x;
            const int dyp = r.dstY + y;
            const int sxp = r.srcX + x;
            const int syp = r.srcY + y;
            const int didx = (dyp * dw + dxp) * 4;
            const int sidx = (syp * sw + sxp) * 4;
            // Mask sampled at the src pixel position. If mask is smaller
            // than src in either axis, OOB samples are treated as 0 (matches
            // MSL `texture.read` semantics).
            uint8_t maskA = 0;
            if (sxp >= 0 && sxp < mw && syp >= 0 && syp < mh) {
                maskA = maskRGBA[(syp * mw + sxp) * 4 + 3];
            }
            uint8_t dr = dstRGBA[didx + 0], dg = dstRGBA[didx + 1], db = dstRGBA[didx + 2], da = dstRGBA[didx + 3];
            const uint8_t sr = srcRGBA[sidx + 0], sg = srcRGBA[sidx + 1], sb = srcRGBA[sidx + 2];
            const int sa_scaled = static_cast<int>(srcRGBA[sidx + 3] * op * (maskA / 255.0f) + 0.5f);
            const uint8_t sa = static_cast<uint8_t>(sa_scaled < 0 ? 0 : sa_scaled > 255 ? 255 : sa_scaled);
            (void)blendMode;
            BlendOver(dr, dg, db, da, sr, sg, sb, sa);
            dstRGBA[didx + 0] = dr;
            dstRGBA[didx + 1] = dg;
            dstRGBA[didx + 2] = db;
            dstRGBA[didx + 3] = da;
        }
    }

    UploadRGBA(dst, dstRGBA.data(), dw, dh);
}

bool D2DRenderer::BlitTextureAffineClipped(void* destTexture, void* srcTexture, void* clipTexture,
                                           int dstX, int dstY, int dstW, int dstH,
                                           float scaleX, float scaleY, float rotation,
                                           int blendMode, float opacity) {
    // No CPU twin: on false the caller stages and masks instead.
    if (!clipTexture) return false;
    return TryComputeBlitTextureAffine(static_cast<ID2D1Bitmap1*>(destTexture), static_cast<ID2D1Bitmap1*>(srcTexture),
                                       static_cast<ID2D1Bitmap1*>(clipTexture), dstX, dstY, dstW, dstH,
                                       scaleX, scaleY, rotation, blendMode, opacity);
}

void D2DRenderer::BlitTextureAffine(void* destTexture, void* srcTexture,
                                      int dstX, int dstY, int dstW, int dstH,
                                      float scaleX, float scaleY, float rotation,
                                      int blendMode, float opacity) {
    // Nearest-neighbor affine blit. Pivots around the dst-rect centre,
    // applies inverse rotation + inverse scale to map dst → src
    // (matches the MSL `blitTextureAffine` kernel's forward transform:
    // scale around src centre, then rotate around dst centre).
    if (!destTexture || !srcTexture || dstW <= 0 || dstH <= 0) return;
    auto* dst = static_cast<ID2D1Bitmap1*>(destTexture);
    auto* src = static_cast<ID2D1Bitmap1*>(srcTexture);

    // GPU path: dispatch only over the dst rect, sampling src with bilinear +
    // 4x SSAA, reading/writing dest in place — no full-texture readback. Falls
    // back to the CPU nearest-neighbor blit below when the bitmaps aren't
    // compute-capable (e.g. a WIC-loaded BGRA src without BIND_SHADER_RESOURCE).
    if (TryComputeBlitTextureAffine(dst, src, nullptr, dstX, dstY, dstW, dstH,
                                    scaleX, scaleY, rotation, blendMode, opacity)) {
        return;
    }

    D2D1_SIZE_U dstSize = dst->GetPixelSize();
    D2D1_SIZE_U srcSize = src->GetPixelSize();
    const int dw = static_cast<int>(dstSize.width);
    const int dh = static_cast<int>(dstSize.height);
    const int sw = static_cast<int>(srcSize.width);
    const int sh = static_cast<int>(srcSize.height);

    std::vector<uint8_t> dstRGBA(static_cast<size_t>(dw) * dh * 4);
    std::vector<uint8_t> srcRGBA(static_cast<size_t>(sw) * sh * 4);
    ReadTextureData(destTexture, dw, dh, dstRGBA.data());
    ReadTextureData(srcTexture, sw, sh, srcRGBA.data());

    const float op = std::max(0.0f, std::min(1.0f, opacity));
    const float sx = (scaleX != 0.0f) ? scaleX : 1.0f;
    const float sy = (scaleY != 0.0f) ? scaleY : 1.0f;
    const float cosR = std::cos(-rotation);
    const float sinR = std::sin(-rotation);
    const float dstCentreX = dstX + dstW * 0.5f;
    const float dstCentreY = dstY + dstH * 0.5f;
    const float srcCentreX = sw * 0.5f;
    const float srcCentreY = sh * 0.5f;

    for (int y = 0; y < dstH; ++y) {
        for (int x = 0; x < dstW; ++x) {
            const int dxp = dstX + x;
            const int dyp = dstY + y;
            if (dxp < 0 || dxp >= dw || dyp < 0 || dyp >= dh) continue;
            // Sample at pixel centre (+0.5) so the inverse maps each dst
            // pixel to a stable src coord across rotations.
            const float dxLocal = (dxp + 0.5f) - dstCentreX;
            const float dyLocal = (dyp + 0.5f) - dstCentreY;
            const float unrotX = dxLocal * cosR - dyLocal * sinR;
            const float unrotY = dxLocal * sinR + dyLocal * cosR;
            const float srcLocalX = unrotX / sx;
            const float srcLocalY = unrotY / sy;
            const float srcXf = srcLocalX + srcCentreX;
            const float srcYf = srcLocalY + srcCentreY;
            const int sxp = static_cast<int>(std::floor(srcXf));
            const int syp = static_cast<int>(std::floor(srcYf));
            if (sxp < 0 || sxp >= sw || syp < 0 || syp >= sh) continue;
            const int didx = (dyp * dw + dxp) * 4;
            const int sidx = (syp * sw + sxp) * 4;
            uint8_t dr = dstRGBA[didx + 0], dg = dstRGBA[didx + 1], db = dstRGBA[didx + 2], da = dstRGBA[didx + 3];
            const uint8_t sr = srcRGBA[sidx + 0], sg = srcRGBA[sidx + 1], sb = srcRGBA[sidx + 2];
            const uint8_t sa = static_cast<uint8_t>(srcRGBA[sidx + 3] * op + 0.5f);
            if (blendMode == 6) {
                BlendErase(dr, dg, db, da, sa);
            } else {
                BlendOver(dr, dg, db, da, sr, sg, sb, sa);
            }
            dstRGBA[didx + 0] = dr;
            dstRGBA[didx + 1] = dg;
            dstRGBA[didx + 2] = db;
            dstRGBA[didx + 3] = da;
        }
    }

    UploadRGBA(dst, dstRGBA.data(), dw, dh);
}

// =========================================================================
// DrawCanvas2D — native replay of a recorded Canvas2D display list (#348).
//
// Replaces the per-primitive GPU lowering in js/src/canvas2d/context.ts with a
// single Direct2D pass into the target bitmap: SetTarget / BeginDraw / decode
// the [opcode, ...args] stream -> D2D primitives / EndDraw. No intermediate
// textures, no readback. fillRect -> FillRectangle, drawImage -> DrawBitmap
// (transform-sampled, no resize), transforms -> SetTransform.
//
// Opcode coverage: state stack (with clip layers), transforms, fill + stroke
// colour AND gradients (linear / radial brushes; conic falls back to its first
// stop), line width/cap/join/miter, global alpha, blend mode, fillRect /
// clearRect, drawImage, paths (fill / stroke via ID2D1PathGeometry, the recorder
// flattens curves to line segments), clip (PushLayer geometric mask), and text
// (fillText/strokeText via DirectWrite; font shorthand parsed, y is the
// baseline). Rich blend modes are NOT here: the recorder flags those and
// the host re-runs the recipe through the per-primitive lowering.
// =========================================================================
namespace {

// Mirror of js/src/canvas2d/commandList.ts `Op` — FROZEN wire values. Keep in
// sync; append-only.
enum Canvas2DOpCode {
    C2D_SAVE = 0, C2D_RESTORE = 1, C2D_SET_TRANSFORM = 2, C2D_TRANSFORM = 3,
    C2D_SET_FILL_COLOR = 4, C2D_SET_STROKE_COLOR = 5, C2D_SET_GLOBAL_ALPHA = 6,
    C2D_SET_BLEND_MODE = 7, C2D_SET_LINE_WIDTH = 8, C2D_SET_LINE_CAP = 9,
    C2D_SET_LINE_JOIN = 10, C2D_SET_MITER_LIMIT = 11, C2D_SET_LINE_DASH = 12,
    C2D_SET_LINE_DASH_OFFSET = 13, C2D_FILL_RECT = 14, C2D_CLEAR_RECT = 15,
    C2D_STROKE_RECT = 16, C2D_BEGIN_PATH = 17, C2D_CLOSE_PATH = 18, C2D_MOVE_TO = 19,
    C2D_LINE_TO = 20, C2D_RECT = 21, C2D_ARC = 22, C2D_ARC_TO = 23, C2D_QUAD_TO = 24,
    C2D_CUBIC_TO = 25, C2D_ELLIPSE = 26, C2D_FILL = 27, C2D_STROKE = 28, C2D_CLIP = 29,
    C2D_DRAW_IMAGE = 30, C2D_SET_FILL_GRADIENT = 31, C2D_SET_STROKE_GRADIENT = 32,
    C2D_SET_FONT = 33, C2D_FILL_TEXT = 34, C2D_STROKE_TEXT = 35,
};

// Numeric arity per opcode (mirrors OP_ARITY). -1 == unknown (stop decoding);
// SET_LINE_DASH (variable) is handled by the caller off args[0].
int Canvas2DFixedArity(int op) {
    switch (op) {
        case C2D_SAVE: case C2D_RESTORE: case C2D_BEGIN_PATH:
        case C2D_CLOSE_PATH: case C2D_STROKE: return 0;
        case C2D_SET_GLOBAL_ALPHA: case C2D_SET_BLEND_MODE: case C2D_SET_LINE_WIDTH:
        case C2D_SET_LINE_CAP: case C2D_SET_LINE_JOIN: case C2D_SET_MITER_LIMIT:
        case C2D_SET_LINE_DASH_OFFSET: case C2D_FILL: case C2D_CLIP: return 1;
        case C2D_MOVE_TO: case C2D_LINE_TO: return 2;
        case C2D_SET_FILL_COLOR: case C2D_SET_STROKE_COLOR:
        case C2D_FILL_RECT: case C2D_CLEAR_RECT: case C2D_STROKE_RECT:
        case C2D_RECT: case C2D_QUAD_TO: return 4;
        case C2D_ARC_TO: return 5;
        case C2D_SET_TRANSFORM: case C2D_TRANSFORM: case C2D_ARC: case C2D_CUBIC_TO: return 6;
        case C2D_ELLIPSE: return 8;
        case C2D_DRAW_IMAGE: return 9;
        case C2D_SET_LINE_DASH: return -2;  // variable: 1 + args[0]
        case C2D_SET_FILL_GRADIENT: case C2D_SET_STROKE_GRADIENT: return -3;  // 8 + 5*args[7]
        case C2D_SET_FONT: return -4;  // 1 + args[0] (UTF-16 chars)
        case C2D_FILL_TEXT: case C2D_STROKE_TEXT: return -5;  // 4 + args[0]
        default: return -1;
    }
}

// Canvas globalCompositeOperation -> D2D primitive blend. Only the blends D2D
// exposes natively map here; the rich separable/W3C modes need effects and are
// deferred (fall back to source-over).
D2D1_PRIMITIVE_BLEND BlendModeToPrimitive(int blend) {
    switch (blend) {
        case 4:  return D2D1_PRIMITIVE_BLEND_ADD;  // "lighter" / add
        default: return D2D1_PRIMITIVE_BLEND_SOURCE_OVER;
    }
}

// One path figure: a polyline (the recorder flattens curves to line segments,
// so the backend never does arc/bezier math) plus a closed flag.
struct C2DFigure {
    std::vector<D2D1_POINT_2F> pts;
    bool closed = false;
};

// Build an ID2D1PathGeometry from line-only figures. `forceClosed` closes every
// figure (fill / clip semantics); `fillMode` selects winding vs even-odd.
ComPtr<ID2D1PathGeometry> BuildCanvas2DGeometry(ID2D1Factory1* factory,
                                                 const std::vector<C2DFigure>& figs,
                                                 bool forceClosed, D2D1_FILL_MODE fillMode) {
    if (!factory) return nullptr;
    ComPtr<ID2D1PathGeometry> geo;
    if (FAILED(factory->CreatePathGeometry(geo.GetAddressOf())) || !geo) return nullptr;
    ComPtr<ID2D1GeometrySink> sink;
    if (FAILED(geo->Open(sink.GetAddressOf())) || !sink) return nullptr;
    sink->SetFillMode(fillMode);
    bool any = false;
    for (const auto& fig : figs) {
        if (fig.pts.size() < 2) continue;
        any = true;
        sink->BeginFigure(fig.pts[0], D2D1_FIGURE_BEGIN_FILLED);
        for (size_t k = 1; k < fig.pts.size(); ++k) sink->AddLine(fig.pts[k]);
        sink->EndFigure((fig.closed || forceClosed) ? D2D1_FIGURE_END_CLOSED : D2D1_FIGURE_END_OPEN);
    }
    if (FAILED(sink->Close()) || !any) return nullptr;
    return geo;
}

D2D1_CAP_STYLE Canvas2DCap(int c) {
    return c == 1 ? D2D1_CAP_STYLE_ROUND : c == 2 ? D2D1_CAP_STYLE_SQUARE : D2D1_CAP_STYLE_FLAT;
}
D2D1_LINE_JOIN Canvas2DJoin(int j) {
    return j == 1 ? D2D1_LINE_JOIN_ROUND : j == 2 ? D2D1_LINE_JOIN_BEVEL : D2D1_LINE_JOIN_MITER;
}

// Build a D2D brush from an inline SET_*_GRADIENT record (`a` points at the
// `kind` field; `avail` is the args remaining). linear (kind 0) + radial
// (kind 1) are native; conic (kind 2) falls back to its first stop as a solid
// (needs ID2D1DeviceContext2 / D2D 1.3). Brush points are in user space — the
// caller's SetTransform maps them to device, aligning the gradient with the
// geometry. Returns null on malformed input (caller keeps the prior brush).
ComPtr<ID2D1Brush> BuildCanvas2DGradient(ID2D1DeviceContext* ctx, const double* a, size_t avail) {
    if (!ctx || avail < 8) return nullptr;
    const int kind = static_cast<int>(a[0]);
    const int stopCount = static_cast<int>(a[7]);
    if (stopCount < 1) return nullptr;

    std::vector<D2D1_GRADIENT_STOP> stops;
    stops.reserve(static_cast<size_t>(stopCount < 2 ? 2 : stopCount));
    for (int s = 0; s < stopCount; ++s) {
        const size_t base = 8 + static_cast<size_t>(s) * 5;
        if (base + 5 > avail) break;
        const double* sp = a + base;
        stops.push_back({ static_cast<float>(sp[0]),
                          D2D1::ColorF(static_cast<float>(sp[1]), static_cast<float>(sp[2]),
                                       static_cast<float>(sp[3]), static_cast<float>(sp[4])) });
    }
    if (stops.empty()) return nullptr;
    if (stops.size() < 2) stops.push_back(stops[0]);  // D2D requires >= 2 stops

    ComPtr<ID2D1GradientStopCollection> coll;
    if (FAILED(ctx->CreateGradientStopCollection(stops.data(), static_cast<UINT32>(stops.size()),
                                                  coll.GetAddressOf())) || !coll) {
        return nullptr;
    }

    if (kind == 1) {  // radial: center (x1,y1), origin offset (x0-x1,y0-y1), radius r1
        const float x0 = static_cast<float>(a[1]), y0 = static_cast<float>(a[2]);
        const float x1 = static_cast<float>(a[4]), y1 = static_cast<float>(a[5]);
        const float r1 = static_cast<float>(a[6]);
        ComPtr<ID2D1RadialGradientBrush> b;
        ctx->CreateRadialGradientBrush(
            D2D1::RadialGradientBrushProperties(D2D1::Point2F(x1, y1),
                                                D2D1::Point2F(x0 - x1, y0 - y1), r1, r1),
            coll.Get(), b.GetAddressOf());
        return b;
    }
    if (kind == 2) {  // conic — fallback to a solid first-stop brush
        ComPtr<ID2D1SolidColorBrush> b;
        ctx->CreateSolidColorBrush(stops[0].color, b.GetAddressOf());
        return b;
    }
    // linear: endpoints (x0,y0)-(x1,y1)
    const float x0 = static_cast<float>(a[1]), y0 = static_cast<float>(a[2]);
    const float x1 = static_cast<float>(a[3]), y1 = static_cast<float>(a[4]);
    ComPtr<ID2D1LinearGradientBrush> b;
    ctx->CreateLinearGradientBrush(
        D2D1::LinearGradientBrushProperties(D2D1::Point2F(x0, y0), D2D1::Point2F(x1, y1)),
        coll.Get(), b.GetAddressOf());
    return b;
}

// Decode `count` UTF-16 code units (one per double) into a wstring.
std::wstring DecodeCanvas2DString(const double* chars, int count) {
    std::wstring s;
    if (count <= 0) return s;
    s.reserve(static_cast<size_t>(count));
    for (int k = 0; k < count; ++k) {
        s.push_back(static_cast<wchar_t>(static_cast<unsigned>(chars[k]) & 0xFFFFu));
    }
    return s;
}

// Parsed Canvas2D font shorthand ("[italic] [bold] <size>px <family>").
struct Canvas2DFont {
    float size = 10.0f;
    std::wstring family = L"Segoe UI";
    DWRITE_FONT_WEIGHT weight = DWRITE_FONT_WEIGHT_NORMAL;
    DWRITE_FONT_STYLE style = DWRITE_FONT_STYLE_NORMAL;
};

Canvas2DFont ParseCanvas2DFont(const std::wstring& font) {
    Canvas2DFont f;
    const size_t px = font.find(L"px");
    if (px != std::wstring::npos) {
        size_t start = px;
        while (start > 0) {
            const wchar_t c = font[start - 1];
            if ((c >= L'0' && c <= L'9') || c == L'.') start--; else break;
        }
        if (start < px) {
            try { f.size = std::stof(font.substr(start, px - start)); } catch (...) {}
        }
    }
    if (font.find(L"bold") != std::wstring::npos) f.weight = DWRITE_FONT_WEIGHT_BOLD;
    if (font.find(L"italic") != std::wstring::npos) f.style = DWRITE_FONT_STYLE_ITALIC;
    if (px != std::wstring::npos) {
        size_t fam = font.find_first_not_of(L' ', px + 2);
        if (fam != std::wstring::npos) {
            std::wstring family = font.substr(fam);
            const size_t comma = family.find(L',');
            if (comma != std::wstring::npos) family = family.substr(0, comma);
            while (!family.empty() && (family.back() == L' ' || family.back() == L'"' || family.back() == L'\'')) family.pop_back();
            while (!family.empty() && (family.front() == L' ' || family.front() == L'"' || family.front() == L'\'')) family.erase(family.begin());
            if (family == L"sans-serif") family = L"Segoe UI";
            else if (family == L"serif") family = L"Times New Roman";
            else if (family == L"monospace") family = L"Consolas";
            if (!family.empty()) f.family = family;
        }
    }
    if (f.size <= 0.0f) f.size = 10.0f;
    return f;
}

// How far below a layout's top its first baseline sits. Read from the layout:
// it covers the font DirectWrite picked, fallback runs included.
bool FirstBaseline(IDWriteTextLayout* layout, float& baseline) {
    UINT32 count = 0;
    layout->GetLineMetrics(nullptr, 0, &count);
    if (count == 0) return false;
    std::vector<DWRITE_LINE_METRICS> lines(count);
    if (FAILED(layout->GetLineMetrics(lines.data(), count, &count))) return false;
    baseline = lines[0].baseline;
    return true;
}

}  // namespace

void D2DRenderer::DrawCanvas2D(void* targetTexture, int /*width*/, int /*height*/,
                                float pixelRatio,
                                const double* ops, size_t opCount,
                                void* const* srcTextures, size_t srcCount) {
    if (!targetTexture || !_d2dContext || !ops || opCount == 0) return;
    auto* target = static_cast<ID2D1Bitmap1*>(targetTexture);

    ComPtr<ID2D1SolidColorBrush> brush;
    if (FAILED(_d2dContext->CreateSolidColorBrush(D2D1::ColorF(0, 0, 0, 1), brush.GetAddressOf()))) {
        return;
    }

    // CPU-mirrored canvas state — D2D has no transform/colour/clip stack of its
    // own. The pixelRatio scale is the base transform (recipe records in user
    // space).
    const D2D1::Matrix3x2F base = D2D1::Matrix3x2F::Scale(pixelRatio, pixelRatio);
    struct C2DState {
        D2D1::Matrix3x2F m;
        D2D1_COLOR_F fill;
        D2D1_COLOR_F stroke;
        float alpha;
        int blend;
        float lineWidth;
        int lineCap;
        int lineJoin;
        float miterLimit;
        // nullptr = solid (use `fill`/`stroke` colour); else a gradient brush
        // owned by gradientBrushes (alive for the whole call, so copying the
        // raw pointer through save/restore is safe).
        ID2D1Brush* fillBrush;
        ID2D1Brush* strokeBrush;
        Canvas2DFont font;
        int layerCount;   // active clip layers at the matching save()
    };
    C2DState cur{ base, D2D1::ColorF(0, 0, 0, 1), D2D1::ColorF(0, 0, 0, 1),
                  1.0f, 0, 1.0f, 0, 0, 10.0f, nullptr, nullptr, Canvas2DFont{}, 0 };
    std::vector<C2DState> stack;

    std::vector<C2DFigure> figures;                       // current path (polylines)
    std::vector<ComPtr<ID2D1PathGeometry>> clipGeometries;  // keep clip masks alive until PopLayer
    std::vector<ComPtr<ID2D1Brush>> gradientBrushes;        // keep gradient brushes alive
    int activeLayers = 0;

    // Resolve the active fill/stroke brush: the gradient brush if one is set,
    // else the shared solid brush coloured + opacity'd for this draw.
    auto pickFillBrush = [&]() -> ID2D1Brush* {
        if (cur.fillBrush) { cur.fillBrush->SetOpacity(cur.alpha); return cur.fillBrush; }
        brush->SetColor(cur.fill); brush->SetOpacity(cur.alpha); return brush.Get();
    };
    auto pickStrokeBrush = [&]() -> ID2D1Brush* {
        if (cur.strokeBrush) { cur.strokeBrush->SetOpacity(cur.alpha); return cur.strokeBrush; }
        brush->SetColor(cur.stroke); brush->SetOpacity(cur.alpha); return brush.Get();
    };

    ComPtr<ID2D1Image> oldTarget;
    _d2dContext->GetTarget(oldTarget.GetAddressOf());
    _d2dContext->SetTarget(target);
    const bool reEnter = !_inFrame;
    if (reEnter) _d2dContext->BeginDraw();

    size_t i = 0;
    while (i < opCount) {
        const int op = static_cast<int>(ops[i++]);
        const double* a = ops + i;
        int arity = Canvas2DFixedArity(op);
        if (arity == -1) break;                 // unknown opcode: stop (corrupt/forward-incompat)
        if (arity == -2) arity = 1 + (i < opCount ? static_cast<int>(a[0]) : 0);  // SET_LINE_DASH
        if (arity == -3) {                       // SET_*_GRADIENT: 8 + 5*stopCount
            const int sc = (i + 7 < opCount) ? static_cast<int>(a[7]) : 0;
            arity = 8 + 5 * (sc > 0 ? sc : 0);
        }
        if (arity == -4) arity = 1 + (i < opCount ? static_cast<int>(a[0]) : 0);  // SET_FONT
        if (arity == -5) arity = 4 + (i < opCount ? static_cast<int>(a[0]) : 0);  // *_TEXT
        if (i + static_cast<size_t>(arity) > opCount) break;  // truncated record
        i += static_cast<size_t>(arity);

        switch (op) {
            case C2D_SAVE: {
                C2DState s = cur;
                s.layerCount = activeLayers;
                stack.push_back(s);
                break;
            }
            case C2D_RESTORE: {
                if (!stack.empty()) {
                    const C2DState prev = stack.back();
                    stack.pop_back();
                    // Pop any clip layers pushed since the matching save().
                    while (activeLayers > prev.layerCount) {
                        _d2dContext->PopLayer();
                        activeLayers--;
                    }
                    cur = prev;
                }
                break;
            }
            case C2D_SET_TRANSFORM: {
                D2D1::Matrix3x2F u(static_cast<float>(a[0]), static_cast<float>(a[1]),
                                   static_cast<float>(a[2]), static_cast<float>(a[3]),
                                   static_cast<float>(a[4]), static_cast<float>(a[5]));
                cur.m = u * base;
                break;
            }
            case C2D_TRANSFORM: {
                D2D1::Matrix3x2F mtx(static_cast<float>(a[0]), static_cast<float>(a[1]),
                                     static_cast<float>(a[2]), static_cast<float>(a[3]),
                                     static_cast<float>(a[4]), static_cast<float>(a[5]));
                cur.m = mtx * cur.m;  // apply new matrix in current coords, innermost
                break;
            }
            case C2D_SET_FILL_COLOR:
                cur.fill = D2D1::ColorF(static_cast<float>(a[0]), static_cast<float>(a[1]),
                                        static_cast<float>(a[2]), static_cast<float>(a[3]));
                cur.fillBrush = nullptr;  // back to solid
                break;
            case C2D_SET_STROKE_COLOR:
                cur.stroke = D2D1::ColorF(static_cast<float>(a[0]), static_cast<float>(a[1]),
                                          static_cast<float>(a[2]), static_cast<float>(a[3]));
                cur.strokeBrush = nullptr;
                break;
            case C2D_SET_FILL_GRADIENT: {
                ComPtr<ID2D1Brush> g = BuildCanvas2DGradient(_d2dContext.Get(), a, static_cast<size_t>(arity));
                if (g) { gradientBrushes.push_back(g); cur.fillBrush = g.Get(); }
                break;
            }
            case C2D_SET_STROKE_GRADIENT: {
                ComPtr<ID2D1Brush> g = BuildCanvas2DGradient(_d2dContext.Get(), a, static_cast<size_t>(arity));
                if (g) { gradientBrushes.push_back(g); cur.strokeBrush = g.Get(); }
                break;
            }
            case C2D_SET_GLOBAL_ALPHA: cur.alpha = static_cast<float>(a[0]); break;
            case C2D_SET_BLEND_MODE: cur.blend = static_cast<int>(a[0]); break;
            case C2D_SET_LINE_WIDTH: cur.lineWidth = static_cast<float>(a[0]); break;
            case C2D_SET_LINE_CAP: cur.lineCap = static_cast<int>(a[0]); break;
            case C2D_SET_LINE_JOIN: cur.lineJoin = static_cast<int>(a[0]); break;
            case C2D_SET_MITER_LIMIT: cur.miterLimit = static_cast<float>(a[0]); break;
            case C2D_FILL_RECT: {
                _d2dContext->SetTransform(cur.m);
                _d2dContext->SetPrimitiveBlend(BlendModeToPrimitive(cur.blend));
                _d2dContext->FillRectangle(
                    D2D1::RectF(static_cast<float>(a[0]), static_cast<float>(a[1]),
                                static_cast<float>(a[0] + a[2]), static_cast<float>(a[1] + a[3])),
                    pickFillBrush());
                break;
            }
            case C2D_CLEAR_RECT: {
                // COPY blend writes the source straight through, including
                // alpha=0 — i.e. erases the rect to transparent.
                _d2dContext->SetTransform(cur.m);
                _d2dContext->SetPrimitiveBlend(D2D1_PRIMITIVE_BLEND_COPY);
                brush->SetColor(D2D1::ColorF(0, 0, 0, 0));
                brush->SetOpacity(1.0f);
                _d2dContext->FillRectangle(
                    D2D1::RectF(static_cast<float>(a[0]), static_cast<float>(a[1]),
                                static_cast<float>(a[0] + a[2]), static_cast<float>(a[1] + a[3])),
                    brush.Get());
                break;
            }
            case C2D_DRAW_IMAGE: {
                const int refIdx = static_cast<int>(a[0]);
                if (refIdx >= 0 && static_cast<size_t>(refIdx) < srcCount && srcTextures[refIdx]) {
                    auto* bmp = static_cast<ID2D1Bitmap1*>(srcTextures[refIdx]);
                    _d2dContext->SetTransform(cur.m);
                    _d2dContext->SetPrimitiveBlend(BlendModeToPrimitive(cur.blend));
                    const float sx = static_cast<float>(a[1]), sy = static_cast<float>(a[2]);
                    const float sw = static_cast<float>(a[3]), sh = static_cast<float>(a[4]);
                    const float dx = static_cast<float>(a[5]), dy = static_cast<float>(a[6]);
                    const float dw = static_cast<float>(a[7]), dh = static_cast<float>(a[8]);
                    // DrawBitmap samples the source under the current transform
                    // with interpolation — no resize-to-texture, no readback.
                    _d2dContext->DrawBitmap(
                        bmp,
                        D2D1::RectF(dx, dy, dx + dw, dy + dh),
                        cur.alpha,
                        D2D1_INTERPOLATION_MODE_LINEAR,
                        D2D1::RectF(sx, sy, sx + sw, sy + sh));
                }
                break;
            }
            // ---- paths (line segments; the recorder flattened the curves) ----
            case C2D_BEGIN_PATH: figures.clear(); break;
            case C2D_MOVE_TO:
                figures.push_back(C2DFigure{});
                figures.back().pts.push_back(D2D1::Point2F(static_cast<float>(a[0]), static_cast<float>(a[1])));
                break;
            case C2D_LINE_TO:
                if (figures.empty()) figures.push_back(C2DFigure{});  // implicit moveTo
                figures.back().pts.push_back(D2D1::Point2F(static_cast<float>(a[0]), static_cast<float>(a[1])));
                break;
            case C2D_CLOSE_PATH:
                if (!figures.empty()) figures.back().closed = true;
                break;
            case C2D_FILL: {
                const D2D1_FILL_MODE fm = (static_cast<int>(a[0]) == 1)
                    ? D2D1_FILL_MODE_ALTERNATE : D2D1_FILL_MODE_WINDING;
                ComPtr<ID2D1PathGeometry> geo =
                    BuildCanvas2DGeometry(_d2dFactory.Get(), figures, /*forceClosed*/true, fm);
                if (geo) {
                    _d2dContext->SetTransform(cur.m);
                    _d2dContext->SetPrimitiveBlend(BlendModeToPrimitive(cur.blend));
                    _d2dContext->FillGeometry(geo.Get(), pickFillBrush());
                }
                break;
            }
            case C2D_STROKE: {
                ComPtr<ID2D1PathGeometry> geo =
                    BuildCanvas2DGeometry(_d2dFactory.Get(), figures, /*forceClosed*/false, D2D1_FILL_MODE_WINDING);
                if (geo) {
                    ComPtr<ID2D1StrokeStyle> ss;
                    const D2D1_CAP_STYLE cap = Canvas2DCap(cur.lineCap);
                    _d2dFactory->CreateStrokeStyle(
                        D2D1::StrokeStyleProperties(cap, cap, cap, Canvas2DJoin(cur.lineJoin), cur.miterLimit),
                        nullptr, 0, ss.GetAddressOf());
                    _d2dContext->SetTransform(cur.m);
                    _d2dContext->SetPrimitiveBlend(BlendModeToPrimitive(cur.blend));
                    _d2dContext->DrawGeometry(geo.Get(), pickStrokeBrush(), cur.lineWidth, ss.Get());
                }
                break;
            }
            case C2D_CLIP: {
                const D2D1_FILL_MODE fm = (static_cast<int>(a[0]) == 1)
                    ? D2D1_FILL_MODE_ALTERNATE : D2D1_FILL_MODE_WINDING;
                ComPtr<ID2D1PathGeometry> geo =
                    BuildCanvas2DGeometry(_d2dFactory.Get(), figures, /*forceClosed*/true, fm);
                if (geo) {
                    // PushLayer with a geometric mask clips subsequent draws to
                    // the path. D2D transforms the mask by BOTH the current
                    // device transform AND maskTransform, so reset the device
                    // transform to identity here and carry the path->device
                    // mapping solely in maskTransform (cur.m) — otherwise a
                    // prior draw's SetTransform double-applies and shrinks the
                    // clip region. nullptr layer lets D2D pool the resource.
                    _d2dContext->SetTransform(D2D1::Matrix3x2F::Identity());
                    _d2dContext->PushLayer(
                        D2D1::LayerParameters1(D2D1::InfiniteRect(), geo.Get(),
                                               D2D1_ANTIALIAS_MODE_PER_PRIMITIVE, cur.m),
                        nullptr);
                    clipGeometries.push_back(geo);  // keep alive until PopLayer
                    activeLayers++;
                }
                break;
            }
            case C2D_SET_FONT: {
                const int len = static_cast<int>(a[0]);
                cur.font = ParseCanvas2DFont(DecodeCanvas2DString(a + 1, len));
                break;
            }
            case C2D_FILL_TEXT:
            case C2D_STROKE_TEXT: {
                const int len = static_cast<int>(a[0]);
                const std::wstring text = DecodeCanvas2DString(a + 1, len);
                const float x = static_cast<float>(a[1 + len]);
                const float y = static_cast<float>(a[2 + len]);
                const float maxWidth = static_cast<float>(a[3 + len]);
                if (!_canvas2dDWrite) {
                    DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED, __uuidof(IDWriteFactory),
                                        reinterpret_cast<IUnknown**>(_canvas2dDWrite.GetAddressOf()));
                }
                if (!text.empty() && _canvas2dDWrite) {
                    ComPtr<IDWriteTextFormat> fmt;
                    if (SUCCEEDED(_canvas2dDWrite->CreateTextFormat(
                            cur.font.family.c_str(), nullptr, cur.font.weight, cur.font.style,
                            DWRITE_FONT_STRETCH_NORMAL, cur.font.size, L"en-us", fmt.GetAddressOf())) && fmt) {
                        const float w = maxWidth > 0.0f ? maxWidth : 100000.0f;
                        ComPtr<IDWriteTextLayout> layout;
                        float baseline = 0.0f;
                        if (SUCCEEDED(_canvas2dDWrite->CreateTextLayout(
                                text.c_str(), static_cast<UINT32>(text.size()), fmt.Get(),
                                w, cur.font.size * 2.0f, layout.GetAddressOf())) && layout &&
                            FirstBaseline(layout.Get(), baseline)) {
                            ID2D1Brush* tb = (op == C2D_FILL_TEXT) ? pickFillBrush() : pickStrokeBrush();
                            _d2dContext->SetTransform(cur.m);
                            _d2dContext->SetPrimitiveBlend(BlendModeToPrimitive(cur.blend));
                            // y is the alphabetic baseline.
                            _d2dContext->DrawTextLayout(D2D1::Point2F(x, y - baseline), layout.Get(), tb);
                        }
                    }
                }
                break;
            }
            default:
                break;  // unhandled opcode (forward-compat) — already arity-skipped
        }
    }

    // Balance any clip layers left unpopped by unbalanced save/restore.
    while (activeLayers > 0) { _d2dContext->PopLayer(); activeLayers--; }

    _d2dContext->SetTransform(D2D1::Matrix3x2F::Identity());
    _d2dContext->SetPrimitiveBlend(D2D1_PRIMITIVE_BLEND_SOURCE_OVER);
    if (reEnter) _d2dContext->EndDraw();
    _d2dContext->SetTarget(oldTarget.Get());
}

// Render a DirectWrite text layout into a standalone RGBA8 texture (#419 Text
// node). Offscreen twin of DrawText: the same DrawTextLayout call, but into an
// AllocComputeBitmap (RGBA8 premul, compute-capable - Metal-texture parity for
// downstream GPU ops) via the established save-target / re-enter-draw / restore
// pattern (DrawCanvas2D, CreateBlankTexture). Two deliberate differences from
// the on-screen path: GRAYSCALE text AA (ClearType assumes an opaque backdrop
// and writes broken per-channel alpha over a transparent target), and a local
// brush with the RAW color (an image source must not inherit _currentOpacity).
void* D2DRenderer::RenderTextLayoutToTexture(void* textLayout, int width, int height,
                                             const Color& color, float originX, float originY) {
    if (!textLayout || width <= 0 || height <= 0 || !_d2dContext) return nullptr;
    ID2D1Bitmap1* bitmap = AllocComputeBitmap(width, height);
    if (!bitmap) return nullptr;

    ComPtr<ID2D1SolidColorBrush> brush;
    _d2dContext->CreateSolidColorBrush(D2D1::ColorF(color.r, color.g, color.b, color.a),
                                       brush.GetAddressOf());
    if (!brush) { bitmap->Release(); return nullptr; }

    // Pending mesh appends belong to the CURRENT target's z-order; flush them
    // before swapping so nothing composites into the offscreen text raster.
    FlushMeshBatch();

    ComPtr<ID2D1Image> oldTarget;
    _d2dContext->GetTarget(oldTarget.GetAddressOf());
    _d2dContext->SetTarget(bitmap);
    const bool reEnter = !_inFrame;
    if (reEnter) _d2dContext->BeginDraw();

    D2D1_MATRIX_3X2_F oldXf;
    _d2dContext->GetTransform(&oldXf);
    _d2dContext->SetTransform(D2D1::Matrix3x2F::Identity());
    const D2D1_TEXT_ANTIALIAS_MODE oldAA = _d2dContext->GetTextAntialiasMode();
    _d2dContext->SetTextAntialiasMode(D2D1_TEXT_ANTIALIAS_MODE_GRAYSCALE);

    _d2dContext->Clear(D2D1::ColorF(0, 0, 0, 0));   // transparent background
    _d2dContext->DrawTextLayout(D2D1::Point2F(originX, originY),
                                static_cast<IDWriteTextLayout*>(textLayout), brush.Get());

    _d2dContext->SetTextAntialiasMode(oldAA);
    _d2dContext->SetTransform(oldXf);
    if (reEnter) _d2dContext->EndDraw();
    _d2dContext->SetTarget(oldTarget.Get());
    return bitmap;   // +1: the caller (TextureRegistry via GPUBindings) owns it
}

// Vector path raster (Frame node image output, #619 / #625)

namespace {

// PathData -> ID2D1PathGeometry. Direct2D takes every command as written,
// arcs included (D2D1_ARC_SEGMENT carries the SVG endpoint parameterisation),
// so nothing is flattened here; Mac flattens arcs only because CoreGraphics
// has no endpoint-arc primitive. Every figure is FILLED (a fill covers each
// subpath, closed or not, exactly as CGContextFillPath does) and the fill
// rule is set on the sink before the first figure, which D2D requires.
ComPtr<ID2D1PathGeometry> BuildD2DPathFromPathData(ID2D1Factory1* factory,
                                                    const magerie::PathData& data,
                                                    D2D1_FILL_MODE fillMode) {
    using namespace magerie;
    if (!factory) return nullptr;
    ComPtr<ID2D1PathGeometry> geo;
    if (FAILED(factory->CreatePathGeometry(geo.GetAddressOf())) || !geo) return nullptr;
    ComPtr<ID2D1GeometrySink> sink;
    if (FAILED(geo->Open(sink.GetAddressOf())) || !sink) return nullptr;
    sink->SetFillMode(fillMode);

    bool open = false;
    float cx = 0.0f, cy = 0.0f;   // current point (arc degeneracy check)
    auto begin = [&](float x, float y) {
        if (open) sink->EndFigure(D2D1_FIGURE_END_OPEN);
        sink->BeginFigure(D2D1::Point2F(x, y), D2D1_FIGURE_BEGIN_FILLED);
        open = true; cx = x; cy = y;
    };
    for (const auto& cmd : data.GetCommands()) {
        std::visit([&](auto&& c) {
            using T = std::decay_t<decltype(c)>;
            if constexpr (std::is_same_v<T, MoveToCmd>) {
                begin(c.x, c.y);
            } else if constexpr (std::is_same_v<T, LineToCmd>) {
                if (!open) begin(c.x, c.y);
                else { sink->AddLine(D2D1::Point2F(c.x, c.y)); cx = c.x; cy = c.y; }
            } else if constexpr (std::is_same_v<T, QuadToCmd>) {
                if (!open) begin(c.x, c.y);
                else {
                    sink->AddQuadraticBezier(D2D1::QuadraticBezierSegment(
                        D2D1::Point2F(c.cpx, c.cpy), D2D1::Point2F(c.x, c.y)));
                    cx = c.x; cy = c.y;
                }
            } else if constexpr (std::is_same_v<T, CubicToCmd>) {
                if (!open) begin(c.x, c.y);
                else {
                    sink->AddBezier(D2D1::BezierSegment(
                        D2D1::Point2F(c.cp1x, c.cp1y), D2D1::Point2F(c.cp2x, c.cp2y),
                        D2D1::Point2F(c.x, c.y)));
                    cx = c.x; cy = c.y;
                }
            } else if constexpr (std::is_same_v<T, ArcToCmd>) {
                if (!open) begin(c.x, c.y);
                else if (c.rx <= 0.0f || c.ry <= 0.0f || (c.x == cx && c.y == cy)) {
                    // SVG: a zero radius is a straight line; a zero-length arc
                    // draws nothing. D2D rejects both, so emit the line.
                    sink->AddLine(D2D1::Point2F(c.x, c.y)); cx = c.x; cy = c.y;
                } else {
                    D2D1_ARC_SEGMENT arc;
                    arc.point = D2D1::Point2F(c.x, c.y);
                    arc.size = D2D1::SizeF(c.rx, c.ry);
                    arc.rotationAngle = c.rotation * (180.0f / 3.14159265358979f);  // D2D wants degrees
                    arc.sweepDirection = c.sweep ? D2D1_SWEEP_DIRECTION_CLOCKWISE
                                                 : D2D1_SWEEP_DIRECTION_COUNTER_CLOCKWISE;
                    arc.arcSize = c.largeArc ? D2D1_ARC_SIZE_LARGE : D2D1_ARC_SIZE_SMALL;
                    sink->AddArc(arc);
                    cx = c.x; cy = c.y;
                }
            } else if constexpr (std::is_same_v<T, CloseCmd>) {
                if (open) sink->EndFigure(D2D1_FIGURE_END_CLOSED);
                open = false;
            }
        }, cmd);
    }
    if (open) sink->EndFigure(D2D1_FIGURE_END_OPEN);
    if (FAILED(sink->Close())) return nullptr;
    return geo;
}

} // namespace

// Twin of MetalRenderer::RenderVectorPathsToTexture: same draw order, same
// fill / stroke / layer semantics, Direct2D as the rasterizer instead of
// CoreGraphics. Draws straight into a compute-capable premultiplied bitmap
// through the save-target / re-enter-draw / restore pattern
// (RenderTextLayoutToTexture), so there is no WIC bitmap, no readback and no
// swizzle between the raster and the texture the Frame node hands downstream.
void* D2DRenderer::RenderVectorPathsToTexture(const std::vector<VectorRasterPath>& paths,
                                              int width, int height, float scale) {
    if (width <= 0 || height <= 0 || !(scale > 0.0f) || !_d2dContext || !_d2dFactory) return nullptr;
    ID2D1Bitmap1* bitmap = AllocComputeBitmap(width, height);
    if (!bitmap) return nullptr;

    ComPtr<ID2D1SolidColorBrush> brush;
    _d2dContext->CreateSolidColorBrush(D2D1::ColorF(0, 0, 0, 1), brush.GetAddressOf());
    if (!brush) { bitmap->Release(); return nullptr; }

    // Pending mesh appends belong to the CURRENT target's z-order; flush them
    // before swapping so nothing composites into the offscreen raster.
    FlushMeshBatch();

    ComPtr<ID2D1Image> oldTarget;
    _d2dContext->GetTarget(oldTarget.GetAddressOf());
    _d2dContext->SetTarget(bitmap);
    const bool reEnter = !_inFrame;
    if (reEnter) _d2dContext->BeginDraw();

    D2D1_MATRIX_3X2_F oldXf;
    _d2dContext->GetTransform(&oldXf);
    const D2D1_ANTIALIAS_MODE oldAA = _d2dContext->GetAntialiasMode();
    const D2D1_PRIMITIVE_BLEND oldBlend = _d2dContext->GetPrimitiveBlend();
    _d2dContext->SetAntialiasMode(D2D1_ANTIALIAS_MODE_PER_PRIMITIVE);
    _d2dContext->SetPrimitiveBlend(D2D1_PRIMITIVE_BLEND_SOURCE_OVER);
    _d2dContext->Clear(D2D1::ColorF(0, 0, 0, 0));   // transparent background

    // Pipeline space is y-down from the top-left, which is D2D's native frame:
    // no flip, just the uniform user-unit scale as the outer transform.
    const D2D1::Matrix3x2F base = D2D1::Matrix3x2F::Scale(scale, scale);

    // Gradient paints (#639 phase A2). The ramp comes from the shared CPU
    // evaluator (renderer/GradientRamp.h), NOT from ID2D1LinearGradientBrush:
    // the board draws the same gradient through GenerateGradientTexture, and a
    // platform brush here would put the two surfaces a hair apart at every
    // stop - and Mac's raster a third place again. Rendered as a bitmap brush
    // mapped onto the path's paint box, so a gradient path is still ONE entry
    // in the batch, fills and strokes alike.
    auto gradientBrush = [&](const GradientRamp& ramp,
                             const VectorRasterPath& vp) -> ComPtr<ID2D1BitmapBrush> {
        ComPtr<ID2D1BitmapBrush> out;
        if (!ramp.IsVisible()) return out;
        float bx = vp.paintBounds[0], by = vp.paintBounds[1];
        float bw = vp.paintBounds[2], bh = vp.paintBounds[3];
        if (!(bw > 0.0f && bh > 0.0f)) {
            const Rect pb = vp.path.GetBounds();
            bx = pb.x; by = pb.y; bw = pb.width; bh = pb.height;
        }
        if (!(bw > 0.0f && bh > 0.0f)) return out;
        // Sample at the OUTPUT resolution so the ramp is as smooth as the
        // raster it lands in, capped so a pathological box cannot allocate
        // unboundedly.
        constexpr int kMaxRampSide = 2048;
        const int rw = std::max(1, std::min(kMaxRampSide, static_cast<int>(std::lround(bw * scale))));
        const int rh = std::max(1, std::min(kMaxRampSide, static_cast<int>(std::lround(bh * scale))));
        std::vector<uint8_t> px(static_cast<size_t>(rw) * static_cast<size_t>(rh) * 4u);
        EvaluateGradientRamp(ramp, rw, rh, px.data());
        // The evaluator emits PREMULTIPLIED RGBA, what this upload takes.
        ID2D1Bitmap1* bm = static_cast<ID2D1Bitmap1*>(CreateTextureFromRGBABytes(px.data(), rw, rh));
        if (!bm) return out;
        D2D1_BITMAP_BRUSH_PROPERTIES props = D2D1::BitmapBrushProperties(
            D2D1_EXTEND_MODE_CLAMP, D2D1_EXTEND_MODE_CLAMP,
            D2D1_BITMAP_INTERPOLATION_MODE_LINEAR);
        _d2dContext->CreateBitmapBrush(bm, &props, nullptr, out.GetAddressOf());
        bm->Release();
        // The brush transform is in the same space as the geometry, so this
        // maps the ramp's pixels onto the paint box in the member's own units.
        if (out) out->SetTransform(D2D1::Matrix3x2F::Scale(bw / static_cast<float>(rw), bh / static_cast<float>(rh)) *
                                   D2D1::Matrix3x2F::Translation(bx, by));
        return out;
    };

    for (const auto& p : paths) {
        if (p.path.IsEmpty()) continue;
        // A gradient paints where the flattened colour may not: a ramp whose
        // first stop is transparent still has opaque stops after it (#639 A2).
        const bool fillVisible = p.style.fill.IsVisible() || p.fillGradient.IsVisible();
        const bool strokeVisible = p.style.stroke.IsVisible()
            || (p.strokeGradient.IsVisible() && p.style.stroke.width > 0);
        if (!fillVisible && !strokeVisible) continue;
        const float opacity = std::max(0.0f, std::min(1.0f, p.style.opacity));
        if (opacity <= 0.0f) continue;

        const D2D1_FILL_MODE fm = p.style.fill.rule == FillRule::EvenOdd
            ? D2D1_FILL_MODE_ALTERNATE : D2D1_FILL_MODE_WINDING;
        ComPtr<ID2D1PathGeometry> geo = BuildD2DPathFromPathData(_d2dFactory.Get(), p.path, fm);
        if (!geo) continue;

        const float* t = p.transform;
        // Matrix3x2F composition is row-vector order: `t * base` applies the
        // member transform first, then the raster scale (CG's ConcatCTM order).
        _d2dContext->SetTransform(D2D1::Matrix3x2F(t[0], t[1], t[2], t[3], t[4], t[5]) * base);

        // A translucent member with BOTH fill and stroke must not double-blend
        // where they overlap: draw it through a layer at the member's alpha.
        // A single paint takes the cheaper direct brush opacity.
        const bool layer = opacity < 1.0f && fillVisible && strokeVisible;
        if (layer) {
            _d2dContext->PushLayer(D2D1::LayerParameters1(D2D1::InfiniteRect(), nullptr,
                                                         D2D1_ANTIALIAS_MODE_PER_PRIMITIVE,
                                                         D2D1::IdentityMatrix(), opacity, nullptr,
                                                         D2D1_LAYER_OPTIONS1_NONE),
                                   nullptr);
            brush->SetOpacity(1.0f);
        } else {
            brush->SetOpacity(opacity);
        }

        if (fillVisible) {
            const auto& f = p.style.fill;
            ComPtr<ID2D1BitmapBrush> grad = gradientBrush(p.fillGradient, p);
            if (grad) {
                grad->SetOpacity(brush->GetOpacity());
                _d2dContext->FillGeometry(geo.Get(), grad.Get());
            } else {
                brush->SetColor(D2D1::ColorF(f.color.r, f.color.g, f.color.b, f.color.a));
                _d2dContext->FillGeometry(geo.Get(), brush.Get());
            }
        }
        if (strokeVisible) {
            const auto& st = p.style.stroke;
            const D2D1_CAP_STYLE cap = st.cap == StrokeCap::Round ? D2D1_CAP_STYLE_ROUND
                                     : st.cap == StrokeCap::Square ? D2D1_CAP_STYLE_SQUARE
                                     : D2D1_CAP_STYLE_FLAT;
            const D2D1_LINE_JOIN join = st.join == StrokeJoin::Round ? D2D1_LINE_JOIN_ROUND
                                      : st.join == StrokeJoin::Bevel ? D2D1_LINE_JOIN_BEVEL
                                      : D2D1_LINE_JOIN_MITER;
            // D2D dash lengths and offset are in multiples of the stroke width;
            // the contract (and CG) take them in user units. width > 0 here
            // (IsVisible).
            std::vector<float> dashes;
            dashes.reserve(st.dashPattern.size());
            for (float d : st.dashPattern) dashes.push_back(std::max(0.0f, d) / st.width);
            ComPtr<ID2D1StrokeStyle> ss;
            _d2dFactory->CreateStrokeStyle(
                D2D1::StrokeStyleProperties(cap, cap, cap, join, st.miterLimit,
                                            dashes.empty() ? D2D1_DASH_STYLE_SOLID : D2D1_DASH_STYLE_CUSTOM,
                                            dashes.empty() ? 0.0f : st.dashOffset / st.width),
                dashes.empty() ? nullptr : dashes.data(),
                static_cast<UINT32>(dashes.size()), ss.GetAddressOf());
            ComPtr<ID2D1BitmapBrush> grad = gradientBrush(p.strokeGradient, p);
            if (grad) {
                grad->SetOpacity(brush->GetOpacity());
                _d2dContext->DrawGeometry(geo.Get(), grad.Get(), st.width, ss.Get());
            } else {
                brush->SetColor(D2D1::ColorF(st.color.r, st.color.g, st.color.b, st.color.a));
                _d2dContext->DrawGeometry(geo.Get(), brush.Get(), st.width, ss.Get());
            }
        }

        if (layer) _d2dContext->PopLayer();
    }

    _d2dContext->SetPrimitiveBlend(oldBlend);
    _d2dContext->SetAntialiasMode(oldAA);
    _d2dContext->SetTransform(oldXf);
    if (reEnter) _d2dContext->EndDraw();
    _d2dContext->SetTarget(oldTarget.Get());
    return bitmap;   // +1: the caller (TextureRegistry via GPUBindings) owns it
}

// Mirrors MetalRenderer::CreateTextureFromRGBABytes: PREMULTIPLIED RGBA bytes
// into the same kind of bitmap createBlankTexture makes (RGBA8 with SRV, UAV
// and RT), so a compute op can write it in place like any canvas texture
// (#801). The bytes go in as they are: the format is RGBA, as on Metal.
void* D2DRenderer::CreateTextureFromRGBABytes(const uint8_t* rgbaBytes, int width, int height) {
    if (!rgbaBytes || width <= 0 || height <= 0) return nullptr;
    ID2D1Bitmap1* out = AllocComputeBitmap(width, height);
    if (!out) return nullptr;
    D2D1_RECT_U rect = { 0, 0, static_cast<UINT32>(width), static_cast<UINT32>(height) };
    if (FAILED(out->CopyFromMemory(&rect, rgbaBytes, static_cast<UINT32>(width * 4)))) {
        out->Release();
        return nullptr;
    }
    return out;
}

// Helper: apply a per-pixel function from input texture → fresh output bitmap.
// `fn(r,g,b,a)` mutates the bytes in place.
//
// Callback contract:
//   Input  : (r, g, b, a) are PREMULTIPLIED stored bytes (ReadTextureData
//            returns raw bytes; the source bitmap is PREMULTIPLIED alpha).
//   Output : callback writes STRAIGHT RGBA back through the references.
//            UploadRGBA below will apply the SINGLE premultiplication on
//            the way to the output's premul bitmap. Writing premul values
//            from the callback would double-premultiply (broken for any
//            input with intermediate alpha; opaque/transparent are safe
//            because the premul transform is the identity at a in {0, 255}).
//
// Most callbacks need to unpremultiply themselves before doing color math
// (luminance, HSL math, gradient lookup, etc.) since RGB values are
// `straight × alpha` in the input bytes. Guard `a == 0` to avoid div-by-0.
template<typename Fn>
static void* ApplyPerPixel(ID2D1DeviceContext* ctx, D2DRenderer* renderer,
                            void* texture, Fn&& fn) {
    if (!texture || !ctx || !renderer) return nullptr;
    auto* src = static_cast<ID2D1Bitmap1*>(texture);
    D2D1_SIZE_U size = src->GetPixelSize();
    const int w = static_cast<int>(size.width);
    const int h = static_cast<int>(size.height);
    if (w <= 0 || h <= 0) return nullptr;

    std::vector<uint8_t> rgba(static_cast<size_t>(w) * h * 4);
    if (!renderer->ReadTextureData(texture, w, h, rgba.data())) return nullptr;

    for (int i = 0; i < w * h; ++i) {
        uint8_t r = rgba[i*4+0], g = rgba[i*4+1], b = rgba[i*4+2], a = rgba[i*4+3];
        fn(r, g, b, a);
        rgba[i*4+0] = r;
        rgba[i*4+1] = g;
        rgba[i*4+2] = b;
        rgba[i*4+3] = a;
    }
    ID2D1Bitmap1* out = AllocBitmap(ctx, w, h);
    if (!out) return nullptr;
    if (!UploadRGBA(out, rgba.data(), w, h)) { out->Release(); return nullptr; }
    return out;
}

// Per-pixel filter compute kernels (#162 native-op campaign)
//
// Direct HLSL ports of the Mac MSL kernels (applyInvert / applyThreshold /
// applyLevels / applyHSLAdjust). Each unpremultiplies stored premul bytes to
// straight RGB, runs the filter, and repacks to premultiplied - matching the
// Metal reference (the UAV UNORM store rounds the same). The public ops try
// these first and keep their audited CPU reference path as the fallback.
namespace {

constexpr const char* kApplyInvertHLSL = R"hlsl(
Texture2D<float4>    InTex  : register(t0);
RWTexture2D<float4>  OutTex : register(u0);
cbuffer Params : register(b0) {
    int   Channels;   // 0=RGB, 1=R, 2=G, 3=B
    uint  Width;
    uint  Height;
    uint  _pad0;
};
[numthreads(8, 8, 1)]
void csApplyInvert(uint3 gid : SV_DispatchThreadID) {
    if (gid.x >= Width || gid.y >= Height) return;
    float4 pixel = InTex.Load(int3(gid.xy, 0));
    float3 color = (pixel.a > 0.001) ? pixel.rgb / pixel.a : float3(0.0, 0.0, 0.0);
    if (Channels == 0)      color = 1.0 - color;
    else if (Channels == 1) color.r = 1.0 - color.r;
    else if (Channels == 2) color.g = 1.0 - color.g;
    else if (Channels == 3) color.b = 1.0 - color.b;
    OutTex[gid.xy] = float4(color * pixel.a, pixel.a);
}
)hlsl";

struct ApplyInvertParams {
    int32_t  channels;
    uint32_t width;
    uint32_t height;
    uint32_t _pad0;
};
static_assert(sizeof(ApplyInvertParams) % 16 == 0, "ApplyInvertParams 16-byte aligned");

constexpr const char* kApplyThresholdHLSL = R"hlsl(
Texture2D<float4>    InTex  : register(t0);
RWTexture2D<float4>  OutTex : register(u0);
cbuffer Params : register(b0) {
    float Threshold;
    float Smoothness;
    uint  Width;
    uint  Height;
};
[numthreads(8, 8, 1)]
void csApplyThreshold(uint3 gid : SV_DispatchThreadID) {
    if (gid.x >= Width || gid.y >= Height) return;
    float4 pixel = InTex.Load(int3(gid.xy, 0));
    float3 color = (pixel.a > 0.001) ? pixel.rgb / pixel.a : float3(0.0, 0.0, 0.0);
    float lum = 0.299 * color.r + 0.587 * color.g + 0.114 * color.b;
    float value;
    if (Smoothness > 0.0001) {
        value = smoothstep(Threshold - Smoothness, Threshold + Smoothness, lum);
    } else {
        value = lum >= Threshold ? 1.0 : 0.0;
    }
    OutTex[gid.xy] = float4(float3(value, value, value) * pixel.a, pixel.a);
}
)hlsl";

struct ApplyThresholdParams {
    float    threshold;
    float    smoothness;
    uint32_t width;
    uint32_t height;
};
static_assert(sizeof(ApplyThresholdParams) % 16 == 0, "ApplyThresholdParams 16-byte aligned");

constexpr const char* kApplyLevelsHLSL = R"hlsl(
Texture2D<float4>    InTex  : register(t0);
RWTexture2D<float4>  OutTex : register(u0);
cbuffer Params : register(b0) {
    float InputBlack;
    float InputWhite;
    float Gamma;
    float OutputBlack;
    float OutputWhite;
    uint  Width;
    uint  Height;
    uint  _pad0;
};
[numthreads(8, 8, 1)]
void csApplyLevels(uint3 gid : SV_DispatchThreadID) {
    if (gid.x >= Width || gid.y >= Height) return;
    float4 pixel = InTex.Load(int3(gid.xy, 0));
    float inRange = max(InputWhite - InputBlack, 0.001);
    float3 color = (pixel.a > 0.001) ? pixel.rgb / pixel.a : float3(0.0, 0.0, 0.0);
    color = (color - InputBlack) / inRange;
    color = clamp(color, 0.0, 1.0);
    color = pow(color, float3(1.0 / Gamma, 1.0 / Gamma, 1.0 / Gamma));
    color = color * (OutputWhite - OutputBlack) + OutputBlack;
    color = clamp(color, 0.0, 1.0);
    OutTex[gid.xy] = float4(color * pixel.a, pixel.a);
}
)hlsl";

struct ApplyLevelsParams {
    float    inputBlack;
    float    inputWhite;
    float    gamma;
    float    outputBlack;
    float    outputWhite;
    uint32_t width;
    uint32_t height;
    uint32_t _pad0;
};
static_assert(sizeof(ApplyLevelsParams) % 16 == 0, "ApplyLevelsParams 16-byte aligned");

constexpr const char* kApplyHSLAdjustHLSL = R"hlsl(
Texture2D<float4>    InTex  : register(t0);
RWTexture2D<float4>  OutTex : register(u0);
cbuffer Params : register(b0) {
    float Hue;            // degrees
    float Saturation;     // -1..1
    float Lightness;      // -1..1
    float TargetHue;      // 0..360
    float TargetRange;    // 0..180 (180 = all hues)
    float TargetFalloff;  // 0..1
    uint  Width;
    uint  Height;
};

float3 rgb2hsl(float3 c) {
    float maxC = max(max(c.r, c.g), c.b);
    float minC = min(min(c.r, c.g), c.b);
    float l = (maxC + minC) / 2.0;
    if (maxC == minC) return float3(0.0, 0.0, l);
    float d = maxC - minC;
    float s = (l > 0.5) ? d / (2.0 - maxC - minC) : d / (maxC + minC);
    float h;
    if (maxC == c.r)      h = (c.g - c.b) / d + ((c.g < c.b) ? 6.0 : 0.0);
    else if (maxC == c.g) h = (c.b - c.r) / d + 2.0;
    else                  h = (c.r - c.g) / d + 4.0;
    h /= 6.0;
    return float3(h, s, l);
}
float hue2rgb(float p, float q, float t) {
    if (t < 0.0) t += 1.0;
    if (t > 1.0) t -= 1.0;
    if (t < 1.0/6.0) return p + (q - p) * 6.0 * t;
    if (t < 1.0/2.0) return q;
    if (t < 2.0/3.0) return p + (q - p) * (2.0/3.0 - t) * 6.0;
    return p;
}
float3 hsl2rgb(float3 hsl) {
    if (hsl.y == 0.0) return float3(hsl.z, hsl.z, hsl.z);
    float q = (hsl.z < 0.5) ? hsl.z * (1.0 + hsl.y) : hsl.z + hsl.y - hsl.z * hsl.y;
    float p = 2.0 * hsl.z - q;
    return float3(hue2rgb(p, q, hsl.x + 1.0/3.0), hue2rgb(p, q, hsl.x), hue2rgb(p, q, hsl.x - 1.0/3.0));
}

[numthreads(8, 8, 1)]
void csApplyHSLAdjust(uint3 gid : SV_DispatchThreadID) {
    if (gid.x >= Width || gid.y >= Height) return;
    float4 pixel = InTex.Load(int3(gid.xy, 0));
    float3 color = (pixel.a > 0.001) ? pixel.rgb / pixel.a : float3(0.0, 0.0, 0.0);
    color = clamp(color, 0.0, 1.0);
    float3 hsl = rgb2hsl(color);

    float weight = 1.0;
    if (TargetRange < 180.0) {
        float pixelHueDeg = hsl.x * 360.0;
        float dist = abs(pixelHueDeg - TargetHue);
        if (dist > 180.0) dist = 360.0 - dist;
        if (dist <= TargetRange) {
            weight = 1.0;
        } else {
            float falloffWidth = TargetRange * TargetFalloff;
            if (falloffWidth <= 0.0 || dist >= TargetRange + falloffWidth) {
                weight = 0.0;
            } else {
                float t = (dist - TargetRange) / falloffWidth;
                weight = 0.5 * (1.0 + cos(t * 3.14159265358979));
            }
        }
    }

    float newH = hsl.x + (Hue / 360.0) * weight;
    if (newH < 0.0) newH += 1.0;
    if (newH > 1.0) newH -= 1.0;
    float newS = clamp(hsl.y + Saturation * weight, 0.0, 1.0);
    float newL = clamp(hsl.z + Lightness * weight, 0.0, 1.0);

    float3 result = hsl2rgb(float3(newH, newS, newL));
    result = clamp(result, 0.0, 1.0);
    OutTex[gid.xy] = float4(result * pixel.a, pixel.a);
}
)hlsl";

struct ApplyHSLAdjustParams {
    float    hue;
    float    saturation;
    float    lightness;
    float    targetHue;
    float    targetRange;
    float    targetFalloff;
    uint32_t width;
    uint32_t height;
};
static_assert(sizeof(ApplyHSLAdjustParams) % 16 == 0, "ApplyHSLAdjustParams 16-byte aligned");

}  // namespace

void* D2DRenderer::ApplyInvert(void* texture, int channels) {
    // IRenderer contract: channels is an enum, not a bitmask.
    //   0 = RGB, 1 = R only, 2 = G only, 3 = B only.
    // Mirrors MetalRenderer::ApplyInvert + the matching MSL kernel.
    if (!texture) return nullptr;
    {
        auto* src = static_cast<ID2D1Bitmap1*>(texture);
        D2D1_SIZE_U size = src->GetPixelSize();
        const int w = static_cast<int>(size.width);
        const int h = static_cast<int>(size.height);
        if (w <= 0 || h <= 0) return nullptr;
        // #429: allocate at the input's format so a 16F chain survives.
        ID2D1Bitmap1* outCompute = AllocComputeBitmap(
            w, h, D2D1_ALPHA_MODE_PREMULTIPLIED, ComputeFormatMatchingInput(src));
        const ApplyInvertParams params{ .channels = channels, .width = uint32_t(w), .height = uint32_t(h) };
        if (outCompute && RunCompute({ .hlsl = kApplyInvertHLSL, .entry = "csApplyInvert", .out = { outCompute }, .in = { src } },
                                     params, w, h)) {
            return outCompute;
        }
        if (outCompute) outCompute->Release();
    }

    // CPU reference fallback.
    const bool invR = (channels == 0) || (channels == 1);
    const bool invG = (channels == 0) || (channels == 2);
    const bool invB = (channels == 0) || (channels == 3);
    return ApplyPerPixel(_d2dContext.Get(), this, texture,
                          [&](uint8_t& r, uint8_t& g, uint8_t& b, uint8_t& a) {
        // Unpremultiply → invert in straight RGB → write STRAIGHT
        // (ApplyPerPixel's UploadRGBA premuls once on upload).
        if (a == 0) return;
        const float af = a / 255.0f;
        float fr = (r / 255.0f) / af;
        float fg = (g / 255.0f) / af;
        float fb = (b / 255.0f) / af;
        fr = std::max(0.0f, std::min(1.0f, fr));
        fg = std::max(0.0f, std::min(1.0f, fg));
        fb = std::max(0.0f, std::min(1.0f, fb));
        if (invR) fr = 1.0f - fr;
        if (invG) fg = 1.0f - fg;
        if (invB) fb = 1.0f - fb;
        r = static_cast<uint8_t>(fr * 255.0f + 0.5f);
        g = static_cast<uint8_t>(fg * 255.0f + 0.5f);
        b = static_cast<uint8_t>(fb * 255.0f + 0.5f);
    });
}

void* D2DRenderer::ApplyThreshold(void* texture, float threshold, float smoothness) {
    // CPU port of MetalRenderer's applyThreshold kernel (MetalRenderer.mm:2262-2291).
    // Unpremultiplies input before the luminance calc (operates in straight
    // RGB per MSL), then writes STRAIGHT RGBA so UploadRGBA's single
    // premultiplication produces the correct premul stored bytes. Smoothness
    // is honored via smoothstep on the lum→value mapping (was previously
    // dropped). For opaque inputs the two paths agree; for semi-transparent
    // inputs the prior premul-as-straight luminance calc was wrong (a 50%-
    // alpha pure-white pixel reported lum=0.5 instead of 1.0).
    if (!texture) return nullptr;
    auto* src = static_cast<ID2D1Bitmap1*>(texture);
    D2D1_SIZE_U size = src->GetPixelSize();
    const int w = static_cast<int>(size.width);
    const int h = static_cast<int>(size.height);
    if (w <= 0 || h <= 0) return nullptr;

    // Compute path (#162): try the HLSL kernel first, fall back to CPU below.
    {
        // #574: allocate at the input's format so a 16F chain survives.
        ID2D1Bitmap1* outCompute = AllocComputeBitmap(
            w, h, D2D1_ALPHA_MODE_PREMULTIPLIED, ComputeFormatMatchingInput(src));
        const ApplyThresholdParams params{ .threshold = threshold, .smoothness = smoothness,
                                           .width = uint32_t(w), .height = uint32_t(h) };
        if (outCompute && RunCompute({ .hlsl = kApplyThresholdHLSL, .entry = "csApplyThreshold", .out = { outCompute }, .in = { src } },
                                     params, w, h)) {
            return outCompute;
        }
        if (outCompute) outCompute->Release();
    }

    std::vector<uint8_t> in(static_cast<size_t>(w) * h * 4);
    if (!ReadTextureData(texture, w, h, in.data())) return nullptr;

    const float t = threshold;
    const float s = smoothness;
    const bool smooth = (s > 0.0001f);

    std::vector<uint8_t> out(in.size());
    for (int i = 0; i < w * h; ++i) {
        const uint8_t pa = in[i*4 + 3];
        if (pa == 0) {
            out[i*4+0] = out[i*4+1] = out[i*4+2] = out[i*4+3] = 0;
            continue;
        }
        const float af = pa / 255.0f;
        const float sr = (in[i*4+0] / 255.0f) / af;
        const float sg = (in[i*4+1] / 255.0f) / af;
        const float sb = (in[i*4+2] / 255.0f) / af;
        const float lum = 0.299f * sr + 0.587f * sg + 0.114f * sb;

        float value;
        if (smooth) {
            const float edge0 = t - s;
            const float edge1 = t + s;
            float nt = (lum - edge0) / (edge1 - edge0);
            nt = std::max(0.0f, std::min(1.0f, nt));
            value = nt * nt * (3.0f - 2.0f * nt);
        } else {
            value = (lum >= t) ? 1.0f : 0.0f;
        }
        const uint8_t vu = static_cast<uint8_t>(value * 255.0f + 0.5f);
        out[i*4+0] = vu;
        out[i*4+1] = vu;
        out[i*4+2] = vu;
        out[i*4+3] = pa;
    }

    ID2D1Bitmap1* bm = AllocBitmap(_d2dContext.Get(), w, h);
    if (!bm) return nullptr;
    if (!UploadRGBA(bm, out.data(), w, h)) { bm->Release(); return nullptr; }
    return bm;
}

void* D2DRenderer::ApplyLevels(void* texture, float inputBlack, float inputWhite,
                                float gamma, float outputBlack, float outputWhite) {
    // CPU port of MetalRenderer's applyLevels kernel (MetalRenderer.mm:2107-2137).
    // Unpremultiplies input before the levels curve (operates in straight RGB
    // per MSL), then writes STRAIGHT RGBA so UploadRGBA's single
    // premultiplication produces the correct premul stored bytes. For opaque
    // inputs the two paths agree; for semi-transparent inputs the prior
    // levels-on-premul-bytes calc was wrong (curve operated on
    // `straight × alpha` rather than `straight`, distorting brightness).
    if (!texture) return nullptr;
    auto* src = static_cast<ID2D1Bitmap1*>(texture);
    D2D1_SIZE_U size = src->GetPixelSize();
    const int w = static_cast<int>(size.width);
    const int h = static_cast<int>(size.height);
    if (w <= 0 || h <= 0) return nullptr;

    // Compute path (#162): try the HLSL kernel first, fall back to CPU below.
    {
        // #429: allocate at the input's format so a 16F chain survives.
        ID2D1Bitmap1* outCompute = AllocComputeBitmap(
            w, h, D2D1_ALPHA_MODE_PREMULTIPLIED, ComputeFormatMatchingInput(src));
        // A gamma at or below 0 is undefined (1 / gamma): 0.0001, as Metal (#1199).
        const ApplyLevelsParams params{ .inputBlack = inputBlack, .inputWhite = inputWhite, .gamma = std::max(gamma, 0.0001f),
                                        .outputBlack = outputBlack, .outputWhite = outputWhite,
                                        .width = uint32_t(w), .height = uint32_t(h) };
        if (outCompute && RunCompute({ .hlsl = kApplyLevelsHLSL, .entry = "csApplyLevels", .out = { outCompute }, .in = { src } },
                                     params, w, h)) {
            return outCompute;
        }
        if (outCompute) outCompute->Release();
    }

    std::vector<uint8_t> in(static_cast<size_t>(w) * h * 4);
    if (!ReadTextureData(texture, w, h, in.data())) return nullptr;

    const float inLo = inputBlack;
    const float inRange = std::max(inputWhite - inputBlack, 0.001f);
    const float outLo = outputBlack;
    const float outRange = outputWhite - outputBlack;
    const float invGamma = 1.0f / std::max(gamma, 0.0001f);   // as the kernel path (#1199)

    std::vector<uint8_t> out(in.size());
    for (int i = 0; i < w * h; ++i) {
        const uint8_t pa = in[i*4 + 3];
        if (pa == 0) {
            out[i*4+0] = out[i*4+1] = out[i*4+2] = out[i*4+3] = 0;
            continue;
        }
        const float af = pa / 255.0f;
        auto adjust = [&](uint8_t p) -> uint8_t {
            float v = (p / 255.0f) / af;
            v = (v - inLo) / inRange;
            v = std::max(0.0f, std::min(1.0f, v));
            v = std::pow(v, invGamma);
            v = v * outRange + outLo;
            v = std::max(0.0f, std::min(1.0f, v));
            const int iv = static_cast<int>(v * 255.0f + 0.5f);
            return static_cast<uint8_t>(iv < 0 ? 0 : iv > 255 ? 255 : iv);
        };
        out[i*4+0] = adjust(in[i*4+0]);
        out[i*4+1] = adjust(in[i*4+1]);
        out[i*4+2] = adjust(in[i*4+2]);
        out[i*4+3] = pa;
    }

    ID2D1Bitmap1* bm = AllocBitmap(_d2dContext.Get(), w, h);
    if (!bm) return nullptr;
    if (!UploadRGBA(bm, out.data(), w, h)) { bm->Release(); return nullptr; }
    return bm;
}

void* D2DRenderer::ApplyColorAdjust(void* texture, float brightness, float contrast,
                                     float saturation, float hue) {
    if (!texture) return nullptr;
    auto* src = static_cast<ID2D1Bitmap1*>(texture);
    D2D1_SIZE_U size = src->GetPixelSize();
    const int w = static_cast<int>(size.width);
    const int h = static_cast<int>(size.height);
    if (w <= 0 || h <= 0) return nullptr;

    // Compute path: input must be SRV-capable, output is fresh.
    // #574: allocate at the input's format so a 16F chain survives.
    ID2D1Bitmap1* outCompute = AllocComputeBitmap(
        w, h, D2D1_ALPHA_MODE_PREMULTIPLIED, ComputeFormatMatchingInput(src));
    const ApplyColorAdjustParams params{ .brightness = brightness, .contrast = contrast, .saturation = saturation,
                                         .hue = hue, .width = uint32_t(w), .height = uint32_t(h) };
    if (outCompute &&
        RunCompute({ .hlsl = kApplyColorAdjustHLSL, .entry = "csApplyColorAdjust", .out = { outCompute }, .in = { src } },
                   params, w, h)) {
        return outCompute;
    }
    if (outCompute) {
        outCompute->Release();
        outCompute = nullptr;
    }

    // CPU fallback — mirrors the MSL kernel:
    //   contract: contrast / saturation = 1 is identity (multiplicative).
    //   The previous (1.0f + contrast) / (1.0f + saturation) was wrong —
    //   it treated identity as 0, doubling everything at the intended
    //   identity values (broke the `colorAdjust identity` test).
    // Hue rotation goes through rgb2hsl / hsl2rgb so the CPU path matches
    // the GPU path exactly when both are exercised.
    return ApplyPerPixel(_d2dContext.Get(), this, texture,
                          [&](uint8_t& r, uint8_t& g, uint8_t& b, uint8_t& a) {
        // Unpremultiply before color math (the input bytes are
        // `straight × alpha`; MSL operates in straight RGB). Output is
        // straight; ApplyPerPixel's UploadRGBA premuls once on upload.
        if (a == 0) return;
        const float af = a / 255.0f;
        float fr = (r / 255.0f) / af;
        float fg = (g / 255.0f) / af;
        float fb = (b / 255.0f) / af;
        fr = std::max(0.0f, std::min(1.0f, fr));
        fg = std::max(0.0f, std::min(1.0f, fg));
        fb = std::max(0.0f, std::min(1.0f, fb));
        fr += brightness; fg += brightness; fb += brightness;
        fr = (fr - 0.5f) * contrast + 0.5f;
        fg = (fg - 0.5f) * contrast + 0.5f;
        fb = (fb - 0.5f) * contrast + 0.5f;
        fr = std::max(0.0f, std::min(1.0f, fr));
        fg = std::max(0.0f, std::min(1.0f, fg));
        fb = std::max(0.0f, std::min(1.0f, fb));

        // HSL round-trip for hue + saturation. Matches MSL helpers above.
        const float maxC = std::max({fr, fg, fb});
        const float minC = std::min({fr, fg, fb});
        const float L = (maxC + minC) * 0.5f;
        float H = 0.0f, S = 0.0f;
        if (maxC != minC) {
            const float d = maxC - minC;
            S = L > 0.5f ? d / (2.0f - maxC - minC) : d / (maxC + minC);
            if (maxC == fr)      H = (fg - fb) / d + (fg < fb ? 6.0f : 0.0f);
            else if (maxC == fg) H = (fb - fr) / d + 2.0f;
            else                 H = (fr - fg) / d + 4.0f;
            H /= 6.0f;
        }

        // Any number of turns (#1199), as the kernel's frac.
        H += hue / 360.0f;
        H -= std::floor(H);
        S = std::max(0.0f, std::min(1.0f, S * saturation));

        auto hue2rgb = [](float p, float q, float t) -> float {
            if (t < 0.0f) t += 1.0f;
            if (t > 1.0f) t -= 1.0f;
            if (t < 1.0f / 6.0f) return p + (q - p) * 6.0f * t;
            if (t < 0.5f)        return q;
            if (t < 2.0f / 3.0f) return p + (q - p) * (2.0f / 3.0f - t) * 6.0f;
            return p;
        };
        if (S == 0.0f) {
            fr = fg = fb = L;
        } else {
            const float q = L < 0.5f ? L * (1.0f + S) : L + S - L * S;
            const float p = 2.0f * L - q;
            fr = hue2rgb(p, q, H + 1.0f / 3.0f);
            fg = hue2rgb(p, q, H);
            fb = hue2rgb(p, q, H - 1.0f / 3.0f);
        }

        fr = std::max(0.0f, std::min(1.0f, fr));
        fg = std::max(0.0f, std::min(1.0f, fg));
        fb = std::max(0.0f, std::min(1.0f, fb));
        r = static_cast<uint8_t>(fr * 255.0f + 0.5f);
        g = static_cast<uint8_t>(fg * 255.0f + 0.5f);
        b = static_cast<uint8_t>(fb * 255.0f + 0.5f);
    });
}

// c2 native-op kernels (Blur / Mask / Composite / Warp) (#162)
namespace {

// SEPARABLE unsharp mask — twin of MetalRenderer.mm's `unsharpMask`. Radius
// drives the kernel EXTENT as well as the Gaussian weights (#571), capped at a
// 33x33 window. Premultiplied in, premultiplied out; alpha is carried through
// from the centre pixel untouched and the colour is clamped to it so unsharp
// cannot push RGB above alpha and fringe a semi-transparent edge.
//
// Two 1D passes rather than one 2D gather (2026-08-22): 66 taps at radius 16
// instead of 1089, which is what makes the full 0.1..16 range affordable on a
// slider-drag path. The Gaussian factorises exactly and clamp-to-edge is
// per-axis, so the maths is identical to the 2D form.
//
// Pass 0 blurs along x into an intermediate. Pass 1 blurs that along y and
// combines against the ORIGINAL, bound at t1.
constexpr const char* kApplySharpenHLSL = R"hlsl(
Texture2D<float4>    InTex  : register(t0);
Texture2D<float4>    OrigTex : register(t1);
RWTexture2D<float4>  OutTex : register(u0);
cbuffer Params : register(b0) {
    float Amount;
    float Radius;
    uint  Width;
    uint  Height;
    int   Direction;   // 0 = horizontal blur, 1 = vertical + combine
    int   Wrap;        // Sharpen's Edges: 0 clamps at the image edge, 1 wraps round
    int   _pad1;
    int   _pad2;
};
[numthreads(8, 8, 1)]
void csApplySharpen(uint3 gid : SV_DispatchThreadID) {
    if (gid.x >= Width || gid.y >= Height) return;

    int w = int(Width);
    int h = int(Height);

    float sigma = max(Radius, 0.1);
    int halfSize = clamp(int(ceil(Radius)), 1, 16);
    float4 sum = float4(0.0, 0.0, 0.0, 0.0);
    float weightSum = 0.0;

    for (int d = -halfSize; d <= halfSize; d++) {
        int2 off = Direction == 0 ? int2(d, 0) : int2(0, d);
        int2 samplePos = int2(gid.xy) + off;
        samplePos = Wrap != 0
            ? ((samplePos % int2(w, h)) + int2(w, h)) % int2(w, h)
            : clamp(samplePos, int2(0, 0), int2(w - 1, h - 1));
        float weight = exp(-float(d * d) / (2.0 * sigma * sigma));
        sum += InTex.Load(int3(samplePos, 0)) * weight;
        weightSum += weight;
    }

    float4 blurred = sum / weightSum;

    if (Direction == 0) {
        OutTex[gid.xy] = blurred;
        return;
    }

    float4 center = OrigTex.Load(int3(int(gid.x), int(gid.y), 0));
    float4 result = saturate(center + Amount * (center - blurred));
    result.a = center.a;
    result.rgb = min(result.rgb, float3(result.a, result.a, result.a));
    OutTex[gid.xy] = result;
}
)hlsl";

struct ApplySharpenParams {
    float    amount;
    float    radius;
    uint32_t width;
    uint32_t height;
    int32_t  direction;
    int32_t  wrap;
    int32_t  _pad1;
    int32_t  _pad2;
};
static_assert(sizeof(ApplySharpenParams) % 16 == 0, "ApplySharpenParams 16-byte aligned");

constexpr const char* kApplyMaskHLSL = R"hlsl(
Texture2D<float4>    InTex   : register(t0);
Texture2D<float4>    MaskTex : register(t1);
RWTexture2D<float4>  OutTex  : register(u0);
cbuffer Params : register(b0) {
    uint  Width;
    uint  Height;
    int   Invert;
    uint  _pad0;
};
[numthreads(8, 8, 1)]
void csApplyMask(uint3 gid : SV_DispatchThreadID) {
    if (gid.x >= Width || gid.y >= Height) return;
    float4 pixel = InTex.Load(int3(gid.xy, 0));
    uint mw, mh;
    MaskTex.GetDimensions(mw, mh);
    // In integers (#1076), the twin of the MSL default mapping and of the CPU
    // fallback's x * mw / w: the float round trip read a same-size mask one
    // pixel to the left at some widths.
    uint2 maskCoord = uint2(gid.x * mw / Width, gid.y * mh / Height);
    float4 maskPixel = MaskTex.Load(int3(maskCoord, 0));
    float3 trueMask = (maskPixel.a > 0.001) ? maskPixel.rgb / maskPixel.a : float3(0.0, 0.0, 0.0);
    float luminance = 0.299 * trueMask.r + 0.587 * trueMask.g + 0.114 * trueMask.b;
    luminance *= maskPixel.a;
    if (Invert != 0) luminance = 1.0 - luminance;
    OutTex[gid.xy] = pixel * luminance;
}
)hlsl";

struct ApplyMaskParams {
    uint32_t width;
    uint32_t height;
    int32_t  invert;
    uint32_t _pad0;
};
static_assert(sizeof(ApplyMaskParams) % 16 == 0, "ApplyMaskParams 16-byte aligned");

// NOTE: ApplyComposite is not ported here - the public method already delegates
// to BlendTextures(base, overlay, mode 0), which runs the GPU kBlendTexturesHLSL
// kernel and is byte-exact per kernel-parity. Nothing to do.

constexpr const char* kApplyWarpHLSL = R"hlsl(
Texture2D<float4>    Source       : register(t0);
Texture2D<float4>    Displacement : register(t1);
SamplerState         Samp         : register(s0);
RWTexture2D<float4>  OutTex       : register(u0);
cbuffer Params : register(b0) {
    float Strength;
    uint  Width;
    uint  Height;
    uint  _pad0;
};
[numthreads(8, 8, 1)]
void csApplyWarp(uint3 gid : SV_DispatchThreadID) {
    if (gid.x >= Width || gid.y >= Height) return;
    float2 uv = (float2(gid.xy) + 0.5) / float2(Width, Height);
    float4 dispPixel = Displacement.SampleLevel(Samp, uv, 0);
    float4 neutral = Displacement.SampleLevel(Samp, float2(0.5, 0.5), 0);
    float offsetX = (dispPixel.r - neutral.r) * 2.0 * Strength / float(Width);
    float offsetY = (dispPixel.g - neutral.g) * 2.0 * Strength / float(Height);
    OutTex[gid.xy] = Source.SampleLevel(Samp, uv + float2(offsetX, offsetY), 0);
}
)hlsl";

struct ApplyWarpParams {
    float    strength;
    uint32_t width;
    uint32_t height;
    uint32_t _pad0;
};
static_assert(sizeof(ApplyWarpParams) % 16 == 0, "ApplyWarpParams 16-byte aligned");

constexpr const char* kApplyTransformHLSL = R"hlsl(
Texture2D<float4>    InTex  : register(t0);
SamplerState         Samp   : register(s0);
RWTexture2D<float4>  OutTex : register(u0);
cbuffer Params : register(b0) {
    float TranslateX;
    float TranslateY;
    float Scale;
    float Rotation;
    int   FlipX;
    int   FlipY;
    uint  Width;
    uint  Height;
};
[numthreads(8, 8, 1)]
void csApplyTransform(uint3 gid : SV_DispatchThreadID) {
    if (gid.x >= Width || gid.y >= Height) return;
    float2 uv = (float2(gid.xy) + 0.5) / float2(Width, Height);
    uv -= 0.5;
    if (FlipX != 0) uv.x = -uv.x;
    if (FlipY != 0) uv.y = -uv.y;
    // Aspect-corrected rotation (see the Metal twin): raw UV rotation
    // squishes non-square images. Identity for square fixtures.
    float aspect = float(Width) / float(Height);
    uv.x *= aspect;
    float cosR = cos(-Rotation);
    float sinR = sin(-Rotation);
    float2 rotated = float2(uv.x * cosR - uv.y * sinR, uv.x * sinR + uv.y * cosR);
    rotated /= Scale;
    rotated.x /= aspect;
    rotated.x -= TranslateX / float(Width);
    rotated.y -= TranslateY / float(Height);
    rotated += 0.5;
    float4 color;
    if (rotated.x < 0.0 || rotated.x > 1.0 || rotated.y < 0.0 || rotated.y > 1.0) {
        color = float4(0.0, 0.0, 0.0, 0.0);
    } else {
        color = InTex.SampleLevel(Samp, rotated, 0);
    }
    OutTex[gid.xy] = color;
}
)hlsl";

struct ApplyTransformParams {
    float    translateX;
    float    translateY;
    float    scale;
    float    rotation;
    int32_t  flipX;
    int32_t  flipY;
    uint32_t width;
    uint32_t height;
};
static_assert(sizeof(ApplyTransformParams) % 16 == 0, "ApplyTransformParams 16-byte aligned");

}  // namespace

// SEPARABLE two-pass Gaussian (#569) - twin of the MSL note in
// MetalRenderer::ApplyBlur. The old single 2D gather was O(r^2) and could not
// afford its own kernel, so it strode the sample grid and produced a staircase
// instead of a falloff. Two 1D passes are O(2r), which affords the full kernel
// at any radius, so `quality` is accepted and ignored.
// Two-input dispatch (Mask / Composite): input at t0, second texture at t1.
// Warp: bilinear source + displacement sampling via a LINEAR-clamp sampler (s0),
// matching MetalRenderer::ApplyWarp's sampler (min/mag Linear, address ClampToEdge).
void* D2DRenderer::ApplyMask(void* texture, void* mask, bool invert) {
    // Mirrors the MSL `applyMask` kernel: sample the mask at the
    // pixel-normalised src position, unpack to true colour (the mask
    // is premultiplied), compute luminance, multiply by the source's
    // premultiplied colour and alpha.
    if (!texture || !mask) return nullptr;
    auto* src = static_cast<ID2D1Bitmap1*>(texture);
    auto* mTex = static_cast<ID2D1Bitmap1*>(mask);
    D2D1_SIZE_U ss = src->GetPixelSize();
    D2D1_SIZE_U ms = mTex->GetPixelSize();
    const int w = static_cast<int>(ss.width);
    const int h = static_cast<int>(ss.height);
    const int mw = static_cast<int>(ms.width);
    const int mh = static_cast<int>(ms.height);
    if (w <= 0 || h <= 0 || mw <= 0 || mh <= 0) return nullptr;

    // Compute path (#162): try the HLSL kernel first, fall back to CPU below.
    {
        // #574: allocate at the input's format so a 16F chain survives.
        ID2D1Bitmap1* outCompute = AllocComputeBitmap(
            w, h, D2D1_ALPHA_MODE_PREMULTIPLIED, ComputeFormatWidestInput({ src, mTex }));
        const ApplyMaskParams params{ .width = uint32_t(w), .height = uint32_t(h), .invert = invert ? 1 : 0 };
        if (outCompute && RunCompute({ .hlsl = kApplyMaskHLSL, .entry = "csApplyMask", .out = { outCompute }, .in = { src, mTex } },
                                     params, w, h)) {
            return outCompute;
        }
        if (outCompute) outCompute->Release();
    }

    std::vector<uint8_t> srcRGBA(static_cast<size_t>(w) * h * 4);
    std::vector<uint8_t> maskRGBA(static_cast<size_t>(mw) * mh * 4);
    if (!ReadTextureData(texture, w, h, srcRGBA.data())) return nullptr;
    if (!ReadTextureData(mask, mw, mh, maskRGBA.data())) return nullptr;

    std::vector<uint8_t> out(srcRGBA.size());
    for (int y = 0; y < h; ++y) {
        for (int x = 0; x < w; ++x) {
            const int mx = std::min(mw - 1, x * mw / w);
            const int my = std::min(mh - 1, y * mh / h);
            const int mIdx = (my * mw + mx) * 4;
            const float mR = maskRGBA[mIdx + 0] / 255.0f;
            const float mG = maskRGBA[mIdx + 1] / 255.0f;
            const float mB = maskRGBA[mIdx + 2] / 255.0f;
            const float mA = maskRGBA[mIdx + 3] / 255.0f;
            // Unpack mask RGB to straight, take luminance, scale by mask alpha.
            float lum;
            if (mA > 0.001f) {
                const float tr = mR / mA, tg = mG / mA, tb = mB / mA;
                lum = (0.299f * tr + 0.587f * tg + 0.114f * tb) * mA;
            } else {
                lum = 0.0f;
            }
            if (invert) lum = 1.0f - lum;
            // Premul contract for ApplyMask: srcRGBA is stored premul bytes.
            // Mac MSL computes `pixel * lum` on premul, which is equivalent
            // to "straight RGB unchanged, alpha *= lum". We must write STRAIGHT
            // RGBA into `out` so UploadRGBA's premul step applies once (not
            // twice): the same shape as the Invert /
            // HSLAdjust double-premul fixes from #219; #241 corrects the
            // ApplyMask kernel which #219 mistakenly marked "verified clean".
            const int sIdx = (y * w + x) * 4;
            const float sA = srcRGBA[sIdx + 3] / 255.0f;
            float sR_s, sG_s, sB_s;
            if (sA > 0.001f) {
                sR_s = (srcRGBA[sIdx + 0] / 255.0f) / sA;
                sG_s = (srcRGBA[sIdx + 1] / 255.0f) / sA;
                sB_s = (srcRGBA[sIdx + 2] / 255.0f) / sA;
            } else {
                sR_s = sG_s = sB_s = 0.0f;
            }
            const float outA_s = sA * lum;
            auto clampByte = [](float val) {
                int i = static_cast<int>(val + 0.5f);
                return static_cast<uint8_t>(i < 0 ? 0 : i > 255 ? 255 : i);
            };
            out[sIdx + 0] = clampByte(sR_s * 255.0f);
            out[sIdx + 1] = clampByte(sG_s * 255.0f);
            out[sIdx + 2] = clampByte(sB_s * 255.0f);
            out[sIdx + 3] = clampByte(outA_s * 255.0f);
        }
    }
    ID2D1Bitmap1* bm = AllocBitmap(_d2dContext.Get(), w, h);
    if (!bm) return nullptr;
    if (!UploadRGBA(bm, out.data(), w, h)) { bm->Release(); return nullptr; }
    return bm;
}

void* D2DRenderer::ApplyComposite(void* baseTexture, void* overlayTexture) {
    // Plain "overlay on top" — same as BlendTextures with mode=0 / opacity=1.
    return BlendTextures(baseTexture, overlayTexture, 0, 1.0f);
}

void* D2DRenderer::ApplyBlur(void* texture, float radius, int quality, bool wrap) {
    // CPU port of MetalRenderer's gaussianBlur kernel (MetalRenderer.mm:1860-1895).
    // Separable 2-pass Gaussian (mathematically equivalent to MSL's 2D direct
    // form, at O(2·N) vs O(N²) reads per pixel). Operates on PREMULTIPLIED
    // bytes — averaging premul values is the alpha-weighted (Porter-Duff)
    // blur, which is the correct behavior for transparent edges and matches
    // MSL's `input.read(...) * weight` accumulator on premul textures.
    // Honors `quality` for adaptive stepping on large radii (matches MSL:
    // 0=halfSize/8, 1=halfSize/16, 2=halfSize/32, min step 1). `radius` is
    // honored up to 512 (matches MSL's halfSize clamp).
    if (!texture || radius <= 0.0f) return CopyTexture(texture);
    auto* src = static_cast<ID2D1Bitmap1*>(texture);
    D2D1_SIZE_U size = src->GetPixelSize();
    const int w = static_cast<int>(size.width);
    const int h = static_cast<int>(size.height);
    if (w <= 0 || h <= 0) return nullptr;

    // A large radius runs at a reduced size (renderer/BlurPlan.h), as on Metal;
    // a failed dispatch falls through to the full-size passes.
    {
        const BlurPlan plan = PlanBlur(w, h, std::max(std::max(0.0f, std::min(1000.0f, radius)) / 3.0f, 0.1f));
        if (plan.factor > 1) {
            ComPtr<ID2D1Bitmap1> smallA, smallB;
            smallA.Attach(AllocComputeBitmap(plan.smallW, plan.smallH, D2D1_ALPHA_MODE_PREMULTIPLIED,
                                             DXGI_FORMAT_R32G32B32A32_FLOAT));
            smallB.Attach(AllocComputeBitmap(plan.smallW, plan.smallH, D2D1_ALPHA_MODE_PREMULTIPLIED,
                                             DXGI_FORMAT_R32G32B32A32_FLOAT));
            ID2D1Bitmap1* outCompute = AllocComputeBitmap(
                w, h, D2D1_ALPHA_MODE_PREMULTIPLIED, ComputeFormatMatchingInput(src));
            const BlurResampleParams resample{ .factor = plan.factor, .pad = plan.pad, .wrap = wrap ? 1 : 0,
                                               .srcW = w, .srcH = h,
                                               .smallW = plan.smallW, .smallH = plan.smallH };
            // The pad already holds the edge rule, so the small blur clamps (its
            // kernel radius stays under 37, inside the tiled pass's 64).
            const bool ok = outCompute && smallA && smallB &&
                RunCompute({ .hlsl = kBlurResampleHLSL, .entry = "csBlurDownsample", .out = { smallA.Get() }, .in = { src } },
                           resample, plan.smallW, plan.smallH) &&
                RunBlurPasses(smallA.Get(), smallB.Get(), smallA.Get(), plan.smallW, plan.smallH,
                              plan.smallSigma, plan.smallKernelRadius, false) &&
                RunCompute({ .hlsl = kBlurResampleHLSL, .entry = "csBlurUpsample", .out = { outCompute }, .in = { smallA.Get() } },
                           resample, w, h);
            if (ok) return outCompute;
            if (outCompute) outCompute->Release();
        }
    }

    // Compute path (#162): two separable HLSL passes (#569), CPU fallback below.
    {
        // #429: allocate at the input's format so a 16F chain survives.
        ID2D1Bitmap1* outCompute = AllocComputeBitmap(
            w, h, D2D1_ALPHA_MODE_PREMULTIPLIED, ComputeFormatMatchingInput(src));
        // Two passes through an intermediate at the input's format: an 8-bit
        // hop would lose a 16F chain's precision (#429).
        ComPtr<ID2D1Bitmap1> mid;
        mid.Attach(AllocComputeBitmap(w, h, D2D1_ALPHA_MODE_PREMULTIPLIED, ComputeFormatMatchingInput(src)));
        const float sigma = std::max(radius / 3.0f, 0.1f);
        const int kernelRadius = std::clamp(static_cast<int>(std::ceil(radius)), 1, 512);
        if (outCompute && mid && RunBlurPasses(src, mid.Get(), outCompute, w, h, sigma, kernelRadius, wrap)) {
            return outCompute;
        }
        if (outCompute) outCompute->Release();
    }

    const float sigma = std::max(radius / 3.0f, 0.1f);
    int halfSize = static_cast<int>(std::ceil(radius));
    halfSize = std::max(1, std::min(512, halfSize));
    // No stride (#569). This fallback was already separable - two 1D passes -
    // and strode anyway, inheriting the 2D kernel's quality tiers for a cost it
    // never had. A separable pass is O(2r), so the full kernel is affordable
    // and `quality` is ignored.
    const int step = 1;

    std::vector<float> kernel;
    float kernelSum = 0.0f;
    for (int k = -halfSize; k <= halfSize; k += step) {
        const float wt = std::exp(-static_cast<float>(k * k) / (2.0f * sigma * sigma));
        kernel.push_back(wt);
        kernelSum += wt;
    }

    std::vector<uint8_t> in(static_cast<size_t>(w) * h * 4);
    if (!ReadTextureData(texture, w, h, in.data())) return nullptr;
    std::vector<uint8_t> tmp(in.size());
    std::vector<uint8_t> out(in.size());

    auto pass = [&](const std::vector<uint8_t>& srcBuf,
                    std::vector<uint8_t>& dstBuf, bool horizontal) {
        for (int y = 0; y < h; ++y) {
            for (int x = 0; x < w; ++x) {
                float ra = 0, ga = 0, ba = 0, aa = 0;
                int ki = 0;
                for (int k = -halfSize; k <= halfSize; k += step) {
                    // Edges Wrap reads round the edge, as the compute path does.
                    const auto edge = [wrap](int p, int n) {
                        return wrap ? ((p % n) + n) % n : std::max(0, std::min(n - 1, p));
                    };
                    const int sx = horizontal ? edge(x + k, w) : x;
                    const int sy = horizontal ? y : edge(y + k, h);
                    const int si = (sy * w + sx) * 4;
                    const float wt = kernel[ki++];
                    ra += srcBuf[si + 0] * wt;
                    ga += srcBuf[si + 1] * wt;
                    ba += srcBuf[si + 2] * wt;
                    aa += srcBuf[si + 3] * wt;
                }
                const int di = (y * w + x) * 4;
                dstBuf[di + 0] = static_cast<uint8_t>(ra / kernelSum + 0.5f);
                dstBuf[di + 1] = static_cast<uint8_t>(ga / kernelSum + 0.5f);
                dstBuf[di + 2] = static_cast<uint8_t>(ba / kernelSum + 0.5f);
                dstBuf[di + 3] = static_cast<uint8_t>(aa / kernelSum + 0.5f);
            }
        }
    };
    pass(in,  tmp, true);
    pass(tmp, out, false);

    ID2D1Bitmap1* bm = AllocBitmap(_d2dContext.Get(), w, h);
    if (!bm) return nullptr;
    if (!UploadPremulRGBA(bm, out.data(), w, h)) { bm->Release(); return nullptr; }
    return bm;
}

void* D2DRenderer::ApplySharpen(void* texture, float amount, float radius, bool wrap) {
    // CPU port of MetalRenderer's unsharpMask kernel (MetalRenderer.mm:1908-1943).
    // Algorithm: 3x3 Gaussian-weighted blur with sigma=max(radius, 0.1), then
    // result = clamp(center + amount * (center - blurred), 0, 1). Alpha is
    // preserved from the center pixel. Operates in PREMULTIPLIED space —
    // matches MSL, which reads/writes premul float4 directly (the sharpen
    // formula is linear so it works identically in premul or straight space
    // for opaque inputs; preserving alpha keeps semi-transparent edges sane).
    if (!texture) return nullptr;
    auto* src = static_cast<ID2D1Bitmap1*>(texture);
    D2D1_SIZE_U size = src->GetPixelSize();
    const int w = static_cast<int>(size.width);
    const int h = static_cast<int>(size.height);
    if (w <= 0 || h <= 0) return nullptr;

    // Compute path (#162 / #503). This op is reachable from the Sharpen FILTER
    // NODE, so it re-runs on every slider drag; the CPU fallback below was
    // measured at 382 ms per execute at 2048² (vs ~0 ms for a GPU-path filter
    // of the same size), which froze the board mid-drag. See WIN-P0-SHARPEN.
    {
        // #429: allocate at the input's format so a 16F chain survives.
        ID2D1Bitmap1* outCompute = AllocComputeBitmap(
            w, h, D2D1_ALPHA_MODE_PREMULTIPLIED, ComputeFormatMatchingInput(src));
        // Two passes through an intermediate at the input's format: an 8-bit
        // hop would lose a 16F chain's precision (#429). t1 is the original,
        // which the vertical pass combines against.
        ComPtr<ID2D1Bitmap1> mid;
        mid.Attach(AllocComputeBitmap(w, h, D2D1_ALPHA_MODE_PREMULTIPLIED, ComputeFormatMatchingInput(src)));
        // Metal's clamps: amount 0..2, radius 0.1..16.
        ApplySharpenParams params{ .amount = std::max(0.0f, std::min(2.0f, amount)),
                                   .radius = std::max(0.1f, std::min(16.0f, radius)),
                                   .width = uint32_t(w), .height = uint32_t(h), .direction = 0,
                                   .wrap = wrap ? 1 : 0 };
        const bool across = outCompute && mid &&
            RunCompute({ .hlsl = kApplySharpenHLSL, .entry = "csApplySharpen", .out = { mid.Get() }, .in = { src, src } },
                       params, w, h);
        params.direction = 1;
        if (across &&
            RunCompute({ .hlsl = kApplySharpenHLSL, .entry = "csApplySharpen", .out = { outCompute }, .in = { mid.Get(), src } },
                       params, w, h)) {
            return outCompute;
        }
        if (outCompute) outCompute->Release();
    }

    std::vector<uint8_t> in(static_cast<size_t>(w) * h * 4);
    if (!ReadTextureData(texture, w, h, in.data())) return nullptr;

    // Contract clamps, matching MetalRenderer::ApplySharpen (amount 0..2,
    // radius 0.1..5). The CPU path previously applied neither — it only
    // floored sigma at 0.1 — so an out-of-range amount diverged from Mac.
    const float effAmount = std::max(0.0f, std::min(2.0f, amount));
    const float sigma = std::max(0.1f, std::min(5.0f, radius));
    const float twoSigma2 = 2.0f * sigma * sigma;

    // Precompute 3x3 Gaussian weights once.
    float kw[3][3];
    float weightSum = 0.0f;
    for (int dy = -1; dy <= 1; ++dy) {
        for (int dx = -1; dx <= 1; ++dx) {
            const float dist2 = static_cast<float>(dx*dx + dy*dy);
            const float wt = std::exp(-dist2 / twoSigma2);
            kw[dy+1][dx+1] = wt;
            weightSum += wt;
        }
    }

    std::vector<uint8_t> out(in.size());
    for (int y = 0; y < h; ++y) {
        for (int x = 0; x < w; ++x) {
            const int ci = (y * w + x) * 4;
            const float cr = in[ci+0], cg = in[ci+1], cb = in[ci+2];
            const uint8_t ca = in[ci+3];

            float br = 0, bg = 0, bb = 0;
            for (int dy = -1; dy <= 1; ++dy) {
                for (int dx = -1; dx <= 1; ++dx) {
                    const int sx = wrap ? ((x + dx) % w + w) % w : std::max(0, std::min(w-1, x + dx));
                    const int sy = wrap ? ((y + dy) % h + h) % h : std::max(0, std::min(h-1, y + dy));
                    const int si = (sy * w + sx) * 4;
                    const float wt = kw[dy+1][dx+1];
                    br += in[si+0] * wt;
                    bg += in[si+1] * wt;
                    bb += in[si+2] * wt;
                }
            }
            br /= weightSum; bg /= weightSum; bb /= weightSum;

            auto sharp = [&](float c, float b) -> uint8_t {
                const float v = c + effAmount * (c - b);
                const int iv = static_cast<int>(v + 0.5f);
                return static_cast<uint8_t>(iv < 0 ? 0 : iv > 255 ? 255 : iv);
            };
            out[ci+0] = sharp(cr, br);
            out[ci+1] = sharp(cg, bg);
            out[ci+2] = sharp(cb, bb);
            out[ci+3] = ca;
        }
    }

    ID2D1Bitmap1* bm = AllocBitmap(_d2dContext.Get(), w, h);
    if (!bm) return nullptr;
    if (!UploadPremulRGBA(bm, out.data(), w, h)) { bm->Release(); return nullptr; }
    return bm;
}

bool D2DRenderer::ApplyChannelSplit(void* texture, void*& rOut, void*& gOut, void*& bOut, void*& aOut) {
    rOut = gOut = bOut = aOut = nullptr;
    if (!texture) return false;
    auto* src = static_cast<ID2D1Bitmap1*>(texture);
    D2D1_SIZE_U size = src->GetPixelSize();
    const int w = static_cast<int>(size.width);
    const int h = static_cast<int>(size.height);
    if (w <= 0 || h <= 0) return false;

    // Compute path (#162): unpremultiply + write all 4 grayscale channels in one
    // dispatch (4 UAVs). CPU fallback below.
    {
        ID2D1Bitmap1* cR = AllocComputeBitmap(w, h);
        ID2D1Bitmap1* cG = AllocComputeBitmap(w, h);
        ID2D1Bitmap1* cB = AllocComputeBitmap(w, h);
        ID2D1Bitmap1* cA = AllocComputeBitmap(w, h);
        const ChannelWHParams params{ .width = uint32_t(w), .height = uint32_t(h) };
        if (cR && cG && cB && cA &&
            RunCompute({ .hlsl = kApplyChannelSplitHLSL, .entry = "csApplyChannelSplit", .out = { cR, cG, cB, cA }, .in = { src } },
                       params, w, h)) {
            rOut = cR; gOut = cG; bOut = cB; aOut = cA;
            return true;
        }
        if (cR) cR->Release();
        if (cG) cG->Release();
        if (cB) cB->Release();
        if (cA) cA->Release();
    }

    std::vector<uint8_t> in(static_cast<size_t>(w) * h * 4);
    if (!ReadTextureData(texture, w, h, in.data())) return false;

    // Per channel: replicate as grayscale (R=G=B=channel, A=255).
    auto chan = [&](int idx) -> ID2D1Bitmap1* {
        std::vector<uint8_t> out(in.size());
        for (int i = 0; i < w * h; ++i) {
            uint8_t v = in[i*4 + idx];
            out[i*4+0] = v; out[i*4+1] = v; out[i*4+2] = v; out[i*4+3] = 255;
        }
        ID2D1Bitmap1* bm = AllocBitmap(_d2dContext.Get(), w, h);
        if (!bm) return nullptr;
        if (!UploadRGBA(bm, out.data(), w, h)) { bm->Release(); return nullptr; }
        return bm;
    };
    rOut = chan(0);
    gOut = chan(1);
    bOut = chan(2);
    aOut = chan(3);
    return rOut && gOut && bOut && aOut;
}

void* D2DRenderer::ApplyChannelMerge(void* rTex, void* gTex, void* bTex, void* aTex,
                                      int width, int height) {
    // Mirrors MetalRenderer::ApplyChannelMerge. Output size is the
    // caller-supplied (width, height). Each input contributes its R
    // channel sampled at the output coord (clamped to that input's
    // bounds). Null inputs default to 0 for R/G/B and 1 for A. Output
    // is written premultiplied.
    if (width <= 0 || height <= 0) return nullptr;

    // Compute path (#162), one dispatch. A null input binds a 1x1 default as
    // Metal's does (black for R/G/B, white for A; the kernel clamps to each
    // input's bounds), so an empty socket stays on the GPU and the output
    // takes the widest input format (docs/design/height-precision.md rule 1).
    {
        ComPtr<ID2D1Bitmap1> black;
        ComPtr<ID2D1Bitmap1> white;
        auto fallback = [&](void* tex, ComPtr<ID2D1Bitmap1>& dummy, uint8_t v) -> ID2D1Bitmap1* {
            if (tex) return static_cast<ID2D1Bitmap1*>(tex);
            if (!dummy) {
                const uint8_t px[4] = { v, v, v, 255 };
                dummy.Attach(AllocComputeBitmap(1, 1));
                if (dummy && !UploadRGBA(dummy.Get(), px, 1, 1)) dummy.Reset();
            }
            return dummy.Get();
        };
        ID2D1Bitmap1* inR = fallback(rTex, black, 0);
        ID2D1Bitmap1* inG = fallback(gTex, black, 0);
        ID2D1Bitmap1* inB = fallback(bTex, black, 0);
        ID2D1Bitmap1* inA = fallback(aTex, white, 255);
        if (inR && inG && inB && inA) {
            ID2D1Bitmap1* outCompute = AllocComputeBitmap(
                width, height, D2D1_ALPHA_MODE_PREMULTIPLIED, ComputeFormatWidestInput({ inR, inG, inB, inA }));
            const ChannelWHParams params{ .width = uint32_t(width), .height = uint32_t(height) };
            if (outCompute && RunCompute({ .hlsl = kApplyChannelMergeHLSL, .entry = "csApplyChannelMerge", .out = { outCompute },
                                           .in = { inR, inG, inB, inA } },
                                         params, width, height)) {
                return outCompute;
            }
            if (outCompute) outCompute->Release();
        }
    }

    auto readChannel = [&](void* tex, std::vector<uint8_t>& dst, int& outW, int& outH) -> bool {
        if (!tex) { outW = outH = 0; return true; }
        auto* bm = static_cast<ID2D1Bitmap1*>(tex);
        D2D1_SIZE_U s = bm->GetPixelSize();
        outW = static_cast<int>(s.width);
        outH = static_cast<int>(s.height);
        if (outW <= 0 || outH <= 0) return false;
        dst.assign(static_cast<size_t>(outW) * outH * 4, 0);
        return ReadTextureData(tex, outW, outH, dst.data());
    };

    std::vector<uint8_t> rRGBA, gRGBA, bRGBA, aRGBA;
    int rW = 0, rH = 0, gW = 0, gH = 0, bW = 0, bH = 0, aW = 0, aH = 0;
    if (!readChannel(rTex, rRGBA, rW, rH) ||
        !readChannel(gTex, gRGBA, gW, gH) ||
        !readChannel(bTex, bRGBA, bW, bH) ||
        !readChannel(aTex, aRGBA, aW, aH)) return nullptr;

    auto sampleR = [](const std::vector<uint8_t>& src, int w, int h, int x, int y, uint8_t defaultV) -> uint8_t {
        if (src.empty() || w <= 0 || h <= 0) return defaultV;
        const int cx = std::max(0, std::min(w - 1, x));
        const int cy = std::max(0, std::min(h - 1, y));
        return src[(cy * w + cx) * 4 + 0];
    };

    std::vector<uint8_t> out(static_cast<size_t>(width) * height * 4);
    for (int y = 0; y < height; ++y) {
        for (int x = 0; x < width; ++x) {
            const uint8_t r = sampleR(rRGBA, rW, rH, x, y, 0);
            const uint8_t g = sampleR(gRGBA, gW, gH, x, y, 0);
            const uint8_t b = sampleR(bRGBA, bW, bH, x, y, 0);
            const uint8_t a = sampleR(aRGBA, aW, aH, x, y, 255);
            const float af = a / 255.0f;
            const int idx = (y * width + x) * 4;
            out[idx + 0] = static_cast<uint8_t>(r * af + 0.5f);
            out[idx + 1] = static_cast<uint8_t>(g * af + 0.5f);
            out[idx + 2] = static_cast<uint8_t>(b * af + 0.5f);
            out[idx + 3] = a;
        }
    }
    ID2D1Bitmap1* bm = AllocBitmap(_d2dContext.Get(), width, height);
    if (!bm) return nullptr;
    if (!UploadRGBA(bm, out.data(), width, height)) { bm->Release(); return nullptr; }
    return bm;
}

void* D2DRenderer::ApplyTile(void* texture, int repeatX, int repeatY,
                              float offsetX, float offsetY, bool mirror) {
    if (!texture || repeatX <= 0 || repeatY <= 0) return nullptr;
    auto* src = static_cast<ID2D1Bitmap1*>(texture);
    D2D1_SIZE_U size = src->GetPixelSize();
    const int srcW = static_cast<int>(size.width);
    const int srcH = static_cast<int>(size.height);
    if (srcW <= 0 || srcH <= 0) return nullptr;

    // Tile output is the SAME size as input — the source is repeated
    // (repeatX × repeatY) times across the same canvas. The previous
    // Windows signature treated args 2-3 as output dimensions and arg 4
    // as a scale, which is a completely different operation.
    const int w = srcW;
    const int h = srcH;

    // Compute path.
    // #574: allocate at the input's format so a 16F chain survives.
    ID2D1Bitmap1* outCompute = AllocComputeBitmap(
        w, h, D2D1_ALPHA_MODE_PREMULTIPLIED, ComputeFormatMatchingInput(src));
    const ApplyTileParams params{ .repeatX = repeatX, .repeatY = repeatY, .mirror = mirror ? 1 : 0,
                                  .offsetX = offsetX, .offsetY = offsetY,
                                  .width = uint32_t(w), .height = uint32_t(h),
                                  .srcWidth = uint32_t(srcW), .srcHeight = uint32_t(srcH) };
    if (outCompute &&
        RunCompute({ .hlsl = kApplyTileHLSL, .entry = "csApplyTile", .out = { outCompute }, .in = { src } },
                   params, w, h)) {
        return outCompute;
    }
    if (outCompute) {
        outCompute->Release();
        outCompute = nullptr;
    }

    // CPU fallback — mirrors MSL applyTile exactly.
    std::vector<uint8_t> in(static_cast<size_t>(srcW) * srcH * 4);
    if (!ReadTextureData(texture, srcW, srcH, in.data())) return nullptr;

    std::vector<uint8_t> out(static_cast<size_t>(w) * h * 4);
    for (int y = 0; y < h; ++y) {
        for (int x = 0; x < w; ++x) {
            float tx = (static_cast<float>(x) / static_cast<float>(w)) * static_cast<float>(repeatX) + offsetX;
            float ty = (static_cast<float>(y) / static_cast<float>(h)) * static_cast<float>(repeatY) + offsetY;
            const int tileIdxX = static_cast<int>(std::floor(tx));
            const int tileIdxY = static_cast<int>(std::floor(ty));
            float fx = tx - static_cast<float>(tileIdxX);
            float fy = ty - static_cast<float>(tileIdxY);
            if (fx < 0.0f) fx += 1.0f;
            if (fy < 0.0f) fy += 1.0f;

            if (mirror) {
                if (((tileIdxX % 2) + 2) % 2 == 1) {
                    fx = std::max(0.0f, 1.0f - fx - static_cast<float>(repeatX) / static_cast<float>(w));
                }
                if (((tileIdxY % 2) + 2) % 2 == 1) {
                    fy = std::max(0.0f, 1.0f - fy - static_cast<float>(repeatY) / static_cast<float>(h));
                }
            }

            const int sx = std::min(static_cast<int>(fx * srcW), srcW - 1);
            const int sy = std::min(static_cast<int>(fy * srcH), srcH - 1);
            const int dstIdx = (y * w + x) * 4;
            const int srcIdx = (sy * srcW + sx) * 4;
            out[dstIdx + 0] = in[srcIdx + 0];
            out[dstIdx + 1] = in[srcIdx + 1];
            out[dstIdx + 2] = in[srcIdx + 2];
            out[dstIdx + 3] = in[srcIdx + 3];
        }
    }
    ID2D1Bitmap1* bm = AllocBitmap(_d2dContext.Get(), w, h);
    if (!bm) return nullptr;
    // `out` holds PREMULTIPLIED bytes: ReadTextureData returns premul, and the
    // nearest-sample copy above preserves the premul relationship. UploadRGBA
    // expects STRAIGHT input and would re-premultiply, darkening every
    // semi-transparent pixel (the same hazard ApplyCrop/ApplyTransform avoid).
    if (!UploadPremulRGBA(bm, out.data(), w, h)) { bm->Release(); return nullptr; }
    return bm;
}

void* D2DRenderer::ApplyGradientMap(void* texture, const float* stops, int stopCount, const float* stopAlphas) {
    if (!texture || !stops || stopCount <= 0) return nullptr;
    auto* src = static_cast<ID2D1Bitmap1*>(texture);
    D2D1_SIZE_U size = src->GetPixelSize();
    const int w = static_cast<int>(size.width);
    const int h = static_cast<int>(size.height);
    if (w <= 0 || h <= 0) return nullptr;

    // `stops` is the flat interleaved array [pos, r, g, b, pos, r, g, b, ...]
    // — 4 floats per stop. `stopCount` is the number of stops (NOT the total
    // float count). The previous Windows impl misnamed this parameter as
    // `gradientLen` and divided by 4, which made every real call (e.g.,
    // default 2-stop gradient with stopCount=2) silently produce 0 stops
    // and return null.
    const float* gradient = stops;

    // Compute path: input SRV-capable, output fresh.
    // #574: allocate at the input's format so a 16F chain survives.
    ID2D1Bitmap1* outCompute = AllocComputeBitmap(
        w, h, D2D1_ALPHA_MODE_PREMULTIPLIED, ComputeFormatMatchingInput(src));
    ApplyGradientMapParams params = {};
    params.width = static_cast<uint32_t>(w);
    params.height = static_cast<uint32_t>(h);
    params.stopCount = std::min(stopCount, kGradientMapMaxStops);
    memcpy(params.stops, gradient, sizeof(float) * 4 * params.stopCount);
    for (int i = 0; i < params.stopCount; i++) params.alphas[i] = stopAlphas ? stopAlphas[i] : 1.0f;
    if (outCompute &&
        RunCompute({ .hlsl = kApplyGradientMapHLSL, .entry = "csApplyGradientMap", .out = { outCompute }, .in = { src } },
                   params, w, h)) {
        return outCompute;
    }
    if (outCompute) {
        outCompute->Release();
        outCompute = nullptr;
    }

    // CPU fallback - mirrors the MSL kernel:
    // Each stop is (position, r, g, b) in 0-1 range plus its alpha. For a
    // given input luminance, find the surrounding stops by position and lerp
    // them premultiplied (#1212).
    auto stopAt = [&](int i) -> std::array<float, 4> {
        const float sa = stopAlphas ? stopAlphas[i] : 1.0f;
        return { gradient[i * 4 + 1] * sa, gradient[i * 4 + 2] * sa, gradient[i * 4 + 3] * sa, sa };
    };
    auto sample = [&](float t) -> std::array<float, 4> {
        if (stopCount == 1) return stopAt(0);
        const float lo = gradient[0 * 4 + 0];
        const float hi = gradient[(stopCount - 1) * 4 + 0];
        if (t <= lo) return stopAt(0);
        if (t >= hi) return stopAt(stopCount - 1);
        // Find bracketing pair.
        for (int i = 0; i < stopCount - 1; ++i) {
            const float p0 = gradient[i * 4 + 0];
            const float p1 = gradient[(i + 1) * 4 + 0];
            if (t >= p0 && t <= p1) {
                const float range = p1 - p0;
                const float f = range > 0.0f ? (t - p0) / range : 0.0f;
                const auto a = stopAt(i);
                const auto b = stopAt(i + 1);
                return { a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f,
                         a[2] + (b[2] - a[2]) * f, a[3] + (b[3] - a[3]) * f };
            }
        }
        return stopAt(stopCount - 1);
    };

    return ApplyPerPixel(_d2dContext.Get(), this, texture,
                          [&](uint8_t& r, uint8_t& g, uint8_t& b, uint8_t& a) {
        // Unpremultiply before luminance (the input bytes are
        // `straight × alpha`; MSL computes lum in straight RGB).
        // Output is straight; ApplyPerPixel's UploadRGBA premuls once.
        if (a == 0) return;
        const float af = a / 255.0f;
        const float fr = std::max(0.0f, std::min(1.0f, (r / 255.0f) / af));
        const float fg = std::max(0.0f, std::min(1.0f, (g / 255.0f) / af));
        const float fb = std::max(0.0f, std::min(1.0f, (b / 255.0f) / af));
        const float lum = 0.299f * fr + 0.587f * fg + 0.114f * fb;
        const auto out = sample(std::max(0.0f, std::min(1.0f, lum)));
        // Straight out: the premultiplied sample over its alpha.
        const float ga = std::max(0.0f, std::min(1.0f, out[3]));
        const float inv = ga > 0.0f ? 1.0f / ga : 0.0f;
        r = static_cast<uint8_t>(std::max(0.0f, std::min(1.0f, out[0] * inv)) * 255.0f + 0.5f);
        g = static_cast<uint8_t>(std::max(0.0f, std::min(1.0f, out[1] * inv)) * 255.0f + 0.5f);
        b = static_cast<uint8_t>(std::max(0.0f, std::min(1.0f, out[2] * inv)) * 255.0f + 0.5f);
        if (stopAlphas) a = static_cast<uint8_t>(af * ga * 255.0f + 0.5f);
    });
}

void* D2DRenderer::ApplyFloodFillRandomGrayscale(void* texture, float bias,
                                                 float range, uint32_t seed) {
    if (!texture) return nullptr;
    auto* src = static_cast<ID2D1Bitmap1*>(texture);
    D2D1_SIZE_U size = src->GetPixelSize();
    const int w = static_cast<int>(size.width);
    const int h = static_cast<int>(size.height);
    if (w <= 0 || h <= 0) return nullptr;

    // Clamp at the boundary like the Metal op does.
    bias  = std::max(0.0f, std::min(1.0f, bias));
    range = std::max(0.0f, std::min(1.0f, range));

    // Compute path: input SRV-capable, output fresh.
    ID2D1Bitmap1* outCompute = AllocComputeBitmap(w, h);
    const ApplyFloodFillRandomGrayscaleParams params{ .width = uint32_t(w), .height = uint32_t(h),
                                                      .bias = bias, .range = range, .seed = seed };
    if (outCompute &&
        RunCompute({ .hlsl = kApplyFloodFillRandomGrayscaleHLSL, .entry = "csApplyFloodFillRandomGrayscale",
                     .out = { outCompute }, .in = { src } },
                   params, w, h)) {
        return outCompute;
    }
    if (outCompute) {
        outCompute->Release();
        outCompute = nullptr;
    }

    // CPU fallback — same hash + math as the kernel. The key is hashed
    // from the RAW stored bytes (premultiplied), matching how the MSL/HLSL
    // kernels read the texel; do NOT unpremultiply before hashing. Output
    // is opaque gray (or transparent black), so writing STRAIGHT here and
    // letting ApplyPerPixel's UploadRGBA premultiply is a no-op transform.
    const float lo = bias - range * 0.5f;
    return ApplyPerPixel(_d2dContext.Get(), this, texture,
                          [&](uint8_t& r, uint8_t& g, uint8_t& b, uint8_t& a) {
        // Alpha == 0 means "no component" per the FloodFill contract.
        if (a == 0) { r = 0; g = 0; b = 0; return; }
        const uint32_t key = (static_cast<uint32_t>(r) << 16)
                           | (static_cast<uint32_t>(g) << 8)
                           |  static_cast<uint32_t>(b);
        // Mulberry32 contract: discard first, use second sample.
        uint32_t state = (seed * 0xF3A1u) ^ (key * 0x9E3779B1u);
        Mulberry32Next(state);
        const uint32_t r1 = Mulberry32Next(state);
        const float rand01 = static_cast<float>(r1) / 4294967296.0f;
        const float v = std::max(0.0f, std::min(1.0f, lo + rand01 * range));
        const uint8_t gray = static_cast<uint8_t>(v * 255.0f + 0.5f);
        r = gray; g = gray; b = gray; a = 255;
    });
}

void* D2DRenderer::ApplyHSLAdjust(void* texture, float hue, float saturation, float lightness,
                                    float targetHue, float targetRange, float targetFalloff) {
    // Mirrors the MSL `applyHSLAdjust` kernel:
    //   • hue is DEGREES (-180..180), not 0-1.
    //   • saturation/lightness are ADDITIVE (-1..1, 0 = no change), not
    //     multiplicative — the pre-audit `s * (1 + sat)` shape treated
    //     identity as 0.
    //   • Targeted hue: when targetRange < 180, only pixels whose HSL
    //     hue lies within ±targetRange of targetHue receive the
    //     adjustment, with a cosine falloff over `targetRange *
    //     targetFalloff` degrees on either side.
    //   • Unpack premultiplied → mutate in straight → write STRAIGHT
    //     (ApplyPerPixel's UploadRGBA repremul's once on upload).
    if (!texture) return nullptr;
    {
        auto* src = static_cast<ID2D1Bitmap1*>(texture);
        D2D1_SIZE_U size = src->GetPixelSize();
        const int w = static_cast<int>(size.width);
        const int h = static_cast<int>(size.height);
        if (w <= 0 || h <= 0) return nullptr;
        // #574: allocate at the input's format so a 16F chain survives.
        ID2D1Bitmap1* outCompute = AllocComputeBitmap(
            w, h, D2D1_ALPHA_MODE_PREMULTIPLIED, ComputeFormatMatchingInput(src));
        const ApplyHSLAdjustParams params{ .hue = hue, .saturation = saturation, .lightness = lightness,
                                           .targetHue = targetHue, .targetRange = targetRange, .targetFalloff = targetFalloff,
                                           .width = uint32_t(w), .height = uint32_t(h) };
        if (outCompute && RunCompute({ .hlsl = kApplyHSLAdjustHLSL, .entry = "csApplyHSLAdjust", .out = { outCompute }, .in = { src } },
                                     params, w, h)) {
            return outCompute;
        }
        if (outCompute) outCompute->Release();
    }

    // CPU reference fallback.
    return ApplyPerPixel(_d2dContext.Get(), this, texture,
                          [&](uint8_t& r, uint8_t& g, uint8_t& b, uint8_t& a) {
        if (a == 0) { r = g = b = 0; return; }
        const float af = a / 255.0f;
        float fr = (r / 255.0f) / af;
        float fg = (g / 255.0f) / af;
        float fb = (b / 255.0f) / af;
        fr = std::max(0.0f, std::min(1.0f, fr));
        fg = std::max(0.0f, std::min(1.0f, fg));
        fb = std::max(0.0f, std::min(1.0f, fb));

        const float maxC = std::max({fr, fg, fb});
        const float minC = std::min({fr, fg, fb});
        const float L = (maxC + minC) * 0.5f;
        float H = 0.0f, S = 0.0f;
        if (maxC != minC) {
            const float d = maxC - minC;
            S = L > 0.5f ? d / (2.0f - maxC - minC) : d / (maxC + minC);
            if (maxC == fr)      H = (fg - fb) / d + (fg < fb ? 6.0f : 0.0f);
            else if (maxC == fg) H = (fb - fr) / d + 2.0f;
            else                 H = (fr - fg) / d + 4.0f;
            H /= 6.0f;
        }

        // Hue targeting weight (mirrors the MSL kernel exactly).
        float weight = 1.0f;
        if (targetRange < 180.0f) {
            const float pixelHueDeg = H * 360.0f;
            float dist = std::fabs(pixelHueDeg - targetHue);
            if (dist > 180.0f) dist = 360.0f - dist;
            if (dist <= targetRange) {
                weight = 1.0f;
            } else {
                const float falloffWidth = targetRange * targetFalloff;
                if (falloffWidth <= 0.0f || dist >= targetRange + falloffWidth) {
                    weight = 0.0f;
                } else {
                    const float t = (dist - targetRange) / falloffWidth;
                    weight = 0.5f * (1.0f + std::cos(t * 3.14159265358979323846f));
                }
            }
        }

        // Additive H/S/L. Hue wraps; S/L clamp to [0, 1].
        float newH = H + (hue / 360.0f) * weight;
        if (newH < 0.0f) newH += 1.0f;
        if (newH > 1.0f) newH -= 1.0f;
        const float newS = std::max(0.0f, std::min(1.0f, S + saturation * weight));
        const float newL = std::max(0.0f, std::min(1.0f, L + lightness * weight));

        auto hue2rgb = [](float p, float q, float t) {
            if (t < 0.0f) t += 1.0f;
            if (t > 1.0f) t -= 1.0f;
            if (t < 1.0f/6.0f) return p + (q - p) * 6.0f * t;
            if (t < 0.5f)      return q;
            if (t < 2.0f/3.0f) return p + (q - p) * (2.0f/3.0f - t) * 6.0f;
            return p;
        };
        float outR, outG, outB;
        if (newS == 0.0f) {
            outR = outG = outB = newL;
        } else {
            const float q = newL < 0.5f ? newL * (1.0f + newS) : newL + newS - newL * newS;
            const float p = 2.0f * newL - q;
            outR = hue2rgb(p, q, newH + 1.0f/3.0f);
            outG = hue2rgb(p, q, newH);
            outB = hue2rgb(p, q, newH - 1.0f/3.0f);
        }
        outR = std::max(0.0f, std::min(1.0f, outR));
        outG = std::max(0.0f, std::min(1.0f, outG));
        outB = std::max(0.0f, std::min(1.0f, outB));

        // Write STRAIGHT (ApplyPerPixel's UploadRGBA premuls once).
        r = static_cast<uint8_t>(outR * 255.0f + 0.5f);
        g = static_cast<uint8_t>(outG * 255.0f + 0.5f);
        b = static_cast<uint8_t>(outB * 255.0f + 0.5f);
    });
}

void* D2DRenderer::ApplyWarp(void* texture, void* mapTexture, float strength, bool wrap) {
    // CPU port of MetalRenderer's applyWarp kernel (MetalRenderer.mm:3688-3710).
    // Three fixes vs the prior box-truncated stub:
    //   1. Displacement map sampled BILINEARLY (was nearest-neighbor — blocky
    //      artifacts when map and source sizes diverged).
    //   2. Auto-center: subtracts displacement.sample(0.5, 0.5) as the neutral
    //      reference (matches MSL). Prevents global shift when using a
    //      photograph as displacement.
    //   3. Source sampled BILINEARLY at the sub-pixel offset (was int-truncated
    //      — sub-pixel direction was lost: offset 0.5 became 0).
    // Operates in PREMULTIPLIED space — bilinear interpolation of premul
    // values is the correct alpha-weighted mix.
    if (!texture) return nullptr;
    if (!mapTexture || strength == 0.0f) return CopyTexture(texture);
    auto* src = static_cast<ID2D1Bitmap1*>(texture);
    auto* map = static_cast<ID2D1Bitmap1*>(mapTexture);
    D2D1_SIZE_U size = src->GetPixelSize();
    D2D1_SIZE_U mapSize = map->GetPixelSize();
    const int w = static_cast<int>(size.width);
    const int h = static_cast<int>(size.height);
    const int mw = static_cast<int>(mapSize.width);
    const int mh = static_cast<int>(mapSize.height);
    if (w <= 0 || h <= 0 || mw <= 0 || mh <= 0) return nullptr;

    // Compute path (#162): bilinear-sampled warp on the GPU, CPU fallback below.
    {
        // #574: allocate at the input's format so a 16F chain survives.
        ID2D1Bitmap1* outCompute = AllocComputeBitmap(
            w, h, D2D1_ALPHA_MODE_PREMULTIPLIED, ComputeFormatMatchingInput(src));
        const ApplyWarpParams params{ .strength = strength, .width = uint32_t(w), .height = uint32_t(h) };
        // Edges Wrap: the repeat sampler, so a pixel pushed off one side
        // picks up the other (the Mac twin swaps its sampler the same way).
        ID3D11SamplerState* linear = wrap ? GetLinearWrapSampler() : GetLinearClampSampler();
        if (outCompute && linear &&
            RunCompute({ .hlsl = kApplyWarpHLSL, .entry = "csApplyWarp", .out = { outCompute }, .in = { src, map },
                         .samplers = { linear } },
                       params, w, h)) {
            return outCompute;
        }
        if (outCompute) outCompute->Release();
    }

    std::vector<uint8_t> in(static_cast<size_t>(w) * h * 4);
    std::vector<uint8_t> mapRGBA(static_cast<size_t>(mw) * mh * 4);
    if (!ReadTextureData(texture, w, h, in.data())) return nullptr;
    if (!ReadTextureData(mapTexture, mw, mh, mapRGBA.data())) return nullptr;

    // Neutral reference at displacement map's center (matches MSL).
    uint8_t neutral[4];
    BilinearSampleRGBA(mapRGBA.data(), mw, mh, 0.5f, 0.5f, neutral);
    const float neutralR = neutral[0] / 255.0f;
    const float neutralG = neutral[1] / 255.0f;

    const float invW = 1.0f / static_cast<float>(w);
    const float invH = 1.0f / static_cast<float>(h);

    std::vector<uint8_t> out(in.size());
    for (int y = 0; y < h; ++y) {
        for (int x = 0; x < w; ++x) {
            const float u = (static_cast<float>(x) + 0.5f) * invW;
            const float v = (static_cast<float>(y) + 0.5f) * invH;
            uint8_t disp[4];
            BilinearSampleRGBA(mapRGBA.data(), mw, mh, u, v, disp);
            const float dR = disp[0] / 255.0f;
            const float dG = disp[1] / 255.0f;
            const float offsetX = (dR - neutralR) * 2.0f * strength * invW;
            const float offsetY = (dG - neutralG) * 2.0f * strength * invH;
            const int di = (y * w + x) * 4;
            float su = u + offsetX, sv = v + offsetY;
            // Wrap folds the coordinate back in; the last half texel still
            // clamps here (this is the fallback; the compute path's sampler wraps).
            if (wrap) { su -= std::floor(su); sv -= std::floor(sv); }
            BilinearSampleRGBA(in.data(), w, h, su, sv, &out[di]);
        }
    }

    ID2D1Bitmap1* bm = AllocBitmap(_d2dContext.Get(), w, h);
    if (!bm) return nullptr;
    if (!UploadPremulRGBA(bm, out.data(), w, h)) { bm->Release(); return nullptr; }
    return bm;
}

void* D2DRenderer::ApplyTransform(void* texture, float translateX, float translateY,
                                   float scale, float rotation, bool flipX, bool flipY) {
    // CPU port of MetalRenderer's transformTexture kernel (MetalRenderer.mm:2053-2091).
    // Full affine: centered UV, optional flip, inverse rotation, divide by
    // scale, subtract normalized translate, bilinear sample with transparent-
    // out-of-bounds. UV formula matches MSL: `(gid + 0.5) / size` -- pixel
    // centers, not corners. Identity transform on `FF 00 00 FF` at (0,0)
    // must round-trip to `FF 00 00 FF`, not `40 00 00 40` (the corner-
    // sampling bug fixed alongside Mac in #239 stage 1 / #240).
    // Operates in PREMULTIPLIED space — bilinear interpolation of premul
    // values is the correct alpha-weighted mix.
    //
    // `rotation` is in DEGREES (matches Mac and the production node UI's
    // "Rotation angle in degrees" contract). Convert to radians internally.
    if (!texture) return nullptr;
    auto* src = static_cast<ID2D1Bitmap1*>(texture);
    D2D1_SIZE_U size = src->GetPixelSize();
    const int w = static_cast<int>(size.width);
    const int h = static_cast<int>(size.height);
    if (w <= 0 || h <= 0) return nullptr;

    // Compute path (#162): GPU affine warp, CPU fallback below.
    {
        // #574: allocate at the input's format so a 16F chain survives.
        ID2D1Bitmap1* outCompute = AllocComputeBitmap(
            w, h, D2D1_ALPHA_MODE_PREMULTIPLIED, ComputeFormatMatchingInput(src));
        // Outside the source reads transparent: Metal's ClampToZero (#239).
        D3D11_SAMPLER_DESC sd = {};
        sd.Filter = D3D11_FILTER_MIN_MAG_MIP_LINEAR;
        sd.AddressU = sd.AddressV = sd.AddressW = D3D11_TEXTURE_ADDRESS_BORDER;
        sd.MaxLOD = D3D11_FLOAT32_MAX;
        ComPtr<ID3D11SamplerState> border;
        if (_d3dDevice) _d3dDevice->CreateSamplerState(&sd, border.GetAddressOf());
        // `rotation` is degrees (node UI contract); the kernel takes radians, as Metal.
        // 0 divides: it draws as 1, as the CPU path below and Metal (#1199).
        const ApplyTransformParams params{ .translateX = translateX, .translateY = translateY, .scale = (scale != 0.0f) ? scale : 1.0f,
                                           .rotation = rotation * 3.14159265358979f / 180.0f,
                                           .flipX = flipX ? 1 : 0, .flipY = flipY ? 1 : 0,
                                           .width = uint32_t(w), .height = uint32_t(h) };
        if (outCompute && border &&
            RunCompute({ .hlsl = kApplyTransformHLSL, .entry = "csApplyTransform", .out = { outCompute }, .in = { src },
                         .samplers = { border.Get() } },
                       params, w, h)) {
            return outCompute;
        }
        if (outCompute) outCompute->Release();
    }

    std::vector<uint8_t> in(static_cast<size_t>(w) * h * 4);
    if (!ReadTextureData(texture, w, h, in.data())) return nullptr;

    const float safeScale = (scale != 0.0f) ? scale : 1.0f;
    const float invScale = 1.0f / safeScale;
    const float radians = rotation * 3.14159265358979f / 180.0f;
    const float cosR = std::cos(-radians);
    const float sinR = std::sin(-radians);
    const float invW = 1.0f / static_cast<float>(w);
    const float invH = 1.0f / static_cast<float>(h);

    std::vector<uint8_t> out(in.size());
    for (int y = 0; y < h; ++y) {
        for (int x = 0; x < w; ++x) {
            float u = (static_cast<float>(x) + 0.5f) * invW - 0.5f;
            float v = (static_cast<float>(y) + 0.5f) * invH - 0.5f;
            if (flipX) u = -u;
            if (flipY) v = -v;
            const float ru = u * cosR - v * sinR;
            const float rv = u * sinR + v * cosR;
            const float su = ru * invScale - translateX * invW + 0.5f;
            const float sv = rv * invScale - translateY * invH + 0.5f;
            const int di = (y * w + x) * 4;
            if (su < 0.0f || su > 1.0f || sv < 0.0f || sv > 1.0f) {
                out[di + 0] = out[di + 1] = out[di + 2] = out[di + 3] = 0;
            } else {
                BilinearSampleRGBA(in.data(), w, h, su, sv, &out[di]);
            }
        }
    }

    ID2D1Bitmap1* bm = AllocBitmap(_d2dContext.Get(), w, h);
    if (!bm) return nullptr;
    if (!UploadPremulRGBA(bm, out.data(), w, h)) { bm->Release(); return nullptr; }
    return bm;
}

void* D2DRenderer::ApplyCrop(void* texture, float left, float top, float right, float bottom,
                              int& outWidth, int& outHeight) {
    if (!texture) return nullptr;
    auto* src = static_cast<ID2D1Bitmap1*>(texture);
    D2D1_SIZE_U size = src->GetPixelSize();
    const int srcW = static_cast<int>(size.width);
    const int srcH = static_cast<int>(size.height);
    if (srcW <= 0 || srcH <= 0) return nullptr;

    // Clamp normalized coords (matches MetalRenderer::ApplyCrop).
    const float l = std::max(0.0f, std::min(1.0f, left));
    const float t = std::max(0.0f, std::min(1.0f, top));
    const float r = std::max(0.0f, std::min(1.0f, right));
    const float b = std::max(0.0f, std::min(1.0f, bottom));
    if (r <= l || b <= t) return nullptr;

    const CropPixels crop = CropToPixels(l, t, r, b, srcW, srcH);
    const int srcX = crop.x;
    const int srcY = crop.y;
    const int cropW = crop.width;
    const int cropH = crop.height;

    // GPU compute path.
    // #574: allocate at the input's format so a 16F chain survives.
    ID2D1Bitmap1* outCompute = AllocComputeBitmap(
        cropW, cropH, D2D1_ALPHA_MODE_PREMULTIPLIED, ComputeFormatMatchingInput(src));
    // RGBA8 or a float format: the kernel is a typed float4 Load -> store, so a
    // 16F/32F source crops in place (#574). Not BGRA8: its SRV reads B, G, R, A
    // and the RGBA8 UAV would store them swapped.
    const DXGI_FORMAT cropSrcFormat = src->GetPixelFormat().format;
    const bool cropOnGpu = cropSrcFormat == DXGI_FORMAT_R8G8B8A8_UNORM ||
                           cropSrcFormat == DXGI_FORMAT_R16G16B16A16_FLOAT ||
                           cropSrcFormat == DXGI_FORMAT_R32G32B32A32_FLOAT;
    const ApplyCropParams params{ .srcX = srcX, .srcY = srcY, .srcWidth = uint32_t(srcW), .srcHeight = uint32_t(srcH),
                                  .dstWidth = uint32_t(cropW), .dstHeight = uint32_t(cropH) };
    if (outCompute && cropOnGpu &&
        RunCompute({ .hlsl = kApplyCropHLSL, .entry = "csApplyCrop", .out = { outCompute }, .in = { src } },
                   params, cropW, cropH)) {
        outWidth = cropW;
        outHeight = cropH;
        return outCompute;
    }
    if (outCompute) {
        outCompute->Release();
        outCompute = nullptr;
    }

    // CPU fallback — mirrors MSL applyCrop. `ReadTextureData` returns raw
    // stored bytes (premultiplied-RGBA after the BGRA-source channel swap)
    // and the output is `AllocComputeBitmap` (RGBA8 PREMUL) too, so a
    // direct `CopyFromMemory` is byte-correct without going through
    // `UploadRGBA` — that helper expects STRAIGHT input and would
    // re-premultiply, darkening every semi-transparent pixel.
    std::vector<uint8_t> in(static_cast<size_t>(srcW) * srcH * 4);
    if (!ReadTextureData(texture, srcW, srcH, in.data())) return nullptr;

    std::vector<uint8_t> out(static_cast<size_t>(cropW) * cropH * 4);
    for (int y = 0; y < cropH; ++y) {
        for (int x = 0; x < cropW; ++x) {
            const int sx = std::min(srcX + x, srcW - 1);
            const int sy = std::min(srcY + y, srcH - 1);
            const int dstIdx = (y * cropW + x) * 4;
            const int srcIdx = (sy * srcW + sx) * 4;
            out[dstIdx + 0] = in[srcIdx + 0];
            out[dstIdx + 1] = in[srcIdx + 1];
            out[dstIdx + 2] = in[srcIdx + 2];
            out[dstIdx + 3] = in[srcIdx + 3];
        }
    }
    ID2D1Bitmap1* bm = AllocComputeBitmap(cropW, cropH);
    if (!bm) return nullptr;
    D2D1_RECT_U rect = { 0, 0, static_cast<UINT32>(cropW), static_cast<UINT32>(cropH) };
    if (FAILED(bm->CopyFromMemory(&rect, out.data(),
                                   static_cast<UINT32>(cropW * 4)))) {
        bm->Release();
        return nullptr;
    }
    outWidth = cropW;
    outHeight = cropH;
    return bm;
}

void* D2DRenderer::CropExtendTexture(void* texture, int newWidth, int newHeight,
                                       int offsetX, int offsetY,
                                       int& outWidth, int& outHeight) {
    // CPU crop/extend (mirrors the MSL cropExtend kernel): allocate a new
    // newWidth x newHeight texture and place the source at (offsetX, offsetY) -
    // output(x, y) = source(x - offsetX, y - offsetY) inside the source bounds,
    // transparent elsewhere. Used by the crop / canvas-resize image-action
    // (#333). Was a nullptr stub -> the anchored-extend e2e failed on Windows.
    if (!texture) return nullptr;
    auto* src = static_cast<ID2D1Bitmap1*>(texture);
    D2D1_SIZE_U size = src->GetPixelSize();
    const int sw = static_cast<int>(size.width);
    const int sh = static_cast<int>(size.height);
    if (sw <= 0 || sh <= 0) return nullptr;

    const int dstW = std::max(1, newWidth);
    const int dstH = std::max(1, newHeight);

    std::vector<uint8_t> srcRGBA(static_cast<size_t>(sw) * sh * 4);
    if (!ReadTextureData(texture, sw, sh, srcRGBA.data())) return nullptr;

    std::vector<uint8_t> outRGBA(static_cast<size_t>(dstW) * dstH * 4, 0);  // transparent fill
    for (int y = 0; y < dstH; ++y) {
        const int syp = y - offsetY;
        if (syp < 0 || syp >= sh) continue;
        for (int x = 0; x < dstW; ++x) {
            const int sxp = x - offsetX;
            if (sxp < 0 || sxp >= sw) continue;
            const int srcIdx = (syp * sw + sxp) * 4;
            const int dstIdx = (y * dstW + x) * 4;
            outRGBA[dstIdx + 0] = srcRGBA[srcIdx + 0];
            outRGBA[dstIdx + 1] = srcRGBA[srcIdx + 1];
            outRGBA[dstIdx + 2] = srcRGBA[srcIdx + 2];
            outRGBA[dstIdx + 3] = srcRGBA[srcIdx + 3];
        }
    }
    ID2D1Bitmap1* out = AllocBitmap(_d2dContext.Get(), dstW, dstH);
    if (!out) return nullptr;
    // Copy premul bytes verbatim (a pure move preserves the premul relationship;
    // UploadRGBA would re-premultiply and darken semi-transparent pixels).
    if (!UploadPremulRGBA(out, outRGBA.data(), dstW, dstH)) {
        out->Release();
        return nullptr;
    }
    outWidth = dstW;
    outHeight = dstH;
    return out;
}

void D2DRenderer::BrushSmudge(void* texture, float curX, float curY,
                                float prevX, float prevY,
                                float radius, float hardness,
                                float strength, float opacity,
                                void* maskTex) {
    // Mirrors the MSL `brushSmudge` kernel: for each pixel within a
    // circular dab at (curX, curY), sample the texture at the same
    // offset from (prevX, prevY) and lerp the existing pixel toward
    // the sample. Reads and writes the same texture — the WithReadback
    // copy isolates the read source from the write so the kernel-style
    // "previous state" semantics still hold (Mac dispatches must be
    // serialised; the CPU path is naturally so).
    if (!texture || radius <= 0.0f) return;

    // GPU path first. The CPU fallback below is a FULL-canvas readback +
    // two full-canvas buffer copies + full-canvas upload PER DAB — it was
    // measured at 7.0 ms/dab at 1024² (vs 5 µs/dab for a batched normal
    // dab) and made smudge unusable on Windows. See the perf review under
    // #503 (WIN-P0-SMUDGE). Keep the CPU path only as the fallback
    // for non-UAV-capable / BGRA8 bitmaps.
    if (TryComputeBrushSmudge(static_cast<ID2D1Bitmap1*>(texture),
                              static_cast<ID2D1Bitmap1*>(maskTex),
                              curX, curY, prevX, prevY,
                              radius, hardness, strength, opacity)) {
        return;
    }

    std::vector<uint8_t> maskRGBA;
    int maskW = 0, maskH = 0;
    if (maskTex) {
        auto* mTex = static_cast<ID2D1Bitmap1*>(maskTex);
        D2D1_SIZE_U ms = mTex->GetPixelSize();
        maskW = static_cast<int>(ms.width);
        maskH = static_cast<int>(ms.height);
        maskRGBA.assign(static_cast<size_t>(maskW) * maskH * 4, 0);
        ReadTextureData(maskTex, maskW, maskH, maskRGBA.data());
    }

    const float effOpacity = std::max(0.0f, std::min(1.0f, opacity));
    const float effStrength = std::max(0.0f, std::min(1.0f, strength));
    const float effHardness = std::max(0.0f, std::min(1.0f, hardness));

    WithReadback(_d2dContext.Get(), texture, [&](uint8_t* rgba, int w, int h) {
        // Snapshot the source side so writes inside the dab don't leak
        // into reads from earlier pixels in the same loop.
        std::vector<uint8_t> srcRGBA(rgba, rgba + static_cast<size_t>(w) * h * 4);

        const int x0 = static_cast<int>(std::floor(curX - radius));
        const int y0 = static_cast<int>(std::floor(curY - radius));
        const int x1 = static_cast<int>(std::ceil(curX + radius));
        const int y1 = static_cast<int>(std::ceil(curY + radius));
        const float r2 = radius * radius;

        for (int py = std::max(0, y0); py < std::min(h, y1); ++py) {
            for (int px = std::max(0, x0); px < std::min(w, x1); ++px) {
                const float dx = static_cast<float>(px) - curX;
                const float dy = static_cast<float>(py) - curY;
                const float d2 = dx*dx + dy*dy;
                if (d2 > r2) continue;
                const float dist = std::sqrt(d2);
                const float innerR = radius * effHardness;
                float falloff;
                if (dist <= innerR) {
                    falloff = 1.0f;
                } else if (radius - innerR <= 0.0f) {
                    falloff = (dist >= radius) ? 0.0f : 1.0f;
                } else {
                    falloff = 1.0f - (dist - innerR) / (radius - innerR);
                }

                // Source sample at the same offset from prev centre.
                const int sxp = static_cast<int>(std::floor(prevX + dx));
                const int syp = static_cast<int>(std::floor(prevY + dy));
                const int csx = std::max(0, std::min(w - 1, sxp));
                const int csy = std::max(0, std::min(h - 1, syp));

                const size_t sIdx = (static_cast<size_t>(csy) * w + csx) * 4;
                const size_t dIdx = (static_cast<size_t>(py) * w + px) * 4;
                float sr = srcRGBA[sIdx + 0] / 255.0f;
                float sg = srcRGBA[sIdx + 1] / 255.0f;
                float sb = srcRGBA[sIdx + 2] / 255.0f;
                float sa = srcRGBA[sIdx + 3] / 255.0f;
                const float er = rgba[dIdx + 0] / 255.0f;
                const float eg = rgba[dIdx + 1] / 255.0f;
                const float eb = rgba[dIdx + 2] / 255.0f;
                const float ea = rgba[dIdx + 3] / 255.0f;

                float blendAmount = std::max(0.0f, std::min(1.0f,
                                                effStrength * effOpacity * falloff));

                if (!maskRGBA.empty() && maskW > 0 && maskH > 0) {
                    const int mxd = std::min(maskW - 1, std::max(0, px));
                    const int myd = std::min(maskH - 1, std::max(0, py));
                    const int mxs = std::min(maskW - 1, std::max(0, csx));
                    const int mys = std::min(maskH - 1, std::max(0, csy));
                    const float destMask = maskRGBA[(myd * maskW + mxd) * 4] / 255.0f;
                    const float srcMask  = maskRGBA[(mys * maskW + mxs) * 4] / 255.0f;
                    // Lerp sampled toward existing as srcMask falls off.
                    sr = er + (sr - er) * srcMask;
                    sg = eg + (sg - eg) * srcMask;
                    sb = eb + (sb - eb) * srcMask;
                    sa = ea + (sa - ea) * srcMask;
                    blendAmount *= destMask;
                }

                const float outR = er * (1.0f - blendAmount) + sr * blendAmount;
                const float outG = eg * (1.0f - blendAmount) + sg * blendAmount;
                const float outB = eb * (1.0f - blendAmount) + sb * blendAmount;
                const float outA = ea * (1.0f - blendAmount) + sa * blendAmount;

                auto toU8 = [](float v) -> uint8_t {
                    int iv = static_cast<int>(std::max(0.0f, std::min(1.0f, v)) * 255.0f + 0.5f);
                    return static_cast<uint8_t>(iv);
                };
                rgba[dIdx + 0] = toU8(outR);
                rgba[dIdx + 1] = toU8(outG);
                rgba[dIdx + 2] = toU8(outB);
                rgba[dIdx + 3] = toU8(outA);
            }
        }
    });
}

// =========================================================================
// Retouch CPU fallbacks: Clone / Heal / Poisson / Blur (#334)
//
// Ported from MetalRenderer's brushClone / brushHeal / poissonHealStep
// kernels + BlurTexture. Same straight-RGBA WithReadback discipline as
// BrushSmudge: the destination round-trips through WithReadback (straight in
// the callback, re-premultiplied on upload); read-only source / blurred /
// snapshot textures come in straight via ReadStraightRGBA. For opaque content
// straight == premul, so these match the Metal kernels byte-for-byte (modulo
// rounding); semi-transparent parity is not yet pinned by a fixture (#226).
// HLSL compute ports are tracked under #162.
// =========================================================================

namespace {

// Smoothstep matching MSL's builtin (used by the clone/heal falloff). Distinct
// from BrushSmudge's simpler linear falloff — clone/heal in MetalRenderer use
// smoothstep, so we must too for parity.
inline float SmoothStep01(float e0, float e1, float x) {
    float t = (e1 - e0 != 0.0f) ? (x - e0) / (e1 - e0) : 0.0f;
    t = t < 0.0f ? 0.0f : (t > 1.0f ? 1.0f : t);
    return t * t * (3.0f - 2.0f * t);
}

// Read any D2D bitmap into a CPU buffer of STRAIGHT RGBA (un-premultiplied,
// RGBA channel order regardless of BGRA/RGBA storage). Mirrors the read half
// of WithReadback; lets the retouch ops bring their read-only source textures
// into the same straight space the WithReadback destination callback uses.
bool ReadStraightRGBA(ID2D1DeviceContext* ctx, void* texture,
                      std::vector<uint8_t>& out, int& outW, int& outH) {
    if (!ctx || !texture) return false;
    auto* src = static_cast<ID2D1Bitmap1*>(texture);
    D2D1_SIZE_U size = src->GetPixelSize();
    if (size.width == 0 || size.height == 0) return false;
    const D2D1_PIXEL_FORMAT fmt = src->GetPixelFormat();
    const bool isBGRA = (fmt.format == DXGI_FORMAT_B8G8R8A8_UNORM);
    const bool isPremul = (fmt.alphaMode == D2D1_ALPHA_MODE_PREMULTIPLIED);

    D2D1_BITMAP_PROPERTIES1 props = {};
    props.pixelFormat = fmt;
    props.dpiX = 96.0f;
    props.dpiY = 96.0f;
    props.bitmapOptions = D2D1_BITMAP_OPTIONS_CPU_READ | D2D1_BITMAP_OPTIONS_CANNOT_DRAW;
    Microsoft::WRL::ComPtr<ID2D1Bitmap1> readBmp;
    if (FAILED(ctx->CreateBitmap(size, nullptr, 0, props, &readBmp))) return false;
    D2D1_POINT_2U origin = {0, 0};
    if (FAILED(readBmp->CopyFromBitmap(&origin, src, nullptr))) return false;
    D2D1_MAPPED_RECT mapped;
    if (FAILED(readBmp->Map(D2D1_MAP_OPTIONS_READ, &mapped))) return false;

    const int w = static_cast<int>(size.width);
    const int h = static_cast<int>(size.height);
    out.assign(static_cast<size_t>(w) * h * 4, 0);
    for (int y = 0; y < h; ++y) {
        const uint8_t* srcRow = mapped.bits + static_cast<size_t>(y) * mapped.pitch;
        uint8_t* dstRow = out.data() + static_cast<size_t>(y) * w * 4;
        for (int x = 0; x < w; ++x) {
            uint8_t c0 = srcRow[x*4+0], c1 = srcRow[x*4+1], c2 = srcRow[x*4+2], a = srcRow[x*4+3];
            uint8_t r = isBGRA ? c2 : c0;
            uint8_t g = c1;
            uint8_t b = isBGRA ? c0 : c2;
            if (isPremul && a != 0 && a != 255) {
                auto unpre = [a](uint8_t c) -> uint8_t {
                    int v = (c * 255 + a / 2) / a;
                    return static_cast<uint8_t>(v > 255 ? 255 : v);
                };
                r = unpre(r); g = unpre(g); b = unpre(b);
            }
            dstRow[x*4+0] = r; dstRow[x*4+1] = g; dstRow[x*4+2] = b; dstRow[x*4+3] = a;
        }
    }
    readBmp->Unmap();
    outW = w; outH = h;
    return true;
}

inline uint8_t LerpToU8(float existing, float other, float t) {
    const float o = existing * (1.0f - t) + other * t;
    int iv = static_cast<int>((o < 0.0f ? 0.0f : (o > 1.0f ? 1.0f : o)) * 255.0f + 0.5f);
    return static_cast<uint8_t>(iv);
}

// =====================================================================
// HLSL compute kernels — the GPU-first path for the retouch ops. Direct
// ports of MetalRenderer's brushClone / brushHeal / poissonHealStep /
// separableGaussianBlur. Canvas is PREMULTIPLIED RGBA8 (UAV); colour
// sources are RGBA8 SRVs so .Load channel order is correct. Concatenated
// with kUNORMRoundHLSL where banker's rounding is needed (clone/heal, to
// match BrushStamp's convergence); blur/poisson let the typed-UAV store
// round (matches Metal's intermediate textures). All scalar cbuffer
// fields -> tight 4-byte packing, identical to the C++ structs (sizes
// asserted to a 16-byte multiple).
// =====================================================================

// Smudge writes the canvas through a UAV and reads its source sample from
// `SourceTex`, the source rect the host copied before the dispatch (#780),
// as the MSL kernel does. Reading the source off the UAV itself raced: thread
// order within a dispatch is unspecified on both APIs, so a thread could see
// a pixel another thread of the same dispatch had or had not smudged yet.
// `existing` is read only by the thread that writes it. The Windows CPU
// fallback snapshots the whole canvas, the same pre-dab semantics.
constexpr const char* kBrushSmudgeHLSL = R"hlsl(
RWTexture2D<float4> Canvas    : register(u0);
Texture2D<float4>   MaskTex   : register(t0);
Texture2D<float4>   SourceTex : register(t1);

cbuffer Params : register(b0) {
    float CurX, CurY;
    float PrevX, PrevY;
    float Radius;
    float Hardness;
    float Strength;
    float Opacity;
    uint  Width, Height;
    int   OriginX, OriginY;
    uint  HasMask;
    int   SrcOriginX, SrcOriginY;   // canvas position of SourceTex's (0,0)
    uint  _pad2;
};

[numthreads(8, 8, 1)]
void csBrushSmudge(uint3 gid : SV_DispatchThreadID) {
    uint2 texCoord = uint2(gid.x + uint(OriginX), gid.y + uint(OriginY));
    if (texCoord.x >= Width || texCoord.y >= Height) return;

    float2 pos = float2(texCoord) + 0.5;
    float2 cur = float2(CurX, CurY);
    float2 delta = pos - cur;
    float dist = length(delta);
    if (dist > Radius) return;

    // Hardness falloff (matches brushStamp / brushClone).
    float t = dist / Radius;
    float falloffWidth = max(1.0 - Hardness, 0.001);
    float shape = 1.0 - smoothstep(0.0, 1.0, saturate((t - Hardness) / falloffWidth));
    float pixelWidth = 1.0 / max(Radius, 1.0);
    float aa = 1.0 - smoothstep(1.0 - pixelWidth, 1.0, t);
    float falloff = shape * aa;

    // Source sample at the same offset from the PREVIOUS dab centre — this
    // is what drags pixels along the stroke.
    float2 srcPos = float2(PrevX, PrevY) + delta;
    int2 srcCoord = int2(floor(srcPos));
    srcCoord.x = clamp(srcCoord.x, 0, int(Width) - 1);
    srcCoord.y = clamp(srcCoord.y, 0, int(Height) - 1);
    float4 sampled  = SourceTex.Load(int3(srcCoord - int2(SrcOriginX, SrcOriginY), 0));
    float4 existing = Canvas[texCoord];

    float blendAmount = saturate(Strength * Opacity * falloff);

    // Selection mask clips BOTH sides (see MetalRenderer.mm's brushSmudge):
    // the write side so outside-selection pixels are untouched, and the
    // source side so smudge inside a selection can't drag in pixels from
    // outside it.
    if (HasMask != 0u) {
        float destMask = MaskTex.Load(int3(int(texCoord.x), int(texCoord.y), 0)).r;
        float srcMask  = MaskTex.Load(int3(srcCoord, 0)).r;
        sampled = lerp(existing, sampled, srcMask);
        blendAmount *= destMask;
    }

    float4 result = existing * (1.0 - blendAmount) + sampled * blendAmount;
    Canvas[texCoord] = roundHalfUpUNORM(result);
}
)hlsl";

constexpr const char* kBrushCloneHLSL = R"hlsl(
RWTexture2D<float4> Canvas    : register(u0);
Texture2D<float4>   SourceTex : register(t0);
Texture2D<float4>   MaskTex   : register(t1);

cbuffer Params : register(b0) {
    float CurX, CurY;
    float OffX, OffY;
    float Radius;
    float Hardness;
    float Opacity;
    uint  Width, Height;
    uint  SrcWidth, SrcHeight;
    int   OriginX, OriginY;
    uint  HasMask;
    uint  _pad0, _pad1;
};

[numthreads(8, 8, 1)]
void csBrushClone(uint3 gid : SV_DispatchThreadID) {
    uint2 texCoord = uint2(gid.x + uint(OriginX), gid.y + uint(OriginY));
    if (texCoord.x >= Width || texCoord.y >= Height) return;

    float2 pos = float2(texCoord) + 0.5;
    float dist = length(pos - float2(CurX, CurY));
    if (dist > Radius) return;

    float t = dist / Radius;
    float falloffWidth = max(1.0 - Hardness, 0.001);
    float shape = 1.0 - smoothstep(0.0, 1.0, saturate((t - Hardness) / falloffWidth));
    float pixelWidth = 1.0 / max(Radius, 1.0);
    float aa = 1.0 - smoothstep(1.0 - pixelWidth, 1.0, t);
    float falloff = shape * aa;

    float2 srcPos = pos - float2(OffX, OffY);
    int2 srcCoord = int2(floor(srcPos));
    srcCoord.x = clamp(srcCoord.x, 0, int(SrcWidth) - 1);
    srcCoord.y = clamp(srcCoord.y, 0, int(SrcHeight) - 1);
    float4 sampled  = SourceTex.Load(int3(srcCoord, 0));
    float4 existing = Canvas[texCoord];

    float blendAmount = saturate(Opacity * falloff);
    if (HasMask != 0u) {
        blendAmount *= MaskTex.Load(int3(int(texCoord.x), int(texCoord.y), 0)).r;
    }

    float4 result = existing * (1.0 - blendAmount) + sampled * blendAmount;
    Canvas[texCoord] = roundHalfUpUNORM(result);
}
)hlsl";

constexpr const char* kBrushHealHLSL = R"hlsl(
RWTexture2D<float4> Canvas     : register(u0);
Texture2D<float4>   SourceTex  : register(t0);
Texture2D<float4>   BlurredTex : register(t1);
Texture2D<float4>   MaskTex    : register(t2);

cbuffer Params : register(b0) {
    float CurX, CurY;
    float OffX, OffY;
    float Radius;
    float Hardness;
    float Opacity;
    uint  Width, Height;
    uint  SrcWidth, SrcHeight;
    int   OriginX, OriginY;
    uint  HasMask;
    uint  _pad0, _pad1;
};

[numthreads(8, 8, 1)]
void csBrushHeal(uint3 gid : SV_DispatchThreadID) {
    uint2 texCoord = uint2(gid.x + uint(OriginX), gid.y + uint(OriginY));
    if (texCoord.x >= Width || texCoord.y >= Height) return;

    float2 pos = float2(texCoord) + 0.5;
    float dist = length(pos - float2(CurX, CurY));
    if (dist > Radius) return;

    float t = dist / Radius;
    float falloffWidth = max(1.0 - Hardness, 0.001);
    float shape = 1.0 - smoothstep(0.0, 1.0, saturate((t - Hardness) / falloffWidth));
    float pixelWidth = 1.0 / max(Radius, 1.0);
    float aa = 1.0 - smoothstep(1.0 - pixelWidth, 1.0, t);
    float falloff = shape * aa;

    float2 srcPos = pos - float2(OffX, OffY);
    int2 srcCoord = int2(floor(srcPos));
    srcCoord.x = clamp(srcCoord.x, 0, int(SrcWidth) - 1);
    srcCoord.y = clamp(srcCoord.y, 0, int(SrcHeight) - 1);
    int2 dstCoord = int2(int(texCoord.x), int(texCoord.y));
    dstCoord.x = clamp(dstCoord.x, 0, int(SrcWidth) - 1);
    dstCoord.y = clamp(dstCoord.y, 0, int(SrcHeight) - 1);

    float4 sharp  = SourceTex.Load(int3(srcCoord, 0));
    float4 loSrc  = BlurredTex.Load(int3(srcCoord, 0));
    float4 loDest = BlurredTex.Load(int3(dstCoord, 0));
    float4 existing = Canvas[texCoord];

    float4 healed = saturate(sharp - loSrc + loDest);
    healed.a = sharp.a;

    float blendAmount = saturate(Opacity * falloff);
    if (HasMask != 0u) {
        blendAmount *= MaskTex.Load(int3(int(texCoord.x), int(texCoord.y), 0)).r;
    }

    float4 result = existing * (1.0 - blendAmount) + healed * blendAmount;
    Canvas[texCoord] = roundHalfUpUNORM(result);
}
)hlsl";

constexpr const char* kPoissonHealHLSL = R"hlsl(
RWTexture2D<float4> OutTex   : register(u0);
Texture2D<float4>   PrevTex  : register(t0);
Texture2D<float4>   Snapshot : register(t1);

cbuffer Params : register(b0) {
    float OffX, OffY;
    int   X0, Y0, X1, Y1;
    uint  Width, Height;
};

[numthreads(8, 8, 1)]
void csPoissonHeal(uint3 gid : SV_DispatchThreadID) {
    int x = int(gid.x) + X0;
    int y = int(gid.y) + Y0;
    if (x > X1 || y > Y1) return;
    int2 p = int2(x, y);

    bool interior = (x > X0 && x < X1 && y > Y0 && y < Y1);
    if (!interior) {
        OutTex[uint2(p)] = Snapshot.Load(int3(p, 0));
        return;
    }

    int W = int(Width), H = int(Height);
    int sx = x - int(OffX);
    int sy = y - int(OffY);
    float4 sC = Snapshot.Load(int3(clamp(sx,   0, W - 1), clamp(sy,   0, H - 1), 0));
    float4 sL = Snapshot.Load(int3(clamp(sx-1, 0, W - 1), clamp(sy,   0, H - 1), 0));
    float4 sR = Snapshot.Load(int3(clamp(sx+1, 0, W - 1), clamp(sy,   0, H - 1), 0));
    float4 sU = Snapshot.Load(int3(clamp(sx,   0, W - 1), clamp(sy-1, 0, H - 1), 0));
    float4 sD = Snapshot.Load(int3(clamp(sx,   0, W - 1), clamp(sy+1, 0, H - 1), 0));
    float4 lapG = 4.0 * sC - sL - sR - sU - sD;

    float4 fL = PrevTex.Load(int3(x - 1, y, 0));
    float4 fR = PrevTex.Load(int3(x + 1, y, 0));
    float4 fU = PrevTex.Load(int3(x, y - 1, 0));
    float4 fD = PrevTex.Load(int3(x, y + 1, 0));

    float4 res = (fL + fR + fU + fD + lapG) * 0.25;
    res = saturate(res);
    res.a = Snapshot.Load(int3(p, 0)).a;
    OutTex[uint2(p)] = res;
}
)hlsl";

struct BrushSmudgeParams {
    float curX, curY;
    float prevX, prevY;
    float radius;
    float hardness;
    float strength;
    float opacity;
    uint32_t width, height;
    int32_t originX, originY;
    uint32_t hasMask;
    int32_t srcOriginX, srcOriginY;
    uint32_t _pad2;
};
static_assert(sizeof(BrushSmudgeParams) % 16 == 0,
              "BrushSmudgeParams must be 16-byte aligned for cbuffer upload");

// =====================================================================
// Wet-mix dab (Brush node Wet Mix: Pull / Dilution / Charge / Blur).
// Twin of MetalRenderer.mm's `brushStampWet` — read that kernel's header
// comment for the model. Per pixel of the footprint: soften (box read of
// the neighbourhood), pull (drag from the same offset off the PREVIOUS dab
// centre), deposit (brush colour by the stroke-layer coverage rules, with
// `Coverage.a` standing in for the transparent buffer's `existing.a`).
// Reads AND writes the wet buffer through one UAV exactly like csBrushSmudge;
// the footprint maths is line-for-line csBrushStamp / csBrushStampTextured.
// Both u0 / u1 are RGBA16F on the normal path (8-bit only if the backend had
// no 16F), hence the per-target quantize flags (#574).
// =====================================================================
constexpr const char* kBrushStampWetHLSL = R"hlsl(
RWTexture2D<float4> Wet        : register(u0);   // the dragged canvas (wetBase)
RWTexture2D<float4> DepositTex : register(u1);   // the transparent stroke buffer
RWTexture2D<float4> PickupBuf : register(u2);
// #682: the opaque-reference load of PickupBuf (.r), see MetalRenderer.mm.
// Read and written only at this thread's own texel, so no snapshot.
RWTexture2D<float4> PickupRef : register(u3);
Texture2D<float4>   ShapeTex : register(t0);
Texture2D<float4>   MaskTex  : register(t1);
Texture2D<float4>   GrainTex : register(t2);
// Pre-dab read-only snapshots of Wet / DepositTex / PickupBuf. The
// neighbourhood taps (blur box, pickup average) read these, never the live
// UAVs above: a tap reading a neighbour another thread is writing in the same
// dispatch races on scheduling (stable on Apple lockstep, +-2/3 on D3D11).
// The host CopySubresourceRegion's the dab region into them before Dispatch.
Texture2D<float4>   WetSnap    : register(t3);
Texture2D<float4>   DepSnap    : register(t4);
Texture2D<float4>   PickupSnap : register(t5);
SamplerState        ShapeSampler : register(s0);
SamplerState        GrainSampler : register(s1);

cbuffer Params : register(b0) {
    float CenterX, CenterY;
    float PrevX, PrevY;
    float Radius;
    float Rotation;
    float Hardness;
    float ColorR, ColorG, ColorB, ColorA;
    float Opacity;
    float Pull;
    float StampStrength;
    float Pickup;
    float Fresh;
    float Deposit;
    float StrokeOpacity;
    float BlurRadius;
    int   BufSize;
    int   BufOriginX, BufOriginY;
    int   RenderingMode;
    float Buildup;
    float Roundness;
    uint  FlipX, FlipY;
    uint  HasPrev;
    uint  HasShape;
    uint  ShapeW, ShapeH;
    uint  HasGrain;
    uint  GrainW, GrainH;
    float GrainDepth;
    float GrainScale;
    int   GrainMode;
    float Grade;
    uint  GrainApply;
    float GrainDetail;
    float GrainDepthMin;
    float GrainOffsetX, GrainOffsetY;
    uint  HasMask;
    uint  Width, Height;
    int   OriginX, OriginY;
    uint  QuantizeWet8;
    uint  QuantizeCov8;
    float GrainMovement;
    uint  _pad1;
};

// The stroke-layer alpha rules of compositeStrokeLayer applied to the wet
// stroke's coverage channel. Returns the new coverage.
float wetCoverageStep(float cov, float stampAlpha, float ceilAlpha,
                      float depositAlpha, int renderingMode, float pressure) {
    if (renderingMode < 4) {
        float boost = 1.0 + float(renderingMode) * 0.15;
        float newCov = max(cov, min(1.0, stampAlpha * boost));
        if (depositAlpha > 0.0) {
            float target = max(cov, min(1.0, ceilAlpha * boost));
            float accum = min(cov + min(1.0, depositAlpha * boost) * (1.0 - cov), target);
            newCov = max(newCov, accum);
        }
        return newCov;
    }
    float a = clamp(stampAlpha, 0.0, 1.0);
    float maxA = max(cov, a);
    float overA = a + cov * (1.0 - a);
    float k = (renderingMode == 5)
        ? smoothstep(0.30, 0.80, pressure)
        : smoothstep(0.40, 0.85, pressure);
    return lerp(maxA, overA, k);
}

// Read the pre-dab snapshots, never the live UAVs (see the register block).
float4 wetReadClamped(int2 c) {
    c.x = clamp(c.x, 0, int(Width) - 1);
    c.y = clamp(c.y, 0, int(Height) - 1);
    return WetSnap[uint2(c)];
}

float4 depReadClamped(int2 c) {
    c.x = clamp(c.x, 0, int(Width) - 1);
    c.y = clamp(c.y, 0, int(Height) - 1);
    return DepSnap[uint2(c)];
}

// Soft box average of radius `rad` px: 9x9 taps whose stride grows with
// the radius (see MetalRenderer.mm). `which` 0 = Wet, 1 = DepositTex.
float4 wetSampleBox(int2 c, float rad, int which) {
    int k = min(4, int(ceil(rad)));
    int stride = max(1, int(ceil(rad / 4.0)));
    float4 sum = float4(0.0, 0.0, 0.0, 0.0);
    float wsum = 0.0;
    for (int dy = -k; dy <= k; dy++) {
        for (int dx = -k; dx <= k; dx++) {
            float ring = float(max(abs(dx), abs(dy))) * float(stride);
            float wgt = saturate((rad + 0.5 * float(stride) - ring) / float(stride));
            float4 v = (which == 0) ? wetReadClamped(c + int2(dx, dy) * stride)
                                    : depReadClamped(c + int2(dx, dy) * stride);
            sum += v * wgt;
            wsum += wgt;
        }
    }
    return sum / max(wsum, 1e-5);
}

[numthreads(8, 8, 1)]
void csBrushStampWet(uint3 gid : SV_DispatchThreadID) {
    uint2 texCoord = uint2(gid.x + uint(OriginX), gid.y + uint(OriginY));
    if (texCoord.x >= Width || texCoord.y >= Height) return;

    float2 pos = float2(texCoord) + 0.5;
    float2 center = float2(CenterX, CenterY);
    float2 delta = pos - center;
    if (abs(delta.x) > Radius || abs(delta.y) > Radius) return;

    // Footprint — textured (csBrushStampTextured) or round (csBrushStamp).
    float pixelWidth = 1.0 / max(Radius, 1.0);
    float shapeAlpha = 0.0;
    float aa = 0.0;
    float dist = 0.0;
    if (HasShape != 0u) {
        float cosR = cos(-Rotation);
        float sinR = sin(-Rotation);
        float2 rotated = float2(
            delta.x * cosR - delta.y * sinR,
            delta.x * sinR + delta.y * cosR);
        float2 shaped = float2(rotated.x, rotated.y / max(Roundness, 0.001));
        if (FlipX != 0u) shaped.x = -shaped.x;
        if (FlipY != 0u) shaped.y = -shaped.y;
        float2 uv = shaped / (Radius * 2.0) + 0.5;
        if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return;
        float texelsPerPixel = float(max(ShapeW, ShapeH)) / max(Radius * 2.0, 1.0);
        bool heightField = (HasGrain != 0u && GrainApply == 1u);
        float shapeLod = heightField
            ? max(0.0, log2(texelsPerPixel) + 0.25)
            : max(0.0, log2(texelsPerPixel) - 1.0);
        float duv = 0.25 / max(Radius * 2.0, 1.0);
        shapeAlpha = 0.25 * (
            ShapeTex.SampleLevel(ShapeSampler, uv + float2(-duv, -duv), shapeLod).r +
            ShapeTex.SampleLevel(ShapeSampler, uv + float2( duv, -duv), shapeLod).r +
            ShapeTex.SampleLevel(ShapeSampler, uv + float2(-duv,  duv), shapeLod).r +
            ShapeTex.SampleLevel(ShapeSampler, uv + float2( duv,  duv), shapeLod).r);
        float contrast = 1.0 + Hardness * 9.0;
        shapeAlpha = saturate(pow(shapeAlpha, 1.0 / contrast));
        dist = length(shaped);
        aa = 1.0 - smoothstep(1.0 - pixelWidth, 1.0, dist / Radius);
    } else {
        dist = length(delta);
        if (dist > Radius) return;
        float t = dist / Radius;
        float falloffWidth = max(1.0 - Hardness, 0.001);
        float falloffT = saturate((t - Hardness) / falloffWidth);
        shapeAlpha = 1.0 - smoothstep(0.0, 1.0, falloffT);
        aa = 1.0 - smoothstep(1.0 - pixelWidth, 1.0, t);
    }
    float falloff = shapeAlpha * aa;

    // `existing` = the dragged canvas, `dep` = the stroke's own paint so far
    // (.a is the coverage). The canvas under the brush is over(dep, existing).
    float4 existing = Wet[texCoord];
    float4 dep = DepositTex[texCoord];
    // What was under the brush BEFORE this dab (the pickup reads this, not
    // the dab's own fresh deposit).
    float so = saturate(StrokeOpacity);
    float4 preDab = dep * so + existing * (1.0 - dep.a * so);
    float pen = saturate(Opacity);

    // Grain — same policies as the stamp kernels; the stroke's coverage is
    // the wear the height model reads.
    float grainMul = 1.0;
    bool heightGrain = false;
    float envOpacity = Opacity;
    float depositTex = (HasShape != 0u) ? shapeAlpha : 1.0;
    float stampAlpha = ColorA * Opacity * falloff;
    if (HasGrain != 0u) {
        if (GrainApply == 1u) {
            float g = sampleGrainLod(
                GrainTex, GrainSampler, pos,
                GrainMode, GrainScale, Grade, GrainDetail,
                GrainW, GrainH,
                GrainOffsetX, GrainOffsetY,
                float2(CenterX, CenterY), GrainMovement);
            float lift = 1.8 * pen;
            if (Buildup > 0.0) {
                float bite = pow(hash01(uint2(0u, 0u), CenterX, CenterY),
                                 3.0 / max(Buildup * (0.5 + pen), 0.05));
                float gate = 0.15 + 0.85 * smoothstep(0.0, 0.25, dep.a);
                float biteRadial = 1.0 - saturate(dist / Radius);
                lift += 0.15 * bite * gate * (0.4 + 0.6 * g) * biteRadial * biteRadial;
            }
            float dmin = (GrainDepthMin < 0.0) ? GrainDepth : GrainDepthMin;
            float depth = lerp(GrainDepth, dmin, smoothstep(0.7, 1.0, pen));
            float shapeMask = (HasShape != 0u) ? smoothstep(0.15, 0.45, shapeAlpha) : 1.0;
            grainMul = saturate(lift - (1.0 - g) * depth) * shapeMask;
            stampAlpha = ColorA * ((HasShape != 0u) ? aa : falloff) * grainMul;
            envOpacity = 1.0;
            heightGrain = true;
        } else {
            float g = sampleGrainLod(
                GrainTex, GrainSampler, pos,
                GrainMode, GrainScale, Grade, GrainDetail,
                GrainW, GrainH,
                GrainOffsetX, GrainOffsetY,
                float2(CenterX, CenterY), GrainMovement);
            grainMul = lerp(1.0, g, GrainDepth);
            stampAlpha *= grainMul;
            depositTex *= grainMul;
        }
    }

    float maskMul = 1.0;
    if (HasMask != 0u) {
        maskMul = MaskTex.Load(int3(int(texCoord.x), int(texCoord.y), 0)).r;
    }
    stampAlpha *= maskMul;
    float ceilAlpha = ColorA * envOpacity * ((HasShape != 0u) ? aa : falloff) * maskMul;
    float depositA = 0.0;
    if (Buildup > 0.0 && !heightGrain) {
        depositA = ceilAlpha * max(depositTex, 0.05) * Buildup;
    }

    // Per-pixel strength of the wet actions: footprint x pressure.
    float footprint = falloff * maskMul * pen;

    // 1. Soften — both the dragged canvas and the stroke's own paint.
    if (BlurRadius > 0.0 && footprint > 0.0) {
        float4 soft = wetSampleBox(int2(texCoord), BlurRadius, 0);
        existing = lerp(existing, soft, footprint);
        float4 softDep = wetSampleBox(int2(texCoord), BlurRadius, 1);
        dep = lerp(dep, softDep, footprint);
    }

    // 2. The brush buffer — the paint on the bristles. Dab-relative: texel
    // (bc) always sits at the same offset from the centre. Fresh brush colour
    // loads into it first (Fresh), what it holds is stamped onto the canvas
    // (the drag), and step 3 lays ITS colour. Matches MetalRenderer.mm.
    float3 brushCol = float3(ColorR, ColorG, ColorB);
    int2 bc = int2(texCoord) - int2(BufOriginX, BufOriginY);
    bool inBuf = bc.x >= 0 && bc.y >= 0 && bc.x < BufSize && bc.y < BufSize;
    // The buffer holds PICKED-UP canvas paint only; fresh paint displaces it
    // and reaches the canvas only through the deposit (see MetalRenderer.mm).
    float4 carried = inBuf ? PickupBuf[uint2(bc)] : float4(0.0, 0.0, 0.0, 0.0);
    float carriedRef = inBuf ? PickupRef[uint2(bc)].r : 0.0;
    if (Fresh > 0.0) {
        carried *= (1.0 - saturate(Fresh));
        carriedRef *= (1.0 - saturate(Fresh));
    }
    if (StampStrength > 0.0 && inBuf && footprint > 0.0 && carriedRef > 1e-4) {
        float amt = saturate(StampStrength * footprint);
        // The buffer is a LOAD whose alpha reads lower than the coverage it
        // sampled (#668). Dividing by carriedRef - the load a fully opaque
        // canvas would have left under the same history of rates - recovers
        // exactly what the bristles sampled, whatever the per-dab rates did
        // (#682: #668's closed-form steady state held only while they stayed
        // constant). A texel that holds nothing drags nothing. See
        // MetalRenderer.mm.
        float4 sampled = saturate(carried / carriedRef);
        existing = lerp(existing, sampled, amt);
        dep *= (1.0 - amt);
    }
    // Deposit colour = the brush LOAD's average colour (5x5 stratified read of
    // the buffer over the dab), see MetalRenderer.mm.
    float3 depositCol = brushCol;
    {
        float4 acc = float4(0.0, 0.0, 0.0, 0.0);
        float2 bufCenter = float2(float(BufSize), float(BufSize)) * 0.5;
        float step = max(Radius * 0.4, 1.0);
        for (int j = -2; j <= 2; j++) {
            for (int i = -2; i <= 2; i++) {
                int2 t = int2(floor(bufCenter + float2(float(i), float(j)) * step));
                t = clamp(t, int2(0, 0), int2(BufSize - 1, BufSize - 1));
                // Snapshot: these central texels are written by other threads'
                // pickup writes in this same dispatch.
                acc += PickupSnap[uint2(t)];
            }
        }
        if (Fresh > 0.0) acc *= (1.0 - saturate(Fresh));
        if (acc.a > 1e-3) depositCol = lerp(brushCol, acc.rgb / acc.a, saturate(acc.a / 25.0));
    }
    // Wet-into-wet: the laid paint mixes with the paint under it by pull x
    // its alpha (see MetalRenderer.mm).
    if (Pull > 0.0 && preDab.a > 1e-3) {
        depositCol = lerp(depositCol, preDab.rgb / preDab.a,
                          saturate(Pull) * saturate(preDab.a));
    }

    // 3. Deposit — into the stroke buffer, capped by the coverage rules.
    float depScale = saturate(Deposit);
    float cov = dep.a;
    if (depScale > 0.0 && (stampAlpha > 0.0 || depositA > 0.0)) {
        float newCov = wetCoverageStep(cov, stampAlpha * depScale, ceilAlpha * depScale,
                                       depositA * depScale, RenderingMode, Opacity);
        float inc = (newCov > cov) ? saturate((newCov - cov) / max(1.0 - cov, 1e-4)) : 0.0;
        if (inc > 0.0) {
            dep = float4(depositCol * inc, inc) + dep * (1.0 - inc);
        }
    }

    Wet[texCoord] = (QuantizeWet8 != 0u) ? roundHalfUpUNORM(existing) : existing;
    DepositTex[texCoord] = (QuantizeCov8 != 0u) ? roundHalfUpUNORM(dep) : dep;

    // 4. Pickup — the brush takes on what is now under it (the buffer is
    // RGBA16F, no rounding).
    if (inBuf) {
        float4 nb = carried;
        float nr = carriedRef;
        if (Pickup > 0.0) {
            float take = saturate(Pickup * falloff * maskMul);
            nb = lerp(nb, preDab, take);
            // The reference takes the same step toward full coverage.
            nr = lerp(nr, 1.0, take);
        }
        PickupBuf[uint2(bc)] = nb;
        PickupRef[uint2(bc)] = float4(nr, 0.0, 0.0, 0.0);
    }
}
)hlsl";

struct BrushStampWetParams {
    float x, y;
    float prevX, prevY;
    float radius;
    float rotation;
    float hardness;
    float r, g, b, a;
    float opacity;
    float pull;
    float stampStrength;
    float pickup;
    float fresh;
    float deposit;
    float strokeOpacity;
    float blurRadius;
    int32_t bufSize;
    int32_t bufOriginX, bufOriginY;
    int32_t renderingMode;
    float buildup;
    float roundness;
    uint32_t flipX, flipY;
    uint32_t hasPrev;
    uint32_t hasShape;
    uint32_t shapeW, shapeH;
    uint32_t hasGrain;
    uint32_t grainW, grainH;
    float grainDepth;
    float grainScale;
    int32_t grainMode;
    float grade;
    uint32_t grainApply;
    float grainDetail;
    float grainDepthMin;
    float grainOffsetX, grainOffsetY;
    uint32_t hasMask;
    uint32_t width, height;
    int32_t originX, originY;
    uint32_t quantizeWet8;
    uint32_t quantizeCov8;
    float grainMovement;
    uint32_t _pad1;
};
static_assert(sizeof(BrushStampWetParams) % 16 == 0,
              "BrushStampWetParams must be 16-byte aligned for cbuffer upload");

struct BrushCloneParams {
    float curX, curY;
    float offX, offY;
    float radius;
    float hardness;
    float opacity;
    uint32_t width, height;
    uint32_t srcWidth, srcHeight;
    int32_t originX, originY;
    uint32_t hasMask;
    uint32_t _pad0, _pad1;
};
static_assert(sizeof(BrushCloneParams) % 16 == 0,
              "BrushCloneParams must be 16-byte aligned for cbuffer upload");

// brushHeal shares the clone param layout (the blurred tex needs no extra
// scalars — its dims equal the source's).
using BrushHealParams = BrushCloneParams;

struct PoissonHealParams {
    float offX, offY;
    int32_t x0, y0, x1, y1;
    uint32_t width, height;
};
static_assert(sizeof(PoissonHealParams) % 16 == 0,
              "PoissonHealParams must be 16-byte aligned for cbuffer upload");

} // anonymous namespace

bool D2DRenderer::TryComputeBrushSmudge(ID2D1Bitmap1* canvas, ID2D1Bitmap1* maskTex,
                                        float curX, float curY, float prevX, float prevY,
                                        float radius, float hardness,
                                        float strength, float opacity) {
    const auto d3d = _d3dContext.Lock();
    if (!canvas || !d3d || radius <= 0.0f) return false;

    // The canvas is both the source and the destination, so it must be RGBA8
    // for the UAV's typed read/store to see the right channel order (a BGRA8
    // stroke layer would smear swapped channels). Stroke layers are RGBA8.
    if (canvas->GetPixelFormat().format != DXGI_FORMAT_R8G8B8A8_UNORM) return false;

    D2D1_SIZE_U size = canvas->GetPixelSize();
    const int W = static_cast<int>(size.width);
    const int H = static_cast<int>(size.height);
    if (W <= 0 || H <= 0) return false;

    // Dispatch scoped to the dab bbox — identical arithmetic to
    // MetalRenderer::BrushSmudge (truncating casts, not floor/ceil) so both
    // platforms cover exactly the same pixels. O(dab²), not O(canvas).
    const int minX = std::max(0, static_cast<int>(curX - radius));
    const int minY = std::max(0, static_cast<int>(curY - radius));
    const int maxX = std::min(W, static_cast<int>(curX + radius + 1));
    const int maxY = std::min(H, static_cast<int>(curY + radius + 1));
    const int regionW = maxX - minX;
    const int regionH = maxY - minY;
    if (regionW <= 0 || regionH <= 0) return true;  // nothing to smudge

    ComPtr<ID3D11Texture2D> canvasTex = GetBackingTexture(canvas);
    if (!canvasTex) return false;

    // The source rect (#780), as MetalRenderer::BrushSmudge computes it:
    // every srcCoord the kernel can read, clamped as the kernel clamps it.
    const int srcMinX = std::clamp(static_cast<int>(std::floor(prevX - radius)) - 1, 0, W - 1);
    const int srcMinY = std::clamp(static_cast<int>(std::floor(prevY - radius)) - 1, 0, H - 1);
    const int srcMaxX = std::max(srcMinX + 1, std::min(W, static_cast<int>(std::floor(prevX + radius)) + 2));
    const int srcMaxY = std::max(srcMinY + 1, std::min(H, static_cast<int>(std::floor(prevY + radius)) + 2));
    const UINT srcW = static_cast<UINT>(srcMaxX - srcMinX);
    const UINT srcH = static_cast<UINT>(srcMaxY - srcMinY);
    // In the canvas's own format: CopySubresourceRegion needs the two in one
    // format family, and the runtime drops a copy between families silently.
    D3D11_TEXTURE2D_DESC canvasDesc = {};
    canvasTex->GetDesc(&canvasDesc);
    D3D11_TEXTURE2D_DESC have = {};
    if (_smudgeSourceTex) _smudgeSourceTex->GetDesc(&have);
    if (!_smudgeSourceTex || have.Width < srcW || have.Height < srcH || have.Format != canvasDesc.Format) {
        const bool sameFormat = _smudgeSourceTex && have.Format == canvasDesc.Format;
        _smudgeSourceSRV.Reset();
        _smudgeSourceTex.Reset();
        D3D11_TEXTURE2D_DESC desc = {};
        desc.Width = sameFormat ? std::max(srcW, have.Width) : srcW;
        desc.Height = sameFormat ? std::max(srcH, have.Height) : srcH;
        desc.MipLevels = 1;
        desc.ArraySize = 1;
        desc.Format = canvasDesc.Format;
        desc.SampleDesc.Count = 1;
        desc.Usage = D3D11_USAGE_DEFAULT;
        desc.BindFlags = D3D11_BIND_SHADER_RESOURCE;
        if (FAILED(_d3dDevice->CreateTexture2D(&desc, nullptr, _smudgeSourceTex.GetAddressOf()))) return false;
        if (FAILED(_d3dDevice->CreateShaderResourceView(_smudgeSourceTex.Get(), nullptr,
                                                        _smudgeSourceSRV.GetAddressOf()))) {
            _smudgeSourceTex.Reset();
            return false;
        }
    }

    BrushSmudgeParams params = {};
    params.curX = curX; params.curY = curY;
    params.prevX = prevX; params.prevY = prevY;
    params.radius = radius; params.hardness = hardness;
    params.strength = strength; params.opacity = opacity;
    params.width = static_cast<uint32_t>(W); params.height = static_cast<uint32_t>(H);
    params.originX = minX; params.originY = minY;
    params.hasMask = maskTex ? 1u : 0u;
    params.srcOriginX = srcMinX;
    params.srcOriginY = srcMinY;

    // The canvas as it is before this dab, over the source rect (nothing is
    // bound as a UAV yet, so the copy has no hazard with the pipeline).
    D3D11_BOX box = { static_cast<UINT>(srcMinX), static_cast<UINT>(srcMinY), 0,
                      static_cast<UINT>(srcMaxX), static_cast<UINT>(srcMaxY), 1 };
    d3d->CopySubresourceRegion(_smudgeSourceTex.Get(), 0, 0, 0, 0, canvasTex.Get(), 0, &box);

    return RunCompute({ .hlsl = std::string(kUNORMRoundHLSL) + kBrushSmudgeHLSL, .entry = "csBrushSmudge",
                        .out = { canvas }, .in = { maskTex }, .views = { _smudgeSourceSRV.Get() } },
                      params, regionW, regionH);
}

bool D2DRenderer::TryComputeBrushStampWet(ID2D1Bitmap1* wet, ID2D1Bitmap1* coverage,
                                          ID2D1Bitmap1* pickup, ID2D1Bitmap1* pickupRef,
                                          ID2D1Bitmap1* wetSnap, ID2D1Bitmap1* depSnap,
                                          ID2D1Bitmap1* pickupSnap,
                                          ID2D1Bitmap1* shapeTex, ID2D1Bitmap1* grainTex,
                                          ID2D1Bitmap1* maskTex, const WetStampParams& p) {
    const auto d3d = _d3dContext.Lock();
    if (!wet || !coverage || !pickup || !pickupRef || !d3d || p.radius <= 0.0f) return false;
    if (!wetSnap || !depSnap || !pickupSnap) return false;

    // Both UAVs are typed read/write in RGBA order: RGBA8 (fallback) or the
    // normal RGBA16F wet buffer. A BGRA8 bitmap would smear swapped channels.
    auto rgbaOrder = [](ID2D1Bitmap1* b) {
        const DXGI_FORMAT f = b->GetPixelFormat().format;
        return f == DXGI_FORMAT_R8G8B8A8_UNORM || f == DXGI_FORMAT_R16G16B16A16_FLOAT;
    };
    if (!rgbaOrder(wet) || !rgbaOrder(coverage) || !rgbaOrder(pickup) || !rgbaOrder(pickupRef)) return false;

    D2D1_SIZE_U size = wet->GetPixelSize();
    const int W = static_cast<int>(size.width);
    const int H = static_cast<int>(size.height);
    if (W <= 0 || H <= 0) return false;
    D2D1_SIZE_U covSize = coverage->GetPixelSize();
    if (static_cast<int>(covSize.width) != W || static_cast<int>(covSize.height) != H) return false;
    D2D1_SIZE_U pickSize = pickup->GetPixelSize();
    const int bufSize = static_cast<int>(std::min(pickSize.width, pickSize.height));
    if (bufSize <= 0) return false;
    D2D1_SIZE_U refSize = pickupRef->GetPixelSize();
    if (static_cast<int>(refSize.width) < bufSize || static_cast<int>(refSize.height) < bufSize) return false;
    // Dab-relative buffer, integer-aligned on the dab centre (matches Metal).
    const int bufOriginX = static_cast<int>(std::lround(p.x)) - bufSize / 2;
    const int bufOriginY = static_cast<int>(std::lround(p.y)) - bufSize / 2;

    // Square dab bounds — truncating casts, identical to MetalRenderer::
    // BrushStampWet so both platforms cover exactly the same pixels.
    const int minX = std::max(0, static_cast<int>(p.x - p.radius));
    const int minY = std::max(0, static_cast<int>(p.y - p.radius));
    const int maxX = std::min(W, static_cast<int>(p.x + p.radius + 1));
    const int maxY = std::min(H, static_cast<int>(p.y + p.radius + 1));
    const int regionW = maxX - minX;
    const int regionH = maxY - minY;
    if (regionW <= 0 || regionH <= 0) return true;

    const D2D1_SIZE_U shapeSize = shapeTex ? shapeTex->GetPixelSize() : D2D1_SIZE_U{ 0, 0 };
    if (shapeTex && (shapeSize.width == 0 || shapeSize.height == 0)) return false;
    const D2D1_SIZE_U grainSize = grainTex ? grainTex->GetPixelSize() : D2D1_SIZE_U{ 0, 0 };
    if (grainTex && (grainSize.width == 0 || grainSize.height == 0)) return false;

    // Pre-dab snapshots the neighbourhood taps read (t3..t5, see
    // kBrushStampWetHLSL), filled by a region copy before the dispatch.
    ComPtr<ID3D11Texture2D> wetTexBack = GetBackingTexture(wet);
    ComPtr<ID3D11Texture2D> covTexBack = GetBackingTexture(coverage);
    ComPtr<ID3D11Texture2D> pickTexBack = GetBackingTexture(pickup);
    ComPtr<ID3D11Texture2D> wetSnapTexBack = GetBackingTexture(wetSnap);
    ComPtr<ID3D11Texture2D> depSnapTexBack = GetBackingTexture(depSnap);
    ComPtr<ID3D11Texture2D> pickSnapTexBack = GetBackingTexture(pickupSnap);
    if (!wetTexBack || !covTexBack || !pickTexBack ||
        !wetSnapTexBack || !depSnapTexBack || !pickSnapTexBack) return false;

    BrushStampWetParams params = {};
    params.x = p.x;
    params.y = p.y;
    params.prevX = p.prevX;
    params.prevY = p.prevY;
    params.radius = p.radius;
    params.rotation = p.rotation;
    params.hardness = p.hardness;
    params.r = p.r; params.g = p.g; params.b = p.b; params.a = p.a;
    params.opacity = p.opacity;
    params.pull = p.pull;
    params.stampStrength = p.stampStrength;
    params.pickup = p.pickup;
    params.fresh = p.fresh;
    params.strokeOpacity = p.strokeOpacity;
    params.deposit = p.deposit;
    params.blurRadius = p.blurRadius;
    params.bufSize = bufSize;
    params.bufOriginX = bufOriginX;
    params.bufOriginY = bufOriginY;
    params.renderingMode = p.renderingMode;
    params.buildup = p.buildup;
    params.roundness = p.roundness;
    params.flipX = p.flipX ? 1u : 0u;
    params.flipY = p.flipY ? 1u : 0u;
    params.hasPrev = p.hasPrev ? 1u : 0u;
    params.hasShape = shapeTex ? 1u : 0u;
    params.shapeW = static_cast<uint32_t>(shapeSize.width);
    params.shapeH = static_cast<uint32_t>(shapeSize.height);
    params.hasGrain = grainTex ? 1u : 0u;
    params.grainW = static_cast<uint32_t>(grainSize.width);
    params.grainH = static_cast<uint32_t>(grainSize.height);
    params.grainDepth = p.grainDepth;
    params.grainScale = p.grainScale;
    params.grainMode = p.grainMode;
    params.grade = p.grade;
    params.grainApply = static_cast<uint32_t>(p.grainApply);
    params.grainDetail = p.grainDetail;
    params.grainDepthMin = p.grainDepthMin;
    params.grainOffsetX = p.grainOffsetX;
    params.grainOffsetY = p.grainOffsetY;
    params.grainMovement = p.grainMovement;
    params.hasMask = maskTex ? 1u : 0u;
    params.width = static_cast<uint32_t>(W);
    params.height = static_cast<uint32_t>(H);
    params.originX = minX;
    params.originY = minY;
    params.quantizeWet8 = DestinationQuantizesTo8Bit(wet) ? 1u : 0u;
    params.quantizeCov8 = DestinationQuantizesTo8Bit(coverage) ? 1u : 0u;

    // Snapshot the pre-dab state before binding/dispatch (nothing is bound as a
    // UAV yet, so the copy has no read/write hazard with the pipeline). Copy the
    // dab region + blur margin of wet/coverage into their snapshots and the
    // whole pickup buffer into its snapshot; the kernel taps read only these.
    {
        const int bk = std::min(4, static_cast<int>(std::ceil(p.blurRadius)));
        const int bstride = std::max(1, static_cast<int>(std::ceil(p.blurRadius / 4.0f)));
        const int margin = (p.blurRadius > 0.0f) ? bk * bstride : 0;
        const int bx0 = std::max(0, minX - margin);
        const int by0 = std::max(0, minY - margin);
        const int bx1 = std::min(W, maxX + margin);
        const int by1 = std::min(H, maxY + margin);
        if (bx1 > bx0 && by1 > by0) {
            D3D11_BOX box = { static_cast<UINT>(bx0), static_cast<UINT>(by0), 0,
                              static_cast<UINT>(bx1), static_cast<UINT>(by1), 1 };
            d3d->CopySubresourceRegion(wetSnapTexBack.Get(), 0, bx0, by0, 0,
                                       wetTexBack.Get(), 0, &box);
            d3d->CopySubresourceRegion(depSnapTexBack.Get(), 0, bx0, by0, 0,
                                       covTexBack.Get(), 0, &box);
        }
        D3D11_BOX pbox = { 0, 0, 0, static_cast<UINT>(bufSize), static_cast<UINT>(bufSize), 1 };
        d3d->CopySubresourceRegion(pickSnapTexBack.Get(), 0, 0, 0, 0,
                                   pickTexBack.Get(), 0, &pbox);
    }

    return RunCompute({ .hlsl = std::string(kUNORMRoundHLSL) + kBrushHelpersHLSL + kBrushStampWetHLSL,
                        .entry = "csBrushStampWet", .out = { wet, coverage, pickup, pickupRef },
                        .in = { shapeTex, maskTex, grainTex, wetSnap, depSnap, pickupSnap },
                        .samplers = { GetLinearClampSampler(), GetLinearWrapSampler() } },
                      params, regionW, regionH);
}

void D2DRenderer::BrushStampWet(void* wetTex, void* coverageTex, void* pickupTex,
                                void* pickupRefTex,
                                void* wetSnapTex, void* depSnapTex, void* pickupSnapTex,
                                void* shapeTex, void* grainTex, int /*grainW*/, int /*grainH*/,
                                void* maskTex, const WetStampParams& p) {
    if (!wetTex || !coverageTex || !pickupTex || !pickupRefTex) return;
    if (!wetSnapTex || !depSnapTex || !pickupSnapTex) return;
    if (TryComputeBrushStampWet(static_cast<ID2D1Bitmap1*>(wetTex),
                                static_cast<ID2D1Bitmap1*>(coverageTex),
                                static_cast<ID2D1Bitmap1*>(pickupTex),
                                static_cast<ID2D1Bitmap1*>(pickupRefTex),
                                static_cast<ID2D1Bitmap1*>(wetSnapTex),
                                static_cast<ID2D1Bitmap1*>(depSnapTex),
                                static_cast<ID2D1Bitmap1*>(pickupSnapTex),
                                static_cast<ID2D1Bitmap1*>(shapeTex),
                                static_cast<ID2D1Bitmap1*>(grainTex),
                                static_cast<ID2D1Bitmap1*>(maskTex), p)) {
        return;
    }
    // Degraded fallback (no UAV-capable wet buffer, or D3DCompile failed):
    // lay the fresh paint with the plain stamp so the stroke still marks the
    // canvas. No drag, no soften — the wet path has no CPU twin on purpose
    // (a full-canvas readback per dab is what #503 removed from smudge).
    const float dep = std::max(0.0f, std::min(1.0f, p.deposit));
    if (dep <= 0.0f) return;
    if (shapeTex) {
        BrushStampTextured(wetTex, shapeTex, p.x, p.y, p.radius, p.hardness,
                           p.r, p.g, p.b, p.a, p.opacity * dep, /* blendMode normal */ 0,
                           p.rotation, p.renderingMode,
                           grainTex, 0, 0, p.grainDepth, p.grainScale, p.grainMode, p.grade,
                           maskTex, p.roundness, p.flipX, p.flipY,
                           p.grainOffsetX, p.grainOffsetY, 0.0f, p.grainApply,
                           p.grainDetail, p.grainDepthMin, p.grainMovement);
    } else {
        BrushStamp(wetTex, p.x, p.y, p.radius, p.hardness,
                   p.r, p.g, p.b, p.a, p.opacity * dep, /* blendMode normal */ 0,
                   p.renderingMode,
                   grainTex, 0, 0, p.grainDepth, p.grainScale, p.grainMode, p.grade,
                   maskTex, p.grainOffsetX, p.grainOffsetY, 0.0f, p.grainApply,
                   p.grainDetail, p.grainDepthMin, 0, p.grainMovement);
    }
}

// =====================================================================
// Watercolor edge effects — twins of MetalRenderer.mm's wetEdgesApply and
// burntEdgesApply (docs/archive/design/wet-mix-design.md). Both read a source and write a
// separate destination, then the host copies the result back so the public
// op is in-place like the Metal one. Prepended with kBrushHelpersHLSL for
// hash01 (the lattice noise both platforms agree on to the bit).
// =====================================================================
constexpr const char* kWetEdgesHLSL = R"hlsl(
Texture2D<float4>   Src : register(t0);
RWTexture2D<float4> Dst : register(u0);

cbuffer Params : register(b0) {
    int   Width, Height;
    float Strength;
    uint  Quantize8;
    int   OriginX, OriginY;   // region origin (0,0 for the full pass)
    int   RegionW, RegionH;
};

float wetEdgesNoise(float2 p, uint salt) {
    float2 uv = p * 0.0625;
    float2 ni = floor(uv);
    float2 nf = uv - ni;
    uint2 i0 = uint2(int2(ni) + int2(4096, 4096));
    float h00 = hash01(i0 + uint2(0u, 0u), float(salt), 0.0);
    float h10 = hash01(i0 + uint2(1u, 0u), float(salt), 0.0);
    float h01 = hash01(i0 + uint2(0u, 1u), float(salt), 0.0);
    float h11 = hash01(i0 + uint2(1u, 1u), float(salt), 0.0);
    float2 sm = nf * nf * (3.0 - 2.0 * nf);
    return lerp(lerp(h00, h10, sm.x), lerp(h01, h11, sm.x), sm.y);
}

[numthreads(8, 8, 1)]
void csWetEdges(uint3 tid : SV_DispatchThreadID) {
    if (tid.x >= uint(RegionW) || tid.y >= uint(RegionH)) return;
    uint3 gid = uint3(tid.x + uint(OriginX), tid.y + uint(OriginY), 0u);
    if (gid.x >= uint(Width) || gid.y >= uint(Height)) return;
    float4 original = Src.Load(int3(int(gid.x), int(gid.y), 0));
    if (original.a < 0.001) {
        Dst[gid.xy] = original;
        return;
    }
    float aC = original.a;
    float mC = smoothstep(0.03, 0.12, aC);

    float2 pf = float2(gid.xy);
    float n1 = wetEdgesNoise(pf, 11u);
    float n2 = wetEdgesNoise(pf + float2(37.0, 91.0), 23u);
    float R = (2.5 + 4.5 * Strength) * lerp(0.75, 1.25, n1);

    float dist = R * 1.25;
    float washA = aC;
    for (int k = 1; k <= 4; k++) {
        if (dist <= R) break;
        float r = R * float(k) * 0.25;
        int ri = max(1, int(floor(r + 0.5)));
        int rd = max(1, int(floor(float(ri) * 0.7071 + 0.5)));
        for (int i = 0; i < 8; i++) {
            int2 o;
            if      (i == 0) o = int2( ri,  0);
            else if (i == 1) o = int2( rd,  rd);
            else if (i == 2) o = int2(  0,  ri);
            else if (i == 3) o = int2(-rd,  rd);
            else if (i == 4) o = int2(-ri,  0);
            else if (i == 5) o = int2(-rd, -rd);
            else if (i == 6) o = int2(  0, -ri);
            else             o = int2( rd, -rd);
            int2 q = int2(gid.xy) + o;
            float mq = 1.0;
            if (q.x >= 0 && q.y >= 0 && q.x < Width && q.y < Height) {
                float aq = Src.Load(int3(q, 0)).a;
                washA = max(washA, aq);
                mq = smoothstep(0.03, 0.12, aq);
            }
            if (mq < 0.5) dist = min(dist, r);
        }
    }
    float rim = (dist <= R) ? (1.0 - dist / (R * 1.25)) : 0.0;
    rim *= mC * lerp(0.6, 1.2, n2);
    rim = clamp(rim, 0.0, 1.0);
    float interior = mC * (1.0 - rim);

    float3 C = original.rgb / max(aC, 1e-4);
    float s = Strength;
    float aOut = aC * (1.0 - 0.12 * s * interior);
    aOut = max(aOut, min(rim * (0.5 + 0.4 * s) * min(1.0, aC * 12.0), washA * (1.0 + 0.6 * s)));
    aOut *= lerp(1.0, 0.35, (1.0 - mC) * s);
    aOut = clamp(aOut, 0.0, 1.0);
    float d = rim * 0.7 * Strength;
    float dimFactor = rim * 0.25 * Strength;
    float3 Cd = C * (1.0 - (1.0 - C) * d) * (1.0 - dimFactor);
    float4 outv = float4(Cd * aOut, aOut);
    Dst[gid.xy] = (Quantize8 != 0u) ? roundHalfUpUNORM(outv) : outv;
}
)hlsl";

struct WetEdgesParams {
    int32_t width, height;
    float strength;
    uint32_t quantize8;
    int32_t originX, originY;
    int32_t regionW, regionH;
};
static_assert(sizeof(WetEdgesParams) % 16 == 0,
              "WetEdgesParams must be 16-byte aligned for cbuffer upload");

constexpr const char* kBurntEdgesHLSL = R"hlsl(
RWTexture2D<float4> Stroke  : register(u0);
Texture2D<float4>   Blurred : register(t0);

cbuffer Params : register(b0) {
    int   Width, Height;
    float Strength;
    int   BlendMode;   // 0 = multiply, 1 = colorBurn, 2 = linearBurn
    uint  Quantize8;
    int   OriginX, OriginY;   // region (0,0,W,H for the full pass)
    int   RegionW, RegionH;
    uint  _pad0, _pad1, _pad2;
};

[numthreads(8, 8, 1)]
void csBurntEdges(uint3 tid : SV_DispatchThreadID) {
    if (tid.x >= uint(RegionW) || tid.y >= uint(RegionH)) return;
    uint3 gid = uint3(tid.x + uint(OriginX), tid.y + uint(OriginY), 0u);
    if (gid.x >= uint(Width) || gid.y >= uint(Height)) return;
    float4 c = Stroke[gid.xy];
    if (c.a < 0.05) return;

    // Overlap + perimeter detection via blurred alpha comparison (see the
    // Metal kernel): where the original alpha exceeds the neighbourhood
    // average we are on the interior side of an alpha falloff.
    float4 blur = Blurred.Load(int3(int(gid.x), int(gid.y), 0));
    float drop = c.a - blur.a;
    float edgeFactor = clamp(drop * 4.0, 0.0, 1.0);
    if (edgeFactor < 0.02) return;

    float darkenAmount = clamp(edgeFactor * Strength * 1.3, 0.0, 1.0);
    float3 color = c.rgb / max(c.a, 1e-4);
    float3 darkened;
    if (BlendMode == 1) {
        darkened = 1.0 - min(float3(1.0, 1.0, 1.0), (1.0 - color) / max(color, float3(0.01, 0.01, 0.01)));
    } else if (BlendMode == 2) {
        darkened = max(float3(0.0, 0.0, 0.0), color + color - 1.0);
    } else {
        darkened = color * color;
    }
    float3 mixed = lerp(color, darkened, darkenAmount);
    float d = darkenAmount * 0.55;
    float dim = darkenAmount * 0.25;
    float3 Cd = mixed * (1.0 - (1.0 - mixed) * d) * (1.0 - dim);
    float4 outv = float4(Cd * c.a, c.a);
    Stroke[gid.xy] = (Quantize8 != 0u) ? roundHalfUpUNORM(outv) : outv;
}
)hlsl";

struct BurntEdgesParams {
    int32_t width, height;
    float strength;
    int32_t blendMode;
    uint32_t quantize8;
    int32_t originX, originY;
    int32_t regionW, regionH;
    uint32_t _pad0, _pad1, _pad2;
};
static_assert(sizeof(BurntEdgesParams) % 16 == 0,
              "BurntEdgesParams must be 16-byte aligned for cbuffer upload");

bool D2DRenderer::DispatchWetEdges(ID2D1Bitmap1* src, ID2D1Bitmap1* dst,
                                   int x, int y, int w, int h, float strength) {
    if (!src || !dst) return false;
    D2D1_SIZE_U size = src->GetPixelSize();
    const int W = static_cast<int>(size.width);
    const int H = static_cast<int>(size.height);
    if (W <= 0 || H <= 0) return false;
    const int x0 = std::max(0, x), y0 = std::max(0, y);
    const int x1 = std::min(W, x + w), y1 = std::min(H, y + h);
    if (x1 <= x0 || y1 <= y0) return true;

    WetEdgesParams params = {};
    params.width = W;
    params.height = H;
    params.strength = strength;
    params.quantize8 = DestinationQuantizesTo8Bit(dst) ? 1u : 0u;
    params.originX = x0;
    params.originY = y0;
    params.regionW = x1 - x0;
    params.regionH = y1 - y0;
    return RunCompute({ .hlsl = std::string(kUNORMRoundHLSL) + kBrushHelpersHLSL + kWetEdgesHLSL, .entry = "csWetEdges",
                        .out = { dst }, .in = { src } },
                      params, params.regionW, params.regionH);
}

void D2DRenderer::ApplyWetEdges(void* texture, float strength) {
    auto* bitmap = static_cast<ID2D1Bitmap1*>(texture);
    if (!bitmap || strength <= 0.0f || !_d3dContext) return;
    D2D1_SIZE_U size = bitmap->GetPixelSize();
    const int W = static_cast<int>(size.width);
    const int H = static_cast<int>(size.height);
    if (W <= 0 || H <= 0) return;
    // Scratch destination at the source's format (the stroke buffer is 16F),
    // copied back afterwards so the op is in-place like Metal's.
    ComPtr<ID2D1Bitmap1> scratch;
    scratch.Attach(AllocComputeBitmap(W, H, D2D1_ALPHA_MODE_PREMULTIPLIED, ComputeFormatMatchingInput(bitmap)));
    if (!scratch || !DispatchWetEdges(bitmap, scratch.Get(), 0, 0, W, H, strength)) return;
    const auto d3d = _d3dContext.Lock();
    D2D1_POINT_2U origin = { 0, 0 };
    bitmap->CopyFromBitmap(&origin, scratch.Get(), nullptr);
}

void D2DRenderer::ApplyWetEdgesRegion(void* src, void* dst, int x, int y, int w, int h,
                                      float strength) {
    if (!src || !dst) return;
    DispatchWetEdges(static_cast<ID2D1Bitmap1*>(src), static_cast<ID2D1Bitmap1*>(dst),
                     x, y, w, h, strength);
}



bool D2DRenderer::DispatchBurntEdges(ID2D1Bitmap1* stroke, ID2D1Bitmap1* blurred,
                                     float strength, int blendMode,
                                     int x, int y, int w, int h) {
    if (!stroke || !blurred) return false;
    D2D1_SIZE_U size = stroke->GetPixelSize();
    const int W = static_cast<int>(size.width);
    const int H = static_cast<int>(size.height);
    const int x0 = std::max(0, x), y0 = std::max(0, y);
    const int x1 = std::min(W, x + w), y1 = std::min(H, y + h);
    if (x1 <= x0 || y1 <= y0) return true;

    BurntEdgesParams params = {};
    params.width = W;
    params.height = H;
    params.strength = strength;
    params.blendMode = blendMode;
    params.quantize8 = DestinationQuantizesTo8Bit(stroke) ? 1u : 0u;
    params.originX = x0;
    params.originY = y0;
    params.regionW = x1 - x0;
    params.regionH = y1 - y0;
    return RunCompute({ .hlsl = std::string(kUNORMRoundHLSL) + kBurntEdgesHLSL, .entry = "csBurntEdges",
                        .out = { stroke }, .in = { blurred } },
                      params, params.regionW, params.regionH);
}

void D2DRenderer::ApplyBurntEdges(void* texture, float strength, int blendMode) {
    auto* bitmap = static_cast<ID2D1Bitmap1*>(texture);
    if (!bitmap || strength <= 0.0f || !_d3dContext) return;
    D2D1_SIZE_U size = bitmap->GetPixelSize();
    const int W = static_cast<int>(size.width);
    const int H = static_cast<int>(size.height);
    if (W <= 0 || H <= 0) return;

    // Blurred copy for the overlap / concentration detection: same sigma as
    // MetalRenderer::ApplyBurntEdges. BlurTexture takes the D2D lock itself.
    ComPtr<ID2D1Bitmap1> blurred;
    blurred.Attach(static_cast<ID2D1Bitmap1*>(BlurTexture(bitmap, 3.0f + strength * 8.0f)));
    if (blurred) DispatchBurntEdges(bitmap, blurred.Get(), strength, blendMode, 0, 0, W, H);
}

bool D2DRenderer::TryComputeBrushClone(ID2D1Bitmap1* canvas, ID2D1Bitmap1* sourceTex,
                                       ID2D1Bitmap1* maskTex,
                                       float curX, float curY, float offX, float offY,
                                       float radius, float hardness, float opacity) {
    if (!canvas || !sourceTex || radius <= 0.0f) return false;

    D2D1_SIZE_U size = canvas->GetPixelSize();
    const int W = static_cast<int>(size.width);
    const int H = static_cast<int>(size.height);
    if (W <= 0 || H <= 0) return false;

    // Source must be RGBA8 so the SRV's .Load returns the right channel order
    // (a BGRA8 source would read swapped). Pre-stroke snapshots are RGBA8.
    if (sourceTex->GetPixelFormat().format != DXGI_FORMAT_R8G8B8A8_UNORM) return false;
    D2D1_SIZE_U ss = sourceTex->GetPixelSize();
    const int srcW = static_cast<int>(ss.width);
    const int srcH = static_cast<int>(ss.height);
    if (srcW <= 0 || srcH <= 0) return false;

    // Dispatch scoped to the dab bbox (matches Mac). O(dab²), not O(canvas).
    const int minX = std::max(0, static_cast<int>(curX - radius));
    const int minY = std::max(0, static_cast<int>(curY - radius));
    const int maxX = std::min(W, static_cast<int>(curX + radius + 1));
    const int maxY = std::min(H, static_cast<int>(curY + radius + 1));
    const int regionW = maxX - minX;
    const int regionH = maxY - minY;
    if (regionW <= 0 || regionH <= 0) return true;  // nothing to draw

    BrushCloneParams params = {};
    params.curX = curX; params.curY = curY;
    params.offX = offX; params.offY = offY;
    params.radius = radius; params.hardness = hardness; params.opacity = opacity;
    params.width = static_cast<uint32_t>(W); params.height = static_cast<uint32_t>(H);
    params.srcWidth = static_cast<uint32_t>(srcW); params.srcHeight = static_cast<uint32_t>(srcH);
    params.originX = minX; params.originY = minY;
    params.hasMask = maskTex ? 1u : 0u;
    return RunCompute({ .hlsl = std::string(kUNORMRoundHLSL) + kBrushCloneHLSL, .entry = "csBrushClone",
                        .out = { canvas }, .in = { sourceTex, maskTex } },
                      params, regionW, regionH);
}

bool D2DRenderer::TryComputeBrushHeal(ID2D1Bitmap1* canvas, ID2D1Bitmap1* sourceTex,
                                      ID2D1Bitmap1* blurredTex, ID2D1Bitmap1* maskTex,
                                      float curX, float curY, float offX, float offY,
                                      float radius, float hardness, float opacity) {
    if (!canvas || !sourceTex || !blurredTex || radius <= 0.0f) return false;

    D2D1_SIZE_U size = canvas->GetPixelSize();
    const int W = static_cast<int>(size.width);
    const int H = static_cast<int>(size.height);
    if (W <= 0 || H <= 0) return false;

    // Both colour sources must be RGBA8 (SRV channel order). If the blurred
    // snapshot came from the CPU blur fallback (BGRA8), bail to CPU heal.
    if (sourceTex->GetPixelFormat().format != DXGI_FORMAT_R8G8B8A8_UNORM) return false;
    if (blurredTex->GetPixelFormat().format != DXGI_FORMAT_R8G8B8A8_UNORM) return false;
    D2D1_SIZE_U ss = sourceTex->GetPixelSize();
    const int srcW = static_cast<int>(ss.width);
    const int srcH = static_cast<int>(ss.height);
    if (srcW <= 0 || srcH <= 0) return false;

    const int minX = std::max(0, static_cast<int>(curX - radius));
    const int minY = std::max(0, static_cast<int>(curY - radius));
    const int maxX = std::min(W, static_cast<int>(curX + radius + 1));
    const int maxY = std::min(H, static_cast<int>(curY + radius + 1));
    const int regionW = maxX - minX;
    const int regionH = maxY - minY;
    if (regionW <= 0 || regionH <= 0) return true;

    BrushHealParams params = {};
    params.curX = curX; params.curY = curY;
    params.offX = offX; params.offY = offY;
    params.radius = radius; params.hardness = hardness; params.opacity = opacity;
    params.width = static_cast<uint32_t>(W); params.height = static_cast<uint32_t>(H);
    params.srcWidth = static_cast<uint32_t>(srcW); params.srcHeight = static_cast<uint32_t>(srcH);
    params.originX = minX; params.originY = minY;
    params.hasMask = maskTex ? 1u : 0u;
    return RunCompute({ .hlsl = std::string(kUNORMRoundHLSL) + kBrushHealHLSL, .entry = "csBrushHeal",
                        .out = { canvas }, .in = { sourceTex, blurredTex, maskTex } },
                      params, regionW, regionH);
}

ID2D1Bitmap1* D2DRenderer::TryComputeBlur(ID2D1Bitmap1* sourceTex, float sigma) {
    if (!sourceTex || sigma <= 0.0f) return nullptr;
    // RGBA8 or the float compute formats (the 16F stroke buffer / wet base
    // since #574 Phase B). BGRA is excluded: the SRV read + the output must
    // agree on channel order, and the output feeds the heal kernel without a
    // swap. The OUTPUT keeps the source format - Metal's ApplyBurntEdges /
    // BlurTexture blur the texture in place, so a 16F source yields a 16F
    // blur; the INTERMEDIATE stays RGBA8, twin of Metal's BGRA8Unorm
    // intermediate in ApplySeparableBlur, so both round between the passes.
    // (Before this, a 16F source fell to the CPU 8-bit path, and the wet-mix
    // + burnt-edges parity fixtures drifted by 2 per byte.)
    const DXGI_FORMAT srcFormat = sourceTex->GetPixelFormat().format;
    if (srcFormat != DXGI_FORMAT_R8G8B8A8_UNORM &&
        srcFormat != DXGI_FORMAT_R16G16B16A16_FLOAT &&
        srcFormat != DXGI_FORMAT_R32G32B32A32_FLOAT) return nullptr;

    D2D1_SIZE_U size = sourceTex->GetPixelSize();
    const int W = static_cast<int>(size.width);
    const int H = static_cast<int>(size.height);
    if (W <= 0 || H <= 0) return nullptr;

    ComPtr<ID2D1Bitmap1> intermediate, output;
    intermediate.Attach(AllocComputeBitmap(W, H));
    output.Attach(AllocComputeBitmap(W, H, sourceTex->GetPixelFormat().alphaMode, srcFormat));
    if (!intermediate || !output) return nullptr;

    // Horizontal (src -> intermediate), then vertical (intermediate -> output).
    SeparableBlurParams params{ .direction = 0, .sigma = sigma,
                                .kernelRadius = std::max(1, static_cast<int>(std::ceil(sigma * 2.5f))),
                                .width = uint32_t(W), .height = uint32_t(H) };
    if (!RunCompute({ .hlsl = kSeparableBlurHLSL, .entry = "csSeparableBlur",
                      .out = { intermediate.Get() }, .in = { sourceTex } }, params, W, H)) {
        return nullptr;
    }
    params.direction = 1;
    if (!RunCompute({ .hlsl = kSeparableBlurHLSL, .entry = "csSeparableBlur",
                      .out = { output.Get() }, .in = { intermediate.Get() } }, params, W, H)) {
        return nullptr;
    }
    return output.Detach();
}

bool D2DRenderer::TryComputePoissonHeal(ID2D1Bitmap1* canvas, ID2D1Bitmap1* snapshotTex,
                                        float offX, float offY,
                                        int x0, int y0, int x1, int y1, int iterations) {
    const auto d3d = _d3dContext.Lock();
    if (!canvas || !snapshotTex || !d3d || iterations <= 0) return false;
    if (canvas->GetPixelFormat().format != DXGI_FORMAT_R8G8B8A8_UNORM) return false;
    if (snapshotTex->GetPixelFormat().format != DXGI_FORMAT_R8G8B8A8_UNORM) return false;

    D2D1_SIZE_U size = canvas->GetPixelSize();
    const int W = static_cast<int>(size.width);
    const int H = static_cast<int>(size.height);
    if (W <= 0 || H <= 0) return false;

    x0 = std::max(0, x0); y0 = std::max(0, y0);
    x1 = std::min(W - 1, x1); y1 = std::min(H - 1, y1);
    if (x1 - x0 < 2 || y1 - y0 < 2) return false;
    const int regionW = x1 - x0 + 1;
    const int regionH = y1 - y0 + 1;

    ID2D1Bitmap1* bufA = AllocComputeBitmap(W, H);
    ID2D1Bitmap1* bufB = AllocComputeBitmap(W, H);
    if (!bufA || !bufB) {
        if (bufA) bufA->Release();
        if (bufB) bufB->Release();
        return false;
    }
    ComPtr<ID3D11ShaderResourceView> snapSRV = CreateSRVForBitmap(snapshotTex);
    ComPtr<ID3D11UnorderedAccessView> uavA = CreateUAVForBitmap(bufA);
    ComPtr<ID3D11ShaderResourceView>  srvA = CreateSRVForBitmap(bufA);
    ComPtr<ID3D11UnorderedAccessView> uavB = CreateUAVForBitmap(bufB);
    ComPtr<ID3D11ShaderResourceView>  srvB = CreateSRVForBitmap(bufB);
    ID3D11ComputeShader* shader = GetOrCompileComputeShader(kPoissonHealHLSL, "csPoissonHeal", UavTypesOf({ bufA }));
    if (!snapSRV || !uavA || !srvA || !uavB || !srvB || !shader) {
        bufA->Release(); bufB->Release();
        return false;
    }

    PoissonHealParams p = {};
    p.offX = offX; p.offY = offY;
    p.x0 = x0; p.y0 = y0; p.x1 = x1; p.y1 = y1;
    p.width = static_cast<uint32_t>(W); p.height = static_cast<uint32_t>(H);
    if (!UploadComputeConstants(&p, sizeof(p))) { bufA->Release(); bufB->Release(); return false; }

    ID3D11Buffer* cbs[] = { _computeConstantBuffer.Get() };
    d3d->CSSetConstantBuffers(0, 1, cbs);
    UINT initialCounts[] = { 0 };
    const UINT gx = (static_cast<UINT>(regionW) + 7) / 8;
    const UINT gy = (static_cast<UINT>(regionH) + 7) / 8;

    // Ping-pong Jacobi. Iter 0 reads PrevTex = snapshot (initial guess = the
    // destination); iter i>0 reads whichever buffer the prior iter wrote.
    // Snapshot (t1) is bound every iter for the source laplacian + boundary pin.
    ID3D11UnorderedAccessView* uavs2[2] = { uavA.Get(), uavB.Get() };
    ID3D11ShaderResourceView*  srvs2[2] = { srvA.Get(), srvB.Get() };
    int writeIdx = 0;
    ID3D11ShaderResourceView* prevSRV = snapSRV.Get();
    for (int it = 0; it < iterations; ++it) {
        ID3D11UnorderedAccessView* uavs[] = { uavs2[writeIdx] };
        d3d->CSSetUnorderedAccessViews(0, 1, uavs, initialCounts);
        ID3D11ShaderResourceView* srvs[] = { prevSRV, snapSRV.Get() };
        d3d->CSSetShaderResources(0, 2, srvs);
        DispatchCompute(shader, gx, gy, 1);
        ID3D11UnorderedAccessView* nu[] = { nullptr };
        d3d->CSSetUnorderedAccessViews(0, 1, nu, initialCounts);
        ID3D11ShaderResourceView* ns[] = { nullptr, nullptr };
        d3d->CSSetShaderResources(0, 2, ns);
        prevSRV = srvs2[writeIdx];   // next iter reads what we just wrote
        writeIdx ^= 1;               // next iter writes the other buffer
    }
    // The last buffer written is the one BEFORE the final flip.
    ID2D1Bitmap1* resultBmp = (writeIdx ^ 1) == 0 ? bufA : bufB;

    // Blit the bbox region of the result into the canvas (matches Metal's
    // final region blit). CopySubresourceRegion needs equal formats (both RGBA8).
    ComPtr<ID3D11Texture2D> resTex = GetBackingTexture(resultBmp);
    ComPtr<ID3D11Texture2D> dstTex = GetBackingTexture(canvas);
    bool ok = false;
    if (resTex && dstTex) {
        D3D11_BOX box = {};
        box.left = static_cast<UINT>(x0); box.top = static_cast<UINT>(y0); box.front = 0;
        box.right = static_cast<UINT>(x1 + 1); box.bottom = static_cast<UINT>(y1 + 1); box.back = 1;
        d3d->CopySubresourceRegion(dstTex.Get(), 0, static_cast<UINT>(x0),
                                   static_cast<UINT>(y0), 0, resTex.Get(), 0, &box);
        ok = true;
    }

    bufA->Release(); bufB->Release();
    return ok;
}

void D2DRenderer::BrushClone(void* texture, void* sourceTex,
                             float curX, float curY,
                             float offX, float offY,
                             float radius, float hardness,
                             float opacity, void* maskTex) {
    // Mirrors MetalRenderer's `brushClone`: within a circular dab at
    // (curX, curY), sample the SEPARATE source texture at a fixed offset
    // (pos - off) and stamp it over the destination by opacity*falloff.
    // Reading the separate source (the pre-stroke snapshot) means overlapping
    // dabs never feed back. The selection mask clips the WRITE side only.
    if (!texture || !sourceTex || radius <= 0.0f) return;

    // GPU-first: scoped compute dispatch, no readback (matches Metal). Falls
    // back to the CPU readback path below only if the canvas isn't UAV-capable
    // or the source isn't RGBA8.
    if (TryComputeBrushClone(static_cast<ID2D1Bitmap1*>(texture),
                             static_cast<ID2D1Bitmap1*>(sourceTex),
                             static_cast<ID2D1Bitmap1*>(maskTex),
                             curX, curY, offX, offY, radius, hardness, opacity)) {
        return;
    }

    std::vector<uint8_t> srcRGBA;
    int srcW = 0, srcH = 0;
    if (!ReadStraightRGBA(_d2dContext.Get(), sourceTex, srcRGBA, srcW, srcH)) return;
    if (srcW <= 0 || srcH <= 0) return;

    std::vector<uint8_t> maskRGBA;
    int maskW = 0, maskH = 0;
    if (maskTex) {
        auto* mTex = static_cast<ID2D1Bitmap1*>(maskTex);
        D2D1_SIZE_U ms = mTex->GetPixelSize();
        maskW = static_cast<int>(ms.width);
        maskH = static_cast<int>(ms.height);
        maskRGBA.assign(static_cast<size_t>(maskW) * maskH * 4, 0);
        ReadTextureData(maskTex, maskW, maskH, maskRGBA.data());
    }

    const float effOpacity = std::max(0.0f, std::min(1.0f, opacity));
    const float effHardness = std::max(0.0f, std::min(1.0f, hardness));

    WithReadback(_d2dContext.Get(), texture, [&](uint8_t* rgba, int w, int h) {
        const int minX = std::max(0, static_cast<int>(curX - radius));
        const int minY = std::max(0, static_cast<int>(curY - radius));
        const int maxX = std::min(w, static_cast<int>(curX + radius + 1));
        const int maxY = std::min(h, static_cast<int>(curY + radius + 1));
        for (int py = minY; py < maxY; ++py) {
            for (int px = minX; px < maxX; ++px) {
                const float fx = px + 0.5f - curX;
                const float fy = py + 0.5f - curY;
                const float dist = std::sqrt(fx * fx + fy * fy);
                if (dist > radius) continue;

                const float t = dist / radius;
                const float falloffWidth = std::max(1.0f - effHardness, 0.001f);
                const float shape = 1.0f - SmoothStep01(0.0f, 1.0f,
                                        (t - effHardness) / falloffWidth);
                const float pixelWidth = 1.0f / std::max(radius, 1.0f);
                const float aa = 1.0f - SmoothStep01(1.0f - pixelWidth, 1.0f, t);
                const float falloff = shape * aa;

                int sx = static_cast<int>(std::floor(px + 0.5f - offX));
                int sy = static_cast<int>(std::floor(py + 0.5f - offY));
                sx = std::max(0, std::min(srcW - 1, sx));
                sy = std::max(0, std::min(srcH - 1, sy));
                const size_t sIdx = (static_cast<size_t>(sy) * srcW + sx) * 4;
                const size_t dIdx = (static_cast<size_t>(py) * w + px) * 4;

                float blendAmount = effOpacity * falloff;
                if (!maskRGBA.empty() && maskW > 0 && maskH > 0) {
                    const int mx = std::min(maskW - 1, std::max(0, px));
                    const int my = std::min(maskH - 1, std::max(0, py));
                    blendAmount *= maskRGBA[(static_cast<size_t>(my) * maskW + mx) * 4] / 255.0f;
                }
                blendAmount = blendAmount < 0.0f ? 0.0f : (blendAmount > 1.0f ? 1.0f : blendAmount);

                for (int k = 0; k < 4; ++k) {
                    rgba[dIdx + k] = LerpToU8(rgba[dIdx + k] / 255.0f,
                                              srcRGBA[sIdx + k] / 255.0f, blendAmount);
                }
            }
        }
    });
}

void D2DRenderer::BrushHeal(void* texture, void* sourceTex, void* blurredTex,
                            float curX, float curY,
                            float offX, float offY,
                            float radius, float hardness,
                            float opacity, void* maskTex) {
    // Mirrors MetalRenderer's `brushHeal`: tone-matched clone via frequency
    // separation. healed = clamp(sharp(src) - blur(src) + blur(dest)); keeps
    // the source's high-frequency detail but swaps its low-frequency tone for
    // the destination's, so a sampled patch blends in with no hard seam.
    if (!texture || !sourceTex || !blurredTex || radius <= 0.0f) return;

    // GPU-first: scoped compute dispatch, no readback. Falls back to the CPU
    // path below if the canvas isn't UAV-capable or a colour source isn't RGBA8.
    if (TryComputeBrushHeal(static_cast<ID2D1Bitmap1*>(texture),
                            static_cast<ID2D1Bitmap1*>(sourceTex),
                            static_cast<ID2D1Bitmap1*>(blurredTex),
                            static_cast<ID2D1Bitmap1*>(maskTex),
                            curX, curY, offX, offY, radius, hardness, opacity)) {
        return;
    }

    std::vector<uint8_t> srcRGBA, blurRGBA;
    int srcW = 0, srcH = 0, blurW = 0, blurH = 0;
    if (!ReadStraightRGBA(_d2dContext.Get(), sourceTex, srcRGBA, srcW, srcH)) return;
    if (!ReadStraightRGBA(_d2dContext.Get(), blurredTex, blurRGBA, blurW, blurH)) return;
    if (srcW <= 0 || srcH <= 0 || blurW <= 0 || blurH <= 0) return;

    std::vector<uint8_t> maskRGBA;
    int maskW = 0, maskH = 0;
    if (maskTex) {
        auto* mTex = static_cast<ID2D1Bitmap1*>(maskTex);
        D2D1_SIZE_U ms = mTex->GetPixelSize();
        maskW = static_cast<int>(ms.width);
        maskH = static_cast<int>(ms.height);
        maskRGBA.assign(static_cast<size_t>(maskW) * maskH * 4, 0);
        ReadTextureData(maskTex, maskW, maskH, maskRGBA.data());
    }

    const float effOpacity = std::max(0.0f, std::min(1.0f, opacity));
    const float effHardness = std::max(0.0f, std::min(1.0f, hardness));

    WithReadback(_d2dContext.Get(), texture, [&](uint8_t* rgba, int w, int h) {
        const int minX = std::max(0, static_cast<int>(curX - radius));
        const int minY = std::max(0, static_cast<int>(curY - radius));
        const int maxX = std::min(w, static_cast<int>(curX + radius + 1));
        const int maxY = std::min(h, static_cast<int>(curY + radius + 1));
        for (int py = minY; py < maxY; ++py) {
            for (int px = minX; px < maxX; ++px) {
                const float fx = px + 0.5f - curX;
                const float fy = py + 0.5f - curY;
                const float dist = std::sqrt(fx * fx + fy * fy);
                if (dist > radius) continue;

                const float t = dist / radius;
                const float falloffWidth = std::max(1.0f - effHardness, 0.001f);
                const float shape = 1.0f - SmoothStep01(0.0f, 1.0f,
                                        (t - effHardness) / falloffWidth);
                const float pixelWidth = 1.0f / std::max(radius, 1.0f);
                const float aa = 1.0f - SmoothStep01(1.0f - pixelWidth, 1.0f, t);
                const float falloff = shape * aa;

                int sx = static_cast<int>(std::floor(px + 0.5f - offX));
                int sy = static_cast<int>(std::floor(py + 0.5f - offY));
                const int ssx = std::max(0, std::min(srcW - 1, sx));
                const int ssy = std::max(0, std::min(srcH - 1, sy));
                const int bsx = std::max(0, std::min(blurW - 1, sx));
                const int bsy = std::max(0, std::min(blurH - 1, sy));
                const int bdx = std::max(0, std::min(blurW - 1, px));
                const int bdy = std::max(0, std::min(blurH - 1, py));

                const size_t sharpIdx = (static_cast<size_t>(ssy) * srcW + ssx) * 4;
                const size_t loSrcIdx = (static_cast<size_t>(bsy) * blurW + bsx) * 4;
                const size_t loDstIdx = (static_cast<size_t>(bdy) * blurW + bdx) * 4;
                const size_t dIdx = (static_cast<size_t>(py) * w + px) * 4;

                float blendAmount = effOpacity * falloff;
                if (!maskRGBA.empty() && maskW > 0 && maskH > 0) {
                    const int mx = std::min(maskW - 1, std::max(0, px));
                    const int my = std::min(maskH - 1, std::max(0, py));
                    blendAmount *= maskRGBA[(static_cast<size_t>(my) * maskW + mx) * 4] / 255.0f;
                }
                blendAmount = blendAmount < 0.0f ? 0.0f : (blendAmount > 1.0f ? 1.0f : blendAmount);

                // RGB: tone-transfer (source detail, destination tone). Alpha:
                // keep the source's, so transparent source stays transparent.
                for (int k = 0; k < 3; ++k) {
                    const float sharp = srcRGBA[sharpIdx + k] / 255.0f;
                    const float loSrc = blurRGBA[loSrcIdx + k] / 255.0f;
                    const float loDst = blurRGBA[loDstIdx + k] / 255.0f;
                    float healed = sharp - loSrc + loDst;
                    healed = healed < 0.0f ? 0.0f : (healed > 1.0f ? 1.0f : healed);
                    rgba[dIdx + k] = LerpToU8(rgba[dIdx + k] / 255.0f, healed, blendAmount);
                }
                rgba[dIdx + 3] = LerpToU8(rgba[dIdx + 3] / 255.0f,
                                          srcRGBA[sharpIdx + 3] / 255.0f, blendAmount);
            }
        }
    });
}

void D2DRenderer::PoissonHeal(void* texture, void* snapshotTex,
                              float offX, float offY,
                              int x0, int y0, int x1, int y1, int iterations) {
    // Mirrors MetalRenderer's `poissonHealStep` ping-pong: solve
    // laplacian(f) = laplacian(source) inside the bbox interior, with f pinned
    // to the destination snapshot on the boundary, via Jacobi iterations. The
    // source is the snapshot sampled at the clone offset. The full bbox region
    // (snapshot boundary ring + solved interior) is written back into texture.
    if (!texture || !snapshotTex || iterations <= 0) return;

    // GPU-first: ping-pong Jacobi on compute textures, no readback. Falls back
    // to the CPU path below if the textures aren't UAV/RGBA8-capable.
    if (TryComputePoissonHeal(static_cast<ID2D1Bitmap1*>(texture),
                              static_cast<ID2D1Bitmap1*>(snapshotTex),
                              offX, offY, x0, y0, x1, y1, iterations)) {
        return;
    }

    std::vector<uint8_t> snap;
    int W = 0, H = 0;
    if (!ReadStraightRGBA(_d2dContext.Get(), snapshotTex, snap, W, H)) return;
    if (W <= 0 || H <= 0) return;

    x0 = std::max(0, x0);
    y0 = std::max(0, y0);
    x1 = std::min(W - 1, x1);
    y1 = std::min(H - 1, y1);
    if (x1 - x0 < 2 || y1 - y0 < 2) return;

    const int bw = x1 - x0 + 1;
    const int bh = y1 - y0 + 1;
    const int ioffX = static_cast<int>(offX);
    const int ioffY = static_cast<int>(offY);

    auto snapAt = [&](int x, int y, int k) -> float {
        const int cx = std::max(0, std::min(W - 1, x));
        const int cy = std::max(0, std::min(H - 1, y));
        return snap[(static_cast<size_t>(cy) * W + cx) * 4 + k] / 255.0f;
    };

    // Two ping-pong buffers over the bbox (RGBA floats). Init = snapshot, so
    // the boundary ring is already pinned and the interior starts at dest.
    std::vector<float> prev(static_cast<size_t>(bw) * bh * 4);
    std::vector<float> next(static_cast<size_t>(bw) * bh * 4);
    for (int y = y0; y <= y1; ++y) {
        for (int x = x0; x <= x1; ++x) {
            const size_t li = (static_cast<size_t>(y - y0) * bw + (x - x0)) * 4;
            for (int k = 0; k < 4; ++k) prev[li + k] = snapAt(x, y, k);
        }
    }

    for (int it = 0; it < iterations; ++it) {
        for (int y = y0; y <= y1; ++y) {
            for (int x = x0; x <= x1; ++x) {
                const size_t li = (static_cast<size_t>(y - y0) * bw + (x - x0)) * 4;
                const bool interior = (x > x0 && x < x1 && y > y0 && y < y1);
                if (!interior) {
                    // Boundary: pin to the destination snapshot.
                    for (int k = 0; k < 4; ++k) next[li + k] = snapAt(x, y, k);
                    continue;
                }
                const int sx = x - ioffX;
                const int sy = y - ioffY;
                const size_t lL = (static_cast<size_t>(y - y0) * bw + (x - 1 - x0)) * 4;
                const size_t lR = (static_cast<size_t>(y - y0) * bw + (x + 1 - x0)) * 4;
                const size_t lU = (static_cast<size_t>(y - 1 - y0) * bw + (x - x0)) * 4;
                const size_t lD = (static_cast<size_t>(y + 1 - y0) * bw + (x - x0)) * 4;
                for (int k = 0; k < 3; ++k) {
                    const float lapG = 4.0f * snapAt(sx, sy, k)
                                       - snapAt(sx - 1, sy, k) - snapAt(sx + 1, sy, k)
                                       - snapAt(sx, sy - 1, k) - snapAt(sx, sy + 1, k);
                    float res = (prev[lL + k] + prev[lR + k] + prev[lU + k] + prev[lD + k] + lapG) * 0.25f;
                    res = res < 0.0f ? 0.0f : (res > 1.0f ? 1.0f : res);
                    next[li + k] = res;
                }
                next[li + 3] = snapAt(x, y, 3);
            }
        }
        prev.swap(next);
    }

    WithReadback(_d2dContext.Get(), texture, [&](uint8_t* rgba, int w, int h) {
        const int cx1 = std::min(x1, w - 1);
        const int cy1 = std::min(y1, h - 1);
        for (int y = y0; y <= cy1; ++y) {
            for (int x = x0; x <= cx1; ++x) {
                const size_t li = (static_cast<size_t>(y - y0) * bw + (x - x0)) * 4;
                const size_t di = (static_cast<size_t>(y) * w + x) * 4;
                for (int k = 0; k < 4; ++k) {
                    int iv = static_cast<int>(prev[li + k] * 255.0f + 0.5f);
                    rgba[di + k] = static_cast<uint8_t>(iv < 0 ? 0 : iv > 255 ? 255 : iv);
                }
            }
        }
    });
}

void* D2DRenderer::BlurTexture(void* texture, float sigma) {
    // CPU separable Gaussian, ported from MetalRenderer::BlurTexture +
    // separableGaussianBlur kernel. Two passes (H then V), Gaussian weights
    // exp(-i*i / (2*sigma^2)), kernelRadius = ceil(sigma*2.5), edge-clamped.
    // Metal's intermediate is a BGRA8 texture, so it rounds to 8-bit between
    // passes — we round the horizontal pass to bytes too, to match.
    if (!texture || !_d2dContext || sigma <= 0.0f) return nullptr;

    // GPU-first: two-pass separable compute blur. Falls back to the CPU path
    // below if the source isn't RGBA8/UAV-capable.
    if (ID2D1Bitmap1* gpu = TryComputeBlur(static_cast<ID2D1Bitmap1*>(texture), sigma)) {
        return gpu;
    }

    std::vector<uint8_t> src;
    int w = 0, h = 0;
    if (!ReadStraightRGBA(_d2dContext.Get(), texture, src, w, h)) return nullptr;
    if (w <= 0 || h <= 0) return nullptr;

    const int radius = std::max(1, static_cast<int>(std::ceil(sigma * 2.5f)));
    const float twoSigmaSq = 2.0f * sigma * sigma;
    std::vector<float> weights(static_cast<size_t>(radius) + 1);
    for (int i = 0; i <= radius; ++i) {
        weights[i] = std::exp(-static_cast<float>(i * i) / twoSigmaSq);
    }
    auto toU8 = [](float v) -> uint8_t {
        int iv = static_cast<int>(v + 0.5f);
        return static_cast<uint8_t>(iv < 0 ? 0 : iv > 255 ? 255 : iv);
    };

    // Pass 1: horizontal (src -> tmp), rounded to bytes (matches Metal).
    std::vector<uint8_t> tmp(static_cast<size_t>(w) * h * 4);
    for (int y = 0; y < h; ++y) {
        for (int x = 0; x < w; ++x) {
            float acc[4] = {0, 0, 0, 0};
            float wsum = 0.0f;
            for (int i = -radius; i <= radius; ++i) {
                const int sxp = std::max(0, std::min(w - 1, x + i));
                const float wgt = weights[std::abs(i)];
                const size_t idx = (static_cast<size_t>(y) * w + sxp) * 4;
                acc[0] += src[idx+0] * wgt; acc[1] += src[idx+1] * wgt;
                acc[2] += src[idx+2] * wgt; acc[3] += src[idx+3] * wgt;
                wsum += wgt;
            }
            const size_t o = (static_cast<size_t>(y) * w + x) * 4;
            tmp[o+0] = toU8(acc[0]/wsum); tmp[o+1] = toU8(acc[1]/wsum);
            tmp[o+2] = toU8(acc[2]/wsum); tmp[o+3] = toU8(acc[3]/wsum);
        }
    }
    // Pass 2: vertical (tmp -> out).
    std::vector<uint8_t> out(static_cast<size_t>(w) * h * 4);
    for (int y = 0; y < h; ++y) {
        for (int x = 0; x < w; ++x) {
            float acc[4] = {0, 0, 0, 0};
            float wsum = 0.0f;
            for (int i = -radius; i <= radius; ++i) {
                const int syp = std::max(0, std::min(h - 1, y + i));
                const float wgt = weights[std::abs(i)];
                const size_t idx = (static_cast<size_t>(syp) * w + x) * 4;
                acc[0] += tmp[idx+0] * wgt; acc[1] += tmp[idx+1] * wgt;
                acc[2] += tmp[idx+2] * wgt; acc[3] += tmp[idx+3] * wgt;
                wsum += wgt;
            }
            const size_t o = (static_cast<size_t>(y) * w + x) * 4;
            out[o+0] = toU8(acc[0]/wsum); out[o+1] = toU8(acc[1]/wsum);
            out[o+2] = toU8(acc[2]/wsum); out[o+3] = toU8(acc[3]/wsum);
        }
    }

    ID2D1Bitmap1* dst = AllocBitmap(_d2dContext.Get(), w, h);
    if (!dst) return nullptr;
    if (!UploadRGBA(dst, out.data(), w, h)) { dst->Release(); return nullptr; }
    return dst;
}

// ComputeKeyStats (#503)
//
// Per-key stats over an RGB-keyed ID map. Direct port of MetalRenderer.mm's
// `computeKeyStats` kernel: open-addressed hash table in a structured
// buffer, layout per slot (10 u32 cells) [key, count, sumXlo, sumXhi,
// sumYlo, sumYhi, minX, minY, maxX, maxY] after a 2-cell header
// [distinctCount, overflowFlag]. u64 sums via lo/hi pairs with carry
// detection (InterlockedAdd returns the ORIGINAL value). Integer atomics
// only, so results are platform-exact. The ID map is opaque where keyed
// (a in {0, 255}) so the premul unpack below is an identity in practice;
// it matches the readback path's unpremultiply for the general case.
namespace {

const char* kComputeKeyStatsHLSL = R"hlsl(
Texture2D<float4> KeyMap : register(t0);
RWStructuredBuffer<uint> Table : register(u0);

cbuffer Params : register(b0) {
    uint Width;
    uint Height;
    uint _pad0;
    uint _pad1;
};

static const uint KEYSTATS_SLOTS = 512u;
static const uint KEYSTATS_CELLS = 10u;
static const uint KEYSTATS_MAX_PROBES = 64u;
static const uint KEYSTATS_EMPTY = 0xFFFFFFFFu;

[numthreads(8, 8, 1)]
void csMain(uint3 gid : SV_DispatchThreadID) {
    if (gid.x >= Width || gid.y >= Height) return;
    float4 c = KeyMap.Load(int3(gid.xy, 0));
    uint a = (uint)round(c.a * 255.0);
    if (a == 0u) return;
    // D2D bitmaps store premultiplied RGBA; unpack to straight so keys
    // match the Mac (straight-alpha) kernel byte-for-byte. Identity for
    // the opaque pixels an ID map actually contains.
    float inv = (c.a > 0.0) ? (1.0 / c.a) : 0.0;
    uint r = (uint)round(saturate(c.r * inv) * 255.0);
    uint g = (uint)round(saturate(c.g * inv) * 255.0);
    uint b = (uint)round(saturate(c.b * inv) * 255.0);
    uint key = (r << 16) | (g << 8) | b;

    uint slot = (key * 2654435761u) % KEYSTATS_SLOTS;
    for (uint probe = 0u; probe < KEYSTATS_MAX_PROBES; probe++) {
        uint base = 2u + slot * KEYSTATS_CELLS;
        uint existing = Table[base];
        // InterlockedCompareExchange is strong; loop only to re-read the
        // claimed value after a lost race.
        if (existing == KEYSTATS_EMPTY) {
            uint prev;
            InterlockedCompareExchange(Table[base], KEYSTATS_EMPTY, key, prev);
            if (prev == KEYSTATS_EMPTY) {
                uint dc;
                InterlockedAdd(Table[0], 1u, dc);
                existing = key;
            } else {
                existing = prev;
            }
        }
        if (existing == key) {
            uint old;
            InterlockedAdd(Table[base + 1u], 1u, old);
            uint oldX;
            InterlockedAdd(Table[base + 2u], gid.x, oldX);
            if (oldX > 0xFFFFFFFFu - gid.x) InterlockedAdd(Table[base + 3u], 1u, old);
            uint oldY;
            InterlockedAdd(Table[base + 4u], gid.y, oldY);
            if (oldY > 0xFFFFFFFFu - gid.y) InterlockedAdd(Table[base + 5u], 1u, old);
            InterlockedMin(Table[base + 6u], gid.x);
            InterlockedMin(Table[base + 7u], gid.y);
            InterlockedMax(Table[base + 8u], gid.x);
            InterlockedMax(Table[base + 9u], gid.y);
            return;
        }
        slot = (slot + 1u) % KEYSTATS_SLOTS;
    }
    uint prevOverflow;
    InterlockedExchange(Table[1], 1u, prevOverflow);
}
)hlsl";

struct KeyStatsParams {
    uint32_t width, height, _pad0, _pad1;
};
static_assert(sizeof(KeyStatsParams) % 16 == 0,
              "KeyStatsParams must be 16-byte aligned for cbuffer upload");

}  // namespace

bool D2DRenderer::ComputeKeyStats(void* keyMapTexture, int width, int height,
                                  std::vector<IRenderer::KeyStatsEntry>& outStats) {
    const auto d3d = _d3dContext.Lock();
    if (!keyMapTexture || !_d3dDevice || !d3d || width <= 0 || height <= 0) return false;
    auto* bitmap = static_cast<ID2D1Bitmap1*>(keyMapTexture);

    ComPtr<ID3D11ShaderResourceView> srv = CreateSRVForBitmap(bitmap);
    if (!srv) return false;  // e.g. WIC-loaded bitmap without SRV bind — caller falls back

    ID3D11ComputeShader* shader = GetOrCompileComputeShader(kComputeKeyStatsHLSL, "csMain");
    if (!shader) return false;

    // Layout must match the kernel: 2-cell header + 512 slots x 10 cells.
    constexpr uint32_t kSlots = 512;
    constexpr uint32_t kCells = 10;
    constexpr uint32_t kTotalCells = 2 + kSlots * kCells;
    std::vector<uint32_t> initData(kTotalCells, 0u);
    for (uint32_t s = 0; s < kSlots; s++) {
        uint32_t* slot = initData.data() + 2 + s * kCells;
        slot[0] = 0xFFFFFFFFu;  // key sentinel (empty)
        slot[6] = 0xFFFFFFFFu;  // minX
        slot[7] = 0xFFFFFFFFu;  // minY
    }

    D3D11_BUFFER_DESC bd = {};
    bd.ByteWidth = kTotalCells * sizeof(uint32_t);
    bd.Usage = D3D11_USAGE_DEFAULT;
    bd.BindFlags = D3D11_BIND_UNORDERED_ACCESS;
    bd.MiscFlags = D3D11_RESOURCE_MISC_BUFFER_STRUCTURED;
    bd.StructureByteStride = sizeof(uint32_t);
    D3D11_SUBRESOURCE_DATA init = {};
    init.pSysMem = initData.data();
    ComPtr<ID3D11Buffer> table;
    if (FAILED(_d3dDevice->CreateBuffer(&bd, &init, table.GetAddressOf()))) return false;

    D3D11_UNORDERED_ACCESS_VIEW_DESC uavDesc = {};
    uavDesc.Format = DXGI_FORMAT_UNKNOWN;
    uavDesc.ViewDimension = D3D11_UAV_DIMENSION_BUFFER;
    uavDesc.Buffer.NumElements = kTotalCells;
    ComPtr<ID3D11UnorderedAccessView> tableUav;
    if (FAILED(_d3dDevice->CreateUnorderedAccessView(table.Get(), &uavDesc,
                                                     tableUav.GetAddressOf()))) return false;

    KeyStatsParams params = {
        (uint32_t)width, (uint32_t)height, 0u, 0u
    };
    if (!UploadComputeConstants(&params, sizeof(params))) return false;

    // Reading the bitmap through an SRV: push D2D's batched commands first
    // so the dispatch sees consistent pixels.
    FlushFrameDraws();

    ID3D11ShaderResourceView* srvs[] = { srv.Get() };
    d3d->CSSetShaderResources(0, 1, srvs);
    ID3D11UnorderedAccessView* uavs[] = { tableUav.Get() };
    UINT initialCounts[] = { 0 };
    d3d->CSSetUnorderedAccessViews(0, 1, uavs, initialCounts);
    ID3D11Buffer* cbs[] = { _computeConstantBuffer.Get() };
    d3d->CSSetConstantBuffers(0, 1, cbs);

    DispatchCompute(shader, (UINT)((width + 7) / 8), (UINT)((height + 7) / 8), 1);

    ID3D11ShaderResourceView* nullSrvs[] = { nullptr };
    d3d->CSSetShaderResources(0, 1, nullSrvs);
    ID3D11UnorderedAccessView* nullUavs[] = { nullptr };
    d3d->CSSetUnorderedAccessViews(0, 1, nullUavs, initialCounts);

    // The tiny table IS the readback: Map on the staging copy blocks until
    // the dispatch completes — one bounded sync on ~20 KB instead of the
    // old full-canvas ReadTextureData in the floodFillTo* executors.
    D3D11_BUFFER_DESC sd = bd;
    sd.Usage = D3D11_USAGE_STAGING;
    sd.BindFlags = 0;
    sd.MiscFlags = 0;
    sd.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
    ComPtr<ID3D11Buffer> staging;
    if (FAILED(_d3dDevice->CreateBuffer(&sd, nullptr, staging.GetAddressOf()))) return false;
    d3d->CopyResource(staging.Get(), table.Get());

    D3D11_MAPPED_SUBRESOURCE mapped = {};
    if (FAILED(d3d->Map(staging.Get(), 0, D3D11_MAP_READ, 0, &mapped))) return false;
    const uint32_t* cells = (const uint32_t*)mapped.pData;

    bool ok = (cells[1] == 0);  // probe overflow → caller falls back
    if (ok) {
        outStats.clear();
        outStats.reserve(cells[0]);
        for (uint32_t s = 0; s < kSlots; s++) {
            const uint32_t* slot = cells + 2 + s * kCells;
            if (slot[0] == 0xFFFFFFFFu) continue;
            IRenderer::KeyStatsEntry e;
            e.key = slot[0];
            e.count = slot[1];
            e.sumX = ((uint64_t)slot[3] << 32) | slot[2];
            e.sumY = ((uint64_t)slot[5] << 32) | slot[4];
            e.minX = slot[6];
            e.minY = slot[7];
            e.maxX = slot[8];
            e.maxY = slot[9];
            outStats.push_back(e);
        }
    }
    d3d->Unmap(staging.Get(), 0);
    return ok;
}

IRenderer::ShaderResult D2DRenderer::CompileAndRunShader(
    const std::string& source,
    void* inputTexture,
    int width, int height,
    float paramX, float paramY, float paramZ, float paramW,
    const std::vector<void*>& additionalTextures,
    const std::vector<float>& userUniforms,
    ShaderOutputFormat outputFormat) {
    const auto d3d = _d3dContext.Lock();
    if (width <= 0 || height <= 0 || !_d3dDevice || !d3d) {
        return { nullptr, "invalid device or dimensions" };
    }

    // 1. The output format (compute-capable, premul). #429/#430: honor the
    //    requested output format — RGBA8 default; RGBA16F for data intermediates
    //    that band at 8 bits (bevel/distance height); RGBA32F for AEDT sub-pixel
    //    seed coords; MatchInput mirrors the input's format so a transformer in
    //    a 16F chain doesn't re-quantize to 8-bit. Mirrors MetalRenderer.
    DXGI_FORMAT outFormat = DXGI_FORMAT_R8G8B8A8_UNORM;
    if (outputFormat == ShaderOutputFormat::RGBA16F) {
        outFormat = DXGI_FORMAT_R16G16B16A16_FLOAT;
    } else if (outputFormat == ShaderOutputFormat::RGBA32F) {
        outFormat = DXGI_FORMAT_R32G32B32A32_FLOAT;
    } else if (outputFormat == ShaderOutputFormat::MatchInput && inputTexture) {
        const DXGI_FORMAT inFmt =
            static_cast<ID2D1Bitmap1*>(inputTexture)->GetPixelFormat().format;
        // BGRA8 inputs (legacy WIC-loaded bitmaps) match to RGBA8 — same 8-bit
        // precision, and BGRA8 UAV typed-stores aren't universal on D3D11.
        if (inFmt == DXGI_FORMAT_R16G16B16A16_FLOAT ||
            inFmt == DXGI_FORMAT_R32G32B32A32_FLOAT) {
            outFormat = inFmt;
        }
    }
    // Float wins (docs/design/height-precision.md rule 1): an extra input wider
    // than the main one widens the output (Metal twin in CompileAndRunShader).
    if (outputFormat == ShaderOutputFormat::MatchInput) {
        for (void* extra : additionalTextures) {
            const DXGI_FORMAT f = ComputeFormatMatchingInput(static_cast<ID2D1Bitmap1*>(extra));
            if (FloatFormatRank(f) > FloatFormatRank(outFormat)) outFormat = f;
        }
    }

    // 2. Compile (or fetch cached) HLSL compute shader, for that format's u0
    //    type. Entry point matches `executor.ts`'s emitted kernel name and the
    //    MSL contract.
    std::string compileError;
    const UavTypes uavTypes{ uint8_t(IsUnormUavFormat(outFormat) ? 1 : 0) };
    ID3D11ComputeShader* shader =
        GetOrCompileComputeShaderWithError(source, "shaderMain", compileError, uavTypes);
    if (!shader) {
        return { nullptr, compileError.empty() ? std::string("shader compile failed")
                                                 : compileError };
    }

    // 3. Allocate the output bitmap.
    ID2D1Bitmap1* outBitmap =
        AllocComputeBitmap(width, height, D2D1_ALPHA_MODE_PREMULTIPLIED, outFormat);
    if (!outBitmap) return { nullptr, "AllocComputeBitmap failed" };

    ComPtr<ID3D11UnorderedAccessView> uav = CreateUAVForBitmap(outBitmap);
    if (!uav) {
        outBitmap->Release();
        return { nullptr, "CreateUAVForBitmap failed" };
    }

    // 4. Fallback 1x1 transparent texture for null inputs. Matches Mac's
    //    blank-input + 1x1-fallback behaviour so generator shaders (no input
    //    connected) and partially-bound multi-input shaders don't sample
    //    undefined memory.
    ComPtr<ID3D11Texture2D> fallbackTex;
    ComPtr<ID3D11ShaderResourceView> fallbackSrv;
    auto getFallbackSrv = [&]() -> ID3D11ShaderResourceView* {
        if (fallbackSrv) return fallbackSrv.Get();
        D3D11_TEXTURE2D_DESC desc = {};
        desc.Width = 1; desc.Height = 1; desc.MipLevels = 1; desc.ArraySize = 1;
        desc.Format = DXGI_FORMAT_R8G8B8A8_UNORM;
        desc.SampleDesc.Count = 1;
        desc.Usage = D3D11_USAGE_IMMUTABLE;
        desc.BindFlags = D3D11_BIND_SHADER_RESOURCE;
        const uint32_t zero = 0;
        D3D11_SUBRESOURCE_DATA init = { &zero, sizeof(zero), 0 };
        if (FAILED(_d3dDevice->CreateTexture2D(&desc, &init, fallbackTex.GetAddressOf()))) return nullptr;
        if (FAILED(_d3dDevice->CreateShaderResourceView(fallbackTex.Get(), nullptr,
                                                        fallbackSrv.GetAddressOf()))) return nullptr;
        return fallbackSrv.Get();
    };

    // 5. Input SRVs. Same texture binds at t0 (read) and t1 (sample) — matches
    //    the MSL kernel which uses textures 0 + 1 for inTex + inTexSampled.
    ComPtr<ID3D11ShaderResourceView> inputSrv;
    if (inputTexture) {
        inputSrv = CreateSRVForBitmap(static_cast<ID2D1Bitmap1*>(inputTexture));
    }
    ID3D11ShaderResourceView* inputBinding = inputSrv ? inputSrv.Get() : getFallbackSrv();
    if (!inputBinding) {
        outBitmap->Release();
        return { nullptr, "input SRV allocation failed" };
    }

    // 6. Additional inputs at t3+ (slot t2 is unused — Mac's outputTexture
    //    sits at texture slot 2; HLSL puts outTex on register space u0 so t2
    //    stays empty here). Null inputs fall back to the 1×1 transparent SRV.
    std::vector<ComPtr<ID3D11ShaderResourceView>> extraSrvHolders(additionalTextures.size());
    std::vector<ID3D11ShaderResourceView*> extraBindings(additionalTextures.size(), nullptr);
    for (size_t i = 0; i < additionalTextures.size(); ++i) {
        if (additionalTextures[i]) {
            extraSrvHolders[i] = CreateSRVForBitmap(
                static_cast<ID2D1Bitmap1*>(additionalTextures[i]));
        }
        extraBindings[i] = extraSrvHolders[i] ? extraSrvHolders[i].Get() : getFallbackSrv();
    }

    // 7. Linear-clamp sampler at s0.
    ComPtr<ID3D11SamplerState> sampler;
    D3D11_SAMPLER_DESC sd = {};
    sd.Filter = D3D11_FILTER_MIN_MAG_MIP_LINEAR;
    sd.AddressU = sd.AddressV = sd.AddressW = D3D11_TEXTURE_ADDRESS_CLAMP;
    sd.MinLOD = 0;
    sd.MaxLOD = D3D11_FLOAT32_MAX;
    if (FAILED(_d3dDevice->CreateSamplerState(&sd, sampler.GetAddressOf()))) {
        outBitmap->Release();
        return { nullptr, "CreateSamplerState failed" };
    }

    // 8. Params cbuffer at b0 (float4 packed time / aspect / user).
    struct ParamsBuf { float x, y, z, w; };
    ParamsBuf params = { paramX, paramY, paramZ, paramW };
    if (!UploadComputeConstants(&params, sizeof(params))) {
        outBitmap->Release();
        return { nullptr, "UploadComputeConstants failed" };
    }

    // 9. User-uniform cbuffer at b1 (one float4 per declared uniform input).
    //    Sized to a multiple of 16 bytes; HLSL cbuffers require 16-byte
    //    alignment. Always bind at least one zeroed float4 so shaders that
    //    declare `_u0` compile/run cleanly even with no inputs connected.
    ComPtr<ID3D11Buffer> userUniformsBuf;
    {
        const size_t requested = std::max<size_t>(userUniforms.size() * sizeof(float),
                                                    sizeof(float) * 4);
        const size_t aligned = ((requested + 15) / 16) * 16;
        std::vector<uint8_t> data(aligned, 0);
        if (!userUniforms.empty()) {
            std::memcpy(data.data(), userUniforms.data(),
                        userUniforms.size() * sizeof(float));
        }
        D3D11_BUFFER_DESC bd = {};
        bd.ByteWidth = static_cast<UINT>(aligned);
        bd.Usage = D3D11_USAGE_IMMUTABLE;
        bd.BindFlags = D3D11_BIND_CONSTANT_BUFFER;
        D3D11_SUBRESOURCE_DATA init = { data.data(), 0, 0 };
        if (FAILED(_d3dDevice->CreateBuffer(&bd, &init, userUniformsBuf.GetAddressOf()))) {
            outBitmap->Release();
            return { nullptr, "user-uniform cbuffer allocation failed" };
        }
    }

    // 10. Bind everything and dispatch.
    ID3D11UnorderedAccessView* uavs[] = { uav.Get() };
    UINT initial[] = { 0 };
    d3d->CSSetUnorderedAccessViews(0, 1, uavs, initial);

    const UINT srvCount = static_cast<UINT>(3 + extraBindings.size());
    std::vector<ID3D11ShaderResourceView*> srvSlots(srvCount, nullptr);
    srvSlots[0] = inputBinding;
    srvSlots[1] = inputBinding;
    // srvSlots[2] stays null (u0's slot, on a different register space).
    for (size_t i = 0; i < extraBindings.size(); ++i) {
        srvSlots[3 + i] = extraBindings[i];
    }
    d3d->CSSetShaderResources(0, srvCount, srvSlots.data());

    // s1: the repeat twin, for a kernel reading a tiling image round the edge
    // (js/src/nodes/_kernel.ts `edges`).
    ID3D11SamplerState* samplers[] = { sampler.Get(), GetLinearWrapSampler() };
    d3d->CSSetSamplers(0, 2, samplers);

    ID3D11Buffer* cbs[] = { _computeConstantBuffer.Get(), userUniformsBuf.Get() };
    d3d->CSSetConstantBuffers(0, 2, cbs);

    const UINT groupX = (static_cast<UINT>(width) + 7) / 8;
    const UINT groupY = (static_cast<UINT>(height) + 7) / 8;
    DispatchCompute(shader, groupX, groupY, 1);

    // 11. Unbind UAV + SRVs so D2D can re-bind the bitmap as a draw target,
    //     and the next dispatch starts clean.
    ID3D11UnorderedAccessView* nullUav[] = { nullptr };
    d3d->CSSetUnorderedAccessViews(0, 1, nullUav, initial);
    std::vector<ID3D11ShaderResourceView*> nullSrvs(srvCount, nullptr);
    d3d->CSSetShaderResources(0, srvCount, nullSrvs.data());
    ID3D11SamplerState* nullSamplers[] = { nullptr, nullptr };
    d3d->CSSetSamplers(0, 2, nullSamplers);

    return { outBitmap, "" };
}

void* D2DRenderer::RotateTexture90(void* texture, bool clockwise) {
    // CPU 90° rotation. Output dimensions are (srcH, srcW) — swapped.
    // Mirrors the MSL `rotateTexture90` kernel: CW → output(x, y) =
    // input(y, outW - 1 - x); CCW → output(x, y) = input(outH - 1 - y, x).
    if (!texture) return nullptr;
    auto* src = static_cast<ID2D1Bitmap1*>(texture);
    D2D1_SIZE_U size = src->GetPixelSize();
    const int sw = static_cast<int>(size.width);
    const int sh = static_cast<int>(size.height);
    if (sw <= 0 || sh <= 0) return nullptr;

    std::vector<uint8_t> srcRGBA(static_cast<size_t>(sw) * sh * 4);
    if (!ReadTextureData(texture, sw, sh, srcRGBA.data())) return nullptr;

    const int outW = sh;
    const int outH = sw;
    std::vector<uint8_t> outRGBA(static_cast<size_t>(outW) * outH * 4);
    for (int y = 0; y < outH; ++y) {
        for (int x = 0; x < outW; ++x) {
            int sxp, syp;
            if (clockwise) {
                sxp = y;
                syp = outW - 1 - x;
            } else {
                sxp = outH - 1 - y;
                syp = x;
            }
            const int srcIdx = (syp * sw + sxp) * 4;
            const int dstIdx = (y * outW + x) * 4;
            outRGBA[dstIdx + 0] = srcRGBA[srcIdx + 0];
            outRGBA[dstIdx + 1] = srcRGBA[srcIdx + 1];
            outRGBA[dstIdx + 2] = srcRGBA[srcIdx + 2];
            outRGBA[dstIdx + 3] = srcRGBA[srcIdx + 3];
        }
    }
    ID2D1Bitmap1* out = AllocBitmap(_d2dContext.Get(), outW, outH);
    if (!out) return nullptr;
    // `outRGBA` holds PREMULTIPLIED bytes: ReadTextureData returns premul and a
    // 90 rotation is a pure permutation, so the premul relationship is intact.
    // UploadRGBA would re-premultiply (darkening semi-transparent pixels;
    // two rotations would compound the error as alpha-squared).
    if (!UploadPremulRGBA(out, outRGBA.data(), outW, outH)) {
        out->Release();
        return nullptr;
    }
    return out;
}

// GenerateSDFShapeTexture (HLSL, #162)
//
// Direct port of MetalRenderer.mm's `generateSDFShape` kernel: 19 Inigo
// Quilez SDF primitives dispatched through `evaluateSDFShape`, automatic
// ~1.5px AA band, dual outputs (grayscale SDF + premultiplied colored
// image). The `Size` cbuffer field is layout-parity only — the JS caller
// bakes size into paramA-D via packShapeParams, same as Mac.
namespace {

constexpr const char* kGenerateSDFShapeHLSL = R"hlsl(
RWTexture2D<float4> SdfOut   : register(u0);
RWTexture2D<float4> ImageOut : register(u1);

cbuffer Params : register(b0) {
    int   Width;
    int   Height;
    int   ShapeType;
    int   _pad0;
    float Size;
    float EdgeBand;
    float Rotation;
    float OffsetX;
    float OffsetY;
    float ParamA;
    float ParamB;
    float ParamC;
    float ParamD;
    float Stretch;   // #1213: 1 = per-axis shape space (old boards)
    float _pad2;
    float _pad3;
    float4 FillColor;
    float4 EdgeColor;
    float4 BgColor;
};

static const float kPI    = 3.14159265358979323846;
static const float kSQRT2 = 1.41421356237309504880;

// --- SDF primitives (Inigo Quilez) ---

float sdCircle_f(float2 p, float r) {
    return length(p) - r;
}

float sdBox_f(float2 p, float2 b) {
    float2 d = abs(p) - b;
    return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
}

float sdRoundedBox_f(float2 p, float2 b, float r) {
    float cr = min(r, min(b.x, b.y));
    float2 d = abs(p) - b + cr;
    return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - cr;
}

float sdEllipse_f(float2 p, float2 ab) {
    // Handle near-circular case to avoid division by zero
    float ratio = abs(ab.x - ab.y) / max(ab.x, max(ab.y, 1e-10));
    if (ratio < 0.001) {
        float r = (ab.x + ab.y) * 0.5;
        return length(p) - r;
    }

    float2 pa = abs(p);
    if (pa.x > pa.y) { pa = pa.yx; ab = ab.yx; }
    float l = ab.y * ab.y - ab.x * ab.x;
    float m = ab.x * pa.x / l;
    float m2 = m * m;
    float n = ab.y * pa.y / l;
    float n2 = n * n;
    float c = (m2 + n2 - 1.0) / 3.0;
    float c3 = c * c * c;
    float q = c3 + m2 * n2 * 2.0;
    float d = c3 + m2 * n2;
    float g = m + m * n2;
    float co;
    if (d < 0.0) {
        float h = acos(q / c3) / 3.0;
        float s = cos(h);
        float t = sin(h) * sqrt(3.0);
        float rx = sqrt(-c * (s + t + 2.0) + m2);
        float ry = sqrt(-c * (s - t + 2.0) + m2);
        co = (ry + sign(l) * rx + abs(g) / (rx * ry) - m) / 2.0;
    } else {
        float h = 2.0 * m * n * sqrt(d);
        float s = sign(q + h) * pow(abs(q + h), 1.0 / 3.0);
        float u = sign(q - h) * pow(abs(q - h), 1.0 / 3.0);
        float rx = -s - u - c * 4.0 + 2.0 * m2;
        float ry = (s - u) * sqrt(3.0);
        float rm = sqrt(rx * rx + ry * ry);
        co = (ry / sqrt(rm - rx) + 2.0 * g / rm - m) / 2.0;
    }
    float2 r2 = ab * float2(co, sqrt(1.0 - co * co));
    return length(r2 - pa) * sign(pa.y - r2.y);
}

float sdCapsule_f(float2 p, float len, float radius) {
    // Horizontal capsule centered at origin
    float halfLen = len * 0.5;
    float qx = abs(p.x) - max(0.0, halfLen);
    return sqrt(max(0.0, qx) * max(0.0, qx) + p.y * p.y) - radius;
}

float sdRhombus_f(float2 p, float2 b) {
    float2 q = abs(p);
    float h = clamp((-2.0 * dot(q, b) + dot(b, b)) / dot(b, b), -1.0, 1.0);
    float d = length(q - 0.5 * b * float2(1.0 - h, 1.0 + h));
    return d * sign(q.x * b.y + q.y * b.x - b.x * b.y);
}

float sdEquilateralTriangle_f(float2 p, float r) {
    const float k = sqrt(3.0);
    float2 q = float2(abs(p.x) - r, p.y + r / k);
    if (q.x + k * q.y > 0.0) q = float2(q.x - k * q.y, -k * q.x - q.y) / 2.0;
    q.x -= clamp(q.x, -2.0 * r, 0.0);
    return -length(q) * sign(q.y);
}

float sdIsoscelesTriangle_f(float2 p, float2 q_param) {
    float2 pa = abs(p);
    pa.y += q_param.y * 0.5;
    float hw = q_param.x * 0.5;
    float2 a = pa - float2(hw, 0.0);
    float2 b_vec = float2(-hw, q_param.y);
    float2 ba = b_vec - float2(hw, 0.0);
    float t = clamp(dot(a, ba) / dot(ba, ba), 0.0, 1.0);
    float2 cp = float2(hw, 0.0) + ba * t - pa;
    float2 bp = float2(clamp(pa.x, -hw, hw) - pa.x, -pa.y + q_param.y * 0.5);
    float d1 = dot(cp, cp);
    float d2 = dot(bp, bp);
    float s = max(-(pa.y * hw - pa.x * q_param.y), pa.y - q_param.y * 0.5);
    return (s < 0.0 ? -1.0 : 1.0) * sqrt(min(d1, d2));
}

float sdPentagon_f(float2 p, float r) {
    // IQ's pentagon SDF using k-vector folding
    const float3 k = float3(0.809016994, 0.587785252, 0.726542528);
    p.x = abs(p.x);
    // First fold
    p -= 2.0 * min(dot(float2(-k.x, k.y), p), 0.0) * float2(-k.x, k.y);
    // Second fold
    p -= 2.0 * min(dot(float2(k.x, k.y), p), 0.0) * float2(k.x, k.y);
    // Distance to edge
    p -= float2(clamp(p.x, -r * k.z, r * k.z), r);
    return length(p) * sign(p.y);
}

float sdHexagon_f(float2 p, float r) {
    // IQ's hexagon SDF using k-vector folding
    const float3 k = float3(-0.866025404, 0.5, 0.577350269);
    p = abs(p);
    // Fold
    p -= 2.0 * min(dot(k.xy, p), 0.0) * k.xy;
    // Distance to edge
    p -= float2(clamp(p.x, -k.z * r, k.z * r), r);
    return length(p) * sign(p.y);
}

float sdOctagon_f(float2 p, float r) {
    // IQ's octagon SDF using k-vector folding
    const float3 k = float3(-0.9238795325, 0.3826834323, 0.4142135623);
    p = abs(p);
    // First fold
    p -= 2.0 * min(dot(float2(k.x, k.y), p), 0.0) * float2(k.x, k.y);
    // Second fold
    p -= 2.0 * min(dot(float2(-k.x, k.y), p), 0.0) * float2(-k.x, k.y);
    // Distance to edge
    p -= float2(clamp(p.x, -k.z * r, k.z * r), r);
    return length(p) * sign(p.y);
}

float sdPie_f(float2 p, float angle, float r) {
    // Handle boundary cases
    if (angle <= 0.001) {
        // Angle ~0: nothing visible, return large positive distance
        return length(p) + r;
    }
    if (angle >= kPI * 2.0 - 0.001) {
        // Angle ~360: full circle
        return length(p) - r;
    }
    float ha = angle * 0.5;
    float2 sc = float2(sin(ha), cos(ha));
    float2 q = float2(abs(p.x), p.y);
    float l = length(q) - r;
    float m = length(q - sc * clamp(dot(q, sc), 0.0, r));
    return max(l, m * sign(sc.y * q.x - sc.x * q.y));
}

// Pie, Arc and Ring all sweep `angle` radians centred on +y (#719). Arc is
// IQ's capped arc: the band inside the wedge, round caps at its two ends.
float sdArc_f(float2 p, float angle, float r, float w) {
    float ha = angle * 0.5;
    float2 sc = float2(sin(ha), cos(ha));
    float2 q = float2(abs(p.x), p.y);
    if (sc.y * q.x > sc.x * q.y) {
        return length(q - sc * r) - w * 0.5;
    }
    return abs(length(q) - r) - w * 0.5;
}

// Ring: the annulus cut flat to the wedge (no caps).
float sdRing_f(float2 p, float angle, float r, float w) {
    if (angle >= kPI * 2.0) {
        return abs(length(p) - r) - w * 0.5;
    }
    if (angle <= 0.001) {
        return length(p) + r;
    }
    float ha = angle * 0.5;
    float2 sc = float2(sin(ha), cos(ha));
    float2 q = float2(abs(p.x), p.y);
    float rd = abs(length(q) - r) - w * 0.5;
    return max(rd, sc.y * q.x - sc.x * q.y);
}

float sdHeart_f(float2 p, float r) {
    // IQ's heart SDF, scaled by r
    float2 q = float2(abs(p.x / r), -p.y / r + 0.5);

    if (q.y + q.x > 1.0) {
        float2 d = q - float2(0.25, 0.75);
        return (length(d) - kSQRT2 / 4.0) * r;
    }
    float dot1 = q.x * q.x + (q.y - 1.0) * (q.y - 1.0);
    float m = max(q.x + q.y, 0.0) * 0.5;
    float2 d2 = q - float2(m, m);
    float dot2 = d2.x * d2.x + d2.y * d2.y;
    return sqrt(min(dot1, dot2)) * sign(q.x - q.y) * r;
}

float sdCross_f(float2 p, float b, float h, float r) {
    // IQ's cross SDF - b is arm width, h is arm length, r is corner radius
    float2 q = abs(p);
    // Swap so q.x >= q.y
    if (q.y > q.x) q = q.yx;
    // Distance to cross shape
    float dx = q.x - h;
    float dy = q.y - b;
    float k = max(dy, dx);
    float2 w;
    if (k > 0.0) {
        w = float2(max(dx, 0.0), max(dy, 0.0));
    } else {
        w = float2(b - q.x, -k);
    }
    return sign(k) * length(max(w, 0.0)) - r;
}

float sdMoon_f(float2 p, float d, float ra, float rb) {
    // IQ's moon SDF: d=distance, ra=outer radius, rb=inner radius
    float qx = p.x;
    float qy = abs(p.y);
    float a = (ra * ra - rb * rb + d * d) / (2.0 * d);
    float b = sqrt(max(ra * ra - a * a, 0.0));
    if (d * (qx * b - qy * a) > d * d * max(b - qy, 0.0)) {
        return length(float2(qx - a, qy - b));
    }
    return max(length(float2(qx, qy)) - ra,
              -(length(float2(qx - d, qy)) - rb));
}

float sdEgg_f(float2 p, float he, float ra, float rb, float bu) {
    // IQ's egg SDF: he=height, ra=bottom radius, rb=top radius, bu=bulge
    // Precompute shape parameters
    float r = 0.5 * (he + ra + rb) / bu;
    float da = r - ra;
    float db = r - rb;
    float y = (db * db - da * da - he * he) / (2.0 * he);
    float x = sqrt(max(0.0, da * da - y * y));

    // Per-pixel evaluation (negate p.y so pointy end is at top)
    float qx = abs(p.x);
    float qy = -p.y;
    float k = qy * x - qx * y;
    if (k > 0.0 && k < he * (qx + x)) {
        return length(float2(qx + x, qy + y)) - r;
    }
    return min(length(float2(qx, qy)) - ra,
               length(float2(qx, qy - he)) - rb);
}

float sdVesica_f(float2 p, float w, float h) {
    // IQ's vesica: tips on x at w, h the half-thickness. A taller one is the
    // lens stood on end (its arcs pass a half-circle when h > w, two round
    // lobes). Twin of sdf.ts sdVesica.
    if (h > w) { p = p.yx; float t = w; w = h; h = t; }
    float d = 0.5 * (w * w - h * h) / h;
    float2 q = abs(p);
    if (w * q.y < d * (q.x - w)) {
        return length(float2(q.x - w, q.y));
    }
    return length(float2(q.x, q.y + d)) - (d + h);
}

float evaluateSDFShape(float2 p, int shapeType,
                       float A, float B, float C, float D) {
    switch (shapeType) {
        case 0:  return sdCircle_f(p, A);
        case 1:  return sdBox_f(p, float2(A, B));
        case 2:  return sdRoundedBox_f(p, float2(A, B), C);
        case 3:  return sdEllipse_f(p, float2(A, B));
        case 4:  return sdCapsule_f(p, A, B);
        case 5: {
            // Trapezoid: A=r1 (half-width bottom), B=r2 (half-width top), C=he (half-height)
            float r1 = A, r2 = B, he = C;
            float2 k1 = float2(r2, he);
            float2 k2 = float2(r2 - r1, 2.0 * he);
            float qx = abs(p.x);
            float qy = p.y;
            float cax = qx - min(qx, qy < 0.0 ? r1 : r2);
            float cay = abs(qy) - he;
            float k2Dot = dot(k2, k2);
            float sbx = qx - r1, sby = qy + he;
            float t = clamp((sbx * k2.x + sby * k2.y) / k2Dot, 0.0, 1.0);
            float cbx = sbx - k2.x * t, cby = sby - k2.y * t;
            float s = (cbx < 0.0 && cay < 0.0) ? -1.0 : 1.0;
            return s * sqrt(min(cax * cax + cay * cay, cbx * cbx + cby * cby));
        }
        case 6:  return sdBox_f(float2(p.x - (p.y > 0.0 ? 1.0 : -1.0) * C * (abs(p.y) / B), abs(p.y)), float2(A, B));
        case 7:  return sdEquilateralTriangle_f(p, A);
        case 8:  return sdPentagon_f(p, A);
        case 9:  return sdHexagon_f(p, A);
        case 10: return sdOctagon_f(p, A);
        case 11: return sdPie_f(p, A, B);
        case 12: return sdArc_f(p, A, B, C);
        case 13: return sdRing_f(p, A, B, C);
        case 14: return sdHeart_f(p, A);
        case 15: return sdCross_f(p, A, B, C);
        case 16: return sdMoon_f(p, A, B, C);
        case 17: return sdEgg_f(p, A, B, C, D);
        case 18: return sdVesica_f(p, A, B);
        default: return sdCircle_f(p, A);
    }
}

[numthreads(8, 8, 1)]
void csGenerateSDFShape(uint3 gid : SV_DispatchThreadID) {
    if (int(gid.x) >= Width || int(gid.y) >= Height) return;

    // [-1, 1] per side, offset; then #1213's isotropic space (the long side -1..1) unless an old board stretches
    float2 dims = float2(float(Width), float(Height));
    float2 uv = (float2(float(gid.x), float(gid.y)) / dims - 0.5) * 2.0;
    uv.x -= OffsetX * 2.0;
    uv.y -= OffsetY * 2.0;
    if (Stretch < 0.5) uv *= dims / max(dims.x, dims.y);
    float unitPx = (Stretch > 0.5 ? min(dims.x, dims.y) : max(dims.x, dims.y)) * 0.5;   // px per unit

    // Apply rotation
    float cosR = cos(Rotation);
    float sinR = sin(Rotation);
    float2 ruv = float2(uv.x * cosR + uv.y * sinR,
                       -uv.x * sinR + uv.y * cosR);

    float d = evaluateSDFShape(ruv, ShapeType, ParamA, ParamB, ParamC, ParamD);

    float aa = 1.5 / unitPx;   // automatic AA: ~1.5px, crisp at any size
    float eb = EdgeBand;

    // #430 Part 3: the ANALYTIC signed distance (pixels, POSITIVE INSIDE, R), so a bevel skips the raster JFA;
    // d is shape-space, negative inside, 1 unit = unitPx px; SdfOut is 16F, so it survives unclamped (as on Metal).
    float distPx = -d * unitPx;
    SdfOut[gid.xy] = float4(distPx, distPx, distPx, 1.0);

    // Image output: colored with automatic AA
    float inside = 1.0 - smoothstep(-aa, aa, d);
    // Edge band (colored edge) only if edgeBand > 0
    float edge = 0.0;
    if (eb > 0.0) {
        edge = smoothstep(-eb - aa, -eb, d) * (1.0 - smoothstep(eb, eb + aa, d));
    }
    float4 color = lerp(BgColor, FillColor, inside);
    color = lerp(color, EdgeColor, edge);
    // Premultiply alpha for correct blending
    color = float4(color.rgb * color.a, color.a);
    ImageOut[gid.xy] = color;
}
)hlsl";

struct GenerateSDFShapeParams {
    int32_t width;
    int32_t height;
    int32_t shapeType;
    int32_t _pad0;
    float   size;
    float   edgeBand;
    float   rotation;
    float   offsetX;
    float   offsetY;
    float   paramA;
    float   paramB;
    float   paramC;
    float   paramD;
    float   stretch;
    float   _pad2;
    float   _pad3;
    float   fillColor[4];
    float   edgeColor[4];
    float   bgColor[4];
};
static_assert(sizeof(GenerateSDFShapeParams) == 112,
              "GenerateSDFShapeParams must mirror the Metal SDFShapeParams layout");
static_assert(sizeof(GenerateSDFShapeParams) % 16 == 0,
              "GenerateSDFShapeParams must be 16-byte aligned for cbuffer upload");

}  // namespace

bool D2DRenderer::TryComputeGenerateSDFShape(int width, int height, int shapeType,
                                              float size, float edgeBand, float rotation,
                                              float offsetX, float offsetY,
                                              float paramA, float paramB, float paramC, float paramD,
                                              const Color& fillColor, const Color& edgeColor,
                                              const Color& bgColor,
                                              ID2D1Bitmap1** sdfOut, ID2D1Bitmap1** imageOut,
                                              bool float32, bool stretch) {
    if (width <= 0 || height <= 0 || !sdfOut || !imageOut) return false;

    // The colored image is RGBA8; the SDF channel is R16G16B16A16_FLOAT
    // (#430 Part 3) so it can hold the signed distance in pixels (well
    // outside [0,1]) without clamping.
    ComPtr<ID2D1Bitmap1> sdfBitmap, imageBitmap;
    sdfBitmap.Attach(AllocComputeBitmap(width, height, D2D1_ALPHA_MODE_PREMULTIPLIED, DXGI_FORMAT_R16G16B16A16_FLOAT));
    // Bit Depth 32: the image at RGBA32F too (the Mac twin's format choice).
    imageBitmap.Attach(AllocComputeBitmap(width, height, D2D1_ALPHA_MODE_PREMULTIPLIED,
        float32 ? DXGI_FORMAT_R32G32B32A32_FLOAT : DXGI_FORMAT_R8G8B8A8_UNORM));
    if (!sdfBitmap || !imageBitmap) return false;

    GenerateSDFShapeParams params = {};
    params.width = width;
    params.height = height;
    params.shapeType = shapeType;
    params.size = size;
    params.edgeBand = edgeBand;
    params.rotation = rotation;
    params.offsetX = offsetX;
    params.offsetY = offsetY;
    params.paramA = paramA;
    params.paramB = paramB;
    params.paramC = paramC;
    params.paramD = paramD;
    params.stretch = stretch ? 1.0f : 0.0f;
    params.fillColor[0] = fillColor.r;
    params.fillColor[1] = fillColor.g;
    params.fillColor[2] = fillColor.b;
    params.fillColor[3] = fillColor.a;
    params.edgeColor[0] = edgeColor.r;
    params.edgeColor[1] = edgeColor.g;
    params.edgeColor[2] = edgeColor.b;
    params.edgeColor[3] = edgeColor.a;
    params.bgColor[0] = bgColor.r;
    params.bgColor[1] = bgColor.g;
    params.bgColor[2] = bgColor.b;
    params.bgColor[3] = bgColor.a;
    if (!RunCompute({ .hlsl = kGenerateSDFShapeHLSL, .entry = "csGenerateSDFShape",
                      .out = { sdfBitmap.Get(), imageBitmap.Get() } },
                    params, width, height)) {
        return false;
    }
    *sdfOut = sdfBitmap.Detach();
    *imageOut = imageBitmap.Detach();
    return true;
}

bool D2DRenderer::GenerateSDFShapeTexture(int width, int height, int shapeType,
                                           float size, float edgeBand, float rotation,
                                           float offsetX, float offsetY,
                                           float paramA, float paramB, float paramC, float paramD,
                                           const Color& fillColor, const Color& edgeColor, const Color& bgColor,
                                           void** sdfOut, void** imageOut, bool float32, bool stretch) {
    if (!sdfOut || !imageOut) return false;
    *sdfOut = nullptr;
    *imageOut = nullptr;
    if (width <= 0 || height <= 0) return false;

    ID2D1Bitmap1* sdfBitmap = nullptr;
    ID2D1Bitmap1* imageBitmap = nullptr;
    if (!TryComputeGenerateSDFShape(width, height, shapeType, size, edgeBand, rotation,
                                    offsetX, offsetY, paramA, paramB, paramC, paramD,
                                    fillColor, edgeColor, bgColor,
                                    &sdfBitmap, &imageBitmap, float32, stretch)) {
        // No CPU fallback: the kernel has no texture inputs, so unlike the
        // Apply* family there is no legacy-format case to catch — compute
        // can only fail on device loss / compile failure, where Mac's
        // missing-pipeline behavior is the same `return false`.
        return false;
    }
    *sdfOut = sdfBitmap;
    *imageOut = imageBitmap;
    return true;
}

// Compute-shader pre-warm (#594)
//
// Lazy first-use D3DCompile was the dominant Windows stutter for "create a
// node" and "switch brush preset": measured 144 ms (csGenerateNoise),
// 105 ms (csBlendTexturesRegion), 39 ms (csBrushStampTextured), 31 ms
// (csBrushStamp) - each paid inside the interaction that first needed it. See
// the header for why this races the lazy path instead of replacing it.
//
// KEEPING THIS TABLE HONEST: an entry whose source expression no longer
// matches its call site hashes to a different key, so the warm-up silently
// warms a kernel nobody asks for and the real one compiles lazily again. That
// failure is visible, not silent: run with MAGERIE_SHADER_DIAG=1 and any
// "[SHADER-COMPILE] ... MISSED-PREWARM" line names a drifted entry. Adding a
// GetOrCompileComputeShader or RunCompute call site means adding a row here,
// and scripts/check-win-decl-order.mjs fails the suite on Mac until it has one.

size_t D2DRenderer::ComputeShaderCacheKey(const std::string& hlsl, const char* entryPoint, UavTypes uav) {
    size_t key = std::hash<std::string>{}(hlsl);
    key ^= std::hash<std::string>{}(entryPoint) + 0x9e3779b9 + (key << 6) + (key >> 2);
    key ^= std::hash<unsigned>{}(uav.unormMask) + 0x9e3779b9 + (key << 6) + (key >> 2);
    return key;
}

void D2DRenderer::StartComputeShaderPrewarm() {
    if (_prewarmThread.joinable()) return;
    if (std::getenv("MAGERIE_NO_SHADER_PREWARM")) return;  // escape hatch for A/B measurement

    // `uav`: the call site's usual variant.
    struct Entry { std::string src; const char* entry; UavTypes uav = {}; };
    // Ordered by how early a session tends to need them: brush + composite
    // first (a Brush node is the single worst offender), then the generators
    // and filters a new node reaches for, then the rarer ops.
    auto table = std::make_shared<std::vector<Entry>>(std::vector<Entry>{
        // The float-store probe runs at the end of CreateDeviceResources (#767).
        { kStoreRoundingProbeHLSL, "csStoreRoundingProbe" },
        // Brush / composite - the auto-preview regen path.
        { std::string(kUNORMRoundHLSL) + kBlendHelpersHLSL + kBlendTexturesHLSL, "csBlendTexturesRegion", kUnormU0 },
        { std::string(kUNORMRoundHLSL) + kBrushHelpersHLSL + kBrushStampHLSL,    "csBrushStamp" },
        { std::string(kUNORMRoundHLSL) + kBrushHelpersHLSL + kBrushStampTexturedHLSL, "csBrushStampTextured" },
        // The fused stamp, once per rounding mode (FusedStampShader): the 16F
        // register modes first (a live stroke's buffer), then the fence.
        { std::string(kFusedRoundTowardZeroHLSL) + kUNORMRoundHLSL + kBrushHelpersHLSL + kBrushStampHLSL, "csBrushStampBatchFused" },
        { std::string(kFusedRoundNearestEvenHLSL) + kUNORMRoundHLSL + kBrushHelpersHLSL + kBrushStampHLSL, "csBrushStampBatchFused" },
        { std::string(kFusedRoundTowardZeroHLSL) + kUNORMRoundHLSL + kBrushHelpersHLSL + kBrushStampTexturedHLSL, "csBrushStampTexturedBatchFused" },
        { std::string(kFusedRoundNearestEvenHLSL) + kUNORMRoundHLSL + kBrushHelpersHLSL + kBrushStampTexturedHLSL, "csBrushStampTexturedBatchFused" },
        { std::string(kFusedRoundFenceHLSL) + kUNORMRoundHLSL + kBrushHelpersHLSL + kBrushStampHLSL, "csBrushStampBatchFused" },
        { std::string(kFusedRoundFenceHLSL) + kUNORMRoundHLSL + kBrushHelpersHLSL + kBrushStampTexturedHLSL, "csBrushStampTexturedBatchFused" },
        { std::string(kUNORMRoundHLSL) + kBlendHelpersHLSL + kBlendTexturesHLSL, "csBlendTextures", kUnormU0 },
        { std::string(kUNORMRoundHLSL) + kBlendHelpersHLSL + kBlendTexturesHLSL, "csBlendTexturesMasked", kUnormU0 },
        { std::string(kUNORMRoundHLSL) + kBlendHelpersHLSL + kBlendTexturesHLSL, "csBlendTexturesMaskedRect", kUnormU0 },
        { std::string(kUNORMRoundHLSL) + kBlendHelpersHLSL + kCompositeLayersHLSL, "csCompositeLayers", kUnormU0 },
        { std::string(kUNORMRoundHLSL) + kBlendHelpersHLSL + kBlitTextureHLSL,   "csBlitTexture", kUnormU0 },
        { std::string(kUNORMRoundHLSL) + kBlendHelpersHLSL + kBlitTextureHLSL,   "csBlitTextureMasked", kUnormU0 },
        { std::string(kUNORMRoundHLSL) + kBlendHelpersHLSL + kBlitTextureAffineHLSL, "csBlitTextureAffine", kUnormU0 },
        { std::string(kUNORMRoundHLSL) + kClearTextureHLSL,                      "csMain", kUnormU0 },
        // Generators - a new Noise/Gradient node hits these on its first execute.
        { kGenerateNoiseHLSL,        "csGenerateNoise", kUnormU0 },
        { kGenerateGradientHLSL,     "csGenerateGradient", kUnormU0 },
        { kGenerateCheckerboardHLSL, "csGenerateCheckerboard", kUnormU0 },
        { kGenerateSDFShapeHLSL,     "csGenerateSDFShape", UavTypes{ 0x2 } },
        // Bit Depth 32 (docs/design/height-precision.md): the same kernels over
        // RGBA32F outputs, float4 views throughout.
        { kGenerateNoiseHLSL,        "csGenerateNoise" },
        { kGenerateGradientHLSL,     "csGenerateGradient" },
        { kGenerateSDFShapeHLSL,     "csGenerateSDFShape" },
        // A large-radius Blur (renderer/BlurPlan.h): down into RGBA32F, up into
        // the input's format.
        { kBlurResampleHLSL,         "csBlurDownsample" },
        { kBlurResampleHLSL,         "csBlurUpsample" },
        { kBlurResampleHLSL,         "csBlurUpsample", kUnormU0 },
        // Its separable passes: float, and unorm for an 8-bit picture.
        { kBlurTiledHLSL,            "csBlurTiled" },
        { kBlurTiledHLSL,            "csBlurTiled", kUnormU0 },
        // Filters.
        { kApplyColorAdjustHLSL,   "csApplyColorAdjust", kUnormU0 },
        { kApplyLevelsHLSL,        "csApplyLevels", kUnormU0 },
        { kApplyHSLAdjustHLSL,     "csApplyHSLAdjust", kUnormU0 },
        { kApplyInvertHLSL,        "csApplyInvert", kUnormU0 },
        { kExpandAlphaMaskHLSL,    "csExpandAlphaMask", kUnormU0 },
        { kApplyThresholdHLSL,     "csApplyThreshold", kUnormU0 },
        { kSeparableBlurHLSL,      "csSeparableBlur", kUnormU0 },
        { kApplySharpenHLSL,       "csApplySharpen", kUnormU0 },
        { kApplyMaskHLSL,          "csApplyMask", kUnormU0 },
        { kApplyGradientMapHLSL,   "csApplyGradientMap", kUnormU0 },
        { kApplyCropHLSL,          "csApplyCrop", kUnormU0 },
        { kApplyTileHLSL,          "csApplyTile", kUnormU0 },
        { kApplyScatterHLSL,       "csApplyScatter", UavTypes{ 0x3 } },
        { kScatterResolveAngleHLSL, "csScatterResolveAngle" },
        { kScatterPlaceHLSL, "csScatterPlace" },
        { kScatterBoundsHLSL, "csScatterBounds" },
        { kApplyParticlesHLSL,     "csApplyParticles", UavTypes{ 0x3 } },
        { kApplyTransformHLSL,     "csApplyTransform", kUnormU0 },
        { kApplyWarpHLSL,          "csApplyWarp", kUnormU0 },
        { kApplyChannelSplitHLSL,  "csApplyChannelSplit", UavTypes{ 0xF } },
        { kApplyChannelMergeHLSL,  "csApplyChannelMerge", kUnormU0 },
        { kResizeTextureHLSL,      "csResizeTexture", kUnormU0 },
        { kApplyFloodFillRandomGrayscaleHLSL, "csApplyFloodFillRandomGrayscale", kUnormU0 },
        // Rarer: smudge/clone/heal live behind a blend-mode choice, colour drop
        // and the stats kernels behind specific tools.
        { std::string(kUNORMRoundHLSL) + kBrushSmudgeHLSL, "csBrushSmudge" },
        { std::string(kUNORMRoundHLSL) + kBrushCloneHLSL,  "csBrushClone" },
        { std::string(kUNORMRoundHLSL) + kBrushHealHLSL,   "csBrushHeal" },
        // Wet media: the first dab of a wet brush, and its edge passes at commit.
        { std::string(kUNORMRoundHLSL) + kBrushHelpersHLSL + kBrushStampWetHLSL, "csBrushStampWet" },
        { std::string(kUNORMRoundHLSL) + kBrushHelpersHLSL + kWetEdgesHLSL,      "csWetEdges" },
        { std::string(kUNORMRoundHLSL) + kBurntEdgesHLSL,                        "csBurntEdges" },
        { kPoissonHealHLSL,           "csPoissonHeal", kUnormU0 },
        { kComputeHistogramHLSL,      "csMain" },
        { kHistogramRangeBinsHLSL,    "csHistogramRangeBins" },
        { kHistogramRangeStatsHLSL,   "csHistogramRangeStats", kUnormU0 },
        { kHistogramMatchTableHLSL,   "csHistogramMatchTable" },
        { kLabelInitHLSL,             "csLabelInit" },
        { kLabelUniteHLSL,            "csLabelUnite" },
        { kLabelWriteHLSL,            "csLabelWrite", kUnormU0 },
        { kKeyRegionsHLSL,            "csKeyRegionsClear" },
        { kKeyRegionsHLSL,            "csKeyRegionsInsert" },
        { kKeyRegionsHLSL,            "csKeyRegionsValue", kUnormU0 },
        { kKeyRegionsHLSL,            "csKeyRegionsWrite", kUnormU0 },
        { kComputeKeyStatsHLSL,       "csMain" },
        // The fused stamp on a 32F target whose store is exact (#767).
        { std::string(kFusedRoundExactHLSL) + kUNORMRoundHLSL + kBrushHelpersHLSL + kBrushStampHLSL, "csBrushStampBatchFused" },
        { std::string(kFusedRoundExactHLSL) + kUNORMRoundHLSL + kBrushHelpersHLSL + kBrushStampTexturedHLSL, "csBrushStampTexturedBatchFused" },
    });

    _prewarmCancel.store(false);
    _prewarmDone.store(false);
    _prewarmThread = std::thread([this, table]() {
        const bool diag = std::getenv("MAGERIE_SHADER_DIAG") != nullptr;
        auto t0 = std::chrono::high_resolution_clock::now();
        int warmed = 0;
        for (const Entry& e : *table) {
            if (_prewarmCancel.load()) return;
            const size_t key = ComputeShaderCacheKey(e.src, e.entry, e.uav);
            {
                std::lock_guard<std::mutex> lock(_prewarmMutex);
                if (_prewarmedBytecode.count(key)) continue;
            }
            ComPtr<ID3DBlob> bytecode;
            ComPtr<ID3DBlob> errorBlob;
            // D3DCompile is a pure CPU function over a source string - no device
            // or context calls - so it is safe off the render thread.
            const std::string source = WithUavTypes(e.src, e.uav);
            HRESULT hr = D3DCompile(source.c_str(), source.size(),
                                    nullptr, nullptr, nullptr,
                                    e.entry, "cs_5_0", ComputeCompileFlags(e.entry), 0,
                                    bytecode.GetAddressOf(), errorBlob.GetAddressOf());
            if (FAILED(hr) || !bytecode) continue;  // lazy path will report the error
            std::lock_guard<std::mutex> lock(_prewarmMutex);
            _prewarmedBytecode.emplace(key, bytecode);
            warmed++;
        }
        _prewarmDone.store(true);
        if (diag) {
            auto t1 = std::chrono::high_resolution_clock::now();
            fprintf(stderr, "[SHADER-PREWARM] %d kernels in %.0fms (background)\n",
                    warmed,
                    std::chrono::duration_cast<std::chrono::microseconds>(t1 - t0).count() / 1000.0);
            fflush(stderr);
        }
    });
}

void D2DRenderer::StopComputeShaderPrewarm() {
    _prewarmCancel.store(true);
    if (_prewarmThread.joinable()) _prewarmThread.join();
}

} // namespace magerie
