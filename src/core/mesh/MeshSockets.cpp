#include "mesh/MeshSockets.h"

#include "json/Json.h"
#include "mesh/MeshRig.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <memory>

namespace magerie::mesh {

namespace {

std::string Number(float v) {
    char buf[32];
    // A float holds 7 digits: past them is its rounding (0.05 reads 0.05).
    std::snprintf(buf, sizeof buf, "%.7g", static_cast<double>(v));
    return buf;
}

// An edge with one face: an open rim's.
bool OpenEdge(const MeshData& m, int32_t a, int32_t b) {
    const int32_t e = m.FindEdge(a, b);
    if (e == kNone) return false;
    const int32_t l = m.Edges()[static_cast<size_t>(e)].loop;
    return l != kNone && m.Loops()[static_cast<size_t>(l)].radialNext == l;
}

const char* kUsage = "markSocket: { name, verts: [vertex ids in loop order], kind?: \"socket\" | \"plug\", joint?, side?: \"L\" | \"R\" | \"\", twin?, takes?, blend? }, or { name, remove: true }";

} // namespace

std::string SocketRimLayer(const std::string& name) {
    return "socket." + name;
}

std::string SocketSkinLayer(const std::string& name) {
    return "skin." + name;
}

bool SocketRim(const MeshData& m, const std::string& name, std::vector<int32_t>& rim) {
    rim.clear();
    if (!m.FindSocket(name)) return false;
    const FloatLayer* layer = m.FindFloatLayer(SocketRimLayer(name));
    if (!layer) return false;
    std::vector<std::pair<int, int32_t>> placed;
    for (size_t v = 0; v < layer->values.size(); ++v) {
        const float place = layer->values[v];
        if (place >= 1) placed.emplace_back(static_cast<int>(std::lround(place)), static_cast<int32_t>(v));
    }
    std::sort(placed.begin(), placed.end());
    for (size_t i = 0; i < placed.size(); ++i) {
        if (placed[i].first != static_cast<int>(i) + 1) return false;
        rim.push_back(placed[i].second);
    }
    return rim.size() >= 3;
}

bool RunMarkSocket(const json::Value& op, const MeshData& mesh, OpOutcome& out, std::string& error) {
    const json::Value* nameValue = op.Find("name");
    if (!nameValue || !nameValue->IsString() || !IsLayerName(SocketRimLayer(nameValue->AsString()))) {
        error = "markSocket: name is 1 to 57 of A-Z a-z 0-9 _ - . (" + std::string(kUsage) + ")";
        return false;
    }
    const std::string name = nameValue->AsString();
    const std::string layerName = SocketRimLayer(name);
    auto m = std::make_shared<MeshData>(mesh);
    // The old rim goes, whatever comes next.
    if (const FloatLayer* old = m->FindFloatLayer(layerName)) {
        const std::vector<float> values = old->values;
        for (size_t v = 0; v < values.size(); ++v)
            if (values[v] != 0) m->SetFloat(layerName, static_cast<int32_t>(v), 0);
    }
    std::vector<MeshSocket> sockets = mesh.Sockets();
    sockets.erase(std::remove_if(sockets.begin(), sockets.end(), [&](const MeshSocket& s) { return s.name == name; }), sockets.end());

    const json::Value* remove = op.Find("remove");
    if (remove && remove->IsBool() && remove->AsBool()) {
        if (!mesh.FindSocket(name)) {
            error = "markSocket: the mesh has no socket \"" + name + "\"";
            return false;
        }
        m->SetSockets(std::move(sockets));
        out.edit = true;
        out.geometry = true;
        out.label = "Remove socket " + name;
        out.replacement = std::move(m);
        out.inverse.kind = InverseRecord::Kind::WholeMesh;
        return true;
    }

    const json::Value* verts = op.FindArray("verts");
    if (!verts) {
        error = kUsage;
        return false;
    }
    std::vector<int32_t> rim;
    for (const json::Value& v : verts->AsArray()) {
        const double id = v.IsNumber() ? v.AsNumber() : -1;
        const int32_t at = id >= 1 && id == std::floor(id) && id < 4294967296.0 ? mesh.IndexOfVertex(static_cast<uint32_t>(id)) : kNone;
        if (at == kNone) {
            error = "markSocket: verts are vertex ids of this mesh";
            return false;
        }
        if (std::find(rim.begin(), rim.end(), at) != rim.end()) {
            error = "markSocket: a rim names each vertex once";
            return false;
        }
        rim.push_back(at);
    }
    if (rim.size() < 3) {
        error = "markSocket: a rim has at least 3 vertices";
        return false;
    }
    for (size_t i = 0; i < rim.size(); ++i) {
        if (!OpenEdge(mesh, rim[i], rim[(i + 1) % rim.size()])) {
            error = "markSocket: the verts walk an open rim, each to the next by an edge with one face (vertex " +
                    std::to_string(mesh.Vertices()[static_cast<size_t>(rim[i])].id) + " to the next is not)";
            return false;
        }
    }

    MeshSocket s;
    s.name = name;
    if (const json::Value* kind = op.Find("kind")) {
        if (!kind->IsString() || (kind->AsString() != "socket" && kind->AsString() != "plug")) {
            error = "markSocket: kind is \"socket\" or \"plug\"";
            return false;
        }
        s.kind = kind->AsString() == "plug" ? SocketKind::Plug : SocketKind::Socket;
    }
    if (const json::Value* joint = op.Find("joint"); joint && !joint->IsNull()) {
        const Rig* rig = mesh.GetRig();
        const int32_t j = rig && joint->IsString() ? rig->JointIndex(joint->AsString()) : -1;
        if (j < 0) {
            error = "markSocket: joint names a joint of the mesh's skeleton";
            return false;
        }
        s.joint = rig->joints[static_cast<size_t>(j)].id;
    }
    const Side named = SideOf(name);
    s.side = named == Side::Left ? 1 : named == Side::Right ? 2 : 0;
    if (const json::Value* side = op.Find("side")) {
        const std::string text = side->IsString() ? side->AsString() : "?";
        if (text != "L" && text != "R" && !text.empty()) {
            error = "markSocket: side is \"L\", \"R\" or \"\" (the middle)";
            return false;
        }
        s.side = text == "L" ? 1 : text == "R" ? 2 : 0;
    }
    const std::pair<const char*, std::string*> texts[] = {{"twin", &s.twin}, {"takes", &s.takes}};
    for (const auto& [key, field] : texts) {
        const json::Value* v = op.Find(key);
        if (!v) continue;
        if (!v->IsString() || v->AsString().size() > 64) {
            error = std::string("markSocket: ") + key + " is text, up to 64 characters";
            return false;
        }
        *field = v->AsString();
    }
    if (const json::Value* blend = op.Find("blend")) {
        if (!blend->IsNumber() || !std::isfinite(blend->AsNumber()) || blend->AsNumber() < 0 || blend->AsNumber() > 100) {
            error = "markSocket: blend is a length in metres, 0 (the attach's own) to 100";
            return false;
        }
        s.blend = static_cast<float>(blend->AsNumber());
    }
    for (size_t i = 0; i < rim.size(); ++i) m->SetFloat(layerName, rim[i], static_cast<float>(i + 1));
    sockets.push_back(std::move(s));
    m->SetSockets(std::move(sockets));
    out.edit = true;
    out.geometry = true;
    out.label = (mesh.FindSocket(name) ? "Mark socket " : "New socket ") + name;
    out.factsJson = "\"socket\":" + json::Quote(name) + ",\"rim\":" + std::to_string(rim.size());
    out.replacement = std::move(m);
    out.inverse.kind = InverseRecord::Kind::WholeMesh;
    return true;
}

std::vector<uint8_t> SocketsLayerBytes(const MeshData& m) {
    std::vector<uint8_t> o;
    auto put = [&](uint32_t v, int bytes) {
        for (int i = 0; i < bytes; ++i) o.push_back(static_cast<uint8_t>(v >> (8 * i)));
    };
    auto text = [&](const std::string& t) {
        put(static_cast<uint32_t>(t.size()), 2);
        o.insert(o.end(), t.begin(), t.end());
    };
    put(static_cast<uint32_t>(m.Sockets().size()), 4);
    for (const MeshSocket& s : m.Sockets()) {
        text(s.name);
        put(static_cast<uint8_t>(s.kind), 1);
        put(s.joint, 4);
        put(s.side, 1);
        text(s.twin);
        text(s.takes);
        uint32_t bits = 0;
        std::memcpy(&bits, &s.blend, 4);
        put(bits, 4);
    }
    return o;
}

bool SocketsFromLayer(const uint8_t* bytes, size_t size, std::vector<MeshSocket>& out) {
    out.clear();
    size_t at = 0;
    bool ok = true;
    auto get = [&](int n) -> uint32_t {
        if (!ok || size - at < static_cast<size_t>(n)) {
            ok = false;
            return 0;
        }
        uint32_t v = 0;
        for (int i = 0; i < n; ++i) v |= static_cast<uint32_t>(bytes[at++]) << (8 * i);
        return v;
    };
    auto text = [&]() {
        const uint32_t n = get(2);
        if (!ok || size - at < n) {
            ok = false;
            return std::string();
        }
        std::string t(reinterpret_cast<const char*>(bytes + at), n);
        at += n;
        return t;
    };
    const uint32_t count = get(4);
    ok = ok && count <= 4096;
    for (uint32_t i = 0; i < count && ok; ++i) {
        MeshSocket s;
        s.name = text();
        const uint32_t kind = get(1);
        s.joint = get(4);
        s.side = static_cast<uint8_t>(get(1));
        s.twin = text();
        s.takes = text();
        const uint32_t bits = get(4);
        std::memcpy(&s.blend, &bits, 4);
        ok = ok && kind <= 1 && s.side <= 2 && std::isfinite(s.blend) && s.blend >= 0 && IsLayerName(SocketRimLayer(s.name));
        s.kind = static_cast<SocketKind>(kind);
        if (ok) out.push_back(std::move(s));
    }
    if (!ok || at != size) {
        out.clear();
        return false;
    }
    return true;
}

std::string SocketsInfoJson(const MeshData& m) {
    if (m.Sockets().empty()) return "";
    const Rig* rig = m.GetRig();
    std::string s = ",\"sockets\":[";
    bool first = true;
    for (const MeshSocket& row : m.Sockets()) {
        std::string joint;
        if (rig && row.joint != 0) {
            const int32_t j = rig->IndexOfJoint(row.joint);
            if (j >= 0) joint = rig->joints[static_cast<size_t>(j)].name;
        }
        std::vector<int32_t> rim;
        SocketRim(m, row.name, rim);
        std::string ids;
        for (int32_t v : rim) ids += (ids.empty() ? "" : ",") + std::to_string(m.Vertices()[static_cast<size_t>(v)].id);
        s += std::string(first ? "" : ",") + "{\"name\":" + json::Quote(row.name) + ",\"kind\":\"" + (row.kind == SocketKind::Plug ? "plug" : "socket") +
             "\",\"joint\":" + json::Quote(joint) + ",\"side\":\"" + (row.side == 1 ? "L" : row.side == 2 ? "R" : "") +
             "\",\"twin\":" + json::Quote(row.twin) + ",\"takes\":" + json::Quote(row.takes) + ",\"blend\":" + Number(row.blend) + ",\"rim\":[" + ids + "]}";
        first = false;
    }
    return s + "]";
}

} // namespace magerie::mesh
