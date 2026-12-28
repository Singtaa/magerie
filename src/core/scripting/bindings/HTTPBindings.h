#pragma once

#include "scripting/JSRuntime.h"
#include "http/HTTPClient.h"
#include <atomic>
#include <map>
#include <memory>
#include <vector>
#include <mutex>

namespace magerie {

// Per-runtime state for HTTP bindings, owned by the JSRuntime
struct HTTPBindingState {
    static constexpr const char* kName = "HTTPBindingState";
    // Stored callback data for in-flight requests
    struct RequestCallbackData {
        JSContext* ctx;
        ::JSValue callback;

        ~RequestCallbackData() {
            if (ctx && !JS_IsUndefined(callback)) {
                JS_FreeValue(ctx, callback);
            }
        }
    };

    // Stored callbacks for an in-flight download. `done` gates late progress
    // posts so a progress event drained after the completion callback no-ops
    // instead of touching freed state. JSValues are freed by the destructor
    // when the last shared_ptr drops (always on the main thread).
    struct DownloadCallbackData {
        JSContext* ctx = nullptr;
        ::JSValue onProgress = JS_UNDEFINED;
        ::JSValue onComplete = JS_UNDEFINED;
        std::atomic<bool> done{false};

        ~DownloadCallbackData() {
            if (ctx) {
                if (!JS_IsUndefined(onProgress)) JS_FreeValue(ctx, onProgress);
                if (!JS_IsUndefined(onComplete)) JS_FreeValue(ctx, onComplete);
            }
        }
    };

    std::vector<std::shared_ptr<RequestCallbackData>> activeRequests;
    std::vector<std::shared_ptr<DownloadCallbackData>> activeDownloads;
    // Per-download cancel flags, keyed by download id. The JS handle's cancel()
    // flips the flag; the worker's isCancelled predicate polls it.
    std::map<uint64_t, std::shared_ptr<std::atomic<bool>>> downloadCancels;
    uint64_t nextDownloadId = 1;
    std::mutex mutex;

    // Aborts in-flight network requests at shutdown so a parked request does
    // not block the TaskQueue worker join (see App::Shutdown). Populated by the
    // worker inside PerformHTTPRequest; cancelled from the main thread. Shared
    // with each worker, which can outlive this state (a reload keeps the
    // TaskQueue running, #748).
    std::shared_ptr<HTTPCancelRegistry> cancelRegistry = std::make_shared<HTTPCancelRegistry>();

    HTTPBindingState() = default;
    // A reload keeps the TaskQueue, so requests and downloads in flight
    // outlive this state (#748): cancels them, frees their callbacks while
    // the context is alive and nulls their ctx, so their completions return
    // before touching this state.
    ~HTTPBindingState();
    HTTPBindingState(const HTTPBindingState&) = delete;
    HTTPBindingState& operator=(const HTTPBindingState&) = delete;
};

class HTTPBindings {
public:
    static void Register(JSRuntime& runtime, JSValue& magerieNS);
    // Cancel every in-flight request of this runtime (App::Shutdown, before
    // the task queue drains). A no-op with no runtime.
    static void CancelAll(JSRuntime* runtime);
};

} // namespace magerie
