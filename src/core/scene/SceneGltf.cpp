// A .glb's scene into a Scene (docs/design/3d-scene-node.md, 6.2): the node
// tree as objects with their TRS, names and eyes; each glTF mesh read once
// into a held source shared by every node that uses it; a mesh placed more
// than 32 times among one parent's childless nodes, or any node with
// EXT_mesh_gpu_instancing, as an instance set.

#include "mesh/MeshGltf.h"
#include "scene/Scene.h"

#include <algorithm>
#include <map>

namespace magerie::scene {

namespace {

constexpr size_t kSetThreshold = 32;

Trs ToTrs(const double t[3], const double q[4], const double s[3]) {
    Trs p;
    for (int k = 0; k < 3; ++k) {
        p.t[k] = static_cast<float>(t[k]);
        p.s[k] = static_cast<float>(s[k]);
    }
    for (int k = 0; k < 4; ++k) p.q[k] = static_cast<float>(q[k]);
    return p;
}

static_assert(static_cast<int>(LookMode::Additive) == static_cast<int>(mesh::SlotMode::Additive) &&
                  static_cast<int>(LookMode::AlphaBlend) == static_cast<int>(mesh::SlotMode::AlphaBlend) &&
                  static_cast<int>(LookMode::AlphaTest) == static_cast<int>(mesh::SlotMode::AlphaTest),
              "a look's mode is a slot's");
static_assert(kLookClamp == mesh::kWrapClamp && kLookMirror == mesh::kWrapMirror, "a look's wrap is the reader's");

Look LookOf(const mesh::GlbLook& g) {
    Look l;
    l.mode = static_cast<LookMode>(g.slot.mode);
    l.cutoff = g.slot.cutoff;
    l.twoSided = g.slot.twoSided;
    l.unlit = g.slot.unlit;
    for (int k = 0; k < 4; ++k) l.color[k] = g.slot.color[k];
    l.wrap[0] = g.wrap[0];
    l.wrap[1] = g.wrap[1];
    std::copy(g.glow, g.glow + 3, l.glow);
    return l;
}

} // namespace

bool ImportSceneGlb(Scene& scene, const uint8_t* bytes, size_t size, ImportFacts* factsOut, std::string* why, ImportProgress* progress) {
    mesh::GlbDocument doc;
    if (!doc.Open(bytes, size, why)) return false;
    const mesh::GlbTree& tree = doc.Tree();
    if (progress) {
        progress->phase = 0;
        progress->done = 0;
        progress->total = static_cast<uint32_t>(tree.meshNames.size());
    }
    bool cancelled = false;

    std::vector<Source> sources;
    std::vector<Picture> pictures;
    std::map<int32_t, int32_t> pictureOfImage;   // glTF image -> scene picture
    std::map<int32_t, int32_t> sourceOfMesh;     // glTF mesh -> source id (0: unreadable)
    uint32_t nextSource = 1;
    ImportFacts facts;
    std::string firstWhy;

    const auto sourceFor = [&](int32_t meshIndex) -> uint32_t {
        if (meshIndex < 0 || cancelled) return 0;
        auto known = sourceOfMesh.find(meshIndex);
        if (known != sourceOfMesh.end()) return static_cast<uint32_t>(known->second);
        if (progress && progress->cancel.load(std::memory_order_relaxed)) {
            cancelled = true;
            return 0;
        }
        if (progress) progress->done.fetch_add(1, std::memory_order_relaxed);
        auto m = std::make_shared<mesh::MeshData>();
        std::vector<int32_t> materials;
        uint32_t triangles = 0;
        std::string reason;
        if (!doc.ReadMesh(meshIndex, *m, materials, &triangles, &reason)) {
            if (firstWhy.empty()) firstWhy = reason;
            sourceOfMesh[meshIndex] = 0;
            return 0;
        }
        Source s;
        s.id = nextSource++;
        s.name = static_cast<size_t>(meshIndex) < tree.meshNames.size() ? tree.meshNames[static_cast<size_t>(meshIndex)] : "";
        if (s.name.empty()) s.name = "Mesh " + std::to_string(meshIndex + 1);
        s.triangles = triangles;
        double lo[3], hi[3];
        if (m->Bounds(lo, hi)) {
            for (int k = 0; k < 3; ++k) {
                s.lo[k] = static_cast<float>(lo[k]);
                s.hi[k] = static_cast<float>(hi[k]);
            }
        }
        // A file image's place in the scene's pictures, kept once.
        const auto keep = [&](mesh::GlbPicture& pic, int32_t image) {
            auto seen = pictureOfImage.find(image);
            if (seen != pictureOfImage.end()) return seen->second;
            const int32_t index = static_cast<int32_t>(pictures.size());
            pictures.push_back(Picture{pic.extension, std::move(pic.bytes)});
            pictureOfImage[image] = index;
            return index;
        };
        for (int32_t material : materials) {
            mesh::GlbPicture base, glow;
            int32_t baseImage = -1, glowImage = -1;
            s.pictures.push_back(doc.MaterialPicture(material, base, &baseImage) ? keep(base, baseImage) : -1);
            Look look = LookOf(doc.MaterialLook(material));
            if (doc.GlowPicture(material, glow, &glowImage)) look.glowPicture = keep(glow, glowImage);
            s.looks.push_back(look);
        }
        // Every slot drawing alike (the same picture, the same look): one
        // surface, no slots to split by; the plain default as no tables.
        bool alike = true;
        for (size_t k = 1; k < s.pictures.size() && alike; ++k) alike = s.pictures[k] == s.pictures[0] && s.looks[k] == s.looks[0];
        if (alike && !s.pictures.empty()) {
            s.pictures.resize(1);
            s.looks.resize(1);
            if (s.pictures[0] < 0) s.pictures.clear();
            if (s.looks[0] == Look{}) s.looks.clear();
        }
        s.mesh = std::move(m);
        facts.sourceTriangles += triangles;
        sourceOfMesh[meshIndex] = static_cast<int32_t>(s.id);
        sources.push_back(std::move(s));
        return sources.back().id;
    };

    // Which childless mesh nodes of a parent fold into a set: their mesh is
    // placed more than kSetThreshold times there.
    std::vector<uint8_t> hasChildren(tree.nodes.size(), 0);
    for (const mesh::GlbTreeNode& n : tree.nodes)
        if (n.parent >= 0) hasChildren[static_cast<size_t>(n.parent)] = 1;
    std::map<std::pair<int32_t, int32_t>, std::vector<size_t>> groups;   // (parent, mesh) -> nodes
    for (size_t i = 0; i < tree.nodes.size(); ++i) {
        const mesh::GlbTreeNode& n = tree.nodes[i];
        if (n.mesh >= 0 && !hasChildren[i] && n.instances.empty()) groups[{n.parent, n.mesh}].push_back(i);
    }
    std::vector<uint8_t> folded(tree.nodes.size(), 0);
    std::map<int32_t, std::vector<std::pair<int32_t, std::vector<size_t>>>> setsUnder;   // parent -> (mesh, nodes)
    for (auto& [key, members] : groups) {
        if (members.size() <= kSetThreshold) continue;
        for (size_t m : members) folded[m] = 1;
        setsUnder[key.first].emplace_back(key.second, std::move(members));
    }

    std::vector<Object> objects;
    uint32_t nextObject = 1, nextPlacement = 1;
    std::vector<uint32_t> objectOf(tree.nodes.size(), kNoObject);
    const auto addSet = [&](uint32_t parent, int32_t meshIndex, const std::vector<size_t>& members) {
        const uint32_t sid = sourceFor(meshIndex);
        if (!sid) return;
        Object set;
        set.id = nextObject++;
        set.parent = parent;
        set.kind = ObjectKind::Set;
        set.sources = {sid};
        for (size_t m : members) {
            const mesh::GlbTreeNode& n = tree.nodes[m];
            if (!n.visible) continue;   // a hidden placement: phase 1 keeps no per-placement eye
            Placement p;
            p.id = nextPlacement++;
            p.trs = ToTrs(n.t, n.q, n.s);
            set.placements.push_back(p);
        }
        const Source& s = sources[sid - 1];
        set.name = s.name;
        facts.placements += static_cast<uint32_t>(set.placements.size());
        facts.placedTriangles += uint64_t(s.triangles) * set.placements.size();
        ++facts.sets;
        objects.push_back(std::move(set));
    };

    // Root-level sets first, then the walk (parents first: tree.nodes is
    // depth first, a node before its children), each node's sets after it.
    if (auto roots = setsUnder.find(-1); roots != setsUnder.end())
        for (const auto& [meshIndex, members] : roots->second) addSet(kNoObject, meshIndex, members);
    for (size_t i = 0; i < tree.nodes.size(); ++i) {
        if (folded[i]) continue;
        const mesh::GlbTreeNode& n = tree.nodes[i];
        const uint32_t parent = n.parent >= 0 ? objectOf[static_cast<size_t>(n.parent)] : kNoObject;
        if (n.parent >= 0 && parent == kNoObject) continue;   // under a node that was not kept
        Object o;
        o.id = nextObject++;
        o.parent = parent;
        o.name = n.name;
        o.trs = ToTrs(n.t, n.q, n.s);
        o.hidden = !n.visible;
        const uint32_t sid = sourceFor(n.mesh);
        if (sid && !n.instances.empty()) {
            o.kind = ObjectKind::Set;
            o.sources = {sid};
            for (size_t k = 0; k + 10 <= n.instances.size(); k += 10) {
                Placement p;
                p.id = nextPlacement++;
                const float* r = n.instances.data() + k;
                std::copy(r, r + 3, p.trs.t);
                std::copy(r + 3, r + 7, p.trs.q);
                std::copy(r + 7, r + 10, p.trs.s);
                o.placements.push_back(p);
            }
            facts.placements += static_cast<uint32_t>(o.placements.size());
            facts.placedTriangles += uint64_t(sources[sid - 1].triangles) * o.placements.size();
            ++facts.sets;
        } else if (sid) {
            o.kind = ObjectKind::Mesh;
            o.sources = {sid};
            ++facts.meshObjects;
            facts.placedTriangles += sources[sid - 1].triangles;
        } else {
            o.kind = ObjectKind::Folder;
            ++facts.folders;
        }
        if (o.name.empty()) {
            o.name = sid ? sources[sid - 1].name : (n.light ? "Light" : n.camera ? "Camera" : "Folder");
        }
        objectOf[i] = o.id;
        objects.push_back(std::move(o));
        if (auto under = setsUnder.find(static_cast<int32_t>(i)); under != setsUnder.end())
            for (const auto& [meshIndex, members] : under->second) addSet(objectOf[i], meshIndex, members);
    }

    if (cancelled) {
        if (why) *why = "cancelled";
        return false;
    }
    if (sources.empty()) {
        if (why) *why = firstWhy.empty() ? "the file has no meshes" : firstWhy;
        return false;
    }
    facts.objects = static_cast<uint32_t>(objects.size());
    facts.sources = static_cast<uint32_t>(sources.size());
    facts.pictures = static_cast<uint32_t>(pictures.size());

    scene._objects = std::move(objects);
    scene._sources = std::move(sources);
    scene._pictures = std::move(pictures);
    scene._nextObject = nextObject;
    scene._nextSource = nextSource;
    scene._nextPlacement = nextPlacement;
    scene.IndexObjects();
    scene.Changed(true);
    if (factsOut) *factsOut = facts;
    return true;
}

bool Scene::ImportGlb(const uint8_t* bytes, size_t size, ImportFacts* facts, std::string* why, ImportProgress* progress) {
    return ImportSceneGlb(*this, bytes, size, facts, why, progress);
}

} // namespace magerie::scene
