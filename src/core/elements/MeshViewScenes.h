#pragma once

// The scenes a MeshViewElement in scene mode draws (MeshViewElementScene.cpp),
// by id: a service App hands it (app/AppSceneService.cpp, over
// scene::SceneRegistry). elements never includes scene, which reaches the
// renderer for its GPU view: the one edge would pull scene into the
// elements/renderer include cycle (scripts/check-native-layers.mjs).

#include "MeshView.h"

#include <cstdint>
#include <functional>
#include <string>
#include <vector>

namespace magerie {

class IRenderer;

struct MeshViewSceneHit {
    bool any = false;
    uint32_t object = 0;
    int32_t placement = -1;
};

struct MeshViewSceneStats {
    uint32_t cells = 0;
    uint32_t visibleCells = 0;
    uint32_t instances = 0;
    uint32_t visibleInstances = 0;
    uint32_t draws = 0;
    uint64_t triangles = 0;
};

class MeshViewScenes {
public:
    virtual ~MeshViewScenes() = default;
    virtual bool Has(const std::string& id) const = 0;
    // Any change, and a change to what is drawn at all (sources, pictures).
    virtual uint64_t Revision(const std::string& id) const = 0;
    virtual uint64_t ContentRevision(const std::string& id) const = 0;
    // The scene's time in seconds: a new time is drawn anew (poses, effects,
    // flicker) without being a change to the scene.
    virtual double Time(const std::string& id) const = 0;
    // The scene's light at its time (the sun, the sky, its lights and its
    // effects' lights) and its glow sprites, as magerie.scene.render draws them.
    virtual void Light(const std::string& id, MeshSceneLight& light, std::vector<MeshSprite>& sprites, std::vector<MeshSpritePicture>& pictures) const = 0;
    virtual bool Bounds(const std::string& id, double lo[3], double hi[3]) const = 0;
    virtual bool ObjectBounds(const std::string& id, uint32_t object, double lo[3], double hi[3]) const = 0;
    // An object's world origin at the scene's time (Move's pivot); false
    // for an unknown object.
    virtual bool ObjectOrigin(const std::string& id, uint32_t object, double world[3]) const = 0;
    // The place under its parent (or joint) that a move of `by` in the
    // world gives the object: what the `set` op's position takes.
    virtual bool MovedPlace(const std::string& id, uint32_t object, const double by[3], double place[3]) const = 0;
    // The nearest shown object on the ray.
    virtual MeshViewSceneHit Pick(const std::string& id, const double origin[3], const double dir[3]) const = 0;
    // The scene's draws through viewProjection, culled, pictures by `albedo`;
    // null when the renderer has no scene pass.
    virtual const std::vector<MeshSurfaceDraw>* Draws(const std::string& id, IRenderer& renderer, const float viewProjection[16],
                                                      const std::function<void*(const std::string&)>& albedo, MeshViewSceneStats& stats) = 0;
};

} // namespace magerie
