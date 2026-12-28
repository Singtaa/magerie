#include "scripting/bindings/PipelineSchedulerBindings.h"
#include "scripting/bindings/BindingServices.h"
#include "scripting/bindings/TestOnlyBindings.h"
#include "scripting/JSBoundary.h"
#include "pipeline/Pipeline.h"
#include "async/MainThreadQueue.h"
#include "async/TaskQueue.h"

#include <chrono>
#include <cstdint>
#include <thread>

namespace magerie {

// A test-only tick's wait for its eval-lane slice: wall time, which load cannot run out (#303).
static constexpr auto kSliceWaitForTests = std::chrono::seconds(10);

void RegisterPipelineSchedulerAPIs(JSContext* ctx, ::JSValue proto) {
    JS_SetPropertyStr(ctx, proto, "getSchedulerStats",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Pipeline* p = PipelineOfHandle(c, thisVal);
            ::JSValue obj = JS_NewObject(c);
            const auto stats = p ? p->GetSchedulerStats() : Pipeline::SchedulerStats{};
            JS_SetPropertyStr(c, obj, "epochsStarted", JS_NewFloat64(c, static_cast<double>(stats.epochsStarted)));
            JS_SetPropertyStr(c, obj, "slicesRun",     JS_NewFloat64(c, static_cast<double>(stats.slicesRun)));
            return obj;
        }, "getSchedulerStats", 0));

    // One scheduler tick, driven by the caller instead of by App::Update
    // (#671). The per-frame Tick is the ONLY thing that applies the
    // leading/trailing/max-wait policy and runs a slice, and App::Update
    // only runs when the display link delivers a frame. A test that waits
    // for auto-scheduled output is therefore waiting on frame delivery,
    // which collapses under load while every clock in reach (including the
    // runner's own timeout, scheduled on the advanceTime-driven JS timer
    // clock) keeps its pace. Ticking explicitly lets such a test measure
    // what it actually claims - how many TICKS the policy needs - with no
    // clock of either kind in the loop.
    // One call is one FRAME's worth of pipeline work, not just the Tick
    // call: App::Update drains the eval lane and the main-thread queue
    // around its tick, and learns that a slice landed simply by coming
    // round again next frame. A caller driving ticks by hand has no next
    // frame, so this does the drain on both sides and does not return
    // until the slice this tick submitted has been delivered. Without
    // that, ticking in a JS loop stalls forever: the loop never yields to
    // the run loop, so nothing ever drains.
    SetTestOnlyPropertyStr(ctx, proto, "tickForTests",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Pipeline* p = PipelineOfHandle(c, thisVal);
            if (!p) return JS_UNDEFINED;
            const BindingServices* svc = JSRuntime::Services(c);
            TaskQueue* lane = svc ? svc->evalLane : nullptr;
            auto drain = [&]() {
                if (lane) lane->ProcessCompletions(0);
                MainThreadQueue::Drain();
            };
            drain();
            p->Tick();
            // Waits on the WORKER finishing real compute, which load slows
            // but never stops, not on a frame arriving, which does (#671).
            // Bounded by wall time, so a wedged lane fails the ticking test
            // instead of hanging the runner; a yield count ran out in a few
            // ms on a busy box with the slice still out (#303).
            const auto deadline = std::chrono::steady_clock::now() + kSliceWaitForTests;
            while (p->IsEpochInFlight() && std::chrono::steady_clock::now() < deadline) {
                drain();
                if (p->IsEpochInFlight()) std::this_thread::yield();
            }
            drain();
            if (p->IsEpochInFlight()) throw std::runtime_error("the eval-lane slice this tick submitted was still out after 10 s");
            return JS_UNDEFINED;
        }, "tickForTests", 0));

    // #826: half a tick. Submits this tick's eval-lane slice and waits for
    // the worker to finish it, but does NOT deliver its completion, so a test
    // can release the pipeline in the gap a frame would otherwise fill.
    // Returns whether the slice is still waiting for delivery.
    SetTestOnlyPropertyStr(ctx, proto, "_submitSliceForTests",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Pipeline* p = PipelineOfHandle(c, thisVal);
            const BindingServices* svc = JSRuntime::Services(c);
            TaskQueue* lane = svc ? svc->evalLane : nullptr;
            if (!p || !lane) return JS_FALSE;
            lane->ProcessCompletions(0);
            MainThreadQueue::Drain();
            p->Tick();
            const auto deadline = std::chrono::steady_clock::now() + kSliceWaitForTests;
            while (p->IsEpochInFlight() && !lane->HasCompletions() && std::chrono::steady_clock::now() < deadline) {
                std::this_thread::yield();
            }
            return JS_NewBool(c, p->IsEpochInFlight() && lane->HasCompletions());
        }, "_submitSliceForTests", 0));

    // #1115: submits this tick's eval-lane slice with its next executor call
    // held `holdMs`, and returns once the worker sits in that hold (unlocked,
    // the call still due), so a test can swap the executor or release the
    // pipeline while it is. True when the slice was caught there.
    SetTestOnlyPropertyStr(ctx, proto, "_holdSliceAtExecutorForTests",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            Pipeline* p = PipelineOfHandle(c, thisVal);
            const BindingServices* svc = JSRuntime::Services(c);
            TaskQueue* lane = svc ? svc->evalLane : nullptr;
            if (!p || !lane) return JS_FALSE;
            int32_t holdMs = 200;
            if (argc > 0) JS_ToInt32(c, &holdMs, argv[0]);
            lane->ProcessCompletions(0);
            MainThreadQueue::Drain();
            const uint64_t before = Pipeline::SetExecutorHoldForTests(holdMs);
            p->Tick();
            const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(5);
            while (Pipeline::ExecutorHoldsForTests() == before && p->IsEpochInFlight()
                   && std::chrono::steady_clock::now() < deadline) {
                std::this_thread::yield();
            }
            const bool held = Pipeline::ExecutorHoldsForTests() != before;
            Pipeline::SetExecutorHoldForTests(0);
            return JS_NewBool(c, held);
        }, "_holdSliceAtExecutorForTests", 1));

    JS_SetPropertyStr(ctx, proto, "getActivity",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            Pipeline* p = PipelineOfHandle(c, thisVal);
            ::JSValue o = JS_NewObject(c);
            JS_SetPropertyStr(c, o, "scheduled", JS_NewBool(c, p && p->WantsTick()));
            JS_SetPropertyStr(c, o, "running", JS_NewBool(c, p && p->IsEpochInFlight()));
            return o;
        }, "getActivity", 0));
}

}  // namespace magerie
