#include "scripting/bindings/InferenceBindings.h"
#include "scripting/bindings/JSBytes.h"
#include "scripting/bindings/BindingServices.h"
#include "async/TaskQueue.h"
#include "inference/InferenceRuntime.h"
#include "scripting/HeldCallback.h"
#include <memory>
#include <vector>

namespace magerie {

namespace {

uint64_t ReadHandle(JSContext* c, ::JSValue v) {
    int64_t id = 0;
    JS_ToInt64(c, &id, v);
    return id > 0 ? (uint64_t)id : 0;
}

// Parse a JS [{name, shape:number[], data:Float32Array}] into MLTensors,
// copying the data out (worker threads must not touch JS objects).
bool ParseInputs(JSContext* c, ::JSValue arr, std::vector<MLTensor>& out, std::string& err) {
    if (!JS_IsArray(arr)) { err = "inputs must be an array"; return false; }
    ::JSValue lenV = JS_GetPropertyStr(c, arr, "length");
    uint32_t len = 0;
    JS_ToUint32(c, &len, lenV);
    JS_FreeValue(c, lenV);
    for (uint32_t i = 0; i < len; i++) {
        ::JSValue el = JS_GetPropertyUint32(c, arr, i);
        MLTensor t;

        ::JSValue nameV = JS_GetPropertyStr(c, el, "name");
        const char* name = JS_ToCString(c, nameV);
        if (name) { t.name = name; JS_FreeCString(c, name); }
        JS_FreeValue(c, nameV);

        ::JSValue shapeV = JS_GetPropertyStr(c, el, "shape");
        ::JSValue sLenV = JS_GetPropertyStr(c, shapeV, "length");
        uint32_t sLen = 0;
        JS_ToUint32(c, &sLen, sLenV);
        JS_FreeValue(c, sLenV);
        for (uint32_t s = 0; s < sLen; s++) {
            ::JSValue dv = JS_GetPropertyUint32(c, shapeV, s);
            int64_t d = 0;
            JS_ToInt64(c, &d, dv);
            JS_FreeValue(c, dv);
            t.shape.push_back(d);
        }
        JS_FreeValue(c, shapeV);

        ::JSValue dataV = JS_GetPropertyStr(c, el, "data");
        const JSBytes buf = ReadJSBytes(c, dataV);
        if (buf.data && buf.typedArrayType >= 0) {
            const float* fp = reinterpret_cast<const float*>(buf.data);
            t.data.assign(fp, fp + buf.size / sizeof(float));
        }
        JS_FreeValue(c, dataV);
        JS_FreeValue(c, el);

        out.push_back(std::move(t));
    }
    return true;
}

::JSValue ShapeToJS(JSContext* ctx, const std::vector<int64_t>& shape) {
    ::JSValue arr = JS_NewArray(ctx);
    for (uint32_t i = 0; i < shape.size(); i++) {
        JS_SetPropertyUint32(ctx, arr, i, JS_NewInt64(ctx, shape[i]));
    }
    return arr;
}

::JSValue TensorsToJS(JSContext* ctx, const std::vector<MLTensor>& tensors, bool withData) {
    ::JSValue arr = JS_NewArray(ctx);
    for (uint32_t i = 0; i < tensors.size(); i++) {
        const MLTensor& t = tensors[i];
        ::JSValue o = JS_NewObject(ctx);
        JS_SetPropertyStr(ctx, o, "name", JS_NewString(ctx, t.name.c_str()));
        JS_SetPropertyStr(ctx, o, "shape", ShapeToJS(ctx, t.shape));
        if (withData) {
            ::JSValue ab = JS_NewArrayBufferCopy(ctx,
                (const uint8_t*)t.data.data(), t.data.size() * sizeof(float));
            JS_SetPropertyStr(ctx, o, "data", ab);
        }
        JS_SetPropertyUint32(ctx, arr, i, o);
    }
    return arr;
}

// Calls a one-shot callback with arg (consumed) and releases it.
void InvokeCallback(HeldCallback& held, ::JSValue arg) {
    JSContext* ctx = held.Context();
    if (!ctx) return;
    ::JSValue r = held.Call(1, &arg);
    JS_FreeValue(ctx, r);
    JS_FreeValue(ctx, arg);
    held.Release();
}

} // namespace

void InferenceBindings::Register(JSRuntime& runtime, JSValue& magerieNS) {
    auto inference = runtime.NewObject();

    inference.SetProperty("isAvailable", runtime.NewFunction("isAvailable",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            return JSValue(c, JS_NewBool(c, GetInference().Available()));
        }));

