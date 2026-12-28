#include "mesh/MeshSlots.h"

#include "json/Json.h"

#include <algorithm>
#include <cmath>
#include <cstdio>

namespace magerie::mesh {

namespace {

std::string SwatchHex(int slot) {
    float c[4];
    SlotSwatch(slot, c);
    char hex[8];
    std::snprintf(hex, sizeof hex, "#%02x%02x%02x", static_cast<int>(std::lround(c[0] * 255)), static_cast<int>(std::lround(c[1] * 255)),
                  static_cast<int>(std::lround(c[2] * 255)));
    return hex;
}

const std::string kUsage =
    "slots: set [{ slot, name?, mode?: \"opaque\"|\"alphaTest\"|\"alphaBlend\"|\"additive\", cutoff?, twoSided?, unlit?, glowSecondUVs?, color?: [r,g,b,a] }], "
    "remove [slots]; up to " + std::to_string(kMaxSlots) + " slots, slot 0 always";

std::string Number(double v) {
    char buf[32];
    std::snprintf(buf, sizeof buf, "%.6g", v);
    return buf;
}

bool SlotNumber(const json::Value* v, size_t& out) {
    const double d = v && v->IsNumber() ? v->AsNumber() : -1;
    if (!std::isfinite(d) || d < 0 || d >= static_cast<double>(kMaxSlots) || d != std::floor(d)) return false;
    out = static_cast<size_t>(d);
    return true;
}

// One `set` entry onto `slot`; false with the reason.
bool SetFields(const json::Value& item, MaterialSlot& slot, std::string& error) {
    if (const json::Value* v = item.Find("name")) {
        if (!v->IsString() || v->AsString().empty() || v->AsString().size() > 64) {
            error = "slots: name is text, 1 to 64 bytes";
            return false;
        }
        slot.name = v->AsString();
    }
    if (const json::Value* v = item.Find("mode")) {
        if (!v->IsString() || !SlotModeFromName(v->AsString(), slot.mode)) {
            error = "slots: mode is \"opaque\", \"alphaTest\", \"alphaBlend\" or \"additive\"";
            return false;
        }
    }
    if (const json::Value* v = item.Find("cutoff")) {
        if (!v->IsNumber() || !std::isfinite(v->AsNumber()) || v->AsNumber() < 0 || v->AsNumber() > 1) {
            error = "slots: cutoff is a number, 0 to 1";
            return false;
        }
        slot.cutoff = static_cast<float>(v->AsNumber());
    }
    for (const auto& [key, field] : std::initializer_list<std::pair<const char*, bool*>>{{"twoSided", &slot.twoSided}, {"unlit", &slot.unlit}, {"glowSecondUVs", &slot.glowSecondUVs}}) {
        const json::Value* v = item.Find(key);
        if (!v) continue;
        if (!v->IsBool()) {
            error = std::string("slots: ") + key + " is true or false";
            return false;
        }
        *field = v->AsBool();
    }
    if (const json::Value* v = item.Find("color")) {
        const bool ok = v->IsArray() && (v->AsArray().size() == 3 || v->AsArray().size() == 4) &&
                        std::all_of(v->AsArray().begin(), v->AsArray().end(), [](const json::Value& c) {
                            return c.IsNumber() && std::isfinite(c.AsNumber()) && c.AsNumber() >= 0 && c.AsNumber() <= 1;
                        });
        if (!ok) {
            error = "slots: color is [r, g, b] or [r, g, b, a], each 0 to 1";
            return false;
        }
        for (size_t i = 0; i < 4; ++i) slot.color[i] = i < v->AsArray().size() ? static_cast<float>(v->AsArray()[i].AsNumber()) : 1.0f;
        slot.white = slot.color[0] == 1 && slot.color[1] == 1 && slot.color[2] == 1;
    }
    return true;
}

} // namespace

const char* SlotModeName(SlotMode mode) {
    switch (mode) {
        case SlotMode::AlphaTest: return "alphaTest";
        case SlotMode::AlphaBlend: return "alphaBlend";
        case SlotMode::Additive: return "additive";
        default: return "opaque";
    }
}

bool SlotModeFromName(const std::string& name, SlotMode& out) {
    for (SlotMode m : {SlotMode::Opaque, SlotMode::AlphaTest, SlotMode::AlphaBlend, SlotMode::Additive}) {
        if (name == SlotModeName(m)) {
            out = m;
            return true;
        }
    }
    return false;
}

void SlotSwatch(int slot, float rgba[4]) {
    // One a slot, the first teal, magenta, green, violet, sky, rose, slate,
    // periwinkle; none past them nearer another than two of those are. Away
    // from the selection's orange (#ff9e29), the hover's pale gold and the
    // grid's red X and blue Z axes, each light enough for the theme's
    // textInverse (#202020) at 4.5:1 on it.
    static constexpr uint8_t kSwatches[][3] = {
        {0x2b, 0xb3, 0xa3}, {0xd3, 0x5f, 0xb7}, {0x6d, 0xbe, 0x45}, {0x9d, 0x80, 0xe8},
        {0x4f, 0xb8, 0xe6}, {0xe8, 0x68, 0x7b}, {0x8a, 0x9b, 0xb0}, {0x8f, 0x9c, 0xff},
        {0xff, 0xd7, 0xd2}, {0x23, 0xff, 0xd7}, {0xff, 0x9b, 0xff}, {0xc3, 0xeb, 0x46},
        {0xb4, 0xc3, 0x9b}, {0xff, 0xa0, 0x96}, {0x9b, 0xe1, 0xff}, {0x78, 0x91, 0x46},
        {0xc8, 0xb4, 0xdc}, {0xc8, 0xf0, 0xb9}, {0x50, 0xe6, 0x82}, {0x46, 0xd7, 0xc8},
        {0xaf, 0x7d, 0x73}, {0x00, 0x96, 0xbe}, {0xff, 0x78, 0xbe}, {0x05, 0xa5, 0x37},
        {0xc8, 0x8c, 0xb9}, {0xd7, 0x7d, 0xf5}, {0xfa, 0xc3, 0xff}, {0x91, 0xaa, 0x78},
        {0xc8, 0xa0, 0x8c}, {0xaa, 0xcd, 0x5a}, {0x00, 0x9b, 0x73}, {0x9b, 0x7d, 0xaf},
    };
    constexpr int kCount = static_cast<int>(sizeof kSwatches / sizeof kSwatches[0]);
    static_assert(kCount == static_cast<int>(kMaxSlots), "a swatch a slot");
    const uint8_t* c = kSwatches[((slot % kCount) + kCount) % kCount];
    for (int k = 0; k < 3; ++k) rgba[k] = c[k] / 255.0f;
    rgba[3] = 1.0f;
}

std::string SlotsInfoJson(const MeshData& mesh) {
    std::string s = ",\"slots\":[";
    for (size_t i = 0; i < mesh.Slots().size(); ++i) {
        const MaterialSlot& slot = mesh.Slots()[i];
        s += std::string(i ? "," : "") + "{\"slot\":" + std::to_string(i) + ",\"name\":" + json::Quote(slot.name) +
             ",\"mode\":\"" + SlotModeName(slot.mode) + "\",\"cutoff\":" + Number(slot.cutoff) +
             ",\"twoSided\":" + (slot.twoSided ? "true" : "false") + ",\"unlit\":" + (slot.unlit ? "true" : "false") +
             ",\"color\":[" + Number(slot.color[0]) + "," + Number(slot.color[1]) + "," + Number(slot.color[2]) + "," + Number(slot.color[3]) + "]" + (slot.white ? ",\"white\":true" : "") + (slot.glowSecondUVs ? ",\"glowSecondUVs\":true" : "") + ",\"swatch\":\"" + SwatchHex(static_cast<int>(i)) + "\"}";
    }
    return s + "]";
}

bool RunSlots(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    const json::Value* set = op.Find("set");
    const json::Value* remove = op.Find("remove");
    if ((!set && !remove) || (set && (!set->IsArray() || set->AsArray().empty())) || (remove && (!remove->IsArray() || remove->AsArray().empty()))) {
        error = kUsage;
        return false;
    }
    std::vector<MaterialSlot> slots = mesh.Slots();
    std::string label;
    size_t added = 0;
    if (set) {
        for (const json::Value& item : set->AsArray()) {
            size_t n = 0;
            if (!item.IsObject() || !SlotNumber(item.Find("slot"), n)) {
                error = kUsage;
                return false;
            }
            if (n > slots.size()) {
                error = "slots: slot " + std::to_string(n) + " is past the next one, " + std::to_string(slots.size());
                return false;
            }
            if (n == slots.size()) {
                slots.emplace_back();
                slots.back().name = "Material " + std::to_string(n + 1);
                ++added;
            }
            if (!SetFields(item, slots[n], error)) return false;
            if (item.Find("glowSecondUVs") && slots[n].glowSecondUVs && !mesh.Corners(CornerKind::GlowUV)) {
                error = "slots: glowSecondUVs needs a second set of UVs, and this mesh has none";
                return false;
            }
            if (set->AsArray().size() == 1) label = (added ? "New material slot " : "Material slot ") + slots[n].name;
        }
    }
    // Removed slots: their parts to slot 0, the slots after each down one.
    std::vector<MeshPart> parts = mesh.Parts();
    if (remove) {
        std::vector<size_t> gone;
        for (const json::Value& v : remove->AsArray()) {
            size_t n = 0;
            if (!SlotNumber(&v, n) || n >= slots.size()) {
                error = "slots: remove names slots 1 to " + std::to_string(slots.size() - 1);
                return false;
            }
            if (n == 0) {
                error = "slots: slot 0 stays; every mesh has it";
                return false;
            }
            if (std::find(gone.begin(), gone.end(), n) == gone.end()) gone.push_back(n);
        }
        std::sort(gone.begin(), gone.end());
        std::vector<uint8_t> to(slots.size(), 0);
        uint8_t next = 0;
        for (size_t i = 0; i < slots.size(); ++i) to[i] = std::binary_search(gone.begin(), gone.end(), i) ? 0 : next++;
        for (MeshPart& p : parts) p.slot = p.slot < to.size() ? to[p.slot] : 0;
        if (gone.size() == 1) label = "Delete material slot " + slots[gone[0]].name;
        for (auto it = gone.rbegin(); it != gone.rend(); ++it) slots.erase(slots.begin() + static_cast<std::ptrdiff_t>(*it));
        if (gone.size() > 1) label = "Delete " + std::to_string(gone.size()) + " material slots";
    }
    if (slots.size() > kMaxSlots) {
        error = "slots: a mesh has up to " + std::to_string(kMaxSlots) + " slots";
        return false;
    }
    auto m = std::make_shared<MeshData>(mesh);
    m->SetSlots(std::move(slots));
    m->SetParts(std::move(parts));
    // The last material on the second UVs gone, they go too.
    if (remove && std::none_of(m->Slots().begin(), m->Slots().end(), [](const MaterialSlot& s) { return s.glowSecondUVs; })) m->DropCorners(CornerKind::GlowUV);
    out.edit = true;
    out.geometry = true;  // what is drawn and saved changes
    out.label = label.empty() ? "Material slots" : label;
    out.factsJson = "\"slots\":" + std::to_string(m->Slots().size());
    out.replacement = std::move(m);
    out.inverse.kind = InverseRecord::Kind::WholeMesh;
    return true;
}

} // namespace magerie::mesh
