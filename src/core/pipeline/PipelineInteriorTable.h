#pragma once

// The interior table (#874): what a Subgraph's inside produced on the
// board's own pass, one row set per board path. A board path is the chain
// of wrapper ids from the root board, so an instance (its own wrapper id)
// has its own rows though it runs its source's child graph, and a Subgraph
// nested inside a filter run has none. Interior entries cache under bare
// interior ids, which every run of that child graph shares (filter runs
// evict theirs), so reading an interior output by bare id can give another
// run's. The table is the one way to read one. Each row holds its own
// retain; rows are replaced when the path's interior runs again, and
// released when the wrapper is tombstoned, the cache clears, or the
// pipeline goes. Pipeline.cpp holds one under its state lock.

#include "graph/GraphCore.h"
#include "pipeline/Pipeline.h"

#include <optional>
#include <string>
#include <unordered_map>
#include <vector>

namespace magerie {

class TextureRegistry;

class InteriorTable {
public:
    static constexpr char kPathSep = '\x1f';
    using Outputs = std::unordered_map<NodeId, std::vector<NodePortOutput>>;

    // Rows retain and release through this registry (null: no textures).
    void SetTextures(TextureRegistry* textures) { _textures = textures; }

    // Whether `path`'s rows were written under `wrapperKey`.
    bool Matches(const std::string& path, const std::string& wrapperKey) const;

    // `path`'s rows become `outputs`, each texture retained here. Rows below
    // it whose wrapper left `inside` go too.
    void Write(const std::string& path, const std::string& wrapperKey, Outputs outputs, const GraphCore& inside);

    // `path`'s rows hold nothing under `wrapperKey`, and no path below it
    // has any: a Subgraph fed a video runs its inside per frame, in its
    // region (#1060), never on the board's pass.
    void WriteEmpty(const std::string& path, const std::string& wrapperKey);

    // Drops `path` and every path below it.
    void Drop(const std::string& path);
    void Clear();

    // `path` is the wrapper ids from the root board. Either port id form.
    std::optional<NodePortOutput> Get(const std::vector<NodeId>& path, const NodeId& nodeId, const PortId& portId) const;
    Pipeline::InteriorTableStats Stats() const;

private:
    struct Rows {
        std::string wrapperKey;
        Outputs outputs;
    };
    void Release(Rows& rows);

    TextureRegistry* _textures = nullptr;
    std::unordered_map<std::string, Rows> _rows;
};

}  // namespace magerie
