#include "scripting/bindings/MeshBindings.h"
#include "scripting/bindings/MeshPoseBindings.h"
#include "scripting/bindings/MeshModifyBindings.h"
#include "scripting/bindings/MeshGltfBindings.h"
#include "scripting/bindings/BindingServices.h"
#include "scripting/bindings/JSBytes.h"
#include "scripting/bindings/RuntimeLedger.h"
#include "json/Json.h"
#include "mesh/MeshBake.h"
#include "mesh/MeshCheck.h"
#include "mesh/MeshDraw.h"
#include "mesh/MeshFormat.h"
#include "mesh/MeshRegistry.h"
#include "mesh/MeshRig.h"
#include "mesh/anim/Animate.h"
#include "mesh/anim/Keys.h"
#include "mesh/anim/LivePose.h"
#include "mesh/anim/Pose.h"
#include "mesh/controls/Controls.h"
#include "mesh/anim/Solve.h"
#include "mesh/MeshParts.h"
#include "mesh/MeshSlots.h"
#include "mesh/MeshSockets.h"
#include "mesh/MeshSymmetry.h"
#include "mesh/MeshUVView.h"
#include "mesh/checkbody/CheckBody.h"
#include "mesh/retarget/Conform.h"
#include "mesh/retarget/ClipRetarget.h"
#include "mesh/retarget/ProposeMap.h"
#include "renderer/IRenderer.h"
#include "renderer/TextureRegistry.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <string>

namespace magerie {

namespace {

using mesh::MeshEngine;
using mesh::MeshRegistry;

thread_local std::string tLastError;
// What the last load that succeeded set aside (a clip it could not read), or "".
thread_local std::string tLastNotice;

MeshRegistry* Meshes(JSContext* c) {
    const BindingServices* svc = JSRuntime::Services(c);
    return svc ? svc->meshes : nullptr;
}

} // namespace

void meshbind::SetLastError(const std::string& why) { tLastError = why; }

bool meshbind::ToCoreJson(JSContext* c, ::JSValueConst v, json::Value& out) {
    if (JS_IsUndefined(v) || JS_IsNull(v)) {
        out = json::Value::MakeNull();
        return true;
    }
    ::JSValue text = JS_JSONStringify(c, v, JS_UNDEFINED, JS_UNDEFINED);
    if (JS_IsException(text)) {
        ::JSValue ex = JS_GetException(c);
        JS_FreeValue(c, ex);
        return false;
    }
    const std::string s = StringArg(c, text);
    JS_FreeValue(c, text);
    return json::Parse(s, out);
}

std::string meshbind::StringArg(JSContext* c, ::JSValueConst v) {
    const char* s = JS_ToCString(c, v);
    if (!s) return {};
    std::string out(s);
    JS_FreeCString(c, s);
    return out;
}

mesh::MeshEngine* meshbind::EngineArg(JSContext* c, int argc, ::JSValue* argv) {
    MeshRegistry* meshes = Meshes(c);
    if (!meshes || argc < 1 || !JS_IsString(argv[0])) return nullptr;
    MeshEngine* e = meshes->Get(StringArg(c, argv[0]));
    if (!e) tLastError = "no mesh with that id";
    return e;
}

namespace {

using meshbind::EngineArg;
using meshbind::StringArg;
using meshbind::ToCoreJson;

JSValue Bool(JSContext* c, bool b) { return JSValue(c, b ? JS_TRUE : JS_FALSE); }

JSValue Str(JSContext* c, const std::string& s) { return JSValue(c, JS_NewStringLen(c, s.data(), s.size())); }

// A JSON string as a JS value (null when it is not JSON).
// A vector's numbers as a typed array of its own.
template <typename T>
::JSValue Typed(JSContext* c, const std::vector<T>& data, JSTypedArrayEnum type) {
    ::JSValue buffer = JS_NewArrayBufferCopy(c, reinterpret_cast<const uint8_t*>(data.data()), data.size() * sizeof(T));
    ::JSValue args[3] = {buffer, JS_UNDEFINED, JS_UNDEFINED};
    ::JSValue made = JS_NewTypedArray(c, 3, args, type);
    JS_FreeValue(c, buffer);
    return made;
}

JSValue Parsed(JSContext* c, const std::string& s) {
    ::JSValue v = JS_ParseJSON(c, s.c_str(), s.size(), "<mesh>");
    if (JS_IsException(v)) {
        ::JSValue ex = JS_GetException(c);
        JS_FreeValue(c, ex);
        return JSValue(c, JS_NULL);
    }
    return JSValue(c, v);
}

// Pose Check's options (argv[index], optional) as JSON, and the mesh its
// before.mesh names. False with lastError set for options that are not JSON.
bool PoseOptionsArg(JSContext* c, int argc, ::JSValue* argv, int index, const char* who, json::Value& options, const mesh::MeshData*& before) {
    before = nullptr;
    if (argc <= index || JS_IsUndefined(argv[index]) || JS_IsNull(argv[index])) return true;
    if (!ToCoreJson(c, argv[index], options)) {
        tLastError = std::string(who) + ": the options are not JSON";
        return false;
    }
    const json::Value* given = options.IsObject() ? options.FindObject("before") : nullptr;
    const std::string id = given ? given->StringOr("mesh", "") : "";
    MeshRegistry* meshes = Meshes(c);
    if (const MeshEngine* e = meshes && !id.empty() ? meshes->Get(id) : nullptr) before = &e->Data();
    return true;
}

std::string Num(double v) {
    char buf[32];
    std::snprintf(buf, sizeof buf, "%.9g", v);
    return buf;
}

// ,"key":[[...],...]: a face's values in a corner layer, a row a corner.
void AppendCorners(std::string& s, const char* key, const mesh::MeshData& m, size_t face, const mesh::CornerLayer& layer) {
    const size_t each = static_cast<size_t>(mesh::CornerComponents(layer.kind));
    s += std::string(",\"") + key + "\":[";
    const char* sep = "[";
    for (int32_t li : m.FaceLoops(static_cast<int32_t>(face))) {
        for (size_t c = 0; c < each; ++c) s += (c ? "," : sep) + Num(layer.values[static_cast<size_t>(li) * each + c]);
        s += "]";
        sep = ",[";
    }
    s += "]";
}

void Colour(const json::Value& opts, const char* key, float out[4]) {
    const json::Value* a = opts.FindArray(key);
    if (!a || (a->AsArray().size() != 3 && a->AsArray().size() != 4)) return;
    for (size_t i = 0; i < a->AsArray().size(); ++i) {
        const json::Value& e = a->AsArray()[i];
        if (e.IsNumber() && std::isfinite(e.AsNumber())) out[i] = static_cast<float>(std::fmin(1.0, std::fmax(0.0, e.AsNumber())));
    }
}

void MarkDirty(JSContext* c) {
    if (const BindingServices* svc = JSRuntime::Services(c)) svc->MarkRenderDirty();
}

// `n` numbers from opts[key] into `out`; false (out untouched) when it is not
// an array of `n` numbers.
bool Numbers(const json::Value& opts, const char* key, double* out, size_t n) {
    const json::Value* a = opts.IsObject() ? opts.FindArray(key) : nullptr;
    if (!a || a->AsArray().size() != n) return false;
    for (const json::Value& e : a->AsArray()) if (!e.IsNumber()) return false;
    for (size_t i = 0; i < n; ++i) out[i] = a->AsArray()[i].AsNumber();
    return true;
}

// Numbers as a plain JS array.
::JSValue NumberArray(JSContext* c, const double* v, size_t n) {
    ::JSValue arr = JS_NewArray(c);
    for (size_t i = 0; i < n; ++i) JS_SetPropertyUint32(c, arr, static_cast<uint32_t>(i), JS_NewFloat64(c, v[i]));
    return arr;
}

// A joint index by name in `rig`, from opts[key]; -1 for none.
int32_t JointNamed(const mesh::Rig& rig, const json::Value& opts, const char* key) {
    const std::string name = opts.IsObject() ? opts.StringOr(key, "") : "";
    return name.empty() ? -1 : rig.JointIndex(name);
}

// { min: [x, y, z], max: [x, y, z] } degrees at opts[key], or false.
bool LimitsArg(const json::Value& opts, const char* key, mesh::anim::JointLimits& out) {
    const json::Value* l = opts.IsObject() ? opts.FindObject(key) : nullptr;
    if (!l) return false;
    Numbers(*l, "min", out.min, 3);
    Numbers(*l, "max", out.max, 3);
    return true;
}

} // namespace

bool meshbind::LightArg(JSContext* c, ::JSValueConst v, MeshSceneLight& out, std::string& error) {
    json::Value j;
    if (!ToCoreJson(c, v, j)) {
        error = "a light takes { sunDirection, sunColor, ambient, lightFirst? }";
        return false;
    }
    return MeshSceneLightFromJson(j, out, error);
}

void MeshBindings::Register(JSRuntime& runtime, JSValue& magerieNS) {
    JSValue ns = runtime.NewObject();

    // create(): id ("meshedit_<n>"), an empty mesh. The caller releases it.
    ns.SetProperty("create", runtime.NewFunction("create",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            MeshRegistry* meshes = Meshes(c);
            if (!meshes) return JSValue(c, JS_NULL);
            std::string id = meshes->Create();
            NoteCreated(c, LedgerKind::Mesh, id);
            return Str(c, id);
        }));

