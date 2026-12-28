// The 3D views' hand-paint helpers (docs/design/3d-hand-paint-workflow.md):
// the live albedo drawn while a stroke runs, the Alt-click colour pick, and
// paint mode with the surface under the pen (docs/design/3d-paint-on-model.md).

#include "elements/MeshViewElement.h"
#include "mesh/MeshEngine.h"
#include "mesh/MeshPick.h"
#include "mesh/MeshRegistry.h"
#include "renderer/IRenderer.h"
#include "renderer/TextureRegistry.h"

#include <algorithm>
#include <cmath>
#include <cstdio>

namespace magerie {

namespace {

std::string Num(double v) {
    char buf[32];
    std::snprintf(buf, sizeof buf, "%.9g", std::isfinite(v) ? v : 0.0);
    return buf;
}

} // namespace

// The live albedo (item 1 of docs/design/3d-hand-paint-workflow.md).

bool MeshViewElement::LiveCanvas(uint64_t& revision, std::string* texture) const {
    return !_liveCanvas.empty() && s_liveCanvas && s_liveCanvas(_liveCanvas, revision, texture);
}

void MeshViewElement::SetLiveCanvas(const std::string& canvasId) {
    if (!SetPainted(_liveCanvas, canvasId)) return;
    _overlayDirty = true;
    SettleLive();
}

void MeshViewElement::SettleLive() {
    uint64_t revision = 0;
    _liveBase = _liveDrawn = LiveCanvas(revision) ? revision : 0;
}

void MeshViewElement::CheckLive() {
    uint64_t revision = 0;
    if (!LiveCanvas(revision)) return;
    if (revision == _liveDrawn) return;
    _liveDrawn = revision;
    _overlayDirty = true;
}

std::string MeshViewElement::AlbedoNow() const {
    uint64_t revision = 0;
    std::string texture;
    if (LiveCanvas(revision, &texture) && revision != _liveBase) return texture;
    return _albedo;
}

// Alt-click (a press that never became an orbit): the albedo's texel under
// the pointer, straight, as {"type":"pickColor","color":"#rrggbb"} with the
// picture place it read (u right, v up). Nothing over empty space, a mesh
// with no UVs, no albedo, or a texel with no paint (the surface shows there).
// One texel is copied out and read: no whole-picture readback.
void MeshViewElement::PickColour(double lx, double ly) {
    const mesh::MeshData* body = PaintBody();
    if (!body || !_renderer || !s_textures) return;
    const mesh::MeshData& m = *body;
    if (!m.HasUVs()) return;
    const std::string albedoId = AlbedoNow();
    void* texture = albedoId.empty() ? nullptr : s_textures->GetTexture(albedoId);
    if (!texture) return;
    double uv[2] = {0, 0};
    if (mesh::PickSurface(m, View(), lx, ly, uv) == mesh::kNone) return;
    const Size size = _renderer->GetTextureSize(texture);
    const int tw = static_cast<int>(size.width), th = static_cast<int>(size.height);
    if (tw < 1 || th < 1) return;
    // Repeating past 0..1, as the sampler does; v runs up, the rows down.
    const double u = uv[0] - std::floor(uv[0]), v = uv[1] - std::floor(uv[1]);
    const int px = std::clamp(static_cast<int>(std::floor(u * tw)), 0, tw - 1);
    const int py = std::clamp(static_cast<int>(std::floor((1.0 - v) * th)), 0, th - 1);
    int ow = 0, oh = 0;
    void* texel = _renderer->CropExtendTexture(texture, 1, 1, -px, -py, ow, oh);
    if (!texel) return;
    uint8_t rgba[4] = {0, 0, 0, 0};
    const bool read = _renderer->ReadTextureData(texel, 1, 1, rgba);
    _renderer->ReleaseTexture(texel);
    if (!read || rgba[3] == 0) return;
    // Stored premultiplied; a paint colour is straight.
    auto straight = [&](uint8_t c) { return static_cast<int>(std::lround(std::min(255.0, c * 255.0 / rgba[3]))); };
    char hex[8];
    std::snprintf(hex, sizeof hex, "#%02x%02x%02x", straight(rgba[0]), straight(rgba[1]), straight(rgba[2]));
    Emit(std::string("{\"type\":\"pickColor\",\"color\":\"") + hex + "\",\"u\":" + Num(u) + ",\"v\":" + Num(v) + "}");
}

// Paint on the model.

void MeshViewElement::SetPaintMode(bool on) {
    if (!SetPainted(_paintMode, on)) return;
    if (on) UpdateHover(-1e9, -1e9);  // nothing hovers under a brush
    _overlayDirty = true;
}

const mesh::MeshData* MeshViewElement::PaintBody() const {
    if (_played) return _played.get();
    if (_bent) return _bent.get();
    const mesh::MeshEngine* e = Engine();
    return e ? &e->Data() : nullptr;
}

uint64_t MeshViewElement::PaintPose() const {
    return (_played || _bent) ? _poseRevision : 0;
}

std::string MeshViewElement::PaintSnapshot() const {
    if (!s_registry) return {};
    if (_played || _bent) return s_registry->Adopt(std::make_shared<const mesh::MeshData>(*PaintBody()));
    return s_registry->Snapshot(_meshId);
}

bool MeshViewElement::SurfaceAt(double lx, double ly, SurfaceHit& hit) const {
    const mesh::MeshData* body = PaintBody();
    if (!body) return false;
    const mesh::MeshData& m = *body;
    double uv[2] = {0, 0};
    const mesh::PickView view = View();
    const int32_t face = mesh::PickSurface(m, view, lx, ly, uv);
    if (face == mesh::kNone) return false;
    hit.face = face;
    hit.part = m.Faces()[static_cast<size_t>(face)].material;
    hit.u = uv[0];
    hit.v = uv[1];
    hit.mapped = m.HasUVs();
    hit.pixelsPerUV = hit.mapped ? mesh::SurfaceScale(m, view, face) : 0;
    return true;
}

} // namespace magerie
