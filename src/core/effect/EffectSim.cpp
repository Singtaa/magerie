#include "effect/Effect.h"
#include "MeshView.h"

#include <algorithm>
#include <cmath>

// The simulation (Effect.h). A particle's whole life is a function of its
// birth: what it starts as comes from a hash of (seed, emitter, loop, step,
// index), and each step moves it the same way whatever came before. So the
// alive set at step m is exactly the particles born in the last longest life
// before m, stepped to m: a cold start that far back, a checkpoint, or a
// play all give the same floats.

namespace magerie::effect {

namespace {

// Metres in one step past which a path jumped rather than moved (60 m/s).
constexpr float kJump = 1.0f;
// Division and remainder rounding down, so a loop's step before 0 is the
// loop before's.
int64_t FloorDiv(int64_t a, int64_t b) { return a / b - ((a % b != 0) && ((a < 0) != (b < 0)) ? 1 : 0); }
int64_t FloorMod(int64_t a, int64_t b) { return a - FloorDiv(a, b) * b; }

uint32_t Mix(uint32_t h) {
    h ^= h >> 16;
    h *= 0x7feb352du;
    h ^= h >> 15;
    h *= 0x846ca68bu;
    h ^= h >> 16;
    return h;
}

// A stream of numbers in [0, 1) for one particle.
struct Rng {
    uint32_t state;
    Rng(uint32_t seed, uint32_t emitter, uint32_t loop, uint32_t step, uint32_t index)
        : state(Mix(seed * 0x9e3779b9u ^ Mix(emitter + 0x632be5abu) ^ Mix(loop * 0x85ebca6bu + 1) ^ Mix(step * 0xc2b2ae35u + 2) ^ Mix(index + 0x27d4eb2fu))) {}
    float Next() {
        state = Mix(state + 0x9e3779b9u);
        return static_cast<float>(state >> 8) * (1.0f / 16777216.0f);
    }
};

float Lerp(float a, float b, float t) { return a + (b - a) * t; }

int64_t LoopSteps(const EffectModel& m) {
    return std::max<int64_t>(1, std::llround(static_cast<double>(m.length) * kStepsPerSecond));
}

// Births an emitter has due at loop step `tau` (rate and bursts), before
// the cap.
int DueAt(const EffectModel& m, const Emitter& e, int64_t tau) {
    if (!e.shown) return 0;
    const int64_t L = LoopSteps(m);
    const int64_t from = std::llround(static_cast<double>(e.start) * kStepsPerSecond);
    const int64_t span = e.duration < 0 ? L - from : std::llround(static_cast<double>(e.duration) * kStepsPerSecond);
    int n = 0;
    if (tau >= from && tau < from + span && e.rate > 0) {
        const double r = static_cast<double>(tau - from);
        n += static_cast<int>(std::floor(e.rate * (r + 1) / kStepsPerSecond) - std::floor(e.rate * r / kStepsPerSecond));
    }
    for (const Burst& b : e.bursts)
        if (std::llround(static_cast<double>(b.at) * kStepsPerSecond) == tau) n += b.count;
    return std::min(n, kMaxParticlesPerEmitter);
}

void Direction(const Emitter& e, Rng& r, float d[3]) {
    if (e.shape == Shape::Cone) {
        // Uniform over the cap within `angle` of +y.
        const float c = std::cos(std::clamp(e.angle, 0.0f, 180.0f) * 3.14159265f / 180.0f);
        const float y = Lerp(1.0f, c, r.Next());
        const float a = r.Next() * 6.28318531f;
        const float s = std::sqrt(std::max(0.0f, 1.0f - y * y));
        d[0] = s * std::cos(a);
        d[1] = y;
        d[2] = s * std::sin(a);
        return;
    }
    const float y = r.Next() * 2.0f - 1.0f;
    const float a = r.Next() * 6.28318531f;
    const float s = std::sqrt(std::max(0.0f, 1.0f - y * y));
    d[0] = s * std::cos(a);
    d[1] = y;
    d[2] = s * std::sin(a);
}

} // namespace

void EvalRamp(const Ramp& ramp, float t, float out[4]) {
    if (ramp.empty()) {
        out[0] = out[1] = out[2] = out[3] = 1;
        return;
    }
    const RampPoint* a = &ramp.front();
    const RampPoint* b = &ramp.back();
    if (t <= a->t) {
        std::copy(a->v, a->v + 4, out);
        return;
    }
    if (t >= b->t) {
        std::copy(b->v, b->v + 4, out);
        return;
    }
    for (size_t i = 1; i < ramp.size(); ++i) {
        if (t > ramp[i].t) continue;
        const RampPoint& p = ramp[i - 1];
        const RampPoint& q = ramp[i];
        const float k = q.t > p.t ? (t - p.t) / (q.t - p.t) : 1.0f;
        for (int c = 0; c < 4; ++c) out[c] = Lerp(p.v[c], q.v[c], k);
        return;
    }
    std::copy(b->v, b->v + 4, out);
}

Path StillPath() {
    return { [](double, float o[3]) { o[0] = o[1] = o[2] = 0; }, 1 };
}

Path MovingPath(float speed, float length) {
    const float len = std::max(1e-3f, length);
    uint32_t bits[2];
    std::copy(reinterpret_cast<const uint32_t*>(&speed), reinterpret_cast<const uint32_t*>(&speed) + 1, bits);
    std::copy(reinterpret_cast<const uint32_t*>(&len), reinterpret_cast<const uint32_t*>(&len) + 1, bits + 1);
    return { [speed, len](double t, float o[3]) {
                o[0] = 0;
                o[1] = 0;
                o[2] = speed * static_cast<float>(std::fmod(std::max(0.0, t), static_cast<double>(len)));
            },
             (2ull << 62) ^ (static_cast<uint64_t>(bits[0]) << 32) ^ bits[1] };
}

PictureSlots AddPictures(const std::vector<std::string>& textures, const std::vector<MeshSpritePicture>& sheets,
                         std::vector<MeshSpritePicture>& pictures) {
    PictureSlots out;
    // A texture's slot, added if new (0 when the pass is full).
    auto slotOf = [&](const MeshSpritePicture& p) {
        auto at = std::find_if(pictures.begin(), pictures.end(), [&](const MeshSpritePicture& q) { return q.texture == p.texture; });
        if (at == pictures.end()) {
            if (pictures.size() >= static_cast<size_t>(kMeshMaxSpriteTextures)) return 0;
            at = pictures.insert(pictures.end(), p);
        }
        return static_cast<int>(at - pictures.begin()) + 1;
    };
    for (size_t k = 0; k < textures.size() && k < static_cast<size_t>(kMaxTextureInputs); ++k)
        if (!textures[k].empty()) out.slot[k] = slotOf(MeshSpritePicture{textures[k], {}});
    for (size_t n = 0; n < sheets.size() && n < static_cast<size_t>(kMaxFramesInputs); ++n) {
        if (!sheets[n].texture.empty()) out.sheet[n] = slotOf(sheets[n]);
    }
    return out;
}

void ToSprites(const std::vector<Particle>& particles, const float offset[3], std::vector<MeshSprite>& out, const PictureSlots* slots) {
    out.reserve(out.size() + particles.size());
    for (const Particle& p : particles) {
        if (!(p.size > 0) || !(p.colour[3] > 0)) continue;
        MeshSprite s;
        for (int c = 0; c < 3; ++c) s.center[c] = p.pos[c] + offset[c];
        s.size = p.size;
        for (int c = 0; c < 4; ++c) s.core[c] = p.colour[c];
        for (int c = 0; c < 3; ++c) s.edge[c] = p.colour[c];
        // Softness 0 a hard disc, 1 a glow from the middle to the rim: the
        // colour fades out from (1 - softness) of the way.
        s.edge[3] = 0;
        s.coreRadius = 1;
        s.hardness = 1 - std::clamp(p.softness, 0.0f, 1.0f);
        s.additive = p.blend == Blend::Additive ? 1.0f : 0.0f;
        for (int c = 0; c < 3; ++c) s.stretch[c] = p.streak[c];
        if (p.texture == kPictureNoise) s.texture = 0;
        else if (p.texture == kPictureFlame) s.texture = static_cast<float>(kMeshSpriteFlame);
        else if (p.texture > 0 && p.texture <= kMaxTextureInputs && slots && slots->slot[p.texture - 1] > 0) s.texture = static_cast<float>(slots->slot[p.texture - 1]);
        else if (p.texture > kPictureFrames && p.texture <= kPictureFrames + kMaxFramesInputs && slots && slots->sheet[p.texture - kPictureFrames - 1] > 0)
            s.texture = static_cast<float>(slots->sheet[p.texture - kPictureFrames - 1]);
        s.erosion = p.erosion;
        s.window[0] = p.window[0];
        s.window[1] = p.window[1];
        s.angle = p.angle;
        s.age = p.age;
        out.push_back(s);
    }
}

Path PreviewPath(const std::string& motion, float length) {
    return motion == "moving" ? MovingPath(4.0f, length) : StillPath();
}

Sim::Sim(std::shared_ptr<const EffectModel> model) : _model(std::move(model)) { Schedules(); }

void Sim::SetModel(std::shared_ptr<const EffectModel> model) {
    if (model == _model) return;
    _model = std::move(model);
    Schedules();
    Reset();
}

void Sim::Schedules() {
    const EffectModel& m = *_model;
    const int64_t L = LoopSteps(m);
    _schedules.assign(m.emitters.size(), {});
    for (size_t ei = 0; ei < m.emitters.size(); ++ei) {
        const Emitter& e = m.emitters[ei];
        Schedule& s = _schedules[ei];
        s.due.resize(static_cast<size_t>(L));
        s.sum.assign(static_cast<size_t>(L) + 1, 0);
        for (int64_t t = 0; t < L; ++t) {
            s.due[static_cast<size_t>(t)] = DueAt(m, e, t);
            s.sum[static_cast<size_t>(t) + 1] = s.sum[static_cast<size_t>(t)] + s.due[static_cast<size_t>(t)];
        }
        // Alive at step n: born in (n - span, n], age (n - birth) / 60 < life.
        s.span = std::max(1, static_cast<int>(std::ceil(static_cast<double>(std::max({e.life.lo, e.life.hi, static_cast<float>(kStep)})) * kStepsPerSecond - 1e-6)));
    }
}

int Sim::Due(size_t ei, int64_t step) const {
    const Schedule& s = _schedules[ei];
    const int64_t L = static_cast<int64_t>(s.due.size());
    if (!_model->loop) return step < 0 || step >= L ? 0 : s.due[static_cast<size_t>(step)];
    // A loop has always been playing: a step before 0 is the loop before.
    return s.due[static_cast<size_t>(FloorMod(step, L))];
}

int64_t Sim::DueBefore(size_t ei, int64_t step) const {
    const Schedule& s = _schedules[ei];
    const int64_t L = static_cast<int64_t>(s.due.size());
    if (!_model->loop) return step <= 0 ? 0 : s.sum[static_cast<size_t>(std::min(step, L))];
    return FloorDiv(step, L) * s.sum.back() + s.sum[static_cast<size_t>(FloorMod(step, L))];
}

int Sim::Born(size_t ei, int64_t n) const {
    const int due = Due(ei, n);
    const int max = _model->emitters[ei].max;
    if (due <= 0 || max <= 0) return 0;
    // The most due in any span of a life that holds step n: every such span
    // then holds at most max births, whatever the spans around it hold.
    const int span = _schedules[ei].span;
    int64_t most = 0;
    for (int64_t c = n; c < n + span; ++c) most = std::max(most, DueBefore(ei, c + 1) - DueBefore(ei, c + 1 - span));
    if (most <= max) return due;
    return static_cast<int>(std::floor(static_cast<double>(due) * max / static_cast<double>(most)));
}

void Sim::Reset() {
    _now = State{};
    _checkpoints.clear();
}

int64_t Sim::WarmSteps() const {
    float longest = 0;
    for (const Emitter& e : _model->emitters) longest = std::max({longest, e.life.lo, e.life.hi});
    return static_cast<int64_t>(std::ceil(static_cast<double>(longest) * kStepsPerSecond)) + 1;
}

void Sim::Advance(State& s, int64_t to, const Path& path) {
    const EffectModel& m = *_model;
    const int64_t L = LoopSteps(m);
    const float dt = static_cast<float>(kStep);
    while (s.step < to) {
        const int64_t n = ++s.step;
        ++_stepsRun;
        // Age and move what is alive; drop what has lived its life.
        size_t keep = 0;
        for (size_t i = 0; i < s.live.size(); ++i) {
            Live p = s.live[i];
            const float age = static_cast<float>(n - p.birth) * dt;
            if (age >= p.life) continue;
            const Emitter& e = m.emitters[p.emitter];
            float k[4];
            EvalRamp(e.lifeSpeed, age / p.life, k);
            p.vel[1] += e.gravity * dt;
            for (int c = 0; c < 3; ++c) p.pos[c] += p.vel[c] * k[0] * dt;
            s.live[keep++] = p;
        }
        s.live.resize(keep);
        // Births at this step, in emitter order. World particles are born
        // spread along the path's segment over the step (the j-th of a
        // step's births at (j + 1) / due of the way), so an effect moving
        // fast leaves a continuous trail, not a clump per step. A step that
        // moves more than kJump is a jump (a path's loop starting again):
        // its births are where it lands.
        float at[3], was[3];
        path.at(static_cast<double>(n) * kStep, at);
        path.at(static_cast<double>(n - 1) * kStep, was);
        const float dx = at[0] - was[0], dy = at[1] - was[1], dz = at[2] - was[2];
        if (dx * dx + dy * dy + dz * dz > kJump * kJump) std::copy(at, at + 3, was);
        const uint32_t loop = static_cast<uint32_t>(m.loop ? FloorDiv(n, L) : 0);
        const uint32_t tau = static_cast<uint32_t>(m.loop ? FloorMod(n, L) : n);
        for (size_t ei = 0; ei < m.emitters.size(); ++ei) {
            const Emitter& e = m.emitters[ei];
            const int due = Born(ei, n);
            for (int j = 0; j < due; ++j) {
                const float f = static_cast<float>(j + 1) / static_cast<float>(due);
                Rng r(m.seed, static_cast<uint32_t>(ei), loop, tau, static_cast<uint32_t>(j));
                Live p;
                p.birth = n;
                p.emitter = static_cast<uint16_t>(ei);
                p.life = std::max(kStep, static_cast<double>(Lerp(e.life.lo, e.life.hi, r.Next())));
                const float speed = Lerp(e.speed.lo, e.speed.hi, r.Next());
                p.size = Lerp(e.startSize.lo, e.startSize.hi, r.Next());
                const float ck = r.Next();
                for (int c = 0; c < 4; ++c) p.colour[c] = Lerp(e.colour.lo[c], e.colour.hi[c], ck);
                float d[3];
                Direction(e, r, d);
                float off[3] = {0, 0, 0};
                if (e.shape == Shape::Sphere && e.size > 0) {
                    const float rad = e.surface ? e.size : e.size * std::cbrt(r.Next());
                    for (int c = 0; c < 3; ++c) off[c] = d[c] * rad;
                } else if (e.shape == Shape::Cone && e.size > 0) {
                    const float rad = e.surface ? e.size : e.size * std::sqrt(r.Next());
                    const float a = r.Next() * 6.28318531f;
                    off[0] = rad * std::cos(a);
                    off[2] = rad * std::sin(a);
                }
                for (int c = 0; c < 3; ++c) {
                    p.pos[c] = off[c] + (e.space == Space::World ? was[c] + (at[c] - was[c]) * f : 0.0f);
                    p.vel[c] = d[c] * speed;
                    p.carry[c] = e.space == Space::World ? (at[c] - was[c]) / dt : 0.0f;
                }
                // Drawn last, so what came before is as it was without them.
                p.window[0] = r.Next();
                p.window[1] = r.Next();
                const float turn = r.Next(), spin = r.Next();
                if (e.spin.lo != 0 || e.spin.hi != 0) {
                    p.angle = turn * 6.28318531f;
                    p.spin = Lerp(e.spin.lo, e.spin.hi, spin) * (3.14159265f / 180.0f);
                }
                s.live.push_back(p);
            }
        }
        if (n % kCheckpointSteps == 0 && _checkpoints.find(n) == _checkpoints.end()) {
            _checkpoints.emplace(n, s);
            // Keep the 40 nearest the present.
            while (_checkpoints.size() > 40) {
                auto first = _checkpoints.begin();
                auto last = std::prev(_checkpoints.end());
                _checkpoints.erase(std::llabs(first->first - n) > std::llabs(last->first - n) ? first : last);
            }
        }
    }
}

void Sim::At(double t, const Path& path, std::vector<Particle>& out) {
    out.clear();
    if (path.key != _pathKey) {
        _pathKey = path.key;
        Reset();
    }
    const EffectModel& m = *_model;
    const int64_t target = static_cast<int64_t>(std::floor(std::max(0.0, t) * kStepsPerSecond + 1e-6));
    const int64_t warm = WarmSteps();
    if (!(_now.started && _now.step <= target && target - _now.step <= warm)) {
        // The nearest checkpoint at or before, if near enough; else cold.
        auto it = _checkpoints.upper_bound(target);
        if (it != _checkpoints.begin() && target - std::prev(it)->first <= warm) {
            _now = std::prev(it)->second;
        } else {
            // Cold: a life's span back, so what is alive at t is. A loop has
            // always been playing, so its span reaches before 0 (the loop
            // before): its time 0 shows the loop, not a first spark. A
            // one-shot starts at 0.
            _now = State{};
            _now.step = m.loop ? target - warm - 1 : std::max<int64_t>(-1, target - warm - 1);
        }
    }
    Advance(_now, target, path);
    _now.started = true;
    float here[3] = {0, 0, 0}, before[3] = {0, 0, 0};
    path.at(static_cast<double>(target) * kStep, here);
    path.at(static_cast<double>(target - 1) * kStep, before);
    // The effect's velocity now (a Local particle's motion is its own and
    // this); none across a jump.
    float going[3];
    for (int c = 0; c < 3; ++c) going[c] = (here[c] - before[c]) / static_cast<float>(kStep);
    const float moved = (here[0] - before[0]) * (here[0] - before[0]) + (here[1] - before[1]) * (here[1] - before[1]) + (here[2] - before[2]) * (here[2] - before[2]);
    if (moved > kJump * kJump) std::fill(going, going + 3, 0.0f);
    out.reserve(_now.live.size());
    const float dt = static_cast<float>(kStep);
    for (const Live& p : _now.live) {
        const Emitter& e = m.emitters[p.emitter];
        const float k = std::clamp(static_cast<float>(target - p.birth) * dt / p.life, 0.0f, 1.0f);
        float sz[4], col[4], sp[4];
        EvalRamp(e.lifeSize, k, sz);
        EvalRamp(e.lifeColour, k, col);
        Particle q;
        for (int c = 0; c < 3; ++c) q.pos[c] = p.pos[c] + (e.space == Space::Local ? here[c] : 0.0f);
        q.size = p.size * sz[0];
        for (int c = 0; c < 4; ++c) q.colour[c] = p.colour[c] * col[c];
        q.blend = e.blend;
        q.softness = e.softness;
        q.texture = e.texture;
        if (!e.lifeErosion.empty()) {
            float er[4];
            EvalRamp(e.lifeErosion, k, er);
            q.erosion = std::clamp(er[0], 0.0f, 1.0f);
        }
        q.window[0] = p.window[0];
        q.window[1] = p.window[1];
        q.angle = p.angle + p.spin * static_cast<float>(target - p.birth) * dt;
        q.age = k;
        if (e.stretch > 0) {
            EvalRamp(e.lifeSpeed, k, sp);
            for (int c = 0; c < 3; ++c)
                q.streak[c] = e.stretch * (p.vel[c] * sp[0] + (e.space == Space::Local ? going[c] : p.carry[c] * sp[0]));
        }
        out.push_back(q);
    }
}

} // namespace magerie::effect
