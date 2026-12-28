#pragma once

// A Scene (docs/design/3d-scene-node.md, 4): objects in a tree, each a
// folder, a placement of a held mesh, or an instance set (many placements of
// a few meshes, one row); the held meshes (sources) and their pictures. One
// per Scene node, by id in SceneRegistry. Main thread only, except that a
// scene no one else holds yet may be imported and prepared on a worker
// (ImportGlb and Prepare with an ImportProgress), then taken by the node's
// scene on the main thread (TakeFrom): a drop never blocks the board.

// Phase 1 is look-only: a Scene is made by a glTF import (SceneGltf.cpp) or
// loaded from its saved bytes, and changes only by an eye (SetHidden). It
// draws through one SceneView of its own (every viewport of it shares the
// GPU surfaces) and picks on the CPU against its sources' triangles.

// The saved form (.mscene) holds the objects and the source and picture
// tables; each source's mesh (.mmesh, mesh/MeshFormat.h) and each picture
// are assets of their own, so an edit to one mesh rewrites that mesh only:
//
//   "MGSCENE" u16 version u32 bodyBytes, then the body deflated (raw DEFLATE):
//   counters: next object id, next source id, next placement id (u32)
//   sources:  u32 count; id u32, name, triangles u32, u16 slots, picture i32 a slot,
//             then (version 2) u16 looks, each: mode u8, flags u8 (1 two-sided,
//             2 unlit), wrap u8 u8, cutoff f32, colour 4 x f32
//   pictures: u32 count; extension (u8 length + bytes)
//   objects:  u32 count; id u32, parent u32, name, kind u8, flags u8 (1 hidden),
//             (version 3) port (a name), TRS 10 x f32, u16 sources + id u32
//             each, u32 placements + (id u32, source u16, TRS 10 x f32) each
//   A wired object (its port set) is saved with its place and no source:
//   its mesh comes from the wire (SetWired), never from the file.
//   A name is u16 length + UTF-8. Objects come parents first.

#include "MeshView.h"
#include "mesh/MeshData.h"

#include <array>
#include <atomic>
#include <cstdint>
#include <memory>
#include <string>
#include <unordered_map>
#include <vector>

namespace magerie {
class IRenderer;
}
namespace magerie::effect {
struct EffectModel;
}

