#include "scripting/bindings/MeshPoseBindings.h"
#include "scripting/bindings/BindingServices.h"
#include "scripting/bindings/MeshModifyBindings.h"
#include "mesh/MeshData.h"
#include "mesh/MeshRegistry.h"
#include "mesh/MeshRig.h"
#include "mesh/anim/Animate.h"
#include "mesh/anim/ClipEdit.h"
#include "mesh/anim/Keys.h"
#include "mesh/anim/LivePose.h"
#include "mesh/anim/Pose.h"
#include "json/Json.h"

#include <cmath>
#include <cstdio>
#include <string>
#include <vector>

namespace magerie::meshbind {

namespace {

using mesh::MeshEngine;

mesh::MeshRegistry* Meshes(JSContext* c) {
    const BindingServices* svc = JSRuntime::Services(c);
    return svc ? svc->meshes : nullptr;
}

std::string num(double v) {
    char buf[32];
    std::snprintf(buf, sizeof buf, "%.9g", v);
    return buf;
}

::JSValue Typed(JSContext* c, const std::vector<double>& data) {
    ::JSValue buffer = JS_NewArrayBufferCopy(c, reinterpret_cast<const uint8_t*>(data.data()), data.size() * sizeof(double));
    ::JSValue args[3] = {buffer, JS_UNDEFINED, JS_UNDEFINED};
    ::JSValue made = JS_NewTypedArray(c, 3, args, JS_TYPED_ARRAY_FLOAT64);
    JS_FreeValue(c, buffer);
    return made;
}

::JSValue Typed(JSContext* c, const std::vector<float>& data) {
    ::JSValue buffer = JS_NewArrayBufferCopy(c, reinterpret_cast<const uint8_t*>(data.data()), data.size() * sizeof(float));
    ::JSValue args[3] = {buffer, JS_UNDEFINED, JS_UNDEFINED};
    ::JSValue made = JS_NewTypedArray(c, 3, args, JS_TYPED_ARRAY_FLOAT32);
    JS_FreeValue(c, buffer);
    return made;
}

// Control values as magerie.mesh.controlPose gives them.
std::string ControlValuesJson(const std::vector<mesh::ControlValue>& values) {
        std::string text = "[";
    for (size_t i = 0; i < values.size(); ++i) {
        const mesh::ControlValue& v = values[i];
        text += (i ? ",{" : "{") + std::string("\"control\":") + json::Quote(v.control) + ",\"move\":[" + num(v.move[0]) + "," + num(v.move[1]) + "," +
                num(v.move[2]) + "],\"turn\":[" + num(v.turn[0]) + "," + num(v.turn[1]) + "," + num(v.turn[2]) + "," + num(v.turn[3]) +
                "],\"roll\":" + num(v.roll) + ",\"rock\":" + num(v.rock) + ",\"toeTap\":" + num(v.toeTap) + ",\"curl\":" + num(v.curl) +
                ",\"spread\":" + num(v.spread) + ",\"ik\":" + (v.ik < 0 ? "null" : v.ik ? "true" : "false") + "}";
    }
    return text + "]";
}


} // namespace

void RegisterPose(JSRuntime& runtime, JSValue& ns) {
    // fitRig(id, sourceId): the joints moved (0: none), or null when refused.
    // A Skeleton node's joints fitted to the body source built (MeshWear.h
    // RunFitRig), with no step.
    ns.SetProperty("fitRig", runtime.NewFunction("fitRig",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            MeshEngine* e = EngineArg(c, argc, argv);
            mesh::MeshRegistry* meshes = Meshes(c);
            if (!e || !meshes || argc < 2 || !JS_IsString(argv[1])) return JSValue(c, JS_NULL);
            MeshEngine* src = meshes->Get(StringArg(c, argv[1]));
            // A body that wears a skeleton: the joints its build made.
            const mesh::Rig* body = src ? (src->Data().BuiltRig() ? src->Data().BuiltRig() : src->Data().GetRig()) : nullptr;
            if (!body || body->joints.empty()) {
                SetLastError("fitRig: the source has no joints");
                return JSValue(c, JS_NULL);
            }
            size_t moved = 0;
            std::string error;
            if (!e->FitRig(*body, moved, error)) {
                SetLastError(error);
                return JSValue(c, JS_NULL);
            }
            if (moved > 0)
                if (const BindingServices* svc = JSRuntime::Services(c)) svc->MarkRenderDirty();
            return JSValue(c, JS_NewInt32(c, static_cast<int32_t>(moved)));
        }));

