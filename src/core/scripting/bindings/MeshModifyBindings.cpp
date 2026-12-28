#include "scripting/bindings/MeshModifyBindings.h"
#include "scripting/bindings/MeshPoseBindings.h"
#include "scripting/bindings/BindingServices.h"
#include "scripting/bindings/RuntimeLedger.h"
#include "json/Json.h"
#include "mesh/MeshJoin.h"
#include "mesh/MeshData.h"
#include "mesh/MeshEngine.h"
#include "mesh/MeshFormat.h"
#include "mesh/MeshOps.h"
#include "mesh/MeshRegistry.h"
#include "mesh/MeshTerrain.h"
#include "async/TaskQueue.h"
#include "renderer/IRenderer.h"
#include "renderer/TextureRegistry.h"
#include "scripting/HeldCallback.h"

#include <memory>
#include <string>
#include <vector>

namespace magerie {

namespace {

mesh::MeshRegistry* Meshes(JSContext* c) {
    const BindingServices* svc = JSRuntime::Services(c);
    return svc ? svc->meshes : nullptr;
}

std::string Text(JSContext* c, ::JSValueConst v) {
    const char* s = JS_ToCString(c, v);
    if (!s) return {};
    std::string out(s);
    JS_FreeCString(c, s);
    return out;
}

/** { snapshot, vertices, faces, triangles, volume, lo, hi } for a new
 *  snapshot of `mesh`, refcount 1; JS null with lastError() when it cannot
 *  be kept. */
::JSValue ModifiedObject(JSContext* c, mesh::MeshRegistry* meshes, std::shared_ptr<mesh::MeshData> mesh, const char* op) {
    int32_t triangles = 0;
    for (const mesh::Face& f : mesh->Faces()) triangles += static_cast<int32_t>(f.corners) - 2;
    const int32_t vertices = static_cast<int32_t>(mesh->Vertices().size());
    const int32_t faces = static_cast<int32_t>(mesh->Faces().size());
    double lo[3] = {0, 0, 0}, hi[3] = {0, 0, 0};
    for (size_t v = 0; v < mesh->Vertices().size(); ++v) {
        for (int k = 0; k < 3; ++k) {
            const double x = mesh->Vertices()[v].co[k];
            if (v == 0 || x < lo[k]) lo[k] = x;
            if (v == 0 || x > hi[k]) hi[k] = x;
        }
    }
    // The enclosed volume (the divergence theorem over the faces as fans).
    double volume = 0;
    for (int32_t f = 0; f < faces; ++f) {
        const auto vs = mesh->FaceVertices(f);
        const float* a = mesh->Vertices()[vs[0]].co;
        for (size_t i = 1; i + 1 < vs.size(); ++i) {
            const float* b = mesh->Vertices()[vs[i]].co;
            const float* d = mesh->Vertices()[vs[i + 1]].co;
            const double cx = static_cast<double>(b[1]) * d[2] - static_cast<double>(b[2]) * d[1];
            const double cy = static_cast<double>(b[2]) * d[0] - static_cast<double>(b[0]) * d[2];
            const double cz = static_cast<double>(b[0]) * d[1] - static_cast<double>(b[1]) * d[0];
            volume += (a[0] * cx + a[1] * cy + a[2] * cz) / 6.0;
        }
    }
    const std::string id = meshes->Adopt(std::move(mesh));
    if (id.empty()) {
        meshbind::SetLastError(std::string(op) + ": the snapshot could not be kept");
        return JS_NULL;
    }
    NoteSnapshotRetained(c, id);
    ::JSValue obj = JS_NewObject(c);
    JS_SetPropertyStr(c, obj, "snapshot", JS_NewStringLen(c, id.data(), id.size()));
    JS_SetPropertyStr(c, obj, "vertices", JS_NewInt32(c, vertices));
    JS_SetPropertyStr(c, obj, "faces", JS_NewInt32(c, faces));
    JS_SetPropertyStr(c, obj, "triangles", JS_NewInt32(c, triangles));
    JS_SetPropertyStr(c, obj, "volume", JS_NewFloat64(c, volume));
    for (const auto& [name, box] : {std::pair<const char*, double*>{"lo", lo}, {"hi", hi}}) {
        ::JSValue list = JS_NewArray(c);
        for (uint32_t k = 0; k < 3; ++k) JS_SetPropertyUint32(c, list, k, JS_NewFloat64(c, box[k]));
        JS_SetPropertyStr(c, obj, name, list);
    }
    return obj;
}

JSValue Modified(JSContext* c, mesh::MeshRegistry* meshes, std::shared_ptr<mesh::MeshData> mesh, const char* op) {
    return JSValue(c, ModifiedObject(c, meshes, std::move(mesh), op));
}

/** A JS value as parsed JSON; false when it is not JSON. */
bool AsJson(JSContext* c, ::JSValueConst v, json::Value& out) {
    ::JSValue text = JS_JSONStringify(c, v, JS_UNDEFINED, JS_UNDEFINED);
    if (JS_IsException(text)) {
        ::JSValue ex = JS_GetException(c);
        JS_FreeValue(c, ex);
        return false;
    }
    const std::string s = Text(c, text);
    JS_FreeValue(c, text);
    return json::Parse(s, out);
}

// What terrain and terrainAsync are given: the packed heights' texture and
// the grid's settings, checked against each other.
struct TerrainArgs {
    TextureRegistry* textures = nullptr;
    std::string id;
    mesh::TerrainSettings settings;
};

bool ReadTerrainArgs(JSContext* c, int argc, ::JSValue* argv, TerrainArgs& out, std::string& why) {
    const BindingServices* svc = JSRuntime::Services(c);
    json::Value given;
    if (!svc || !svc->textures || argc < 2 || !JS_IsString(argv[0]) || !AsJson(c, argv[1], given) || !given.IsObject()) {
        why = "terrain: a texture id and { samples, size, height }";
        return false;
    }
    out.textures = svc->textures;
    out.id = Text(c, argv[0]);
    out.settings.samples = static_cast<int>(given.NumberOr("samples", 0));
    out.settings.size = given.NumberOr("size", 10.0);
    out.settings.height = given.NumberOr("height", 1.0);
    int w = 0, h = 0;
    if (!out.textures->GetTextureInfo(out.id, w, h) || w != out.settings.samples || h != out.settings.samples || out.settings.samples < 2) {
        why = "terrain: the packed heights are not samples x samples";
        return false;
    }
    return true;
}

} // namespace

void meshbind::RegisterModify(JSRuntime& runtime, JSValue& ns) {
    // modify(snapshotId, ops): { snapshot, vertices, faces, triangles, volume, lo, hi } | null.
    // A copy of the snapshot's mesh through the ops in order (any op record,
    // the Modifiers' among them), adopted as a new snapshot, refcount 1. No
    // engine, no undo: a node's params are its undo.
    ns.SetProperty("modify", runtime.NewFunction("modify",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            mesh::MeshRegistry* meshes = Meshes(c);
            if (!meshes || argc < 2 || !JS_IsString(argv[0])) {
                SetLastError("modify: a snapshot id and a list of ops");
                return JSValue(c, JS_NULL);
            }
            const std::shared_ptr<const mesh::MeshData> from = meshes->GetSnapshot(Text(c, argv[0]));
            if (!from) {
                SetLastError("modify: no such mesh snapshot");
                return JSValue(c, JS_NULL);
            }
            ::JSValue text = JS_JSONStringify(c, argv[1], JS_UNDEFINED, JS_UNDEFINED);
            if (JS_IsException(text)) {
                ::JSValue ex = JS_GetException(c);
                JS_FreeValue(c, ex);
                SetLastError("modify: the ops are not JSON");
                return JSValue(c, JS_NULL);
            }
            const std::string opsJson = Text(c, text);
            JS_FreeValue(c, text);
            json::Value ops;
            if (!json::Parse(opsJson, ops) || !ops.IsArray()) {
                SetLastError("modify: the ops are a list");
                return JSValue(c, JS_NULL);
            }
            auto mesh = std::make_shared<mesh::MeshData>(*from);
            for (const json::Value& op : ops.AsArray()) {
                mesh::OpOutcome outcome;
                std::string error;
                if (!mesh::RunOp(op, *mesh, outcome, error)) {
                    SetLastError(error);
                    return JSValue(c, JS_NULL);
                }
                if (outcome.replacement) mesh = outcome.replacement;
            }
            return Modified(c, meshes, std::move(mesh), "modify");
        }));