namespace magerie::scene {

class SceneView;

constexpr uint32_t kNoObject = 0xFFFFFFFFu;
constexpr uint16_t kSceneFormatVersion = 11;  // 2: the slots' looks; 3: a wired object's port; 4: the joint it hangs from; 5: effects; 6: lights, an effect's light; 7: the timeline (fps, blocks, keys, events) and the scene's light; 8: turn keys; 9: a wired effect; 10: an effect's fire time; 11: the looks' glow

// Translation, rotation (a unit quaternion x y z w), scale: glTF's order,
// scale first. Never a matrix (4.2).
struct Trs {
    float t[3] = {0, 0, 0};
    float q[4] = {0, 0, 0, 1};
    float s[3] = {1, 1, 1};
};

enum class ObjectKind : uint8_t { Folder = 0, Mesh = 1, Set = 2, Effect = 3, Light = 4 };

// An effect object (docs/design/3d-scene-model.md, S4): glow sprites made
// at the scene's time from its world place (MeshView.h, MeshSprite). A glow
// flickers where it is; a fireball is a hot core in a halo with a flame
// along the path its position keys took over the last `trail` seconds,
// wide at the head and tapering, wobbling and rising, licks and embers off
// it; a burst, from the moment it last turned shown, blooms a white-hot core
// that drops within a tenth of a second, throws fast sparks for a third of
// one, and leaves a few slow embers that rise, fall and cool for up to 1.3
// s. Colours straight RGBA; size in metres across, times the object's scale.
// A wired effect is an Effect node's (docs/design/effect-node.md 2), on one
// of the Scene node's Objects inputs: its emitters and light are the node's
// model, played at the scene's time (its loop's time when it loops) where
// the object is; the fields below are unused. It comes only by wire.
enum class EffectKind : uint8_t { Glow = 0, Fireball = 1, Burst = 2, Wired = 3 };
struct Effect {
    EffectKind kind = EffectKind::Glow;
    // Wired only: the Effect node's model (immutable; an edit there is a new
    // one, taken on the next SetWired). Never saved: it comes by wire.
    std::shared_ptr<const effect::EffectModel> model;
    // Wired only: the Effect node's Texture inputs (texture ids, "" unwired)
    // and Frames inputs, its parts' pictures. Never saved: they come by wire.
    std::vector<std::string> textures;
    std::vector<MeshSpritePicture> sheets;
    float size = 0.3f;
    float core[4] = {1, 0.92f, 0.7f, 1};
    float edge[4] = {1, 0.38f, 0.06f, 0.85f};
    float trail = 0.12f;
    uint32_t seed = 1;
    // The light it gives off (a point light at its heart, its colour between
    // core and edge, following its flicker and a burst's flash): strength, 0
    // none; reach in metres.
    float light = 0;
    float lightReach = 4;
    // Its fire time in seconds (the Fire block, any kind); below 0 none: it
    // plays from the scene's start, a loop on and on. Fired, it shows
    // nothing before that time, plays once from it (a wired effect's loop
    // as its length, then no more), and lets go of its parent there: from
    // then its world is its parent's (and joint's) as it was at that time,
    // times its own place, so its own keys fly it on from the hand. Saved.
    double fire = -1;
};

// A light object (docs/design/3d-scene-model.md, 7.1, L2): a point light,
// or a spot shining down its own -z, full inside `cone` x (1 - softness)
// degrees off its axis and none past `cone`. Colour encoded RGB 0..1;
// strength the light at a metre; it falls off smoothly to nothing at
// `reach` metres. `flicker` (0..1) wavers it, as fire does.
enum class LightKind : uint8_t { Point = 0, Spot = 1 };
struct LightObject {
    LightKind kind = LightKind::Point;
    float color[3] = {1, 0.82f, 0.6f};
    float strength = 3;
    float reach = 6;
    float cone = 35;
    float softness = 0.3f;
    float flicker = 0;
    uint32_t seed = 1;
};

// One placement of an instance set: which of the set's sources, where under
// the set's own transform. Its id is stable (4.4).
struct Placement {
    uint32_t id = 0;
    uint16_t source = 0;
    Trs trs;
};

struct Object {
    uint32_t id = 0;
    uint32_t parent = kNoObject;
    std::string name;
    Trs trs;
    ObjectKind kind = ObjectKind::Folder;
    std::vector<uint32_t> sources;          // Mesh: its parts (a wired Character's meshes), drawn together; Set: the set's
    std::vector<Placement> placements;      // Set only
    bool hidden = false;                    // its own eye; a hidden parent hides it too
    std::string port;                       // wired: the Scene node's input it comes in on ("" held)
    std::string joint;                      // hung from this joint of its parent's mesh ("" the parent itself)
    Effect effect;                          // Effect only
    LightObject light;                            // Light only
};

// How a slot draws (a file material's): its mode, cutoff, sides, light and
// colour factor (straight RGBA, linear as glTF gives it), and its
// picture's wrap, u then v (kept; the renderer repeats for now).
enum class LookMode : uint8_t { Opaque = 0, AlphaTest = 1, AlphaBlend = 2, Additive = 3 };
constexpr uint8_t kLookRepeat = 0, kLookClamp = 1, kLookMirror = 2;
struct Look {
    LookMode mode = LookMode::Opaque;
    float cutoff = 0.5f;
    bool twoSided = false;
    bool unlit = false;
    float color[4] = {1, 1, 1, 1};
    uint8_t wrap[2] = {kLookRepeat, kLookRepeat};
    // The light it gives off by itself, linear (glTF's emissiveFactor; 0 for
    // none), times its picture by the same UVs: an index into the scene's
    // pictures, or -1. Saved from .mscene version 11.
    float glow[3] = {0, 0, 0};
    int32_t glowPicture = -1;
    // A file material's colour is the whole colour (glTF); a wired Mesh
    // node's slot is only when it was given one (`coloured`), else over the
    // editor's surface, as the Mesh node draws it.
    // Never saved: a wired source's looks come from its mesh.
    bool own = true;
    bool coloured = false;
    bool Glows() const { return glow[0] > 0 || glow[1] > 0 || glow[2] > 0; }
    bool operator==(const Look& o) const;
    bool operator!=(const Look& o) const { return !(*this == o); }
};

// A held mesh. Its faces' material is a slot; a slot's picture is an index
// into the scene's pictures, or -1 (the plain surface), and its look is
// looks[slot] (glTF's default, opaque white one-sided, past the end). A
// source whose slots all draw alike keeps one slot: one surface, one draw.
struct Source {
    uint32_t id = 0;
    std::string name;
    std::shared_ptr<const mesh::MeshData> mesh;   // null until loaded
    std::vector<int32_t> pictures;
    std::vector<Look> looks;
    // Wired (a Mesh node's mesh on the Scene node's input): its pictures
    // are texture ids a slot ("" none), resolved each frame, and it is
    // never saved.
    bool wired = false;
    std::vector<std::string> albedos;
    std::vector<std::string> glows;   // beside them, the light each slot gives off
    // The last pieces: these pieces' glows, laid again by the second UVs.
    std::vector<uint16_t> glowOver;
    uint32_t triangles = 0;
    float lo[3] = {0, 0, 0}, hi[3] = {0, 0, 0};   // its own box
};

struct Picture {
    std::string extension;          // "png" or "jpg"
    std::vector<uint8_t> bytes;     // empty until loaded
};

// A clip playing on a mesh object over the scene's time (seconds): the
// clip of that name in the object's mesh, from `start` for `length`, at
// `speed`, fading in over `blendIn` from the block before it on the same
// object (which holds its last pose meanwhile). An object with blocks
// stands in its rest pose where none plays.
struct ClipBlock {
    uint32_t id = 0;
    uint32_t object = 0;
    std::string clip;
    double start = 0;
    double length = 0;
    double speed = 1;
    double blendIn = 0;
};

// A keyed field of an object over the scene's time: its position (3
// numbers), its size (1, uniform), whether it shows (1: 0 or 1) or its turn
// (3: degrees x y z, applied as set's turn is: y, then x, then z). Between
// two keys the value eases by the earlier key's ease; before the first and
// after the last it holds.
enum class KeyField : uint8_t { Position = 0, Size = 1, Shown = 2, Turn = 3 };
constexpr uint8_t kKeyFields = 4;
enum class KeyEase : uint8_t { Linear = 0, Smooth = 1, Hold = 2 };
struct Key {
    uint32_t object = 0;
    KeyField field = KeyField::Position;
    double time = 0;
    float value[3] = {0, 0, 0};
    KeyEase ease = KeyEase::Linear;
};

// A named moment on the timeline ("release", "hit").
struct Event {
    std::string name;
    double time = 0;
};

// The scene's light (docs/design/3d-scene-model.md, 7, L1): a sun, the
// light from the sky and the ground, and the sky behind. A preset fills
// every field; a field set after it overrides it. "studio" is the editor's
// light with no sky (the default). Colours are encoded RGB, 0..1.
struct SceneLight {
    std::string preset = "studio";
    float sunHeading = 135;     // degrees, from +z towards +x
    float sunElevation = 50;    // degrees above the horizon
    float sunColor[3] = {1, 0.96f, 0.9f};
    float sunStrength = 1;
    float skyLight[3] = {0.36f, 0.42f, 0.52f};
    float groundLight[3] = {0.2f, 0.18f, 0.15f};
    float zenith[3] = {0.25f, 0.45f, 0.8f};
    float horizon[3] = {0.7f, 0.8f, 0.9f};
    float below[3] = {0.3f, 0.3f, 0.28f};
    // The renderer's form; off for "studio".
    void Fill(MeshSceneLight& out) const;
};
// The preset's light; false for an unknown name (studio, day, dusk, night).
bool SceneLightPreset(const std::string& name, SceneLight& out);

// One more mesh of a wired object: a Skeleton's Character brings each Mesh
// node wired into it (docs/design/3d-skeleton-wiring.md), as one object.
struct WiredPart {
    std::shared_ptr<const mesh::MeshData> mesh;
    std::vector<std::string> albedos;
    std::vector<std::string> glows;
};

// A Mesh node's mesh (or an Effect node's effect) on one of the Scene node's inputs: the snapshot, its
// name, and a material slot's picture and the picture of the light it gives
// off (`glows`), texture ids, "" none, by slot. A
// Character's other meshes come as `others`, in input order: one object,
// a source a part.
struct WiredMesh {
    std::string port;
    std::string name;
    std::shared_ptr<const mesh::MeshData> mesh;
    // An Effect node's model instead of a mesh: the object plays it, its
    // parts' pictures from `textures` and `sheets` (the node's Texture and
    // Frames inputs).
    std::shared_ptr<const effect::EffectModel> effect;
    std::vector<std::string> textures;
    std::vector<MeshSpritePicture> sheets;
    std::vector<std::string> albedos;
    std::vector<std::string> glows;
    std::vector<WiredPart> others;
};

struct ImportFacts {
    uint32_t objects = 0, folders = 0, meshObjects = 0, sets = 0, placements = 0;
    uint32_t sources = 0, pictures = 0;
    uint64_t sourceTriangles = 0;   // each held mesh once
    uint64_t placedTriangles = 0;   // every placement's
};

// A worker's import, read on the main thread while it runs: the phase
// (0 reading the meshes, 1 building the surfaces and decoding the pictures),
// that phase's steps done of its total. `cancel` set stops it at the next step.
struct ImportProgress {
    std::atomic<int> phase{0};
    std::atomic<uint32_t> done{0}, total{0};
    std::atomic<bool> cancel{false};
};

// What a click hits: the object, and for a set the placement's index.
struct Hit {
    uint32_t object = kNoObject;
    int32_t placement = -1;
    double distance = 0;
};

// What the ops change, kept for undo: the objects, clip blocks, keys,
// events, fps, light and the next ids. Not the held meshes, the pictures or
// the time (a scrub is not an edit). Held as Scene::Capture made it.
struct EditState {
    std::vector<Object> objects;
    std::vector<ClipBlock> blocks;
    std::vector<Key> keys;
    std::vector<Event> events;
    double fps = 30;
    SceneLight light;
    uint32_t nextObject = 1, nextPlacement = 1, nextBlock = 1;
    // The meshes it was taken over: a restore over other meshes is refused.
    uint64_t content = 0;
    // The time it was taken at (not put back): at another time the keyed
    // fields take their values there.
    double time = 0;
};

class Scene {
public:
    Scene();
    ~Scene();
    Scene(const Scene&) = delete;
    Scene& operator=(const Scene&) = delete;

