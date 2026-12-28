#pragma once
// IRenderer's histogram ops, split out of IRenderer.h by feature (its size
// cap): the 256-bin counts behind Levels, Auto Levels and Match Histogram,
// read back now, on a later frame, or turned into a small texture on the GPU
// with no readback. IRenderer derives from this, so a caller reaches these
// through an IRenderer as before and a backend overrides them beside its
// other ops (MetalRenderer+Histogram.mm, D2DRenderer+Histogram.cpp).
#include <cstdint>
#include <vector>

namespace magerie {

// A queued GPU read's state (IRenderer::ReadbackState names this too).
enum class ReadbackState : uint8_t { Pending, Ready, Failed };

class IRendererHistogram {
public:
    virtual ~IRendererHistogram() = default;

    // 256-bin histogram over a texture (#508: Levels histogram UI; also
    // serves autoLevels-style analysis). channel: 0 = Rec.601 luma of the
    // straight (unpremultiplied) color, 1/2/3 = straight R/G/B. Fully
    // transparent pixels are skipped, except by channel 4 = alpha, which
    // counts every pixel (transparent ones in bin 0, #835). Integer atomic
    // counts, so results are platform-exact. Returns false on failure (caller shows no histogram).
    virtual bool ComputeHistogram(void* texture, int width, int height, int channel,
                                  std::vector<uint32_t>& outBins) = 0;
    // ComputeHistogram's bins delivered on a later frame (#1308): the wait
    // blocked the main thread on all the GPU work queued ahead, once per run
    // of a Levels-family node. BeginHistogram queues the pass behind it and
    // returns a ticket, or 0 when ComputeHistogram would fail too. D3D11's
    // Begin does not wait; Metal's still does, on purpose (the measurement is
    // beside it in MetalRenderer+Histogram.mm). PollHistogram never
    // blocks; Ready or Failed consumes the ticket, and Ready fills outBins
    // (256 counts). CancelHistogram drops a ticket, safe while the pass is on
    // the GPU. Main thread only.
    virtual uint64_t BeginHistogram(void* texture, int width, int height, int channel) = 0;
    virtual ReadbackState PollHistogram(uint64_t ticket, std::vector<uint32_t>& outBins) = 0;
    virtual void CancelHistogram(uint64_t ticket) = 0;

    // Auto Levels' stats texture straight from the histogram, on the GPU
    // (#1305): a 2x1 RGBA8 texture whose texel 0 holds the first non-zero bin
    // and texel 1 the last, each as bin / 255 in R, G and B, alpha 1. mode 0:
    // the luma histogram (ComputeHistogram channel 0) in all three; mode 1:
    // the straight R, G and B histograms (channels 1-3), one per component;
    // mode 2: the alpha histogram over every pixel (channel 4) in all three,
    // so texel 0 is the lowest alpha present (Circular Splatter's stamp
    // verdict, #1309). An empty histogram gives 0 in both texels. The bins are counted exactly
    // as ComputeHistogram counts them, so the bytes match what a readback of
    // those bins would build; nothing crosses to the CPU, so the caller never
    // waits on the GPU (ComputeHistogram does). Returns the texture (caller
    // adopts ownership) or nullptr on failure.
    virtual void* ComputeHistogramRange(void* texture, int mode) = 0;

    // Match Histogram's table, built on the GPU from the
    // histograms with no readback, as ComputeHistogramRange. A 256x1 RGBA16F
    // texture: texel i is the value an input of i / 255 becomes, in R, G and B,
    // alpha 1. mode 0: one table from the luma histograms, in all three; mode
    // 1: the straight R, G and B histograms, one table each. Each bin is placed
    // at its midpoint quantile in `texture`'s histogram, then given the value
    // at that quantile in `reference`'s (interpolated within the bin), so a
    // picture matched to itself is unchanged. With no reference (nullptr) the
    // quantiles go through low, mid and high, the values at 5%, 50% and 95%,
    // straight lines between them and past them, clamped to 0..1. An empty
    // histogram gives the identity. Bins counted as ComputeHistogram counts
    // them (transparent pixels skipped). Returns the texture (caller adopts
    // ownership) or nullptr on failure.
    virtual void* ComputeHistogramMatch(void* texture, void* reference, int mode,
                                        float low, float mid, float high) = 0;
};

} // namespace magerie