    // merge([{ snapshot, name, pictures? }]): { snapshot, ..., slotOf } | null.
    // The meshes as one new snapshot (mesh::MergeMeshes, MeshJoin.h), refcount
    // 1; slotOf[i][s] is piece i's slot s in it. No engine, no undo.
    ns.SetProperty("merge", runtime.NewFunction("merge",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            mesh::MeshRegistry* meshes = Meshes(c);
            json::Value list;
            if (!meshes || argc < 1 || !AsJson(c, argv[0], list) || !list.IsArray() || list.AsArray().empty()) {
                SetLastError("merge: a list of { snapshot, name, pictures? }");
                return JSValue(c, JS_NULL);
            }
            std::vector<std::shared_ptr<const mesh::MeshData>> held;
            std::vector<mesh::MergePiece> pieces;
            for (const json::Value& entry : list.AsArray()) {
                const json::Value* snap = entry.Find("snapshot");
                std::shared_ptr<const mesh::MeshData> from = snap && snap->IsString() ? meshes->GetSnapshot(snap->AsString()) : nullptr;
                if (!from) {
                    SetLastError("merge: no such mesh snapshot");
                    return JSValue(c, JS_NULL);
                }
                mesh::MergePiece piece;
                piece.mesh = from.get();
                piece.name = entry.StringOr("name", "Mesh");
                if (const json::Value* pics = entry.Find("pictures"); pics && pics->IsArray()) {
                    for (const json::Value& pic : pics->AsArray()) piece.pictures.push_back(pic.IsString() ? pic.AsString() : std::string());
                }
                held.push_back(std::move(from));
                pieces.push_back(std::move(piece));
            }
            mesh::MergeResult merged;
            std::string error;
            if (!mesh::MergeMeshes(pieces, merged, error)) {
                SetLastError(error);
                return JSValue(c, JS_NULL);
            }
            ::JSValue obj = ModifiedObject(c, meshes, std::move(merged.mesh), "merge");
            if (JS_IsNull(obj)) return JSValue(c, JS_NULL);
            ::JSValue slotOf = JS_NewArray(c);
            for (uint32_t i = 0; i < merged.slotOf.size(); ++i) {
                ::JSValue row = JS_NewArray(c);
                for (uint32_t k = 0; k < merged.slotOf[i].size(); ++k) JS_SetPropertyUint32(c, row, k, JS_NewInt32(c, merged.slotOf[i][k]));
                JS_SetPropertyUint32(c, slotOf, i, row);
            }
            JS_SetPropertyStr(c, obj, "slotOf", slotOf);
            return JSValue(c, obj);
        }));

    // terrain(textureId, { samples, size, height }): { snapshot, ... } | null.
    // The Terrain node's mesh (mesh/MeshTerrain.h) from a texture of packed
    // heights, samples x samples RGBA8 (the node's kernel writes it), built
    // in place: a read that waits on the GPU, for a pass that answers a read
    // leaving the board (a script's picture, an export). Answers as modify
    // does (refcount 1, the caller's), or null with lastError().
    ns.SetProperty("terrain", runtime.NewFunction("terrain",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            TerrainArgs args;
            std::string why;
            if (!ReadTerrainArgs(c, argc, argv, args, why)) {
                SetLastError(why);
                return JSValue(c, JS_NULL);
            }
            std::vector<uint8_t> px;
            int w = 0, h = 0;
            if (!args.textures->ReadTextureData(args.id, px, w, h) || w != args.settings.samples || h != args.settings.samples) {
                SetLastError("terrain: the heights could not be read");
                return JSValue(c, JS_NULL);
            }
            auto made = mesh::BuildTerrain(px.data(), px.size(), args.settings);
            mesh::MeshRegistry* meshes = Meshes(c);
            if (!made || !meshes) {
                SetLastError("terrain: the mesh could not be built");
                return JSValue(c, JS_NULL);
            }
            return JSValue(c, ModifiedObject(c, meshes, std::move(made), "terrain"));
        }));

    // terrainAsync(textureId, { samples, size, height }, callback): undefined.
    // terrain without a wait, for the board's own passes: the texture is read
    // back without a GPU wait and the grid built on a worker; `callback` gets
    // what terrain answers, once, on the main thread, a frame or more later.
    // The texture is held until its copy lands: the caller may release it.
    ns.SetProperty("terrainAsync", runtime.NewFunction("terrainAsync",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 3 || !JS_IsFunction(c, argv[2])) {
                SetLastError("terrainAsync: a texture id, settings and a callback");
                return JSValue(c, JS_UNDEFINED);
            }
            auto held = HoldJSCallback(c, JS_DupValue(c, argv[2]), "mesh.terrainAsync callback");
            // Every way out answers the callback once: the node awaits it.
            auto answer = [held](std::shared_ptr<mesh::MeshData> made, const std::string& why) {
                JSContext* cc = held->Context();
                if (!cc) return;
                mesh::MeshRegistry* meshes = Meshes(cc);
                if (!made || !meshes) SetLastError(why.empty() ? "terrain: the mesh could not be built" : why);
                ::JSValue arg = made && meshes ? ModifiedObject(cc, meshes, std::move(made), "terrain") : JS_NULL;
                ::JSValue result = held->Call(1, &arg);
                JS_FreeValue(cc, result);
                JS_FreeValue(cc, arg);
                held->Release();
            };
            TerrainArgs args;
            std::string why;
            const BindingServices* svc = JSRuntime::Services(c);
            if (!svc || !svc->tasks || !ReadTerrainArgs(c, argc, argv, args, why)) {
                answer(nullptr, why);
                return JSValue(c, JS_UNDEFINED);
            }
            TaskQueue* tasks = svc->tasks;
            TextureRegistry* textures = args.textures;
            const std::string id = args.id;
            const mesh::TerrainSettings settings = args.settings;
            using Made = std::shared_ptr<mesh::MeshData>;
            // `pack` gives the packed heights, tightly, on the worker.
            auto build = [tasks, answer, settings](std::function<std::vector<uint8_t>()> pack) {
                tasks->Submit<Made>(
                    [pack, settings]() -> Made {
                        const std::vector<uint8_t> px = pack();
                        return mesh::BuildTerrain(px.data(), px.size(), settings);
                    },
                    [answer](Made made) { answer(std::move(made), ""); },
                    nullptr, "meshTerrain");
            };
            textures->RetainTexture(id);
            const bool started = textures->ReadbackThen(id,
                [textures, id, build, answer](IRenderer::ReadbackState st, const IRenderer::ReadbackView& view) {
                    textures->ReleaseTexture(id);
                    if (st != IRenderer::ReadbackState::Ready || !view.data) {
                        answer(nullptr, "terrain: the heights could not be read");
                        return;
                    }
                    // The staging memory goes back to the pool once copied.
                    auto kept = std::make_shared<IRenderer::ReadbackView>(view);
                    build([kept]() {
                        std::vector<uint8_t> out(static_cast<size_t>(kept->width) * static_cast<size_t>(kept->height) * 4);
                        TextureRegistry::CopyReadbackToRGBA(*kept, out.data());
                        kept->owner.reset();
                        kept->data = nullptr;
                        return out;
                    });
                });
            if (!started) {
                // A texture the async copy cannot take: read it now, build on
                // the worker all the same.
                textures->ReleaseTexture(id);
                auto px = std::make_shared<std::vector<uint8_t>>();
                int rw = 0, rh = 0;
                if (!textures->ReadTextureData(id, *px, rw, rh) || rw != settings.samples || rh != settings.samples) {
                    answer(nullptr, "terrain: the heights could not be read");
                    return JSValue(c, JS_UNDEFINED);
                }
                build([px]() { return std::move(*px); });
            }
            return JSValue(c, JS_UNDEFINED);
        }));

    // pieceBytes(id): ArrayBuffer (.mmesh) | null. The selected faces as a
    // mesh of their own (mesh::SelectedPiece, MeshJoin.h): the 3D editor's
    // Copy, which join with part "new" pastes.
    ns.SetProperty("pieceBytes", runtime.NewFunction("pieceBytes",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            mesh::MeshEngine* e = EngineArg(c, argc, argv);
            if (!e) return JSValue(c, JS_NULL);
            mesh::MeshData piece;
            if (!mesh::SelectedPiece(e->Data(), piece)) {
                SetLastError("pieceBytes: no face is selected");
                return JSValue(c, JS_NULL);
            }
            const std::vector<uint8_t> bytes = mesh::Serialize(piece);
            return JSValue(c, JS_NewArrayBufferCopy(c, bytes.data(), bytes.size()));
        }));
}

} // namespace magerie
