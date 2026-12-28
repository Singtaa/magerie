// Live counts (test-only, magerie-testing.d.ts): what is alive, for the tests
// that pin a release. The element map's size, which drops an element at
// unmount; the Image elements alive and the textures they own, counted until
// each is destroyed (#1274); the JS heap's allocations and its collector;
// and what live allocations hold, on the heap and the GPU, which no
// allocator cache moves (#1276); the mesh pass's kept targets (#1279).
// RegisterTestInjectionAPIs calls it.

#include "scripting/bindings/ElementBindingsInternal.h"
#include "scripting/bindings/TestOnlyBindings.h"
#include "elements/ImageElement.h"
#include "os/Process.h"
#include "renderer/IRenderer.h"
#include "renderer/ITextEngine.h"
#include "scripting/bindings/BindingServices.h"

namespace magerie {
namespace internal {

void RegisterLiveCountTestAPIs(JSRuntime& runtime, JSValue& magerie) {
    SetTestOnlyProperty(magerie, "_elementCountForTests", runtime.NewFunction("_elementCountForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            auto* state = JSRuntime::FindState<ElementBindingState>(c);
            if (!state) return JSValue(c, JS_NewInt32(c, 0));
            return JSValue(c, JS_NewInt32(c, (int32_t)state->elements.size()));
        }));

    // Image elements alive and the textures they own (#1274): the element map
    // above drops an element at unmount, this counts it until it is destroyed.
    SetTestOnlyProperty(magerie, "_imageElementCountsForTests", runtime.NewFunction("_imageElementCountsForTests",
        [](JSContext* c, int, ::JSValue*) {
            const ImageElement::LiveCounts live = ImageElement::GetLiveCounts();
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "elements", JS_NewFloat64(c, static_cast<double>(live.elements)));
            JS_SetPropertyStr(c, obj, "ownedTextures", JS_NewFloat64(c, static_cast<double>(live.ownedTextures)));
            return JSValue(c, obj);
        }));

    // Live allocations (#1276): what a leak holds. A footprint also counts
    // freed blocks malloc keeps and staging the driver has not let go, which
    // move it by about 100 MB with nothing leaked. heapBytes: os::LiveHeapBytes
    // (macOS malloc in use, Windows private bytes); gpuBytes: the renderer's
    // GPUBytesAllocatedForTests (Metal allocated less the window's drawables,
    // D3D dedicated VRAM in use); drawableBytes: those drawables (#1426).
    // _liveAllocationsForTests(true) trims first (TrimFreedGPUMemoryForTests).
    SetTestOnlyProperty(magerie, "_liveAllocationsForTests", runtime.NewFunction("_liveAllocationsForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            const BindingServices* svc = JSRuntime::Services(c);
            if (argc > 0 && JS_ToBool(c, argv[0]) == 1 && svc && svc->renderer) svc->renderer->TrimFreedGPUMemoryForTests();
            const double gpu = svc && svc->renderer ? svc->renderer->GPUBytesAllocatedForTests() : -1;
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "heapBytes", JS_NewFloat64(c, os::LiveHeapBytes()));
            JS_SetPropertyStr(c, obj, "gpuBytes", JS_NewFloat64(c, gpu));
            JS_SetPropertyStr(c, obj, "drawableBytes", JS_NewFloat64(c, svc && svc->renderer ? svc->renderer->DrawableBytesForTests() : 0));
            return JSValue(c, obj);
        }));

    // The cache of text rasterized into textures of its own: what the panel's
    // changing words hold (CoreTextTextures.mm). null on DirectWrite.
    SetTestOnlyProperty(magerie, "debugTextTextureCache", runtime.NewFunction("debugTextTextureCache",
        [](JSContext* c, int, ::JSValue*) {
            const BindingServices* svc = JSRuntime::Services(c);
            ITextEngine* engine = svc ? svc->textEngine : nullptr;
            ITextEngine::TextLineCacheStats stats;
            if (!engine || !engine->GetTextTextureCacheStats(stats)) {
                return JSValue(c, JS_NULL);
            }
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "drawn", JS_NewInt64(c, (int64_t)stats.shaped));
            JS_SetPropertyStr(c, obj, "entries", JS_NewInt64(c, (int64_t)stats.entries));
            JS_SetPropertyStr(c, obj, "bytes", JS_NewInt64(c, (int64_t)stats.bytes));
            JS_SetPropertyStr(c, obj, "budgetBytes", JS_NewInt64(c, (int64_t)stats.budgetBytes));
            return JSValue(c, obj);
        }));

    // Hold the window's drawables unpresented (#1426), so the next frame makes
    // the pool grow: 0-2, 0 gives them back. The number held; -1 with no pool.
    SetTestOnlyProperty(magerie, "_holdDrawablesForTests", runtime.NewFunction("_holdDrawablesForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            const BindingServices* svc = JSRuntime::Services(c);
            int32_t count = 0;
            if (argc < 1 || JS_ToInt32(c, &count, argv[0]) != 0 || !svc || !svc->renderer) return JSValue(c, JS_NewInt32(c, -1));
            return JSValue(c, JS_NewInt32(c, svc->renderer->HoldDrawablesForTests(count)));
        }));

    // The mesh pass's kept targets (#1279): what the renderer holds, for the
    // tests the GPU reading cannot judge (D3D's driver keeps freed memory
    // counted to the process). A read of two sizes: harmless if a shipped
    // build had it, and it has not (SetTestOnlyProperty).
    SetTestOnlyProperty(magerie, "_meshTargetBytesForTests", runtime.NewFunction("_meshTargetBytesForTests",
        [](JSContext* c, int, ::JSValue*) {
            const BindingServices* svc = JSRuntime::Services(c);
            const double bytes = svc && svc->renderer ? svc->renderer->MeshTargetBytesForTests() : -1;
            return JSValue(c, JS_NewFloat64(c, bytes));
        }));

    SetTestOnlyProperty(magerie, "runGC", runtime.NewFunction("runGC",
        [](JSContext* c, int argc, ::JSValue* argv) {
            JS_RunGC(JS_GetRuntime(c));
            return JSValue(c, JS_UNDEFINED);
        }));

    SetTestOnlyProperty(magerie, "jsAllocationCount", runtime.NewFunction("jsAllocationCount",
        [](JSContext* c, int argc, ::JSValue* argv) {
            (void)argc; (void)argv;
            return JSValue(c, JS_NewFloat64(c,
                static_cast<double>(JSRuntime::GetAllocationCount(c))));
        }));

    SetTestOnlyProperty(magerie, "jsMemoryUsage", runtime.NewFunction("jsMemoryUsage",
        [](JSContext* c, int argc, ::JSValue* argv) {
            (void)argc; (void)argv;
            JSMemoryUsage usage;
            JS_ComputeMemoryUsage(JS_GetRuntime(c), &usage);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "mallocSize", JS_NewFloat64(c, static_cast<double>(usage.malloc_size)));
            JS_SetPropertyStr(c, obj, "mallocCount", JS_NewFloat64(c, static_cast<double>(usage.malloc_count)));
            return JSValue(c, obj);
        }));
}

} // namespace internal
} // namespace magerie
