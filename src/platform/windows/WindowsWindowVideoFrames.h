#pragma once

// The GPU half of a Record Mode export's capture (WindowsWindowVideo.cpp):
// a D3D11 device of its own, shared with Media Foundation through a DXGI
// device manager, so a captured frame goes from the window's surface to the
// hardware encoder without leaving the GPU. Each captured frame (BGRA, the
// window's pixels) becomes an NV12 frame at the video's size: the video
// processor scales it, fits it (a window resized mid-take keeps its shape,
// black around it) and converts it to BT.709 studio range, in one pass.
//
// The NV12 frames live in slots. The take's clock may show a slot for many
// output frames and the encoder holds each sample past WriteSample, so a slot
// is reused only once nobody holds it: the clock's holds (Hold / Release) and
// each sample's (IMFTrackedSample gives it back). One thread uses it (the
// capture's queue); the encoder's give-backs come on its own threads.
//
// Not a public header: WindowsWindowVideo.cpp's only.

#include <d3d11.h>
#include <mfidl.h>
#include <mfobjects.h>
#include <wrl/client.h>

#include <cstdint>
#include <memory>
#include <string>

namespace magerie {

class WindowVideoFrames {
public:
    WindowVideoFrames();
    ~WindowVideoFrames();
    WindowVideoFrames(const WindowVideoFrames&) = delete;
    WindowVideoFrames& operator=(const WindowVideoFrames&) = delete;

    // The device and Media Foundation's manager for it, for a video of
    // width x height (even). False with `error` when there is no hardware
    // device or it has no video processor.
    bool Init(int width, int height, std::string* error);
    ID3D11Device* Device() const;
    IMFDXGIDeviceManager* Manager() const;
    int Width() const { return _width; }
    int Height() const { return _height; }

    // `frame` (B8G8R8A8, the window's pixels from its top left, `contentW` x
    // `contentH` of it) as a new slot held once; -1 when every slot is held
    // (the frame is skipped) or the GPU refused.
    int Convert(ID3D11Texture2D* frame, int contentW, int contentH);
    void Hold(int slot);
    void Release(int slot);
    // The slot as a sample at (pts, duration), 100 ns units; it holds the
    // slot until the encoder lets go of it. Null when it could not be made.
    Microsoft::WRL::ComPtr<IMFSample> Sample(int slot, int64_t ptsHns, int64_t durationHns);

    // Captured frames skipped because no slot was free, and the slots made.
    int64_t Skipped() const { return _skipped; }
    int SlotsMade() const;

private:
    struct Impl;
    std::unique_ptr<Impl> _impl;
    int _width = 0, _height = 0;
    int64_t _skipped = 0;
};

}  // namespace magerie
