#pragma once

// MetalRenderer's internals, shared by the files that define its members:
// MetalRenderer.mm and one MetalRenderer+<Op>.mm per op split out of it
// (#190, the shape in core/renderer/README.md). Not for use outside them.

#ifdef __OBJC__
@protocol MTLBlitCommandEncoder;
@protocol MTLCommandBuffer;
@protocol MTLCommandQueue;
@protocol MTLTexture;
#endif

namespace magerie {

// The compute batch BeginComputeBatch opened on this thread, or nullptr. An
// op encodes into it, or into a command buffer of its own that it commits.
void* CurrentComputeBatch();

// Each split op's MSL. CompileComputePipelines appends them to the unified
// compute library after its prelude, so a kernel here may call the prelude
// (magerieDither8) and nothing else in the library.
extern const char* const kGradientKernelMSL;
// MetalRenderer+Mask.mm: the R8 -> RGBA8 mask expand (#1100).
extern const char* const kExpandAlphaMaskKernelMSL;
// MetalRenderer+Scatter.mm: the stamp scatter (Scatter, Splatter Circular).
extern const char* const kApplyScatterKernelMSL;
// MetalRenderer+Blur.mm: a large-radius Blur's box down and B-spline up.
extern const char* const kBlurResampleKernelsMSL;
// MetalRenderer+Histogram.mm: the 256-bin histogram and its range (#508, #1305).
extern const char* const kHistogramKernelsMSL;
// MetalRenderer+Label.mm: Flood Fill's region labels, union-find.
extern const char* const kLabelKernelsMSL;
// MetalRenderer+KeyRegions.mm: Flood Fill to Position / BBox Size / Gradient (#1306).
extern const char* const kKeyRegionsKernelsMSL;

#ifdef __OBJC__
// A single-level texture has no mips to generate (an API error otherwise).
void GenerateMipmaps(id<MTLBlitCommandEncoder> blit, id<MTLTexture> texture);

// The command buffer an op encodes into: this thread's open compute batch, or
// a fresh one (`batched` says which). A fresh one goes to CommitWithoutWait,
// which commits with no waitUntilCompleted (#272): the queue is in-order and
// hazard-tracked, so a later consumer sees the finished write.
id<MTLCommandBuffer> OpCommandBuffer(id<MTLCommandQueue> queue, bool& batched);
void CommitWithoutWait(id<MTLCommandBuffer> buffer, const char* op);
#endif

} // namespace magerie
