#include "mesh/MeshFormatCorners.h"

#include "mesh/MeshLayers.h"

#include <algorithm>
#include <cmath>
#include <utility>

namespace magerie::mesh::format {

namespace {

struct Known {
    CornerKind kind;
    uint16_t since;           // the first version that holds it
    const char* notANumber;   // why the mesh would fail
    const char* what;         // the notice: "skipped the <what> (...)<then>"
    const char* then;
};

constexpr Known kKnown[] = {
    {CornerKind::Normal, 7, "a .mmesh with a non-finite normal", "authored normals", ""},
    {CornerKind::Colour, 8, "a .mmesh with a non-finite colour", "painted colours", ""},
    // A slot on them draws no glow, rather than one in the wrong places.
    {CornerKind::GlowUV, 9, "a .mmesh with a non-finite UV", "glow's own UVs", ": that glow is not drawn"},
};
static_assert(static_cast<uint8_t>(CornerKind::Normal) == layer::CornerNormal);
static_assert(static_cast<uint8_t>(CornerKind::Colour) == layer::CornerColour);
static_assert(static_cast<uint8_t>(CornerKind::GlowUV) == layer::CornerGlowUV);

const Known* Find(uint8_t kind) {
    for (const Known& k : kKnown) if (static_cast<uint8_t>(k.kind) == kind) return &k;
    return nullptr;
}

}  // namespace

bool IsCornerLayer(uint8_t kind) { return Find(kind) != nullptr; }

void PutCorners(std::vector<uint8_t>& o, const MeshData& m, const CornerLayer& layer) {
    const size_t each = static_cast<size_t>(CornerComponents(layer.kind));
    for (size_t fi = 0; fi < m.Faces().size(); ++fi) {
        for (int32_t li : m.FaceLoops(static_cast<int32_t>(fi))) {
            for (size_t c = 0; c < each; ++c) PutF32(o, layer.values[static_cast<size_t>(li) * each + c]);
        }
    }
}

bool CornerReads::Takes(uint8_t kind, uint16_t version) const {
    const Known* known = Find(kind);
    return known && version >= known->since &&
           std::none_of(_read.begin(), _read.end(), [&](const CornerLayer& l) { return l.kind == known->kind; });
}

const char* CornerReads::Read(uint8_t kind, size_t corners, Reader& r, std::string& notice) {
    const Known& known = *Find(kind);
    CornerLayer& layer = _read.emplace_back(CornerLayer{known.kind, {}});
    const auto skipped = [&](const char* why) { return std::string("skipped the ") + known.what + " (" + why + ")" + known.then; };
    const size_t count = corners * static_cast<size_t>(CornerComponents(known.kind));
    if (!r.Need(count * 4)) {
        notice = skipped("the layer is short");
        return "a truncated .mmesh";
    }
    layer.values.resize(count);
    bool finite = true;
    for (float& x : layer.values) {
        x = r.F32();
        finite = finite && std::isfinite(x);
        if (known.kind == CornerKind::Colour) x = std::clamp(x, 0.0f, 1.0f);
    }
    if (finite) return nullptr;
    layer.values.clear();
    notice = skipped("a value that is not a number");
    return known.notANumber;
}

void CornerReads::Drop(uint8_t kind) {
    for (CornerLayer& l : _read) if (static_cast<uint8_t>(l.kind) == kind) l.values.clear();
}

void CornerReads::MoveInto(MeshData& m) {
    for (CornerLayer& l : _read) {
        if (!l.values.empty() && l.values.size() == m.Loops().size() * static_cast<size_t>(CornerComponents(l.kind))) m.EnsureCorners(l.kind).values = std::move(l.values);
    }
    _read.clear();
}

}  // namespace magerie::mesh::format
