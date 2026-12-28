#include "pipeline/PipelineInteriorTable.h"

#include "renderer/TextureRegistry.h"

namespace magerie {

bool InteriorTable::Matches(const std::string& path, const std::string& wrapperKey) const {
    auto it = _rows.find(path);
    return it != _rows.end() && it->second.wrapperKey == wrapperKey;
}

void InteriorTable::Release(Rows& rows) {
    if (!_textures) return;
    for (auto& kv : rows.outputs) {
        for (const auto& o : kv.second) {
            if (!o.textureId.empty()) _textures->ReleaseTexture(o.textureId);
        }
    }
}

void InteriorTable::Drop(const std::string& path) {
    const std::string below = path + kPathSep;
    for (auto it = _rows.begin(); it != _rows.end();) {
        if (it->first == path || it->first.compare(0, below.size(), below) == 0) {
            Release(it->second);
            it = _rows.erase(it);
        } else {
            ++it;
        }
    }
}

void InteriorTable::Write(const std::string& path, const std::string& wrapperKey, Outputs outputs, const GraphCore& inside) {
    if (_textures) {
        for (const auto& kv : outputs) {
            for (const auto& o : kv.second) {
                if (!o.textureId.empty()) _textures->RetainTexture(o.textureId);
            }
        }
    }
    const std::string below = path + kPathSep;
    std::vector<std::string> gone;
    for (const auto& kv : _rows) {
        if (kv.first.compare(0, below.size(), below) != 0) continue;
        const std::string rest = kv.first.substr(below.size());
        const NodeId child = rest.substr(0, rest.find(kPathSep));
        auto childNode = inside.GetNode(child);
        if (!childNode.has_value() || childNode->subgraph.empty()) gone.push_back(kv.first);
    }
    for (const auto& p : gone) Drop(p);
    Rows next{ wrapperKey, std::move(outputs) };
    auto it = _rows.find(path);
    if (it != _rows.end()) {
        Release(it->second);
        it->second = std::move(next);
    } else {
        _rows.emplace(path, std::move(next));
    }
}

void InteriorTable::WriteEmpty(const std::string& path, const std::string& wrapperKey) {
    Drop(path);
    _rows.emplace(path, Rows{ wrapperKey, {} });
}

void InteriorTable::Clear() {
    for (auto& kv : _rows) Release(kv.second);
    _rows.clear();
}

std::optional<NodePortOutput> InteriorTable::Get(const std::vector<NodeId>& path, const NodeId& nodeId,
                                                 const PortId& portId) const {
    if (path.empty()) return std::nullopt;
    std::string key = path.front();
    for (size_t i = 1; i < path.size(); i++) key += kPathSep + path[i];
    auto it = _rows.find(key);
    if (it == _rows.end()) return std::nullopt;
    auto oIt = it->second.outputs.find(nodeId);
    if (oIt == it->second.outputs.end()) return std::nullopt;
    for (const auto& o : oIt->second) {
        if (o.portId == portId) return o;
    }
    const std::string prefix = nodeId + "-";
    if (portId.size() > prefix.size() && portId.compare(0, prefix.size(), prefix) == 0) {
        const std::string stripped = portId.substr(prefix.size());
        for (const auto& o : oIt->second) {
            if (o.portId == stripped) return o;
        }
    }
    return std::nullopt;
}

Pipeline::InteriorTableStats InteriorTable::Stats() const {
    Pipeline::InteriorTableStats st;
    st.paths = static_cast<uint32_t>(_rows.size());
    for (const auto& kv : _rows) {
        for (const auto& o : kv.second.outputs) {
            for (const auto& out : o.second) {
                if (!out.textureId.empty()) st.retainedTextures++;
            }
        }
    }
    return st;
}

}  // namespace magerie
