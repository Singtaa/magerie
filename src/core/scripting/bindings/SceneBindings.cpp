#include "scripting/bindings/SceneBindings.h"
#include "scripting/bindings/BindingServices.h"
#include "scripting/bindings/JSBytes.h"
#include "scripting/bindings/RuntimeLedger.h"
#include "async/TaskQueue.h"
#include "json/Json.h"
#include "scripting/HeldCallback.h"
#include "mesh/MeshDraw.h"
#include "mesh/MeshRegistry.h"
#include "mesh/MeshRig.h"
#include "mesh/controls/Controls.h"
#include "renderer/IRenderer.h"
#include "renderer/TextureRegistry.h"
#include "mesh/MeshGltf.h"
#include "mesh/MeshNav.h"
#include "effect/Effect.h"
#include "scene/Scene.h"
#include "scene/SceneOps.h"
#include "scene/SceneView.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <limits>
#include <string>
#include <unordered_map>

namespace magerie {

namespace {

using scene::SceneView;
using scene::SceneViewRegistry;

thread_local std::string tLastError;

// A worker's import (importGlbAsync): the file read, the meshes decoded, the
// surfaces built and the pictures decoded into a scene of its own, which the
// node's scene takes on the main thread. Main thread holds the table.
struct ImportJob {
    scene::ImportProgress progress;
    std::unique_ptr<scene::Scene> staged = std::make_unique<scene::Scene>();
    std::vector<uint8_t> bytes;
    scene::ImportFacts facts;
    std::string why;
    std::shared_ptr<scene::Scene::PrepareJob> prepare;   // prepareAsync's: a held scene's view
};
std::unordered_map<uint32_t, std::shared_ptr<ImportJob>> g_imports;

// Captured edit states by number (capture / restore / releaseCapture), each
// with the scene it was taken from; a scene's go when it is released.
struct Captured {
    std::string scene;
    scene::EditState state;
};
std::unordered_map<uint32_t, Captured> g_captures;
uint32_t g_nextCapture = 1;
uint32_t g_nextImport = 1;

SceneViewRegistry* Views(JSContext* c) {
    const BindingServices* svc = JSRuntime::Services(c);
    return svc ? svc->sceneViews : nullptr;
}

std::string StringArg(JSContext* c, ::JSValueConst v) {
    const char* s = JS_ToCString(c, v);
    if (!s) return {};
    std::string out(s);
    JS_FreeCString(c, s);
    return out;
}

SceneView* ViewArg(JSContext* c, int argc, ::JSValue* argv) {
    SceneViewRegistry* views = Views(c);
    if (!views || argc < 1 || !JS_IsString(argv[0])) return nullptr;
    SceneView* v = views->Get(StringArg(c, argv[0]));
    if (!v) tLastError = "no scene view with that id";
    return v;
}

JSValue Bool(JSContext* c, bool b) { return JSValue(c, b ? JS_TRUE : JS_FALSE); }

JSValue Str(JSContext* c, const std::string& s) { return JSValue(c, JS_NewStringLen(c, s.data(), s.size())); }

bool ToCoreJson(JSContext* c, ::JSValueConst v, json::Value& out) {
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

std::string Num(double v, int digits = 9) {
    char buf[32];
    std::snprintf(buf, sizeof buf, "%.*g", digits, v);
    return buf;
}

// The timeline reads these times and passes them back to SetTime.
std::string TimeNum(double v) { return Num(v, std::numeric_limits<double>::max_digits10); }

JSValue Parsed(JSContext* c, const std::string& s) {
    ::JSValue v = JS_ParseJSON(c, s.c_str(), s.size(), "<scene>");
    if (JS_IsException(v)) {
        ::JSValue ex = JS_GetException(c);
        JS_FreeValue(c, ex);
        return JSValue(c, JS_NULL);
    }
    return JSValue(c, v);
}

// c = a * b, column-major 4 x 4.
void Mul(const float a[16], const float b[16], float c[16]) {
    for (int col = 0; col < 4; ++col)
        for (int row = 0; row < 4; ++row) {
            float s = 0;
            for (int k = 0; k < 4; ++k) s += a[k * 4 + row] * b[col * 4 + k];
            c[col * 4 + row] = s;
        }
}

std::string CameraJson(const mesh::OrbitCamera& cam) {
    return "{\"yaw\":" + Num(cam.yaw) + ",\"pitch\":" + Num(cam.pitch) + ",\"distance\":" + Num(cam.distance) + ",\"fovY\":" + Num(cam.fovY) +
           ",\"ortho\":" + (cam.ortho ? "true" : "false") + ",\"target\":[" + Num(cam.target[0]) + "," + Num(cam.target[1]) + "," + Num(cam.target[2]) + "]}";
}

// A scene render's `effects`: [{ id, t?, motion?, at? }], each effect's
// particles at `t` seconds (default its preview's time) along its test
// motion (default its preview's), moved to `at`, joined to the sprites, its
// Texture inputs to the pictures. False with lastError for a bad entry.
bool AddEffectSprites(JSContext* c, const BindingServices* svc, ::JSValueConst options, std::vector<MeshSprite>& sprites,
                      std::vector<MeshSpritePicture>& pictures) {
    json::Value opts;
    if (!JS_IsObject(options) || !ToCoreJson(c, options, opts)) return true;
    const json::Value* list = opts.Find("effects");
    if (!list || list->IsNull()) return true;
    if (!list->IsArray() || !svc->effects) return (tLastError = "effects: [{ id, t?, motion?, at? }]", false);
    std::vector<effect::Particle> ps;
    for (const json::Value& item : list->AsArray()) {
        effect::Entry* e = item.IsObject() ? svc->effects->Get(item.StringOr("id", "")) : nullptr;
        if (!e) return (tLastError = "effects: no effect with id " + (item.IsObject() ? item.StringOr("id", "") : std::string("?")), false);
        const double t = item.NumberOr("t", e->time);
        if (!std::isfinite(t) || t < 0) return (tLastError = "effects: t, seconds from 0", false);
        float at[3] = {0, 0, 0};
        if (const json::Value* a = item.Find("at")) {
            if (!a->IsArray() || a->AsArray().size() != 3) return (tLastError = "effects: at, [x, y, z]", false);
            for (int k = 0; k < 3; ++k) {
                const json::Value& v = a->AsArray()[static_cast<size_t>(k)];
                if (!v.IsNumber() || !std::isfinite(v.AsNumber())) return (tLastError = "effects: at, [x, y, z]", false);
                at[k] = static_cast<float>(v.AsNumber());
            }
        }
        e->preview.At(t, effect::PreviewPath(item.StringOr("motion", e->motion), e->model->length), ps);
        const effect::PictureSlots slots = effect::AddPictures(e->textures, e->sheets, pictures);
        effect::ToSprites(ps, at, sprites, &slots);
    }
    return true;
}

// The render a scene view and a scene share: { textureId, width, height,
// camera, stats } | null. A scene's render frames the scene's bounds
// (`framing`: its effects too), a view's its placements.
JSValue RenderView(JSContext* c, const BindingServices* svc, SceneView* v, ::JSValueConst optsValue, const scene::SceneLight* light = nullptr,
                   const std::vector<MeshSprite>* sprites = nullptr, const MeshSceneLight* lights = nullptr,
                   const scene::Scene* framing = nullptr, const std::vector<MeshSpritePicture>* pictures = nullptr) {
    json::Value opts;
    if (!ToCoreJson(c, optsValue, opts) || !opts.IsObject()) {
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
    if (light) light->Fill(spec.light);
    if (lights) {
        spec.light.lightCount = lights->lightCount;
        std::copy(lights->lights, lights->lights + kMeshMaxLights, spec.light.lights);
    }
    if (sprites && !sprites->empty()) {
        spec.sprites = sprites->data();
        spec.spriteCount = static_cast<uint32_t>(sprites->size());
    }
    // The sprites' pictures: textures by id, as the surfaces' albedos.
    if (pictures)
        for (size_t k = 0; k < pictures->size() && k < static_cast<size_t>(kMeshMaxSpriteTextures); ++k) {
            spec.spriteTextures[k] = (*pictures)[k].texture.empty() ? nullptr : svc->textures->GetTexture((*pictures)[k].texture);
            spec.spriteSheets[k] = (*pictures)[k].sheet;
        }
    const double aspect = static_cast<double>(spec.width) / spec.height;
    // Framed, and near and far bracketing it, as magerie.mesh.render
    // does a mesh: a scene of one draws that mesh's pixels.
    double lo[3], hi[3];
    const bool any = framing ? framing->Bounds(lo, hi) : v->Bounds(lo, hi);
    const mesh::OrbitCamera framed = mesh::FrameBounds(any ? lo : nullptr, any ? hi : nullptr, aspect);
    const mesh::OrbitCamera cam = mesh::ReadCamera(opts.FindObject("camera"), framed);
    double reach = mesh::BoundsRadius(any ? lo : nullptr, any ? hi : nullptr);
    if (any) {
        const double cx = 0.5 * (lo[0] + hi[0]) - cam.target[0], cy = 0.5 * (lo[1] + hi[1]) - cam.target[1],
                     cz = 0.5 * (lo[2] + hi[2]) - cam.target[2];
        reach += std::sqrt(cx * cx + cy * cy + cz * cz);
    }
    mesh::CameraMatrices(cam, aspect, reach, spec.view, spec.projection);
    spec.ortho = cam.ortho;

    const auto t0 = std::chrono::steady_clock::now();
    float viewProjection[16];
    Mul(spec.projection, spec.view, viewProjection);
    scene::ViewStats stats;
    TextureRegistry* textures = svc->textures;
    const auto& draws = v->Draws(viewProjection, opts.BoolOr("cull", true),
                                 [&](const std::string& id) -> void* { return id.empty() ? nullptr : textures->GetTexture(id); }, stats);
    const MeshDrawList none;
    void* texture = svc->renderer->RenderMeshViewDraws(none, draws.data(), draws.size(), spec, nullptr);
    const double cpuMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
    if (!texture) {
        tLastError = "this renderer has no scene pass yet";
        return JSValue(c, JS_NULL);
    }
    std::string id = textures->RegisterTexture(texture, spec.width, spec.height);
    if (id.empty()) return JSValue(c, JS_NULL);
    ::JSValue obj = JS_NewObject(c);
    JS_SetPropertyStr(c, obj, "textureId", HandOutTexture(c, id));
    JS_SetPropertyStr(c, obj, "width", JS_NewInt32(c, spec.width));
    JS_SetPropertyStr(c, obj, "height", JS_NewInt32(c, spec.height));
    const std::string camJson = CameraJson(cam);
    JS_SetPropertyStr(c, obj, "camera", JS_ParseJSON(c, camJson.c_str(), camJson.size(), "<camera>"));
    const std::string statsJson = "{\"sources\":" + std::to_string(stats.sources) + ",\"cells\":" + std::to_string(stats.cells) +
                                  ",\"visibleCells\":" + std::to_string(stats.visibleCells) + ",\"instances\":" + std::to_string(stats.instances) +
                                  ",\"visibleInstances\":" + std::to_string(stats.visibleInstances) + ",\"draws\":" + std::to_string(stats.draws) +
                                  ",\"triangles\":" + std::to_string(stats.triangles) + ",\"cpuMs\":" + Num(cpuMs) + "}";
    JS_SetPropertyStr(c, obj, "stats", JS_ParseJSON(c, statsJson.c_str(), statsJson.size(), "<stats>"));
    return JSValue(c, obj);
}

scene::SceneRegistry* Scenes(JSContext* c) {
    const BindingServices* svc = JSRuntime::Services(c);
    return svc ? svc->scenes : nullptr;
}

scene::Scene* SceneArg(JSContext* c, int argc, ::JSValue* argv) {
    scene::SceneRegistry* scenes = Scenes(c);
    if (!scenes || argc < 1 || !JS_IsString(argv[0])) return nullptr;
    scene::Scene* s = scenes->Get(StringArg(c, argv[0]));
    if (!s) tLastError = "no scene with that id";
    return s;
}

uint32_t U32Arg(JSContext* c, int argc, ::JSValue* argv, int i, bool& ok) {
    double d = 0;
    ok = argc > i && JS_ToFloat64(c, &d, argv[i]) == 0 && d >= 0 && d <= 4294967295.0 && d == std::floor(d);
    return ok ? static_cast<uint32_t>(d) : 0;
}

std::string BoxJson(bool any, const double lo[3], const double hi[3]) {
    if (!any) return "null";
    return "{\"min\":[" + Num(lo[0]) + "," + Num(lo[1]) + "," + Num(lo[2]) + "],\"max\":[" + Num(hi[0]) + "," + Num(hi[1]) + "," + Num(hi[2]) + "]}";
}

std::string FactsJson(const scene::ImportFacts& f) {
    return "{\"objects\":" + std::to_string(f.objects) + ",\"folders\":" + std::to_string(f.folders) + ",\"meshObjects\":" + std::to_string(f.meshObjects) +
           ",\"sets\":" + std::to_string(f.sets) + ",\"placements\":" + std::to_string(f.placements) + ",\"sources\":" + std::to_string(f.sources) +
           ",\"pictures\":" + std::to_string(f.pictures) + ",\"sourceTriangles\":" + std::to_string(f.sourceTriangles) +
           ",\"placedTriangles\":" + std::to_string(f.placedTriangles) + "}";
}

const char* KindName(scene::ObjectKind k) {
    switch (k) {
        case scene::ObjectKind::Folder: return "folder";
        case scene::ObjectKind::Mesh: return "mesh";
        case scene::ObjectKind::Set: return "set";
        case scene::ObjectKind::Effect: return "effect";
        case scene::ObjectKind::Light: return "light";
    }
    return "folder";
}

void RegisterScenes(JSRuntime& runtime, JSValue& magerieNS) {
    JSValue ns = runtime.NewObject();

    // create(): id ("scene_<n>"), an empty scene. The caller releases it.
    ns.SetProperty("create", runtime.NewFunction("create",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            scene::SceneRegistry* scenes = Scenes(c);
            if (!scenes) return JSValue(c, JS_NULL);
            std::string id = scenes->Create();
            NoteCreated(c, LedgerKind::Scene, id);
            return Str(c, id);
        }));

    // release(id): boolean; its GPU view goes with it.
    ns.SetProperty("release", runtime.NewFunction("release",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            scene::SceneRegistry* scenes = Scenes(c);
            if (!scenes || argc < 1 || !JS_IsString(argv[0])) return Bool(c, false);
            const std::string id = StringArg(c, argv[0]);
            const bool ok = scenes->Release(id);
            if (ok) NoteReleased(c, LedgerKind::Scene, id);
            for (auto it = g_captures.begin(); it != g_captures.end();) it = it->second.scene == id ? g_captures.erase(it) : std::next(it);
            return Bool(c, ok);
        }));

    ns.SetProperty("count", runtime.NewFunction("count",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            scene::SceneRegistry* scenes = Scenes(c);
            return JSValue(c, JS_NewInt32(c, scenes ? static_cast<int32_t>(scenes->Count()) : 0));
        }));

