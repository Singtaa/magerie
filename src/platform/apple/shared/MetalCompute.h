#pragma once

#include <cstdint>
#include <string>
#include <unordered_map>

#ifdef __OBJC__
#import <Metal/Metal.h>
#endif

namespace magerie {

// Compute kernels made with their buffer arguments reflected (#934). Every
// compute pipeline comes from Make; MetalComputePass checks binds against it.
class MetalKernels {
public:
    static constexpr uint32_t kMaxBuffers = 31;
    struct Kernel {
        std::string name;
        uint32_t used = 0;                       // bit i: reads buffer(i)
        uint32_t writable = 0;                   // bit i: may write buffer(i)
        uint32_t minBytes[kMaxBuffers] = {};
        bool reported = false;
    };

#ifdef __OBJC__
    // nil on failure, with `error` set.
    id<MTLComputePipelineState> Make(id<MTLDevice> device, id<MTLFunction> function, NSError** error);
#endif
    Kernel* Find(const void* pipeline);

private:
    std::unordered_map<const void*, Kernel> _kernels;
};

#ifdef __OBJC__
// The one compute dispatch path, twin of D2DRenderer::DispatchCompute: a
// dispatch whose kernel reads a buffer bound short or not at all, or writes
// one bound as bytes, is refused, logging "[compute-cb]" once per kernel;
// test.sh fails a run that prints it.
// scripts/check-metal-dispatch.mjs keeps raw compute calls out of the rest.
class MetalComputePass {
public:
    MetalComputePass(id<MTLCommandBuffer> commandBuffer, MetalKernels& kernels);

    // Textures, samplers, barriers and endEncoding go here directly.
    id<MTLComputeCommandEncoder> encoder;

    void Pipeline(id<MTLComputePipelineState> pipeline);
    void Bytes(const void* bytes, NSUInteger length, NSUInteger index);
    void Buffer(id<MTLBuffer> buffer, NSUInteger offset, NSUInteger index);
    // Warm-up: a zeroed buffer of its argument's size at every buffer the
    // current kernel reads.
    void ZeroArguments(id<MTLDevice> device);
    bool Dispatch(MTLSize groups, MTLSize threadsPerGroup);
    bool DispatchThreads(MTLSize threads, MTLSize threadsPerGroup);

private:
    bool BindsCover();

    MetalKernels& _kernels;
    MetalKernels::Kernel* _kernel = nullptr;
    uint64_t _bound[MetalKernels::kMaxBuffers] = {};
    uint32_t _bytes = 0;                         // bit i: buffer(i) bound by Bytes
};
#endif

}  // namespace magerie
