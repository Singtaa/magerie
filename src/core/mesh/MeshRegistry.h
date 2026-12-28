#pragma once

// The live meshes (docs/design/3d-mesh.md, 6): editable ones by id
// ("meshedit_<n>", one per Mesh node, the JS owner releases it) and immutable
// snapshots ("mesh_<n>", the Mesh port's values, refcounted). A snapshot
// shares its mesh with the engine it came from until that engine's next
// edit. App owns the registry; main thread only.

#include "mesh/MeshAttach.h"
#include "mesh/MeshEngine.h"

#include <cstdint>
#include <memory>
#include <string>
#include <unordered_map>

namespace magerie::mesh {

class MeshRegistry {
public:
    std::string Create();
    MeshEngine* Get(const std::string& id) const;
    bool Release(const std::string& id);
    size_t Count() const { return _engines.size(); }

    // The editable mesh a Mesh node owns, so native readers that know only
    // the node (Record Mode's board hash) find it. Release unbinds it.
    void BindNode(const std::string& engineId, const std::string& nodeId);
    MeshEngine* ForNode(const std::string& nodeId) const;

    // A snapshot of an engine's current mesh, refcount 1; "" when no engine.
    std::string Snapshot(const std::string& engineId);
    // A snapshot of a mesh made elsewhere (a view's posed body), refcount 1.
    std::string Adopt(std::shared_ptr<const MeshData> mesh);
    std::shared_ptr<const MeshData> GetSnapshot(const std::string& id) const;
    // The mesh an id names: a snapshot, an editable mesh, or a Mesh node's
    // (attachPart's `from`, MeshAttach.h). Null for none.
    std::shared_ptr<const MeshData> FindMesh(const std::string& id) const;
    bool RetainSnapshot(const std::string& id);
    // Drops one reference; the snapshot goes at zero.
    bool ReleaseSnapshot(const std::string& id);
    size_t SnapshotCount() const { return _snapshots.size(); }

private:
    struct Snap {
        std::shared_ptr<const MeshData> mesh;
        uint32_t refs = 1;
    };
    std::unordered_map<std::string, std::unique_ptr<MeshEngine>> _engines;
    std::unordered_map<std::string, Snap> _snapshots;
    std::unordered_map<std::string, std::string> _nodeEngine;  // node id -> engine id
    uint64_t _nextEngine = 1, _nextSnapshot = 1;
    // attachPart's `from` on this thread: any mesh here (FindMesh).
    ScopedPartSource _parts{[this](const std::string& id) { return FindMesh(id); }};
};

} // namespace magerie::mesh
