#pragma once

#include "scripting/JSRuntime.h"

namespace magerie {

class GPUBindings {
public:
    // Register GPU texture operations on the magerie namespace
    // Creates magerie.gpu.* methods
    static void Register(JSRuntime& runtime, JSValue& magerieNS);

private:
    // magerie.gpu.brush* and the wet / burnt edges (GPUBrushBindings.cpp).
    static void RegisterBrushOps(JSRuntime& runtime, JSValue& gpuNS);
    // magerie.gpu.computeKeyStats / computeHistogram / computeHistogramRange
    // (GPUAnalysisBindings.cpp).
    static void RegisterAnalysisOps(JSRuntime& runtime, JSValue& gpuNS);
    // magerie.gpu.readStraightRGBA8, a picture's pixels for a build script
    // (GPUReadBindings.cpp).
    static void RegisterReadOps(JSRuntime& runtime, JSValue& gpuNS);
    // magerie.gpu.computeBottleneckMap / computeBottleneckMapAsync /
    // cancelBottleneckMap, Color Drop's exact map (GPUFillBindings.cpp).
    static void RegisterFillOps(JSRuntime& runtime, JSValue& gpuNS);
    // magerie.gpu.computeDrainage / computeDrainageAsync / cancelDrainage,
    // Fill Hollows and Flow's exact drainage (GPUDrainageBindings.cpp).
    static void RegisterDrainageOps(JSRuntime& runtime, JSValue& gpuNS);
    static void RegisterRouteOps(JSRuntime& runtime, JSValue& gpuNS);
    // magerie.gpu.applyScatter / applyParticles, the instance compositors
    // (GPUScatterBindings.cpp).
    static void RegisterScatterOps(JSRuntime& runtime, JSValue& gpuNS);
};

} // namespace magerie
