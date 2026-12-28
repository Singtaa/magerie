#pragma once

// One polygon mesh in the BMesh family (docs/design/3d-mesh.md, section 3):
// vertices, edges, faces and loops (face corners), with disk cycles (the
// edges around a vertex) and radial cycles (the loops around an edge), so
// n-gons and non-manifold edges are both legal and every local query is
// O(valence).
//
// Storage is dense arrays addressed by index; every vertex, edge and face also
// carries a stable uint32 id minted from the mesh's own counters, never
// reused, never random (3.2). The API edge (ops, selection, agents, Record
// Mode) names ids; IndexOf* translates.
//
// Positions are float32 metres, Y up, right-handed. Plain data: no GPU, no JS.

#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <unordered_map>
#include <utility>
#include <vector>

namespace magerie::mesh {

constexpr int32_t kNone = -1;

enum ElementFlag : uint8_t {
    kSelected = 1 << 0,
    kHidden   = 1 << 1,
    kSharp    = 1 << 2,  // edges
    kSeam     = 1 << 3,  // edges
    kSmooth   = 1 << 4,  // faces
    kLocked   = 1 << 5,  // a locked part's: drawn, never picked or edited
};

// What an edit may not change: a hidden or a locked part's elements (the
// one rule, docs/design/3d-character-workflow.md "Parts").
constexpr uint8_t kUntouchable = kHidden | kLocked;

// The flags that are content (hashed, part of an edit). Selection and hidden
// are view state: saved, but never drift.
constexpr uint8_t kContentFlags = kSharp | kSeam | kSmooth;

// Where the mesh came from (docs/design/3d-mesh.md 8.3); the replace rule
// reads it. A primitive stays one through a whole-object move; any other
// geometry edit makes it edited. Saved with the mesh and undone with it.
struct MeshOrigin {
    enum class Kind : uint8_t { Empty = 0, Primitive = 1, Edited = 2 };
    Kind kind = Kind::Empty;
    std::string shape;         // a primitive's: "cube"
    std::string settingsJson;  // a primitive's settings, as the op returns them
};

struct Vertex {
    uint32_t id = 0;
    float co[3] = {0, 0, 0};
    uint8_t flags = 0;
    int32_t edge = kNone;  // one edge of the disk cycle
};

struct Edge {
    uint32_t id = 0;
    int32_t v[2] = {kNone, kNone};
    uint8_t flags = 0;
    uint8_t crease = 0;      // 0..255 for 0..1
    int32_t loop = kNone;    // one loop of the radial cycle
    // Disk links, one pair per end: the next and previous edge around v[0]
    // and around v[1].
    int32_t diskNext[2] = {kNone, kNone};
    int32_t diskPrev[2] = {kNone, kNone};
};

struct Face {
    uint32_t id = 0;
    int32_t firstLoop = kNone;
    uint32_t corners = 0;
    uint16_t material = 0;
    uint8_t flags = 0;
};

struct Loop {
    int32_t v = kNone;
    int32_t e = kNone;
    int32_t f = kNone;
    int32_t next = kNone;
    int32_t prev = kNone;
    int32_t radialNext = kNone;
    int32_t radialPrev = kNone;
    // The corner's place in a picture: u right, v up, (0, 0) the picture's
    // bottom left. Per corner, so a seam is two corners of one vertex.
    float uv[2] = {0, 0};
};

// A vertex's joints, for a skin: up to four, heaviest first, weights summing
// to 1. A slot with weight 0 is unused. Joints are indices into the
// skeleton the mesh is bound to.
struct VertexWeights {
    uint16_t joint[4] = {0, 0, 0, 0};
    float weight[4] = {0, 0, 0, 0};
};

// A named number a vertex ("along the arm"): one value each, 0 where never set.
struct FloatLayer {
    std::string name;
    std::vector<float> values;
};

// Per-corner layers (docs/design/3d-vertex-normals.md section 2): data a
// face's corner carries, where two faces at one vertex can disagree (a hard
// edge's two normals, a colour seam). The kind's number is its .mmesh layer
// kind. A mesh without a kind holds none of it; with it, every corner has a
// value. Unset is all zeros for a Normal (the computed one draws) and white
// for a Colour: linear RGBA, straight alpha, 0..1, multiplied into the surface's
// colour as glTF's COLOR_0 is, so white changes nothing. A GlowUV is the
// second UVs (u right, v up; unset 0, 0), where a slot with glowSecondUVs
// lays its glow picture (docs/design/3d-second-uvs.md).
// Per-vertex data stays in the vertex layers (weights, floats).
enum class CornerKind : uint8_t { Normal = 9, Colour = 10, GlowUV = 24 };
struct CornerLayer {
    CornerKind kind = CornerKind::Normal;
    std::vector<float> values;   // Components(kind) a corner, in loop order
};
// Floats a corner: 3 for a normal, 4 for a colour, 2 for a second UV.
int CornerComponents(CornerKind kind);
// What an unset corner holds in every component: 1 for a colour, else 0.
float CornerUnset(CornerKind kind);

// A part: a named piece of the mesh, as a model from another app arrives
// in pieces (a .glb's mesh nodes: a body, a glove cuff, a cape, a hairstyle).
// Its number is the faces' `material`. A hidden part is kept, saved and
// exported (marked hidden), but never drawn or picked. group and variant
// say which pieces swap for one another (a file's extras, else the file's
// grouping node), "" when unsaid. A locked part is drawn but never picked
// or edited. shownByDefault: shown by default (Reset; the export's visibility).
// slot: the material slot it draws with (MaterialSlot, 0 by default).
// extras: the file's node extras this build does not model, as JSON text,
// written back by the export as they came ("" for none).
struct MeshPart {
    uint16_t part = 0;
    std::string name, group, variant;
    bool visible = true;
    bool locked = false;
    bool shownByDefault = true;
    uint8_t slot = 0;
    std::string extras;
    // Its own frame (mesh/MeshPartFrame.h): where its origin is, its turn
    // (degrees about X, Y, Z) and size since it was made or last applied.
    // Kept once placed; never placed, it comes from the faces.
    bool placed = false;
    float origin[3] = {0, 0, 0};
    float turn[3] = {0, 0, 0};
    float size[3] = {1, 1, 1};
};

// A socket or a plug (docs/design/3d-body-parts.md, DESIGN section 1): an
// open rim where one part attaches to another. A socket takes a part; a
// plug is a part's own rim that fits a socket. The rim is the vertices
// carrying the named number "socket.<name>", their place in the loop from 1
// (mesh/MeshSockets.h), so it outlives any edit that keeps them; this row
// says the rest. Any mesh can carry them (the markSocket op), not only a
// body part's build.
enum class SocketKind : uint8_t { Socket = 0, Plug = 1 };
struct MeshSocket {
    std::string name;              // "shoulder.L", "neck": "socket." + name is a layer name
    SocketKind kind = SocketKind::Socket;
    uint32_t joint = 0;            // the joint at the rim, by id; 0 for none
    uint8_t side = 0;              // 0 the middle, 1 left (+X), 2 right
    std::string twin;              // the other side's socket, "" for none
    std::string takes;             // what it is for ("arm"): a hint for a message, never a refusal
    float blend = 0;               // the attach's blend length (m); 0 for its default
    bool operator==(const MeshSocket& o) const;
};

// A material slot (docs/design/3d-material-slots.md): a named material a
// part draws with. A mesh has 1 to kMaxSlots; slot 0 always. Its picture
// comes from the Mesh node's Material input for that slot, not the mesh.
enum class SlotMode : uint8_t { Opaque = 0, AlphaTest = 1, AlphaBlend = 2, Additive = 3 };
// 32: twice what a many-material model comes with, so a few still join into
// one; each is a draw call and an input on the node. A part's slot is a u8.
constexpr size_t kMaxSlots = 32;
// Some of a mesh's slots, a bit each (the UV Editor's picture is shared by
// every slot that draws with it).
using SlotMask = uint32_t;
constexpr SlotMask kAllSlots = 0xFFFFFFFFu;
static_assert(kMaxSlots <= 32, "SlotMask has a bit a slot");
struct MaterialSlot {
    std::string name = "Material";
    SlotMode mode = SlotMode::Opaque;
    float cutoff = 0.5f;           // AlphaTest: drawn where alpha is at or over it
    bool twoSided = false;
    bool unlit = false;
    float color[4] = {1, 1, 1, 1}; // straight RGBA 0..1, encoded (sRGB) as the picture is, multiplied into it
    // `color` is white because it was given white (a .glb's plain white
    // material, the slots op): drawn white, where a slot nobody coloured
    // draws the editor's grey. False under any other colour.
    bool white = false;
    // Its glow picture lies by the mesh's second UVs (CornerKind::GlowUV),
    // never the first: with no such layer the glow is not drawn.
    bool glowSecondUVs = false;
    /** It was given a colour: drawn in full, with no grey under it. */
    bool Coloured() const { return white || color[0] != 1 || color[1] != 1 || color[2] != 1; }
    bool operator==(const MaterialSlot& o) const;
};

/** True for a mesh's slots that are the single default one. */
bool IsDefaultSlots(const std::vector<MaterialSlot>& slots);

/** The heaviest four of (joint, weight) pairs, a joint named twice summed,
 *  weights at or under 0 dropped, scaled to sum 1. All zero when none is left. */
VertexWeights NormalisedWeights(std::vector<std::pair<uint16_t, double>> pairs);

/** A part's folder path, "Body/Arms": its names trimmed, empty ones
 *  dropped, joined by "/". "" for no folder. */
std::string FolderPath(std::string_view path);

/** A layer name: 1 to 64 of A-Z a-z 0-9 _ - . */
bool IsLayerName(const std::string& name);

/** A joint name: 1 to 64 printable ASCII characters (space to ~), never
 *  `"` or `\`, so a game's names ($Head, Bip01 L Hand) keep. */
bool IsJointName(const std::string& name);

struct Rig;  // MeshRig.h
struct SeamTwins;  // MeshDraw.cpp

class MeshData {
public:
    // Adds a vertex with a new id; returns its index.
    int32_t AddVertex(double x, double y, double z);
    // The edge between two vertex indices, made if missing; returns its index.
    int32_t EnsureEdge(int32_t a, int32_t b);
    // A face over vertex indices in order (counter-clockwise seen from its
    // front), making missing edges. Needs 3+ distinct vertices; kNone else.
    // `uvs`, when given, holds two floats a corner, in the corners' order.
    int32_t AddFace(const std::vector<int32_t>& verts, uint8_t flags = 0, const float* uvs = nullptr);
    void SetLoopUV(int32_t loop, float u, float v) {
        _loops[static_cast<size_t>(loop)].uv[0] = u;
        _loops[static_cast<size_t>(loop)].uv[1] = v;
    }
    // Any corner off (0, 0): a mesh nobody gave UVs has none to write.
    bool HasUVs() const;