    inference.SetProperty("loadModel", runtime.NewFunction("loadModel",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 2 || !JS_IsString(argv[0]) || !JS_IsFunction(c, argv[1])) {
                return JSValue(c, JS_UNDEFINED);
            }
            const char* pathStr = JS_ToCString(c, argv[0]);
            std::string path = pathStr ? pathStr : "";
            if (pathStr) JS_FreeCString(c, pathStr);

            auto cb = HoldJSCallback(c, JS_DupValue(c, argv[1]), "inference.loadModel callback");

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->tasks) { cb->Release(); return JSValue(c, JS_UNDEFINED); }

            struct LoadResult { uint64_t id; std::string error; };
            svc->tasks->Submit<LoadResult>(
                [path]() -> LoadResult {
                    std::string err;
                    uint64_t id = GetInference().LoadModel(path, err);
                    return { id, err };
                },
                [cb](LoadResult res) {
                    JSContext* ctx = cb->Context();
                    if (!ctx) return;   // the runtime went in a reload (#828)
                    ::JSValue o = JS_NewObject(ctx);
                    JS_SetPropertyStr(ctx, o, "ok", JS_NewBool(ctx, res.id != 0));
                    if (res.id != 0) JS_SetPropertyStr(ctx, o, "id", JS_NewInt64(ctx, (int64_t)res.id));
                    if (!res.error.empty()) JS_SetPropertyStr(ctx, o, "error", JS_NewString(ctx, res.error.c_str()));
                    InvokeCallback(*cb, o);
                },
                nullptr, "inference-load");
            return JSValue(c, JS_UNDEFINED);
        }));

    inference.SetProperty("describe", runtime.NewFunction("describe",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            ::JSValue o = JS_NewObject(c);
            if (argc < 1) { JS_SetPropertyStr(c, o, "ok", JS_NewBool(c, false)); return JSValue(c, o); }
            MLModelInfo info = GetInference().Describe(ReadHandle(c, argv[0]));
            JS_SetPropertyStr(c, o, "ok", JS_NewBool(c, info.ok));
            if (!info.error.empty()) JS_SetPropertyStr(c, o, "error", JS_NewString(c, info.error.c_str()));
            JS_SetPropertyStr(c, o, "inputs", TensorsToJS(c, info.inputs, false));
            JS_SetPropertyStr(c, o, "outputs", TensorsToJS(c, info.outputs, false));
            return JSValue(c, o);
        }));

    inference.SetProperty("predict", runtime.NewFunction("predict",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 3 || !JS_IsFunction(c, argv[2])) return JSValue(c, JS_UNDEFINED);
            uint64_t handle = ReadHandle(c, argv[0]);

            std::vector<MLTensor> inputs;
            std::string parseErr;
            bool parsed = ParseInputs(c, argv[1], inputs, parseErr);

            auto cb = HoldJSCallback(c, JS_DupValue(c, argv[2]), "inference.predict callback");

            if (!parsed) {
                ::JSValue o = JS_NewObject(c);
                JS_SetPropertyStr(c, o, "ok", JS_NewBool(c, false));
                JS_SetPropertyStr(c, o, "error", JS_NewString(c, parseErr.c_str()));
                InvokeCallback(*cb, o);
                return JSValue(c, JS_UNDEFINED);
            }

            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->tasks) { cb->Release(); return JSValue(c, JS_UNDEFINED); }

            svc->tasks->Submit<MLPredictResult>(
                [handle, inputs]() -> MLPredictResult {
                    return GetInference().Predict(handle, inputs);
                },
                [cb](MLPredictResult res) {
                    JSContext* ctx = cb->Context();
                    if (!ctx) return;   // the runtime went in a reload (#828)
                    ::JSValue o = JS_NewObject(ctx);
                    JS_SetPropertyStr(ctx, o, "ok", JS_NewBool(ctx, res.ok));
                    if (!res.error.empty()) JS_SetPropertyStr(ctx, o, "error", JS_NewString(ctx, res.error.c_str()));
                    if (res.ok) JS_SetPropertyStr(ctx, o, "outputs", TensorsToJS(ctx, res.outputs, true));
                    InvokeCallback(*cb, o);
                },
                nullptr, "inference-predict");
            return JSValue(c, JS_UNDEFINED);
        }));

    inference.SetProperty("unloadModel", runtime.NewFunction("unloadModel",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc >= 1) GetInference().Unload(ReadHandle(c, argv[0]));
            return JSValue(c, JS_UNDEFINED);
        }));

    magerieNS.SetProperty("inference", std::move(inference));
}

} // namespace magerie
