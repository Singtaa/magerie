#include "scripting/bindings/HTTPBindings.h"
#include "scripting/bindings/JSBytes.h"
#include "scripting/JSBoundary.h"
#include "scripting/bindings/BindingServices.h"
#include "async/TaskQueue.h"
#include "http/HTTPClient.h"
#include "power/LongJob.h"
#include "scripting/JSCallSafe.h"
#include "async/MainThreadQueue.h"
#include <algorithm>
#include <atomic>
#include <cstdio>
#include <memory>

namespace magerie {

static HTTPBindingState* GetHTTPState(JSContext* ctx) {
    return JSRuntime::FindState<HTTPBindingState>(ctx);
}

HTTPBindingState::~HTTPBindingState() {
    cancelRegistry->CancelAll();
    std::lock_guard<std::mutex> lock(mutex);
    for (auto& kv : downloadCancels) kv.second->store(true);
    for (auto& r : activeRequests) {
        if (!r->ctx) continue;
        if (!JS_IsUndefined(r->callback)) JS_FreeValue(r->ctx, r->callback);
        r->ctx = nullptr;
    }
    // A download's worker reads onProgress, so the fields stay as they are;
    // `done` and the null ctx stop every later use.
    for (auto& d : activeDownloads) {
        d->done.store(true);
        if (!d->ctx) continue;
        if (!JS_IsUndefined(d->onProgress)) JS_FreeValue(d->ctx, d->onProgress);
        if (!JS_IsUndefined(d->onComplete)) JS_FreeValue(d->ctx, d->onComplete);
        d->ctx = nullptr;
    }
}

void HTTPBindings::Register(JSRuntime& runtime, JSValue& magerieNS) {
    JSContext* ctx = runtime.GetContext();

    auto http = runtime.NewObject();

    http.SetProperty("request", runtime.NewFunction("request",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 2) return JSValue(c, JS_UNDEFINED);
            if (!JS_IsObject(argv[0]) || !JS_IsFunction(c, argv[1])) {
                return JSValue(c, JS_UNDEFINED);
            }

            // Parse options
            HTTPRequest request;

            ::JSValue urlVal = JS_GetPropertyStr(c, argv[0], "url");
            const char* urlStr = JS_ToCString(c, urlVal);
            if (urlStr) {
                request.url = urlStr;
                JS_FreeCString(c, urlStr);
            }
            JS_FreeValue(c, urlVal);

            if (request.url.empty()) {
                return JSValue(c, JS_UNDEFINED);
            }

            ::JSValue methodVal = JS_GetPropertyStr(c, argv[0], "method");
            if (JS_IsString(methodVal)) {
                const char* methodStr = JS_ToCString(c, methodVal);
                if (methodStr) {
                    request.method = methodStr;
                    JS_FreeCString(c, methodStr);
                }
            }
            JS_FreeValue(c, methodVal);

            // body: string | ArrayBuffer | Uint8Array.
            //
            // Binary bodies matter for content-addressed uploads (the /share
            // blob store PUTs raw PNG bytes whose SHA-256 the server verifies).
            // HTTPRequest::body is a std::string used purely as a byte buffer -
            // both platform clients already send it as (data(), size()) - so
            // the transport was always binary-capable; only this gate was not.
            //
            // The string path must stay FIRST: a string holds no bytes, and
            // routing it through JS_ToCString keeps the
            // UTF-8 conversion that JSON/form bodies rely on.
            ::JSValue bodyVal = JS_GetPropertyStr(c, argv[0], "body");
            if (JS_IsString(bodyVal)) {
                const char* bodyStr = JS_ToCString(c, bodyVal);
                if (bodyStr) {
                    request.body = bodyStr;
                    JS_FreeCString(c, bodyStr);
                }
            } else if (!JS_IsUndefined(bodyVal) && !JS_IsNull(bodyVal)) {
                const JSBytes bytes = ReadJSBytes(c, bodyVal);
                uint8_t* data = bytes.data;
                size_t   size = bytes.size;

                if (data && size > 0) {
                    // assign(ptr, len), never the char* ctor: an embedded NUL
                    // in a PNG would truncate the upload and the server would
                    // reject the hash.
                    request.body.assign(reinterpret_cast<const char*>(data), size);
                }
                // A body that is neither string nor buffer would fall through
                // here and send EMPTY, which reads as a server-side error rather
                // than a caller bug. Say so instead.
                else if (!data) {
                    fprintf(stderr, "[http] request body is neither string nor "
                                    "ArrayBuffer/TypedArray; sending no body\n");
                }
            }
            JS_FreeValue(c, bodyVal);

            ::JSValue binaryVal = JS_GetPropertyStr(c, argv[0], "binaryResponse");
            if (JS_IsBool(binaryVal)) {
                request.binaryResponse = JS_ToBool(c, binaryVal) != 0;
            }
            JS_FreeValue(c, binaryVal);

            ::JSValue timeoutVal = JS_GetPropertyStr(c, argv[0], "timeoutSeconds");
            if (JS_IsNumber(timeoutVal)) {
                double t;
                JS_ToFloat64(c, &t, timeoutVal);
                request.timeoutSeconds = static_cast<int>(t);
            }
            JS_FreeValue(c, timeoutVal);

            // Parse headers
            ::JSValue headersVal = JS_GetPropertyStr(c, argv[0], "headers");
            if (JS_IsObject(headersVal)) {
                ::JSPropertyEnum* props = nullptr;
                uint32_t propCount = 0;
                if (JS_GetOwnPropertyNames(c, &props, &propCount, headersVal,
                        JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) == 0) {
                    for (uint32_t i = 0; i < propCount; i++) {
                        const char* key = JS_AtomToCString(c, props[i].atom);
                        if (key) {
                            ::JSValue val = JS_GetProperty(c, headersVal, props[i].atom);
                            const char* valStr = JS_ToCString(c, val);
                            if (valStr) {
                                request.headers[key] = valStr;
                                JS_FreeCString(c, valStr);
                            }
                            JS_FreeValue(c, val);
                            JS_FreeCString(c, key);
                        }
                        JS_FreeAtom(c, props[i].atom);
                    }
                    js_free(c, props);
                }
            }
            JS_FreeValue(c, headersVal);

            // Store callback
            auto callbackData = std::make_shared<HTTPBindingState::RequestCallbackData>();
            callbackData->ctx = c;
            callbackData->callback = JS_DupValue(c, argv[1]);

            auto* state = GetHTTPState(c);
            if (state) {
                std::lock_guard<std::mutex> lock(state->mutex);
                state->activeRequests.push_back(callbackData);
            }

            // Submit to TaskQueue
            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->tasks) return JSValue(c, JS_UNDEFINED);

            svc->tasks->Submit<HTTPResponse>(
                // Work function (background thread). Passes the per-App cancel
                // registry so App::Shutdown can abort a parked request instead
                // of hanging the quit on its (up to timeoutSeconds) wait.
                [request, registry = state ? state->cancelRegistry : nullptr]() -> HTTPResponse {
                    return PerformHTTPRequest(request, registry.get());
                },
                // Completion function (main thread)
                [callbackData, state](HTTPResponse resp) {
                    // Null once ~HTTPBindingState released it: `state` is gone.
                    JSContext* ctx = callbackData->ctx;
                    if (!ctx) return;

                    // Build JS response object
                    ::JSValue jsResp = JS_NewObject(ctx);
                    JS_SetPropertyStr(ctx, jsResp, "ok", JS_NewBool(ctx, resp.ok));
                    JS_SetPropertyStr(ctx, jsResp, "status", JS_NewInt32(ctx, resp.statusCode));

                    if (!resp.error.empty()) {
                        JS_SetPropertyStr(ctx, jsResp, "error",
                            JS_NewString(ctx, resp.error.c_str()));
                    }

                    if (!resp.body.empty()) {
                        JS_SetPropertyStr(ctx, jsResp, "body",
                            JS_NewString(ctx, resp.body.c_str()));
                    }

                    if (!resp.data.empty()) {
                        // Return binary data as ArrayBuffer
                        ::JSValue ab = JS_NewArrayBufferCopy(ctx, resp.data.data(), resp.data.size());
                        JS_SetPropertyStr(ctx, jsResp, "data", ab);
                    }

                    // Invoke callback
                    ::JSValue result = SafeJSCall(ctx, callbackData->callback,
                                                  JS_UNDEFINED, 1, &jsResp, "http callback");
                    if (JS_IsException(result)) {
                        JS_FreeValue(ctx, result);
                    } else {
                        JS_FreeValue(ctx, result);
                    }
                    JS_FreeValue(ctx, jsResp);

                    // Remove from active requests
                    if (state) {
                        std::lock_guard<std::mutex> lock(state->mutex);
                        auto& reqs = state->activeRequests;
                        reqs.erase(
                            std::remove(reqs.begin(), reqs.end(), callbackData),
                            reqs.end());
                    }
                },
                nullptr,
                "http-response"
            );

            return JSValue(c, JS_UNDEFINED);
        }));

    http.SetProperty("download", runtime.NewFunction("download",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 2 || !JS_IsObject(argv[0]) || !JS_IsObject(argv[1])) {
                return JSValue(c, JS_UNDEFINED);
            }

            DownloadRequest dreq;

            ::JSValue urlVal = JS_GetPropertyStr(c, argv[0], "url");
            const char* urlStr = JS_ToCString(c, urlVal);
            if (urlStr) { dreq.url = urlStr; JS_FreeCString(c, urlStr); }
            JS_FreeValue(c, urlVal);

            ::JSValue destVal = JS_GetPropertyStr(c, argv[0], "destPath");
            const char* destStr = JS_ToCString(c, destVal);
            if (destStr) { dreq.destPath = destStr; JS_FreeCString(c, destStr); }
            JS_FreeValue(c, destVal);

            if (dreq.url.empty() || dreq.destPath.empty()) {
                return JSValue(c, JS_UNDEFINED);
            }

            ::JSValue resumeVal = JS_GetPropertyStr(c, argv[0], "resume");
            if (JS_IsBool(resumeVal)) dreq.resume = JS_ToBool(c, resumeVal) != 0;
            JS_FreeValue(c, resumeVal);

            ::JSValue timeoutVal = JS_GetPropertyStr(c, argv[0], "timeoutSeconds");
            if (JS_IsNumber(timeoutVal)) {
                double t; JS_ToFloat64(c, &t, timeoutVal);
                dreq.timeoutSeconds = static_cast<int>(t);
            }
            JS_FreeValue(c, timeoutVal);

            ::JSValue headersVal = JS_GetPropertyStr(c, argv[0], "headers");
            if (JS_IsObject(headersVal)) {
                ::JSPropertyEnum* props = nullptr;
                uint32_t propCount = 0;
                if (JS_GetOwnPropertyNames(c, &props, &propCount, headersVal,
                        JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) == 0) {
                    for (uint32_t i = 0; i < propCount; i++) {
                        const char* key = JS_AtomToCString(c, props[i].atom);
                        if (key) {
                            ::JSValue val = JS_GetProperty(c, headersVal, props[i].atom);
                            const char* valStr = JS_ToCString(c, val);
                            if (valStr) { dreq.headers[key] = valStr; JS_FreeCString(c, valStr); }
                            JS_FreeValue(c, val);
                            JS_FreeCString(c, key);
                        }
                        JS_FreeAtom(c, props[i].atom);
                    }
                    js_free(c, props);
                }
            }
            JS_FreeValue(c, headersVal);

            // Callbacks
            auto cbData = std::make_shared<HTTPBindingState::DownloadCallbackData>();
            cbData->ctx = c;
            ::JSValue onProgVal = JS_GetPropertyStr(c, argv[1], "onProgress");
            if (JS_IsFunction(c, onProgVal)) cbData->onProgress = JS_DupValue(c, onProgVal);
            JS_FreeValue(c, onProgVal);
            ::JSValue onCompVal = JS_GetPropertyStr(c, argv[1], "onComplete");
            if (JS_IsFunction(c, onCompVal)) cbData->onComplete = JS_DupValue(c, onCompVal);
            JS_FreeValue(c, onCompVal);

            auto* state = GetHTTPState(c);
            const BindingServices* svc = JSRuntime::Services(c);
            if (!state || !svc || !svc->tasks) return JSValue(c, JS_UNDEFINED);

            auto cancelFlag = std::make_shared<std::atomic<bool>>(false);
            uint64_t dlId = 0;
            {
                std::lock_guard<std::mutex> lock(state->mutex);
                dlId = state->nextDownloadId++;
                state->downloadCancels[dlId] = cancelFlag;
                state->activeDownloads.push_back(cbData);
            }
            // An add-on model install is hundreds of MB: awake until the
            // completion below has run (#941).
            std::shared_ptr<longjob::Hold> hold = longjob::Take(longjob::Kind::Download);
            longjob::Tick();

            svc->tasks->Submit<DownloadResult>(
                // Worker thread: stream the download.
                [dreq, cbData, registry = state->cancelRegistry, cancelFlag]() -> DownloadResult {
                    auto lastPosted = std::make_shared<int64_t>(0);
                    DownloadProgressFn prog;
                    if (!JS_IsUndefined(cbData->onProgress)) {
                        prog = [cbData, lastPosted](int64_t received, int64_t total) {
                            // Throttle: post at most every ~1 MB (plus the final byte).
                            if (received != total && received - *lastPosted < (1 << 20)) return;
                            *lastPosted = received;
                            MainThreadQueue::Post([cbData, received, total]() {
                                if (cbData->done.load()) return;
                                JSContext* ctx = cbData->ctx;
                                if (!ctx || JS_IsUndefined(cbData->onProgress)) return;
                                ::JSValue args[2] = {
                                    JS_NewInt64(ctx, received), JS_NewInt64(ctx, total) };
                                ::JSValue r = SafeJSCall(ctx, cbData->onProgress,
                                                         JS_UNDEFINED, 2, args, "http onProgress");
                                JS_FreeValue(ctx, r);
                                JS_FreeValue(ctx, args[0]);
                                JS_FreeValue(ctx, args[1]);
                            });
                        };
                    }
                    DownloadIsCancelledFn cancelPred =
                        [cancelFlag]() { return cancelFlag->load(); };
                    return PerformDownload(dreq, prog, cancelPred, registry.get());
                },
                // Main thread: deliver the result, then clean up.
                [cbData, state, dlId, hold](DownloadResult res) {
                    // Released on every way out, after onComplete.
                    struct ReleaseAtEnd {
                        const std::shared_ptr<longjob::Hold>& hold;
                        ~ReleaseAtEnd() { hold->Release(); longjob::Tick(); }
                    } releaseAtEnd{hold};
                    cbData->done.store(true);
                    // Null once ~HTTPBindingState released it: `state` is gone.
                    JSContext* ctx = cbData->ctx;
                    if (!ctx) return;
                    {
                        ::JSValue obj = JS_NewObject(ctx);
                        JS_SetPropertyStr(ctx, obj, "ok", JS_NewBool(ctx, res.ok));
                        JS_SetPropertyStr(ctx, obj, "status", JS_NewInt32(ctx, res.statusCode));
                        JS_SetPropertyStr(ctx, obj, "bytesWritten",
                                          JS_NewInt64(ctx, res.bytesWritten));
                        if (!res.sha256.empty()) {
                            JS_SetPropertyStr(ctx, obj, "sha256",
                                              JS_NewString(ctx, res.sha256.c_str()));
                        }
                        if (!res.error.empty()) {
                            JS_SetPropertyStr(ctx, obj, "error",
                                              JS_NewString(ctx, res.error.c_str()));
                        }
                        if (!JS_IsUndefined(cbData->onComplete)) {
                            ::JSValue r = SafeJSCall(ctx, cbData->onComplete,
                                                     JS_UNDEFINED, 1, &obj, "http onComplete");
                            JS_FreeValue(ctx, r);
                        }
                        JS_FreeValue(ctx, obj);
                    }
                    if (state) {
                        std::lock_guard<std::mutex> lock(state->mutex);
                        state->downloadCancels.erase(dlId);
                        auto& v = state->activeDownloads;
                        v.erase(std::remove(v.begin(), v.end(), cbData), v.end());
                    }
                },
                nullptr,
                "http-download"
            );

            // Return a cancel handle. cancel() flips the per-download flag the
            // worker polls (mirrors updater.onStateChanged's unsubscribe shape).
            ::JSValue handleObj = JS_NewObject(c);
            JS_SetPropertyStr(c, handleObj, "_dlId",
                              JS_NewInt64(c, static_cast<int64_t>(dlId)));
            JS_SetPropertyStr(c, handleObj, "cancel",
                NewGuardedCFunction(c,
                    [](JSContext* ctx, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
                        ::JSValue idVal = JS_GetPropertyStr(ctx, thisVal, "_dlId");
                        int64_t id = 0;
                        JS_ToInt64(ctx, &id, idVal);
                        JS_FreeValue(ctx, idVal);
                        if (id <= 0) return JS_UNDEFINED;
                        auto* s = GetHTTPState(ctx);
                        if (s) {
                            std::lock_guard<std::mutex> lock(s->mutex);
                            auto it = s->downloadCancels.find(static_cast<uint64_t>(id));
                            if (it != s->downloadCancels.end()) it->second->store(true);
                        }
                        return JS_UNDEFINED;
                    }, "cancel", 0));
            return JSValue(c, handleObj);
        }));

    magerieNS.SetProperty("http", std::move(http));
}

void HTTPBindings::CancelAll(JSRuntime* runtime) {
    if (HTTPBindingState* state = runtime ? runtime->FindState<HTTPBindingState>() : nullptr) {
        state->cancelRegistry->CancelAll();
    }
}

} // namespace magerie