    // Vertex attribute layers (docs/design/3d-character-gap.md section 7):
    // kept the vertices' length, so a vertex's index is its place in each.
    // They live here, not beside the mesh, so every op that makes a vertex
    // gives it its share (MeshRebuild blends them) and undo, the .mmesh and
    // the hash carry them with no second bookkeeping.
    bool HasWeights() const { return !_weights.empty(); }
    const std::vector<VertexWeights>& Weights() const { return _weights; }
    void SetWeights(int32_t vert, const VertexWeights& w);
    const std::vector<FloatLayer>& FloatLayers() const { return _floats; }
    const FloatLayer* FindFloatLayer(const std::string& name) const;
    // Makes the layer when it is new; layers stay sorted by name.
    void SetFloat(const std::string& name, int32_t vert, float value);
    // Vertex `vert` takes its layers from `from`'s vertices, each with a
    // share: one source copies, several blend (floats linearly; weights
    // summed a joint, the heaviest four kept).
    void BlendVertexFrom(const MeshData& from, int32_t vert, const std::vector<std::pair<int32_t, double>>& sources);

    // Per-corner layers, sorted by kind. AddFace and the loader keep each one
    // the corners' length, a new corner unset; a copy of the mesh
    // copies them. Ops that rebuild faces carry them (MeshRebuild).
    const std::vector<CornerLayer>& CornerLayers() const { return _corners; }
    const CornerLayer* Corners(CornerKind kind) const;
    // The kind's layer, made with every corner unset when absent.
    CornerLayer& EnsureCorners(CornerKind kind);
    void DropCorners(CornerKind kind);
    // A corner's values, Components(kind) floats; null when the mesh has none.
    const float* CornerValue(CornerKind kind, int32_t loop) const;