    // Replaces the content with a .glb's scene (SceneGltf.cpp, 6.2). False
    // with the reason, the scene untouched.
    // With a progress, steps are counted and a cancel stops it (false, the
    // reason "cancelled").
    bool ImportGlb(const uint8_t* bytes, size_t size, ImportFacts* facts, std::string* why, ImportProgress* progress = nullptr);
    // The GPU view's CPU half made now (each source's surfaces built, each
    // picture decoded through the thread-safe `decoder`), so the view's
    // first build only uploads. Any thread for a scene no one else holds.
    // False when cancelled.
    bool Prepare(IRenderer& decoder, ImportProgress* progress = nullptr);
    // Prepare for a scene the main thread holds (a reopened document's): what
    // it needs is taken now (the held meshes shared, the pictures' bytes
    // copied), RunPrepare makes it on a worker, TakePrepared hands it to the
    // scene on the main thread (false when the content changed since). While
    // one is out, View draws nothing rather than build on the main thread.
    struct PrepareJob;
    std::shared_ptr<PrepareJob> StartPrepare();
    static bool RunPrepare(PrepareJob& job, IRenderer& decoder, ImportProgress* progress);
    bool TakePrepared(PrepareJob& job);
    // A StartPrepare not yet taken (or given up).
    bool Preparing() const;
    void GiveUpPrepare();
    // The other scene's content and its prepared view moved in (the other
    // is left empty): a worker's import landing. Main thread.
    void TakeFrom(Scene& other);

