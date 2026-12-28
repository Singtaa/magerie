// The scene's light (L1: the sun, the sky and the ground's light, the
// presets), its effect objects (S4: glow sprites at the scene's time) and
// its light objects (L2), with an effect's own light: what the renderer's
// MeshSceneLight and sprite pass take (docs/design/3d-scene-model.md 7, 10).

#include "scene/SceneInternal.h"

#include <algorithm>
#include <cmath>
#include <string>
#include <vector>

namespace magerie::scene {

namespace {

uint32_t Mix32(uint32_t x) {
    x ^= x >> 16;
    x *= 0x7feb352du;
    x ^= x >> 15;
    x *= 0x846ca68bu;
    x ^= x >> 16;
    return x;
}

// 0..1, the same for the same seed and index.
float Rand01(uint32_t seed, uint32_t i) { return static_cast<float>(Mix32(seed * 9781u + i * 6271u + 1u) & 0xFFFFFFu) / 16777216.0f; }

// A burst's timings (seconds from when it turns shown): the core blooms in
// kFlashRise and is mostly gone a kFlashDrop later; the fast sparks live
// kSparkLife; the slow embers up to kEmberLife.
constexpr double kFlashRise = 0.04, kFlashDrop = 0.06, kSparkLife = 0.35, kEmberLife = 1.3;

// The burst's flash, 0 to 1: a bloom, then a fast drop. Its sprites' and its light's.
float BurstFlash(double age) {
    if (age < 0) return 0;
    if (age < kFlashRise) {
        const float r = static_cast<float>(age / kFlashRise);
        return r * r * (3 - 2 * r);
    }
    return static_cast<float>(std::exp(-(age - kFlashRise) / kFlashDrop));
}

// When a burst last turned shown, at or before t (0 when never keyed).
double ShownSince(const std::vector<Key>& keys, uint32_t object, double t) {
    double start = 0;
    for (const Key& k : keys)
        if (k.object == object && k.field == KeyField::Shown && k.time <= t && k.value[0] > 0.5f) start = k.time;
    return start;
}

// `name`, or "Name 2" and on when an object has it (`fallback` when empty).
std::string UniqueName(const std::vector<Object>& objects, const std::string& name, const char* fallback) {
    const std::string stem = name.empty() ? fallback : name;
    const auto taken = [&](const std::string& n) {
        for (const Object& o : objects)
            if (o.name == n) return true;
        return false;
    };
    std::string unique = stem;
    for (int k = 2; taken(unique); ++k) unique = stem + " " + std::to_string(k);
    return unique;
}

} // namespace

bool FiniteEffect(const Effect& e) {
    if (!std::isfinite(e.size) || !std::isfinite(e.trail) || !std::isfinite(e.light) || !std::isfinite(e.lightReach)) return false;
    for (int i = 0; i < 4; ++i)
        if (!std::isfinite(e.core[i]) || !std::isfinite(e.edge[i])) return false;
    return true;
}

bool FiniteLight(const LightObject& l) {
    for (float f : l.color)
        if (!std::isfinite(f)) return false;
    return std::isfinite(l.strength) && std::isfinite(l.reach) && l.reach > 0 && std::isfinite(l.cone) && std::isfinite(l.softness) && std::isfinite(l.flicker);
}

void SceneLight::Fill(MeshSceneLight& out) const {
    out = MeshSceneLight{};
    if (preset == "studio") return;
    out.on = true;
    out.sky = true;
    const double h = sunHeading * 3.14159265358979323846 / 180, e = sunElevation * 3.14159265358979323846 / 180;
    out.sunDirection[0] = static_cast<float>(std::sin(h) * std::cos(e));
    out.sunDirection[1] = static_cast<float>(std::sin(e));
    out.sunDirection[2] = static_cast<float>(std::cos(h) * std::cos(e));
    for (int i = 0; i < 3; ++i) {
        out.sunColor[i] = sunColor[i] * sunStrength;
        out.skyLight[i] = skyLight[i];
        out.groundLight[i] = groundLight[i];
        out.skyZenith[i] = zenith[i];
        out.skyHorizon[i] = horizon[i];
        out.skyBelow[i] = below[i];
    }
}

bool SceneLightPreset(const std::string& name, SceneLight& out) {
    struct Row { const char* name; float heading, elevation, sun[3], strength, sky[3], ground[3], zenith[3], horizon[3], below[3]; };
    // Our own numbers, tuned by eye on the stand-in cast.
    static const Row kRows[] = {
        {"studio", 135, 50, {1, 0.96f, 0.9f}, 1, {0.36f, 0.42f, 0.52f}, {0.2f, 0.18f, 0.15f}, {0.25f, 0.45f, 0.8f}, {0.7f, 0.8f, 0.9f}, {0.3f, 0.3f, 0.28f}},
        {"day", 135, 50, {1, 0.96f, 0.9f}, 0.85f, {0.36f, 0.42f, 0.52f}, {0.2f, 0.18f, 0.15f}, {0.25f, 0.45f, 0.8f}, {0.7f, 0.8f, 0.9f}, {0.3f, 0.3f, 0.28f}},
        {"dusk", 220, 12, {1, 0.62f, 0.34f}, 1.7f, {0.15f, 0.15f, 0.26f}, {0.12f, 0.09f, 0.07f}, {0.1f, 0.12f, 0.3f}, {0.92f, 0.52f, 0.3f}, {0.09f, 0.07f, 0.07f}},
        {"night", 300, 40, {0.55f, 0.65f, 0.95f}, 0.35f, {0.07f, 0.09f, 0.16f}, {0.03f, 0.03f, 0.04f}, {0.01f, 0.02f, 0.06f}, {0.06f, 0.08f, 0.16f}, {0.02f, 0.02f, 0.03f}},
    };
    for (const Row& r : kRows) {
        if (name != r.name) continue;
        out.preset = r.name;
        out.sunHeading = r.heading;
        out.sunElevation = r.elevation;
        out.sunStrength = r.strength;
        for (int i = 0; i < 3; ++i) {
            out.sunColor[i] = r.sun[i];
            out.skyLight[i] = r.sky[i];
            out.groundLight[i] = r.ground[i];
            out.zenith[i] = r.zenith[i];
            out.horizon[i] = r.horizon[i];
            out.below[i] = r.below[i];
        }
        return true;
    }
    return false;
}

bool Scene::SetLight(const SceneLight& light) {
    const float* all[] = {light.sunColor, light.skyLight, light.groundLight, light.zenith, light.horizon, light.below};
    for (const float* c : all)
        for (int i = 0; i < 3; ++i)
            if (!std::isfinite(c[i])) return false;
    if (!std::isfinite(light.sunHeading) || !std::isfinite(light.sunElevation) || !std::isfinite(light.sunStrength)) return false;
    _light = light;
    Changed(false);
    return true;
}

uint32_t Scene::AddEffect(const std::string& name, const Effect& effect) {
    if (!FiniteEffect(effect)) return 0;
    Object o;
    o.id = _nextObject++;
    o.name = UniqueName(_objects, name, "Effect");
    o.kind = ObjectKind::Effect;
    o.effect = effect;
    _objects.push_back(o);
    IndexObjects();
    ApplyKeys();
    Changed(false);
    return o.id;
}

bool Scene::SetEffect(uint32_t object, const Effect& effect) {
    auto it = _impl->byId.find(object);
    if (it == _impl->byId.end() || _objects[it->second].kind != ObjectKind::Effect || !FiniteEffect(effect)) return false;
    _objects[it->second].effect = effect;
    Changed(false);
    return true;
}

void Scene::Sprites(std::vector<MeshSprite>& out, std::vector<MeshSpritePicture>* pictures) const {
    out.clear();
    if (pictures) pictures->clear();
    ResolveWorld();
    const double t = _time;
    std::vector<effect::Particle> particles;
    for (size_t i = 0; i < _objects.size(); ++i) {
        const Object& o = _objects[i];
        if (o.kind != ObjectKind::Effect || !_impl->shown[i]) continue;
        const Effect& e = o.effect;
        // Fired: nothing before its fire time.
        const bool fired = e.fire >= 0;
        if (fired && t < e.fire) continue;
        const Affine& m = _impl->world[i];
        const double scale = std::sqrt(m[0] * m[0] + m[1] * m[1] + m[2] * m[2]);
        if (e.kind == EffectKind::Wired) {
            // The Effect node's emitters at the scene's time, which a loop
            // plays on through (the sim's schedule repeats; each loop's
            // particles are its own), along the object's path: where its
            // position keys had it, under its parent as it is now (the
            // Fireball trail's reading), or where it stands. A World
            // particle stays where it was born; a Local one is carried.
            if (!e.model) continue;
            // Fired, it plays once from its fire time: the model with no
            // loop, at the time since it fired.
            std::shared_ptr<const effect::EffectModel> model = e.model;
            if (fired && e.model->loop) {
                auto& kept = _impl->once[o.id];
                if (kept.first != e.model) {
                    auto copy = std::make_shared<effect::EffectModel>(*e.model);
                    copy->loop = false;
                    kept = {e.model, std::move(copy)};
                }
                model = kept.second;
            }
            const double start = fired ? e.fire : 0;
            std::unique_ptr<effect::Sim>& sim = _impl->sims[o.id];
            if (!sim) sim = std::make_unique<effect::Sim>(model);
            else if (sim->Model() != model) sim->SetModel(model);
            Affine parentWorld = Identity();
            if (!ReleasedParent(i, parentWorld.data()) && o.parent != kNoObject) {
                auto p = _impl->byId.find(o.parent);
                if (p != _impl->byId.end()) parentWorld = _impl->world[p->second];
            }
            const std::vector<Key>& keys = _keys;
            const uint32_t id = o.id;
            effect::Path path;
            // The sim's time is since it fired; the keys' is the scene's.
            path.at = [&keys, id, parentWorld, &m, start](double tk, float out[3]) {
                float v[3];
                if (!KeyedAt(keys, id, KeyField::Position, tk + start, v)) {
                    for (int k = 0; k < 3; ++k) out[k] = static_cast<float>(m[9 + k]);
                    return;
                }
                const Affine& w = parentWorld;
                for (int k = 0; k < 3; ++k) out[k] = static_cast<float>(w[k] * v[0] + w[3 + k] * v[1] + w[6 + k] * v[2] + w[9 + k]);
            };
            // A new path on any change to the scene (a key, a move); the
            // time moving is none.
            path.key = (static_cast<uint64_t>(_revision) << 24) ^ id;
            sim->At(std::max(0.0, t - start), path, particles);
            // Turned and sized about where it is now.
            float here[3];
            path.at(std::max(0.0, t - start), here);
            for (effect::Particle& p : particles) {
                const double x = p.pos[0] - here[0], y = p.pos[1] - here[1], z = p.pos[2] - here[2];
                for (int k = 0; k < 3; ++k) p.pos[k] = static_cast<float>(m[k] * x + m[3 + k] * y + m[6 + k] * z + here[k]);
                p.size = static_cast<float>(p.size * scale);
                const double sx = p.streak[0], sy = p.streak[1], sz = p.streak[2];
                for (int k = 0; k < 3; ++k) p.streak[k] = static_cast<float>(m[k] * sx + m[3 + k] * sy + m[6 + k] * sz);
            }
            const float none[3] = {0, 0, 0};
            const effect::PictureSlots slots = pictures ? effect::AddPictures(e.textures, e.sheets, *pictures) : effect::PictureSlots{};
            effect::ToSprites(particles, none, out, &slots);
            continue;
        }
        const float size = static_cast<float>(e.size * scale);
        if (!(size > 0)) continue;
        const auto push = [&](const double p[3], float s, const float core[4], const float edge[4], float coreRadius, float alpha) {
            if (!(s > 0) || !(alpha > 0)) return;
            MeshSprite sp;
            for (int k = 0; k < 3; ++k) sp.center[k] = static_cast<float>(p[k]);
            sp.size = s;
            for (int k = 0; k < 4; ++k) {
                sp.core[k] = core[k];
                sp.edge[k] = edge[k];
            }
            sp.core[3] *= alpha;
            sp.edge[3] *= alpha;
            sp.coreRadius = coreRadius;
            out.push_back(sp);
        };
        const double here[3] = {m[9], m[10], m[11]};
        const float seed = static_cast<float>(e.seed % 97u);
        const float flicker = static_cast<float>(1 + 0.07 * std::sin(t * 37 + seed) + 0.05 * std::sin(t * 23 + 2 * seed));
        // White-hot: the core colour most of the way to white.
        float hot[4], hotEdge[4], edgeSolid[4];
        for (int k = 0; k < 3; ++k) {
            hot[k] = e.core[k] + (1 - e.core[k]) * 0.6f;
            hotEdge[k] = e.core[k];
            edgeSolid[k] = e.edge[k];
        }
        hot[3] = e.core[3];
        hotEdge[3] = 0;
        edgeSolid[3] = e.edge[3];
        float edgeClear[4] = {e.edge[0], e.edge[1], e.edge[2], 0};

        if (e.kind == EffectKind::Glow) {
            push(here, size * flicker, e.core, e.edge, 0.35f, 1);
            push(here, size * 0.35f * flicker, hot, hotEdge, 0.5f, 1);
            continue;
        }
        if (e.kind == EffectKind::Fireball) {
            // The trail: where its position keys had it, under its parent as
            // it is now (or as it was when it fired and let go).
            Affine parentWorld = Identity();
            if (!ReleasedParent(i, parentWorld.data()) && o.parent != kNoObject) {
                auto p = _impl->byId.find(o.parent);
                if (p != _impl->byId.end()) parentWorld = _impl->world[p->second];
            }
            constexpr int kTrail = 40;
            float v[3];
            float mid[4];   // between the core and the edge: the trail's body near the head
            for (int c = 0; c < 4; ++c) mid[c] = 0.5f * (e.core[c] + e.edge[c]);
            for (int k = kTrail; k >= 1 && e.trail > 0; --k) {
                const double tk = t - e.trail * k / kTrail;
                if (!KeyedAt(_keys, o.id, KeyField::Position, tk, v)) break;
                float shown[3];
                if (KeyedAt(_keys, o.id, KeyField::Shown, tk, shown) && shown[0] < 0.5f) continue;
                const Affine& w = parentWorld;
                const double p[3] = {w[0] * v[0] + w[3] * v[1] + w[6] * v[2] + w[9], w[1] * v[0] + w[4] * v[1] + w[7] * v[2] + w[10],
                                     w[2] * v[0] + w[5] * v[1] + w[8] * v[2] + w[11]};
                const double dx = p[0] - here[0], dy = p[1] - here[1], dz = p[2] - here[2];
                if (dx * dx + dy * dy + dz * dz < 1e-8) continue;
                // f: 1 at the head, near 0 at the tail.
                const float f = 1.0f - static_cast<float>(k) / (kTrail + 1);
                const float back = 1 - f;
                // Fire's wobble: grows toward the tail, moves with the flame's own time
                // (tk) and with its age, and rises (heat goes up).
                const double age = t - tk;
                const double amp = size * 0.8 * back;
                const double q[3] = {p[0] + amp * std::sin(tk * 31 + seed + age * 11),
                                     p[1] + amp * 0.6 * std::sin(tk * 23 + 2 * seed) + size * 0.9 * back * back,
                                     p[2] + amp * std::cos(tk * 27 + 3 * seed - age * 13)};
                // Its body: wide at the head, tapering to a wisp.
                const float width = size * (0.25f + 1.15f * std::pow(f, 0.8f));
                push(q, width, f > 0.6f ? mid : edgeSolid, edgeClear, 1.0f, 0.7f * std::pow(f, 0.9f));
                // A lick off it at each step: brighter, smaller, flung further and rising.
                {
                    const double lift = size * (0.3 + 0.7 * Rand01(e.seed, 40 + k)) * back;
                    const double l[3] = {q[0] + amp * 0.8 * std::sin(tk * 41 + k), q[1] + lift, q[2] + amp * 0.8 * std::cos(tk * 37 + k)};
                    push(l, width * 0.5f, e.core, e.edge, 0.4f, 0.85f * f);
                }
                // An ember thrown off it, drifting with its frame.
                const uint32_t frame = static_cast<uint32_t>(std::floor(tk * 60));
                const double j[3] = {q[0] + (Rand01(e.seed, frame * 3) - 0.5) * size * 0.8, q[1] + (Rand01(e.seed, frame * 3 + 1) - 0.2) * size * 0.8,
                                     q[2] + (Rand01(e.seed, frame * 3 + 2) - 0.5) * size * 0.8};
                if (k % 4 == 0) push(j, size * 0.12f, hot, hotEdge, 0.5f, f);
            }
            push(here, size * 1.9f * flicker, edgeSolid, edgeClear, 1.0f, 0.55f);
            push(here, size * flicker, e.core, e.edge, 0.45f, 1);
            push(here, size * 0.4f * flicker, hot, hotEdge, 0.5f, 1);
            continue;
        }
        // Burst: from the last time it turned shown. A white-hot core that blooms
        // and drops fast, a halo of its edge colour that spreads and fades, fast
        // sparks out, then a few slow embers that rise, fall and cool.
        const double age = t - ShownSince(_keys, o.id, t);
        if (age < 0 || age > kEmberLife) continue;
        const float flash = BurstFlash(age);
        const float bloom = static_cast<float>(1 - std::exp(-age / 0.05));
        float white[4] = {1, 1, 1, 1};
        for (int k = 0; k < 3; ++k) white[k] = e.core[k] + (1 - e.core[k]) * 0.85f;
        push(here, size * (0.6f + 1.6f * bloom), e.core, e.edge, 0.35f, flash);
        push(here, size * (0.3f + 0.8f * bloom), white, hotEdge, 0.55f, flash);
        if (age < kSparkLife) {
            const float u = static_cast<float>(age / kSparkLife);
            push(here, size * (1.2f + 2.4f * u), edgeSolid, edgeClear, 1.0f, 0.45f * (1 - u) * (1 - u));
            constexpr int kSparks = 14;
            const float reach = 1 - (1 - u) * (1 - u);
            for (int k = 0; k < kSparks; ++k) {
                const double z = Rand01(e.seed, 100 + k * 2) * 2 - 1, a = Rand01(e.seed, 101 + k * 2) * 6.283185307179586;
                const double r = std::sqrt(std::max(0.0, 1 - z * z));
                const double d = size * 2.6 * reach * (0.6 + 0.8 * Rand01(e.seed, 300 + k));
                const double p[3] = {here[0] + r * std::cos(a) * d, here[1] + z * d - 0.6 * age * age, here[2] + r * std::sin(a) * d};
                push(p, size * 0.2f * (1 - 0.6f * u), hot, edgeSolid, 0.4f, std::pow(1 - u, 1.5f));
            }
        }
        // The embers: slow, each its own life; up and out, then down under gravity, cooling.
        constexpr int kEmbers = 7;
        for (int k = 0; k < kEmbers; ++k) {
            const double life = kEmberLife * (0.55 + 0.45 * Rand01(e.seed, 500 + k));
            if (age > life) continue;
            const float u = static_cast<float>(age / life);
            const double a = Rand01(e.seed, 510 + k) * 6.283185307179586;
            const double out = 0.5 + 0.7 * Rand01(e.seed, 520 + k), up = 0.9 + 0.9 * Rand01(e.seed, 530 + k);
            const double drag = 1 - std::exp(-age * 3);   // slowed by the air: they hang
            const double p[3] = {here[0] + std::cos(a) * out * drag / 1.5, here[1] + up * drag / 2 - 0.55 * age * age, here[2] + std::sin(a) * out * drag / 1.5};
            // White-hot most of its life, cooling to the edge colour at the end.
            const float cool = u * u;
            float c[4];
            for (int ch = 0; ch < 4; ++ch) c[ch] = hot[ch] + (edgeSolid[ch] - hot[ch]) * cool;
            c[3] = 1;
            const float twinkle = 0.8f + 0.2f * static_cast<float>(std::sin(t * 41 + k * 7));
            const float alpha = (1 - u * u * u) * twinkle;
            push(p, size * 0.6f, edgeSolid, edgeClear, 1.0f, 0.3f * alpha);   // its glow
            push(p, size * 0.2f, c, edgeClear, 0.6f, alpha);
        }
    }
}

uint32_t Scene::AddLight(const std::string& name, const LightObject& light) {
    if (!FiniteLight(light)) return 0;
    Object o;
    o.id = _nextObject++;
    o.name = UniqueName(_objects, name, "Light");
    o.kind = ObjectKind::Light;
    o.light = light;
    _objects.push_back(o);
    IndexObjects();
    ApplyKeys();
    Changed(false);
    return o.id;
}

bool Scene::SetLight(uint32_t object, const LightObject& light) {
    auto it = _impl->byId.find(object);
    if (it == _impl->byId.end() || _objects[it->second].kind != ObjectKind::Light || !FiniteLight(light)) return false;
    _objects[it->second].light = light;
    Changed(false);
    return true;
}

void Scene::Lights(MeshSceneLight& out) const {
    out.lightCount = 0;
    ResolveWorld();
    const double t = _time;
    std::vector<MeshPointLight> all;
    const auto add = [&](const Affine& m, const float color[3], float strength, float reach, const LightObject* spot) {
        if (!(strength > 0) || !(reach > 0)) return;
        MeshPointLight p;
        const double scale = std::sqrt(m[0] * m[0] + m[1] * m[1] + m[2] * m[2]);
        for (int k = 0; k < 3; ++k) {
            p.position[k] = static_cast<float>(m[9 + k]);
            p.color[k] = color[k] * strength;
        }
        p.reach = static_cast<float>(reach * (scale > 0 ? scale : 1));
        if (spot) {
            // Down its own -z.
            const double z[3] = {-m[6], -m[7], -m[8]};
            const double len = std::sqrt(z[0] * z[0] + z[1] * z[1] + z[2] * z[2]);
            if (len > 0)
                for (int k = 0; k < 3; ++k) p.direction[k] = static_cast<float>(z[k] / len);
            const double outer = std::clamp(static_cast<double>(spot->cone), 0.5, 89.5) * 3.14159265358979323846 / 180;
            const double inner = outer * (1 - std::clamp(static_cast<double>(spot->softness), 0.0, 1.0));
            p.cosOuter = static_cast<float>(std::cos(outer));
            p.cosInner = static_cast<float>(std::max(std::cos(inner), std::cos(outer) + 1e-4));
        }
        all.push_back(p);
    };
    for (size_t i = 0; i < _objects.size(); ++i) {
        const Object& o = _objects[i];
        if (!_impl->shown[i]) continue;
        const Affine& m = _impl->world[i];
        if (o.kind == ObjectKind::Light) {
            const LightObject& l = o.light;
            const float seed = static_cast<float>(l.seed % 97u);
            const float waver = static_cast<float>(0.6 * std::sin(t * 17 + seed) + 0.4 * std::sin(t * 29 + 2 * seed));
            const float strength = l.strength * (1 + std::clamp(l.flicker, 0.0f, 1.0f) * 0.35f * waver);
            add(m, l.color, strength, l.reach, l.kind == LightKind::Spot ? &l : nullptr);
            continue;
        }
        // A fired effect gives no light before its fire time; a wired one
        // none after its once through.
        if (o.kind == ObjectKind::Effect && o.effect.fire >= 0 &&
            (t < o.effect.fire || (o.effect.kind == EffectKind::Wired && o.effect.model && t > o.effect.fire + o.effect.model->length)))
            continue;
        if (o.kind == ObjectKind::Effect && o.effect.kind == EffectKind::Wired) {
            // The Effect node's light, wavering by its flicker as a light
            // object's does.
            if (!o.effect.model || !o.effect.model->light.shown) continue;
            const effect::EffectLight& l = o.effect.model->light;
            const float seed = static_cast<float>(o.effect.model->seed % 97u);
            const float waver = static_cast<float>(0.6 * std::sin(t * 17 + seed) + 0.4 * std::sin(t * 29 + 2 * seed));
            add(m, l.colour, l.strength * (1 + std::clamp(l.flicker, 0.0f, 1.0f) * 0.35f * waver), l.reach, nullptr);
            continue;
        }
        if (o.kind != ObjectKind::Effect || !(o.effect.light > 0)) continue;
        const Effect& e = o.effect;
        const float seed = static_cast<float>(e.seed % 97u);
        float strength = e.light * static_cast<float>(1 + 0.07 * std::sin(t * 37 + seed) + 0.05 * std::sin(t * 23 + 2 * seed));
        if (e.kind == EffectKind::Burst) {
            // Its flash, as its core's (Sprites): a bloom, then a fast drop.
            const float flash = BurstFlash(t - ShownSince(_keys, o.id, t));
            if (!(flash > 0.002f)) continue;
            strength = e.light * 2.5f * flash;
        }
        float color[3];
        for (int k = 0; k < 3; ++k) color[k] = 0.5f * (e.core[k] + e.edge[k]);
        add(m, color, strength, e.lightReach, nullptr);
    }
    // The strongest first; the renderer takes kMeshMaxLights.
    const auto power = [](const MeshPointLight& p) { return (p.color[0] + p.color[1] + p.color[2]) * p.reach; };
    std::stable_sort(all.begin(), all.end(), [&](const MeshPointLight& a, const MeshPointLight& b) { return power(a) > power(b); });
    out.lightCount = static_cast<int>(std::min<size_t>(all.size(), kMeshMaxLights));
    for (int i = 0; i < out.lightCount; ++i) out.lights[i] = all[i];
}

} // namespace magerie::scene