    // bindNode(id, nodeId): the scene a Scene node owns, so native readers
    // that know only the node (the editor viewport) find it.
    ns.SetProperty("bindNode", runtime.NewFunction("bindNode",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            scene::SceneRegistry* scenes = Scenes(c);
            if (!SceneArg(c, argc, argv) || argc < 2 || !JS_IsString(argv[1])) return Bool(c, false);
            scenes->BindNode(StringArg(c, argv[0]), StringArg(c, argv[1]));
            return Bool(c, true);
        }));

    // probeGlb(bytes): { opensAsScene, nodes, roots, meshes, meshNodes,
    // instanced, skinned, lights, cameras } | null. The import rule
    // (docs/design/3d-scene-node.md, 6.1) read from the file's node tree,
    // no mesh decoded.
    ns.SetProperty("probeGlb", runtime.NewFunction("probeGlb",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const JSBytes b = argc >= 1 ? ReadJSBytes(c, argv[0]) : JSBytes{};
            if (!b.data) {
                tLastError = "probeGlb takes the file's bytes";
                return JSValue(c, JS_NULL);
            }
            mesh::GlbDocument doc;
            std::string why;
            if (!doc.Open(b.data, b.size, &why)) {
                tLastError = why;
                return JSValue(c, JS_NULL);
            }
            const mesh::GlbTree& t = doc.Tree();
            size_t meshNodes = 0, instanced = 0, skinned = 0, lights = 0, cameras = 0;
            for (const mesh::GlbTreeNode& n : t.nodes) {
                meshNodes += n.mesh >= 0;
                instanced += !n.instances.empty();
                skinned += n.skin >= 0;
                lights += n.light;
                cameras += n.camera;
            }
            return Parsed(c, std::string("{\"opensAsScene\":") + (mesh::OpensAsScene(t) ? "true" : "false") + ",\"nodes\":" + std::to_string(t.nodes.size()) +
                                 ",\"roots\":" + std::to_string(t.roots) + ",\"meshes\":" + std::to_string(t.meshNames.size()) +
                                 ",\"meshNodes\":" + std::to_string(meshNodes) + ",\"instanced\":" + std::to_string(instanced) +
                                 ",\"skinned\":" + std::to_string(skinned) + ",\"lights\":" + std::to_string(lights) + ",\"cameras\":" + std::to_string(cameras) + "}");
        }));

    // importGlb(id, bytes): ImportFacts | null. Replaces the scene with the
    // file's (6.2); null with lastError leaves it as it was.
    ns.SetProperty("importGlb", runtime.NewFunction("importGlb",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            scene::Scene* s = SceneArg(c, argc, argv);
            const JSBytes b = s && argc >= 2 ? ReadJSBytes(c, argv[1]) : JSBytes{};
            if (!s || !b.data) {
                if (s) tLastError = "importGlb takes the file's bytes";
                return JSValue(c, JS_NULL);
            }
            scene::ImportFacts facts;
            std::string why;
            if (!s->ImportGlb(b.data, b.size, &facts, &why)) {
                tLastError = why;
                return JSValue(c, JS_NULL);
            }
            return Parsed(c, FactsJson(facts));
        }));

    // importGlbAsync(id, bytes, done): the import's number, or 0. The file is
    // read and the scene's GPU view prepared on a worker, so the board never
    // waits; the scene takes the result on the main thread, then
    // done({ facts }) or done({ error, cancelled }). importProgress(n) reads
    // it while it runs; cancelImport(n) stops it (done says cancelled, the
    // scene as it was).
    ns.SetProperty("importGlbAsync", runtime.NewFunction("importGlbAsync",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            scene::Scene* s = SceneArg(c, argc, argv);
            const BindingServices* svc = JSRuntime::Services(c);
            const JSBytes b = s && argc >= 3 ? ReadJSBytes(c, argv[1]) : JSBytes{};
            if (!s || !svc || !svc->tasks || !svc->renderer || !svc->scenes || !b.data || !JS_IsFunction(c, argv[2])) {
                if (s) tLastError = "importGlbAsync takes the file's bytes and a callback";
                return JSValue(c, JS_NewInt32(c, 0));
            }
            auto job = std::make_shared<ImportJob>();
            job->bytes.assign(b.data, b.data + b.size);
            const uint32_t number = g_nextImport++;
            g_imports[number] = job;
            auto held = HoldJSCallback(c, JS_DupValue(c, argv[2]), "scene.importGlbAsync callback");
            IRenderer* renderer = svc->renderer;
            scene::SceneRegistry* scenes = svc->scenes;
            const std::string id = StringArg(c, argv[0]);
            svc->tasks->Submit<bool>(
                [job, renderer]() -> bool {
                    bool ok = job->staged->ImportGlb(job->bytes.data(), job->bytes.size(), &job->facts, &job->why, &job->progress);
                    job->bytes = {};
                    if (ok && !job->staged->Prepare(*renderer, &job->progress)) {
                        ok = false;
                        job->why = "cancelled";
                    }
                    return ok;
                },
                [job, held, scenes, id, number](bool ok) {
                    g_imports.erase(number);
                    const bool cancelled = job->progress.cancel.load();
                    scene::Scene* target = scenes->Get(id);
                    if (ok && !cancelled && target) target->TakeFrom(*job->staged);
                    JSContext* c = held->Context();
                    if (!c) return;
                    ::JSValue arg = JS_NewObject(c);
                    if (ok && !cancelled && target) {
                        const std::string facts = FactsJson(job->facts);
                        JS_SetPropertyStr(c, arg, "facts", JS_ParseJSON(c, facts.data(), facts.size(), "<importGlbAsync>"));
                    } else {
                        const std::string why = cancelled ? "cancelled" : !target ? "the scene went" : job->why;
                        JS_SetPropertyStr(c, arg, "error", JS_NewStringLen(c, why.data(), why.size()));
                        JS_SetPropertyStr(c, arg, "cancelled", JS_NewBool(c, cancelled));
                    }
                    ::JSValue result = held->Call(1, &arg);
                    JS_FreeValue(c, result);
                    JS_FreeValue(c, arg);
                    held->Release();
                },
                nullptr, "scene-import-glb");
            return JSValue(c, JS_NewInt32(c, static_cast<int32_t>(number)));
        }));

    // dropView(id): boolean; its GPU view and all else that can be made
    // again go, its content stays (a removed node's scene, kept for undo).
    ns.SetProperty("dropView", runtime.NewFunction("dropView",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            scene::Scene* s = SceneArg(c, argc, argv);
            if (s) s->DropView();
            return Bool(c, s != nullptr);
        }));

    // prepareAsync(id, done): the job's number (importProgress and
    // cancelImport take it), or 0 when there is nothing to make. The scene's
    // GPU view made on a worker (a reopened document's scene), the viewports
    // drawing nothing until it lands; then done({ ok, cancelled }).
    ns.SetProperty("prepareAsync", runtime.NewFunction("prepareAsync",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            scene::Scene* s = SceneArg(c, argc, argv);
            const BindingServices* svc = JSRuntime::Services(c);
            if (!s || !svc || !svc->tasks || !svc->renderer || !svc->scenes || s->Sources().empty()) return JSValue(c, JS_NewInt32(c, 0));
            auto job = std::make_shared<ImportJob>();
            job->staged.reset();
            job->prepare = s->StartPrepare();
            const uint32_t number = g_nextImport++;
            g_imports[number] = job;
            std::shared_ptr<HeldCallback> held;
            if (argc >= 2 && JS_IsFunction(c, argv[1])) held = HoldJSCallback(c, JS_DupValue(c, argv[1]), "scene.prepareAsync callback");
            IRenderer* renderer = svc->renderer;
            scene::SceneRegistry* scenes = svc->scenes;
            const std::string id = StringArg(c, argv[0]);
            svc->tasks->Submit<bool>(
                [job, renderer]() -> bool { return scene::Scene::RunPrepare(*job->prepare, *renderer, &job->progress); },
                [job, held, scenes, id, number](bool ok) {
                    g_imports.erase(number);
                    const bool cancelled = job->progress.cancel.load();
                    scene::Scene* target = scenes->Get(id);
                    bool taken = false;
                    if (target) {
                        if (ok && !cancelled) taken = target->TakePrepared(*job->prepare);
                        if (!taken) target->GiveUpPrepare();
                    }
                    if (!held) return;
                    JSContext* c = held->Context();
                    if (!c) return;
                    ::JSValue arg = JS_NewObject(c);
                    JS_SetPropertyStr(c, arg, "ok", JS_NewBool(c, taken));
                    JS_SetPropertyStr(c, arg, "cancelled", JS_NewBool(c, cancelled));
                    ::JSValue result = held->Call(1, &arg);
                    JS_FreeValue(c, result);
                    JS_FreeValue(c, arg);
                    held->Release();
                },
                nullptr, "scene-prepare-view");
            return JSValue(c, JS_NewInt32(c, static_cast<int32_t>(number)));
        }));

    ns.SetProperty("importProgress", runtime.NewFunction("importProgress",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            int32_t n = 0;
            if (argc < 1 || JS_ToInt32(c, &n, argv[0]) < 0) return JSValue(c, JS_NULL);
            auto it = g_imports.find(static_cast<uint32_t>(n));
            if (it == g_imports.end()) return JSValue(c, JS_NULL);
            const scene::ImportProgress& p = it->second->progress;
            ::JSValue o = JS_NewObject(c);
            JS_SetPropertyStr(c, o, "phase", JS_NewString(c, p.phase.load() == 0 ? "reading" : "building"));
            JS_SetPropertyStr(c, o, "done", JS_NewUint32(c, p.done.load()));
            JS_SetPropertyStr(c, o, "total", JS_NewUint32(c, p.total.load()));
            return JSValue(c, o);
        }));

    ns.SetProperty("cancelImport", runtime.NewFunction("cancelImport",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            int32_t n = 0;
            if (argc < 1 || JS_ToInt32(c, &n, argv[0]) < 0) return Bool(c, false);
            auto it = g_imports.find(static_cast<uint32_t>(n));
            if (it == g_imports.end()) return Bool(c, false);
            it->second->progress.cancel = true;
            return Bool(c, true);
        }));

    // copyFrom(id, fromId): boolean. The other scene's content, its held
    // meshes shared.
    ns.SetProperty("copyFrom", runtime.NewFunction("copyFrom",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            scene::SceneRegistry* scenes = Scenes(c);
            scene::Scene* s = SceneArg(c, argc, argv);
            scene::Scene* from = s && argc >= 2 && JS_IsString(argv[1]) ? scenes->Get(StringArg(c, argv[1])) : nullptr;
            if (!from) {
                if (s) tLastError = "no scene to copy from";
                return Bool(c, false);
            }
            s->CopyFrom(*from);
            return Bool(c, true);
        }));

    // capture(id): number | null. The edit state now (Scene::Capture), for undo.
    ns.SetProperty("capture", runtime.NewFunction("capture",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            scene::Scene* s = SceneArg(c, argc, argv);
            if (!s) return JSValue(c, JS_NULL);
            const uint32_t n = g_nextCapture++;
            g_captures[n] = { StringArg(c, argv[0]), s->Capture() };
            return JSValue(c, JS_NewInt64(c, n));
        }));

    // restore(id, capture): boolean. The captured state put back; false
    // (lastError) for a capture of another scene, or meshes changed since.
    ns.SetProperty("restore", runtime.NewFunction("restore",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            scene::Scene* s = SceneArg(c, argc, argv);
            if (!s) return Bool(c, false);
            bool ok = false;
            const uint32_t n = U32Arg(c, argc, argv, 1, ok);
            auto it = ok ? g_captures.find(n) : g_captures.end();
            if (it == g_captures.end() || it->second.scene != StringArg(c, argv[0])) {
                tLastError = "restore(id, capture): no such capture of this scene";
                return Bool(c, false);
            }
            if (!s->Restore(it->second.state)) {
                tLastError = "the scene's meshes changed since the capture";
                return Bool(c, false);
            }
            if (svc) svc->MarkRenderDirty();
            return Bool(c, true);
        }));

    // releaseCapture(capture): boolean.
    ns.SetProperty("releaseCapture", runtime.NewFunction("releaseCapture",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            int32_t n = 0;
            if (argc < 1 || JS_ToInt32(c, &n, argv[0]) < 0) return Bool(c, false);
            return Bool(c, g_captures.erase(static_cast<uint32_t>(n)) > 0);
        }));

    // toBytes(id): ArrayBuffer (.mscene: the objects and tables) | null.
    ns.SetProperty("toBytes", runtime.NewFunction("toBytes",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            scene::Scene* s = SceneArg(c, argc, argv);
            if (!s) return JSValue(c, JS_NULL);
            const std::vector<uint8_t> bytes = s->Bytes();
            if (bytes.empty()) return JSValue(c, JS_NULL);
            return JSValue(c, JS_NewArrayBufferCopy(c, bytes.data(), bytes.size()));
        }));

    // load(id, bytes): boolean. The objects and tables; each source's mesh
    // and each picture follow by loadSource / loadPicture.
    ns.SetProperty("load", runtime.NewFunction("load",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            scene::Scene* s = SceneArg(c, argc, argv);
            const JSBytes b = s && argc >= 2 ? ReadJSBytes(c, argv[1]) : JSBytes{};
            if (!s || !b.data) return Bool(c, false);
            std::string why;
            if (!s->Load(b.data, b.size, &why)) {
                tLastError = why;
                return Bool(c, false);
            }
            return Bool(c, true);
        }));

    // sourceBytes(id, sourceId): ArrayBuffer (.mmesh) | null.
    ns.SetProperty("sourceBytes", runtime.NewFunction("sourceBytes",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            scene::Scene* s = SceneArg(c, argc, argv);
            bool ok = false;
            const uint32_t sid = U32Arg(c, argc, argv, 1, ok);
            if (!s || !ok) return JSValue(c, JS_NULL);
            const std::vector<uint8_t> bytes = s->SourceBytes(sid);
            if (bytes.empty()) {
                tLastError = "the scene has no loaded source with that id";
                return JSValue(c, JS_NULL);
            }
            return JSValue(c, JS_NewArrayBufferCopy(c, bytes.data(), bytes.size()));
        }));

    // loadSource(id, sourceId, bytes): boolean.
    ns.SetProperty("loadSource", runtime.NewFunction("loadSource",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            scene::Scene* s = SceneArg(c, argc, argv);
            bool ok = false;
            const uint32_t sid = U32Arg(c, argc, argv, 1, ok);
            const JSBytes b = s && ok && argc >= 3 ? ReadJSBytes(c, argv[2]) : JSBytes{};
            if (!s || !b.data) return Bool(c, false);
            std::string why;
            if (!s->LoadSource(sid, b.data, b.size, &why)) {
                tLastError = why;
                return Bool(c, false);
            }
            return Bool(c, true);
        }));

    // pictureBytes(id, index): { extension, bytes } | null.
    ns.SetProperty("pictureBytes", runtime.NewFunction("pictureBytes",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            scene::Scene* s = SceneArg(c, argc, argv);
            bool ok = false;
            const uint32_t index = U32Arg(c, argc, argv, 1, ok);
            if (!s || !ok || index >= s->Pictures().size() || s->Pictures()[index].bytes.empty()) return JSValue(c, JS_NULL);
            const scene::Picture& p = s->Pictures()[index];
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "extension", JS_NewStringLen(c, p.extension.data(), p.extension.size()));
            JS_SetPropertyStr(c, obj, "bytes", JS_NewArrayBufferCopy(c, p.bytes.data(), p.bytes.size()));
            return JSValue(c, obj);
        }));

    // loadPicture(id, index, bytes): boolean.
    ns.SetProperty("loadPicture", runtime.NewFunction("loadPicture",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            scene::Scene* s = SceneArg(c, argc, argv);
            bool ok = false;
            const uint32_t index = U32Arg(c, argc, argv, 1, ok);
            const JSBytes b = s && ok && argc >= 3 ? ReadJSBytes(c, argv[2]) : JSBytes{};
            if (!s || !b.data) return Bool(c, false);
            return Bool(c, s->LoadPicture(index, b.data, b.size));
        }));

    // info(id): { revision, contentRevision, hash, objects, sources,
    // pictures, placements, sourceTriangles, shownTriangles, bounds }
    ns.SetProperty("info", runtime.NewFunction("info",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            scene::Scene* s = SceneArg(c, argc, argv);
            if (!s) return JSValue(c, JS_NULL);
            size_t placements = 0;
            for (const scene::Object& o : s->Objects()) placements += o.kind == scene::ObjectKind::Set ? o.placements.size() : (o.kind == scene::ObjectKind::Mesh);
            uint64_t sourceTriangles = 0;
            for (const scene::Source& src : s->Sources()) sourceTriangles += src.triangles;
            double lo[3], hi[3];
            const bool any = s->Bounds(lo, hi);
            return Parsed(c, "{\"revision\":" + std::to_string(s->SaveRevision()) + ",\"contentRevision\":" + std::to_string(s->ContentRevision()) +
                                 ",\"hash\":\"" + s->Hash() + "\",\"objects\":" + std::to_string(s->Objects().size()) +
                                 ",\"sources\":" + std::to_string(s->Sources().size()) + ",\"pictures\":" + std::to_string(s->Pictures().size()) +
                                 ",\"placements\":" + std::to_string(placements) + ",\"sourceTriangles\":" + std::to_string(sourceTriangles) +
                                 ",\"shownTriangles\":" + std::to_string(s->ShownTriangles()) + ",\"bounds\":" + BoxJson(any, lo, hi) + "}");
        }));

    // sprites(id): the shown effects' glow sprites at the scene's time, in
    // draw order: [{ at: [x, y, z], size }] (what the view draws; an agent
    // or a test reads what plays now).
    ns.SetProperty("sprites", runtime.NewFunction("sprites",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            scene::Scene* s = SceneArg(c, argc, argv);
            if (!s) return JSValue(c, JS_NULL);
            std::vector<MeshSprite> sprites;
            s->Sprites(sprites);
            std::string out = "[";
            for (size_t i = 0; i < sprites.size(); ++i) {
                const MeshSprite& p = sprites[i];
                out += std::string(i ? "," : "") + "{\"at\":[" + Num(p.center[0]) + "," + Num(p.center[1]) + "," + Num(p.center[2]) + "],\"size\":" + Num(p.size) + "}";
            }
            return Parsed(c, out + "]");
        }));

    // rig(id, object, defaults?): a mesh object's rig, its first rigged
    // part's as objects() reads its joints: { joints: [{ id, name, side }],
    // controls (mesh.controls' rows: stored, else `defaults` by joint name,
    // else an FK circle a joint), settings (the rig's settings text: a
    // template it carries) }. Null with no rig.
    ns.SetProperty("rig", runtime.NewFunction("rig",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            scene::Scene* s = SceneArg(c, argc, argv);
            bool ok = false;
            const uint32_t objectId = s ? U32Arg(c, argc, argv, 1, ok) : 0;
            const scene::Object* o = ok ? s->Find(objectId) : nullptr;
            if (!o || o->kind != scene::ObjectKind::Mesh) return JSValue(c, JS_NULL);
            const mesh::Rig* rig = nullptr;
            for (uint32_t part : o->sources) {
                const scene::Source* src = s->FindSource(part);
                if (src && src->mesh && (rig = src->mesh->GetRig())) break;
            }
            if (!rig || rig->joints.empty()) return JSValue(c, JS_NULL);
            json::Value defaults = json::Value::MakeNull();
            if (argc >= 3 && !JS_IsUndefined(argv[2]) && !ToCoreJson(c, argv[2], defaults)) defaults = json::Value::MakeNull();
            static const char* const kSides[] = {"centre", "left", "right"};
            std::string out = "{\"joints\":[";
            for (size_t k = 0; k < rig->joints.size(); ++k) {
                const mesh::Joint& j = rig->joints[k];
                out += std::string(k ? "," : "") + "{\"id\":" + std::to_string(j.id) + ",\"name\":" + json::Quote(j.name) +
                       ",\"side\":\"" + kSides[static_cast<size_t>(mesh::SideOf(j.name))] + "\"}";
            }
            out += "],\"controls\":" + mesh::controls::InfoJson(*rig, mesh::controls::Resolve(*rig, &defaults)) + ",\"settings\":" + json::Quote(rig->settings) + "}";
            return Parsed(c, out);
        }));

    // objects(id): the tree, parents first: [{ id, parent (null at the top),
    // name, kind, hidden, shown, placements, sources: [source ids] }].
    ns.SetProperty("objects", runtime.NewFunction("objects",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            scene::Scene* s = SceneArg(c, argc, argv);
            if (!s) return JSValue(c, JS_NULL);
            std::string out = "[";
            for (const scene::Object& o : s->Objects()) {
                if (out.size() > 1) out += ",";
                out += "{\"id\":" + std::to_string(o.id) + ",\"parent\":" + (o.parent == scene::kNoObject ? std::string("null") : std::to_string(o.parent)) +
                       ",\"name\":" + json::Quote(o.name) + ",\"kind\":\"" + KindName(o.kind) + "\",\"hidden\":" + (o.hidden ? "true" : "false") +
                       ",\"shown\":" + (s->ShownInTree(o.id) ? "true" : "false") + ",\"joint\":" + (o.joint.empty() ? std::string("null") : json::Quote(o.joint)) +
                       ",\"port\":" + (o.port.empty() ? std::string("null") : json::Quote(o.port)) +
                       ",\"position\":[" + Num(o.trs.t[0]) + "," + Num(o.trs.t[1]) + "," + Num(o.trs.t[2]) + "],\"rotation\":[" + Num(o.trs.q[0]) + "," + Num(o.trs.q[1]) + "," +
                       Num(o.trs.q[2]) + "," + Num(o.trs.q[3]) + "],\"scale\":[" + Num(o.trs.s[0]) + "," + Num(o.trs.s[1]) + "," + Num(o.trs.s[2]) + "],\"placements\":" +
                       std::to_string(o.kind == scene::ObjectKind::Set ? o.placements.size() : o.kind == scene::ObjectKind::Mesh ? 1 : 0);
                double w[12];
                if (s->World(o.id, w)) out += ",\"world\":[" + Num(w[9]) + "," + Num(w[10]) + "," + Num(w[11]) + "]";
                if (o.kind == scene::ObjectKind::Effect) out += ",\"effect\":" + scene::EffectJson(o.effect);
                if (o.kind == scene::ObjectKind::Effect && o.effect.fire >= 0) out += ",\"fire\":" + TimeNum(o.effect.fire);
                if (o.kind == scene::ObjectKind::Effect && o.effect.model) out += ",\"plays\":" + TimeNum(o.effect.model->length);
                if (o.kind == scene::ObjectKind::Light) out += ",\"light\":" + scene::LightJson(o.light);
                // A mesh object's joints and clips: its first rigged part's (a
                // Character's parts wear one Skeleton), as the play op finds them.
                if (o.kind == scene::ObjectKind::Mesh) {
                    const mesh::Rig* rig = nullptr;
                    for (uint32_t part : o.sources) {
                        const scene::Source* src = s->FindSource(part);
                        if (src && src->mesh && (rig = src->mesh->GetRig())) break;
                    }
                    if (rig && !rig->joints.empty()) {
                        out += ",\"joints\":[";
                        for (size_t k = 0; k < rig->joints.size(); ++k) out += std::string(k ? "," : "") + json::Quote(rig->joints[k].name);
                        out += "]";
                    }
                    if (rig && !rig->clips.empty()) {
                        out += ",\"clips\":[";
                        for (size_t k = 0; k < rig->clips.size(); ++k)
                            out += std::string(k ? "," : "") + "{\"name\":" + json::Quote(rig->clips[k]->name) + ",\"seconds\":" + Num(rig->clips[k]->Length()) + "}";
                        out += "]";
                    }
                }
                out += ",\"sources\":[";
                for (size_t k = 0; k < o.sources.size(); ++k) out += (k ? "," : "") + std::to_string(o.sources[k]);
                out += "]}";
            }
            return Parsed(c, out + "]");
        }));

    // sources(id): [{ id, name, triangles, loaded, pictures: [index | -1],
    // looks: [{ mode, cutoff, twoSided, unlit, color, wrap, glow,
    // glowPicture: index | -1 }] }]
    ns.SetProperty("sources", runtime.NewFunction("sources",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            scene::Scene* s = SceneArg(c, argc, argv);
            if (!s) return JSValue(c, JS_NULL);
            std::string out = "[";
            for (const scene::Source& src : s->Sources()) {
                if (out.size() > 1) out += ",";
                out += "{\"id\":" + std::to_string(src.id) + ",\"name\":" + json::Quote(src.name) + ",\"triangles\":" + std::to_string(src.triangles) +
                       ",\"loaded\":" + (src.mesh ? "true" : "false") + ",\"wired\":" + (src.wired ? "true" : "false") + ",\"pictures\":[";
                for (size_t k = 0; k < src.pictures.size(); ++k) out += (k ? "," : "") + std::to_string(src.pictures[k]);
                out += "],\"looks\":[";
                static const char* kModes[] = {"opaque", "alphaTest", "alphaBlend", "additive"};
                static const char* kWraps[] = {"repeat", "clamp", "mirror"};
                for (size_t k = 0; k < src.looks.size(); ++k) {
                    const scene::Look& l = src.looks[k];
                    out += std::string(k ? "," : "") + "{\"mode\":\"" + kModes[static_cast<int>(l.mode) & 3] + "\",\"cutoff\":" + Num(l.cutoff) +
                           ",\"twoSided\":" + (l.twoSided ? "true" : "false") + ",\"unlit\":" + (l.unlit ? "true" : "false") + ",\"color\":[" +
                           Num(l.color[0]) + "," + Num(l.color[1]) + "," + Num(l.color[2]) + "," + Num(l.color[3]) + "],\"wrap\":[\"" +
                           kWraps[std::min<int>(l.wrap[0], 2)] + "\",\"" + kWraps[std::min<int>(l.wrap[1], 2)] + "\"],\"glow\":[" + Num(l.glow[0]) + "," + Num(l.glow[1]) + "," + Num(l.glow[2]) +
                           "],\"glowPicture\":" + std::to_string(l.glowPicture) + "}";
                }
                out += "]}";
            }
            return Parsed(c, out + "]");
        }));

    // show(id, objectId, shown): boolean, false for an unknown object or no
    // change. The eye (a hidden folder hides what is under it).
    ns.SetProperty("show", runtime.NewFunction("show",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            scene::Scene* s = SceneArg(c, argc, argv);
            bool ok = false;
            const uint32_t object = U32Arg(c, argc, argv, 1, ok);
            if (!s || !ok || argc < 3) return Bool(c, false);
            const bool changed = s->SetHidden(object, !JS_ToBool(c, argv[2]));
            if (changed && svc) svc->MarkRenderDirty();
            return Bool(c, changed);
        }));

    // setWired(id, rows): boolean, true when the stage changed. The Scene
    // node's wired Mesh inputs, [{ port, name, mesh (a snapshot id),
    // albedos: (texture id | null) a slot, glows?: the same for the light a
    // slot gives off, others?: [{ mesh, albedos, glows? }] }]
    // or an Effect node's [{ port, name, effect (an effect id) }];
    // a row whose snapshot (or effect) is unknown counts as unwired. `others` are a
    // Skeleton's Character's other meshes: one object of them all (a part
    // whose snapshot is unknown is left out).
    ns.SetProperty("setWired", runtime.NewFunction("setWired",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            scene::Scene* s = SceneArg(c, argc, argv);
            json::Value rows;
            if (!s || !svc || !svc->meshes || argc < 2 || !ToCoreJson(c, argv[1], rows) || !rows.IsArray()) {
                tLastError = "setWired takes a scene id and [{ port, name, mesh, albedos }]";
                return Bool(c, false);
            }
            std::vector<scene::WiredMesh> wired;
            for (const json::Value& row : rows.AsArray()) {
                if (!row.IsObject()) continue;
                scene::WiredMesh w;
                w.port = row.StringOr("port", "");
                w.name = row.StringOr("name", "");
                if (const json::Value* fx = row.Find("effect"); fx && fx->IsString()) {
                    // An Effect node's effect: its model now (an edit there
                    // is a new one, taken on the next setWired).
                    effect::Entry* e = svc->effects ? svc->effects->Get(fx->AsString()) : nullptr;
                    if (w.port.empty() || !e) continue;
                    w.effect = e->model;
                    w.textures = e->textures;
                    w.sheets = e->sheets;
                    wired.push_back(std::move(w));
                    continue;
                }
                w.mesh = svc->meshes->GetSnapshot(row.StringOr("mesh", ""));
                if (w.port.empty() || !w.mesh) continue;
                const auto pictures = [](const json::Value& from, const char* key, std::vector<std::string>& into) {
                    if (const json::Value* list = from.Find(key); list && list->IsArray())
                        for (const json::Value& a : list->AsArray()) into.push_back(a.IsString() ? a.AsString() : std::string());
                };
                // With no UVs for it only a one-colour glow can be drawn.
                const auto lights = [&](const json::Value& from, const mesh::MeshData& on, std::vector<std::string>& into) {
                    pictures(from, "glows", into);
                    for (size_t i = 0; i < into.size(); ++i)
                        if (!mesh::GlowHasUVs(on, i) && (!svc->textures || !svc->textures->IsOneColour(into[i]))) into[i].clear();
                };
                pictures(row, "albedos", w.albedos);
                lights(row, *w.mesh, w.glows);
                if (const json::Value* others = row.Find("others"); others && others->IsArray()) {
                    for (const json::Value& part : others->AsArray()) {
                        if (!part.IsObject()) continue;
                        scene::WiredPart p;
                        p.mesh = svc->meshes->GetSnapshot(part.StringOr("mesh", ""));
                        if (!p.mesh) continue;
                        pictures(part, "albedos", p.albedos);
                        lights(part, *p.mesh, p.glows);
                        w.others.push_back(std::move(p));
                    }
                }
                wired.push_back(std::move(w));
            }
            const bool changed = s->SetWired(wired);
            if (changed) svc->MarkRenderDirty();
            return Bool(c, changed);
        }));

    // addClipBlock(id, { object, clip, start, length, speed?, blendIn? }):
    // the block's id, or 0 (an unknown object or a length not above 0).
    // Times in seconds.
    ns.SetProperty("addClipBlock", runtime.NewFunction("addClipBlock",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            scene::Scene* s = SceneArg(c, argc, argv);
            json::Value row;
            if (!s || argc < 2 || !ToCoreJson(c, argv[1], row) || !row.IsObject()) {
                tLastError = "addClipBlock takes a scene id and { object, clip, start, length, speed?, blendIn? }";
                return JSValue(c, JS_NewUint32(c, 0));
            }
            scene::ClipBlock b;
            b.object = static_cast<uint32_t>(row.NumberOr("object", 0));
            b.clip = row.StringOr("clip", "");
            b.start = row.NumberOr("start", 0);
            b.length = row.NumberOr("length", 0);
            b.speed = row.NumberOr("speed", 1);
            b.blendIn = row.NumberOr("blendIn", 0);
            const uint32_t id = s->AddClipBlock(std::move(b));
            if (!id) tLastError = "addClipBlock: no mesh object by that id, or a length not above 0";
            else if (svc) svc->MarkRenderDirty();
            return JSValue(c, JS_NewUint32(c, id));
        }));

    // removeClipBlock(id, blockId): boolean.
    ns.SetProperty("removeClipBlock", runtime.NewFunction("removeClipBlock",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            scene::Scene* s = SceneArg(c, argc, argv);
            bool ok = false;
            const uint32_t block = U32Arg(c, argc, argv, 1, ok);
            if (!s || !ok) return Bool(c, false);
            const bool removed = s->RemoveClipBlock(block);
            if (removed && svc) svc->MarkRenderDirty();
            return Bool(c, removed);
        }));

    // clipBlocks(id): [{ id, object, clip, start, length, speed, blendIn }] | null.
    ns.SetProperty("clipBlocks", runtime.NewFunction("clipBlocks",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            scene::Scene* s = SceneArg(c, argc, argv);
            if (!s) return JSValue(c, JS_NULL);
            std::string out = "[";
            for (const scene::ClipBlock& b : s->ClipBlocks()) {
                if (out.size() > 1) out += ",";
                out += "{\"id\":" + std::to_string(b.id) + ",\"object\":" + std::to_string(b.object) + ",\"clip\":" + json::Quote(b.clip) +
                       ",\"start\":" + TimeNum(b.start) + ",\"length\":" + TimeNum(b.length) + ",\"speed\":" + Num(b.speed) + ",\"blendIn\":" + Num(b.blendIn) + "}";
            }
            return Parsed(c, out + "]");
        }));

    // setParent(id, objectId, parentId | null, joint?): boolean. Hangs the
    // object from the parent (null: the scene), or from one of the parent
    // mesh's joints by name; its own place is kept, now under the joint.
    ns.SetProperty("setParent", runtime.NewFunction("setParent",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            scene::Scene* s = SceneArg(c, argc, argv);
            bool ok = false;
            const uint32_t object = U32Arg(c, argc, argv, 1, ok);
            if (!s || !ok || argc < 3) return Bool(c, false);
            uint32_t parent = scene::kNoObject;
            if (!JS_IsNull(argv[2]) && !JS_IsUndefined(argv[2])) {
                bool pok = false;
                parent = U32Arg(c, argc, argv, 2, pok);
                if (!pok) return Bool(c, false);
            }
            std::string joint;
            if (argc > 3 && JS_IsString(argv[3])) {
                const char* j = JS_ToCString(c, argv[3]);
                if (j) joint = j;
                JS_FreeCString(c, j);
            }
            const bool done = s->SetParent(object, parent, joint);
            if (!done) tLastError = "setParent: an unknown object, a parent under it, or a joint its parent's rig lacks";
            else if (svc) svc->MarkRenderDirty();
            return Bool(c, done);
        }));

    // setPlace(id, objectId, { position?, rotation?, scale? }): boolean. Its
    // own place under its parent (or joint); a field left out stays.
    ns.SetProperty("setPlace", runtime.NewFunction("setPlace",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            scene::Scene* s = SceneArg(c, argc, argv);
            bool ok = false;
            const uint32_t object = U32Arg(c, argc, argv, 1, ok);
            json::Value place;
            if (!s || !ok || argc < 3 || !ToCoreJson(c, argv[2], place) || !place.IsObject()) return Bool(c, false);
            const scene::Object* o = s->Find(object);
            if (!o) return Bool(c, false);
            scene::Trs trs = o->trs;
            const auto read = [&](const char* key, float* out, size_t n) {
                const json::Value* v = place.Find(key);
                if (!v || !v->IsArray() || v->AsArray().size() != n) return;
                for (size_t k = 0; k < n; ++k) out[k] = static_cast<float>(v->AsArray()[k].IsNumber() ? v->AsArray()[k].AsNumber() : out[k]);
            };
            read("position", trs.t, 3);
            read("rotation", trs.q, 4);
            read("scale", trs.s, 3);
            const bool done = s->SetTrs(object, trs);
            if (done && svc) svc->MarkRenderDirty();
            return Bool(c, done);
        }));

    // apply(id, op): the op's result, or null (lastError). The ops are
    // scene/SceneOps.h's; times there are frames.
    ns.SetProperty("apply", runtime.NewFunction("apply",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            scene::Scene* s = SceneArg(c, argc, argv);
            json::Value op;
            if (!s || argc < 2 || !ToCoreJson(c, argv[1], op)) {
                tLastError = "apply(id, op): a scene and an op";
                return JSValue(c, JS_NULL);
            }
            std::string result, why;
            if (!scene::ApplyOp(*s, op, result, why)) {
                tLastError = why;
                return JSValue(c, JS_NULL);
            }
            if (svc && op.StringOr("op", "") != "dump") svc->MarkRenderDirty();
            return Parsed(c, result);
        }));

    // dump(id, objectId?): the scene as text.
    ns.SetProperty("dump", runtime.NewFunction("dump",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            scene::Scene* s = SceneArg(c, argc, argv);
            if (!s) return JSValue(c, JS_NULL);
            uint32_t object = 0;
            if (argc >= 3 && JS_IsNumber(argv[2])) {
                bool ok = false;
                object = U32Arg(c, argc, argv, 2, ok);
            }
            const std::string text = scene::Dump(*s, object);
            return JSValue(c, JS_NewStringLen(c, text.data(), text.size()));
        }));

    // setKey(id, { object, field: "position" | "size" | "shown", time, value,
    // ease?: "linear" | "smooth" | "hold" }): boolean. value: [x, y, z] for
    // position, a number for size, a boolean for shown.
    ns.SetProperty("setKey", runtime.NewFunction("setKey",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            scene::Scene* s = SceneArg(c, argc, argv);
            json::Value row;
            if (!s || argc < 2 || !ToCoreJson(c, argv[1], row) || !row.IsObject()) return Bool(c, false);
            scene::Key k;
            k.object = static_cast<uint32_t>(row.NumberOr("object", 0));
            k.time = row.NumberOr("time", std::nan(""));
            const std::string field = row.StringOr("field", "");
            const std::string ease = row.StringOr("ease", "linear");
            k.ease = ease == "smooth" ? scene::KeyEase::Smooth : ease == "hold" ? scene::KeyEase::Hold : scene::KeyEase::Linear;
            const json::Value* v = row.Find("value");
            if (!v) return Bool(c, false);
            if (field == "position" && v->IsArray() && v->AsArray().size() == 3) {
                k.field = scene::KeyField::Position;
                for (size_t i = 0; i < 3; ++i) k.value[i] = static_cast<float>(v->AsArray()[i].IsNumber() ? v->AsArray()[i].AsNumber() : std::nan(""));
            } else if (field == "size" && v->IsNumber()) {
                k.field = scene::KeyField::Size;
                k.value[0] = static_cast<float>(v->AsNumber());
            } else if (field == "shown" && v->IsBool()) {
                k.field = scene::KeyField::Shown;
                k.value[0] = v->AsBool() ? 1.f : 0.f;
            } else if (field == "turn" && v->IsArray() && v->AsArray().size() == 3) {
                k.field = scene::KeyField::Turn;
                for (size_t i = 0; i < 3; ++i) k.value[i] = static_cast<float>(v->AsArray()[i].IsNumber() ? v->AsArray()[i].AsNumber() : std::nan(""));
            } else {
                tLastError = "setKey: field position takes [x, y, z], size a number, shown a boolean, turn [x, y, z] degrees";
                return Bool(c, false);
            }
            const bool done = s->SetKey(k);
            if (done && svc) svc->MarkRenderDirty();
            return Bool(c, done);
        }));

    // keys(id): [{ object, field, time, value, ease }] | null.
    ns.SetProperty("keys", runtime.NewFunction("keys",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            scene::Scene* s = SceneArg(c, argc, argv);
            if (!s) return JSValue(c, JS_NULL);
            static const char* kFields[] = {"position", "size", "shown", "turn"};
            static const char* kEases[] = {"linear", "smooth", "hold"};
            std::string out = "[";
            for (const scene::Key& k : s->Keys()) {
                if (out.size() > 1) out += ",";
                std::string value = k.field == scene::KeyField::Position || k.field == scene::KeyField::Turn ? "[" + Num(k.value[0]) + "," + Num(k.value[1]) + "," + Num(k.value[2]) + "]"
                                   : k.field == scene::KeyField::Size  ? Num(k.value[0])
                                                                       : std::string(k.value[0] > 0.5f ? "true" : "false");
                out += "{\"object\":" + std::to_string(k.object) + ",\"field\":\"" + kFields[static_cast<int>(k.field)] + "\",\"time\":" + TimeNum(k.time) +
                       ",\"value\":" + value + ",\"ease\":\"" + kEases[static_cast<int>(k.ease)] + "\"}";
            }
            return Parsed(c, out + "]");
        }));

    // removeKey(id, objectId, field, time): boolean.
    ns.SetProperty("removeKey", runtime.NewFunction("removeKey",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            scene::Scene* s = SceneArg(c, argc, argv);
            bool ok = false;
            const uint32_t object = U32Arg(c, argc, argv, 1, ok);
            double t = 0;
            if (!s || !ok || argc < 4 || !JS_IsString(argv[2]) || JS_ToFloat64(c, &t, argv[3]) != 0) return Bool(c, false);
            const char* f = JS_ToCString(c, argv[2]);
            const std::string field = f ? f : "";
            JS_FreeCString(c, f);
            const scene::KeyField kf = field == "size" ? scene::KeyField::Size : field == "shown" ? scene::KeyField::Shown : field == "turn" ? scene::KeyField::Turn : scene::KeyField::Position;
            if (field != "position" && field != "size" && field != "shown" && field != "turn") return Bool(c, false);
            const bool done = s->RemoveKey(object, kf, t);
            if (done && svc) svc->MarkRenderDirty();
            return Bool(c, done);
        }));

    // setEvent(id, name, time): boolean; a name again moves it.
    // removeEvent(id, name): boolean. events(id): [{ name, time }] | null.
    ns.SetProperty("setEvent", runtime.NewFunction("setEvent",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            scene::Scene* s = SceneArg(c, argc, argv);
            double t = 0;
            if (!s || argc < 3 || !JS_IsString(argv[1]) || JS_ToFloat64(c, &t, argv[2]) != 0) return Bool(c, false);
            const char* n = JS_ToCString(c, argv[1]);
            const std::string name = n ? n : "";
            JS_FreeCString(c, n);
            return Bool(c, s->SetEvent(name, t));
        }));
    ns.SetProperty("removeEvent", runtime.NewFunction("removeEvent",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            scene::Scene* s = SceneArg(c, argc, argv);
            if (!s || argc < 2 || !JS_IsString(argv[1])) return Bool(c, false);
            const char* n = JS_ToCString(c, argv[1]);
            const std::string name = n ? n : "";
            JS_FreeCString(c, n);
            return Bool(c, s->RemoveEvent(name));
        }));
    ns.SetProperty("events", runtime.NewFunction("events",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            scene::Scene* s = SceneArg(c, argc, argv);
            if (!s) return JSValue(c, JS_NULL);
            std::string out = "[";
            for (const scene::Event& e : s->Events()) {
                if (out.size() > 1) out += ",";
                out += "{\"name\":" + json::Quote(e.name) + ",\"time\":" + TimeNum(e.time) + "}";
            }
            return Parsed(c, out + "]");
        }));

    // setTime(id, seconds): boolean, true when a body took a new pose. Each
    // mesh object with clip blocks poses at that time; a new time redraws
    // the viewport (its effects and lights move with it).
    ns.SetProperty("setTime", runtime.NewFunction("setTime",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            scene::Scene* s = SceneArg(c, argc, argv);
            double t = 0;
            if (!s || argc < 2 || JS_ToFloat64(c, &t, argv[1]) != 0) return Bool(c, false);
            const bool moved = t != s->Time();
            const bool changed = s->SetTime(t);
            if ((changed || moved) && svc) svc->MarkRenderDirty();
            return Bool(c, changed);
        }));

    // bounds(id, objectId?): { min, max } | null. An object's box (a
    // folder's subtree), or the whole shown scene.
    ns.SetProperty("bounds", runtime.NewFunction("bounds",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            scene::Scene* s = SceneArg(c, argc, argv);
            if (!s) return JSValue(c, JS_NULL);
            bool ok = false;
            const uint32_t object = argc >= 2 && !JS_IsUndefined(argv[1]) ? U32Arg(c, argc, argv, 1, ok) : scene::kNoObject;
            double lo[3], hi[3];
            const bool any = s->ObjectBounds(object, lo, hi);
            return Parsed(c, BoxJson(any, lo, hi));
        }));

    // pick(id, { width, height, camera?, x, y }): { object, placement,
    // distance } | null. What the pixel (x, y) of that render shows; the
    // camera as render frames it when not given. placement is the set's
    // index, -1 for a single object.
    ns.SetProperty("pick", runtime.NewFunction("pick",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            scene::Scene* s = SceneArg(c, argc, argv);
            json::Value opts;
            if (!s || argc < 2 || !ToCoreJson(c, argv[1], opts) || !opts.IsObject()) return JSValue(c, JS_NULL);
            const double w = opts.NumberOr("width", 0), h = opts.NumberOr("height", 0);
            if (!(w >= 1) || !(h >= 1)) {
                tLastError = "pick takes { width, height, x, y }";
                return JSValue(c, JS_NULL);
            }
            double lo[3], hi[3];
            const bool any = s->Bounds(lo, hi);
            const mesh::OrbitCamera cam = mesh::ReadCamera(opts.FindObject("camera"), mesh::FrameBounds(any ? lo : nullptr, any ? hi : nullptr, w / h));
            double o[3], d[3];
            mesh::RayAt(cam, w / h, w, h, opts.NumberOr("x", 0), opts.NumberOr("y", 0), o, d);
            const scene::Hit hit = s->Pick(o, d);
            if (hit.object == scene::kNoObject) return JSValue(c, JS_NULL);
            return Parsed(c, "{\"object\":" + std::to_string(hit.object) + ",\"placement\":" + std::to_string(hit.placement) + ",\"distance\":" + Num(hit.distance) + "}");
        }));

    // render(id, { width, height, supersample?, camera?, cull?, effects? }):
    // as sceneView.render, the scene's shown objects and the effects'
    // particles (AddEffectSprites). An OwnedTexture.
    ns.SetProperty("render", runtime.NewFunction("render",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            scene::Scene* s = SceneArg(c, argc, argv);
            if (!s || !svc || !svc->renderer || !svc->textures || argc < 2) return JSValue(c, JS_NULL);
            SceneView* v = s->View(*svc->renderer);
            if (!v) {
                tLastError = "this renderer has no scene pass yet";
                return JSValue(c, JS_NULL);
            }
            std::vector<MeshSprite> sprites;
            std::vector<MeshSpritePicture> pictures;
            s->Sprites(sprites, &pictures);
            if (!AddEffectSprites(c, svc, argv[1], sprites, pictures)) return JSValue(c, JS_NULL);
            MeshSceneLight lights;
            s->Lights(lights);
            return RenderView(c, svc, v, argv[1], &s->Light(), &sprites, &lights, s, &pictures);
        }));

    ns.SetProperty("lastError", runtime.NewFunction("lastError",
        [](JSContext* c, int, ::JSValue*) -> JSValue { return Str(c, tLastError); }));

    magerieNS.SetProperty("scene", std::move(ns));
}

} // namespace

