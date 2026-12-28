#pragma once

// What a scene draws (docs/design/3d-scene-node.md, 7.2): sources (a mesh's
// surface kept on the GPU, uploaded once) and placements (a source at a
// translation, rotation and scale), grouped into cells by where they stand,
// so a view draws one instanced draw a source over the cells it sees and
// never touches a triangle on the CPU.
//
// No Scene node yet: this is the renderer's half that every answer to the
// design's questions needs. A view is made and filled by its owner (the
// bindings, magerie.sceneView), drawn through IRenderer::RenderMeshViewDraws.
// Main thread only.

#include "MeshView.h"
#include "mesh/MeshData.h"

#include <cstdint>
#include <memory>
#include <string>
#include <unordered_map>
#include <vector>

namespace magerie {
class IRenderer;
}

namespace magerie::scene {

// What one view of the scene drew.
struct ViewStats {
    uint32_t sources = 0;
    uint32_t cells = 0;
    uint32_t visibleCells = 0;
    uint32_t instances = 0;
    uint32_t visibleInstances = 0;
    uint32_t draws = 0;
    uint64_t triangles = 0;   // drawn: each visible instance's source triangles
};

class SceneView {
public:
    explicit SceneView(IRenderer& renderer) : _renderer(&renderer) {}
    ~SceneView();
    SceneView(const SceneView&) = delete;
    SceneView& operator=(const SceneView&) = delete;

    // The mesh's visible faces become a source (its surface uploaded once,
    // with its UVs when it has them, no face marked); with `material` >= 0
    // only the faces of that material (one piece of a mesh with several
    // pictures; the normals still come from the whole mesh). Its index, or
    // -1 for no faces or a renderer without the pass.
    int AddSource(const mesh::MeshData& mesh, int material = -1);
    // One source a material slot 0..slots-1 (a mesh with several pictures),
    // the mesh's surface built once and split by face: the index of each, -1
    // for a slot with no faces. The same pieces as AddSource(mesh, k) a slot.
    std::vector<int> AddSourceSlots(const mesh::MeshData& mesh, size_t slots);
    // The CPU half of AddSourceSlots, on any thread: one list a slot, or the
    // whole surface as one list for `slots` 0. `uvs`: corners at (0, 0) for
    // a mesh with no UVs, so a one-colour glow can draw on it. The last
    // `again.size()` of the slots lay slot again[i] once more by the mesh's
    // second UVs: a glow's layer (docs/design/3d-second-uvs.md).
    static std::vector<MeshDrawList> BuildSlots(const mesh::MeshData& mesh, size_t slots, bool uvs = false, const std::vector<uint16_t>& again = {});
    // A built list as a source (uploaded once): its index, or -1.
    int AddList(const MeshDrawList& list);
    // A new surface for a source (a posed body's frame): its look, picture
    // and placements stay. False for an index out of range or no surface.
    bool ReplaceList(int source, const MeshDrawList& list);
    // A texture id (the registry's) drawn on that source by its UVs, or "".
    bool SetSourceAlbedo(int source, const std::string& textureId);
    // A texture drawn on the source by its UVs in place of an albedo id:
    // owned, the view releases it with itself; not owned, another source of
    // this view owns it (one picture under several pieces).
    bool SetSourceTexture(int source, void* texture, bool owned = true);
    // The picture of the light the source gives off (its look's `glow`), by
    // the same UVs; owned as SetSourceTexture's.
    bool SetSourceGlow(int source, void* texture, bool owned = true);
    const std::string& SourceAlbedo(int source) const;
    // SetSourceGlow by a texture id (the registry's), resolved each frame as
    // the albedo's is, or "": the whole glow while it resolves, else none.
    // For a wired source, whose look has no glow of its own.
    bool SetSourceGlowId(int source, const std::string& textureId);
    // How the source draws (MeshView.h's slot rule: mode, cutoff, sides,
    // light, colour factor); its picture stays SetSourceTexture's. Unset:
    // one plain opaque slot.
    bool SetSourceLook(int source, const MeshSlotSpec& look);
    size_t SourceCount() const { return _sources.size(); }

