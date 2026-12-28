#pragma once

#include <vector>
#include <cstddef>
#include <cstdint>

#ifdef __OBJC__
#import <Metal/Metal.h>
#endif

namespace magerie {

class MetalBufferPool {
public:
    MetalBufferPool(void* device);  // id<MTLDevice>
    ~MetalBufferPool();

    // Acquire a buffer of at least `size` bytes. Requests above the largest
    // bucket (4MB) are honoured with a power-of-2 buffer of at least `size`,
    // pooled in the top bucket and matched by capacity on reuse.
    // Returns id<MTLBuffer> as void*. Caller must write data via contents pointer.
    void* Acquire(size_t size);

    // Call once per frame at BeginFrame. Recycles buffers from completed frames.
    void BeginFrame();

    // Stats
    size_t GetPoolSize() const;
    size_t GetActiveCount() const;

private:
    void* _device;  // id<MTLDevice>
    uint64_t _frameIndex = 0;

    struct PooledBuffer {
        void* buffer;       // id<MTLBuffer>
        size_t capacity;
        uint64_t lastUsed;
    };

    // Power-of-2 size buckets: 256B to 4MB (15 buckets). The top bucket also
    // holds oversized buffers (capacity > 4MB); Acquire checks capacity there.
    static constexpr int NUM_BUCKETS = 15;
    static constexpr size_t MIN_BUCKET_SIZE = 256;
    std::vector<PooledBuffer> _available[NUM_BUCKETS];
    std::vector<PooledBuffer> _inFlight;

    int BucketIndex(size_t size) const;
    size_t BucketSize(int index) const;
};

} // namespace magerie