void SceneBindings::Register(JSRuntime& runtime, JSValue& magerieNS) {
    JSValue ns = runtime.NewObject();

    // create(): id ("sceneview_<n>"), an empty view. The caller releases it.
    ns.SetProperty("create", runtime.NewFunction("create",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->sceneViews || !svc->renderer) return JSValue(c, JS_NULL);
            std::string id = svc->sceneViews->Create(*svc->renderer);
            NoteCreated(c, LedgerKind::SceneView, id);
            return Str(c, id);
        }));

    // release(id): boolean; its kept surfaces go with it.
    ns.SetProperty("release", runtime.NewFunction("release",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SceneViewRegistry* views = Views(c);
            if (!views || argc < 1 || !JS_IsString(argv[0])) return Bool(c, false);
            const std::string id = StringArg(c, argv[0]);
            const bool ok = views->Release(id);
            if (ok) NoteReleased(c, LedgerKind::SceneView, id);
            return Bool(c, ok);
        }));

    // count(): how many views are live.
    ns.SetProperty("count", runtime.NewFunction("count",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            SceneViewRegistry* views = Views(c);
            return JSValue(c, JS_NewInt32(c, views ? static_cast<int32_t>(views->Count()) : 0));
        }));

    // addSource(id, meshId, albedo?): the source's index, or -1. meshId is an
    // editable mesh ("meshedit_<n>") or a snapshot ("mesh_<n>"), read now:
    // a later edit to it does not reach the view.
    ns.SetProperty("addSource", runtime.NewFunction("addSource",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            SceneView* v = ViewArg(c, argc, argv);
            if (!v || !svc || !svc->meshes || argc < 2 || !JS_IsString(argv[1])) return JSValue(c, JS_NewInt32(c, -1));
            const std::string meshId = StringArg(c, argv[1]);
            int index = -1;
            if (mesh::MeshEngine* e = svc->meshes->Get(meshId)) index = v->AddSource(e->Data());
            else if (auto snap = svc->meshes->GetSnapshot(meshId)) index = v->AddSource(*snap);
            else {
                tLastError = "no mesh or snapshot with that id";
                return JSValue(c, JS_NewInt32(c, -1));
            }
            if (index < 0) tLastError = "the mesh has no faces, or this renderer keeps no surfaces";
            if (index >= 0 && argc >= 3 && JS_IsString(argv[2])) v->SetSourceAlbedo(index, StringArg(c, argv[2]));
            return JSValue(c, JS_NewInt32(c, index));
        }));

    // place(id, rows: Float32Array): true, or false with lastError and
    // nothing placed. 11 floats a placement: source, tx ty tz, qx qy qz qw,
    // sx sy sz.
    ns.SetProperty("place", runtime.NewFunction("place",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SceneView* v = ViewArg(c, argc, argv);
            if (!v || argc < 2) return Bool(c, false);
            const JSBytes b = ReadJSBytes(c, argv[1]);
            if (!b.ok || b.typedArrayType != JS_TYPED_ARRAY_FLOAT32 || b.size % (11 * sizeof(float)) != 0) {
                tLastError = "place takes a Float32Array of 11 numbers a placement";
                return Bool(c, false);
            }
            std::string error;
            if (!v->Place(reinterpret_cast<const float*>(b.data), b.size / (11 * sizeof(float)), error)) {
                tLastError = error;
                return Bool(c, false);
            }
            return Bool(c, true);
        }));

    // clear(id): every placement gone; the sources stay.
    ns.SetProperty("clear", runtime.NewFunction("clear",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SceneView* v = ViewArg(c, argc, argv);
            if (!v) return Bool(c, false);
            v->ClearPlacements();
            return Bool(c, true);
        }));

    // setCellSize(id, metres): the culling cells' side, X and Z.
    ns.SetProperty("setCellSize", runtime.NewFunction("setCellSize",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SceneView* v = ViewArg(c, argc, argv);
            double m = 0;
            if (!v || argc < 2 || JS_ToFloat64(c, &m, argv[1]) != 0 || !(m > 0)) return Bool(c, false);
            v->SetCellSize(m);
            return Bool(c, true);
        }));

    // info(id): { sources, placements, bounds: { min, max } | null }
    ns.SetProperty("info", runtime.NewFunction("info",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            SceneView* v = ViewArg(c, argc, argv);
            if (!v) return JSValue(c, JS_NULL);
            double lo[3], hi[3];
            std::string bounds = "null";
            if (v->Bounds(lo, hi))
                bounds = "{\"min\":[" + Num(lo[0]) + "," + Num(lo[1]) + "," + Num(lo[2]) + "],\"max\":[" + Num(hi[0]) + "," + Num(hi[1]) + "," + Num(hi[2]) + "]}";
            return Parsed(c, "{\"sources\":" + std::to_string(v->SourceCount()) + ",\"placements\":" + std::to_string(v->PlacementCount()) +
                                 ",\"bounds\":" + bounds + "}");
        }));

    // render(id, { width, height, supersample?, camera?, cull? }):
    // { textureId, width, height, camera, stats } | null. The scene through
    // the mesh view pass (core/MeshView.h): the studio light, a transparent
    // background, every source's visible instances in one draw. The camera
    // frames the placed scene unless given. stats: what was drawn, and
    // cpuMs, the cull and the encode (the GPU's work is not in it).
    // An OwnedTexture: the caller releases it.
    ns.SetProperty("render", runtime.NewFunction("render",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            const BindingServices* svc = JSRuntime::Services(c);
            SceneView* v = ViewArg(c, argc, argv);
            if (!v || !svc || !svc->renderer || !svc->textures || argc < 2) return JSValue(c, JS_NULL);
            return RenderView(c, svc, v, argv[1]);
        }));

    // lastError(): why the last failed call failed ("" if none did)
    ns.SetProperty("lastError", runtime.NewFunction("lastError",
        [](JSContext* c, int, ::JSValue*) -> JSValue { return Str(c, tLastError); }));

    magerieNS.SetProperty("sceneView", std::move(ns));
    RegisterScenes(runtime, magerieNS);
}

} // namespace magerie