    std::vector<uint8_t> Bytes() const;
    // The objects and tables; each source's mesh and each picture come by
    // LoadSource and LoadPicture after (until then the source draws nothing).
    bool Load(const uint8_t* bytes, size_t size, std::string* why);
    bool LoadSource(uint32_t sourceId, const uint8_t* bytes, size_t size, std::string* why);
    bool LoadPicture(uint32_t index, const uint8_t* bytes, size_t size);
    std::vector<uint8_t> SourceBytes(uint32_t sourceId) const;
    // Another scene's content: its held meshes shared (each is immutable
    // here; an edit in a later phase copies first), not copied.
    void CopyFrom(const Scene& other);

    // Undo for the ops (magerie.scene.capture / restore): the edit state now,
    // and that state put back, the time kept and the pose and keyed values
    // taken again there. Restore is false, the scene untouched, when the
    // meshes changed since the capture (an import, a load, a new wire).
    EditState Capture() const;
    bool Restore(const EditState& state);

    // The wired objects: one a row, by port. A new port stands a new object
    // beside the rest; a known one keeps its place and takes the new mesh
    // (a new mesh rebuilds the view; new pictures only swap textures); a
    // port gone takes its object away. False when nothing changed.
    bool SetWired(const std::vector<WiredMesh>& rows);

