// What the GPU holds, split out of D2DRenderer.cpp (at its size cap): the
// release budget that lets a released texture free with no frame (#1277), and
// GPUBytesAllocatedForTests, this process's dedicated video memory in use
// (#1276; twin of platform/apple/shared/MetalRenderer+Memory.mm).
//
// D3D11 destroys a released texture only once the work queued before its
// release has been submitted, and a CopyFromMemory upload waits in driver
// staging until then. Present submits it; a run that makes and releases large
// textures with no frame between (a pipeline tick over many 4K nodes, a test
// loop) submits nothing, so all of it waits for the next Present: 100 released
// 4K textures held 5.3 GB private and 3.6 GB dedicated VRAM at once. Metal
// frees a released texture at once, so only Windows needs this.

#include "platform/windows/D2DRenderer.h"
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <thread>
#include <dxgi1_4.h>

namespace magerie {

namespace {

// Released bytes between flushes: about eight 4K RGBA8 textures (33 MB each).
// A pin of that loop (18 Nov): at 256 MB the peak was 0.74-0.81 GB
// private and 0.23-0.37 GB VRAM, with 11 flushes. Half (128 MB) held only about
// 50 MB less private for twice the flushes (20); double (512 MB) held 1.15-1.18
// GB private and up to 0.63 GB VRAM, for 5. A frame that releases less than
// this never flushes here: its Present does, and resets the count.
constexpr size_t kReleaseFlushBudget = size_t(256) << 20;

size_t BytesPerPixel(DXGI_FORMAT format) {
    switch (format) {
        case DXGI_FORMAT_R32G32B32A32_FLOAT: return 16;
        case DXGI_FORMAT_R16G16B16A16_FLOAT: return 8;
        case DXGI_FORMAT_R32_FLOAT: return 4;
        case DXGI_FORMAT_R16_FLOAT: return 2;
        case DXGI_FORMAT_A8_UNORM:
        case DXGI_FORMAT_R8_UNORM: return 1;
        default: return 4;
    }
}

size_t TextureBytes(ID2D1Bitmap* bitmap) {
    const D2D1_SIZE_U px = bitmap->GetPixelSize();
    return static_cast<size_t>(px.width) * px.height * BytesPerPixel(bitmap->GetPixelFormat().format);
}

} // namespace

void D2DRenderer::ReleaseTexture(void* texture) {
    if (!texture) return;
    auto* bitmap = static_cast<ID2D1Bitmap*>(texture);
    const size_t bytes = TextureBytes(bitmap);
    bitmap->Release();
    // Counted whether or not this was the last reference: the count only
    // decides when to flush, and a flush with nothing to free costs little.
    NoteReleasedBytes(bytes);
}

void D2DRenderer::NoteReleasedBytes(size_t bytes) {
    const size_t total = _releasedSinceFlush.fetch_add(bytes) + bytes;
    if (total < kReleaseFlushBudget) return;
    FlushReleased();
}

void D2DRenderer::FlushReleased() {
    const size_t total = _releasedSinceFlush.exchange(0);
    const auto d3d = _d3dContext.Lock();
    if (!d3d) return;
    d3d->Flush();
    static const bool log = std::getenv("MAGERIE_RELEASE_FLUSH_LOG") != nullptr;
    if (log) std::fprintf(stderr, "[RELEASE-FLUSH] %zu MB released since the last\n", total >> 20);
}

// The mesh pass's deadline trim, a second after the last pass larger than the
// window, with no frame to follow it. The pair is released (no ref left), but
// D3D11 destroys it only once the work before it is submitted, and the driver
// keeps the memory counted to this process until a Trim: in one run (18
// Nov) a Flush moved the reading 0.1 MB, ClearState + Flush 5.8 MB at most, a
// Trim 144-160 MB each time. So all three, as IDXGIDevice3::Trim's docs ask:
// ClearState first, so D3D11 holds no binding to what it destroys. ClearState
// on the context D2D shares is safe: D2D re-sets every state it needs on its
// next call (docs/windows/d2d-renderer.md, "D3D11 ↔ D2D Interleaving
// (Safety Contract)", item 3), and every raw D3D11 path here binds its own
// state on each call (js/tests/mesh-pass-targets-memory.test.tsx draws D2D
// content and a mesh pass after a trim, pixel for pixel). The cost: the
// driver allocates again on the next pass, once per burst of large passes.
// With no IDXGIDevice3 none of the three runs; the bytes go to the budget.
// Under the context's lock throughout: pipeline workers use it too.
void D2DRenderer::TrimReleased(size_t bytes) {
    ComPtr<IDXGIDevice3> dxgi3;
    if (!_dxgiDevice || FAILED(_dxgiDevice.As(&dxgi3))) {
        NoteReleasedBytes(bytes);
        return;
    }
    const auto d3d = _d3dContext.Lock();
    if (!d3d) return;
    d3d->ClearState();
    d3d->Flush();
    const size_t total = _releasedSinceFlush.exchange(0) + bytes;
    dxgi3->Trim();
    static const bool log = std::getenv("MAGERIE_RELEASE_FLUSH_LOG") != nullptr;
    if (log) std::fprintf(stderr, "[RELEASE-TRIM] %zu MB released, the mesh pass's %zu MB among them: ClearState, Flush, Trim\n", total >> 20, bytes >> 20);
}

// The driver gives memory back a little after Trim returns: read at once, up to
// 33 MB was still counted, and the next texture was made from it (21 Dec 2026).
// So trim until the reading has not fallen for five rounds, 1 s at most.
void D2DRenderer::TrimFreedGPUMemoryForTests() {
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(1);
    double least = GPUBytesAllocatedForTests();
    for (int still = 0; still < 5 && std::chrono::steady_clock::now() < deadline; ++still) {
        TrimReleased(0);
        std::this_thread::sleep_for(std::chrono::milliseconds(10));
        const double now = GPUBytesAllocatedForTests();
        if (now < least) {
            least = now;
            still = -1;
        }
    }
}

double D2DRenderer::GPUBytesAllocatedForTests() const {
    if (!_dxgiDevice) return -1;
    ComPtr<IDXGIAdapter> adapter;
    if (FAILED(_dxgiDevice->GetAdapter(&adapter))) return -1;
    ComPtr<IDXGIAdapter3> adapter3;
    if (FAILED(adapter.As(&adapter3))) return -1;
    // The local segment is the adapter's own memory (dedicated VRAM on a
    // discrete GPU); CurrentUsage is this process's share of it.
    DXGI_QUERY_VIDEO_MEMORY_INFO info = {};
    if (FAILED(adapter3->QueryVideoMemoryInfo(0, DXGI_MEMORY_SEGMENT_GROUP_LOCAL, &info))) return -1;
    return static_cast<double>(info.CurrentUsage);
}

} // namespace magerie
