// The 3D editor viewport's JS surface (elements/MeshViewElement.h;
// declared in js/src/magerie.d.ts as MeshViewElement): the props the
// reconciler sets, the one action callback, and the calls the editor makes
// (Escape's chain, F and A, the camera to keep on leaving, the modeling
// ops and which of them apply).

#include "scripting/bindings/ElementBindingsInternal.h"
#include "scripting/bindings/MeshPoseBindings.h"
#include "scripting/bindings/RuntimeLedger.h"
#include "scripting/JSBoundary.h"
#include "scripting/JSCallSafe.h"
#include "MeshView.h"
#include "mesh/MeshNav.h"

#include <cstring>
#include <functional>
#include <memory>
#include <string>
#include <vector>

namespace magerie {
namespace internal {

namespace {

double NumberOr(JSContext* c, ::JSValue v, double fallback) {
    double out = fallback;
    if (!JS_IsUndefined(v) && !JS_IsNull(v)) JS_ToFloat64(c, &out, v);
    return out;
}

struct ActionCallback {
    JSContext* ctx = nullptr;
    ::JSValue fn = JS_UNDEFINED;
    ~ActionCallback() {
        if (ctx && !JS_IsUndefined(fn)) JS_FreeValue(ctx, fn);
    }
};

std::function<void(const std::string&)> WrapAction(JSContext* c, ::JSValue arg) {
    if (!JS_IsFunction(c, arg)) return nullptr;
    auto data = std::make_shared<ActionCallback>();
    data->ctx = c;
    data->fn = JS_DupValue(c, arg);
    return [data](const std::string& json) {
        ::JSValue payload = JS_ParseJSON(data->ctx, json.c_str(), json.size(), "<mesh-view action>");
        ::JSValue result = SafeJSCall(data->ctx, data->fn, JS_UNDEFINED, 1, &payload, "mesh view action");
        JS_FreeValue(data->ctx, result);
        JS_FreeValue(data->ctx, payload);
    };
}

// [textureId | null, ...] by material slot, "" for none.
std::vector<std::string> SlotTextures(JSContext* c, int argc, ::JSValue* argv) {
    std::vector<std::string> textures;
    if (argc < 1 || !JS_IsArray(argv[0])) return textures;
    int64_t count = 0;
    ::JSValue length = JS_GetPropertyStr(c, argv[0], "length");
    JS_ToInt64(c, &count, length);
    JS_FreeValue(c, length);
    for (int64_t i = 0; i < count && i < kMeshMaxSlots; ++i) {
        ::JSValue item = JS_GetPropertyUint32(c, argv[0], static_cast<uint32_t>(i));
        std::string id;
        if (JS_IsString(item)) {
            if (const char* s = JS_ToCString(c, item)) { id = s; JS_FreeCString(c, s); }
        }
        JS_FreeValue(c, item);
        textures.push_back(std::move(id));
    }
    return textures;
}

std::string StringArg(JSContext* c, int argc, ::JSValue* argv) {
    if (argc < 1) return {};
    const char* s = JS_ToCString(c, argv[0]);
    if (!s) return {};
    std::string out(s);
    JS_FreeCString(c, s);
    return out;
}

double Prop(JSContext* c, ::JSValue obj, const char* name, double fallback) {
    ::JSValue v = JS_GetPropertyStr(c, obj, name);
    const double d = NumberOr(c, v, fallback);
    JS_FreeValue(c, v);
    return d;
}

::JSValue ParsedJson(JSContext* c, const std::string& json) {
    return JS_ParseJSON(c, json.c_str(), json.size(), "<mesh-view>");
}

// A JS list of numbers (the marks' x, y, z each); anything else is none.
std::vector<float> MarkFloats(JSContext* c, ::JSValue list) {
    std::vector<float> out;
    if (!JS_IsArray(list)) return out;
    ::JSValue len = JS_GetPropertyStr(c, list, "length");
    uint32_t n = 0;
    JS_ToUint32(c, &n, len);
    JS_FreeValue(c, len);
    out.reserve(n);
    for (uint32_t i = 0; i < n; ++i) {
        ::JSValue v = JS_GetPropertyUint32(c, list, i);
        out.push_back(static_cast<float>(NumberOr(c, v, 0)));
        JS_FreeValue(c, v);
    }
    return out;
}

} // namespace

void SetupMeshViewElementPrototype(JSContext* ctx, ::JSValue proto, ::JSValue baseProto) {
    JS_SetPrototype(ctx, proto, baseProto);

    JS_SetPropertyStr(ctx, proto, "setMeshId",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            if (auto elem = GetThisMeshViewElement(c, thisVal)) elem->SetMeshId(StringArg(c, argc, argv));
            return JS_DupValue(c, thisVal);
        }, "setMeshId", 1));

