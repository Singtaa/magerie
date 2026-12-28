// The Scene editor's half of MeshViewElement (docs/design/3d-scene-node.md
// 8.1 and 12, phase 1: look, never edit): with a scene id the viewport draws
// that scene's kept view (one instanced draw a source over the cells the
// camera sees, SceneView.h) under the same camera, view cube and fly as a
// mesh. A click picks the nearest shown object (Scene::Pick; Shift toggles,
// Cmd removes, Cmd + Shift adds), each selected object drawn as its box;
// F frames the selection, A the scene, Escape clears. JS hears
// { type: "sceneSelection", objects, placement } after a click.

#include "elements/MeshViewElement.h"
#include "mesh/anim/LivePose.h"

#include "mesh/MeshDraw.h"
#include "mesh/MeshNav.h"
#include "renderer/IRenderer.h"
#include "renderer/TextureRegistry.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <string>

namespace magerie {

MeshViewScenes* MeshViewElement::s_scenes = nullptr;

namespace {

std::string Num(double v) {
    char buf[32];
    std::snprintf(buf, sizeof buf, "%.9g", std::isfinite(v) ? v : 0.0);
    return buf;
}

void Mul4(const float a[16], const float b[16], float out[16]) {
    for (int c = 0; c < 4; ++c)
        for (int r = 0; r < 4; ++r) {
            float s = 0;
            for (int k = 0; k < 4; ++k) s += a[k * 4 + r] * b[c * 4 + k];
            out[c * 4 + r] = s;
        }
}

// The box's twelve edges in one ink.
void BoxLines(const double lo[3], const double hi[3], MeshInk ink, MeshDrawList& out) {
    const double* c[2] = {lo, hi};
    auto corner = [&](int i, float p[3]) {
        for (int k = 0; k < 3; ++k) p[k] = static_cast<float>(c[(i >> k) & 1][k]);
    };
    for (int i = 0; i < 8; ++i)
        for (int k = 0; k < 3; ++k) {
            if (i & (1 << k)) continue;
            float a[3], b[3];
            corner(i, a);
            corner(i | (1 << k), b);
            out.lines.insert(out.lines.end(), {a[0], a[1], a[2], b[0], b[1], b[2], static_cast<float>(ink), 1.0f});
        }
}

} // namespace

MeshViewScenes* MeshViewElement::SceneOf() const {
    return s_scenes && !_sceneId.empty() && s_scenes->Has(_sceneId) ? s_scenes : nullptr;
}

void MeshViewElement::SetSceneId(const std::string& id) {
    if (!SetPainted(_sceneId, id)) return;
    CancelDrag();
    _sceneSelected.clear();
    _scenePlacement = -1;
    _cameraSet = false;
    _sceneDrawnRevision = 0;
    _sceneGridRevision = ~0ull;
    _overlayDirty = true;
}

void MeshViewElement::SetSceneSelection(std::vector<uint32_t> objects) {
    if (!SetPainted(_sceneSelected, std::move(objects))) return;
    _scenePlacement = -1;
    Repaint();
}

void MeshViewElement::EmitSceneSelection() {
    std::string ids;
    for (uint32_t id : _sceneSelected) ids += (ids.empty() ? "" : ",") + std::to_string(id);
    Emit("{\"type\":\"sceneSelection\",\"objects\":[" + ids + "],\"placement\":" + std::to_string(_scenePlacement) + "}");
}

void MeshViewElement::SceneClick(double lx, double ly, uint32_t mods) {
    const MeshViewScenes* s = SceneOf();
    if (!s) return;
    const mesh::PickView v = View();
    double origin[3], dir[3];
    mesh::RayAt(_camera, v.Aspect(), v.width, v.height, lx, ly, origin, dir);
    const MeshViewSceneHit hit = s->Pick(_sceneId, origin, dir);
    const bool shift = (mods & Modifier::Shift) != 0, cmd = Modifier::IsCommandKey(mods);
    auto at = std::find(_sceneSelected.begin(), _sceneSelected.end(), hit.object);
    const bool hitSome = hit.any;
    if (cmd && shift) {
        if (hitSome && at == _sceneSelected.end()) _sceneSelected.push_back(hit.object);
    } else if (cmd) {
        if (at != _sceneSelected.end()) _sceneSelected.erase(at);
    } else if (shift) {
        if (at != _sceneSelected.end()) _sceneSelected.erase(at);
        else if (hitSome) _sceneSelected.push_back(hit.object);
    } else {
        _sceneSelected.clear();
        if (hitSome) _sceneSelected.push_back(hit.object);
    }
    _scenePlacement = hitSome ? hit.placement : -1;
    EmitSceneSelection();
    Repaint();
}

bool MeshViewElement::ScenePivot(double out[3]) const {
    const MeshViewScenes* s = SceneOf();
    if (!s || _sceneSelected.empty()) return false;
    double sum[3] = {0, 0, 0};
    int n = 0;
    for (uint32_t id : _sceneSelected) {
        double o[3];
        if (!s->ObjectOrigin(_sceneId, id, o)) continue;
        for (int k = 0; k < 3; ++k) sum[k] += o[k];
        ++n;
    }
    if (n == 0) return false;
    for (int k = 0; k < 3; ++k) out[k] = sum[k] / n;
    return true;
}

bool MeshViewElement::BeginSceneMove(mesh::GizmoHandle handle, double lx, double ly) {
    const MeshViewScenes* s = SceneOf();
    double pivot[3];
    if (!s || _tool != mesh::GizmoTool::Move || !ScenePivot(pivot)) return false;
    if (!mesh::BeginGizmoDrag(_gizmo, _tool, handle, View(), pivot, lx, ly, mesh::GizmoFrame())) return false;
    _sceneMoveObjects.clear();
    _sceneMoveStart.clear();
    const double zero[3] = {0, 0, 0};
    for (uint32_t id : _sceneSelected) {
        double place[3];
        if (!s->MovedPlace(_sceneId, id, zero, place)) continue;
        _sceneMoveObjects.push_back(id);
        _sceneMoveStart.insert(_sceneMoveStart.end(), place, place + 3);
    }
    if (_sceneMoveObjects.empty()) return false;
    for (int i = 0; i < 16; ++i) _matrix[i] = (i % 5 == 0) ? 1.0 : 0.0;
    _sceneMoving = true;
    _hotHandle = handle;
    _drag = Drag::Gizmo;
    Repaint();
    return true;
}

// Each object at its start place plus the drag's world move under its
// parent: MovedPlace from where it is now, less where it is now, is the
// move alone (a place is linear in it).
void MeshViewElement::EmitSceneMove(const char* phase) {
    const MeshViewScenes* s = SceneOf();
    std::string moves;
    if (s && std::string(phase) != "cancel") {
        const double by[3] = {_matrix[12], _matrix[13], _matrix[14]};
        const double zero[3] = {0, 0, 0};
        for (size_t i = 0; i < _sceneMoveObjects.size(); ++i) {
            double now[3], moved[3];
            if (!s->MovedPlace(_sceneId, _sceneMoveObjects[i], zero, now) || !s->MovedPlace(_sceneId, _sceneMoveObjects[i], by, moved)) continue;
            moves += std::string(moves.empty() ? "" : ",") + "{\"object\":" + std::to_string(_sceneMoveObjects[i]) + ",\"position\":[";
            for (int k = 0; k < 3; ++k) moves += (k ? "," : "") + Num(_sceneMoveStart[i * 3 + k] + moved[k] - now[k]);
            moves += "]}";
        }
    }
    Emit(std::string("{\"type\":\"sceneMove\",\"phase\":\"") + phase + "\",\"moves\":[" + moves + "]}");
}

void MeshViewElement::UpdateSceneMove() {
    if (!_sceneMoving) return;
    mesh::GizmoSnapContext snap;
    snap.snap = _snapX ? mesh::GizmoSnap::Grid : mesh::GizmoSnap::None;
    snap.gridStep = _gridStep;
    mesh::GizmoDragMatrix(_gizmo, View(), _pointerX, _pointerY, snap, _matrix);
    EmitSceneMove("live");
    Repaint();
}

void MeshViewElement::EndSceneMove(bool commit) {
    if (!_sceneMoving) return;
    bool moved = false;
    for (int k = 12; k < 15; ++k) moved = moved || std::fabs(_matrix[k]) > 1e-9;
    EmitSceneMove(commit && moved ? "commit" : "cancel");
    _sceneMoving = false;
    _sceneMoveObjects.clear();
    _sceneMoveStart.clear();
    _overlayDirty = true;
    Repaint();
}

void MeshViewElement::SceneFrame(bool all) {
    const MeshViewScenes* s = SceneOf();
    if (!s) return;
    double mn[3] = {1e300, 1e300, 1e300}, mx[3] = {-1e300, -1e300, -1e300};
    bool any = false;
    if (!all) {
        for (uint32_t id : _sceneSelected) {
            double lo[3], hi[3];
            if (!s->ObjectBounds(_sceneId, id, lo, hi)) continue;
            any = true;
            for (int k = 0; k < 3; ++k) {
                mn[k] = std::min(mn[k], lo[k]);
                mx[k] = std::max(mx[k], hi[k]);
            }
        }
    }
    if (!any && !s->Bounds(_sceneId, mn, mx)) return;
    mesh::FrameBounds(_camera, mn, mx, View().Aspect());
    _cameraSet = true;
    Repaint();
    EndCameraMove();
}

std::string MeshViewElement::SceneEscape() {
    if (_drag != Drag::None) {
        CancelDrag();
        return "cancelled";
    }
    if (_sceneSelected.empty()) return "none";
    _sceneSelected.clear();
    _scenePlacement = -1;
    EmitSceneSelection();
    Repaint();
    return "cleared";
}

std::string MeshViewElement::SceneStateJson() const {
    std::string ids;
    for (uint32_t id : _sceneSelected) ids += (ids.empty() ? "" : ",") + std::to_string(id);
    const SceneFrameStats& f = _sceneFrame;
    return "{\"id\":\"" + _sceneId + "\",\"selected\":[" + ids + "],\"placement\":" + std::to_string(_scenePlacement) +
           ",\"frames\":" + std::to_string(f.frames) + ",\"draws\":" + std::to_string(f.draws) + ",\"cells\":" + std::to_string(f.cells) +
           ",\"visibleCells\":" + std::to_string(f.visibleCells) + ",\"instances\":" + std::to_string(f.instances) +
           ",\"visibleInstances\":" + std::to_string(f.visibleInstances) + ",\"triangles\":" + std::to_string(f.triangles) +
           ",\"cpuMs\":" + Num(f.cpuMs) + "}";
}

void MeshViewElement::PrepareScene(IRenderer& renderer) {
    FlyTick();
    MeshViewScenes* s = SceneOf();
    if (!s) return;
    const Rect& r = GetLayoutRect();
    const Mat3 world = GetWorldTransform();
    const float scale = std::max(1e-3f, std::sqrt(world.m[0] * world.m[0] + world.m[1] * world.m[1]));
    const float dpr = renderer.GetDevicePixelRatio();
    const int w = std::clamp(static_cast<int>(std::lround(r.width * scale * dpr)), 1, 8192);
    const int h = std::clamp(static_cast<int>(std::lround(r.height * scale * dpr)), 1, 8192);
    const uint64_t revision = s->Revision(_sceneId);
    const double time = s->Time(_sceneId);
    const uint64_t live = mesh::anim::LivePoseEpoch();
    if (!_overlayDirty && revision == _sceneDrawnRevision && time == _sceneDrawnTime && live == _sceneDrawnLive && w == _texW && h == _texH && _texture) return;

    const auto t0 = std::chrono::steady_clock::now();
    double lo[3], hi[3];
    const bool any = s->Bounds(_sceneId, lo, hi);
    const double aspect = static_cast<double>(r.width) / std::max(1.0f, r.height);
    if (!_cameraSet) {
        _camera = mesh::FrameBounds(any ? lo : nullptr, any ? hi : nullptr, aspect);
        _cameraSet = true;
    }
    if (const uint64_t content = s->ContentRevision(_sceneId); content != _sceneGridRevision) {
        _sceneGridRevision = content;
        _gridStep = any ? mesh::GridStepForBox(lo, hi) : 1.0;
    }

    // The grid and the selection's boxes: the overlay over the scene's draws.
    MeshDrawList list;
    mesh::EditorOverlay o;
    const mesh::CameraBasis basis = mesh::BasisOf(_camera);
    for (int k = 0; k < 3; ++k) {
        o.eye[k] = basis.eye[k];
        o.forward[k] = basis.forward[k];
    }
    o.ortho = _camera.ortho;
    o.gridStep = _gridStep;
    if (_grid && !_bare) mesh::AppendGroundGrid(o, list);
    for (uint32_t id : _sceneSelected) {
        double blo[3], bhi[3];
        if (s->ObjectBounds(_sceneId, id, blo, bhi)) BoxLines(blo, bhi, kInkSilhouette, list);
    }

    MeshViewSpec spec;
    spec.width = w;
    spec.height = h;
    spec.supersample = dpr >= 2.0f ? 1 : 2;
    spec.drawLines = true;
    spec.lineWidth = 1.25f * dpr;
    for (int i = 2; i < kMeshInkCount; ++i) spec.inkWidths[i] *= dpr;
    spec.ortho = _camera.ortho;
    // The scene's own light, lights and effects: what scene.render shows.
    s->Light(_sceneId, spec.light, _sceneSprites, _scenePictures);
    spec.sprites = _sceneSprites.empty() ? nullptr : _sceneSprites.data();
    spec.spriteCount = static_cast<uint32_t>(_sceneSprites.size());
    TextureRegistry* textures = s_textures;
    // The sprites' pictures: textures by id, as the surfaces' albedos.
    for (size_t k = 0; k < _scenePictures.size() && k < static_cast<size_t>(kMeshMaxSpriteTextures); ++k) {
        spec.spriteTextures[k] = _scenePictures[k].texture.empty() || !textures ? nullptr : textures->GetTexture(_scenePictures[k].texture);
        spec.spriteSheets[k] = _scenePictures[k].sheet;
    }
    double reach = mesh::BoundsRadius(any ? lo : nullptr, any ? hi : nullptr) + _gridStep * o.gridLines;
    if (any) {
        const double cx = 0.5 * (lo[0] + hi[0]) - _camera.target[0], cy = 0.5 * (lo[1] + hi[1]) - _camera.target[1],
                     cz = 0.5 * (lo[2] + hi[2]) - _camera.target[2];
        reach += std::sqrt(cx * cx + cy * cy + cz * cz);
    }
    mesh::CameraMatrices(_camera, aspect, reach, spec.view, spec.projection);
    float viewProjection[16];
    Mul4(spec.projection, spec.view, viewProjection);

    MeshViewSceneStats stats;
    void* tex = nullptr;
    const auto* draws = s->Draws(_sceneId, renderer, viewProjection,
                                 [&](const std::string& id) -> void* { return id.empty() || !textures ? nullptr : textures->GetTexture(id); }, stats);
    if (draws) tex = renderer.RenderMeshViewDraws(list, draws->data(), draws->size(), spec, _texture);
    if (tex && tex != _texture) {
        if (_texture) renderer.ReleaseTexture(_texture);
        _texture = tex;
    }
    _texW = w;
    _texH = h;
    _sceneDrawnRevision = revision;
    _sceneDrawnTime = time;
    _sceneDrawnLive = live;
    _overlayDirty = false;
    double pivot[3];
    if (!_bare && _tool == mesh::GizmoTool::Move && (_sceneMoving ? (std::copy(_gizmo.pivot, _gizmo.pivot + 3, pivot), true) : ScenePivot(pivot))) {
        mesh::DrawGizmo(_tool, View(), pivot, _hotHandle, _gizmoShapes, mesh::GizmoFrame());
    } else {
        _gizmoShapes = mesh::GizmoShapes{};
    }
    SceneFrameStats& f = _sceneFrame;
    f.frames++;
    f.draws = stats.draws;
    f.cells = stats.cells;
    f.visibleCells = stats.visibleCells;
    f.instances = stats.instances;
    f.visibleInstances = stats.visibleInstances;
    f.triangles = stats.triangles;
    f.cpuMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
    MarkRenderDirty();
}

} // namespace magerie