    // plainControlName(name): a control's or joint's code name as a person
    // reads it ("foot.L.ik" "Left Foot"), the undo labels' words too.
    ns.SetProperty("plainControlName", runtime.NewFunction("plainControlName",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const std::string plain = argc >= 1 && JS_IsString(argv[0]) ? mesh::controls::PlainName(StringArg(c, argv[0])) : std::string();
            return JSValue(c, JS_NewStringLen(c, plain.data(), plain.size()));
        }));

    // livePose(skeletonNodeId): the pose set for it (Float64Array, 16 a
    // joint), null when none.
    ns.SetProperty("livePose", runtime.NewFunction("livePose",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1 || !JS_IsString(argv[0])) return JSValue(c, JS_NULL);
            const mesh::anim::LivePose* pose = mesh::anim::FindLivePose(StringArg(c, argv[0]));
            if (!pose) return JSValue(c, JS_NULL);
            return JSValue(c, Typed(c, pose->world));
        }));

    // keptPose(id): the rig's kept pose (the pose op, its controls solved)
    // with its hold, as world matrices (Float64Array, 16 a joint); null with
    // no rig, or at rest with nothing held.
    ns.SetProperty("keptPose", runtime.NewFunction("keptPose",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            MeshEngine* e = EngineArg(c, argc, argv);
            const auto& rig = e ? e->Data().SharedRig() : nullptr;
            if (!rig || (rig->pose.empty() && rig->controlPose.empty() && rig->hold.empty())) return JSValue(c, JS_NULL);
            std::vector<double> world;
            mesh::anim::KeptWorld(*rig, world);
            return JSValue(c, Typed(c, world));
        }));

    // keyedClips(id): the rig's keyed clips (anim/Keys.h) as [{ name, fps,
    // frames, loop, joints: [{ joint, name, frames, eases }], controls:
    // [{ control, frames, eases }] }]; null with no rig.
    ns.SetProperty("keyedClips", runtime.NewFunction("keyedClips",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            MeshEngine* e = EngineArg(c, argc, argv);
            const mesh::Rig* rig = e ? e->Data().GetRig() : nullptr;
            if (!rig) return JSValue(c, JS_NULL);
            const std::string text = mesh::anim::KeyedClipsJson(*rig);
            return JSValue(c, JS_ParseJSON(c, text.c_str(), text.size(), "<keyedClips>"));
        }));

    // keyedPose(id, clip, frame): the keyed clip's pose at `frame`, its
    // controls solved, as world matrices (Float64Array, 16 a joint); null
    // with no keyed clip of that name.
    ns.SetProperty("keyedPose", runtime.NewFunction("keyedPose",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            MeshEngine* e = EngineArg(c, argc, argv);
            const mesh::Rig* rig = e ? e->Data().GetRig() : nullptr;
            double frame = 0;
            if (!rig || argc < 3 || !JS_IsString(argv[1]) || JS_ToFloat64(c, &frame, argv[2]) != 0 || !std::isfinite(frame)) return JSValue(c, JS_NULL);
            const mesh::KeyedClip* clip = rig->FindKeyed(StringArg(c, argv[1]));
            if (!clip) return JSValue(c, JS_NULL);
            std::vector<mesh::JointPose> pose;
            std::vector<mesh::ControlValue> values;
            mesh::anim::KeyedPoseAt(*clip, frame, pose, values);
            std::vector<double> world;
            mesh::anim::PoseWorld(*rig, mesh::anim::KeptControls(*rig), pose, values, world);
            return JSValue(c, Typed(c, world));
        }));

    // controlPose(id): the kept pose's control values, [{ control, move,
    // turn, roll, rock, toeTap, curl, spread, ik }] (ik null: the control's
    // own default); null with no rig.
    ns.SetProperty("controlPose", runtime.NewFunction("controlPose",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            MeshEngine* e = EngineArg(c, argc, argv);
            const mesh::Rig* rig = e ? e->Data().GetRig() : nullptr;
            if (!rig) return JSValue(c, JS_NULL);
            const std::string text = ControlValuesJson(rig->controlPose);
            return JSValue(c, JS_ParseJSON(c, text.c_str(), text.size(), "<controlPose>"));
        }));

    // keyedValues(id, clip, frame): a keyed clip's control values at
    // `frame`, controlPose's shape (a keyed control's, at rest included);
    // null with no keyed clip of that name.
    ns.SetProperty("keyedValues", runtime.NewFunction("keyedValues",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            MeshEngine* e = EngineArg(c, argc, argv);
            const mesh::Rig* rig = e ? e->Data().GetRig() : nullptr;
            double frame = 0;
            if (!rig || argc < 3 || !JS_IsString(argv[1]) || JS_ToFloat64(c, &frame, argv[2]) != 0 || !std::isfinite(frame)) return JSValue(c, JS_NULL);
            const mesh::KeyedClip* clip = rig->FindKeyed(StringArg(c, argv[1]));
            if (!clip) return JSValue(c, JS_NULL);
            std::vector<mesh::JointPose> pose;
            std::vector<mesh::ControlValue> values;
            mesh::anim::KeyedPoseAt(*clip, frame, pose, values);
            const std::string text = ControlValuesJson(values);
            return JSValue(c, JS_ParseJSON(c, text.c_str(), text.size(), "<keyedValues>"));
        }));

    // poseLayers(id, [{ clip, time, weight?, edits? }]): posed's answer with
    // the clips blended (src/core/mesh/anim/Animate.h): a cross-fade is two
    // layers. clip null or "" is the rest pose. edits changes the clip's edit
    // for this pose only (anim/ClipEdit.h EditOverrides): { layers: { <name>:
    // { weight?, muted? } }, pins?: [{ from, to }] } ([] plays it unretimed).
    // Null with lastError for a clip the mesh has not, a layer it has not or
    // pins the retime op would refuse.
    ns.SetProperty("poseLayers", runtime.NewFunction("poseLayers",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            MeshEngine* e = EngineArg(c, argc, argv);
            json::Value list;
            if (!e || argc < 2 || !ToCoreJson(c, argv[1], list) || !list.IsArray() || list.AsArray().size() > 64) {
                SetLastError("poseLayers takes (id, [{ clip, time, weight? }])");
                return JSValue(c, JS_NULL);
            }
            const mesh::MeshData& m = e->Data();
            const mesh::Rig* rig = m.GetRig();
            std::vector<mesh::anim::ClipLayer> layers;
            // Each layer's overrides; reserved, so the layers' pointers hold.
            std::vector<mesh::anim::EditOverrides> overrides;
            overrides.reserve(list.AsArray().size());
            for (const json::Value& v : list.AsArray()) {
                mesh::anim::ClipLayer layer;
                const std::string name = v.IsObject() ? v.StringOr("clip", "") : "";
                if (!name.empty()) {
                    layer.clip = rig ? rig->FindClip(name) : nullptr;
                    if (!layer.clip) {
                        SetLastError("the mesh has no clip named " + name);
                        return JSValue(c, JS_NULL);
                    }
                }
                layer.time = v.IsObject() ? v.NumberOr("time", 0) : 0;
                layer.weight = v.IsObject() ? v.NumberOr("weight", 1) : 1;
                if (const json::Value* edits = v.IsObject() ? v.Find("edits") : nullptr; edits && layer.clip) {
                    mesh::anim::EditOverrides o;
                    std::string why;
                    if (!mesh::anim::ParseEditOverrides(*edits, *layer.clip, o, why)) {
                        SetLastError("poseLayers: " + why);
                        return JSValue(c, JS_NULL);
                    }
                    overrides.push_back(std::move(o));
                    layer.edits = &overrides.back();
                }
                layers.push_back(layer);
            }
            std::vector<double> world;
            std::vector<float> positions, matrices;
            if (rig) {
                mesh::anim::PoseLayers(*rig, layers.data(), layers.size(), world);
                for (double d : world) matrices.push_back(static_cast<float>(d));
            }
            mesh::anim::SkinInto(m, world, positions);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "positions", Typed(c, positions));
            JS_SetPropertyStr(c, obj, "joints", Typed(c, matrices));
            return JSValue(c, obj);
        }));
}

} // namespace magerie::meshbind
