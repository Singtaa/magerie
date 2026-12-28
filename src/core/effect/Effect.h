#pragma once

// An effect (docs/design/effect-node.md, E1): the Effect node's emitters,
// simulated deterministically and drawn as the Scene's glow sprites. One
// public header: the model, the simulation, the ops and the dump, and the
// registry of live effects by id ("effect_<n>").
//
// The simulation steps at a fixed 1/60 s. Every particle is seeded by its
// birth (the effect's seed, the emitter, the loop and the step), so a
// particle's life is the same whatever step the simulation started from:
// the state at time t is exact, a scrub equals a play, and a scrub steps at
// most a checkpoint's half second (or the longest life, from cold).

#include "MeshView.h"

#include <cstdint>
#include <functional>
#include <map>
#include <memory>
#include <string>
#include <unordered_map>
#include <vector>

namespace magerie::json { class Value; }


namespace magerie::effect {

constexpr double kStep = 1.0 / 60.0;
constexpr int kStepsPerSecond = 60;
constexpr int kCheckpointSteps = 30;
constexpr size_t kMaxEmitters = 16;
constexpr int kMaxParticlesPerEmitter = 20000;

struct Range {
    float lo = 0, hi = 0;
};
struct ColourRange {
    float lo[4] = {1, 1, 1, 1}, hi[4] = {1, 1, 1, 1};
};
// A ramp over a particle's life (0 at birth, 1 at death): 2 to 8 points,
// straight lines between, held past the ends. Empty: 1 throughout.
struct RampPoint {
    float t = 0;
    float v[4] = {1, 1, 1, 1};
};
using Ramp = std::vector<RampPoint>;
constexpr size_t kMaxRampPoints = 8;
// The Effect node's Texture inputs a part may draw its particles with, and
// its Frames inputs (a Flipbook's frames, as one sheet).
constexpr int kMaxTextureInputs = 8;
constexpr int kMaxFramesInputs = 4;
// A part's picture: the built-in soft dot, the built-in noise, the built-in
// flame sheet, Texture input k (1 to kMaxTextureInputs), or Frames input n
// (kPictureFrames + n, n 1 to kMaxFramesInputs).
constexpr int kPictureDot = -1;
constexpr int kPictureNoise = 0;
constexpr int kPictureFlame = -2;
constexpr int kPictureFrames = 100;

enum class Shape : uint8_t { Point, Sphere, Cone };
enum class Blend : uint8_t { Additive, Alpha };
enum class Space : uint8_t { World, Local };

struct Burst {
    float at = 0;     // seconds into the effect (each loop)
    int count = 0;
};

struct Emitter {
    std::string name;
    // Off (its eye in the Parts panel): no particles anywhere it plays.
    bool shown = true;
    // Emission: particles a second from `start` for `duration` seconds
    // (below 0: to the effect's end), plus bursts; at most `max` born in
    // any span of the emitter's longest life (so at most `max` alive):
    // past it each step's births thin by max / the most due in any such
    // span holding that step, a function of the schedule alone, so the
    // particles are the same from any start.
    float rate = 20;
    std::vector<Burst> bursts;
    float start = 0;
    float duration = -1;
    int max = 1000;
    // Shape: where a particle starts and which way it goes, axis +y. A
    // point and a sphere throw every way, a cone within `angle` degrees of
    // +y; a sphere or a cone's base has radius `size`; surface: on the
    // sphere's skin, not through it.
    Shape shape = Shape::Point;
    float size = 0;
    float angle = 25;
    bool surface = false;
    // Start values, each a range a particle picks from. Spin (degrees a
    // second) turns its picture; a part that spins starts each particle's at
    // a turn of its own (else upright).
    Range life{1, 1}, speed{1, 1}, startSize{0.1f, 0.1f}, spin{0, 0};
    ColourRange colour;
    // Over its life: size and speed multiply the start, colour multiplies
    // the start colour (alpha too); erosion (0..1, empty: 0 throughout) eats
    // the particle's shape from its faint end, so its edge tears along its
    // picture as it rises.
    Ramp lifeSize, lifeColour, lifeSpeed, lifeErosion;
    // Forces: metres a second a second along +y (below 0 falls).
    float gravity = 0;
    Blend blend = Blend::Additive;
    Space space = Space::World;
    // The dot's edge: 0 a hard disc, 1 a glow fading from the middle to
    // nothing at the rim.
    float softness = 0.7f;
    // What each particle is drawn as (kPictureDot, kPictureNoise,
    // kPictureFlame, a Texture input or a Frames input): a picture's
    // brightness is its shape, its colour the particle's. The noise is a
    // window of a tileable one, a particle's own; a sheet (the flame, a
    // Frames input) plays its frames once over the particle's life.
    int texture = kPictureDot;
    // Drawn long along its motion: as long as `stretch` seconds of it (0:
    // round). A World particle's motion is its own plus the way the effect
    // was going when it was born, so a moving effect leaves streaks along
    // its path; a Local one's is its own plus the effect's now.
    float stretch = 0;
};

// The light at the effect's heart (strength 0: none): joins a Scene's lights.
struct EffectLight {
    float colour[3] = {1, 0.6f, 0.25f};
    float strength = 0;
    float reach = 4;
    float flicker = 0;
    bool shown = true;   // off: no light anywhere it plays
};

struct EffectModel {
    std::string name = "Effect";
    float length = 1.2f;   // seconds, one loop
    bool loop = true;
    uint32_t seed = 1;
    std::vector<Emitter> emitters;
    EffectLight light;
};

// A particle at the asked time: where, how big, its colour (straight RGBA),
// how it blends, how soft its dot is, its picture and how eroded.
struct Particle {
    float pos[3] = {0, 0, 0};
    float size = 0;
    float colour[4] = {1, 1, 1, 1};
    Blend blend = Blend::Additive;
    float softness = 0.3f;
    float streak[3] = {0, 0, 0};   // drawn long along this, world metres (Emitter::stretch)
    int texture = kPictureDot;
    float erosion = 0;
    float window[2] = {0, 0};      // where its noise window sits (0..1)
    float angle = 0;               // its picture's turn, radians
    float age = 0;                 // 0 at birth to 1 at death: a sheet's frame
};

// Where the effect is at a time (world metres). `key` names the path: a
// new key drops what was simulated along the old one.
struct Path {
    std::function<void(double t, float out[3])> at;
    uint64_t key = 0;
};
Path StillPath();
// The editor's test motions: still at the origin; moving along +z at
// `speed` metres a second, back to the start each loop.
Path MovingPath(float speed, float length);

// One effect's simulation along one path. Keeps the latest state and a
// checkpoint each half second it passed.
class Sim {
public:
    explicit Sim(std::shared_ptr<const EffectModel> model);
    void SetModel(std::shared_ptr<const EffectModel> model);
    const std::shared_ptr<const EffectModel>& Model() const { return _model; }
    // The particles alive at `t` seconds along `path`, in birth order.
    void At(double t, const Path& path, std::vector<Particle>& out);
    // Steps simulated since the last reset (a measure for tests and the bench).
    uint64_t StepsRun() const { return _stepsRun; }

