#include "scripting/bindings/SkinBindings.h"
#include "scripting/bindings/JSBytes.h"
#include "scripting/JSCallSafe.h"
#include "mesh/bind/SkinBind.h"

#include <cmath>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

namespace magerie {

namespace {

namespace sb = mesh::bind;

thread_local std::string tLastError;

// A typed array of `type` copied out of obj[key]; false (and lastError) when
// it is missing or of another type. `optional` lets a missing key pass.
template <typename T>
bool ReadArray(JSContext* c, ::JSValueConst obj, const char* key, int type, std::vector<T>& out, bool optional = false) {
    ::JSValue v = JS_GetPropertyStr(c, obj, key);
    if (JS_IsUndefined(v) || JS_IsNull(v)) {
        JS_FreeValue(c, v);
        if (!optional) tLastError = std::string(key) + " is missing";
        return optional;
    }
    const JSBytes b = ReadJSBytes(c, v);
    JS_FreeValue(c, v);
    if (!b.ok || b.typedArrayType != type) {
        tLastError = std::string(key) + " must be a typed array of the documented kind";
        return false;
    }
    out.resize(b.size / sizeof(T));
    if (b.size) std::memcpy(out.data(), b.data, out.size() * sizeof(T));
    return true;
}

bool ReadNumber(JSContext* c, ::JSValueConst obj, const char* key, double& out) {
    if (!JS_IsObject(obj)) return false;
    ::JSValue v = JS_GetPropertyStr(c, obj, key);
    bool ok = false;
    if (JS_IsNumber(v)) ok = JS_ToFloat64(c, &out, v) == 0 && std::isfinite(out);
    JS_FreeValue(c, v);
    return ok;
}

std::string ReadString(JSContext* c, ::JSValueConst obj, const char* key) {
    if (!JS_IsObject(obj)) return {};
    ::JSValue v = JS_GetPropertyStr(c, obj, key);
    std::string s;
    if (JS_IsString(v)) {
        const char* p = JS_ToCString(c, v);
        if (p) s = p;
        JS_FreeCString(c, p);
    }
    JS_FreeValue(c, v);
    return s;
}

bool ReadMesh(JSContext* c, ::JSValueConst v, sb::Mesh& m) {
    if (!JS_IsObject(v)) return tLastError = "a mesh is { positions: Float32Array, triangles: Uint32Array }", false;
    return ReadArray(c, v, "positions", JS_TYPED_ARRAY_FLOAT32, m.positions)
           && ReadArray(c, v, "triangles", JS_TYPED_ARRAY_UINT32, m.triangles);
}

bool ReadSkeleton(JSContext* c, ::JSValueConst v, sb::Skeleton& s) {
    if (!JS_IsObject(v)) return tLastError = "a skeleton is { at: Float32Array, parents: Int32Array }", false;
    return ReadArray(c, v, "at", JS_TYPED_ARRAY_FLOAT32, s.at) && ReadArray(c, v, "parents", JS_TYPED_ARRAY_INT32, s.parent);
}

bool ReadWeights(JSContext* c, ::JSValueConst v, sb::Weights& w) {
    if (!JS_IsObject(v)) return tLastError = "weights are { joints: Uint16Array, weights: Float32Array }", false;
    if (!ReadArray(c, v, "joints", JS_TYPED_ARRAY_UINT16, w.joint) || !ReadArray(c, v, "weights", JS_TYPED_ARRAY_FLOAT32, w.weight)) {
        return false;
    }
    if (w.joint.size() != w.weight.size() || w.weight.size() % 4) return tLastError = "weights need 4 joints and 4 weights a vertex", false;
    return true;
}

template <typename T>
::JSValue Typed(JSContext* c, const std::vector<T>& data, JSTypedArrayEnum type) {
    ::JSValue buffer = JS_NewArrayBufferCopy(c, reinterpret_cast<const uint8_t*>(data.data()), data.size() * sizeof(T));
    ::JSValue args[3] = {buffer, JS_UNDEFINED, JS_UNDEFINED};
    ::JSValue made = JS_NewTypedArray(c, 3, args, type);
    JS_FreeValue(c, buffer);
    return made;
}

template <typename T>
::JSValue List(JSContext* c, const std::vector<T>& xs) {
    ::JSValue a = JS_NewArray(c);
    for (uint32_t i = 0; i < xs.size(); ++i) JS_SetPropertyUint32(c, a, i, JS_NewFloat64(c, static_cast<double>(xs[i])));
    return a;
}

::JSValue Strings(JSContext* c, const std::vector<std::string>& xs) {
    ::JSValue a = JS_NewArray(c);
    for (uint32_t i = 0; i < xs.size(); ++i) JS_SetPropertyUint32(c, a, i, JS_NewStringLen(c, xs[i].data(), xs[i].size()));
    return a;
}

void SetNum(JSContext* c, ::JSValue obj, const char* key, double v) { JS_SetPropertyStr(c, obj, key, JS_NewFloat64(c, v)); }

::JSValue WeightsObject(JSContext* c, const sb::Weights& w) {
    ::JSValue obj = JS_NewObject(c);
    JS_SetPropertyStr(c, obj, "joints", Typed(c, w.joint, JS_TYPED_ARRAY_UINT16));
    JS_SetPropertyStr(c, obj, "weights", Typed(c, w.weight, JS_TYPED_ARRAY_FLOAT32));
    return obj;
}

::JSValue ReportObject(JSContext* c, const sb::Report& r) {
    ::JSValue o = JS_NewObject(c);
    SetNum(c, o, "vertices", r.vertices);
    SetNum(c, o, "triangles", r.triangles);
    SetNum(c, o, "joints", r.joints);
    JS_SetPropertyStr(c, o, "unweighted", List(c, r.unweighted));
    ::JSValue shells = JS_NewArray(c);
    for (uint32_t i = 0; i < r.shells.size(); ++i) {
        const sb::ShellNote& s = r.shells[i];
        ::JSValue n = JS_NewObject(c);
        SetNum(c, n, "shell", s.shell);
        SetNum(c, n, "vertices", s.vertices);
        SetNum(c, n, "firstVertex", s.firstVertex);
        JS_SetPropertyStr(c, n, "method", JS_NewStringLen(c, s.method.data(), s.method.size()));
        JS_SetPropertyStr(c, n, "reason", JS_NewStringLen(c, s.reason.data(), s.reason.size()));
        JS_SetPropertyUint32(c, shells, i, n);
    }
    JS_SetPropertyStr(c, o, "shells", shells);
    JS_SetPropertyStr(c, o, "fellBack", List(c, r.fellBack));
    JS_SetPropertyStr(c, o, "jointsWithNoVertices", List(c, r.jointsWithNoVertices));
    JS_SetPropertyStr(c, o, "jointsOutside", List(c, r.jointsOutside));
    JS_SetPropertyStr(c, o, "noVisibleBone", List(c, r.noVisibleBone));
    SetNum(c, o, "degenerateTriangles", r.degenerateTriangles);
    SetNum(c, o, "inwardShells", r.inwardShells);
    JS_SetPropertyStr(c, o, "grid", List(c, std::vector<uint32_t>{r.grid[0], r.grid[1], r.grid[2]}));
    SetNum(c, o, "voxelSize", r.voxelSize);
    SetNum(c, o, "resolution", r.resolution);
    SetNum(c, o, "wantedResolution", r.wantedResolution);
    SetNum(c, o, "thinnestGap", r.thinnestGap);
    SetNum(c, o, "closeVertices", r.closeVertices);
    SetNum(c, o, "predictedMs", r.predictedMs);
    SetNum(c, o, "solidVoxels", r.solidVoxels);
    SetNum(c, o, "milliseconds", r.milliseconds);
    SetNum(c, o, "voxelMs", r.voxelMs);
    SetNum(c, o, "distanceMs", r.distanceMs);
    SetNum(c, o, "weightMs", r.weightMs);
    SetNum(c, o, "solveMs", r.solveMs);
    SetNum(c, o, "pickMs", r.pickMs);
    JS_SetPropertyStr(c, o, "cancelled", JS_NewBool(c, r.cancelled));
    JS_SetPropertyStr(c, o, "notices", Strings(c, r.notices));
    return o;
}

JSValue Null(JSContext* c) { return JSValue(c, JS_NULL); }

// The options bind and pickResolution share: "auto" or a number for the
// resolution, budgetMs, a joints mask.
bool ReadResolution(JSContext* c, ::JSValueConst opt, sb::BindOptions& o) {
    double x = 0;
    if (ReadString(c, opt, "resolution") == "auto") o.resolution = 0;
    else if (ReadNumber(c, opt, "resolution", x)) o.resolution = static_cast<uint32_t>(std::fmax(0, x));
    if (ReadNumber(c, opt, "budgetMs", x)) o.budgetMs = std::fmax(0, x);
    return ReadArray(c, opt, "joints", JS_TYPED_ARRAY_UINT8, o.joints, true);
}

} // namespace

void SkinBindings::Register(JSRuntime& runtime, JSValue& magerieNS) {
    JSValue ns = runtime.NewObject();

    // bind(mesh, skeleton, options?): { joints, weights, report } | null.
    ns.SetProperty("bind", runtime.NewFunction("bind",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            tLastError.clear();
            sb::Mesh m;
            sb::Skeleton s;
            if (argc < 2 || !ReadMesh(c, argv[0], m) || !ReadSkeleton(c, argv[1], s)) return Null(c);
            sb::BindOptions o;
            if (argc >= 3 && JS_IsObject(argv[2])) {
                const ::JSValueConst opt = argv[2];
                const std::string method = ReadString(c, opt, "method");
                if (method == "heat") o.method = sb::Method::Heat;
                else if (!method.empty() && method != "geodesic") return tLastError = "method is geodesic or heat", Null(c);
                double x = 0;
                if (!ReadResolution(c, opt, o)) return Null(c);
                if (ReadNumber(c, opt, "falloff", x)) o.falloff = static_cast<float>(x);
                if (ReadNumber(c, opt, "maxInfluences", x)) o.maxInfluences = static_cast<uint32_t>(std::fmax(1, x));
                if (ReadNumber(c, opt, "minWeight", x)) o.minWeight = static_cast<float>(x);
                if (!ReadArray(c, opt, "vertices", JS_TYPED_ARRAY_UINT8, o.vertices, true)) return Null(c);
                ::JSValue prev = JS_GetPropertyStr(c, opt, "previous");
                const bool hasPrev = JS_IsObject(prev);
                const bool ok = !hasPrev || ReadWeights(c, prev, o.previous);
                JS_FreeValue(c, prev);
                if (!ok) return Null(c);
            }
            // onProgress(fraction, phase): false cancels; a throw cancels too.
            ::JSValue hook = argc >= 3 && JS_IsObject(argv[2]) ? JS_GetPropertyStr(c, argv[2], "onProgress") : JS_UNDEFINED;
            std::string threw;
            if (JS_IsFunction(c, hook)) {
                o.progress = [c, hook, &threw](float fraction, const char* phase) {
                    ::JSValue args[2] = {JS_NewFloat64(c, fraction), JS_NewString(c, phase)};
                    JSCallFailure failure;
                    ::JSValue got = SafeJSCall(c, hook, JS_UNDEFINED, 2, args, "skin.bind onProgress", &failure);
                    JS_FreeValue(c, args[0]);
                    JS_FreeValue(c, args[1]);
                    const bool exception = JS_IsException(got);
                    const bool stop = exception || (JS_IsBool(got) && !JS_ToBool(c, got));
                    if (exception) threw = failure.message;
                    JS_FreeValue(c, got);
                    return !stop;
                };
            }
            sb::BindResult r = sb::Bind(m, s, o);
            JS_FreeValue(c, hook);
            if (!threw.empty()) return tLastError = "cancelled: onProgress threw " + threw, Null(c);
            if (!r.ok) return tLastError = r.error, Null(c);
            ::JSValue obj = WeightsObject(c, r.weights);
            JS_SetPropertyStr(c, obj, "report", ReportObject(c, r.report));
            return JSValue(c, obj);
        }));