    // The timeline's clip blocks. Add gives the block an id (0: an unknown
    // object, or a length not above 0). Saved (.mscene version 7).
    uint32_t AddClipBlock(ClipBlock block);
    bool RemoveClipBlock(uint32_t id);
    // The object's blocks playing clip `from` play `to` (its rig's clip
    // renamed): how many changed. No check that `to` is in the rig: the
    // renamed rig reaches the scene on its next wire, and till then a block
    // naming a clip the rig lacks holds the rest pose.
    int RenameClip(uint32_t object, const std::string& from, const std::string& to);
    const std::vector<ClipBlock>& ClipBlocks() const { return _blocks; }
    // Keys: one a field a time (a key at the same object, field and time is
    // replaced). The field takes its keyed value at once. False for an
    // unknown object or a time or value that is not finite. Saved (.mscene version 7).
    bool SetKey(const Key& key);
    bool RemoveKey(uint32_t object, KeyField field, double time);
    const std::vector<Key>& Keys() const { return _keys; }
    // Events, one a name (a name again moves it). Saved (.mscene version 7).
    bool SetEvent(const std::string& name, double time);
    bool RemoveEvent(const std::string& name);
    const std::vector<Event>& Events() const { return _events; }

    // The scene's time in seconds: each mesh object with blocks takes its
    // pose there (skinned on the CPU; its view surfaces replaced at the next
    // View). False when nothing it draws changed.
    bool SetTime(double seconds);
    double Time() const { return _time; }
    // Frames a second, for the ops and the dump (times there are frames).
    // Default 30; saved (.mscene version 7).
    bool SetFps(double fps);
    double Fps() const { return _fps; }
    // The light, saved (.mscene version 7). False for a number that is not finite.
    bool SetLight(const SceneLight& light);
    const SceneLight& Light() const { return _light; }

    // Hangs the object from `parent` (kNoObject: the scene) or from one of
    // the parent mesh's joints by name, keeping its own place, which is
    // then under the joint: each frame its world is the parent's, times the
    // joint's in the pose at that time, times its own. False for an unknown
    // object, a parent under the object, or a joint the parent's rig lacks.
    bool SetParent(uint32_t object, uint32_t parent, const std::string& joint);
    // Its own place (position, rotation, scale under its parent). False for
    // an unknown object or a number that is not finite.
    bool SetTrs(uint32_t object, const Trs& trs);

    // A new effect object at the scene's root, named `name` (or "Name 2"
    // when taken); its id, or 0 for a number that is not finite.
    uint32_t AddEffect(const std::string& name, const Effect& effect);
    bool SetEffect(uint32_t object, const Effect& effect);
    // An effect's fire time in seconds (below 0 clears it). False for an
    // object that is not an effect, a time that is not finite, or no change.
    bool SetFire(uint32_t object, double seconds);
    // Every shown effect's sprites at the scene's time, in draw order, and
    // the pictures they name (MeshSprite::texture k is pictures[k - 1]);
    // with no `pictures`, a wired picture draws as the dot.
    void Sprites(std::vector<MeshSprite>& out, std::vector<MeshSpritePicture>* pictures = nullptr) const;

    // A new light object at the scene's root (as AddEffect names it).
    uint32_t AddLight(const std::string& name, const LightObject& light);
    bool SetLight(uint32_t object, const LightObject& light);
    // The shown lights and effects' lights at the scene's time into the
    // renderer's form, the strongest kMeshMaxLights first.
    void Lights(MeshSceneLight& out) const;
    // An object's world matrix (3x4, column-major); false for an unknown id.
    bool World(uint32_t object, double out[12]) const;

    // The eye (the `show` op). False for an unknown id or no change.
    bool SetHidden(uint32_t object, bool hidden);
    // Hidden by its own eye or a parent's.
    bool ShownInTree(uint32_t object) const;

