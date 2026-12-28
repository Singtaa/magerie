#pragma once

// A mesh as a binary glTF 2.0 file (.glb): what a game engine loads.
// docs/design/3d-pipeline.md, rung 1.
//
// The surface is the one the preview draws (MeshDraw's BuildSurface: n-gons
// triangulated, a flat face its own normal, a smooth face the vertex
// normals), hidden faces included, counter-clockwise from outside as glTF
// asks. Corners with the same position, normal and UV become one vertex.
// POSITION and NORMAL, and TEXCOORD_0 when the mesh has UVs (v turned over:
// glTF's runs down from the picture's top, the mesh's up from its bottom). Metres, +Y up, as the
// mesh already is, so there is no axis swap. Indices are 16-bit while the
// vertices fit, else 32-bit. One material: metallic 0, roughness 1 (a real
// game's character handoff). Its picture is clamped when every UV lies on it,
// else it repeats (a tiling prop).
//
// A mesh with a skeleton and weights (MeshRig.h) is written skinned: JOINTS_0
// and WEIGHTS_0, a node a joint after the mesh's, a skin with its inverse
// bind matrices, and an animation a clip (its loop flag and markers in the
// animation's extras). A vertex with no weights rides joint 0. Everything
// the rig adds comes after what a plain mesh writes, so a plain mesh's file
// is what it was.
//
// Byte-identical for the same mesh on both platforms: numbers are printed
// one way, nothing depends on a map's order.

#include "mesh/MeshData.h"

#include <cstdint>
#include <memory>
#include <string>
#include <vector>

