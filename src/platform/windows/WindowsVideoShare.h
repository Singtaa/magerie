// WindowsVideoShare.h - frames the video device and the renderer's device both
// open (#1052 c), so a live filter or transition reads a decoded frame and
// hands its answer back with no CPU copy. The devices stay apart (#308).
// NT-handle textures with a keyed mutex: key 0 the writer's turn, 1 the reader's.

#pragma once

#include "platform/windows/WindowsVideoInternal.h"

namespace magerie {
namespace winvideo {

enum class Side { Video, Renderer };

struct SharedFrame {
    int w = 0, h = 0;
    DXGI_FORMAT format = DXGI_FORMAT_UNKNOWN;
    ComPtr<ID3D11Texture2D> tex[2];            // by Side
    ComPtr<IDXGIKeyedMutex> mutex[2];
    ComPtr<ID3D11ShaderResourceView> videoSrv;  // compositor thread
    ComPtr<ID3D11RenderTargetView> videoRtv;
    uint64_t taken = 0;   // FramePool's: when it was last handed out

    // `s` takes its turn: to write (key 0) or to read (key 1).
    bool Acquire(Side s, bool write, DWORD ms);
    // Ends `s`'s turn, handing the frame to the other end.
    void Release(Side s, bool wrote);
};

// One per compositor: frames free once no request holds them. Any thread.
class FramePool {
public:
    // Null without both devices, or when they sit on different adapters.
    static std::shared_ptr<FramePool> Create(ComPtr<ID3D11Device> video, ComPtr<ID3D11Device> renderer);
    ID3D11Device* Device(Side s) const { return _dev[(int)s].Get(); }
    // A free frame, the writer's turn already taken: call holding the
    // writer's context lock. The one of its size taken longest ago, never the
    // one taken last while the pool has room (its reader may still be
    // queued on the GPU). Null on failure.
    std::shared_ptr<SharedFrame> Take(int w, int h, DXGI_FORMAT format, Side writer);

private:
    ComPtr<ID3D11Device> _dev[2];
    std::mutex _mx;
    uint64_t _takes = 0;
    std::vector<std::shared_ptr<SharedFrame>> _frames;
};

// MAIN THREAD (#1052 b2). Copies `f`, on the renderer's turn, into `bitmap`
// (a BGRA D2D bitmap on `renderer`'s device) on the GPU, then hands `f` back
// to the writer. False, with `f` handed back all the same, when `f` is not
// on that device (a recreated one: the next pool opens on it), its size or
// format is not the bitmap's, or its turn does not come.
bool ShowShared(SharedFrame& f, D2DRenderer& renderer, ID2D1Bitmap1* bitmap);

// The renderer's device, for new pools. Main thread sets it (null: none).
void SetShareRenderer(ComPtr<ID3D11Device> dev);
ComPtr<ID3D11Device> ShareRenderer();

}  // namespace winvideo
}  // namespace magerie