    const std::vector<Object>& Objects() const { return _objects; }
    const std::vector<Source>& Sources() const { return _sources; }
    const std::vector<Picture>& Pictures() const { return _pictures; }
    const Object* Find(uint32_t id) const;
    const Source* FindSource(uint32_t id) const;
    // Bumps on every change; ContentRevision on what the meshes are (an
    // import, a load), not on an eye.
    uint64_t Revision() const { return _revision; }
    uint64_t ContentRevision() const { return _contentRevision; }
    // What a save watches: Revision, and a wired object taking its node's
    // new name (SetWired), which redraws nothing and keeps every sim's path.
    uint64_t SaveRevision() const { return _revision + _names; }
    // 16 hex digits over the objects, sets and the sources' content hashes.
    std::string Hash() const;
    // The shown content's box; false when nothing shows.
    bool Bounds(double lo[3], double hi[3]) const;
    // An object's box (its subtree for a folder); false when nothing of it shows.
    bool ObjectBounds(uint32_t id, double lo[3], double hi[3]) const;
    // Every placed instance of an object (a set's every placement; a
    // folder's subtree): source id, then the 3x4 world matrix. Hidden ones
    // are left out.
    void Placed(uint32_t id, std::vector<std::pair<uint32_t, std::array<float, kMeshInstanceFloats>>>& out) const;
    // Triangles every shown placement draws.
    uint64_t ShownTriangles() const;

    // The scene's own GPU view: sources' surfaces uploaded on first use (a
    // piece a picture), placements rebuilt when an eye changes. Null without
    // the renderer's pass.
    SceneView* View(IRenderer& renderer);
    // Lets go of all that can be made again from the objects, the held
    // meshes and the pictures' bytes: the GPU view, what a Prepare made
    // ahead (one still out is refused as it lands), poses, simulations. The
    // next View makes it again. For a scene whose node was removed (#1488).
    void DropView();

    // The nearest shown surface along a ray (world space, `dir` need not be
    // unit length: distance is in its units); object kNoObject for a miss.
    Hit Pick(const double origin[3], const double dir[3]) const;

private:
    struct Impl;
    std::unique_ptr<Impl> _impl;
    std::vector<Object> _objects;
    std::vector<Source> _sources;
    std::vector<Picture> _pictures;
    std::vector<ClipBlock> _blocks;
    std::vector<Key> _keys;
    std::vector<Event> _events;
    double _time = 0;
    double _fps = 30;
    SceneLight _light;
    uint32_t _nextObject = 1, _nextSource = 1, _nextPlacement = 1, _nextBlock = 1;
    uint64_t _revision = 1, _contentRevision = 1;
    uint64_t _names = 0;   // wired objects renamed for their nodes (SaveRevision)

    friend bool ImportSceneGlb(Scene&, const uint8_t*, size_t, ImportFacts*, std::string*, ImportProgress*);
    void Changed(bool content);
    bool Pose();
    // Bodies with no block that wear a Skeleton node: its live pose
    // (mesh/anim/LivePose.h), or the rest once it goes.
    bool PoseLive();
    bool ApplyKeys();
    // A joint of the mesh object at `index`, in its mesh's space at the
    // scene's time (its pose, or the rest), as a 3x4 column-major matrix.
    bool JointAt(size_t index, const std::string& joint, double out[12]) const;
    // The same joint at time t, by the blocks then (JointAt when the body
    // plays none): a fired effect's release.
    bool JointAtTime(size_t index, const std::string& joint, double t, double out[12]) const;
    // The world of the object at `index` at time t: its parents' places by
    // their keys then, and their joints posed then (SceneFire.cpp).
    bool WorldAtTime(size_t index, double t, double out[12]) const;
    // A fired effect past its fire time: its parent's (and joint's) world
    // at that time. False for one still held, unfired or with no parent.
    bool ReleasedParent(size_t index, double out[12]) const;
    void IndexObjects();
    void PutTimeline(std::vector<uint8_t>& out) const;
    // The world matrices and shown flags, brought up to the revision.
    void ResolveWorld() const;
};

// The live scenes by id ("scene_<n>"), each bound to its node.
class SceneRegistry {
public:
    std::string Create();
    Scene* Get(const std::string& id) const;
    bool Release(const std::string& id);
    size_t Count() const { return _scenes.size(); }
    void BindNode(const std::string& sceneId, const std::string& nodeId);
    Scene* ForNode(const std::string& nodeId) const;

private:
    std::unordered_map<std::string, std::unique_ptr<Scene>> _scenes;
    std::unordered_map<std::string, std::string> _nodeScene;
    uint64_t _next = 1;
};

} // namespace magerie::scene
