// The frame's own autorelease pool (#1270).
//
// A frame's autoreleased objects go when the frame ends: its command buffer
// (`[queue commandBuffer]` is autoreleased), its encoders and pass
// descriptors. The app draws each frame in a run loop turn of its own, whose
// pool did this already. A test forces frame after frame inside one
// synchronous JS call, and a take's export does the same: with no pool of the
// frame's own, every frame's buffer lived until that call returned, and under
// Metal API validation a kept buffer keeps each texture its frame used
// (window-sized backdrop captures: 10 GB in one 3D editor test).
//
// BeginFrame and EndFrame are separate calls, so the pool is pushed and
// popped by hand; every way out of the frame pops it.

#import "platform/apple/shared/MetalRenderer.h"

extern "C" void* objc_autoreleasePoolPush(void);
extern "C" void objc_autoreleasePoolPop(void* pool);

namespace magerie {

void MetalRenderer::PushFramePool() {
    if (!_framePool) _framePool = objc_autoreleasePoolPush();
}

void MetalRenderer::PopFramePool() {
    if (!_framePool) return;
    void* pool = _framePool;
    _framePool = nullptr;
    objc_autoreleasePoolPop(pool);
}

}  // namespace magerie
