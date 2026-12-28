#include "mesh/MeshRegistry.h"

namespace magerie::mesh {

std::string MeshRegistry::Create() {
    std::string id = "meshedit_" + std::to_string(_nextEngine++);
    _engines.emplace(id, std::make_unique<MeshEngine>());
    return id;
}

MeshEngine* MeshRegistry::Get(const std::string& id) const {
    auto it = _engines.find(id);
    return it == _engines.end() ? nullptr : it->second.get();
}

bool MeshRegistry::Release(const std::string& id) {
    for (auto it = _nodeEngine.begin(); it != _nodeEngine.end();) {
        it = it->second == id ? _nodeEngine.erase(it) : std::next(it);
    }
    return _engines.erase(id) > 0;
}

void MeshRegistry::BindNode(const std::string& engineId, const std::string& nodeId) {
    if (_engines.count(engineId) == 0) return;
    _nodeEngine[nodeId] = engineId;
}

MeshEngine* MeshRegistry::ForNode(const std::string& nodeId) const {
    auto it = _nodeEngine.find(nodeId);
    return it == _nodeEngine.end() ? nullptr : Get(it->second);
}

std::string MeshRegistry::Snapshot(const std::string& engineId) {
    MeshEngine* e = Get(engineId);
    if (!e) return {};
    std::string id = "mesh_" + std::to_string(_nextSnapshot++);
    _snapshots.emplace(id, Snap{e->Share(), 1});
    return id;
}

std::string MeshRegistry::Adopt(std::shared_ptr<const MeshData> mesh) {
    if (!mesh) return {};
    std::string id = "mesh_" + std::to_string(_nextSnapshot++);
    _snapshots.emplace(id, Snap{std::move(mesh), 1});
    return id;
}

std::shared_ptr<const MeshData> MeshRegistry::GetSnapshot(const std::string& id) const {
    auto it = _snapshots.find(id);
    return it == _snapshots.end() ? nullptr : it->second.mesh;
}

std::shared_ptr<const MeshData> MeshRegistry::FindMesh(const std::string& id) const {
    if (auto snapshot = GetSnapshot(id)) return snapshot;
    if (const MeshEngine* e = Get(id)) return e->Share();
    if (const MeshEngine* e = ForNode(id)) return e->Share();
    return nullptr;
}

bool MeshRegistry::RetainSnapshot(const std::string& id) {
    auto it = _snapshots.find(id);
    if (it == _snapshots.end()) return false;
    ++it->second.refs;
    return true;
}

bool MeshRegistry::ReleaseSnapshot(const std::string& id) {
    auto it = _snapshots.find(id);
    if (it == _snapshots.end()) return false;
    if (--it->second.refs == 0) _snapshots.erase(it);
    return true;
}

} // namespace magerie::mesh