    // The skeleton and clips (MeshRig.h), or none. Shared, never changed in
    // place: a copy of the mesh points at the same one, so an undo step of a
    // rigged body costs no second copy of its clips.
    const Rig* GetRig() const { return _rig.get(); }
    const std::shared_ptr<const Rig>& SharedRig() const { return _rig; }
    void SetRig(std::shared_ptr<const Rig> rig) { _rig = std::move(rig); }
    // The Skeleton node whose rig this is (MeshWear.h), "" for a rig of its
    // own: the board wears it again by joint id, and the .mmesh leaves the
    // clips to the skeleton.
    const std::string& WornFrom() const { return _wornFrom; }
    void SetWornFrom(std::string from) { _wornFrom = std::move(from); }
    // Under a worn skeleton, the joints the mesh's own build made (a body
    // part's), shared: fitRig fits a Skeleton node to them, not to the
    // skeleton's own joints the mesh wears. Null when it wears nothing or
    // was opened from a file (never saved: the next build makes it again).
    const Rig* BuiltRig() const { return _builtRig.get(); }
    const std::shared_ptr<const Rig>& SharedBuiltRig() const { return _builtRig; }
    void SetBuiltRig(std::shared_ptr<const Rig> rig) { _builtRig = std::move(rig); }

    // The parts that have a name or are hidden, in the order the person put
    // them (the Parts panel's); a part with no entry is unnamed and shown.
    const std::vector<MeshPart>& Parts() const { return _parts; }
    void SetParts(std::vector<MeshPart> parts);
    const MeshPart* FindPart(uint16_t part) const;
    // The kHidden and kLocked flags made from the parts: a face is hidden
    // when its part is, a vertex or edge when every face it borders is; a
    // vertex or edge is locked when any face it borders is (moving it would
    // move the locked part). Hidden and locked elements are deselected. The flags are what draw, pick and select read, so the
    // parts table is their one source: call this after the faces or parts
    // change (MeshRebuild does).
    void ApplyPartVisibility();