    struct Live {
        int64_t birth = 0;     // the step it was born at
        float life = 1;
        float pos[3] = {0, 0, 0};
        float vel[3] = {0, 0, 0};
        float size = 0;
        float colour[4] = {1, 1, 1, 1};
        float carry[3] = {0, 0, 0};   // World: the effect's velocity at its birth (drawn, not moved by)
        float window[2] = {0, 0};
        float angle = 0, spin = 0;    // its picture's turn at birth and a second, radians
        uint16_t emitter = 0;
    };
    struct State {
        int64_t step = -1;     // simulated up to and including this step (a loop's may be before 0)
        bool started = false;  // simulated at all (else cold)
        std::vector<Live> live;
    };

private:
    // An emitter's schedule over one loop: births due at each step and
    // their running sums, and the span of its longest life in steps.
    struct Schedule {
        std::vector<int> due;
        std::vector<int64_t> sum;   // sum[i]: due over steps [0, i)
        int span = 1;
    };
    int Due(size_t emitter, int64_t step) const;
    int64_t DueBefore(size_t emitter, int64_t step) const;   // due over [0, step)
    int Born(size_t emitter, int64_t step) const;            // due, thinned by the cap
    void Schedules();
    void Reset();
    void Advance(State& s, int64_t to, const Path& path);
    int64_t WarmSteps() const;

