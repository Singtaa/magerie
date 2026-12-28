// The renderer's memory readings for tests, split out of MetalRenderer.mm:
// GPUBytesAllocatedForTests, what the device holds now (#1276). A leaked
// texture or buffer counts here until it is freed, and no allocator cache
// does. Twin of platform/windows/D2DRenderer+Memory.cpp.
//
// The window's drawables are left out (#1426). CAMetalLayer makes a drawable
// when nextDrawable finds none free, which happens whenever the compositor
// still holds the others, up to maximumDrawableCount, and keeps it for the
// layer's life. So the pool grows at no fixed frame: a leak bound read across
// a burst of frames charged one window-sized drawable (15.6 MiB at 1280 x 800,
// 2x) to whatever it measured. A --test renderer records every drawable a
// frame drew into, weakly, and subtracts what they hold.

#import "platform/apple/shared/MetalRenderer.h"
#import <Metal/Metal.h>
#import <QuartzCore/CAMetalLayer.h>
#include <algorithm>

namespace magerie {

double MetalRenderer::GPUBytesAllocatedForTests() const {
    if (!_device) return -1;
    id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
    return static_cast<double>(device.currentAllocatedSize) - DrawableBytesForTests();
}

double MetalRenderer::DrawableBytesForTests() const {
    if (!_drawableTexturesForTests) return 0;
    double bytes = 0;
    for (id<MTLTexture> texture in (__bridge NSHashTable*)_drawableTexturesForTests) bytes += static_cast<double>(texture.allocatedSize);
    return bytes;
}

int MetalRenderer::HoldDrawablesForTests(int count) {
    if (!_metalLayer) return -1;
    // Released unpresented, a drawable goes back to the layer's pool.
    if (_heldDrawablesForTests) CFRelease(_heldDrawablesForTests);
    _heldDrawablesForTests = nullptr;
    if (count <= 0) return 0;
    CAMetalLayer* layer = (__bridge CAMetalLayer*)_metalLayer;
    NSMutableArray* held = [NSMutableArray array];
    // Never all three: a frame must still find one, or wait for one.
    for (int i = 0; i < std::min(count, 2); i++) {
        id<CAMetalDrawable> drawable = [layer nextDrawable];
        if (!drawable) break;
        if (_drawableTexturesForTests) [(__bridge NSHashTable*)_drawableTexturesForTests addObject:drawable.texture];
        [held addObject:drawable];
    }
    _heldDrawablesForTests = (__bridge_retained void*)held;
    return static_cast<int>(held.count);
}

} // namespace magerie