    // The sockets and plugs (MeshSocket), sorted by name, one a name.
    const std::vector<MeshSocket>& Sockets() const { return _sockets; }
    void SetSockets(std::vector<MeshSocket> sockets);
    const MeshSocket* FindSocket(const std::string& name) const;

    // The material slots, 1 to kMaxSlots (the single default one until set).
    const std::vector<MaterialSlot>& Slots() const { return _slots; }
    void SetSlots(std::vector<MaterialSlot> slots);
    // The slot a face draws with: its part's, 0 when the part has none or
    // points past the last.
    uint8_t SlotOfPart(uint16_t part) const;
    // True when a face's slot is one of `slots`.
    bool InSlots(int32_t face, SlotMask slots) const {
        return slots == kAllSlots || ((slots >> SlotOfPart(_faces[static_cast<size_t>(face)].material)) & 1u) != 0;
    }

    // Elements with a given id, by the counters' rules: for a loader that
    // restores saved ids, and undo restoring removed elements.
    int32_t AddVertexWithId(uint32_t id, const float co[3], uint8_t flags);

    const std::vector<Vertex>& Vertices() const { return _verts; }
    const std::vector<Edge>& Edges() const { return _edges; }
    const std::vector<Face>& Faces() const { return _faces; }
    const std::vector<Loop>& Loops() const { return _loops; }
    std::vector<Vertex>& MutableVertices() { Edited(); return _verts; }
    std::vector<Edge>& MutableEdges() { Edited(); return _edges; }
    std::vector<Face>& MutableFaces() { Edited(); return _faces; }
    // A pose's positions, x, y, z a vertex, written over the vertices'. A
    // pose moves a seam's twins together, so the kept seam twins stay.
    // Authored normals (CornerLayer) turn with their faces: each keeps its
    // place in its corner's frame (the face's normal, the corner's edge).
    // `rest`, the unposed mesh this one copies, is the frame they are read in,
    // so a copy posed frame after frame never drifts; null reads this mesh's
    // own positions before the pose.
    void SetPosedPositions(const std::vector<float>& at, const MeshData* rest = nullptr);

