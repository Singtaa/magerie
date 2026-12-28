// The Parts panel's half of MeshViewElement (mesh/MeshParts.h): a row's
// parts selected as faces, through the select op, so the selection count
// and the redraw follow as they do for a click in the view; and the picture
// each material slot's parts draw with.

#include "elements/MeshViewElement.h"
#include "mesh/MeshData.h"
#include "mesh/MeshDraw.h"
#include "renderer/TextureRegistry.h"

#include <string>

namespace magerie {

bool MeshViewElement::SelectParts(const std::vector<int>& parts, const std::string& how) {
    if (!Engine() || _drag != Drag::None || _mode != mesh::EditMode::Face) return false;
    if (how != "set" && how != "add" && how != "remove") return false;
    CancelLive();
    std::string list;
    for (int p : parts) list += (list.empty() ? "" : ",") + std::to_string(p);
    if (!RunOp("{\"op\":\"select\",\"parts\":[" + list + "],\"mode\":\"" + how + "\"}")) return false;
    EmitSelection();
    return true;
}

std::vector<void*> MeshViewElement::SlotPictures(const mesh::MeshData& m) const {
    const auto texture = [&](const std::string& id) -> void* {
        return (!id.empty() && s_textures && m.HasUVs()) ? s_textures->GetTexture(id) : nullptr;
    };
    std::vector<void*> pictures(1, texture(AlbedoNow()));
    for (size_t i = 1; i < _slotAlbedos.size() && i < static_cast<size_t>(kMeshMaxSlots); ++i) {
        // A slot on slot 0's picture follows a stroke on it as slot 0 does.
        const bool shared = !_slotAlbedos[i].empty() && _slotAlbedos[i] == _albedo;
        pictures.push_back(shared ? pictures[0] : texture(_slotAlbedos[i]));
    }
    return pictures;
}

std::vector<void*> MeshViewElement::SlotGlows(const mesh::MeshData& m, const std::vector<void*>& pictures) const {
    std::vector<void*> glows;
    for (size_t i = 0; i < _slotGlows.size() && i < static_cast<size_t>(kMeshMaxSlots); ++i) {
        const std::string& id = _slotGlows[i];
        void* glow = nullptr;
        if (!id.empty() && s_textures && (mesh::GlowHasUVs(m, i) || s_textures->IsOneColour(id))) {
            // One canvas for the colour and the glow: a stroke shows in both.
            glow = id == _albedo && pictures[0] ? pictures[0] : s_textures->GetTexture(id);
        }
        glows.push_back(glow);
    }
    return glows;
}

} // namespace magerie
