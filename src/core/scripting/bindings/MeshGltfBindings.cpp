#include "scripting/bindings/MeshGltfBindings.h"
#include "scripting/bindings/MeshModifyBindings.h"
#include "scripting/bindings/MeshPoseBindings.h"
#include "scripting/bindings/JSBytes.h"
#include "mesh/MeshData.h"
#include "mesh/MeshEngine.h"
#include "mesh/MeshGltf.h"

#include <string>
#include <vector>

namespace magerie {

void meshbind::RegisterGltf(JSRuntime& runtime, JSValue& ns) {
    // toGlb(id, name?, albedoPng?, thin?, attributes?): { bytes: ArrayBuffer, vertices, triangles, textured,
    // joints, clips, keys, unweighted } | null.
    // The mesh as a binary glTF 2.0 file (mesh/MeshGltf.h).
    ns.SetProperty("toGlb", runtime.NewFunction("toGlb",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            mesh::MeshEngine* e = meshbind::EngineArg(c, argc, argv);
            if (!e) return JSValue(c, JS_NULL);
            const std::string name = argc >= 2 && JS_IsString(argv[1]) ? meshbind::StringArg(c, argv[1]) : std::string();
            mesh::GlbFacts facts;
            std::string why;
            std::vector<uint8_t> png;
            if (argc >= 3) {
                const JSBytes given = ReadJSBytes(c, argv[2]);
                if (given.data) png.assign(given.data, given.data + given.size);
            }
            mesh::GlbOptions options;
            if (argc >= 4 && JS_IsNumber(argv[3])) JS_ToFloat64(c, &options.thin, argv[3]);
            if (!(options.thin > 0)) options.thin = 0;
            if (argc >= 5 && JS_IsArray(argv[4])) {
                int64_t count = 0;
                ::JSValue length = JS_GetPropertyStr(c, argv[4], "length");
                JS_ToInt64(c, &count, length);
                JS_FreeValue(c, length);
                for (int64_t i = 0; i < count && i < 64; ++i) {
                    ::JSValue item = JS_GetPropertyUint32(c, argv[4], static_cast<uint32_t>(i));
                    if (JS_IsString(item)) options.attributes.push_back(meshbind::StringArg(c, item));
                    JS_FreeValue(c, item);
                }
            }
            // slotPictures: a slot's PNG (index 1 on; null for none).
            if (argc >= 6 && JS_IsArray(argv[5])) {
                int64_t count = 0;
                ::JSValue length = JS_GetPropertyStr(c, argv[5], "length");
                JS_ToInt64(c, &count, length);
                JS_FreeValue(c, length);
                for (int64_t i = 0; i < count && i < static_cast<int64_t>(mesh::kMaxSlots); ++i) {
                    ::JSValue item = JS_GetPropertyUint32(c, argv[5], static_cast<uint32_t>(i));
                    options.slotPictures.emplace_back();
                    if (!JS_IsNull(item) && !JS_IsUndefined(item)) {
                        const JSBytes given = ReadJSBytes(c, item);
                        if (given.data) options.slotPictures.back().assign(given.data, given.data + given.size);
                    }
                    JS_FreeValue(c, item);
                }
            }
            std::vector<uint8_t> bytes = mesh::WriteGlb(e->Data(), name, &facts, &why, png.empty() ? nullptr : &png, &options);
            if (bytes.empty()) {
                meshbind::SetLastError(why);
                return JSValue(c, JS_NULL);
            }
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "bytes", JS_NewArrayBufferCopy(c, bytes.data(), bytes.size()));
            JS_SetPropertyStr(c, obj, "vertices", JS_NewInt64(c, facts.vertices));
            JS_SetPropertyStr(c, obj, "triangles", JS_NewInt64(c, facts.triangles));
            JS_SetPropertyStr(c, obj, "textured", JS_NewBool(c, facts.textured));
            JS_SetPropertyStr(c, obj, "joints", JS_NewInt64(c, facts.joints));
            JS_SetPropertyStr(c, obj, "clips", JS_NewInt64(c, facts.clips));
            JS_SetPropertyStr(c, obj, "keys", JS_NewInt64(c, facts.keys));
            JS_SetPropertyStr(c, obj, "unweighted", JS_NewInt64(c, facts.unweighted));
            return JSValue(c, obj);
        }));

    // glbPicture(bytes): { extension: "png" | "jpg", bytes: ArrayBuffer } | null.
    // The base colour picture inside a .glb file (mesh/MeshGltf.h).
    ns.SetProperty("glbPicture", runtime.NewFunction("glbPicture",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1) return JSValue(c, JS_NULL);
            const JSBytes file = ReadJSBytes(c, argv[0]);
            mesh::GlbPicture picture;
            if (!file.data || !mesh::ReadGlbPicture(file.data, file.size, picture)) return JSValue(c, JS_NULL);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "extension", JS_NewString(c, picture.extension.c_str()));
            JS_SetPropertyStr(c, obj, "bytes", JS_NewArrayBufferCopy(c, picture.bytes.data(), picture.bytes.size()));
            return JSValue(c, obj);
        }));

    // glbPictures(bytes): Array<{ extension, bytes } | null> | null. Each
    // material slot's base colour picture, in the slots the import makes; the
    // same object for slots that share one.
    ns.SetProperty("glbPictures", runtime.NewFunction("glbPictures",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1) return JSValue(c, JS_NULL);
            const JSBytes file = ReadJSBytes(c, argv[0]);
            std::vector<mesh::GlbPicture> pictures;
            if (!file.data || !mesh::ReadGlbPictures(file.data, file.size, pictures)) return JSValue(c, JS_NULL);
            ::JSValue list = JS_NewArray(c);
            for (size_t i = 0; i < pictures.size(); ++i) {
                ::JSValue item = JS_NULL;
                if (pictures[i].sameAs >= 0) {
                    item = JS_GetPropertyUint32(c, list, static_cast<uint32_t>(pictures[i].sameAs));
                } else if (!pictures[i].bytes.empty()) {
                    item = JS_NewObject(c);
                    JS_SetPropertyStr(c, item, "extension", JS_NewString(c, pictures[i].extension.c_str()));
                    JS_SetPropertyStr(c, item, "bytes", JS_NewArrayBufferCopy(c, pictures[i].bytes.data(), pictures[i].bytes.size()));
                }
                JS_SetPropertyUint32(c, list, static_cast<uint32_t>(i), item);
            }
            return JSValue(c, list);
        }));

    // glbGlows(bytes): Array<{ color, picture, baseOf?, secondUVs?, noRoom? } | null>
    // | null. Each slot's emissive (MeshGltf.h, GlbGlow), in glbPictures'
    // slots; the same picture object for glows that share one, and
    // baseOf for one that is a slot's base colour picture.
    ns.SetProperty("glbGlows", runtime.NewFunction("glbGlows",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1) return JSValue(c, JS_NULL);
            const JSBytes file = ReadJSBytes(c, argv[0]);
            std::vector<mesh::GlbPicture> base;
            std::vector<mesh::GlbGlow> glows;
            if (!file.data) return JSValue(c, JS_NULL);
            mesh::ReadGlbPictures(file.data, file.size, base);
            if (!mesh::ReadGlbGlows(file.data, file.size, base, glows)) return JSValue(c, JS_NULL);
            ::JSValue list = JS_NewArray(c);
            for (size_t i = 0; i < glows.size(); ++i) {
                const mesh::GlbGlow& glow = glows[i];
                ::JSValue item = JS_NULL;
                if (glow.Glows()) {
                    item = JS_NewObject(c);
                    ::JSValue color = JS_NewArray(c);
                    for (uint32_t k = 0; k < 3; ++k) JS_SetPropertyUint32(c, color, k, JS_NewFloat64(c, glow.color[k]));
                    JS_SetPropertyStr(c, item, "color", color);
                    ::JSValue picture = JS_NULL;
                    if (glow.picture.sameAs >= 0) {
                        ::JSValue other = JS_GetPropertyUint32(c, list, static_cast<uint32_t>(glow.picture.sameAs));
                        picture = JS_GetPropertyStr(c, other, "picture");
                        JS_FreeValue(c, other);
                    } else if (!glow.picture.bytes.empty()) {
                        picture = JS_NewObject(c);
                        JS_SetPropertyStr(c, picture, "extension", JS_NewString(c, glow.picture.extension.c_str()));
                        JS_SetPropertyStr(c, picture, "bytes", JS_NewArrayBufferCopy(c, glow.picture.bytes.data(), glow.picture.bytes.size()));
                    }
                    JS_SetPropertyStr(c, item, "picture", picture);
                    if (glow.sameAsBase >= 0) JS_SetPropertyStr(c, item, "baseOf", JS_NewInt32(c, glow.sameAsBase));
                    if (glow.secondUVs) JS_SetPropertyStr(c, item, "secondUVs", JS_TRUE);
                    if (glow.noRoom) JS_SetPropertyStr(c, item, "noRoom", JS_TRUE);
                }
                JS_SetPropertyUint32(c, list, static_cast<uint32_t>(i), item);
            }
            return JSValue(c, list);
        }));

    // glbFoldedMaterials(bytes): string[]. The used materials past the slots.
    ns.SetProperty("glbFoldedMaterials", runtime.NewFunction("glbFoldedMaterials",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            ::JSValue list = JS_NewArray(c);
            const JSBytes file = argc >= 1 ? ReadJSBytes(c, argv[0]) : JSBytes{};
            if (!file.data) return JSValue(c, list);
            const std::vector<std::string> names = mesh::GlbFoldedMaterials(file.data, file.size);
            for (size_t i = 0; i < names.size(); ++i) JS_SetPropertyUint32(c, list, static_cast<uint32_t>(i), JS_NewString(c, names[i].c_str()));
            return JSValue(c, list);
        }));
}

} // namespace magerie