namespace magerie::mesh {

struct GlbFacts {
    uint32_t vertices = 0;
    uint32_t triangles = 0;
    bool textured = false;   // written with a base colour texture
    uint32_t joints = 0;     // 0: written with no skin
    uint32_t clips = 0;
    uint32_t keys = 0;       // keys written over every track
    uint32_t unweighted = 0; // vertices with no weights, given to joint 0
};

struct GlbOptions {
    // Above 0, a clip's key is dropped where the keys kept either side of it
    // give it back to within this (a place in metres, a rotation by its
    // numbers). The first and last key of a track always stay.
    double thin = 0;
    // Named numbers to write a vertex, each as the custom attribute _NAME
    // (upper case, - and . as _), a FLOAT SCALAR. Vertices at one place
    // then stay apart, as the mesh has them. A name the mesh lacks fails.
    std::vector<std::string> attributes;
    // PNG bytes a material slot, by slot: slot 1 on (slot 0's is WriteGlb's
    // albedoPng). Written as that slot's base colour texture when the mesh
    // has UVs and more than the single default slot.
    std::vector<std::vector<uint8_t>> slotPictures;
};

// Empty for a mesh with no faces, with the reason in `why`. `name` names
// the node, the mesh and the material's owner in the file.
// `albedoPng`, a PNG file's bytes, becomes the material's base colour
// texture when the mesh has UVs.
std::vector<uint8_t> WriteGlb(const MeshData& mesh, const std::string& name, GlbFacts* facts = nullptr,
                              std::string* why = nullptr, const std::vector<uint8_t>* albedoPng = nullptr,
                              const GlbOptions* options = nullptr);

// A .glb read into a mesh: every mesh of the file's scene, each where its
// node puts it, as one mesh of triangles. Corners at one place become one
// vertex (the file splits a vertex wherever its normal or UV changes), so
// the faces share edges again. TEXCOORD_0 becomes the corners' UVs (v turned
// back up); a triangle whose corners carry different normals is smooth.
// The first skin a mesh of the scene wears comes with it as the rig
// (MeshRig.h): a joint a joint node, in the file's order with a parent before
// its children, JOINTS_0 and WEIGHTS_0 as the vertices' weights, and an
// animation a clip, sampled a frame (at the rate a file Magerie wrote names,
// else 30 a second). A rig's joints rest unturned, so the file's rest
// rotations are folded into the vertices' rest places and the clips' keys:
// the pose at each frame is the file's. Scale keys, morph targets and a
// second skin are left behind, with materials and points or lines. Ids
// mint from `counters`' (the mesh being replaced), so none is reused.
// False with the reason in `why`; `out` is then untouched.
bool ReadGlb(const uint8_t* bytes, size_t size, const MeshData& counters, MeshData& out, GlbFacts* facts = nullptr,
             std::string* why = nullptr);

// The base colour picture a .glb carries inside it: the first part's
// material that has one, as the PNG or JPEG file it was stored as.
struct GlbPicture {
    std::string extension;  // "png" or "jpg"
    std::vector<uint8_t> bytes;
    // ReadGlbPictures: the earlier slot whose picture is this one byte for
    // byte (`bytes` is then empty); -1 for a picture of its own, or none.
    int32_t sameAs = -1;
};

// A picture's wrap past 0..1 on one axis (a glTF sampler's wrapS / wrapT).
constexpr uint8_t kWrapRepeat = 0, kWrapClamp = 1, kWrapMirror = 2;

// How a file material looks: its slot (colour factor, alpha mode and
// cutoff, sides, unlit), its base colour picture's wrap, u then v, and the
// light it gives off (emissiveFactor, linear, 0 for none; its picture is
// GlowPicture's).
struct GlbLook {
    MaterialSlot slot;
    uint8_t wrap[2] = {kWrapRepeat, kWrapRepeat};
    float glow[3] = {0, 0, 0};
};

// A material whose glow picture lies by other UVs than its base picture (a
// tiled base under a glow painted once) takes two layers of triangles, as a
// corner holds one UV: the material's, and over it an additive layer that is
// only the glow. ReadMesh lists that layer's slot as GlowLayer(material).
constexpr int32_t GlowLayer(int32_t material) { return -2 - material; }
constexpr bool IsGlowLayer(int32_t material) { return material <= -2; }

/** False when the file has no such picture (or is not a .glb). The mesh op
 *  does not read it: a picture is a node's, so the mesh tool puts it on the
 *  board (js/src/mcp/createContext.ts). */
bool ReadGlbPicture(const uint8_t* bytes, size_t size, GlbPicture& out);

/** Each material slot's base colour picture, in the slots ReadGlb makes
 *  (docs/design/3d-material-slots.md section 4): an empty `bytes` for a slot
 *  with none. Slots that share a picture hold it once, in the first of them
 *  (`sameAs`): one image under several materials, or the same file stored
 *  again. A file read as the single default slot gives ReadGlbPicture's
 *  one picture. False when the file has no picture at all. */
bool ReadGlbPictures(const uint8_t* bytes, size_t size, std::vector<GlbPicture>& out);

// The light a slot's material gives off, for the mesh import.
struct GlbGlow {
    // Encoded as a slot's colour is, held at 1 (a stronger glow draws as
    // full); 0 for none, and for a glow whose picture the file does not hold.
    float color[3] = {0, 0, 0};
    // Its picture (`color` tints it), `sameAs` an earlier glow's. When it is
    // a slot's base colour picture, `sameAsBase` is that slot and `picture` empty.
    GlbPicture picture;
    int32_t sameAsBase = -1;
    // It lies by other UVs than the file's first set: the import gives the
    // mesh those too, for this slot. `noRoom`: it does not, the draw having
    // no slot left for that glow (docs/design/3d-second-uvs.md).
    bool secondUVs = false;
    bool noRoom = false;
    bool Glows() const { return color[0] > 0 || color[1] > 0 || color[2] > 0; }
};
/** Each material slot's glow, in ReadGlbPictures' slots; `base` is what that
 *  read. False when nothing in the file glows. */
bool ReadGlbGlows(const uint8_t* bytes, size_t size, const std::vector<GlbPicture>& base, std::vector<GlbGlow>& out);

// The materials a primitive uses that get no slot of their own (a mesh has
// kMaxSlots at most): they draw with slot 0, its picture and its colour.
// Their names ("material <n>" for one with none), in the file's order.
std::vector<std::string> GlbFoldedMaterials(const uint8_t* bytes, size_t size);
// A .glb's node tree as it stands, for a Scene (src/core/scene/SceneGltf):
// what the Mesh import above flattens. Nodes in the file's scene, depth
// first (a parent before its children, siblings in the file's order).
struct GlbTreeNode {
    std::string name;
    int32_t parent = -1;              // its parent's index in GlbTree::nodes
    double t[3] = {0, 0, 0};          // its own transform as TRS (a matrix decomposed)
    double q[4] = {0, 0, 0, 1};
    double s[3] = {1, 1, 1};
    int32_t mesh = -1;
    int32_t skin = -1;
    bool visible = true;              // its own KHR_node_visibility (or extras)
    bool light = false;               // KHR_lights_punctual
    bool camera = false;
    // EXT_mesh_gpu_instancing: 10 floats a placement (t 3, q 4, s 3), each
    // under the node's own transform.
    std::vector<float> instances;
};

struct GlbTree {
    std::vector<GlbTreeNode> nodes;
    size_t roots = 0;
    std::vector<std::string> meshNames;   // a name a glTF mesh ("" none)
};

// The import rule (docs/design/3d-scene-node.md 6.1): a skin opens as one
// Mesh (a character); a mesh used by more than one node, instancing, lights
// or cameras, more than one root, or more than 64 mesh-bearing nodes open
// as a Scene (a place); else one Mesh (a prop, a building).
bool OpensAsScene(const GlbTree& tree);

// A .glb opened once and read in pieces. The bytes must outlive it.
class GlbDocument {
public:
    GlbDocument();
    ~GlbDocument();
    GlbDocument(const GlbDocument&) = delete;
    GlbDocument& operator=(const GlbDocument&) = delete;

    bool Open(const uint8_t* bytes, size_t size, std::string* why);
    const GlbTree& Tree() const;
    // One glTF mesh alone, at its own origin, as the Mesh import reads a
    // part (triangles welded by place, UVs, smooth where the normals vary).
    // A face's material is its primitive's slot in `materials`: the file's
    // material indices in the order the mesh first uses them (-1: none).
    bool ReadMesh(int32_t mesh, MeshData& out, std::vector<int32_t>& materials, uint32_t* triangles, std::string* why) const;
    // A material's base colour picture, and the file's image index for it
    // (two materials on one picture share it). False when it has none.
    bool MaterialPicture(int32_t material, GlbPicture& out, int32_t* image = nullptr) const;
    // The picture of the light a material gives off (emissiveTexture), by the
    // same rules. False for none, and for a material whose glow is a layer.
    bool GlowPicture(int32_t material, GlbPicture& out, int32_t* image = nullptr) const;
    // A material's look; -1 or a missing one is glTF's default (opaque
    // white, one-sided).
    GlbLook MaterialLook(int32_t material) const;

private:
    struct Impl;
    std::unique_ptr<Impl> _impl;
};

} // namespace magerie::mesh
