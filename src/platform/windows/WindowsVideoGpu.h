// WindowsVideoGpu.h - the GPU compositor (#1052): a session's lanes drawn on
// the video decode device, as BlitClipTransform draws them on the CPU.

#pragma once

#include "platform/windows/WindowsVideoInternal.h"

namespace magerie {
namespace winvideo {

// The GPU path draws every clip. Live filters and custom transitions need the
// renderer's device to share frames with (WindowsVideoShare.h).
bool GpuDrawable(const std::vector<ClipDecoder>& decoders);

// One per decode or export thread. Clears, then draws each track's active
// clip bottom to top; live filters and transitions are asked on `live`'s
// terms, as CompositeTracksAt asks. False when there is no video device, the
// device failed, or the clips have live frames and `live` is null: the caller
// composites on the CPU.
class GpuCompositor {
public:
    GpuCompositor();
    ~GpuCompositor();
    GpuCompositor(const GpuCompositor&) = delete;
    GpuCompositor& operator=(const GpuCompositor&) = delete;
    // A `cost` gets the lanes' reads now and their GPU ms a composite or more
    // later, as the GPU finishes them: no composite waits to time itself.
    // Reads the raster back into `buf` (untouched on false).
    bool ComposeAt(std::vector<uint8_t>& buf, int rasterW, int rasterH, bool transparent,
                   std::vector<ClipDecoder>& decoders, int trackCount, double t, LiveServe* live,
                   ComposeCost* cost = nullptr);
    // Draws into `target`: a BGRA render target on GetVideoD3DDevice(), no
    // readback. Later work on that device's context sees the frame.
    bool ComposeInto(ID3D11Texture2D* target, bool transparent,
                     std::vector<ClipDecoder>& decoders, int trackCount, double t, LiveServe* live,
                     ComposeCost* cost = nullptr);
    // Draws into a frame both devices open (WindowsVideoShare.h), then hands
    // it to the renderer to read: the Monitor's texture takes it with one GPU
    // copy (#1052 b2). Null when the devices share no frames (no renderer
    // device yet, or another adapter) and on a device failure: ComposeAt
    // then reads the raster back, or fails as fast.
    std::shared_ptr<SharedFrame> ComposeShared(int rasterW, int rasterH, bool transparent,
                                               std::vector<ClipDecoder>& decoders, int trackCount, double t,
                                               LiveServe* live, ComposeCost* cost = nullptr);
    // A frame from ComposeShared the renderer never read, back on the
    // writer's turn so its pool hands it out again.
    void Reclaim(SharedFrame& f);

private:
    bool Ready();
    bool Compose(int rasterW, int rasterH, bool transparent, std::vector<ClipDecoder>& decoders, int trackCount,
                 double t, LiveServe* live, ComposeCost* cost, ID3D11Texture2D* into,
                 ID3D11RenderTargetView* intoRtv, std::vector<uint8_t>* buf);
    struct Impl;
    std::unique_ptr<Impl> _impl;
};

}  // namespace winvideo
}  // namespace magerie
