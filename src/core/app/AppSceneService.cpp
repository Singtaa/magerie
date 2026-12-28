#include "app/AppSceneService.h"

#include "scene/Scene.h"
#include "scene/SceneView.h"

#include <cmath>

namespace magerie {

namespace {

class SceneService final : public MeshViewScenes {
public:
    explicit SceneService(scene::SceneRegistry& registry) : _registry(registry) {}

    bool Has(const std::string& id) const override { return Get(id) != nullptr; }
    uint64_t Revision(const std::string& id) const override {
        const scene::Scene* s = Get(id);
        return s ? s->Revision() : 0;
    }
    uint64_t ContentRevision(const std::string& id) const override {
        const scene::Scene* s = Get(id);
        return s ? s->ContentRevision() : 0;
    }
    double Time(const std::string& id) const override {
        const scene::Scene* s = Get(id);
        return s ? s->Time() : 0;
    }
    void Light(const std::string& id, MeshSceneLight& light, std::vector<MeshSprite>& sprites, std::vector<MeshSpritePicture>& pictures) const override {
        light = MeshSceneLight{};
        sprites.clear();
        pictures.clear();
        const scene::Scene* s = Get(id);
        if (!s) return;
        s->Light().Fill(light);
        MeshSceneLight lights;
        s->Lights(lights);
        light.lightCount = lights.lightCount;
        std::copy(lights.lights, lights.lights + kMeshMaxLights, light.lights);
        s->Sprites(sprites, &pictures);
    }
    bool Bounds(const std::string& id, double lo[3], double hi[3]) const override {
        const scene::Scene* s = Get(id);
        return s && s->Bounds(lo, hi);
    }
    bool ObjectBounds(const std::string& id, uint32_t object, double lo[3], double hi[3]) const override {
        const scene::Scene* s = Get(id);
        return s && s->ObjectBounds(object, lo, hi);
    }
    bool ObjectOrigin(const std::string& id, uint32_t object, double world[3]) const override {
        const scene::Scene* s = Get(id);
        double w[12];
        if (!s || !s->World(object, w)) return false;
        for (int k = 0; k < 3; ++k) world[k] = w[9 + k];
        return true;
    }
    // The world's linear part is the parent's times the object's own turn
    // and size (W = P R S), so a world move `by` is R S W^-1 by under the
    // parent.
    bool MovedPlace(const std::string& id, uint32_t object, const double by[3], double place[3]) const override {
        const scene::Scene* s = Get(id);
        const scene::Object* o = s ? s->Find(object) : nullptr;
        double w[12];
        if (!o || !s->World(object, w)) return false;
        const double a = w[0], b = w[3], c = w[6], d = w[1], e = w[4], f = w[7], g = w[2], h = w[5], i = w[8];
        const double det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
        if (!std::isfinite(det) || std::fabs(det) < 1e-12) return false;
        const double x[3] = {((e * i - f * h) * by[0] - (b * i - c * h) * by[1] + (b * f - c * e) * by[2]) / det,
                             (-(d * i - f * g) * by[0] + (a * i - c * g) * by[1] - (a * f - c * d) * by[2]) / det,
                             ((d * h - e * g) * by[0] - (a * h - b * g) * by[1] + (a * e - b * d) * by[2]) / det};
        const double v[3] = {x[0] * o->trs.s[0], x[1] * o->trs.s[1], x[2] * o->trs.s[2]};
        const double qx = o->trs.q[0], qy = o->trs.q[1], qz = o->trs.q[2], qw = o->trs.q[3];
        // v turned by q: v + 2 q.xyz x (q.xyz x v + w v).
        const double tx = qy * v[2] - qz * v[1] + qw * v[0], ty = qz * v[0] - qx * v[2] + qw * v[1], tz = qx * v[1] - qy * v[0] + qw * v[2];
        const double r[3] = {v[0] + 2 * (qy * tz - qz * ty), v[1] + 2 * (qz * tx - qx * tz), v[2] + 2 * (qx * ty - qy * tx)};
        for (int k = 0; k < 3; ++k) place[k] = o->trs.t[k] + r[k];
        return true;
    }
    MeshViewSceneHit Pick(const std::string& id, const double origin[3], const double dir[3]) const override {
        MeshViewSceneHit out;
        const scene::Scene* s = Get(id);
        if (!s) return out;
        const scene::Hit hit = s->Pick(origin, dir);
        out.any = hit.object != scene::kNoObject;
        out.object = hit.object;
        out.placement = hit.placement;
        return out;
    }
    const std::vector<MeshSurfaceDraw>* Draws(const std::string& id, IRenderer& renderer, const float viewProjection[16],
                                              const std::function<void*(const std::string&)>& albedo, MeshViewSceneStats& stats) override {
        scene::Scene* s = Get(id);
        scene::SceneView* view = s ? s->View(renderer) : nullptr;
        if (!view) return nullptr;
        scene::ViewStats v;
        const std::vector<MeshSurfaceDraw>& draws = view->Draws(viewProjection, true, albedo, v);
        stats.cells = v.cells;
        stats.visibleCells = v.visibleCells;
        stats.instances = v.instances;
        stats.visibleInstances = v.visibleInstances;
        stats.draws = v.draws;
        stats.triangles = v.triangles;
        return &draws;
    }

private:
    scene::Scene* Get(const std::string& id) const { return id.empty() ? nullptr : _registry.Get(id); }
    scene::SceneRegistry& _registry;
};

} // namespace

std::unique_ptr<MeshViewScenes> MakeSceneService(scene::SceneRegistry& registry) {
    return std::make_unique<SceneService>(registry);
}

} // namespace magerie
