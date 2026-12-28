#import "platform/apple/shared/MetalBufferPool.h"

namespace magerie {

MetalBufferPool::MetalBufferPool(void* device) : _device(device) {}

MetalBufferPool::~MetalBufferPool() {
    // Release all pooled buffers
    for (int i = 0; i < NUM_BUCKETS; i++) {
        for (auto& pb : _available[i]) {
            // ARC handles release when id goes out of scope
            (void)(__bridge_transfer id<MTLBuffer>)pb.buffer;
        }
        _available[i].clear();
    }
    for (auto& pb : _inFlight) {
        (void)(__bridge_transfer id<MTLBuffer>)pb.buffer;
    }
    _inFlight.clear();
}

int MetalBufferPool::BucketIndex(size_t size) const {
    if (size <= MIN_BUCKET_SIZE) return 0;
    // Find the power-of-2 bucket that fits this size
    int idx = 0;
    size_t bucket = MIN_BUCKET_SIZE;
    while (bucket < size && idx < NUM_BUCKETS - 1) {
        bucket <<= 1;
        idx++;
    }
    return idx;
}

size_t MetalBufferPool::BucketSize(int index) const {
    return MIN_BUCKET_SIZE << index;
}

void* MetalBufferPool::Acquire(size_t size) {
    if (size == 0) size = MIN_BUCKET_SIZE;

    int idx = BucketIndex(size);
    // The top bucket is open-ended: BucketIndex clamps every request above
    // 4MB to it, so the allocation must follow the REQUEST, not the bucket.
    // Before this, a 9.9MB vertex batch (an SVG import of 181 dense paths,
    // #619) got a 4MB buffer back and FlushBatch's memcpy ran off the end of
    // the mapping (EXC_BAD_ACCESS in _platform_memmove).
    size_t allocSize = BucketSize(idx);
    if (size > allocSize) {
        allocSize = MIN_BUCKET_SIZE;
        while (allocSize < size) allocSize <<= 1;
    }

    // Try to reuse from available pool. Below the top bucket every pooled
    // buffer has exactly the bucket size, so any entry fits; the top bucket
    // mixes capacities and must be searched for one that fits.
    auto& avail = _available[idx];
    for (auto it = avail.end(); it != avail.begin();) {
        --it;
        if (it->capacity >= size) {
            PooledBuffer pb = *it;
            avail.erase(it);
            pb.lastUsed = _frameIndex;
            _inFlight.push_back(pb);
            return pb.buffer;
        }
    }

    // Allocate new buffer
    id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
    id<MTLBuffer> buffer = [device newBufferWithLength:allocSize
                                              options:MTLResourceStorageModeShared];
    void* rawPtr = (__bridge_retained void*)buffer;

    PooledBuffer pb;
    pb.buffer = rawPtr;
    pb.capacity = allocSize;
    pb.lastUsed = _frameIndex;
    _inFlight.push_back(pb);

    return rawPtr;
}

void MetalBufferPool::BeginFrame() {
    _frameIndex++;

    // Both passes compact in place in one pass (#1116). An erase inside the
    // loop moves the vector's tail once per recycled buffer, O(n^2) in the
    // buffers in flight: two per batch flush, three frames' worth, so about
    // 34,000 on a 308-node board at fit zoom, where that memmove was 85% of
    // the frame render.

    // Recycle buffers from 3+ frames ago (triple-buffering safety)
    size_t keep = 0;
    for (size_t i = 0; i < _inFlight.size(); ++i) {
        const PooledBuffer& pb = _inFlight[i];
        if (_frameIndex - pb.lastUsed >= 3) {
            _available[BucketIndex(pb.capacity)].push_back(pb);
        } else {
            _inFlight[keep++] = pb;
        }
    }
    _inFlight.resize(keep);

    // Purge buffers idle for 60+ frames to prevent unbounded growth
    for (int i = 0; i < NUM_BUCKETS; i++) {
        auto& avail = _available[i];
        size_t kept = 0;
        for (size_t j = 0; j < avail.size(); ++j) {
            if (_frameIndex - avail[j].lastUsed >= 60) {
                (void)(__bridge_transfer id<MTLBuffer>)avail[j].buffer;
            } else {
                avail[kept++] = avail[j];
            }
        }
        avail.resize(kept);
    }
}

size_t MetalBufferPool::GetPoolSize() const {
    size_t total = 0;
    for (int i = 0; i < NUM_BUCKETS; i++) {
        total += _available[i].size();
    }
    return total;
}

size_t MetalBufferPool::GetActiveCount() const {
    return _inFlight.size();
}

} // namespace magerie