    // Placements, 11 floats each: source index, translation (3), rotation
    // as a unit quaternion x y z w (4, normalised here), scale (3). glTF's
    // order: scale, then rotate, then move. False (nothing added) on a
    // source index out of range or a number that is not finite.
    bool Place(const float* rows, size_t count, std::string& error);
    // Placements as matrices, 13 floats each: source index, then the 3x4
    // model matrix (kMeshInstanceFloats, MeshView.h). Rows naming no source
    // are skipped.
    void PlaceMatrices(const float* rows, size_t count);
    void ClearPlacements();
    size_t PlacementCount() const { return _placements.size(); }

    // Cells are squares this many metres across in X and Z (default 32).
    void SetCellSize(double metres);
    // The box around every placed source, false when nothing is placed.
    bool Bounds(double lo[3], double hi[3]) const;

    // The draws for a view through `viewProjection` (column-major, depth
    // 0..1): per source, the instances of every cell whose box the view's
    // frustum touches, gathered into one draw. `cull` false draws every
    // cell. `albedo(textureId)` resolves a source's picture (null: plain).
    // Opaque and alpha-tested sources draw first, then alpha-blended, then
    // additive (a see-through piece over what stands behind it, whichever
    // source that is); within each, source order. The draws point into
    // this view's own buffers until the next call.
    template <typename Resolve>
    const std::vector<MeshSurfaceDraw>& Draws(const float viewProjection[16], bool cull, Resolve albedo, ViewStats& stats) {
        Gather(viewProjection, cull, stats);
        for (size_t i = 0; i < _draws.size(); ++i) {
            Source& s = _sources[static_cast<size_t>(_drawSource[i])];
            if (!s.glowId.empty()) {
                s.look.glowMap = albedo(s.glowId);
                for (float& g : s.look.glow) g = s.look.glowMap ? 1.0f : 0.0f;
            }
            _draws[i].albedo = s.texture ? s.texture : albedo(s.albedo);
            if (s.hasLook) {   // its look's glowMap is its glowTexture
                _draws[i].slots = &s.look;
                _draws[i].slotCount = 1;
            }
        }
        return _draws;
    }

private:
    struct Source {
        void* surface = nullptr;
        float lo[3] = {0, 0, 0}, hi[3] = {0, 0, 0};   // its own box
        uint32_t triangles = 0;
        std::string albedo;
        void* texture = nullptr;
        bool ownsTexture = false;
        void* glowTexture = nullptr;
        bool ownsGlow = false;
        std::string glowId;
        MeshSlotSpec look;
        bool hasLook = false;
    };
    struct Placement {
        uint16_t source = 0;
        float model[kMeshInstanceFloats];
    };
    struct Cell {
        uint16_t source = 0;
        float lo[3], hi[3];            // world box of its placements
        size_t first = 0, count = 0;   // its matrices in _cellMatrices
    };

    void BuildCells();
    void Gather(const float viewProjection[16], bool cull, ViewStats& stats);

    IRenderer* _renderer;
    std::vector<Source> _sources;
    std::vector<Placement> _placements;
    double _cellSize = 32.0;
    bool _cellsDirty = true;
    std::vector<Cell> _cells;              // by source, then by cell
    std::vector<float> _cellMatrices;      // every placement's matrix, in cell order
    std::vector<std::vector<float>> _visible;   // per source, the frame's gathered matrices
    std::vector<MeshSurfaceDraw> _draws;
    std::vector<int> _drawSource;
};

// The live views by id ("sceneview_<n>"). App owns it; main thread only.
class SceneViewRegistry {
public:
    std::string Create(IRenderer& renderer);
    SceneView* Get(const std::string& id) const;
    bool Release(const std::string& id);
    size_t Count() const { return _views.size(); }

private:
    std::unordered_map<std::string, std::unique_ptr<SceneView>> _views;
    uint64_t _next = 1;
};

// The six planes of a frustum from a column-major view-projection with
// depth 0..1, each (a, b, c, d) with a point inside when a x + b y + c z + d >= 0.
void FrustumPlanes(const float viewProjection[16], float planes[6][4]);
// Whether a box touches the frustum (false only when it is wholly outside
// one plane: a few boxes near a corner pass, none inside fail).
bool BoxInFrustum(const float planes[6][4], const float lo[3], const float hi[3]);
// A placement's model matrix (kMeshInstanceFloats, MeshView.h) from TRS.
void ModelMatrix(const float t[3], const float q[4], const float s[3], float out[kMeshInstanceFloats]);

} // namespace magerie::scene