    // The seam twins BuildSurface finds (MeshDraw.cpp), kept with the mesh
    // as derived data: a copy keeps them, an edit drops them (every mutable
    // accessor and adder), and none of it is saved.
    const std::shared_ptr<const SeamTwins>& KeptSeamTwins() const { return _seamTwins; }
    void KeepSeamTwins(std::shared_ptr<const SeamTwins> twins) const { _seamTwins = std::move(twins); }

    bool Empty() const { return _verts.empty() && _edges.empty() && _faces.empty(); }
    const MeshOrigin& Origin() const { return _origin; }
    void SetOrigin(MeshOrigin origin) { _origin = std::move(origin); }
    void Clear();

    // Id -> index, kNone when absent.
    int32_t IndexOfVertex(uint32_t id) const;
    int32_t IndexOfEdge(uint32_t id) const;
    int32_t IndexOfFace(uint32_t id) const;

    // The next ids the counters mint.
    uint32_t NextVertexId() const { return _nextVertexId; }
    uint32_t NextEdgeId() const { return _nextEdgeId; }
    uint32_t NextFaceId() const { return _nextFaceId; }
    void SetNextIds(uint32_t v, uint32_t e, uint32_t f) { _nextVertexId = v; _nextEdgeId = e; _nextFaceId = f; }

    // Local queries.
    std::vector<int32_t> FaceVertices(int32_t face) const;
    std::vector<int32_t> FaceLoops(int32_t face) const;
    std::vector<int32_t> VertexEdges(int32_t vert) const;   // the disk cycle
    std::vector<int32_t> EdgeFaces(int32_t edge) const;     // the radial cycle
    int32_t FindEdge(int32_t a, int32_t b) const;

    // Face normal (Newell's method, unnormalised length = 2 x area).
    void FaceNormal(int32_t face, double out[3]) const;
    // Axis-aligned bounds of all vertices; false when empty.
    bool Bounds(double mn[3], double mx[3]) const;

    // Rebuilds the id maps (after a loader or a bulk edit of the arrays).
    void RebuildIdMaps();

    // Every cycle and back-pointer consistent; the reason when not.
    bool Validate(std::string* why = nullptr) const;

    // Raw building blocks for the loader: append elements with saved ids and
    // indices, then Relink() builds the disk and radial cycles.
    void LoaderAppendEdge(const Edge& e) { Edited(); _edges.push_back(e); }
    void LoaderAppendFace(const Face& f) { Edited(); _faces.push_back(f); }
    void LoaderAppendLoop(const Loop& l) { Edited(); _loops.push_back(l); GrowCorners(); }
    bool Relink();

private:
    void Edited() { _seamTwins.reset(); }
    // Every corner layer to the corners' length, new corners at zero.
    void GrowCorners();
    void DiskInsert(int32_t edge, int end);
    void RadialInsert(int32_t edge, int32_t loop);
    int EndOf(const Edge& e, int32_t vert) const { return e.v[0] == vert ? 0 : 1; }

    std::vector<Vertex> _verts;
    std::vector<Edge> _edges;
    std::vector<Face> _faces;
    std::vector<Loop> _loops;
    std::vector<VertexWeights> _weights;   // empty, or one a vertex
    std::vector<FloatLayer> _floats;       // sorted by name, each one value a vertex
    std::vector<CornerLayer> _corners;     // sorted by kind, each Components(kind) a corner
    std::shared_ptr<const Rig> _rig;
    std::string _wornFrom;
    std::shared_ptr<const Rig> _builtRig;
    std::vector<MeshPart> _parts;          // in the person's order, one entry a part
    std::unordered_map<uint16_t, uint32_t> _partAt;  // part number: its index in _parts
    std::vector<MaterialSlot> _slots = std::vector<MaterialSlot>(1);
    std::vector<MeshSocket> _sockets;      // sorted by name
    std::unordered_map<uint32_t, int32_t> _vertIndex, _edgeIndex, _faceIndex;
    uint32_t _nextVertexId = 1, _nextEdgeId = 1, _nextFaceId = 1;
    MeshOrigin _origin;
    mutable std::shared_ptr<const SeamTwins> _seamTwins;
};

} // namespace magerie::mesh
