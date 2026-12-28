// The Scene node's wired objects (docs/design/3d-scene-stage.md 3,
// docs/design/3d-skeleton-wiring.md): a Mesh node's mesh on an Objects input
// stands as one object, a Skeleton's Character as one object of all its
// meshes (a source a part), an Effect node's effect as one wired effect
// object (docs/design/effect-node.md 2). SetWired keeps them in step with
// the wires.

#include "scene/SceneInternal.h"

#include "mesh/MeshData.h"
#include "mesh/MeshGltfRead.h"

#include <algorithm>
#include <string>
#include <vector>

namespace magerie::scene {

namespace {

Look LookOfSlot(const mesh::MaterialSlot& m) {
    Look l;
    l.mode = static_cast<LookMode>(m.mode);
    l.cutoff = m.cutoff;
    l.twoSided = m.twoSided;
    l.unlit = m.unlit;
    // A slot's colour is encoded, a look's linear.
    for (int k = 0; k < 3; ++k) l.color[k] = mesh::gltf::LinearFromEncoded(m.color[k]);
    l.color[3] = m.color[3];
    l.own = false;
    l.coloured = m.Coloured();
    return l;
}

// A wired mesh's pieces: one a part (a face's material is its part), each
// with its slot's look, picture and glow; one piece when they all draw alike.
// A glow by the second UVs is a further piece over its part (`glowOver`), as
// a .glb's is in a Scene: black, and only its light added.
void WiredSlots(const WiredPart& from, std::vector<Look>& looks, std::vector<std::string>& albedos, std::vector<std::string>& glows,
                std::vector<uint16_t>& glowOver) {
    const mesh::MeshData& m = *from.mesh;
    size_t parts = 1;
    for (const mesh::Face& face : m.Faces()) parts = std::max<size_t>(parts, size_t(face.material) + 1);
    std::vector<uint8_t> slotOf(parts, 0);
    for (const mesh::MeshPart& p : m.Parts())
        if (p.part < parts) slotOf[p.part] = p.slot;
    const std::vector<mesh::MaterialSlot>& slots = m.Slots();
    looks.assign(parts, Look{});
    albedos.assign(parts, std::string());
    glows.assign(parts, std::string());
    for (size_t p = 0; p < parts; ++p) {
        const size_t slot = slotOf[p];
        looks[p] = LookOfSlot(slot < slots.size() ? slots[slot] : mesh::MaterialSlot{});
        if (slot < from.albedos.size()) albedos[p] = from.albedos[slot];
        if (slot >= from.glows.size() || from.glows[slot].empty()) continue;
        if (slot >= slots.size() || !slots[slot].glowSecondUVs) glows[p] = from.glows[slot];
        else if (m.Corners(mesh::CornerKind::GlowUV)) glowOver.push_back(static_cast<uint16_t>(p));
    }
    for (uint16_t p : glowOver) {
        Look light;
        light.mode = LookMode::Additive;
        light.twoSided = looks[p].twoSided;
        light.unlit = true;
        for (int k = 0; k < 3; ++k) light.color[k] = 0;
        light.own = false;
        looks.push_back(light);
        albedos.emplace_back();
        glows.push_back(from.glows[slotOf[p]]);
    }
    bool alike = glowOver.empty();
    for (size_t p = 1; p < parts && alike; ++p) alike = looks[p] == looks[0] && albedos[p] == albedos[0] && glows[p] == glows[0];
    if (alike) {
        looks.resize(1);
        albedos.resize(1);
        glows.resize(1);
    }
}

uint32_t TrianglesOf(const mesh::MeshData& m) {
    uint32_t n = 0;
    for (const mesh::Face& face : m.Faces())
        if (face.corners >= 3) n += face.corners - 2;
    return n;
}

} // namespace

bool Scene::SetWired(const std::vector<WiredMesh>& rows) {
    bool content = false, pictures = false, effects = false, named = false;
    // A wired object is named for what comes in on its port (the node's
    // name, else its port's): it follows a rename, as nothing else names it.
    const auto name = [&](Object& o, const std::string& wanted) {
        if (o.name == wanted) return;
        o.name = wanted;
        named = true;
    };
    // A port's object stays while its port brings the same kind: a mesh (or
    // a Character) a mesh object, an effect a wired effect.
    const auto wanted = [&](const Object& o) {
        return std::any_of(rows.begin(), rows.end(), [&](const WiredMesh& w) {
            return w.port == o.port && ((w.mesh && o.kind == ObjectKind::Mesh) || (w.effect && o.kind == ObjectKind::Effect && o.effect.kind == EffectKind::Wired));
        });
    };
    // Ports gone: their objects and sources go; what hung under them stays,
    // at the top.
    std::vector<uint32_t> goneObjects, goneSources;
    for (const Object& o : _objects) {
        if (o.port.empty() || wanted(o)) continue;
        goneObjects.push_back(o.id);
        goneSources.insert(goneSources.end(), o.sources.begin(), o.sources.end());
    }
    if (!goneObjects.empty()) {
        const auto gone = [&](uint32_t id) { return std::find(goneObjects.begin(), goneObjects.end(), id) != goneObjects.end(); };
        _objects.erase(std::remove_if(_objects.begin(), _objects.end(), [&](const Object& o) { return gone(o.id); }), _objects.end());
        for (Object& o : _objects)
            if (o.parent != kNoObject && gone(o.parent)) o.parent = kNoObject;
        _sources.erase(std::remove_if(_sources.begin(), _sources.end(),
                                      [&](const Source& src) { return src.wired && std::find(goneSources.begin(), goneSources.end(), src.id) != goneSources.end(); }),
                       _sources.end());
        for (uint32_t id : goneObjects) _impl->sims.erase(id);
        content = true;
        IndexObjects();
    }
    for (const WiredMesh& row : rows) {
        if (!row.mesh && row.effect) {
            // An effect: one object a metre up (where a hand would hold it),
            // beside what is there; a new model is a new revision of the
            // same object, nothing to rebuild.
            size_t oi = _objects.size();
            for (size_t i = 0; i < _objects.size(); ++i)
                if (_objects[i].port == row.port) oi = i;
            if (oi == _objects.size()) {
                Object o;
                o.id = _nextObject++;
                o.kind = ObjectKind::Effect;
                o.effect.kind = EffectKind::Wired;
                o.port = row.port;
                o.name = row.name.empty() ? "Effect" : row.name;
                double lo[3], hi[3];
                if (Bounds(lo, hi)) o.trs.t[0] = static_cast<float>(hi[0] + 0.5);
                o.trs.t[1] = 1;
                _objects.push_back(std::move(o));
                IndexObjects();
                content = true;
            }
            name(_objects[oi], row.name.empty() ? "Effect" : row.name);
            if (_objects[oi].effect.model != row.effect || _objects[oi].effect.textures != row.textures || _objects[oi].effect.sheets != row.sheets) {
                _objects[oi].effect.model = row.effect;
                _objects[oi].effect.textures = row.textures;
                _objects[oi].effect.sheets = row.sheets;
                effects = true;
            }
            continue;
        }
        if (!row.mesh) continue;
        size_t oi = _objects.size();
        for (size_t i = 0; i < _objects.size(); ++i)
            if (_objects[i].port == row.port) oi = i;
        // Every part's mesh: Mesh 1, then a Character's others.
        std::vector<WiredPart> parts{{row.mesh, row.albedos, row.glows}};
        parts.insert(parts.end(), row.others.begin(), row.others.end());
        double mlo[3] = {0, 0, 0}, mhi[3] = {0, 0, 0};
        bool hasBox = false;
        for (const WiredPart& part : parts) {
            double plo[3], phi[3];
            if (!part.mesh->Bounds(plo, phi)) continue;
            for (int k = 0; k < 3; ++k) {
                mlo[k] = hasBox ? std::min(mlo[k], plo[k]) : plo[k];
                mhi[k] = hasBox ? std::max(mhi[k], phi[k]) : phi[k];
            }
            hasBox = true;
        }
        if (oi == _objects.size()) {
            // A new one stands on the ground, beside what is there.
            Object o;
            o.id = _nextObject++;
            o.kind = ObjectKind::Mesh;
            o.port = row.port;
            o.name = row.name.empty() ? "Mesh" : row.name;
            double lo[3], hi[3];
            const bool any = Bounds(lo, hi);
            if (hasBox) {
                o.trs.t[0] = static_cast<float>(any ? hi[0] + 0.5 - mlo[0] : -0.5 * (mlo[0] + mhi[0]));
                o.trs.t[1] = static_cast<float>(-mlo[1]);
                o.trs.t[2] = static_cast<float>(-0.5 * (mlo[2] + mhi[2]));
            }
            _objects.push_back(std::move(o));
            content = true;
        }
        name(_objects[oi], row.name.empty() ? "Mesh" : row.name);
        // A part a source, by place: part k keeps source k; parts gone take
        // their sources with them.
        if (_objects[oi].sources.size() > parts.size()) {
            const std::vector<uint32_t> extra(_objects[oi].sources.begin() + static_cast<std::ptrdiff_t>(parts.size()), _objects[oi].sources.end());
            _objects[oi].sources.resize(parts.size());
            _sources.erase(std::remove_if(_sources.begin(), _sources.end(),
                                          [&](const Source& src) { return src.wired && std::find(extra.begin(), extra.end(), src.id) != extra.end(); }),
                           _sources.end());
            content = true;
        }
        for (size_t k = 0; k < parts.size(); ++k) {
            const WiredPart& part = parts[k];
            Object& o = _objects[oi];
            size_t si = _sources.size();
            for (size_t i = 0; i < _sources.size(); ++i)
                if (k < o.sources.size() && _sources[i].id == o.sources[k]) si = i;
            if (si == _sources.size()) {
                Source src;
                src.id = _nextSource++;
                src.wired = true;
                _sources.push_back(std::move(src));
                if (k < o.sources.size()) o.sources[k] = _sources.back().id;
                else o.sources.push_back(_sources.back().id);
                content = true;
            }
            Source& src = _sources[si];
            if (src.mesh != part.mesh) {
                double plo[3] = {0, 0, 0}, phi[3] = {0, 0, 0};
                part.mesh->Bounds(plo, phi);
                src.mesh = part.mesh;
                src.triangles = TrianglesOf(*part.mesh);
                for (int c = 0; c < 3; ++c) {
                    src.lo[c] = static_cast<float>(plo[c]);
                    src.hi[c] = static_cast<float>(phi[c]);
                }
                content = true;
            }
            if (src.name != row.name) src.name = row.name;
            std::vector<Look> looks;
            std::vector<std::string> albedos, glows;
            std::vector<uint16_t> glowOver;
            WiredSlots(part, looks, albedos, glows, glowOver);
            if (glowOver != src.glowOver) {
                src.glowOver = std::move(glowOver);
                content = true;
            }
            if (looks != src.looks) {
                src.looks = std::move(looks);
                content = true;
            }
            if (albedos != src.albedos) {
                // The same pieces with new pictures: a swap, not a rebuild.
                if (albedos.size() != src.albedos.size()) content = true;
                else pictures = true;
                src.albedos = std::move(albedos);
            }
            if (glows != src.glows) {
                // The first glow on a mesh with no UVs needs its corners built.
                if (glows.size() != src.glows.size() || (Glowing(glows) != Glowing(src.glows) && !src.mesh->HasUVs())) content = true;
                else pictures = true;
                src.glows = std::move(glows);
            }
        }
        IndexObjects();
    }
    // A name alone redraws nothing: only a save needs to know.
    if (named) ++_names;
    if (content) {
        IndexObjects();
        Changed(true);
        return true;
    }
    if (effects && !pictures) {
        Changed(false);
        return true;
    }
    if (!pictures) return named;
    if (Impl& I = *_impl; I.view && I.viewContent == _contentRevision) {
        for (size_t si = 0; si < _sources.size() && si < I.pieces.size(); ++si) {
            const Source& src = _sources[si];
            if (!src.wired) continue;
            for (size_t slot = 0; slot < I.pieces[si].size() && slot < src.albedos.size(); ++slot) {
                if (I.pieces[si][slot] < 0) continue;
                I.view->SetSourceAlbedo(I.pieces[si][slot], src.albedos[slot]);
                if (slot < src.glows.size()) I.view->SetSourceGlowId(I.pieces[si][slot], src.glows[slot]);
            }
        }
    }
    Changed(false);
    return true;
}

} // namespace magerie::scene