    // pickResolution(mesh, skeleton, { resolution?, budgetMs?, joints? }?):
    // { resolution, wanted, voxelSize, thinnestGap, closeVertices, predictedMs, budgetLimited } | null.
    ns.SetProperty("pickResolution", runtime.NewFunction("pickResolution",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            tLastError.clear();
            sb::Mesh m;
            sb::Skeleton s;
            if (argc < 2 || !ReadMesh(c, argv[0], m) || !ReadSkeleton(c, argv[1], s)) return Null(c);
            sb::BindOptions o;
            o.resolution = 0;
            if (argc >= 3 && JS_IsObject(argv[2]) && !ReadResolution(c, argv[2], o)) return Null(c);
            const sb::ResolutionPick p = sb::PickResolution(m, s, o);
            if (!p.ok) return tLastError = p.error, Null(c);
            ::JSValue obj = JS_NewObject(c);
            SetNum(c, obj, "resolution", p.resolution);
            SetNum(c, obj, "wanted", p.wanted);
            SetNum(c, obj, "voxelSize", p.voxelSize);
            SetNum(c, obj, "thinnestGap", p.thinnestGap);
            SetNum(c, obj, "closeVertices", p.closeVertices);
            SetNum(c, obj, "predictedMs", p.predictedMs);
            JS_SetPropertyStr(c, obj, "budgetLimited", JS_NewBool(c, p.budgetLimited));
            return JSValue(c, obj);
        }));

    // shells(mesh): { shellOf: Uint32Array, count } | null.
    ns.SetProperty("shells", runtime.NewFunction("shells",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            tLastError.clear();
            sb::Mesh m;
            if (argc < 1 || !ReadMesh(c, argv[0], m)) return Null(c);
            uint32_t count = 0;
            const std::vector<uint32_t> shellOf = sb::Shells(m, &count);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "shellOf", Typed(c, shellOf, JS_TYPED_ARRAY_UINT32));
            SetNum(c, obj, "count", count);
            return JSValue(c, obj);
        }));

    // rigid(mesh, skeleton, weights, vertices, joint?): { joints, weights, joint, vertices } | null.
    ns.SetProperty("rigid", runtime.NewFunction("rigid",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            tLastError.clear();
            sb::Mesh m;
            sb::Skeleton s;
            sb::Weights w;
            if (argc < 4 || !ReadMesh(c, argv[0], m) || !ReadSkeleton(c, argv[1], s)) return Null(c);
            if (!JS_IsNull(argv[2]) && !JS_IsUndefined(argv[2]) && !ReadWeights(c, argv[2], w)) return Null(c);
            ::JSValue holder = JS_NewObject(c);
            JS_SetPropertyStr(c, holder, "vertices", JS_DupValue(c, argv[3]));
            std::vector<uint8_t> vertices;
            const bool ok = ReadArray(c, holder, "vertices", JS_TYPED_ARRAY_UINT8, vertices);
            JS_FreeValue(c, holder);
            if (!ok) return Null(c);
            int32_t joint = -1;
            if (argc >= 5 && JS_IsNumber(argv[4])) JS_ToInt32(c, &joint, argv[4]);
            const sb::RigidResult r = sb::BindRigid(m, s, vertices, joint, w);
            if (!r.ok) return tLastError = r.error, Null(c);
            ::JSValue obj = WeightsObject(c, w);
            SetNum(c, obj, "joint", r.joint);
            SetNum(c, obj, "vertices", r.vertices);
            return JSValue(c, obj);
        }));

    // smooth(mesh, weights, { vertices?, iterations?, strength?, maxInfluences? }?): { joints, weights } | null.
    ns.SetProperty("smooth", runtime.NewFunction("smooth",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            tLastError.clear();
            sb::Mesh m;
            sb::Weights w;
            if (argc < 2 || !ReadMesh(c, argv[0], m) || !ReadWeights(c, argv[1], w)) return Null(c);
            std::vector<uint8_t> vertices;
            double iterations = 1, strength = 0.5, maxInf = 4;
            if (argc >= 3 && JS_IsObject(argv[2])) {
                if (!ReadArray(c, argv[2], "vertices", JS_TYPED_ARRAY_UINT8, vertices, true)) return Null(c);
                ReadNumber(c, argv[2], "iterations", iterations);
                ReadNumber(c, argv[2], "strength", strength);
                ReadNumber(c, argv[2], "maxInfluences", maxInf);
            }
            std::string error;
            if (!sb::Smooth(m, w, vertices, static_cast<uint32_t>(std::fmax(0, iterations)), static_cast<float>(strength),
                            static_cast<uint32_t>(std::fmax(1, maxInf)), error)) {
                return tLastError = error, Null(c);
            }
            return JSValue(c, WeightsObject(c, w));
        }));

    // prune(weights, maxInfluences, minWeight?): { joints, weights, changed } | null.
    ns.SetProperty("prune", runtime.NewFunction("prune",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            tLastError.clear();
            sb::Weights w;
            if (argc < 2 || !ReadWeights(c, argv[0], w)) return Null(c);
            double maxInf = 4, minWeight = 0;
            JS_ToFloat64(c, &maxInf, argv[1]);
            if (argc >= 3 && JS_IsNumber(argv[2])) JS_ToFloat64(c, &minWeight, argv[2]);
            const uint32_t changed = sb::Prune(w, static_cast<uint32_t>(std::fmax(1, maxInf)), static_cast<float>(minWeight));
            ::JSValue obj = WeightsObject(c, w);
            SetNum(c, obj, "changed", changed);
            return JSValue(c, obj);
        }));

    // mirror(mesh, skeleton, weights, { from?: "+x" | "-x", tolerance?, pairs?, names?, side? }?):
    // { joints, weights, written, twins, offSurface, jointMap, unpairedJoints, pairedByName, farPairs, notices } | null.
    ns.SetProperty("mirror", runtime.NewFunction("mirror",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            tLastError.clear();
            sb::Mesh m;
            sb::Skeleton s;
            sb::Weights w;
            if (argc < 3 || !ReadMesh(c, argv[0], m) || !ReadSkeleton(c, argv[1], s) || !ReadWeights(c, argv[2], w)) return Null(c);
            bool fromPositive = true;
            double tolerance = 1e-4;
            if (argc >= 4 && JS_IsObject(argv[3])) {
                const std::string from = ReadString(c, argv[3], "from");
                if (from == "-x") fromPositive = false;
                else if (!from.empty() && from != "+x") return tLastError = "from is +x or -x", Null(c);
                ReadNumber(c, argv[3], "tolerance", tolerance);
            }
            sb::MirrorPairing pairing;
            ::JSValue sideFn = JS_UNDEFINED;
            std::string threw;
            if (argc >= 4 && JS_IsObject(argv[3])) {
                const ::JSValueConst opt = argv[3];
                if (!ReadArray(c, opt, "pairs", JS_TYPED_ARRAY_INT32, pairing.pairs, true)) return Null(c);
                ::JSValue names = JS_GetPropertyStr(c, opt, "names");
                if (JS_IsArray(names)) {
                    int64_t n = 0;
                    JS_GetLength(c, names, &n);
                    for (int64_t i = 0; i < n; ++i) {
                        ::JSValue e = JS_GetPropertyUint32(c, names, static_cast<uint32_t>(i));
                        const char* p = JS_IsString(e) ? JS_ToCString(c, e) : nullptr;
                        pairing.names.emplace_back(p ? p : "");
                        if (p) JS_FreeCString(c, p);
                        JS_FreeValue(c, e);
                    }
                }
                JS_FreeValue(c, names);
                // side(name): { side: -1 | 0 | 1, rest: string }.
                sideFn = JS_GetPropertyStr(c, opt, "side");
                if (JS_IsFunction(c, sideFn)) {
                    pairing.side = [c, sideFn, &threw](const std::string& name) -> std::pair<int, std::string> {
                        ::JSValue arg = JS_NewStringLen(c, name.data(), name.size());
                        JSCallFailure failure;
                        ::JSValue got = SafeJSCall(c, sideFn, JS_UNDEFINED, 1, &arg, "skin.mirror side", &failure);
                        JS_FreeValue(c, arg);
                        std::pair<int, std::string> out{0, "\x01" + name};  // unmatched: its own rest
                        if (JS_IsException(got)) {
                            if (threw.empty()) threw = failure.message;
                        } else if (JS_IsObject(got)) {
                            double sd = 0;
                            ReadNumber(c, got, "side", sd);
                            out = {sd > 0 ? 1 : sd < 0 ? -1 : 0, ReadString(c, got, "rest")};
                        }
                        JS_FreeValue(c, got);
                        return out;
                    };
                }
            }
            const sb::MirrorResult r = sb::MirrorX(m, s, w, fromPositive, static_cast<float>(tolerance), pairing);
            JS_FreeValue(c, sideFn);
            if (!threw.empty()) return tLastError = "side threw " + threw, Null(c);
            if (!r.ok) return tLastError = r.error, Null(c);
            ::JSValue obj = WeightsObject(c, w);
            SetNum(c, obj, "written", r.written);
            SetNum(c, obj, "twins", r.twins);
            SetNum(c, obj, "offSurface", r.offSurface);
            JS_SetPropertyStr(c, obj, "jointMap", List(c, r.jointMap));
            JS_SetPropertyStr(c, obj, "unpairedJoints", List(c, r.unpairedJoints));
            SetNum(c, obj, "pairedByName", r.pairedByName);
            JS_SetPropertyStr(c, obj, "farPairs", List(c, r.farPairs));
            JS_SetPropertyStr(c, obj, "notices", Strings(c, r.notices));
            return JSValue(c, obj);
        }));

    // transfer(source, sourceWeights, target, { distance?, angle?, maxInfluences? }?):
    // { joints, weights, matched, inpainted, fellBack, milliseconds, notices } | null.
    ns.SetProperty("transfer", runtime.NewFunction("transfer",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            tLastError.clear();
            sb::Mesh src, dst;
            sb::Weights sw;
            if (argc < 3 || !ReadMesh(c, argv[0], src) || !ReadWeights(c, argv[1], sw) || !ReadMesh(c, argv[2], dst)) return Null(c);
            sb::TransferOptions o;
            if (argc >= 4 && JS_IsObject(argv[3])) {
                double x = 0;
                if (ReadNumber(c, argv[3], "distance", x)) o.distance = static_cast<float>(x);
                if (ReadNumber(c, argv[3], "angle", x)) o.angle = static_cast<float>(x);
                if (ReadNumber(c, argv[3], "maxInfluences", x)) o.maxInfluences = static_cast<uint32_t>(std::fmax(1, x));
            }
            const sb::TransferResult r = sb::Transfer(src, sw, dst, o);
            if (!r.ok) return tLastError = r.error, Null(c);
            ::JSValue obj = WeightsObject(c, r.weights);
            SetNum(c, obj, "matched", r.matched);
            SetNum(c, obj, "inpainted", r.inpainted);
            JS_SetPropertyStr(c, obj, "fellBack", List(c, r.fellBack));
            SetNum(c, obj, "milliseconds", r.milliseconds);
            JS_SetPropertyStr(c, obj, "notices", Strings(c, r.notices));
            return JSValue(c, obj);
        }));

    // lastError(): why the last failed call failed ("" if none did).
    ns.SetProperty("lastError", runtime.NewFunction("lastError",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            return JSValue(c, JS_NewStringLen(c, tLastError.data(), tLastError.size()));
        }));

    magerieNS.SetProperty("skin", std::move(ns));
}

} // namespace magerie