    JS_SetPropertyStr(ctx, proto, "setMode",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            if (auto elem = GetThisMeshViewElement(c, thisVal)) {
                const std::string m = StringArg(c, argc, argv);
                elem->SetMode(m == "vertex" ? mesh::EditMode::Vertex : m == "edge" ? mesh::EditMode::Edge
                              : m == "face" ? mesh::EditMode::Face : mesh::EditMode::Object);
            }
            return JS_DupValue(c, thisVal);
        }, "setMode", 1));

    JS_SetPropertyStr(ctx, proto, "setTool",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            if (auto elem = GetThisMeshViewElement(c, thisVal)) {
                const std::string t = StringArg(c, argc, argv);
                elem->SetTool(t == "move" ? mesh::GizmoTool::Move : t == "rotate" ? mesh::GizmoTool::Rotate
                              : t == "scale" ? mesh::GizmoTool::Scale : mesh::GizmoTool::Select);
            }
            return JS_DupValue(c, thisVal);
        }, "setTool", 1));

    JS_SetPropertyStr(ctx, proto, "setXray",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            if (auto elem = GetThisMeshViewElement(c, thisVal)) elem->SetXray(argc > 0 && JS_ToBool(c, argv[0]) > 0);
            return JS_DupValue(c, thisVal);
        }, "setXray", 1));

    JS_SetPropertyStr(ctx, proto, "setSnap",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            if (auto elem = GetThisMeshViewElement(c, thisVal)) {
                const std::string s = StringArg(c, argc, argv);
                elem->SetSnap(s == "grid" ? mesh::GizmoSnap::Grid : s == "vertex" ? mesh::GizmoSnap::Vertex
                              : s == "edge" ? mesh::GizmoSnap::Edge : mesh::GizmoSnap::None);
            }
            return JS_DupValue(c, thisVal);
        }, "setSnap", 1));

    // turnTo("x" | "-x" | "y" | "-y" | "z" | "-z"): as a click on that
    // disc of the view cube; "cube", a click on its centre.
    JS_SetPropertyStr(ctx, proto, "turnTo",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisMeshViewElement(c, thisVal);
            return JS_NewBool(c, elem && elem->TurnTo(StringArg(c, argc, argv)));
        }, "turnTo", 1));

    // framePlane("front" | "side" | "top"): frame that plane and the mesh
    // when the plane first shows.
    JS_SetPropertyStr(ctx, proto, "framePlane",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            if (auto elem = GetThisMeshViewElement(c, thisVal)) {
                const std::string s = StringArg(c, argc, argv);
                const int v = s == "front" ? 0 : s == "side" ? 1 : s == "top" ? 2 : -1;
                if (v >= 0) elem->FramePlane(v);
            }
            return JS_DupValue(c, thisVal);
        }, "framePlane", 1));

    // setSymmetry("x" | "y" | "z" | "none"): moves and ops mirrored across
    // that axis's plane.
    JS_SetPropertyStr(ctx, proto, "setSymmetry",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            if (auto elem = GetThisMeshViewElement(c, thisVal)) elem->SetSymmetry(mesh::SymmetryAxisOf(StringArg(c, argc, argv)));
            return JS_DupValue(c, thisVal);
        }, "setSymmetry", 1));

    // The Skeleton editor: setSkeleton(meshId | ""), the skeleton whose
    // joints draw over this view's mesh and take the left button;
    // setJointTool(on), a click on the glass adds a joint; selectJoints(ids)
    // and selectedJoints(), the joint selection by id.
    JS_SetPropertyStr(ctx, proto, "setSkeleton",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            if (auto elem = GetThisMeshViewElement(c, thisVal)) elem->SetSkeleton(StringArg(c, argc, argv));
            return JS_DupValue(c, thisVal);
        }, "setSkeleton", 1));

    JS_SetPropertyStr(ctx, proto, "setJointTool",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            if (auto elem = GetThisMeshViewElement(c, thisVal)) elem->SetJointTool(argc > 0 && JS_ToBool(c, argv[0]) > 0);
            return JS_DupValue(c, thisVal);
        }, "setJointTool", 1));

    // The Skeleton editor's Animate view: setPosing(on), setSkeletonNode(id),
    // setControlDefaults(controls), a template's by joint name, and
    // setHiddenGroups(groups), the control groups not drawn.
    JS_SetPropertyStr(ctx, proto, "setPosing",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            if (auto elem = GetThisMeshViewElement(c, thisVal)) elem->SetPosing(argc > 0 && JS_ToBool(c, argv[0]) > 0);
            return JS_DupValue(c, thisVal);
        }, "setPosing", 1));
    JS_SetPropertyStr(ctx, proto, "setSkeletonNode",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            if (auto elem = GetThisMeshViewElement(c, thisVal)) elem->SetSkeletonNode(StringArg(c, argc, argv));
            return JS_DupValue(c, thisVal);
        }, "setSkeletonNode", 1));
    JS_SetPropertyStr(ctx, proto, "setControlDefaults",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisMeshViewElement(c, thisVal);
            if (!elem) return JS_DupValue(c, thisVal);
            std::string json;
            if (argc > 0 && JS_IsArray(argv[0])) {
                ::JSValue text = JS_JSONStringify(c, argv[0], JS_UNDEFINED, JS_UNDEFINED);
                if (JS_IsException(text)) {
                    JS_FreeValue(c, JS_GetException(c));
                } else {
                    if (const char* s = JS_ToCString(c, text)) {
                        json = s;
                        JS_FreeCString(c, s);
                    }
                    JS_FreeValue(c, text);
                }
            }
            elem->SetControlDefaults(json);
            return JS_DupValue(c, thisVal);
        }, "setControlDefaults", 1));
    JS_SetPropertyStr(ctx, proto, "setHiddenGroups",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisMeshViewElement(c, thisVal);
            if (!elem) return JS_DupValue(c, thisVal);
            std::vector<std::string> groups;
            if (argc > 0 && JS_IsArray(argv[0])) {
                ::JSValue len = JS_GetPropertyStr(c, argv[0], "length");
                uint32_t n = 0;
                JS_ToUint32(c, &n, len);
                JS_FreeValue(c, len);
                for (uint32_t i = 0; i < n; ++i) {
                    ::JSValue v = JS_GetPropertyUint32(c, argv[0], i);
                    if (const char* s = JS_ToCString(c, v)) {
                        groups.emplace_back(s);
                        JS_FreeCString(c, s);
                    }
                    JS_FreeValue(c, v);
                }
            }
            elem->SetHiddenGroups(std::move(groups));
            return JS_DupValue(c, thisVal);
        }, "setHiddenGroups", 1));

    // setOverlaySize("world" | "screen"): the Skeleton overlays sized with
    // the body or in fixed px.
    JS_SetPropertyStr(ctx, proto, "setOverlaySize",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            if (auto elem = GetThisMeshViewElement(c, thisVal)) elem->SetOverlayWorld(StringArg(c, argc, argv) != "screen");
            return JS_DupValue(c, thisVal);
        }, "setOverlaySize", 1));

    // setOverlayScale(n): the user's size for the Skeleton overlays (line
    // widths, joint dots, IK handles), 0.5 to 3, 1 as designed.
    JS_SetPropertyStr(ctx, proto, "setOverlayScale",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            double mul = 1;
            if (argc > 0 && JS_IsNumber(argv[0])) JS_ToFloat64(c, &mul, argv[0]);
            if (auto elem = GetThisMeshViewElement(c, thisVal)) elem->SetOverlayMul(mul);
            return JS_DupValue(c, thisVal);
        }, "setOverlayScale", 1));

    // setFrameInsets(top, bottom): chrome over the view's top and bottom this
    // tall, in points; F and A frame in the height between.
    JS_SetPropertyStr(ctx, proto, "setFrameInsets",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            double top = 0, bottom = 0;
            if (argc > 0 && JS_IsNumber(argv[0])) JS_ToFloat64(c, &top, argv[0]);
            if (argc > 1 && JS_IsNumber(argv[1])) JS_ToFloat64(c, &bottom, argv[1]);
            if (auto elem = GetThisMeshViewElement(c, thisVal)) elem->SetFrameInsets(top, bottom);
            return JS_DupValue(c, thisVal);
        }, "setFrameInsets", 2));

    // Show Joints: the view's own mesh's rig drawn over it, read-only; a
    // selected joint bends with the Rotate gizmo (a pose shown, never kept).
    JS_SetPropertyStr(ctx, proto, "setShowJoints",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            if (auto elem = GetThisMeshViewElement(c, thisVal)) elem->SetShowJoints(argc > 0 && JS_ToBool(c, argv[0]) > 0);
            return JS_DupValue(c, thisVal);
        }, "setShowJoints", 1));

    JS_SetPropertyStr(ctx, proto, "selectJoints",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisMeshViewElement(c, thisVal);
            if (!elem) return JS_UNDEFINED;
            std::vector<uint32_t> ids;
            if (argc > 0 && JS_IsArray(argv[0])) {
                ::JSValue len = JS_GetPropertyStr(c, argv[0], "length");
                uint32_t n = 0;
                JS_ToUint32(c, &n, len);
                JS_FreeValue(c, len);
                for (uint32_t i = 0; i < n; ++i) {
                    ::JSValue v = JS_GetPropertyUint32(c, argv[0], i);
                    uint32_t id = 0;
                    if (JS_ToUint32(c, &id, v) == 0 && id) ids.push_back(id);
                    JS_FreeValue(c, v);
                }
            }
            elem->SelectJoints(ids);
            return JS_UNDEFINED;
        }, "selectJoints", 1));

    JS_SetPropertyStr(ctx, proto, "selectedJoints",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            ::JSValue arr = JS_NewArray(c);
            if (auto elem = GetThisMeshViewElement(c, thisVal)) {
                uint32_t i = 0;
                for (uint32_t id : elem->SelectedJoints()) JS_SetPropertyUint32(c, arr, i++, JS_NewUint32(c, id));
            }
            return arr;
        }, "selectedJoints", 0));

    // Animate: pickControl(name | ""), pickedControl(), the picked IK, pole
    // or curl control; poseControl(entry | null, commit), a control's values
    // live over the kept ones (a slider), kept as one pose op on commit.
    JS_SetPropertyStr(ctx, proto, "pickControl",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            if (auto elem = GetThisMeshViewElement(c, thisVal)) elem->PickControl(StringArg(c, argc, argv));
            return JS_UNDEFINED;
        }, "pickControl", 1));
    JS_SetPropertyStr(ctx, proto, "pickedControl",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            auto elem = GetThisMeshViewElement(c, thisVal);
            return JS_NewString(c, elem ? elem->PickedControl().c_str() : "");
        }, "pickedControl", 0));
    JS_SetPropertyStr(ctx, proto, "poseControl",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisMeshViewElement(c, thisVal);
            if (!elem) return JS_UNDEFINED;
            std::string json;
            if (argc > 0 && JS_IsObject(argv[0])) {
                ::JSValue text = JS_JSONStringify(c, argv[0], JS_UNDEFINED, JS_UNDEFINED);
                if (JS_IsException(text)) {
                    JS_FreeValue(c, JS_GetException(c));
                } else {
                    if (const char* s = JS_ToCString(c, text)) {
                        json = s;
                        JS_FreeCString(c, s);
                    }
                    JS_FreeValue(c, text);
                }
            }
            elem->PoseControl(json, argc > 1 && JS_ToBool(c, argv[1]) > 0);
            return JS_UNDEFINED;
        }, "poseControl", 2));
    // Animate: editClip(name | null, frame, layer?), the clip shown at
    // `frame`; a keyed clip (anim/Keys.h) a drag keys there, or with `layer`
    // that edit layer of any clip (anim/ClipEdit.h); null: the kept pose.
    JS_SetPropertyStr(ctx, proto, "editClip",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisMeshViewElement(c, thisVal);
            if (!elem) return JS_UNDEFINED;
            double frame = 0;
            if (argc > 1) JS_ToFloat64(c, &frame, argv[1]);
            std::string layer;
            if (argc > 2 && JS_IsString(argv[2])) {
                if (const char* s = JS_ToCString(c, argv[2])) {
                    layer = s;
                    JS_FreeCString(c, s);
                }
            }
            elem->SetEditClip(argc > 0 && JS_IsString(argv[0]) ? StringArg(c, argc, argv) : std::string(), frame, layer);
            return JS_UNDEFINED;
        }, "editClip", 3));
    // setSoftSelect({ on, radius, falloff, connected }): soft selection
    // (MeshShaping.h) over the drags and Shrink/Fatten.
    JS_SetPropertyStr(ctx, proto, "setSoftSelect",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisMeshViewElement(c, thisVal);
            if (!elem || argc < 1 || !JS_IsObject(argv[0])) return JS_DupValue(c, thisVal);
            mesh::SoftSelect soft;
            ::JSValue on = JS_GetPropertyStr(c, argv[0], "on");
            soft.on = JS_ToBool(c, on) > 0;
            JS_FreeValue(c, on);
            soft.radius = Prop(c, argv[0], "radius", soft.radius);
            ::JSValue falloff = JS_GetPropertyStr(c, argv[0], "falloff");
            if (const char* f = JS_IsString(falloff) ? JS_ToCString(c, falloff) : nullptr) {
                mesh::FalloffOf(f, soft.falloff);
                JS_FreeCString(c, f);
            }
            JS_FreeValue(c, falloff);
            ::JSValue connected = JS_GetPropertyStr(c, argv[0], "connected");
            soft.connected = JS_ToBool(c, connected) > 0;
            JS_FreeValue(c, connected);
            elem->SetSoftSelect(soft);
            return JS_DupValue(c, thisVal);
        }, "setSoftSelect", 1));

    // setWeightBrush({ on, mode, radius, strength, value }): the weight
    // brush (docs/design/3d-weight-brush.md 3); radius in points on screen.
    JS_SetPropertyStr(ctx, proto, "setWeightBrush",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisMeshViewElement(c, thisVal);
            if (!elem || argc < 1 || !JS_IsObject(argv[0])) return JS_DupValue(c, thisVal);
            MeshViewElement::WeightBrushSpec spec;
            ::JSValue on = JS_GetPropertyStr(c, argv[0], "on");
            spec.on = JS_ToBool(c, on) > 0;
            JS_FreeValue(c, on);
            ::JSValue mode = JS_GetPropertyStr(c, argv[0], "mode");
            if (const char* m = JS_IsString(mode) ? JS_ToCString(c, mode) : nullptr) {
                const std::string s = m;
                JS_FreeCString(c, m);
                spec.mode = s == "subtract" ? mesh::WeightBrush::Subtract : s == "replace" ? mesh::WeightBrush::Replace
                          : s == "smooth" ? mesh::WeightBrush::Smooth : mesh::WeightBrush::Add;
            }
            JS_FreeValue(c, mode);
            spec.radius = Prop(c, argv[0], "radius", spec.radius);
            spec.strength = static_cast<float>(Prop(c, argv[0], "strength", spec.strength));
            spec.value = static_cast<float>(Prop(c, argv[0], "value", spec.value));
            elem->SetWeightBrush(spec);
            return JS_DupValue(c, thisVal);
        }, "setWeightBrush", 1));

    // setOrientation("global" | "normal" | "custom"): the gizmo's axes.
    JS_SetPropertyStr(ctx, proto, "setOrientation",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            if (auto elem = GetThisMeshViewElement(c, thisVal)) {
                const std::string s = StringArg(c, argc, argv);
                elem->SetOrientation(s == "normal" ? 1 : s == "custom" ? 2 : 0);
            }
            return JS_DupValue(c, thisVal);
        }, "setOrientation", 1));

    // setCustomOrientation(): keeps the selection's frame as Custom and
    // turns to it; false with nothing selected.
    JS_SetPropertyStr(ctx, proto, "setCustomOrientation",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            auto elem = GetThisMeshViewElement(c, thisVal);
            return JS_NewBool(c, elem && elem->SetCustomOrientation());
        }, "setCustomOrientation", 0));

    // setMarks([x, y, z, ...]): a dot at each place over the mesh, never
    // picked (Pose Check's faults); none clears them. setKeptMarks: a
    // smaller amber dot at each (the faults the body had before a conform).
    JS_SetPropertyStr(ctx, proto, "setMarks",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            if (auto elem = GetThisMeshViewElement(c, thisVal)) elem->SetMarks(argc > 0 ? MarkFloats(c, argv[0]) : std::vector<float>{});
            return JS_DupValue(c, thisVal);
        }, "setMarks", 1));
    JS_SetPropertyStr(ctx, proto, "setKeptMarks",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            if (auto elem = GetThisMeshViewElement(c, thisVal)) elem->SetKeptMarks(argc > 0 ? MarkFloats(c, argv[0]) : std::vector<float>{});
            return JS_DupValue(c, thisVal);
        }, "setKeptMarks", 1));

    // setPlanes([{ texture, view: "front" | "side" | "top", height, across,
    // up, opacity, flip }]): the image planes, each picture by its
    // TextureRegistry id. An empty list or none clears them.
    JS_SetPropertyStr(ctx, proto, "setPlanes",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisMeshViewElement(c, thisVal);
            if (!elem) return JS_DupValue(c, thisVal);
            std::vector<MeshViewElement::PlaneSlot> planes;
            if (argc > 0 && JS_IsArray(argv[0])) {
                ::JSValue lenV = JS_GetPropertyStr(c, argv[0], "length");
                uint32_t len = 0;
                JS_ToUint32(c, &len, lenV);
                JS_FreeValue(c, lenV);
                for (uint32_t i = 0; i < len && i < 16; ++i) {
                    ::JSValue item = JS_GetPropertyUint32(c, argv[0], i);
                    if (JS_IsObject(item)) {
                        MeshViewElement::PlaneSlot slot;
                        ::JSValue tex = JS_GetPropertyStr(c, item, "texture");
                        ::JSValue view = JS_GetPropertyStr(c, item, "view");
                        if (const char* s = JS_ToCString(c, tex)) { slot.texture = s; JS_FreeCString(c, s); }
                        if (const char* s = JS_ToCString(c, view)) {
                            slot.plane.view = std::strcmp(s, "side") == 0 ? mesh::PlaneView::Side
                                            : std::strcmp(s, "top") == 0 ? mesh::PlaneView::Top : mesh::PlaneView::Front;
                            JS_FreeCString(c, s);
                        }
                        JS_FreeValue(c, tex);
                        JS_FreeValue(c, view);
                        slot.plane.height = Prop(c, item, "height", slot.plane.height);
                        slot.plane.across = Prop(c, item, "across", 0);
                        slot.plane.up = Prop(c, item, "up", 0);
                        slot.plane.opacity = Prop(c, item, "opacity", slot.plane.opacity);
                        ::JSValue flip = JS_GetPropertyStr(c, item, "flip");
                        slot.plane.flip = JS_ToBool(c, flip) > 0;
                        JS_FreeValue(c, flip);
                        if (!slot.texture.empty()) planes.push_back(std::move(slot));
                    }
                    JS_FreeValue(c, item);
                }
            }
            elem->SetPlanes(std::move(planes));
            return JS_DupValue(c, thisVal);
        }, "setPlanes", 1));

    // setAlbedo(textureId | null): the material's picture on the surface,
    // wherever the mesh has UVs. Empty or null: the plain surface.
    JS_SetPropertyStr(ctx, proto, "setAlbedo",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisMeshViewElement(c, thisVal);
            if (!elem) return JS_DupValue(c, thisVal);
            std::string texture;
            if (argc > 0 && JS_IsString(argv[0])) {
                if (const char* s = JS_ToCString(c, argv[0])) { texture = s; JS_FreeCString(c, s); }
            }
            elem->SetAlbedo(texture);
            return JS_DupValue(c, thisVal);
        }, "setAlbedo", 1));

    // setSlotAlbedos([textureId | null, ...]): each further material slot's
    // picture, by slot (index 0 is setAlbedo's).
    JS_SetPropertyStr(ctx, proto, "setSlotAlbedos",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisMeshViewElement(c, thisVal);
            if (elem) elem->SetSlotAlbedos(SlotTextures(c, argc, argv));
            return JS_DupValue(c, thisVal);
        }, "setSlotAlbedos", 1));

    // setSlotGlows([textureId | null, ...]): the light each material slot
    // gives off, by slot, slot 0's first.
    JS_SetPropertyStr(ctx, proto, "setSlotGlows",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisMeshViewElement(c, thisVal);
            if (elem) elem->SetSlotGlows(SlotTextures(c, argc, argv));
            return JS_DupValue(c, thisVal);
        }, "setSlotGlows", 1));

    // setLiveCanvas(canvasId | null): the canvas the albedo is painted on;
    // its live output shows while a stroke is ahead of the settled albedo.
    JS_SetPropertyStr(ctx, proto, "setLiveCanvas",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisMeshViewElement(c, thisVal);
            if (!elem) return JS_DupValue(c, thisVal);
            std::string id;
            if (argc > 0 && JS_IsString(argv[0])) {
                if (const char* s = JS_ToCString(c, argv[0])) { id = s; JS_FreeCString(c, s); }
            }
            elem->SetLiveCanvas(id);
            return JS_DupValue(c, thisVal);
        }, "setLiveCanvas", 1));

    // setPlayback({ clip, playing?, speed?, loop?, range?: [start, end] |
    // null, time? } | null): the view's mesh playing one of its clips, a pose
    // shown and never kept (MeshViewElementPlay.cpp); time scrubs there; null
    // (or a clip the mesh lacks) stops and goes back to rest.
    JS_SetPropertyStr(ctx, proto, "setPlayback",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisMeshViewElement(c, thisVal);
            if (!elem) return JS_DupValue(c, thisVal);
            if (argc < 1 || !JS_IsObject(argv[0])) {
                elem->SetPlayback(nullptr);
                return JS_DupValue(c, thisVal);
            }
            MeshViewElement::Playback p;
            const auto number = [&](::JSValue v, double& out) {
                if (JS_IsNumber(v)) JS_ToFloat64(c, &out, v);
                JS_FreeValue(c, v);
            };
            ::JSValue clip = JS_GetPropertyStr(c, argv[0], "clip");
            if (JS_IsString(clip)) {
                if (const char* str = JS_ToCString(c, clip)) { p.clip = str; JS_FreeCString(c, str); }
            }
            JS_FreeValue(c, clip);
            ::JSValue playing = JS_GetPropertyStr(c, argv[0], "playing");
            p.playing = JS_ToBool(c, playing) > 0;
            JS_FreeValue(c, playing);
            ::JSValue loop = JS_GetPropertyStr(c, argv[0], "loop");
            if (!JS_IsUndefined(loop)) p.loop = JS_ToBool(c, loop) > 0;
            JS_FreeValue(c, loop);
            number(JS_GetPropertyStr(c, argv[0], "speed"), p.speed);
            ::JSValue time = JS_GetPropertyStr(c, argv[0], "time");
            if (JS_IsNumber(time)) {
                p.setTime = true;
                JS_ToFloat64(c, &p.time, time);
            }
            JS_FreeValue(c, time);
            ::JSValue range = JS_GetPropertyStr(c, argv[0], "range");
            if (JS_IsArray(range)) {
                number(JS_GetPropertyUint32(c, range, 0), p.rangeStart);
                number(JS_GetPropertyUint32(c, range, 1), p.rangeEnd);
            }
            JS_FreeValue(c, range);
            elem->SetPlayback(&p);
            return JS_DupValue(c, thisVal);
        }, "setPlayback", 1));

    // stepPlayback(frames): a frame forward (1) or back (-1), and pause.
    JS_SetPropertyStr(ctx, proto, "stepPlayback",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisMeshViewElement(c, thisVal);
            int32_t frames = 1;
            if (argc > 0 && JS_IsNumber(argv[0])) JS_ToInt32(c, &frames, argv[0]);
            if (elem) elem->StepPlayback(frames);
            return JS_DupValue(c, thisVal);
        }, "stepPlayback", 1));

    // setShading("lit" | "unlit" | "value"); anything else is Lit.
    JS_SetPropertyStr(ctx, proto, "setShading",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisMeshViewElement(c, thisVal);
            if (!elem) return JS_DupValue(c, thisVal);
            std::string word;
            if (argc > 0 && JS_IsString(argv[0])) {
                if (const char* s = JS_ToCString(c, argv[0])) { word = s; JS_FreeCString(c, s); }
            }
            elem->SetShading(MeshShadingFromWord(word));
            return JS_DupValue(c, thisVal);
        }, "setShading", 1));

    // setLight({ sunDirection, sunColor, ambient, lightFirst? } | null): a
    // chosen light under Lit; null, the editor's. A light that is not one
    // throws.
    JS_SetPropertyStr(ctx, proto, "setLight",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisMeshViewElement(c, thisVal);
            if (!elem) return JS_DupValue(c, thisVal);
            MeshSceneLight light;
            if (argc > 0 && !JS_IsNull(argv[0]) && !JS_IsUndefined(argv[0])) {
                std::string error;
                if (!meshbind::LightArg(c, argv[0], light, error)) return JS_ThrowTypeError(c, "setLight: %s", error.c_str());
            }
            elem->SetLight(light);
            return JS_DupValue(c, thisVal);
        }, "setLight", 1));

    JS_SetPropertyStr(ctx, proto, "setPixels",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            if (auto elem = GetThisMeshViewElement(c, thisVal)) elem->SetPixels(argc > 0 && JS_ToBool(c, argv[0]) > 0);
            return JS_DupValue(c, thisVal);
        }, "setPixels", 1));

    JS_SetPropertyStr(ctx, proto, "setGrid",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            if (auto elem = GetThisMeshViewElement(c, thisVal)) elem->SetGrid(argc < 1 || JS_ToBool(c, argv[0]) > 0);
            return JS_DupValue(c, thisVal);
        }, "setGrid", 1));

    JS_SetPropertyStr(ctx, proto, "setBare",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            if (auto elem = GetThisMeshViewElement(c, thisVal)) elem->SetBare(argc > 0 && JS_ToBool(c, argv[0]) > 0);
            return JS_DupValue(c, thisVal);
        }, "setBare", 1));

    JS_SetPropertyStr(ctx, proto, "setUVView",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            if (auto elem = GetThisMeshViewElement(c, thisVal)) elem->SetUVView(argc > 0 && JS_ToBool(c, argv[0]) > 0);
            return JS_DupValue(c, thisVal);
        }, "setUVView", 1));

    // setUVSlots([slot, ...] | null): the material slots the UV Editor
    // shows; null every one.
    JS_SetPropertyStr(ctx, proto, "setUVSlots",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisMeshViewElement(c, thisVal);
            if (!elem) return JS_DupValue(c, thisVal);
            mesh::SlotMask slots = mesh::kAllSlots;
            if (argc > 0 && JS_IsArray(argv[0])) {
                slots = 0;
                int64_t count = 0;
                JS_GetLength(c, argv[0], &count);
                for (int64_t i = 0; i < count && i < static_cast<int64_t>(mesh::kMaxSlots); ++i) {
                    ::JSValue item = JS_GetPropertyUint32(c, argv[0], static_cast<uint32_t>(i));
                    int32_t slot = -1;
                    if (JS_IsNumber(item)) JS_ToInt32(c, &slot, item);
                    JS_FreeValue(c, item);
                    if (slot >= 0 && slot < static_cast<int32_t>(mesh::kMaxSlots)) slots |= 1u << slot;
                }
            }
            elem->SetUVSlots(slots);
            return JS_DupValue(c, thisVal);
        }, "setUVSlots", 1));

    JS_SetPropertyStr(ctx, proto, "setMeshRevision",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            if (auto elem = GetThisMeshViewElement(c, thisVal)) elem->SetMeshRevision(argc > 0 ? NumberOr(c, argv[0], 0) : 0);
            return JS_DupValue(c, thisVal);
        }, "setMeshRevision", 1));

    // setCamera({ yaw, pitch, distance, fovY, ortho, target: [x, y, z] }); members
    // left out keep the viewport's current camera.
    JS_SetPropertyStr(ctx, proto, "setCamera",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisMeshViewElement(c, thisVal);
            if (!elem || argc < 1 || !JS_IsObject(argv[0])) return JS_DupValue(c, thisVal);
            mesh::OrbitCamera cam = elem->GetCamera();
            cam.yaw = Prop(c, argv[0], "yaw", cam.yaw);
            cam.pitch = Prop(c, argv[0], "pitch", cam.pitch);
            cam.distance = Prop(c, argv[0], "distance", cam.distance);
            cam.fovY = Prop(c, argv[0], "fovY", cam.fovY);
            ::JSValue ortho = JS_GetPropertyStr(c, argv[0], "ortho");
            if (JS_IsBool(ortho)) cam.ortho = JS_ToBool(c, ortho) > 0;
            JS_FreeValue(c, ortho);
            ::JSValue t = JS_GetPropertyStr(c, argv[0], "target");
            if (JS_IsArray(t)) {
                for (uint32_t k = 0; k < 3; ++k) {
                    ::JSValue e = JS_GetPropertyUint32(c, t, k);
                    cam.target[k] = NumberOr(c, e, cam.target[k]);
                    JS_FreeValue(c, e);
                }
            }
            JS_FreeValue(c, t);
            elem->SetCamera(cam);
            return JS_DupValue(c, thisVal);
        }, "setCamera", 1));

    // Paint on the model (docs/design/3d-paint-on-model.md).
    JS_SetPropertyStr(ctx, proto, "setPaintMode",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            if (auto elem = GetThisMeshViewElement(c, thisVal)) elem->SetPaintMode(argc > 0 && JS_ToBool(c, argv[0]) > 0);
            return JS_DupValue(c, thisVal);
        }, "setPaintMode", 1));

    JS_SetPropertyStr(ctx, proto, "localPoint",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisMeshViewElement(c, thisVal);
            if (!elem || argc < 2) return JS_NULL;
            double x = 0, y = 0, lx = 0, ly = 0;
            JS_ToFloat64(c, &x, argv[0]);
            JS_ToFloat64(c, &y, argv[1]);
            elem->LocalPoint(static_cast<float>(x), static_cast<float>(y), lx, ly);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "x", JS_NewFloat64(c, lx));
            JS_SetPropertyStr(c, obj, "y", JS_NewFloat64(c, ly));
            return obj;
        }, "localPoint", 2));

    JS_SetPropertyStr(ctx, proto, "surfaceAt",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisMeshViewElement(c, thisVal);
            if (!elem || argc < 2) return JS_NULL;
            double x = 0, y = 0;
            JS_ToFloat64(c, &x, argv[0]);
            JS_ToFloat64(c, &y, argv[1]);
            MeshViewElement::SurfaceHit hit;
            if (!elem->SurfaceAt(x, y, hit)) return JS_NULL;
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "face", JS_NewInt32(c, hit.face));
            JS_SetPropertyStr(c, obj, "part", JS_NewInt32(c, hit.part));
            JS_SetPropertyStr(c, obj, "u", JS_NewFloat64(c, hit.u));
            JS_SetPropertyStr(c, obj, "v", JS_NewFloat64(c, hit.v));
            JS_SetPropertyStr(c, obj, "pixelsPerUV", JS_NewFloat64(c, hit.pixelsPerUV));
            JS_SetPropertyStr(c, obj, "mapped", JS_NewBool(c, hit.mapped));
            return obj;
        }, "surfaceAt", 2));

    // strokeFaces([x, y, ...], loop) -> { faces, parts, cells, uv }: the ids of
    // the faces a stroke over the view is on, each one's part and cell count.
    JS_SetPropertyStr(ctx, proto, "strokeFaces",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisMeshViewElement(c, thisVal);
            if (!elem || argc < 1 || !JS_IsArray(argv[0])) return JS_NULL;
            ::JSValue length = JS_GetPropertyStr(c, argv[0], "length");
            const uint32_t n = static_cast<uint32_t>(NumberOr(c, length, 0));
            JS_FreeValue(c, length);
            std::vector<double> points;
            points.reserve(n);
            for (uint32_t i = 0; i < n; ++i) {
                ::JSValue v = JS_GetPropertyUint32(c, argv[0], i);
                points.push_back(NumberOr(c, v, 0));
                JS_FreeValue(c, v);
            }
            const auto hit = elem->FacesUnder(points, argc > 1 && JS_ToBool(c, argv[1]) > 0);
            if (!hit.body) return JS_NULL;
            ::JSValue faces = JS_NewArray(c), parts = JS_NewArray(c), cells = JS_NewArray(c);
            uint32_t i = 0;
            for (const mesh::StrokeFace& s : hit.faces) {
                const mesh::Face& f = hit.body->Faces()[static_cast<size_t>(s.face)];
                JS_SetPropertyUint32(c, faces, i, JS_NewUint32(c, f.id));
                JS_SetPropertyUint32(c, parts, i, JS_NewInt32(c, f.material));
                JS_SetPropertyUint32(c, cells, i, JS_NewInt32(c, s.cells));
                ++i;
            }
            ::JSValue uv = JS_NULL;
            if (hit.flat) {
                uv = JS_NewArray(c);
                for (uint32_t k = 0; k < 4; ++k) JS_SetPropertyUint32(c, uv, k, JS_NewFloat64(c, hit.uv[k]));
            }
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "faces", faces);
            JS_SetPropertyStr(c, obj, "parts", parts);
            JS_SetPropertyStr(c, obj, "cells", cells);
            JS_SetPropertyStr(c, obj, "uv", uv);
            return obj;
        }, "strokeFaces", 2));

    JS_SetPropertyStr(ctx, proto, "paintCamera",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            auto elem = GetThisMeshViewElement(c, thisVal);
            if (!elem) return JS_NULL;
            const mesh::PickView v = elem->PaintView();
            const mesh::CameraBasis b = mesh::BasisOf(v.camera);
            auto vec = [c](const double* d) {
                ::JSValue a = JS_NewArray(c);
                for (uint32_t k = 0; k < 3; ++k) JS_SetPropertyUint32(c, a, k, JS_NewFloat64(c, d[k]));
                return a;
            };
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "eye", vec(b.eye));
            JS_SetPropertyStr(c, obj, "forward", vec(b.forward));
            JS_SetPropertyStr(c, obj, "right", vec(b.right));
            JS_SetPropertyStr(c, obj, "up", vec(b.up));
            JS_SetPropertyStr(c, obj, "tanHalfY", JS_NewFloat64(c, mesh::TanHalfFov(v.camera.fovY)));
            JS_SetPropertyStr(c, obj, "distance", JS_NewFloat64(c, v.camera.distance));
            JS_SetPropertyStr(c, obj, "ortho", JS_NewBool(c, v.camera.ortho));
            JS_SetPropertyStr(c, obj, "width", JS_NewFloat64(c, v.width));
            JS_SetPropertyStr(c, obj, "height", JS_NewFloat64(c, v.height));
            return obj;
        }, "paintCamera", 0));

    JS_SetPropertyStr(ctx, proto, "paintPose",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            auto elem = GetThisMeshViewElement(c, thisVal);
            return JS_NewFloat64(c, elem ? static_cast<double>(elem->PaintPose()) : 0.0);
        }, "paintPose", 0));

    JS_SetPropertyStr(ctx, proto, "paintSnapshot",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            auto elem = GetThisMeshViewElement(c, thisVal);
            const std::string id = elem ? elem->PaintSnapshot() : std::string();
            if (id.empty()) return JS_NULL;
            NoteSnapshotRetained(c, id);
            return JS_NewString(c, id.c_str());
        }, "paintSnapshot", 0));

    JS_SetPropertyStr(ctx, proto, "getCamera",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            auto elem = GetThisMeshViewElement(c, thisVal);
            if (!elem) return JS_NULL;
            const mesh::OrbitCamera& cam = elem->GetCamera();
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "yaw", JS_NewFloat64(c, cam.yaw));
            JS_SetPropertyStr(c, obj, "pitch", JS_NewFloat64(c, cam.pitch));
            JS_SetPropertyStr(c, obj, "distance", JS_NewFloat64(c, cam.distance));
            JS_SetPropertyStr(c, obj, "fovY", JS_NewFloat64(c, cam.fovY));
            JS_SetPropertyStr(c, obj, "ortho", JS_NewBool(c, cam.ortho));
            ::JSValue t = JS_NewArray(c);
            for (uint32_t k = 0; k < 3; ++k) JS_SetPropertyUint32(c, t, k, JS_NewFloat64(c, cam.target[k]));
            JS_SetPropertyStr(c, obj, "target", t);
            return obj;
        }, "getCamera", 0));

    JS_SetPropertyStr(ctx, proto, "setOnAction",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            if (auto elem = GetThisMeshViewElement(c, thisVal)) elem->SetOnAction(argc > 0 ? WrapAction(c, argv[0]) : nullptr);
            return JS_DupValue(c, thisVal);
        }, "setOnAction", 1));

    JS_SetPropertyStr(ctx, proto, "isNavigating",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            auto elem = GetThisMeshViewElement(c, thisVal);
            return JS_NewBool(c, elem && elem->IsNavigating());
        }, "isNavigating", 0));

    JS_SetPropertyStr(ctx, proto, "escape",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            auto elem = GetThisMeshViewElement(c, thisVal);
            const std::string r = elem ? elem->Escape() : "none";
            return JS_NewString(c, r.c_str());
        }, "escape", 0));

    JS_SetPropertyStr(ctx, proto, "frame",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            if (auto elem = GetThisMeshViewElement(c, thisVal)) elem->Frame(argc > 0 && JS_ToBool(c, argv[0]) > 0);
            return JS_UNDEFINED;
        }, "frame", 1));

    JS_SetPropertyStr(ctx, proto, "runOp",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisMeshViewElement(c, thisVal);
            const std::string name = StringArg(c, argc, argv);
            std::string at = "centre";
            if (argc > 1 && JS_IsString(argv[1])) {
                if (const char* s = JS_ToCString(c, argv[1])) {
                    at = s;
                    JS_FreeCString(c, s);
                }
            }
            // The record's further members, an object: { faceAngle: 30 }.
            std::string params;
            if (argc > 2 && JS_IsObject(argv[2])) {
                ::JSValue text = JS_JSONStringify(c, argv[2], JS_UNDEFINED, JS_UNDEFINED);
                if (const char* s = JS_IsString(text) ? JS_ToCString(c, text) : nullptr) {
                    params = s;
                    JS_FreeCString(c, s);
                }
                JS_FreeValue(c, text);
            }
            return JS_NewBool(c, elem && elem->StartOp(name, at, params));
        }, "runOp", 3));

    JS_SetPropertyStr(ctx, proto, "availableOps",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            auto elem = GetThisMeshViewElement(c, thisVal);
            return elem ? ParsedJson(c, elem->AvailableOps()) : JS_NULL;
        }, "availableOps", 0));

    JS_SetPropertyStr(ctx, proto, "selectBy",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisMeshViewElement(c, thisVal);
            return JS_NewBool(c, elem && elem->SelectBy(StringArg(c, argc, argv)));
        }, "selectBy", 1));

    JS_SetPropertyStr(ctx, proto, "noteSelection",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            if (auto elem = GetThisMeshViewElement(c, thisVal)) elem->NoteSelection();
            return JS_DupValue(c, thisVal);
        }, "noteSelection", 0));

    JS_SetPropertyStr(ctx, proto, "setHoverPart",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            int32_t part = -1;
            if (argc > 0 && JS_IsNumber(argv[0])) JS_ToInt32(c, &part, argv[0]);
            if (auto elem = GetThisMeshViewElement(c, thisVal)) elem->SetHoverPart(part >= 0 && part <= 65535 ? part : -1);
            return JS_DupValue(c, thisVal);
        }, "setHoverPart", 1));

    JS_SetPropertyStr(ctx, proto, "selectParts",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisMeshViewElement(c, thisVal);
            if (!elem || argc < 1 || !JS_IsArray(argv[0])) return JS_FALSE;
            std::vector<int> parts;
            int64_t length = 0;
            JS_GetLength(c, argv[0], &length);
            for (int64_t i = 0; i < length && i < 65536; ++i) {
                ::JSValue v = JS_GetPropertyInt64(c, argv[0], i);
                int32_t n = -1;
                if (JS_IsNumber(v)) JS_ToInt32(c, &n, v);
                JS_FreeValue(c, v);
                if (n >= 0 && n <= 65535) parts.push_back(n);
            }
            std::string how = "set";
            if (argc > 1 && JS_IsString(argv[1])) how = StringArg(c, argc - 1, argv + 1);
            return JS_NewBool(c, elem->SelectParts(parts, how));
        }, "selectParts", 2));

    JS_SetPropertyStr(ctx, proto, "setSceneId",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            if (auto elem = GetThisMeshViewElement(c, thisVal)) elem->SetSceneId(StringArg(c, argc, argv));
            return JS_DupValue(c, thisVal);
        }, "setSceneId", 1));

    JS_SetPropertyStr(ctx, proto, "setSceneSelection",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisMeshViewElement(c, thisVal);
            if (!elem) return JS_DupValue(c, thisVal);
            std::vector<uint32_t> objects;
            if (argc > 0 && JS_IsArray(argv[0])) {
                int64_t length = 0;
                JS_GetLength(c, argv[0], &length);
                for (int64_t i = 0; i < length && i < (1 << 20); ++i) {
                    ::JSValue v = JS_GetPropertyInt64(c, argv[0], i);
                    uint32_t n = 0;
                    if (JS_IsNumber(v) && JS_ToUint32(c, &n, v) == 0) objects.push_back(n);
                    JS_FreeValue(c, v);
                }
            }
            elem->SetSceneSelection(std::move(objects));
            return JS_DupValue(c, thisVal);
        }, "setSceneSelection", 1));

    JS_SetPropertyStr(ctx, proto, "takesNumber",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            auto elem = GetThisMeshViewElement(c, thisVal);
            return JS_NewBool(c, elem && elem->TakesNumber());
        }, "takesNumber", 0));

    JS_SetPropertyStr(ctx, proto, "viewState",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            auto elem = GetThisMeshViewElement(c, thisVal);
            return elem ? ParsedJson(c, elem->StateJson()) : JS_NULL;
        }, "viewState", 0));
}

} // namespace internal
} // namespace magerie
