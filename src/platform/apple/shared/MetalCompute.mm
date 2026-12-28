#include "platform/apple/shared/MetalCompute.h"

#include <algorithm>
#include <cstdio>

namespace magerie {

id<MTLComputePipelineState> MetalKernels::Make(id<MTLDevice> device, id<MTLFunction> function, NSError** error) {
    if (!device || !function) return nil;
    MTLComputePipelineReflection* reflection = nil;
    id<MTLComputePipelineState> pipeline = [device newComputePipelineStateWithFunction:function
                                                                               options:MTLPipelineOptionBindingInfo
                                                                            reflection:&reflection
                                                                                 error:error];
    if (!pipeline) return nil;
    // A new pipeline may reuse a released one's address.
    Kernel& kernel = _kernels[(__bridge const void*)pipeline];
    kernel = Kernel{};
    kernel.name = function.name.UTF8String ?: "?";
    for (id<MTLBinding> binding in reflection.bindings) {
        if (binding.type != MTLBindingTypeBuffer || !binding.used || binding.index >= kMaxBuffers) continue;
        kernel.used |= 1u << binding.index;
        if (binding.access != MTLBindingAccessReadOnly) kernel.writable |= 1u << binding.index;
        kernel.minBytes[binding.index] = (uint32_t)((id<MTLBufferBinding>)binding).bufferDataSize;
    }
    return pipeline;
}

MetalKernels::Kernel* MetalKernels::Find(const void* pipeline) {
    auto it = _kernels.find(pipeline);
    return it == _kernels.end() ? nullptr : &it->second;
}

MetalComputePass::MetalComputePass(id<MTLCommandBuffer> commandBuffer, MetalKernels& kernels)
    : encoder([commandBuffer computeCommandEncoder]), _kernels(kernels) {}

void MetalComputePass::Pipeline(id<MTLComputePipelineState> pipeline) {
    [encoder setComputePipelineState:pipeline];
    _kernel = _kernels.Find((__bridge const void*)pipeline);
}

void MetalComputePass::Bytes(const void* bytes, NSUInteger length, NSUInteger index) {
    [encoder setBytes:bytes length:length atIndex:index];
    if (index >= MetalKernels::kMaxBuffers) return;
    _bound[index] = length;
    _bytes |= 1u << index;
}

void MetalComputePass::Buffer(id<MTLBuffer> buffer, NSUInteger offset, NSUInteger index) {
    [encoder setBuffer:buffer offset:offset atIndex:index];
    if (index >= MetalKernels::kMaxBuffers) return;
    _bound[index] = buffer && buffer.length > offset ? buffer.length - offset : 0;
    _bytes &= ~(1u << index);
}

void MetalComputePass::ZeroArguments(id<MTLDevice> device) {
    if (!_kernel) return;
    for (uint32_t i = 0; i < MetalKernels::kMaxBuffers; ++i) {
        if (!(_kernel->used & (1u << i))) continue;
        // One per argument: a kernel that writes one can't feed another.
        Buffer([device newBufferWithLength:std::max(_kernel->minBytes[i], 16u) options:MTLResourceStorageModeShared], 0, i);
    }
}

bool MetalComputePass::BindsCover() {
    if (!_kernel) {
        static bool reported = false;
        if (!reported) {
            reported = true;
            fprintf(stderr, "[compute-cb] a pipeline not made by MetalKernels::Make: not dispatched\n");
        }
        return false;
    }
    char why[96] = "";
    for (uint32_t i = 0; i < MetalKernels::kMaxBuffers && !why[0]; ++i) {
        if (!(_kernel->used & (1u << i))) continue;
        if (_bound[i] < _kernel->minBytes[i]) {
            snprintf(why, sizeof(why), "reads %u B at buffer(%u), %llu B bound", _kernel->minBytes[i], i,
                     (unsigned long long)_bound[i]);
        } else if (_kernel->writable & _bytes & (1u << i)) {
            snprintf(why, sizeof(why), "may write buffer(%u), bound as read-only bytes", i);
        }
    }
    if (!why[0]) return true;
    if (!_kernel->reported) {
        _kernel->reported = true;
        fprintf(stderr, "[compute-cb] %s %s: not dispatched\n", _kernel->name.c_str(), why);
    }
    return false;
}

bool MetalComputePass::Dispatch(MTLSize groups, MTLSize threadsPerGroup) {
    if (!BindsCover()) return false;
    [encoder dispatchThreadgroups:groups threadsPerThreadgroup:threadsPerGroup];
    return true;
}

bool MetalComputePass::DispatchThreads(MTLSize threads, MTLSize threadsPerGroup) {
    if (!BindsCover()) return false;
    [encoder dispatchThreads:threads threadsPerThreadgroup:threadsPerGroup];
    return true;
}

}  // namespace magerie
