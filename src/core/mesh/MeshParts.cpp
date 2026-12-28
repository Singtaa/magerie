#include "mesh/MeshParts.h"

#include "json/Json.h"
#include "mesh/MeshPartFrame.h"
#include "mesh/MeshRebuild.h"

#include <algorithm>
#include <cmath>
#include <map>
#include <unordered_map>
#include <vector>

namespace magerie::mesh {

namespace {

std::string Plural(size_t n, const char* one, const char* many) {
    return std::to_string(n) + " " + (n == 1 ? one : many);
}

std::string NameOf(const MeshData& mesh, uint16_t part) {
    const MeshPart* p = mesh.FindPart(part);
    return p && !p->name.empty() ? p->name : "Submesh " + std::to_string(part);
}

// A part number from JSON: a whole number 0 to 65535.
bool PartNumber(const json::Value* v, uint16_t& out) {
    const double d = v && v->IsNumber() ? v->AsNumber() : -1;
    if (!std::isfinite(d) || d < 0 || d > 65535 || d != std::floor(d)) return false;
    out = static_cast<uint16_t>(d);
    return true;
}

bool PartList(const json::Value* v, std::vector<uint16_t>& out) {
    if (!v || !v->IsArray()) return false;
    for (const json::Value& x : v->AsArray()) {
        uint16_t n = 0;
        if (!PartNumber(&x, n)) return false;
        if (std::find(out.begin(), out.end(), n) == out.end()) out.push_back(n);
    }
    return true;
}

// The entry for `part` in `parts`, made (shown, unnamed) when there is none.
MeshPart& EntryOf(std::vector<MeshPart>& parts, uint16_t part) {
    auto it = std::find_if(parts.begin(), parts.end(), [&](const MeshPart& p) { return p.part == part; });
    if (it != parts.end()) return *it;
    parts.push_back(MeshPart{});
    parts.back().part = part;
    return parts.back();
}

// Every part the mesh has, in the table's order, then by number: what the
// panel lists, so an order or a merge can name a part with no entry yet.
std::vector<MeshPart> AllParts(const MeshData& mesh) {
    std::vector<MeshPart> parts = mesh.Parts();
    std::map<uint16_t, bool> faced;
    for (const Face& f : mesh.Faces()) faced[f.material] = true;
    for (const auto& [part, yes] : faced) if (!mesh.FindPart(part)) EntryOf(parts, part);
    return parts;
}

} // namespace

std::string PartsInfoJson(const MeshData& mesh) {
    // Per part: faces, triangles, selected faces. In the table's order, then
    // parts with no entry by number.
    struct Count { size_t faces = 0, triangles = 0, selected = 0; };
    std::map<uint16_t, Count> counts;
    for (const Face& f : mesh.Faces()) {
        Count& c = counts[f.material];
        ++c.faces;
        c.triangles += f.corners >= 3 ? f.corners - 2u : 0u;
        c.selected += (f.flags & kSelected) != 0;
    }
    if (mesh.Parts().empty() && counts.size() <= 1) return {};
    std::vector<uint16_t> order;
    for (const MeshPart& p : mesh.Parts()) order.push_back(p.part);
    for (const auto& [part, c] : counts) if (!mesh.FindPart(part)) order.push_back(part);
    const auto frames = FramesOf(mesh);
    std::string s = ",\"parts\":[";
    bool first = true;
    for (uint16_t part : order) {
        const MeshPart* p = mesh.FindPart(part);
        const auto it = counts.find(part);
        const Count c = it == counts.end() ? Count{} : it->second;
        s += std::string(first ? "" : ",") + "{\"part\":" + std::to_string(part) + ",\"name\":" + json::Quote(p ? p->name : "") +
             ",\"group\":" + json::Quote(p ? p->group : "") + ",\"variant\":" + json::Quote(p ? p->variant : "") +
             ",\"visible\":" + (!p || p->visible ? "true" : "false") + ",\"locked\":" + (p && p->locked ? "true" : "false") +
             ",\"shownByDefault\":" + (!p || p->shownByDefault ? "true" : "false") + ",\"faces\":" + std::to_string(c.faces) +
             ",\"triangles\":" + std::to_string(c.triangles) + ",\"selected\":" + std::to_string(c.selected) +
             ",\"slot\":" + std::to_string(mesh.SlotOfPart(part));
        if (const auto f = frames.find(part); f != frames.end()) s += ",\"frame\":" + FrameJson(f->second);
        s += "}";
        first = false;
    }
    return s + "]";
}

// The lowest part number no face and no entry uses.
uint16_t FreePart(const MeshData& mesh) {
    std::vector<char> used(65536, 0);
    for (const Face& f : mesh.Faces()) used[f.material] = 1;
    for (const MeshPart& p : mesh.Parts()) used[p.part] = 1;
    for (size_t n = 1; n < used.size(); ++n) if (!used[n]) return static_cast<uint16_t>(n);
    return 0;
}

void PutInNewPart(MeshData& m, size_t firstFace, const std::string& name) {
    if (firstFace >= m.Faces().size()) return;
    // Its number, before the new faces count as using one.
    uint16_t n = 0;
    if (firstFace > 0) {
        std::vector<char> used(65536, 0);
        for (size_t f = 0; f < firstFace; ++f) used[m.Faces()[f].material] = 1;
        for (const MeshPart& p : m.Parts()) used[p.part] = 1;
        for (size_t k = 1; k < used.size(); ++k) if (!used[k]) { n = static_cast<uint16_t>(k); break; }
    }
    for (size_t f = firstFace; f < m.Faces().size(); ++f) m.MutableFaces()[f].material = n;
    std::vector<MeshPart> parts = m.Parts();
    auto taken = [&](const std::string& s) { return std::any_of(parts.begin(), parts.end(), [&](const MeshPart& p) { return p.part != n && p.name == s; }); };
    std::string unique = name;
    for (int k = 2; taken(unique); ++k) unique = name + " " + std::to_string(k);
    auto it = std::find_if(parts.begin(), parts.end(), [&](const MeshPart& p) { return p.part == n; });
    if (it == parts.end()) {
        parts.push_back(MeshPart{});
        it = parts.end() - 1;
        it->part = n;
    }
    it->name = unique;
    m.SetParts(std::move(parts));
    m.ApplyPartVisibility();
}

namespace {

// A copy's name: its own where no part has it (a paste into another mesh)
// and it was named; else counted on from it: "Cube" gives "Cube 2", "Cube 2"
// "Cube 3", the unnamed "Submesh 0" "Submesh 1", the first name free (an
// unnamed part has the name the panel shows it by).
std::string NextCopyName(const std::string& name, bool named, const std::vector<MeshPart>& parts) {
    auto taken = [&](const std::string& s) {
        return std::any_of(parts.begin(), parts.end(), [&](const MeshPart& p) { return (p.name.empty() ? "Submesh " + std::to_string(p.part) : p.name) == s; });
    };
    if (named && !taken(name)) return name;
    std::string base = name;
    int k = 2;
    const size_t space = base.find_last_of(' ');
    if (space != std::string::npos && space > 0 && space + 1 < base.size() && base.size() - space <= 6 &&
        std::all_of(base.begin() + static_cast<std::ptrdiff_t>(space) + 1, base.end(), [](char ch) { return ch >= '0' && ch <= '9'; })) {
        k = std::stoi(base.substr(space + 1)) + 1;
        base = base.substr(0, space);
    }
    for (;; ++k) {
        const std::string candidate = base + " " + std::to_string(k);
        if (!taken(candidate)) return candidate;
    }
}

} // namespace

bool CarryParts(const MeshData& part, MeshData& m, std::unordered_map<uint16_t, uint16_t>& partOf, const char* op, std::string& error) {
    if (part.Parts().empty()) return true;
    uint32_t next = 1;
    for (const Face& f : m.Faces()) next = std::max<uint32_t>(next, f.material + 1u);
    for (const MeshPart& p : m.Parts()) next = std::max<uint32_t>(next, p.part + 1u);
    std::vector<MaterialSlot> slots = m.Slots();
    std::vector<MeshPart> parts = m.Parts();
    std::unordered_map<uint8_t, uint8_t> slotOf;
    for (const MeshPart& own : part.Parts()) {
        if (next > 0xFFFFu) {
            error = std::string(op) + ": the two meshes have too many submeshes between them";
            return false;
        }
        MeshPart p = own;
        p.part = static_cast<uint16_t>(next++);
        partOf[own.part] = p.part;
        auto known = slotOf.find(own.slot);
        if (known == slotOf.end()) {
            const MaterialSlot fallback;
            const MaterialSlot& want = own.slot < part.Slots().size() ? part.Slots()[own.slot] : (part.Slots().empty() ? fallback : part.Slots()[0]);
            size_t at = 0;
            while (at < slots.size() && !(slots[at] == want)) ++at;
            if (at == slots.size()) {
                if (slots.size() >= kMaxSlots) {
                    error = std::string(op) + ": the two meshes use more than " + std::to_string(kMaxSlots) + " materials between them";
                    return false;
                }
                slots.push_back(want);
            }
            known = slotOf.emplace(own.slot, static_cast<uint8_t>(at)).first;
        }
        p.slot = known->second;
        parts.push_back(std::move(p));
    }
    m.SetSlots(std::move(slots));
    m.SetParts(std::move(parts));
    return true;
}

void PutCopiesInNewParts(MeshData& m, size_t firstFace, const MeshData& source, bool sameSpace) {
    if (firstFace >= m.Faces().size()) return;
    std::vector<char> used(65536, 0);
    for (size_t f = 0; f < firstFace; ++f) used[m.Faces()[f].material] = 1;
    for (const MeshPart& p : m.Parts()) used[p.part] = 1;
    // The table, with an entry for each part the faces before the copies
    // use (AllParts' order), so the copies come after them in the panel.
    std::vector<MeshPart> parts = m.Parts();
    for (size_t k = 0; k < used.size(); ++k)
        if (used[k] && !m.FindPart(static_cast<uint16_t>(k))) EntryOf(parts, static_cast<uint16_t>(k));
    std::map<uint16_t, uint16_t> made;   // the source's part -> its copy's
    for (size_t f = firstFace; f < m.Faces().size(); ++f) {
        const uint16_t from = m.Faces()[f].material;
        auto it = made.find(from);
        if (it == made.end()) {
            uint16_t n = 0;
            for (size_t k = 1; k < used.size(); ++k) if (!used[k]) { n = static_cast<uint16_t>(k); break; }
            used[n] = 1;
            MeshPart copy;
            copy.part = n;
            const MeshPart* own = source.FindPart(from);
            copy.name = NextCopyName(NameOf(source, from), own && !own->name.empty(), parts);
            if (own) {
                copy.group = own->group;
                copy.variant = own->variant;
                copy.slot = own->slot < m.Slots().size() ? own->slot : 0;
                if (sameSpace && own->placed) {
                    copy.placed = true;
                    std::copy(own->origin, own->origin + 3, copy.origin);
                    std::copy(own->turn, own->turn + 3, copy.turn);
                    std::copy(own->size, own->size + 3, copy.size);
                }
            }
            parts.push_back(copy);
            it = made.emplace(from, n).first;
        }
        m.MutableFaces()[f].material = it->second;
    }
    m.SetParts(std::move(parts));
    m.ApplyPartVisibility();
}

void SelectAddedOnly(MeshData& m, size_t firstVert, size_t firstEdge, size_t firstFace) {
    auto mark = [](auto& list, size_t first) {
        for (size_t i = 0; i < list.size(); ++i) {
            if (i >= first) list[i].flags = static_cast<uint8_t>(list[i].flags | kSelected);
            else list[i].flags = static_cast<uint8_t>(list[i].flags & ~kSelected);
        }
    };
    mark(m.MutableVertices(), firstVert);
    mark(m.MutableEdges(), firstEdge);
    mark(m.MutableFaces(), firstFace);
}

bool RunPart(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    const json::Value* part = op.Find("part");
    const bool fresh = part && part->IsString() && part->AsString() == "new";
    const double n = fresh ? FreePart(mesh) : part && part->IsNumber() ? part->AsNumber() : -1;
    if (!std::isfinite(n) || n < 0 || n > 65535 || n != std::floor(n) || (fresh && n == 0)) {
        error = "part: part is a whole number, 0 to 65535, or \"new\": { op: \"part\", part: 1, faces: [ids], name? }";
        return false;
    }
    const json::Value* name = op.Find("name");
    if (name && (!name->IsString() || name->AsString().size() > 256)) {
        error = "part: name is text, up to 256 bytes";
        return false;
    }
    std::vector<int32_t> faces;
    if (!FacesOf(op, mesh, "part", faces, error)) return false;
    for (int32_t f : faces) {
        if (mesh.Faces()[static_cast<size_t>(f)].flags & kUntouchable) {
            error = "part: face " + std::to_string(mesh.Faces()[static_cast<size_t>(f)].id) + " is in a hidden or locked submesh";
            return false;
        }
    }
    auto m = std::make_shared<MeshData>(mesh);
    for (int32_t f : faces) m->MutableFaces()[static_cast<size_t>(f)].material = static_cast<uint16_t>(n);
    // Named (or new): its entry, made when the table has none for it.
    if (name || (fresh && !mesh.Parts().empty())) {
        std::vector<MeshPart> parts = mesh.Parts();
        auto it = std::find_if(parts.begin(), parts.end(), [&](const MeshPart& p) { return p.part == static_cast<uint16_t>(n); });
        if (it == parts.end()) {
            parts.push_back(MeshPart{});
            it = parts.end() - 1;
            it->part = static_cast<uint16_t>(n);
        }
        if (name) it->name = name->AsString();
        else if (it->name.empty()) it->name = "Submesh " + std::to_string(static_cast<int>(n));
        m->SetParts(std::move(parts));
    }
    m->ApplyPartVisibility();
    m->SetOrigin(MeshOrigin{MeshOrigin::Kind::Edited, {}, {}});
    out.edit = true;
    out.geometry = true;
    const MeshPart* named = m->FindPart(static_cast<uint16_t>(n));
    out.label = (fresh ? "New submesh " : "Submesh ") + (named && !named->name.empty() ? named->name : std::to_string(static_cast<int>(n))) + ": " +
                Plural(faces.size(), "face", "faces");
    out.factsJson = "\"part\":" + std::to_string(static_cast<int>(n));
    out.replacement = std::move(m);
    out.inverse.kind = InverseRecord::Kind::WholeMesh;
    return true;
}

// Labels each editable face by the piece it floods to, across edges inside
// one part (and, with `cut`, not across a cut edge); -1 for the rest.
// Answers the number of pieces.
static int32_t FloodPieces(const MeshData& mesh, const std::vector<uint8_t>* cut, std::vector<int32_t>& label) {
    const auto& faces = mesh.Faces();
    const auto& loops = mesh.Loops();
    label.assign(faces.size(), -1);
    int32_t pieces = 0;
    std::vector<int32_t> stack;
    for (size_t seed = 0; seed < faces.size(); ++seed) {
        if (label[seed] >= 0 || (faces[seed].flags & kUntouchable)) continue;
        label[seed] = pieces;
        stack.assign(1, static_cast<int32_t>(seed));
        while (!stack.empty()) {
            const int32_t f = stack.back();
            stack.pop_back();
            int32_t l = faces[static_cast<size_t>(f)].firstLoop;
            for (uint32_t c = 0; c < faces[static_cast<size_t>(f)].corners; ++c, l = loops[static_cast<size_t>(l)].next) {
                const int32_t e = loops[static_cast<size_t>(l)].e;
                if (cut && (*cut)[static_cast<size_t>(e)]) continue;
                for (int32_t r = loops[static_cast<size_t>(l)].radialNext; r != l && r != kNone; r = loops[static_cast<size_t>(r)].radialNext) {
                    const size_t g = static_cast<size_t>(loops[static_cast<size_t>(r)].f);
                    if (label[g] >= 0 || (faces[g].flags & kUntouchable) || faces[g].material != faces[static_cast<size_t>(f)].material) continue;
                    label[g] = pieces;
                    stack.push_back(static_cast<int32_t>(g));
                }
            }
        }
        ++pieces;
    }
    return pieces;
}

// RunSplitAtLoops: see MeshParts.h.
bool RunSplitAtLoops(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    std::vector<uint32_t> ids;
    bool present = false;
    if (!OpIds(op, "edges", ids, present)) {
        error = "Split at Selected Loops: edges is an array of edge ids";
        return false;
    }
    const json::Value* name = op.Find("name");
    if (name && (!name->IsString() || name->AsString().empty() || name->AsString().size() > 240)) {
        error = "Split at Selected Loops: name is text, 1 to 240 bytes";
        return false;
    }
    std::vector<uint8_t> cut(mesh.Edges().size(), 0);
    size_t given = 0;
    if (present) {
        for (uint32_t id : ids) {
            const int32_t e = mesh.IndexOfEdge(id);
            if (e == kNone) {
                error = "Split at Selected Loops: no edge " + std::to_string(id);
                return false;
            }
            cut[static_cast<size_t>(e)] = 1;
        }
        given = ids.size();
    } else {
        for (size_t e = 0; e < cut.size(); ++e) {
            cut[e] = (mesh.Edges()[e].flags & kSelected) ? 1 : 0;
            given += cut[e];
        }
    }
    if (given == 0) {
        error = "Select the edge loops to split at first (Edge Mode).";
        return false;
    }

    // A piece the cut makes is a region of an island it parts: the faces
    // that still join without crossing a selected edge.
    std::vector<int32_t> island, region;
    const int32_t islands = FloodPieces(mesh, nullptr, island);
    const int32_t regions = FloodPieces(mesh, &cut, region);
    if (regions == islands) {
        error = "Nothing to split: the selected edges don't close a loop all the way round, so the faces still join past them. Select whole loops.";
        return false;
    }
    const auto& faces = mesh.Faces();
    struct Region { int32_t id = 0, island = 0; size_t faces = 0, first = 0; uint16_t part = 0; };
    std::vector<Region> info(static_cast<size_t>(regions));
    std::vector<int32_t> perIsland(static_cast<size_t>(islands), 0);
    for (size_t f = faces.size(); f-- > 0;) {
        if (region[f] < 0) continue;
        Region& r = info[static_cast<size_t>(region[f])];
        if (r.faces++ == 0) ++perIsland[static_cast<size_t>(island[f])];
        r.id = region[f];
        r.island = island[f];
        r.first = f;
        r.part = faces[f].material;
    }
    // Per part, the regions of its parted islands, the most faces first (at
    // a tie, the one with the lowest face): the first keeps the part's
    // number, with any island of it the cut leaves whole.
    std::map<uint16_t, std::vector<Region>> byPart;
    for (const Region& r : info)
        if (perIsland[static_cast<size_t>(r.island)] > 1) byPart[r.part].push_back(r);
    std::vector<MeshPart> parts = AllParts(mesh);
    std::vector<char> used(65536, 0);
    for (const Face& f : faces) used[f.material] = 1;
    for (const MeshPart& p : parts) used[p.part] = 1;
    std::vector<uint16_t> partOf(static_cast<size_t>(regions), 0);
    std::vector<uint16_t> fresh;
    size_t pieces = 0;
    std::string names;
    for (auto& [part, list] : byPart) {
        std::sort(list.begin(), list.end(), [](const Region& a, const Region& b) { return a.faces != b.faces ? a.faces > b.faces : a.first < b.first; });
        const std::string base = name ? name->AsString() : NameOf(mesh, part);
        const auto at = std::find_if(parts.begin(), parts.end(), [&](const MeshPart& p) { return p.part == part; });
        MeshPart model = *at;
        model.locked = false;
        size_t after = static_cast<size_t>(at - parts.begin()) + 1;
        for (size_t k = 0; k < list.size(); ++k) {
            uint16_t n = part;
            if (k > 0) {
                n = 0;
                for (size_t c = 1; c < used.size(); ++c) if (!used[c]) { n = static_cast<uint16_t>(c); break; }
                if (n == 0) {
                    error = "Split at Selected Loops: the mesh has no part number left";
                    return false;
                }
                used[n] = 1;
                fresh.push_back(n);
                MeshPart entry = model;
                entry.part = n;
                entry.extras.clear();
                parts.insert(parts.begin() + static_cast<std::ptrdiff_t>(after++), entry);
            }
            partOf[static_cast<size_t>(list[k].id)] = n;
            EntryOf(parts, n).name = base + " " + std::to_string(k + 1);
        }
        pieces += list.size();
        names += (names.empty() ? "" : ", ") + NameOf(mesh, part);
    }
    auto m = std::make_shared<MeshData>(mesh);
    for (size_t f = 0; f < faces.size(); ++f) {
        if (region[f] < 0 || perIsland[static_cast<size_t>(island[f])] < 2) continue;
        m->MutableFaces()[f].material = partOf[static_cast<size_t>(region[f])];
    }
    m->SetParts(std::move(parts));
    m->ApplyPartVisibility();
    m->SetOrigin(MeshOrigin{MeshOrigin::Kind::Edited, {}, {}});
    out.edit = true;
    out.geometry = true;
    out.label = "Split " + names + " into " + Plural(pieces, "submesh", "submeshes");
    std::string made;
    for (uint16_t n : fresh) made += (made.empty() ? "" : ",") + std::to_string(n);
    out.factsJson = "\"parts\":[" + made + "]";
    out.replacement = std::move(m);
    out.inverse.kind = InverseRecord::Kind::WholeMesh;
    return true;
}

// RunParts: see MeshParts.h. Locked parts are never merged or deleted.
bool RunParts(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    const json::Value* set = op.Find("set");
    const json::Value* order = op.Find("order");
    const json::Value* merge = op.Find("merge");
    const json::Value* remove = op.Find("remove");
    const json::Value* reset = op.Find("reset");
    const json::Value* keep = op.Find("setDefault");
    const char* usage = "parts: set [{ part, name?, group?, variant?, visible?, locked?, slot? }], order [parts], merge { into, parts }, "
                        "remove [parts], reset: true or setDefault: true";
    if (!set && !order && !merge && !remove && !reset && !keep) {
        error = usage;
        return false;
    }
    if ((set && (!set->IsArray() || set->AsArray().empty())) || (reset && (!reset->IsBool() || !reset->AsBool())) ||
        (keep && (!keep->IsBool() || !keep->AsBool())) || (reset && keep)) {
        error = usage;
        return false;
    }
    std::vector<MeshPart> parts = mesh.Parts();
    std::string label;
    size_t shown = 0, hidden = 0;
    if (set) {
        for (const json::Value& item : set->AsArray()) {
            uint16_t n = 0;
            if (!item.IsObject() || !PartNumber(item.Find("part"), n)) {
                error = usage;
                return false;
            }
            MeshPart& entry = EntryOf(parts, n);
            for (const auto& [key, field] : std::initializer_list<std::pair<const char*, std::string*>>{
                     {"name", &entry.name}, {"group", &entry.group}, {"variant", &entry.variant}}) {
                const json::Value* v = item.Find(key);
                if (!v) continue;
                if (!v->IsString() || v->AsString().size() > 256) {
                    error = std::string("parts: ") + key + " is text, up to 256 bytes";
                    return false;
                }
                *field = field == &entry.group ? FolderPath(v->AsString()) : v->AsString();
                if (set->AsArray().size() == 1 && std::string(key) == "name") label = "Rename submesh to " + entry.name;
            }
            for (const auto& [key, field] : std::initializer_list<std::pair<const char*, bool*>>{{"visible", &entry.visible}, {"locked", &entry.locked}}) {
                const json::Value* v = item.Find(key);
                if (!v) continue;
                if (!v->IsBool()) {
                    error = std::string("parts: ") + key + " is true or false";
                    return false;
                }
                *field = v->AsBool();
                const std::string name = entry.name.empty() ? "Submesh " + std::to_string(entry.part) : entry.name;
                if (std::string(key) == "visible") {
                    (v->AsBool() ? shown : hidden) += 1;
                    if (set->AsArray().size() == 1) label = (v->AsBool() ? "Show " : "Hide ") + name;
                } else if (set->AsArray().size() == 1) {
                    label = (v->AsBool() ? "Lock " : "Unlock ") + name;
                }
            }
        }
        // A part's material slot (MeshSlots.h): one the mesh has.
        for (const json::Value& item : set->AsArray()) {
            const json::Value* v = item.Find("slot");
            if (!v) continue;
            const double d = v->IsNumber() ? v->AsNumber() : -1;
            if (!std::isfinite(d) || d < 0 || d >= static_cast<double>(mesh.Slots().size()) || d != std::floor(d)) {
                error = "parts: slot is one of the mesh's material slots, 0 to " + std::to_string(mesh.Slots().size() - 1);
                return false;
            }
            uint16_t n = 0;
            PartNumber(item.Find("part"), n);
            MeshPart& entry = EntryOf(parts, n);
            entry.slot = static_cast<uint8_t>(d);
            if (set->AsArray().size() == 1) {
                label = (entry.name.empty() ? "Submesh " + std::to_string(entry.part) : entry.name) + " to " + mesh.Slots()[entry.slot].name;
            }
        }
        if (set->AsArray().size() > 1 && shown + hidden == set->AsArray().size())
            label = hidden == 0 ? "Show " + Plural(shown, "submesh", "submeshes") : shown == 0 ? "Hide " + Plural(hidden, "submesh", "submeshes")
                                                                             : "Show " + std::to_string(shown) + ", hide " + std::to_string(hidden);
    }
    if (reset) {
        for (MeshPart& p : parts) p.visible = p.shownByDefault;
        label = "Submeshes as their default";
    }
    // The parts shown now become the default: Reset's target, and what an
    // export writes as each part's visibility.
    if (keep) {
        parts = AllParts(mesh);
        for (const MeshPart& p : mesh.Parts()) EntryOf(parts, p.part) = p;
        for (MeshPart& p : parts) p.shownByDefault = p.visible;
        label = "Set submeshes' default to what shows";
    }
    if (order) {
        std::vector<uint16_t> want;
        if (!PartList(order, want)) {
            error = "parts: order is an array of part numbers";
            return false;
        }
        // The named parts first, in that order; the rest after, as they were.
        std::vector<MeshPart> all = AllParts(mesh);
        for (const MeshPart& p : parts) EntryOf(all, p.part) = p;
        std::vector<MeshPart> sorted;
        for (uint16_t n : want) {
            auto it = std::find_if(all.begin(), all.end(), [&](const MeshPart& p) { return p.part == n; });
            if (it == all.end()) {
                error = "parts: no part " + std::to_string(n);
                return false;
            }
            sorted.push_back(*it);
        }
        for (const MeshPart& p : all) if (std::find(want.begin(), want.end(), p.part) == want.end()) sorted.push_back(p);
        parts = std::move(sorted);
        if (label.empty()) label = "Reorder submeshes";
    }
    // Merge and remove change faces: a locked part refuses them.
    std::vector<uint16_t> merged, removed;
    uint16_t into = 0;
    if (merge) {
        if (!merge->IsObject() || !PartNumber(merge->Find("into"), into) || !PartList(merge->Find("parts"), merged)) {
            error = "parts: merge is { into: part, parts: [parts] }";
            return false;
        }
        merged.erase(std::remove(merged.begin(), merged.end(), into), merged.end());
    }
    if (remove && !PartList(remove, removed)) {
        error = "parts: remove is an array of part numbers";
        return false;
    }
    for (const std::vector<uint16_t>* list : {&merged, &removed}) {
        for (uint16_t n : *list) {
            const MeshPart* p = mesh.FindPart(n);
            if (p && p->locked) {
                error = "parts: " + NameOf(mesh, n) + " is locked; unlock it first";
                return false;
            }
        }
    }
    if (merge && mesh.FindPart(into) && mesh.FindPart(into)->locked) {
        error = "parts: " + NameOf(mesh, into) + " is locked; unlock it first";
        return false;
    }
    const auto drop = [&](const std::vector<uint16_t>& gone) {
        parts.erase(std::remove_if(parts.begin(), parts.end(), [&](const MeshPart& p) {
            return std::find(gone.begin(), gone.end(), p.part) != gone.end();
        }), parts.end());
    };
    if (!removed.empty()) {
        // The parts' faces deleted; what no face uses any more goes with them.
        std::vector<char> gone(65536, 0);
        for (uint16_t n : removed) gone[n] = 1;
        MeshRebuild rb(mesh);
        size_t count = 0;
        for (int32_t f = 0; f < static_cast<int32_t>(mesh.Faces().size()); ++f) {
            if (gone[mesh.Faces()[static_cast<size_t>(f)].material]) {
                ++count;
                continue;
            }
            std::vector<int32_t> hs;
            for (int32_t v : mesh.FaceVertices(f)) hs.push_back(rb.Keep(v));
            rb.MakeFace(hs, f, f);
        }
        if (merge) {
            error = "parts: merge and remove go in two ops";
            return false;
        }
        const std::string words = removed.size() == 1 ? "Delete submesh " + NameOf(mesh, removed[0]) : "Delete " + Plural(removed.size(), "submesh", "submeshes");
        if (!rb.Finish(words + " (" + Plural(count, "face", "faces") + ")", out, error)) return false;
        drop(removed);
        out.replacement->SetParts(std::move(parts));
        out.replacement->ApplyPartVisibility();
        return true;
    }
    auto m = std::make_shared<MeshData>(mesh);
    if (merge) {
        if (merged.empty()) {
            error = "parts: merge names no part besides the one it merges into";
            return false;
        }
        std::vector<char> from(65536, 0);
        for (uint16_t n : merged) from[n] = 1;
        size_t moved = 0;
        for (Face& f : m->MutableFaces()) {
            if (!from[f.material]) continue;
            f.material = into;
            ++moved;
        }
        if (!mesh.FindPart(into) && !parts.empty()) EntryOf(parts, into);
        drop(merged);
        label = "Merge " + Plural(merged.size() + 1, "submesh", "submeshes") + " into " + NameOf(mesh, into) + " (" + Plural(moved, "face", "faces") + ")";
        m->SetOrigin(MeshOrigin{MeshOrigin::Kind::Edited, {}, {}});
    }
    m->SetParts(std::move(parts));
    m->ApplyPartVisibility();
    out.edit = true;
    out.geometry = true;  // what is drawn and saved changes
    out.label = label.empty() ? "Submeshes: " + Plural(set ? set->AsArray().size() : 0, "submesh", "submeshes") : label;
    out.replacement = std::move(m);
    out.inverse.kind = InverseRecord::Kind::WholeMesh;
    return true;
}

} // namespace magerie::mesh