    // release(id): boolean
    ns.SetProperty("release", runtime.NewFunction("release",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            MeshRegistry* meshes = Meshes(c);
            if (!meshes || argc < 1 || !JS_IsString(argv[0])) return Bool(c, false);
            const std::string id = StringArg(c, argv[0]);
            NoteReleased(c, LedgerKind::Mesh, id);
            return Bool(c, meshes->Release(id));
        }));

    // bindNode(id, nodeId): boolean. The mesh is that Mesh node's, for native
    // readers that know only the node (Record Mode's board hash).
    ns.SetProperty("bindNode", runtime.NewFunction("bindNode",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            MeshRegistry* meshes = Meshes(c);
            if (!meshes || argc < 2 || !JS_IsString(argv[0]) || !JS_IsString(argv[1])) return Bool(c, false);
            const std::string id = StringArg(c, argv[0]);
            if (!meshes->Get(id)) return Bool(c, false);
            meshes->BindNode(id, StringArg(c, argv[1]));
            return Bool(c, true);
        }));

    // count(): live editable meshes
    ns.SetProperty("count", runtime.NewFunction("count",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            MeshRegistry* meshes = Meshes(c);
            return JSValue(c, JS_NewInt32(c, meshes ? static_cast<int32_t>(meshes->Count()) : 0));
        }));

    // apply(id, op): the op's outcome { op, label, made, edit, ... } | null.
    // `op` is an op record object (src/core/mesh/MeshOps.h).
    ns.SetProperty("apply", runtime.NewFunction("apply",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            MeshEngine* e = EngineArg(c, argc, argv);
            if (!e || argc < 2) return JSValue(c, JS_NULL);
            ::JSValue text = JS_JSONStringify(c, argv[1], JS_UNDEFINED, JS_UNDEFINED);
            if (JS_IsException(text)) {
                ::JSValue ex = JS_GetException(c);
                JS_FreeValue(c, ex);
                tLastError = "the op is not JSON";
                return JSValue(c, JS_NULL);
            }
            const std::string op = StringArg(c, text);
            JS_FreeValue(c, text);
            std::string result, error;
            bool edit = false;
            if (!e->Apply(op, result, edit, error)) {
                tLastError = error;
                return JSValue(c, JS_NULL);
            }
            // A selection an agent or a panel made is a selection step.
            if (!edit) e->CommitSelection();
            MarkDirty(c);
            result.insert(result.size() - 1, std::string(",\"edit\":") + (edit ? "true" : "false"));
            return Parsed(c, result);
        }));

    // undo(id) / redo(id): boolean. Only the mesh-edit ActionLog action calls them.
    ns.SetProperty("undo", runtime.NewFunction("undo",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            MeshEngine* e = EngineArg(c, argc, argv);
            const bool ok = e && e->Undo();
            if (ok) MarkDirty(c);
            return Bool(c, ok);
        }));
    ns.SetProperty("redo", runtime.NewFunction("redo",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            MeshEngine* e = EngineArg(c, argc, argv);
            const bool ok = e && e->Redo();
            if (ok) MarkDirty(c);
            return Bool(c, ok);
        }));

    // undoSelection(id) / redoSelection(id): boolean. The selection step on
    // top of the mesh's history, in the 3D editor; false when an edit is.
    ns.SetProperty("undoSelection", runtime.NewFunction("undoSelection",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            MeshEngine* e = EngineArg(c, argc, argv);
            const bool ok = e && e->UndoSelection();
            if (ok) MarkDirty(c);
            return Bool(c, ok);
        }));
    ns.SetProperty("redoSelection", runtime.NewFunction("redoSelection",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            MeshEngine* e = EngineArg(c, argc, argv);
            const bool ok = e && e->RedoSelection();
            if (ok) MarkDirty(c);
            return Bool(c, ok);
        }));

    // setMode(id, mode, opening?): boolean. The component mode the editor
    // works in; the switch's step comes with the view's carried selection.
    // `opening` takes it as it is, with no step.
    ns.SetProperty("setMode", runtime.NewFunction("setMode",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            MeshEngine* e = EngineArg(c, argc, argv);
            if (!e || argc < 2 || !JS_IsString(argv[1])) return Bool(c, false);
            const std::string mode = StringArg(c, argv[1]);
            if (argc > 2 && JS_ToBool(c, argv[2]) > 0) e->SyncMode(mode);
            else e->SetMode(mode);
            return Bool(c, true);
        }));

    // history(id): { undo, redo, undoLabel, mode, selectionUndo, selectionRedo } | null
    ns.SetProperty("history", runtime.NewFunction("history",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            MeshEngine* e = EngineArg(c, argc, argv);
            if (!e) return JSValue(c, JS_NULL);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "undo", JS_NewInt32(c, static_cast<int32_t>(e->UndoDepth())));
            JS_SetPropertyStr(c, obj, "redo", JS_NewInt32(c, static_cast<int32_t>(e->RedoDepth())));
            const std::string label = e->UndoLabel();
            JS_SetPropertyStr(c, obj, "undoLabel", JS_NewStringLen(c, label.data(), label.size()));
            const std::string& mode = e->Mode();
            JS_SetPropertyStr(c, obj, "mode", JS_NewStringLen(c, mode.data(), mode.size()));
            JS_SetPropertyStr(c, obj, "selectionUndo", JS_NewInt32(c, static_cast<int32_t>(e->SelectionUndoDepth())));
            JS_SetPropertyStr(c, obj, "selectionRedo", JS_NewInt32(c, static_cast<int32_t>(e->SelectionRedoDepth())));
            return JSValue(c, obj);
        }));

    // setHistoryCap(id, steps): boolean
    ns.SetProperty("setHistoryCap", runtime.NewFunction("setHistoryCap",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            MeshEngine* e = EngineArg(c, argc, argv);
            int32_t cap = 0;
            if (!e || argc < 2 || JS_ToInt32(c, &cap, argv[1]) || cap < 1) return Bool(c, false);
            e->SetHistoryCap(static_cast<size_t>(cap));
            return Bool(c, true);
        }));

    // clearHistory(id): boolean
    ns.SetProperty("clearHistory", runtime.NewFunction("clearHistory",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            MeshEngine* e = EngineArg(c, argc, argv);
            if (!e) return Bool(c, false);
            e->ClearHistory();
            return Bool(c, true);
        }));

    // load(id, bytes): boolean. Replaces the mesh from .mmesh bytes, no history.
    ns.SetProperty("load", runtime.NewFunction("load",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            MeshEngine* e = EngineArg(c, argc, argv);
            if (!e || argc < 2) return Bool(c, false);
            const JSBytes bytes = ReadJSBytes(c, argv[1]);
            if (!bytes.data) {
                tLastError = "load takes the .mmesh bytes";
                return Bool(c, false);
            }
            std::string why;
            tLastNotice.clear();
            if (!e->LoadBytes(bytes.data, bytes.size, &why)) {
                tLastError = why;
                return Bool(c, false);
            }
            tLastNotice = why;
            MarkDirty(c);
            return Bool(c, true);
        }));

    // toBytes(id): ArrayBuffer (.mmesh) | null
    ns.SetProperty("toBytes", runtime.NewFunction("toBytes",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            MeshEngine* e = EngineArg(c, argc, argv);
            if (!e) return JSValue(c, JS_NULL);
            std::vector<uint8_t> bytes = e->Bytes();
            if (bytes.empty()) return JSValue(c, JS_NULL);
            return JSValue(c, JS_NewArrayBufferCopy(c, bytes.data(), bytes.size()));
        }));

    // copyFrom(id, sourceId): boolean. The source's mesh (an engine id or a
    // snapshot), shared until either side's next edit (duplicate, paste); no
    // history.
    ns.SetProperty("copyFrom", runtime.NewFunction("copyFrom",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            MeshEngine* e = EngineArg(c, argc, argv);
            MeshRegistry* meshes = Meshes(c);
            if (!e || !meshes || argc < 2 || !JS_IsString(argv[1])) return Bool(c, false);
            const std::string sourceId = StringArg(c, argv[1]);
            MeshEngine* src = meshes->Get(sourceId);
            // A snapshot (a Mesh port's value) loads the same way: a part
            // that grows on its input mesh starts from it.
            std::shared_ptr<const mesh::MeshData> snapshot = src ? nullptr : meshes->GetSnapshot(sourceId);
            if (!src && !snapshot) {
                tLastError = "no source mesh or snapshot with that id";
                return Bool(c, false);
            }
            if (snapshot) e->LoadShared(std::move(snapshot));
            else if (src != e) {
                e->LoadShared(src->Share());
                // A duplicate of a wired node holds what the source does.
                e->SetFed(src->FedHash(), src->FedEdited());
            }
            MarkDirty(c);
            return Bool(c, true);
        }));

    // feed(id, snapshotId, step?): boolean. A wired Mesh node's input
    // (#1449): the mesh becomes the snapshot's, remembered as what it was
    // fed, unedited; with `step` one undo step ("Take Input"), else no
    // history. False when there is no such mesh or snapshot.
    ns.SetProperty("feed", runtime.NewFunction("feed",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            MeshEngine* e = EngineArg(c, argc, argv);
            MeshRegistry* meshes = Meshes(c);
            if (!e || !meshes || argc < 2 || !JS_IsString(argv[1])) return Bool(c, false);
            std::shared_ptr<const mesh::MeshData> snapshot = meshes->GetSnapshot(StringArg(c, argv[1]));
            if (!snapshot) {
                tLastError = "no snapshot with that id";
                return Bool(c, false);
            }
            e->Feed(std::move(snapshot), argc > 2 && JS_ToBool(c, argv[2]) > 0);
            MarkDirty(c);
            return Bool(c, true);
        }));

    // snapshotHash(snapshotId): the snapshot's content hash (MeshFormat.h),
    // null when there is no such snapshot. What a wired node compares with
    // the fed record (info().fed.hash) to know its input moved on.
    ns.SetProperty("snapshotHash", runtime.NewFunction("snapshotHash",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            MeshRegistry* meshes = Meshes(c);
            if (!meshes || argc < 1 || !JS_IsString(argv[0])) return JSValue(c, JS_NULL);
            std::shared_ptr<const mesh::MeshData> snapshot = meshes->GetSnapshot(StringArg(c, argv[0]));
            if (!snapshot) return JSValue(c, JS_NULL);
            return Str(c, mesh::ContentHash(*snapshot));
        }));

    // wear(id, skeletonMeshId | null, skeletonNodeId?, settle?): the op's
    // outcome or null. The skeleton engine's rig worn as that node's (its
    // joints and clips, shared), or the wire cut with null (mesh/MeshWear.h).
    // `settle`: no step when the mesh has no history (a wear on load).
    ns.SetProperty("wear", runtime.NewFunction("wear",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            MeshEngine* e = EngineArg(c, argc, argv);
            MeshRegistry* meshes = Meshes(c);
            if (!e || !meshes || argc < 2) return JSValue(c, JS_NULL);
            std::shared_ptr<const mesh::Rig> rig;
            std::string from;
            if (!JS_IsNull(argv[1]) && !JS_IsUndefined(argv[1])) {
                MeshEngine* src = JS_IsString(argv[1]) ? meshes->Get(StringArg(c, argv[1])) : nullptr;
                if (!src || argc < 3 || !JS_IsString(argv[2])) {
                    tLastError = "wear: the skeleton's mesh id and its node id";
                    return JSValue(c, JS_NULL);
                }
                rig = src->Data().SharedRig();
                if (!rig) rig = std::make_shared<const mesh::Rig>();
                from = StringArg(c, argv[2]);
            }
            const bool settle = argc >= 4 && JS_ToBool(c, argv[3]) > 0;
            std::string result, error;
            bool edit = false;
            if (!e->Wear(std::move(rig), from, settle, result, edit, error)) {
                tLastError = error;
                return JSValue(c, JS_NULL);
            }
            MarkDirty(c);
            result.insert(result.size() - 1, std::string(",\"edit\":") + (edit ? "true" : "false"));
            return Parsed(c, result);
        }));

    // wornFrom(id): the Skeleton node id the mesh wears, "" for none; null
    // for no engine.
    ns.SetProperty("wornFrom", runtime.NewFunction("wornFrom",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            MeshEngine* e = EngineArg(c, argc, argv);
            if (!e) return JSValue(c, JS_NULL);
            return JSValue(c, JS_NewString(c, e->Data().WornFrom().c_str()));
        }));

    // setLivePose(skeletonMeshId, skeletonNodeId, world | null): the Skeleton
    // node's live pose (mesh/anim/LivePose.h), every wearer's views skinning
    // with it from the next frame; world is 16 numbers a joint of the
    // skeleton engine's rig, null back to rest. False when it does not fit.
    ns.SetProperty("setLivePose", runtime.NewFunction("setLivePose",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 3 || !JS_IsString(argv[1])) {
                tLastError = "setLivePose takes (skeletonMeshId, skeletonNodeId, world | null)";
                return JSValue(c, JS_FALSE);
            }
            const std::string node = StringArg(c, argv[1]);
            // Back to rest needs no engine (the skeleton's may be gone).
            if (JS_IsNull(argv[2]) || JS_IsUndefined(argv[2])) {
                mesh::anim::ClearLivePose(node);
                MarkDirty(c);
                return JSValue(c, JS_TRUE);
            }
            MeshEngine* e = EngineArg(c, argc, argv);
            if (!e) {
                tLastError = "setLivePose: no skeleton mesh with that id";
                return JSValue(c, JS_FALSE);
            }
            const std::shared_ptr<const mesh::Rig>& rig = e->Data().SharedRig();
            int64_t length = 0;
            ::JSValue len = JS_GetPropertyStr(c, argv[2], "length");
            JS_ToInt64(c, &length, len);
            JS_FreeValue(c, len);
            if (!rig || length != static_cast<int64_t>(rig->joints.size() * 16)) {
                tLastError = "setLivePose: 16 numbers a joint of the skeleton's rig";
                return JSValue(c, JS_FALSE);
            }
            std::vector<double> world(static_cast<size_t>(length));
            for (int64_t i = 0; i < length; ++i) {
                ::JSValue v = JS_GetPropertyUint32(c, argv[2], static_cast<uint32_t>(i));
                JS_ToFloat64(c, &world[static_cast<size_t>(i)], v);
                JS_FreeValue(c, v);
            }
            const bool ok = mesh::anim::SetLivePose(node, rig, std::move(world));
            if (ok) MarkDirty(c);
            return JSValue(c, ok ? JS_TRUE : JS_FALSE);
        }));

    // The pose readers: livePose, keptPose, controlPose and the keyed clips'.
    meshbind::RegisterPose(runtime, ns);
    // The Modifiers': modify and rayData.
    meshbind::RegisterModify(runtime, ns);
    // glTF files: toGlb, glbPicture, glbPictures, glbFoldedMaterials.
    meshbind::RegisterGltf(runtime, ns);

    // controls(id, defaults?): the rig's controls (mesh/controls): stored,
    // else the template's `defaults` by joint name, else an FK circle on
    // every joint but a twist joint. Null with no rig.
    ns.SetProperty("controls", runtime.NewFunction("controls",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            MeshEngine* e = EngineArg(c, argc, argv);
            const mesh::Rig* rig = e ? e->Data().GetRig() : nullptr;
            if (!rig || rig->joints.empty()) return JSValue(c, JS_NULL);
            json::Value defaults;
            if (argc < 2 || !ToCoreJson(c, argv[1], defaults)) defaults = json::Value::MakeNull();
            const std::string text = mesh::controls::InfoJson(*rig, mesh::controls::Resolve(*rig, &defaults));
            return JSValue(c, JS_ParseJSON(c, text.c_str(), text.size(), "<controls>"));
        }));

    // adoptRig(id, sourceId, settle?): the op's outcome or null. A Skeleton node's
    // engine takes the source's rig (joints, clips, controls) as its own.
    ns.SetProperty("adoptRig", runtime.NewFunction("adoptRig",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            MeshEngine* e = EngineArg(c, argc, argv);
            MeshRegistry* meshes = Meshes(c);
            if (!e || !meshes || argc < 2 || !JS_IsString(argv[1])) return JSValue(c, JS_NULL);
            MeshEngine* src = meshes->Get(StringArg(c, argv[1]));
            if (!src) {
                tLastError = "adoptRig: no source mesh with that id";
                return JSValue(c, JS_NULL);
            }
            const bool settle = argc >= 3 && JS_ToBool(c, argv[2]) > 0;
            std::string result, error;
            bool edit = false;
            if (!e->AdoptRig(src->Data().SharedRig(), settle, result, edit, error)) {
                tLastError = error;
                return JSValue(c, JS_NULL);
            }
            MarkDirty(c);
            result.insert(result.size() - 1, std::string(",\"edit\":") + (edit ? "true" : "false"));
            return Parsed(c, result);
        }));

    // info(id): { vertices, edges, faces, triangles, revision, contentRevision,
    // hash, bounds: { min, max } | null, selected: { verts, edges, faces },
    // skeleton?: [{ name, parent, at }], clips?: [{ name, frames, fps, length, loop, markers, rotations, translations }],
    // origin: { kind, shape?, settings? } } | null
    ns.SetProperty("info", runtime.NewFunction("info",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            MeshEngine* e = EngineArg(c, argc, argv);
            if (!e) return JSValue(c, JS_NULL);
            const mesh::MeshData& m = e->Data();
            size_t tris = 0, shown = 0;
            for (const mesh::Face& f : m.Faces()) {
                tris += f.corners - 2;
                if (!(f.flags & mesh::kHidden)) shown += f.corners - 2;
            }
            std::string sv, se, sf;
            auto add = [](std::string& s, uint32_t id) {
                if (!s.empty()) s += ',';
                s += std::to_string(id);
            };
            for (const mesh::Vertex& v : m.Vertices()) if (v.flags & mesh::kSelected) add(sv, v.id);
            for (const mesh::Edge& ed : m.Edges()) if (ed.flags & mesh::kSelected) add(se, ed.id);
            for (const mesh::Face& f : m.Faces()) if (f.flags & mesh::kSelected) add(sf, f.id);
            std::string s = "{\"vertices\":" + std::to_string(m.Vertices().size()) + ",\"edges\":" + std::to_string(m.Edges().size()) +
                            ",\"faces\":" + std::to_string(m.Faces().size()) + ",\"triangles\":" + std::to_string(tris) + ",\"shownTriangles\":" + std::to_string(shown) + ",\"pairTolerance\":" + Num(mesh::PairTolerance(m)) +
                            ",\"revision\":" + std::to_string(e->Revision()) + ",\"contentRevision\":" + std::to_string(e->ContentRevision()) +
                            ",\"hash\":\"" + e->Hash() + "\",\"bounds\":";
            double mn[3], mx[3];
            if (m.Bounds(mn, mx)) {
                s += "{\"min\":[" + Num(mn[0]) + "," + Num(mn[1]) + "," + Num(mn[2]) + "],\"max\":[" + Num(mx[0]) + "," + Num(mx[1]) + "," + Num(mx[2]) + "]}";
            } else {
                s += "null";
            }
            s += ",\"selected\":{\"verts\":[" + sv + "],\"edges\":[" + se + "],\"faces\":[" + sf + "]}";
            const mesh::MeshOrigin& origin = m.Origin();
            if (origin.kind == mesh::MeshOrigin::Kind::Primitive) {
                s += ",\"origin\":{\"kind\":\"primitive\",\"shape\":\"" + origin.shape + "\",\"settings\":" + (origin.settingsJson.empty() ? std::string("{}") : origin.settingsJson) + "}";
            } else {
                s += std::string(",\"origin\":{\"kind\":\"") + (origin.kind == mesh::MeshOrigin::Kind::Edited ? "edited" : "empty") + "\"}";
            }
            if (!e->FedHash().empty()) s += ",\"fed\":{\"hash\":\"" + e->FedHash() + "\",\"edited\":" + (e->FedEdited() ? "true" : "false") + "}";
            std::string why;
            s += mesh::RigInfoJson(m);
            s += mesh::PartsInfoJson(m) + mesh::SlotsInfoJson(m) + mesh::SocketsInfoJson(m);
            s += std::string(",\"valid\":") + (m.Validate(&why) ? "true" : "false") + "}";
            return Parsed(c, s);
        }));

    // check(id, symmetry?, hidden?): the mesh's health (MeshCheck.h): the
    // shown parts unless hidden is true, as held and welded across parts,
    // and with "x", "y" or "z" the pairing across that plane.
    ns.SetProperty("check", runtime.NewFunction("check",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            MeshEngine* e = EngineArg(c, argc, argv);
            if (!e) return JSValue(c, JS_NULL);
            mesh::CheckOptions options;
            options.axis = argc > 1 && JS_IsString(argv[1]) ? mesh::SymmetryAxisOf(StringArg(c, argv[1])) : -1;
            options.hidden = argc > 2 && JS_ToBool(c, argv[2]) > 0;
            return Parsed(c, mesh::CheckJson(e->Data(), options));
        }));

    // poseCheck(id, poses, options?): the rigged body posed in each, its weight faults
    // by number (src/core/mesh/retarget/Conform.h PoseCheckJson) | null, the reason
    // in lastError().
    ns.SetProperty("poseCheck", runtime.NewFunction("poseCheck",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            MeshEngine* e = EngineArg(c, argc, argv);
            if (!e || argc < 2) return JSValue(c, JS_NULL);
            json::Value poses;
            std::string error;
            if (!ToCoreJson(c, argv[1], poses)) {
                tLastError = "poseCheck: the poses are not JSON";
                return JSValue(c, JS_NULL);
            }
            json::Value options;
            const mesh::MeshData* before = nullptr;
            if (!PoseOptionsArg(c, argc, argv, 2, "poseCheck", options, before)) return JSValue(c, JS_NULL);
            const std::string result = mesh::PoseCheckJson(e->Data(), poses, &options, before, error);
            if (result.empty()) {
                tLastError = error;
                return JSValue(c, JS_NULL);
            }
            return Parsed(c, result);
        }));

    // proposeMap(id, template): a map for the body's own skeleton onto a
    // skeleton template, read from its joint names, chains and places
    // (src/core/mesh/retarget/ProposeMap.h) | null, the reason in lastError().
    ns.SetProperty("proposeMap", runtime.NewFunction("proposeMap",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            MeshEngine* e = EngineArg(c, argc, argv);
            json::Value templ;
            if (!e || argc < 2 || !ToCoreJson(c, argv[1], templ) || !templ.IsObject()) {
                tLastError = "proposeMap takes (id, template)";
                return JSValue(c, JS_NULL);
            }
            std::string error;
            const std::string result = mesh::ProposeMapJson(e->Data(), templ, error);
            if (result.empty()) {
                tLastError = error;
                return JSValue(c, JS_NULL);
            }
            return Parsed(c, result);
        }));

    ns.SetProperty("retargetClip", runtime.NewFunction("retargetClip",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            MeshEngine* target = EngineArg(c, argc, argv);
            if (!target || argc < 2) return JSValue(c, JS_NULL);
            if (JS_IsNull(argv[1])) {
                target->PreviewRetargetedClip(nullptr);
                MarkDirty(c);
                return JSValue(c, JS_NULL);
            }
            MeshEngine* source = EngineArg(c, argc - 1, argv + 1);
            json::Value options;
            if (!source || argc < 3 || !ToCoreJson(c, argv[2], options) || !options.IsObject()) {
                tLastError = "retargetClip takes (targetId, sourceId, options)";
                return JSValue(c, JS_NULL);
            }
            const std::string mode = options.StringOr("mode", "inspect");
            if (mode != "inspect" && mode != "preview" && mode != "apply") {
                tLastError = "Retarget mode is inspect, preview or apply.";
                return JSValue(c, JS_NULL);
            }
            std::shared_ptr<const mesh::Clip> clip;
            std::string report, error;
            if (!mesh::RetargetClip(source->Data(), target->Data(), options, mode == "inspect", clip, report, error)) {
                tLastError = error;
                return JSValue(c, JS_NULL);
            }
            if (mode == "apply") {
                std::string result;
                if (!target->ApplyRetargetedClip(std::move(clip), options, report, result, error)) {
                    tLastError = error;
                    return JSValue(c, JS_NULL);
                }
                MarkDirty(c);
            } else if (mode == "preview") {
                target->PreviewRetargetedClip(std::move(clip));
                MarkDirty(c);
            }
            return Parsed(c, report);
        }));

    ns.SetProperty("retargetProfiles", runtime.NewFunction("retargetProfiles",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            MeshEngine* e = EngineArg(c, argc, argv);
            return e ? Parsed(c, mesh::RetargetProfiles(e->Data())) : JSValue(c, JS_NULL);
        }));

    // checkBody(id, profile, options?): the mesh measured against a profile's
    // rules (src/core/mesh/checkbody/CheckBody.h CheckBodyJson), options
    // { templates?, body? } | null, the reason in lastError(). A read: the
    // selection is left as it is (the checkBody op's select sets it).
    ns.SetProperty("checkBody", runtime.NewFunction("checkBody",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            MeshEngine* e = EngineArg(c, argc, argv);
            if (!e || argc < 2) return JSValue(c, JS_NULL);
            json::Value profile, options;
            if (!ToCoreJson(c, argv[1], profile) || (argc > 2 && !JS_IsUndefined(argv[2]) && !ToCoreJson(c, argv[2], options))) {
                tLastError = "checkBody: the profile and options are JSON";
                return JSValue(c, JS_NULL);
            }
            std::string error;
            const std::string result = mesh::CheckBodyJson(e->Data(), profile, options, error);
            if (result.empty()) {
                tLastError = error;
                return JSValue(c, JS_NULL);
            }
            return Parsed(c, result);
        }));

    // posePreview(id, pose, options?): the body in one stock pose, to show (Pose Check
    // in the 3D editor): a new mesh, its vertices where the pose puts them,
    // and the pose's faults with their posed places (Conform.h PosePreview):
    // { mesh, name, flipped, stretched, crushed, spikes, faults, vertices,
    // marks } | null, the reason in lastError(). The caller releases mesh.
    ns.SetProperty("posePreview", runtime.NewFunction("posePreview",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            MeshEngine* e = EngineArg(c, argc, argv);
            MeshRegistry* meshes = Meshes(c);
            if (!e || !meshes || argc < 2) return JSValue(c, JS_NULL);
            json::Value pose;
            if (!ToCoreJson(c, argv[1], pose)) {
                tLastError = "posePreview: the pose is not JSON";
                return JSValue(c, JS_NULL);
            }
            std::string faults, error;
            json::Value options;
            const mesh::MeshData* before = nullptr;
            if (!PoseOptionsArg(c, argc, argv, 2, "posePreview", options, before)) return JSValue(c, JS_NULL);
            std::shared_ptr<mesh::MeshData> posed = mesh::PosePreview(e->Data(), pose, &options, before, faults, error);
            if (!posed) {
                tLastError = error;
                return JSValue(c, JS_NULL);
            }
            const std::string id = meshes->Create();
            NoteCreated(c, LedgerKind::Mesh, id);
            meshes->Get(id)->LoadShared(std::move(posed));
            faults.pop_back();
            return Parsed(c, faults + ",\"mesh\":\"" + id + "\"}");
        }));

    // elements(id): { verts: [{ id, co, weights?, attributes? }], edges: [{ id, verts, sharp? }], faces: [{ id, verts, smooth, uvs?, colors? }] }
    // (uvs: a [u, v] a corner, in `verts` order, when the mesh has UVs; colors:
    // its painted colour, linear [r, g, b, a], when the mesh has them)
    // by id, for agents and tests (a person's mesh is read natively).
    ns.SetProperty("elements", runtime.NewFunction("elements",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            MeshEngine* e = EngineArg(c, argc, argv);
            if (!e) return JSValue(c, JS_NULL);
            const mesh::MeshData& m = e->Data();
            std::string s = "{\"verts\":[";
            for (size_t i = 0; i < m.Vertices().size(); ++i) {
                const mesh::Vertex& v = m.Vertices()[i];
                if (i) s += ',';
                s += "{\"id\":" + std::to_string(v.id) + ",\"co\":[" + Num(v.co[0]) + "," + Num(v.co[1]) + "," + Num(v.co[2]) + "]";
                if (m.HasWeights()) {
                    s += ",\"weights\":[";
                    const mesh::VertexWeights& w = m.Weights()[i];
                    for (int k = 0; k < 4 && w.weight[k] > 0; ++k) {
                        if (k) s += ',';
                        s += "[" + std::to_string(w.joint[k]) + "," + Num(w.weight[k]) + "]";
                    }
                    s += "]";
                }
                if (!m.FloatLayers().empty()) {
                    s += ",\"attributes\":{";
                    for (size_t k = 0; k < m.FloatLayers().size(); ++k) {
                        if (k) s += ',';
                        s += "\"" + m.FloatLayers()[k].name + "\":" + Num(m.FloatLayers()[k].values[i]);
                    }
                    s += "}";
                }
                s += "}";
            }
            s += "],\"edges\":[";
            for (size_t i = 0; i < m.Edges().size(); ++i) {
                const mesh::Edge& ed = m.Edges()[i];
                if (i) s += ',';
                s += "{\"id\":" + std::to_string(ed.id) + ",\"verts\":[" + std::to_string(m.Vertices()[ed.v[0]].id) + "," +
                     std::to_string(m.Vertices()[ed.v[1]].id) + "]" + ((ed.flags & mesh::kSharp) ? ",\"sharp\":true" : "") +
                     ((ed.flags & mesh::kSeam) ? ",\"seam\":true" : "") + "}";
            }
            s += "],\"faces\":[";
            const bool hasUVs = m.HasUVs();
            const mesh::CornerLayer* painted = m.Corners(mesh::CornerKind::Colour);
            const mesh::CornerLayer* second = m.Corners(mesh::CornerKind::GlowUV);
            for (size_t i = 0; i < m.Faces().size(); ++i) {
                if (i) s += ',';
                s += "{\"id\":" + std::to_string(m.Faces()[i].id) + ",\"verts\":[";
                const std::vector<int32_t> vs = m.FaceVertices(static_cast<int32_t>(i));
                for (size_t k = 0; k < vs.size(); ++k) {
                    if (k) s += ',';
                    s += std::to_string(m.Vertices()[vs[k]].id);
                }
                s += std::string("],\"smooth\":") + ((m.Faces()[i].flags & mesh::kSmooth) ? "true" : "false");
                if (m.Faces()[i].material) s += ",\"part\":" + std::to_string(m.Faces()[i].material);
                if (hasUVs) {
                    s += ",\"uvs\":[";
                    const std::vector<int32_t> ls = m.FaceLoops(static_cast<int32_t>(i));
                    for (size_t k = 0; k < ls.size(); ++k) {
                        if (k) s += ',';
                        s += "[" + Num(m.Loops()[ls[k]].uv[0]) + "," + Num(m.Loops()[ls[k]].uv[1]) + "]";
                    }
                    s += "]";
                }
                if (painted) AppendCorners(s, "colors", m, i, *painted);
                if (second) AppendCorners(s, "glowUVs", m, i, *second);
                s += "}";
            }
            s += "]}";
            return Parsed(c, s);
        }));

    // arrays(id): the mesh in bulk, a row a vertex in the vertices' order:
    // { ids: Uint32Array, positions: Float32Array (3), joints?: Uint16Array (4),
    //   weights?: Float32Array (4), attributes: { name: Float32Array },
    //   triangles: Uint32Array (3 rows a triangle), triangleFaces: Uint32Array (a face id a triangle),
    //   triangleParts: Uint16Array (its face's part a triangle) } | null
    ns.SetProperty("arrays", runtime.NewFunction("arrays",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            MeshEngine* e = EngineArg(c, argc, argv);
            if (!e) return JSValue(c, JS_NULL);
            const mesh::MeshData& m = e->Data();
            const size_t nv = m.Vertices().size();
            std::vector<uint32_t> ids(nv);
            std::vector<float> positions(nv * 3);
            for (size_t i = 0; i < nv; ++i) {
                ids[i] = m.Vertices()[i].id;
                for (size_t k = 0; k < 3; ++k) positions[i * 3 + k] = m.Vertices()[i].co[k];
            }
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "ids", Typed(c, ids, JS_TYPED_ARRAY_UINT32));
            JS_SetPropertyStr(c, obj, "positions", Typed(c, positions, JS_TYPED_ARRAY_FLOAT32));
            if (m.HasWeights()) {
                std::vector<uint16_t> joints(nv * 4);
                std::vector<float> weights(nv * 4);
                for (size_t i = 0; i < nv; ++i) {
                    const mesh::VertexWeights& w = m.Weights()[i];
                    for (size_t k = 0; k < 4; ++k) {
                        joints[i * 4 + k] = w.weight[k] > 0 ? w.joint[k] : uint16_t{0};
                        weights[i * 4 + k] = w.weight[k];
                    }
                }
                JS_SetPropertyStr(c, obj, "joints", Typed(c, joints, JS_TYPED_ARRAY_UINT16));
                JS_SetPropertyStr(c, obj, "weights", Typed(c, weights, JS_TYPED_ARRAY_FLOAT32));
            }
            ::JSValue attributes = JS_NewObject(c);
            for (const mesh::FloatLayer& layer : m.FloatLayers()) {
                JS_SetPropertyStr(c, attributes, layer.name.c_str(), Typed(c, layer.values, JS_TYPED_ARRAY_FLOAT32));
            }
            JS_SetPropertyStr(c, obj, "attributes", attributes);
            // The surface the preview draws and a file holds, hidden faces
            // included: its corners run face by face, so each is a vertex.
            MeshDrawList list;
            mesh::BuildSurface(m, nullptr, list, true);
            std::vector<uint32_t> cornerVert, cornerFace;
            std::vector<uint16_t> cornerPart;
            for (size_t fi = 0; fi < m.Faces().size(); ++fi) {
                for (int32_t l : m.FaceLoops(static_cast<int32_t>(fi))) {
                    cornerVert.push_back(static_cast<uint32_t>(m.Loops()[l].v));
                    cornerFace.push_back(m.Faces()[fi].id);
                    cornerPart.push_back(m.Faces()[fi].material);
                }
            }
            std::vector<uint32_t> triangles, triangleFaces;
            std::vector<uint16_t> triangleParts;
            for (size_t i = 0; i < list.triangles.size(); ++i) {
                triangles.push_back(cornerVert[list.triangles[i]]);
                if (i % 3 == 0) {
                    triangleFaces.push_back(cornerFace[list.triangles[i]]);
                    triangleParts.push_back(cornerPart[list.triangles[i]]);
                }
            }
            JS_SetPropertyStr(c, obj, "triangles", Typed(c, triangles, JS_TYPED_ARRAY_UINT32));
            JS_SetPropertyStr(c, obj, "triangleFaces", Typed(c, triangleFaces, JS_TYPED_ARRAY_UINT32));
            JS_SetPropertyStr(c, obj, "triangleParts", Typed(c, triangleParts, JS_TYPED_ARRAY_UINT16));
            return JSValue(c, obj);
        }));

    // posed(id, clip?, time?): { positions: Float32Array (3 a vertex, the
    // vertices' order), joints: Float32Array (a world matrix a joint, 16,
    // column-major) } | null. The skin at `time` seconds of the named clip;
    // with no clip, at rest. Null with lastError for a clip the mesh has not.
    ns.SetProperty("posed", runtime.NewFunction("posed",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            MeshEngine* e = EngineArg(c, argc, argv);
            if (!e) return JSValue(c, JS_NULL);
            const mesh::MeshData& m = e->Data();
            const mesh::Rig* rig = m.GetRig();
            const mesh::Clip* clip = nullptr;
            if (argc >= 2 && JS_IsString(argv[1])) {
                const std::string name = StringArg(c, argv[1]);
                clip = rig ? rig->FindClip(name) : nullptr;
                if (!clip) {
                    tLastError = "the mesh has no clip named " + name;
                    return JSValue(c, JS_NULL);
                }
            }
            double time = 0;
            if (argc >= 3 && JS_IsNumber(argv[2])) JS_ToFloat64(c, &time, argv[2]);
            double frame = -1;
            if (argc >= 4 && JS_IsNumber(argv[3])) {
                JS_ToFloat64(c, &frame, argv[3]);
                if (!clip || !std::isfinite(frame) || frame < 0 || frame >= clip->frames || std::floor(frame) != frame) {
                    tLastError = "posed: frame must be a zero-based sample index in the clip";
                    return JSValue(c, JS_NULL);
                }
            }
            std::vector<double> world;
            if (rig) world = frame >= 0 ? mesh::PoseFrame(*rig, clip, static_cast<uint32_t>(frame))
                                        : mesh::PoseMatrices(*rig, clip, time);
            std::vector<float> positions;
            mesh::anim::SkinInto(m, world, positions);
            const std::vector<float> matrices(world.begin(), world.end());
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "positions", Typed(c, positions, JS_TYPED_ARRAY_FLOAT32));
            JS_SetPropertyStr(c, obj, "joints", Typed(c, matrices, JS_TYPED_ARRAY_FLOAT32));
            return JSValue(c, obj);
        }));

    // clipMarks(id, clip, t0, t1): the clip's marks in [t0, t1) of a play,
    // in time order (a looping clip's repeat each lap): [{ name, time }].
    ns.SetProperty("clipMarks", runtime.NewFunction("clipMarks",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            MeshEngine* e = EngineArg(c, argc, argv);
            const mesh::Rig* rig = e ? e->Data().GetRig() : nullptr;
            const mesh::Clip* clip = rig && argc >= 2 && JS_IsString(argv[1]) ? rig->FindClip(StringArg(c, argv[1])) : nullptr;
            if (!clip) {
                tLastError = "clipMarks: the mesh has no such clip";
                return JSValue(c, JS_NULL);
            }
            double t0 = 0, t1 = 0;
            if (argc >= 3) JS_ToFloat64(c, &t0, argv[2]);
            if (argc >= 4) JS_ToFloat64(c, &t1, argv[3]);
            std::vector<mesh::anim::Mark> marks;
            mesh::anim::MarkersBetween(*clip, t0, t1, marks);
            ::JSValue arr = JS_NewArray(c);
            for (size_t i = 0; i < marks.size(); ++i) {
                ::JSValue o = JS_NewObject(c);
                JS_SetPropertyStr(c, o, "name", JS_NewString(c, marks[i].name.c_str()));
                JS_SetPropertyStr(c, o, "time", JS_NewFloat64(c, marks[i].time));
                JS_SetPropertyUint32(c, arr, static_cast<uint32_t>(i), o);
            }
            return JSValue(c, arr);
        }));

    // solveTwoBone({ a, b, c, target, pole }): the two-bone IK on world
    // places (src/core/mesh/anim/Solve.h): { mid, end, rootTurn, midTurn,
    // reached }. Pure, no mesh: the solver's own tests.
    ns.SetProperty("solveTwoBone", runtime.NewFunction("solveTwoBone",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            json::Value o;
            mesh::anim::Vec3 a, b, cc, target, pole;
            if (argc < 1 || !ToCoreJson(c, argv[0], o) || !Numbers(o, "a", a.data(), 3) || !Numbers(o, "b", b.data(), 3) ||
                !Numbers(o, "c", cc.data(), 3) || !Numbers(o, "target", target.data(), 3) || !Numbers(o, "pole", pole.data(), 3)) {
                tLastError = "solveTwoBone takes { a, b, c, target, pole }, each [x, y, z]";
                return JSValue(c, JS_NULL);
            }
            const mesh::anim::TwoBone s = mesh::anim::SolveTwoBone(a, b, cc, target, pole);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "mid", NumberArray(c, s.mid.data(), 3));
            JS_SetPropertyStr(c, obj, "end", NumberArray(c, s.end.data(), 3));
            JS_SetPropertyStr(c, obj, "rootTurn", NumberArray(c, s.rootTurn.data(), 4));
            JS_SetPropertyStr(c, obj, "midTurn", NumberArray(c, s.midTurn.data(), 4));
            JS_SetPropertyStr(c, obj, "reached", JS_NewBool(c, s.reached));
            return JSValue(c, obj);
        }));

    // solveLimbs(id, clip, time, [{ root, mid, end, target, pole, orientEnd?,
    // endTurn?, rootLimits?, midLimits? }]): the clip's pose (null: rest)
    // with the limbs solved as EvaluatePose solves them (SolveLimbs, then
    // the twists): { joints } world matrices, poseLayers' shape in doubles,
    // and `solved`. Joints by name. For tests; the editor goes through
    // EvaluatePose.
    ns.SetProperty("solveLimbs", runtime.NewFunction("solveLimbs",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            MeshEngine* e = EngineArg(c, argc, argv);
            const mesh::Rig* rig = e ? e->Data().GetRig() : nullptr;
            json::Value list;
            if (!rig || argc < 4 || !ToCoreJson(c, argv[3], list) || !list.IsArray() || list.AsArray().size() > 16) {
                tLastError = "solveLimbs takes (id of a rigged mesh, clip | null, time, [{ root, mid, end, target, pole, ... }])";
                return JSValue(c, JS_NULL);
            }
            const mesh::Clip* clip = nullptr;
            if (JS_IsString(argv[1])) {
                const std::string name = StringArg(c, argv[1]);
                if (!name.empty() && !(clip = rig->FindClip(name))) {
                    tLastError = "the mesh has no clip named " + name;
                    return JSValue(c, JS_NULL);
                }
            }
            double time = 0;
            JS_ToFloat64(c, &time, argv[2]);
            const size_t count = list.AsArray().size();
            std::vector<mesh::anim::IKLimb> limbs(count);
            std::vector<mesh::anim::JointLimits> limits(count * 2);
            for (size_t i = 0; i < count; ++i) {
                const json::Value& v = list.AsArray()[i];
                mesh::anim::IKLimb& limb = limbs[i];
                limb.root = JointNamed(*rig, v, "root");
                limb.mid = JointNamed(*rig, v, "mid");
                limb.end = JointNamed(*rig, v, "end");
                Numbers(v, "target", limb.target, 3);
                Numbers(v, "pole", limb.pole, 3);
                limb.orientEnd = Numbers(v, "endTurn", limb.endTurn, 4) && v.BoolOr("orientEnd", true);
                if (LimitsArg(v, "rootLimits", limits[i * 2])) limb.rootLimits = &limits[i * 2];
                if (LimitsArg(v, "midLimits", limits[i * 2 + 1])) limb.midLimits = &limits[i * 2 + 1];
            }
            std::vector<double> places, turns, world;
            mesh::SampleLocal(*rig, clip, time, places, turns);
            // The limbs solve from their unheld joints (anim::SolvedLocal's rule).
            std::vector<char> limbJoints(rig->joints.size(), 0);
            for (const mesh::anim::IKLimb& limb : limbs)
                for (int32_t j : {limb.root, limb.mid, limb.end})
                    if (j >= 0 && static_cast<size_t>(j) < limbJoints.size()) limbJoints[static_cast<size_t>(j)] = 1;
            mesh::ApplyHold(*rig, places, turns, &limbJoints);
            const size_t solved = mesh::anim::SolveLimbs(*rig, limbs.data(), count, places, turns);
            // A held joint wins over the solve, as in every posed view.
            mesh::ApplyHold(*rig, places, turns);
            mesh::ApplyTwists(*rig, turns);
            mesh::WorldFromLocal(*rig, places, turns, world);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "joints", Typed(c, world, JS_TYPED_ARRAY_FLOAT64));
            JS_SetPropertyStr(c, obj, "solved", JS_NewFloat64(c, static_cast<double>(solved)));
            return JSValue(c, obj);
        }));

    // footRoll(id, { ankle, ball, control?, heel, ballPivot, tip, ankleAt?,
    // roll?, rock?, toeTap?, ballAngle? }): the foot roll (Solve.h FootRoll):
    // { ankle: 16 numbers, the ankle's world target; ballTurn: the ball
    // joint's local turn }. Joints by name; control a column-major matrix.
    ns.SetProperty("footRoll", runtime.NewFunction("footRoll",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            MeshEngine* e = EngineArg(c, argc, argv);
            const mesh::Rig* rig = e ? e->Data().GetRig() : nullptr;
            json::Value o;
            mesh::anim::FootRollIn in;
            if (!rig || argc < 2 || !ToCoreJson(c, argv[1], o) || !o.IsObject() || !Numbers(o, "heel", in.heel, 3) ||
                !Numbers(o, "ballPivot", in.ballPivot, 3) || !Numbers(o, "tip", in.tip, 3)) {
                tLastError = "footRoll takes (id of a rigged mesh, { ankle, ball, heel, ballPivot, tip, ... })";
                return JSValue(c, JS_NULL);
            }
            in.ankle = JointNamed(*rig, o, "ankle");
            in.ball = JointNamed(*rig, o, "ball");
            Numbers(o, "control", in.control, 16);
            Numbers(o, "ankleAt", in.ankleAt, 3);
            in.roll = o.NumberOr("roll", 0);
            in.rock = o.NumberOr("rock", 0);
            in.toeTap = o.NumberOr("toeTap", 0);
            in.ballAngle = o.NumberOr("ballAngle", in.ballAngle);
            const mesh::anim::FootRollOut out = mesh::anim::FootRoll(*rig, in);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "ankle", NumberArray(c, out.ankle, 16));
            JS_SetPropertyStr(c, obj, "ballTurn", NumberArray(c, out.ballTurn, 4));
            return JSValue(c, obj);
        }));

    // render(id, { width, height, supersample?, camera?, lines?, lineWidth?,
    // background?, surfaceColor?, selectedColor?, lineColor?, selection?,
    // albedo?, checker?, uv?, clip?, time? }):
    // { textureId, width, height, camera } | null. An OwnedTexture: the
    // caller releases it. `camera` is the one drawn (framed when none given).
    ns.SetProperty("render", runtime.NewFunction("render",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            // An editable mesh, or a snapshot (a Modifier's output), drawn at rest.
            MeshRegistry* meshes = Meshes(c);
            const std::string meshId = argc >= 1 && JS_IsString(argv[0]) ? StringArg(c, argv[0]) : std::string();
            MeshEngine* e = meshes && !meshId.empty() ? meshes->Get(meshId) : nullptr;
            const std::shared_ptr<const mesh::MeshData> held = !e && meshes && !meshId.empty() ? meshes->GetSnapshot(meshId) : nullptr;
            if (!e && !held) tLastError = "no mesh with that id";
            if ((!e && !held) || !svc || !svc->renderer || !svc->textures || argc < 2) return JSValue(c, JS_NULL);
            const mesh::MeshData& data = e ? e->Data() : *held;
            json::Value opts;
            if (!ToCoreJson(c, argv[1], opts) || !opts.IsObject()) {
                tLastError = "render takes { width, height, ... }";
                return JSValue(c, JS_NULL);
            }
            MeshViewSpec spec;
            spec.width = static_cast<int>(opts.NumberOr("width", 0));
            spec.height = static_cast<int>(opts.NumberOr("height", 0));
            if (spec.width < 1 || spec.height < 1 || spec.width > 8192 || spec.height > 8192) {
                tLastError = "render: width and height are 1 to 8192";
                return JSValue(c, JS_NULL);
            }
            spec.supersample = opts.NumberOr("supersample", 2) >= 2 ? 2 : 1;
            spec.drawLines = opts.BoolOr("lines", false);
            spec.lineWidth = static_cast<float>(std::fmax(0.5, std::fmin(16.0, opts.NumberOr("lineWidth", spec.lineWidth))));
            Colour(opts, "background", spec.background);
            Colour(opts, "surfaceColor", spec.surfaceColor);
            Colour(opts, "selectedColor", spec.selectedColor);
            Colour(opts, "lineColor", spec.lineColor);
            spec.shading = MeshShadingFromWord(opts.StringOr("shading", "lit"));
            // A picture has no joint selected: Weights draws as Lit.
            if (spec.shading == kMeshShadingWeights) spec.shading = kMeshShadingLit;
            spec.pixels = opts.BoolOr("pixels", false);
            // A chosen light in place of the editor's, under Lit only.
            if (opts.Find("light") && !opts.Find("light")->IsNull()) {
                std::string error;
                MeshSceneLight light;
                if (!MeshSceneLightFromJson(*opts.Find("light"), light, error)) {
                    tLastError = "render: " + error;
                    return JSValue(c, JS_NULL);
                }
                if (spec.shading == kMeshShadingLit) spec.light = light;
            }
            // A pose is drawn as a copy of the mesh with its vertices where
            // the clip puts them: the camera frames it, and the surface, its
            // normals, the lines and the checker come from the code that
            // draws the rest pose.
            mesh::MeshData posed;
            const std::string clipName = opts.StringOr("clip", "");
            if (!clipName.empty()) {
                const mesh::Rig* rig = data.GetRig();
                const mesh::Clip* clip = rig ? rig->FindClip(clipName) : nullptr;
                if (!clip) {
                    tLastError = "the mesh has no clip named " + clipName;
                    return JSValue(c, JS_NULL);
                }
                const double time = opts.NumberOr("time", 0);
                posed = mesh::PosedMesh(data, clip, std::isfinite(time) ? time : 0);
            }
            // No clip: a body wearing a Skeleton node shows its live pose
            // (mesh/anim/LivePose.h), framed at rest so a pose moving
            // under a drag does not move the camera.
            const mesh::anim::LivePose* live = nullptr;
            if (clipName.empty() && e && e->Data().GetRig()) {
                live = mesh::anim::ShowPose(data.WornFrom(), data.SharedRig());
                if (live) {
                    std::vector<float> at;
                    mesh::anim::SkinInto(data, live->world, at);
                    posed = data;
                    std::vector<mesh::Vertex>& verts = posed.MutableVertices();
                    for (size_t v = 0; v < verts.size() && v * 3 + 2 < at.size(); ++v)
                        for (size_t k = 0; k < 3; ++k) verts[v].co[k] = at[v * 3 + k];
                }
            }
            const mesh::MeshData& m = clipName.empty() && !live ? data : posed;
            const double aspect = static_cast<double>(spec.width) / spec.height;
            const mesh::OrbitCamera framed = mesh::FrameMesh(live ? data : m, aspect);
            mesh::OrbitCamera cam = mesh::ReadCamera(opts.FindObject("camera"), framed);
            const bool uvView = opts.BoolOr("uv", false);
            const bool checker = opts.BoolOr("checker", false);
            if ((uvView || checker) && !m.HasUVs()) {
                tLastError = "the mesh has no UVs: {op:\"uv\", projection:\"box\"} lays them out";
                return JSValue(c, JS_NULL);
            }
            const double radius = mesh::BoundsRadius(m);
            // Near and far bracket the mesh wherever the target sits.
            double mn[3], mx[3];
            double reach = radius;
            if (m.Bounds(mn, mx)) {
                const double cx = 0.5 * (mn[0] + mx[0]) - cam.target[0], cy = 0.5 * (mn[1] + mx[1]) - cam.target[1],
                             cz = 0.5 * (mn[2] + mx[2]) - cam.target[2];
                reach += std::sqrt(cx * cx + cy * cy + cz * cz);
            }
            mesh::CameraMatrices(cam, aspect, reach, spec.view, spec.projection);
            spec.ortho = cam.ortho;
            // The material's picture on the surface, when the mesh has UVs.
            const std::string albedo = opts.StringOr("albedo", "");
            if (!albedo.empty() && m.HasUVs()) spec.albedo = svc->textures->GetTexture(albedo);
            // The UV checker in the picture's place, for this draw only.
            void* checkerTexture = nullptr;
            if (checker) {
                std::vector<uint8_t> px;
                const int side = 512;
                mesh::UVCheckerPixels(side, px);
                checkerTexture = svc->renderer->CreateTextureFromRGBABytes(px.data(), side, side);
                if (checkerTexture) spec.albedo = checkerTexture;
            }
            // Each material slot's picture (slots[i], a texture id or null;
            // slot 0's is `albedo`), with the slots' modes and colours.
            std::vector<void*> pictures(1, spec.albedo);
            if (const json::Value* given = opts.FindArray("slots"); given && m.HasUVs() && !checkerTexture) {
                for (size_t i = 1; i < given->AsArray().size() && i < static_cast<size_t>(kMeshMaxSlots); ++i) {
                    const json::Value& t = given->AsArray()[i];
                    pictures.push_back(t.IsString() && !t.AsString().empty() ? svc->textures->GetTexture(t.AsString()) : nullptr);
                }
            }
            // The light each slot gives off (glows[i], slot 0's first), by the
            // same UVs; one colour needs none.
            std::vector<void*> glows;
            if (const json::Value* given = opts.FindArray("glows"); given && !checkerTexture && !uvView) {
                for (size_t i = 0; i < given->AsArray().size() && i < static_cast<size_t>(kMeshMaxSlots); ++i) {
                    const json::Value& t = given->AsArray()[i];
                    const std::string id = t.IsString() ? t.AsString() : std::string();
                    glows.push_back(!id.empty() && (mesh::GlowHasUVs(m, i) || svc->textures->IsOneColour(id)) ? svc->textures->GetTexture(id) : nullptr);
                }
            }
            mesh::FillSlotSpecs(m, pictures.data(), pictures.size(), spec, glows.data(), glows.size());
            const std::vector<uint8_t> glowLayers = spec.shading == kMeshShadingLit ? mesh::GlowLayers(m, glows.data(), glows.size()) : std::vector<uint8_t>{};
            if (spec.shading == kMeshShadingSlots) mesh::ApplySlotsLook(m, spec);
            bool uvs = spec.albedo != nullptr;
            for (int i = 0; i < spec.slotCount; ++i) uvs = uvs || spec.slots[i].albedo != nullptr || spec.slots[i].glowMap != nullptr;
            MeshDrawList list;
            if (uvView) {
                // The layout flat in the picture's own space, outlines always.
                float bounds[4];
                mesh::BuildUVDrawList(m, list, bounds);
                mesh::UVViewMatrices(bounds, aspect, spec.view, spec.projection);
                spec.ortho = true;
                spec.drawLines = true;
                cam = mesh::OrbitCamera{};
                cam.target[0] = 0.5 * (bounds[0] + bounds[2]);
                cam.target[1] = 0.5 * (bounds[1] + bounds[3]);
                cam.yaw = 0;
                cam.pitch = 0;
                cam.distance = 1;
                cam.ortho = true;
                if (!uvs) list.uvs.clear();
            } else if (opts.BoolOr("selection", true)) {
                mesh::BuildSurface(m, nullptr, list, false, uvs, mesh::SurfaceOrder::BySlot, nullptr, nullptr, &glowLayers);
                if (spec.drawLines) mesh::AppendEdgeLines(m, list);
            } else {
                // A picture of the thing, not of the editor's state: the
                // surface with no face marked, and its lines, when asked
                // for, all in the one ink.
                const std::vector<uint8_t> none(m.Faces().size(), 0);
                mesh::BuildSurface(m, &none, list, false, uvs, mesh::SurfaceOrder::BySlot, nullptr, nullptr, &glowLayers);
                if (spec.drawLines) mesh::AppendEdgeLines(m, list, false);
            }
            void* texture = svc->renderer->RenderMeshView(list, spec);
            if (checkerTexture) svc->renderer->ReleaseTexture(checkerTexture);
            if (!texture) {
                tLastError = "this renderer has no mesh view yet";
                return JSValue(c, JS_NULL);
            }
            std::string id = svc->textures->RegisterTexture(texture, spec.width, spec.height);
            if (id.empty()) return JSValue(c, JS_NULL);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "textureId", HandOutTexture(c, id));
            JS_SetPropertyStr(c, obj, "width", JS_NewInt32(c, spec.width));
            JS_SetPropertyStr(c, obj, "height", JS_NewInt32(c, spec.height));
            const std::string camJson = "{\"yaw\":" + Num(cam.yaw) + ",\"pitch\":" + Num(cam.pitch) + ",\"distance\":" + Num(cam.distance) +
                                        ",\"fovY\":" + Num(cam.fovY) + ",\"ortho\":" + (cam.ortho ? "true" : "false") + ",\"target\":[" + Num(cam.target[0]) + "," + Num(cam.target[1]) + "," +
                                        Num(cam.target[2]) + "]}";
            ::JSValue camValue = JS_ParseJSON(c, camJson.c_str(), camJson.size(), "<camera>");
            JS_SetPropertyStr(c, obj, "camera", camValue);
            return JSValue(c, obj);
        }));

    // uvLayout(id, { width, height, slots?, lineColor?, lineWidth? }): { textureId,
    // width, height } | null. Add Layout to Picture: the UV outlines alone
    // (of the material slots `slots` numbers; every one without it) on a
    // clear picture of that size, the square 0..1 filling it (v = 1 the
    // top row). An OwnedTexture: the caller releases it.
    ns.SetProperty("uvLayout", runtime.NewFunction("uvLayout",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            MeshEngine* e = EngineArg(c, argc, argv);
            if (!e || !svc || !svc->renderer || !svc->textures || argc < 2) return JSValue(c, JS_NULL);
            json::Value opts;
            if (!ToCoreJson(c, argv[1], opts) || !opts.IsObject()) {
                tLastError = "uvLayout takes { width, height, ... }";
                return JSValue(c, JS_NULL);
            }
            if (!e->Data().HasUVs()) {
                tLastError = "the mesh has no UVs: Unwrap lays them out";
                return JSValue(c, JS_NULL);
            }
            MeshViewSpec spec;
            spec.width = static_cast<int>(opts.NumberOr("width", 0));
            spec.height = static_cast<int>(opts.NumberOr("height", 0));
            if (spec.width < 1 || spec.height < 1 || spec.width > 8192 || spec.height > 8192) {
                tLastError = "uvLayout: width and height are 1 to 8192";
                return JSValue(c, JS_NULL);
            }
            spec.supersample = 2;
            spec.drawLines = true;
            spec.ortho = true;
            spec.lineColor[0] = spec.lineColor[1] = spec.lineColor[2] = 0.0f;
            spec.lineColor[3] = 1.0f;
            Colour(opts, "lineColor", spec.lineColor);
            // One pixel at 1024, wider on a bigger picture so it reads the same.
            const double fallback = std::fmax(1.0, std::fmax(spec.width, spec.height) / 1024.0);
            spec.lineWidth = static_cast<float>(std::fmax(0.5, std::fmin(16.0, opts.NumberOr("lineWidth", fallback))));
            mesh::SlotMask slots = mesh::kAllSlots;
            if (const json::Value* named = opts.Find("slots")) {
                slots = 0;
                if (named->IsArray()) {
                    for (const json::Value& v : named->AsArray()) {
                        const double n = v.IsNumber() ? v.AsNumber() : -1;
                        if (n >= 0 && n < static_cast<double>(mesh::kMaxSlots)) slots |= 1u << static_cast<uint32_t>(n);
                    }
                }
                if (slots == 0) {
                    tLastError = "uvLayout: slots is an array of material slots, 0 or more";
                    return JSValue(c, JS_NULL);
                }
            }
            MeshDrawList list;
            mesh::BuildUVLayoutLines(e->Data(), slots, list);
            mesh::UVLayoutMatrices(spec.view, spec.projection);
            void* texture = svc->renderer->RenderMeshView(list, spec);
            if (!texture) {
                tLastError = "this renderer has no mesh view yet";
                return JSValue(c, JS_NULL);
            }
            std::string id = svc->textures->RegisterTexture(texture, spec.width, spec.height);
            if (id.empty()) return JSValue(c, JS_NULL);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "textureId", HandOutTexture(c, id));
            JS_SetPropertyStr(c, obj, "width", JS_NewInt32(c, spec.width));
            JS_SetPropertyStr(c, obj, "height", JS_NewInt32(c, spec.height));
            return JSValue(c, obj);
        }));

    // bakeData(snapshotId): { textureId, width, height, triangles, mapped,
    // islands, uvNodes, rayNodes, rayTriangles, lo, hi } | null. What a GPU
    // bake reads (mesh/MeshBake.h), as an RGBA32F OwnedTexture. Options
    // { slot, high }: high a snapshot id adds the High's sections (and
    // highTriangles, highNodes, highTris, highShading, highLo, highHi).
    ns.SetProperty("bakeData", runtime.NewFunction("bakeData",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            MeshRegistry* meshes = Meshes(c);
            if (!meshes || !svc || !svc->renderer || !svc->textures || argc < 1 || !JS_IsString(argv[0])) return JSValue(c, JS_NULL);
            const std::shared_ptr<const mesh::MeshData> m = meshes->GetSnapshot(StringArg(c, argv[0]));
            if (!m) {
                tLastError = "bakeData: no such mesh snapshot";
                return JSValue(c, JS_NULL);
            }
            // The parts whose faces the UV tree keeps (a slot's), when given:
            // a list of parts, or { slot } for every part drawn with that
            // material slot (a face's `material` is its part).
            std::vector<int32_t> parts;
            const bool options = argc >= 2 && JS_IsObject(argv[1]) && !JS_IsArray(argv[1]);
            std::shared_ptr<const mesh::MeshData> high;
            bool slotGiven = false;
            if (options) {
                ::JSValue s = JS_GetPropertyStr(c, argv[1], "slot");
                slotGiven = !JS_IsUndefined(s);
                JS_FreeValue(c, s);
                ::JSValue h = JS_GetPropertyStr(c, argv[1], "high");
                const bool highGiven = !JS_IsUndefined(h);
                if (highGiven) high = JS_IsString(h) ? meshes->GetSnapshot(StringArg(c, h)) : nullptr;
                JS_FreeValue(c, h);
                if (highGiven && !high) {
                    tLastError = "bakeData: high is a mesh snapshot";
                    return JSValue(c, JS_NULL);
                }
            }
            const bool someParts = slotGiven || (argc >= 2 && JS_IsArray(argv[1]));
            if (slotGiven) {
                ::JSValue v = JS_GetPropertyStr(c, argv[1], "slot");
                int32_t slot = -1;
                const bool isNumber = JS_IsNumber(v) && JS_ToInt32(c, &slot, v) == 0;
                JS_FreeValue(c, v);
                if (!isNumber || slot < 0) {
                    tLastError = "bakeData: { slot } is a material slot, 0 or more";
                    return JSValue(c, JS_NULL);
                }
                for (const mesh::Face& f : m->Faces()) {
                    if (m->SlotOfPart(f.material) != slot) continue;
                    if (std::find(parts.begin(), parts.end(), static_cast<int32_t>(f.material)) == parts.end()) parts.push_back(f.material);
                }
                if (parts.empty()) {
                    tLastError = "slot " + std::to_string(slot + 1) + " has no faces";
                    return JSValue(c, JS_NULL);
                }
            } else if (someParts) {
                int64_t n = 0;
                JS_GetLength(c, argv[1], &n);
                for (int64_t i = 0; i < n && i < 4096; ++i) {
                    ::JSValue v = JS_GetPropertyUint32(c, argv[1], static_cast<uint32_t>(i));
                    int32_t p = 0;
                    if (JS_ToInt32(c, &p, v) == 0) parts.push_back(p);
                    JS_FreeValue(c, v);
                }
            }
            mesh::BakeData data;
            if (!mesh::BuildBakeData(*m, data, tLastError, someParts ? &parts : nullptr, high.get())) return JSValue(c, JS_NULL);
            void* texture = svc->renderer->CreateTextureFromRGBAFloats(data.texels.data(), data.width, data.height);
            if (!texture) {
                tLastError = "this renderer has no float textures";
                return JSValue(c, JS_NULL);
            }
            const std::string id = svc->textures->RegisterTexture(texture, data.width, data.height);
            if (id.empty()) return JSValue(c, JS_NULL);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "textureId", HandOutTexture(c, id));
            JS_SetPropertyStr(c, obj, "width", JS_NewInt32(c, data.width));
            JS_SetPropertyStr(c, obj, "height", JS_NewInt32(c, data.height));
            JS_SetPropertyStr(c, obj, "triangles", JS_NewInt32(c, data.triangles));
            JS_SetPropertyStr(c, obj, "mapped", JS_NewInt32(c, data.mapped));
            JS_SetPropertyStr(c, obj, "islands", JS_NewInt32(c, data.islands));
            JS_SetPropertyStr(c, obj, "uvNodes", JS_NewInt32(c, data.uvNodes));
            JS_SetPropertyStr(c, obj, "rayNodes", JS_NewInt32(c, data.rayNodes));
            JS_SetPropertyStr(c, obj, "rayTriangles", JS_NewInt32(c, data.rayTriangles));
            ::JSValue lo = JS_NewArray(c), hi = JS_NewArray(c);
            for (uint32_t k = 0; k < 3; ++k) {
                JS_SetPropertyUint32(c, lo, k, JS_NewFloat64(c, data.lo[k]));
                JS_SetPropertyUint32(c, hi, k, JS_NewFloat64(c, data.hi[k]));
            }
            JS_SetPropertyStr(c, obj, "lo", lo);
            JS_SetPropertyStr(c, obj, "hi", hi);
            if (high) {
                JS_SetPropertyStr(c, obj, "highTriangles", JS_NewInt32(c, data.highTriangles));
                JS_SetPropertyStr(c, obj, "highNodes", JS_NewInt32(c, data.highNodes));
                JS_SetPropertyStr(c, obj, "highTris", JS_NewInt32(c, data.highTris));
                JS_SetPropertyStr(c, obj, "highShading", JS_NewInt32(c, data.highShading));
                ::JSValue hlo = JS_NewArray(c), hhi = JS_NewArray(c);
                for (uint32_t k = 0; k < 3; ++k) {
                    JS_SetPropertyUint32(c, hlo, k, JS_NewFloat64(c, data.highLo[k]));
                    JS_SetPropertyUint32(c, hhi, k, JS_NewFloat64(c, data.highHi[k]));
                }
                JS_SetPropertyStr(c, obj, "highLo", hlo);
                JS_SetPropertyStr(c, obj, "highHi", hhi);
            }
            return JSValue(c, obj);
        }));

    // snapshot(id): "mesh_<n>" | null, refcount 1: the Mesh port's value.
    ns.SetProperty("snapshot", runtime.NewFunction("snapshot",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            MeshRegistry* meshes = Meshes(c);
            if (!meshes || argc < 1 || !JS_IsString(argv[0])) return JSValue(c, JS_NULL);
            const std::string id = meshes->Snapshot(StringArg(c, argv[0]));
            if (id.empty()) return JSValue(c, JS_NULL);
            NoteSnapshotRetained(c, id);
            return Str(c, id);
        }));
    ns.SetProperty("retainSnapshot", runtime.NewFunction("retainSnapshot",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            MeshRegistry* meshes = Meshes(c);
            if (!meshes || argc < 1 || !JS_IsString(argv[0])) return Bool(c, false);
            const std::string id = StringArg(c, argv[0]);
            const bool ok = meshes->RetainSnapshot(id);
            if (ok) NoteSnapshotRetained(c, id);
            return Bool(c, ok);
        }));
    ns.SetProperty("releaseSnapshot", runtime.NewFunction("releaseSnapshot",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            MeshRegistry* meshes = Meshes(c);
            if (!meshes || argc < 1 || !JS_IsString(argv[0])) return Bool(c, false);
            const std::string id = StringArg(c, argv[0]);
            const bool ok = meshes->ReleaseSnapshot(id);
            if (ok) NoteSnapshotReleased(c, id);
            return Bool(c, ok);
        }));
    ns.SetProperty("snapshotCount", runtime.NewFunction("snapshotCount",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            MeshRegistry* meshes = Meshes(c);
            return JSValue(c, JS_NewInt32(c, meshes ? static_cast<int32_t>(meshes->SnapshotCount()) : 0));
        }));

    // lastError(): why the last failed call failed ("" if none did)
    ns.SetProperty("lastError", runtime.NewFunction("lastError",
        [](JSContext* c, int, ::JSValue*) -> JSValue { return Str(c, tLastError); }));
    ns.SetProperty("lastNotice", runtime.NewFunction("lastNotice",
        [](JSContext* c, int, ::JSValue*) -> JSValue { return Str(c, tLastNotice); }));

    magerieNS.SetProperty("mesh", std::move(ns));
}

} // namespace magerie