    std::shared_ptr<const EffectModel> _model;
    std::vector<Schedule> _schedules;
    uint64_t _pathKey = ~0ull;
    State _now;
    std::map<int64_t, State> _checkpoints;
    uint64_t _stepsRun = 0;
};

// Where an effect's inputs sit among a pass's sprite pictures: Texture input
// k is slot[k - 1], Frames input n sheet[n - 1], 0 for none.
struct PictureSlots {
    int slot[kMaxTextureInputs] = {};
    int sheet[kMaxFramesInputs] = {};
};
// Adds an effect's Texture inputs (texture ids, "" unwired) and Frames
// inputs to a pass's pictures, each texture once, at most
// kMeshMaxSpriteTextures; where they went.
PictureSlots AddPictures(const std::vector<std::string>& textures, const std::vector<MeshSpritePicture>& sheets,
                         std::vector<MeshSpritePicture>& pictures);

// Particles as the Scene's glow sprites (MeshView.h), appended to `out`,
// each moved by `offset` (world metres): the particle's colour, its dot as
// soft as its softness, its picture (an input through `slots`; an unwired
// one, or none given, the dot) and its erosion.
void ToSprites(const std::vector<Particle>& particles, const float offset[3], std::vector<MeshSprite>& out, const PictureSlots* slots = nullptr);
// The editor's test motion by name ("moving": 4 m/s along +z, back each
// loop; "still" and "hit": at the origin) for an effect `length` long.
Path PreviewPath(const std::string& motion, float length);

// The value of a ramp at `t` (0..1) into `out` (4 floats).
void EvalRamp(const Ramp& ramp, float t, float out[4]);

// The model as JSON, and back (fields left out keep their defaults): false
// with `why` for a bad field.
std::string ToJson(const EffectModel& m);
bool FromJson(const std::string& text, EffectModel& out, std::string& why);

// The presets, ours (section 6): names, and one by name (false: no such).
const std::vector<std::string>& PresetNames();
bool Preset(const std::string& name, EffectModel& out);

// A live effect: its model (replaced whole on each edit, so a Sim or a
// Scene holding the old one keeps drawing it until it takes the new), and
// the preview's transport.
struct Entry {
    std::shared_ptr<const EffectModel> model = std::make_shared<EffectModel>();
    uint64_t revision = 1;      // moves only when an op changes the model, or the textures
    // The node's Texture inputs now (texture ids, "" unwired), by input:
    // what a Scene wired to it draws its parts' pictures from.
    std::vector<std::string> textures;
    // Its Frames inputs now, by input: each one sheet, its frames in a
    // row-major grid ("" unwired).
    std::vector<MeshSpritePicture> sheets;
    double time = 0;            // the preview's time, seconds
    std::string motion = "still";
    Sim preview{model};
};

// Applies one op (section 5: preset, add, remove, set, burst, order, time,
// dump) to the entry. True with `result` (a JSON object) or false with
// `why`; a failed op changes nothing.
bool ApplyOp(Entry& entry, const json::Value& op, std::string& result, std::string& why);
// The effect as text, one line a part (or one part by name).
std::string Dump(const EffectModel& m, const std::string& part = "");

class Registry {
public:
    std::string Create();
    Entry* Get(const std::string& id);
    bool Release(const std::string& id);
    size_t Count() const { return _effects.size(); }

private:
    std::unordered_map<std::string, std::unique_ptr<Entry>> _effects;
    uint64_t _next = 1;
};

} // namespace magerie::effect
