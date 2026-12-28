// The UV Editor half of MeshViewElement (Set A 5, docs/design/3d-character-workflow.md):
// the layout flat over its picture, islands picked, moved, scaled and turned.
// The 3D half is MeshViewElement.cpp; the two share the mesh and its face
// selection, so an island picked here is lit there.

#include "elements/MeshViewElement.h"
#include "mesh/MeshEngine.h"
#include "mesh/MeshPack.h"
#include "mesh/MeshUVView.h"
#include "mesh/MeshUnwrap.h"
#include "renderer/IRenderer.h"
#include "renderer/TextureRegistry.h"

#include <algorithm>
#include <cmath>
#include <cstdio>

namespace magerie {

namespace {

constexpr double kUVDragThreshold = 3.0;   // px before a press is a drag
constexpr double kUVCornerSlop = 6.0;      // px round a corner's square: scale
constexpr double kUVTurnReach = 22.0;      // px past a corner: turn
constexpr double kUVTurnStep = 3.14159265358979323846 / 12.0;  // Shift: 15 degrees
constexpr double kUVMinReach = 0.002, kUVMaxReach = 50.0;

std::string Num(double v) {
    char buf[32];
    std::snprintf(buf, sizeof buf, "%.6g", std::isfinite(v) ? v : 0.0);
    return buf;
}

// The corners of [u0, v0, u1, v1], in the order u0v0, u1v0, u1v1, u0v1.
void BoxCorner(const double box[4], int k, double& u, double& v) {
    u = (k == 1 || k == 2) ? box[2] : box[0];
    v = (k >= 2) ? box[3] : box[1];
}

} // namespace

void MeshViewElement::SetUVView(bool uv) {
    if (!SetPainted(_uvView, uv)) return;
    CancelDrag();
    UVCancel();
    if (uv) {
        _uvCentre[0] = _uvCentre[1] = 0.5;
        _uvReach = 0.55;
    }
    _overlayDirty = true;
}

void MeshViewElement::SetUVSlots(mesh::SlotMask slots) {
    if (!SetPainted(_uvSlots, slots)) return;
    UVCancel();
    _overlayDirty = true;
}

bool MeshViewElement::UVHeld(const mesh::MeshData& m, size_t face) const {
    const uint32_t flags = m.Faces()[face].flags;
    return (flags & mesh::kSelected) && !(flags & mesh::kHidden) && m.InSlots(static_cast<int32_t>(face), _uvSlots);
}

std::string MeshViewElement::UVShownOp(const std::string& name, const std::string& op) const {
    const mesh::MeshEngine* e = Engine();
    if (!e || op.empty() || _uvSlots == mesh::kAllSlots) return op;
    const char* key = name == "unstack" ? "unstack" : "faces";
    if (name != "unwrap" && name != "pack" && name != "uvFlip" && name != "unstack") return op;
    const mesh::MeshData& m = e->Data();
    std::string held, shown;
    for (size_t f = 0; f < m.Faces().size(); ++f) {
        if ((m.Faces()[f].flags & mesh::kHidden) || !m.InSlots(static_cast<int32_t>(f), _uvSlots)) continue;
        const std::string id = std::to_string(m.Faces()[f].id);
        shown += (shown.empty() ? "" : ",") + id;
        if (UVHeld(m, f)) held += (held.empty() ? "" : ",") + id;
    }
    // Pack takes every island shown, Unwrap too with none held.
    const std::string& faces = name == "pack" || (name == "unwrap" && held.empty()) ? shown : held;
    if (faces.empty()) return {};
    return std::string("{\"op\":\"") + (name == "unstack" ? "pack" : name) + "\",\"" + key + "\":[" + faces + "]}";
}

MeshViewElement::StrokeHit MeshViewElement::FacesUnder(const std::vector<double>& points, bool loop) const {
    StrokeHit hit;
    hit.body = PaintBody();
    hit.flat = _uvView;
    if (!hit.body || points.size() < 2) return hit;
    std::vector<double> at;
    at.reserve(points.size());
    for (size_t i = 0; i + 1 < points.size(); i += 2) {
        double x, y;
        Local(static_cast<float>(points[i]), static_cast<float>(points[i + 1]), x, y);
        if (_uvView) ToUV(x, y, x, y);
        at.push_back(x);
        at.push_back(y);
        for (size_t k = 0; k < 2; ++k) {
            const double v = k == 0 ? x : y;
            hit.uv[k] = i == 0 ? v : std::min(hit.uv[k], v);
            hit.uv[k + 2] = i == 0 ? v : std::max(hit.uv[k + 2], v);
        }
    }
    hit.faces = _uvView ? mesh::StrokeUVFaces(*hit.body, at, loop, 1.0 / UVScale(), _uvSlots)
                        : mesh::StrokeFaces(*hit.body, View(), at, loop);
    return hit;
}

double MeshViewElement::UVScale() const {
    const Rect& r = GetLayoutRect();
    return std::max(1.0f, std::min(r.width, r.height)) / (2.0 * _uvReach);
}

void MeshViewElement::ToUV(double lx, double ly, double& u, double& v) const {
    const Rect& r = GetLayoutRect();
    const double s = UVScale();
    u = _uvCentre[0] + (lx - r.width * 0.5) / s;
    v = _uvCentre[1] - (ly - r.height * 0.5) / s;
}

void MeshViewElement::FromUV(double u, double v, double& lx, double& ly) const {
    const Rect& r = GetLayoutRect();
    const double s = UVScale();
    lx = r.width * 0.5 + (u - _uvCentre[0]) * s;
    ly = r.height * 0.5 - (v - _uvCentre[1]) * s;
}

bool MeshViewElement::UVSelectionBox(double box[4]) const {
    const mesh::MeshEngine* e = Engine();
    if (!e || !e->Data().HasUVs()) return false;
    const mesh::MeshData& m = e->Data();
    box[0] = box[1] = 1e300;
    box[2] = box[3] = -1e300;
    bool any = false;
    for (size_t f = 0; f < m.Faces().size(); ++f) {
        if (!UVHeld(m, f)) continue;
        for (int32_t l : m.FaceLoops(static_cast<int32_t>(f))) {
            const float* uv = m.Loops()[static_cast<size_t>(l)].uv;
            if (!std::isfinite(uv[0]) || !std::isfinite(uv[1])) continue;
            box[0] = std::min(box[0], static_cast<double>(uv[0]));
            box[1] = std::min(box[1], static_cast<double>(uv[1]));
            box[2] = std::max(box[2], static_cast<double>(uv[0]));
            box[3] = std::max(box[3], static_cast<double>(uv[1]));
            any = true;
        }
    }
    return any;
}

MeshViewElement::UVHandle MeshViewElement::UVHandleAt(double lx, double ly, int* corner) const {
    double box[4];
    if (!UVSelectionBox(box)) return UVHandle::None;
    double best = 1e300;
    int nearest = 0;
    for (int k = 0; k < 4; ++k) {
        double u, v, x, y;
        BoxCorner(box, k, u, v);
        FromUV(u, v, x, y);
        const double d = std::hypot(lx - x, ly - y);
        if (d < best) best = d, nearest = k;
    }
    if (corner) *corner = nearest;
    double x0, y0, x1, y1;
    FromUV(box[0], box[3], x0, y0);
    FromUV(box[2], box[1], x1, y1);
    const bool inside = lx >= x0 && lx <= x1 && ly >= y0 && ly <= y1;
    if (best <= kUVCornerSlop) return UVHandle::Corner;
    if (inside) return UVHandle::Inside;
    if (best <= kUVTurnReach) return UVHandle::Turn;
    return UVHandle::None;
}

void MeshViewElement::UVCancel() {
    const bool had = _uvDrag != UVDrag::None;
    _uvDrag = UVDrag::None;
    _uvMoving = false;
    if (_uvDraft) {
        _uvDraft.reset();
        _uvDraftFaces.clear();
        if (mesh::MeshEngine* engine = Engine()) engine->SetDraft(nullptr);
    }
    const double id[6] = {1, 0, 0, 1, 0, 0};
    std::copy(id, id + 6, _uvMove);
    if (had) {
        if (s_captureHook) s_captureHook(this, false);
        Repaint();
    }
}

void MeshViewElement::UVPointerDown(PointerEvent& e, double lx, double ly) {
    if (_uvDrag != UVDrag::None) return;
    _downX = _lastX = lx;
    _downY = _lastY = ly;
    _downModifiers = e.modifiers;
    _downButtonRight = e.button == 2;
    if (e.button == 1 || (e.button == 0 && SpaceHeld())) {
        _uvDrag = UVDrag::Pan;
    } else if (e.button == 2) {
        _uvDrag = UVDrag::Press;
        _uvPressOn = UVHandle::None;
    } else if (e.button == 0) {
        _uvDrag = UVDrag::Press;
        _uvPressOn = UVHandleAt(lx, ly, &_uvCorner);
        UVSelectionBox(_uvBox);
    } else {
        return;
    }
    if (s_captureHook) s_captureHook(this, true);
    e.propagationStopped = true;
}

void MeshViewElement::UVPointerMove(double lx, double ly, uint32_t modifiers) {
    const double dx = lx - _lastX, dy = ly - _lastY;
    _pointerX = lx;
    _pointerY = ly;
    _lastX = lx;
    _lastY = ly;
    if (_uvDrag == UVDrag::Pan) {
        const double s = UVScale();
        _uvCentre[0] -= dx / s;
        _uvCentre[1] += dy / s;
        Repaint();
        return;
    }
    if (_uvDrag == UVDrag::Press) {
        if (std::hypot(lx - _downX, ly - _downY) < kUVDragThreshold) return;
        if (_downButtonRight) return;  // a right press only clicks
        if (_uvPressOn == UVHandle::Corner) {
            _uvDrag = UVDrag::Scale;
        } else if (_uvPressOn == UVHandle::Turn) {
            _uvDrag = UVDrag::Turn;
        } else {
            // A drag on an island not selected picks it first (the board's
            // V-move), then moves it; a drag on nothing does nothing.
            if (_uvPressOn != UVHandle::Inside) {
                double u, v;
                ToUV(_downX, _downY, u, v);
                const mesh::MeshEngine* engine = Engine();
                if (!engine || mesh::UVFaceAt(engine->Data(), u, v, _uvSlots) == mesh::kNone) {
                    _uvDrag = UVDrag::Pan;  // nothing under it: the drag pans
                    return;
                }
                UVPickIsland(_downX, _downY, 0);
                if (!UVSelectionBox(_uvBox)) return;
            }
            _uvDrag = UVDrag::Move;
        }
    }
    if (_uvDrag != UVDrag::Move && _uvDrag != UVDrag::Scale && _uvDrag != UVDrag::Turn) return;
    double u0, v0, u1, v1;
    ToUV(_downX, _downY, u0, v0);
    ToUV(lx, ly, u1, v1);
    double* m = _uvMove;
    if (_uvDrag == UVDrag::Move) {
        m[0] = 1, m[1] = 0, m[2] = 0, m[3] = 1, m[4] = u1 - u0, m[5] = v1 - v0;
    } else if (_uvDrag == UVDrag::Scale) {
        // From the opposite corner, one scale both ways (the island keeps its
        // shape, so its texels stay square).
        double pu, pv, cu, cv;
        BoxCorner(_uvBox, (_uvCorner + 2) % 4, pu, pv);
        BoxCorner(_uvBox, _uvCorner, cu, cv);
        const double from = std::hypot(cu - pu, cv - pv);
        const double s = from > 1e-12 ? std::max(1e-4, std::hypot(u1 - pu, v1 - pv) / from) : 1.0;
        m[0] = s, m[1] = 0, m[2] = 0, m[3] = s, m[4] = pu - s * pu, m[5] = pv - s * pv;
    } else {
        const double cu = 0.5 * (_uvBox[0] + _uvBox[2]), cv = 0.5 * (_uvBox[1] + _uvBox[3]);
        double a = std::atan2(v1 - cv, u1 - cu) - std::atan2(v0 - cv, u0 - cu);
        if (modifiers & Modifier::Shift) a = std::round(a / kUVTurnStep) * kUVTurnStep;
        const double c = std::cos(a), s = std::sin(a);
        m[0] = c, m[1] = s, m[2] = -s, m[3] = c, m[4] = cu - c * cu + s * cv, m[5] = cv - s * cu - c * cv;
    }
    _uvMoving = true;
    // The 3D view shows the picture following the drag: the moved UVs as the
    // engine's draft, redrawn by every view on this frame.
    if (mesh::MeshEngine* engine = Engine()) {
        const mesh::MeshData& base = engine->Data();
        if (!_uvDraft) {
            _uvDraft = std::make_shared<mesh::MeshData>(base);
            _uvDraftFaces.clear();
            for (size_t f = 0; f < base.Faces().size(); ++f) {
                if (UVHeld(base, f)) _uvDraftFaces.push_back(static_cast<int32_t>(f));
            }
        }
        mesh::TransformFaceUVs(base, *_uvDraft, _uvDraftFaces, m);
        engine->SetDraft(_uvDraft);
    }
    Repaint();
}

void MeshViewElement::UVPickIsland(double lx, double ly, uint32_t modifiers) {
    mesh::MeshEngine* engine = Engine();
    if (!engine) return;
    const mesh::MeshData& m = engine->Data();
    double u, v;
    ToUV(lx, ly, u, v);
    const int32_t face = m.HasUVs() ? mesh::UVFaceAt(m, u, v, _uvSlots) : mesh::kNone;
    const bool shift = (modifiers & Modifier::Shift) != 0, cmd = Modifier::IsCommandKey(modifiers);
    if (face == mesh::kNone && (shift || cmd)) return;  // a modified click on nothing changes nothing
    std::string ids = "[";
    bool selected = false;
    if (face != mesh::kNone) {
        int32_t count = 0;
        const std::vector<int32_t> island = mesh::UVIslands(m, nullptr, count);
        bool first = true;
        for (size_t f = 0; f < island.size(); ++f) {
            if (island[f] != island[static_cast<size_t>(face)] || (m.Faces()[f].flags & mesh::kHidden) ||
                !m.InSlots(static_cast<int32_t>(f), _uvSlots)) continue;
            ids += (first ? "" : ",") + std::to_string(m.Faces()[f].id);
            first = false;
        }
        selected = (m.Faces()[static_cast<size_t>(face)].flags & mesh::kSelected) != 0;
    }
    ids += "]";
    const char* mode = shift && cmd ? "add" : cmd ? "remove" : shift ? (selected ? "remove" : "add") : "set";
    RunOp(std::string("{\"op\":\"select\",\"mode\":\"") + mode + "\",\"faces\":" + ids + "}");
    engine->CommitSelection();
    size_t count = 0;
    for (const mesh::Face& f : engine->Data().Faces()) if (f.flags & mesh::kSelected) ++count;
    Emit("{\"type\":\"uvSelect\",\"count\":" + std::to_string(count) + "}");
}

void MeshViewElement::UVPointerUp(PointerEvent& e, double lx, double ly) {
    const UVDrag drag = _uvDrag;
    if (drag == UVDrag::None) return;
    _uvDrag = UVDrag::None;
    if (s_captureHook) s_captureHook(this, false);
    e.propagationStopped = true;
    if (drag == UVDrag::Press) {
        if (_downButtonRight) Emit("{\"type\":\"contextMenu\",\"x\":" + Num(e.x) + ",\"y\":" + Num(e.y) + "}");
        else UVPickIsland(lx, ly, _downModifiers);
        Repaint();
        return;
    }
    if (drag == UVDrag::Pan || !_uvMoving) {
        UVCancel();
        Repaint();
        return;
    }
    // One undo step: the selected faces through the drag's matrix.
    std::string ids = "[";
    if (const mesh::MeshEngine* engine = Engine()) {
        bool first = true;
        const mesh::MeshData& m = engine->Data();
        for (size_t f = 0; f < m.Faces().size(); ++f) {
            if (!UVHeld(m, f)) continue;
            ids += (first ? "" : ",") + std::to_string(m.Faces()[f].id);
            first = false;
        }
    }
    ids += "]";
    std::string op = "{\"op\":\"uvTransform\",\"faces\":" + ids + ",\"matrix\":[";
    for (int i = 0; i < 6; ++i) op += (i ? "," : "") + Num(_uvMove[i]);
    op += "]}";
    UVCancel();
    bool edit = false;
    if (RunOp(op, &edit) && edit) EmitEdit();
    Repaint();
}

bool MeshViewElement::UVScroll(float dx, float dy, uint32_t modifiers) {
    if (Element::ScrollIsWheel() || Modifier::IsCommandKey(modifiers)) {
        UVZoom(std::exp(dy * 0.01), _pointerX, _pointerY);
        return true;
    }
    const double s = UVScale();
    _uvCentre[0] -= dx / s;
    _uvCentre[1] += dy / s;
    Repaint();
    return true;
}

void MeshViewElement::UVZoom(double factor, double lx, double ly) {
    if (!(factor > 0) || !std::isfinite(factor)) return;
    const Rect& r = GetLayoutRect();
    if (lx < 0 || ly < 0) lx = r.width * 0.5, ly = r.height * 0.5;
    double u, v;
    ToUV(lx, ly, u, v);
    const double reach = std::clamp(_uvReach / factor, kUVMinReach, kUVMaxReach);
    const double k = reach / _uvReach;
    _uvCentre[0] = u - (u - _uvCentre[0]) * k;
    _uvCentre[1] = v - (v - _uvCentre[1]) * k;
    _uvReach = reach;
    Repaint();
}

void MeshViewElement::UVFrame(bool all) {
    double box[4] = {0, 0, 1, 1};
    if (!all && !UVSelectionBox(box)) {
        box[0] = box[1] = 0;
        box[2] = box[3] = 1;
    }
    _uvCentre[0] = 0.5 * (box[0] + box[2]);
    _uvCentre[1] = 0.5 * (box[1] + box[3]);
    const Rect& r = GetLayoutRect();
    const double aspect = r.height > 0 ? r.width / r.height : 1.0;
    // The box whole, the shorter side holding it, with a little room.
    const double half = std::max({0.5 * (box[3] - box[1]), 0.5 * (box[2] - box[0]) / std::max(1.0, aspect), 1e-3});
    _uvReach = std::clamp(half * 1.1 * (aspect < 1.0 ? 1.0 / aspect : 1.0), kUVMinReach, kUVMaxReach);
    Repaint();
}

void MeshViewElement::PrepareUV(IRenderer& renderer, int w, int h) {
    const mesh::MeshEngine* engine = Engine();
    if (!engine) return;
    const mesh::MeshData& m = engine->Data();
    std::vector<uint8_t> selected(m.Faces().size(), 0);
    for (size_t f = 0; f < m.Faces().size(); ++f) selected[f] = (m.Faces()[f].flags & mesh::kSelected) ? 1 : 0;
    MeshDrawList list;
    mesh::BuildUVEditorDrawList(m, selected, _uvMoving ? _uvMove : nullptr, _uvSlots, list);

    // The picture: the material's, else the checker (made once).
    const std::string albedoId = AlbedoNow();
    void* picture = (!albedoId.empty() && s_textures) ? s_textures->GetTexture(albedoId) : nullptr;
    if (!picture) {
        if (!_checker) {
            std::vector<uint8_t> px;
            mesh::UVCheckerPixels(512, px);
            _checker = renderer.CreateTextureFromRGBABytes(px.data(), 512, 512);
        }
        picture = _checker;
    }
    _textured = picture != nullptr && picture != _checker;
    if (!picture) list.uvs.clear();

    const float dpr = renderer.GetDevicePixelRatio();
    MeshViewSpec spec;
    spec.width = w;
    spec.height = h;
    spec.supersample = dpr >= 2.0f ? 1 : 2;
    spec.drawLines = true;
    spec.ortho = true;
    spec.albedo = picture;
    // The flat picture keeps its own light; Value greys it and Pixels shows
    // its texels here as in the 3D view.
    spec.pixels = _pixels;
    if (_shading == kMeshShadingValue) spec.shading = kMeshShadingValue;
    spec.lineWidth = 1.25f * dpr;
    for (int i = 2; i < kMeshInkCount; ++i) spec.inkWidths[i] *= dpr;
    spec.lineColor[0] = spec.lineColor[1] = spec.lineColor[2] = 0.09f;
    spec.lineColor[3] = 0.85f;
    spec.selectedColor[0] = 1.0f; spec.selectedColor[1] = 0.62f; spec.selectedColor[2] = 0.16f; spec.selectedColor[3] = 1.0f;
    spec.selectedFaceMix = 0.35f;
    // UVViewMatrices pads its bounds by 4 percent: these give it _uvReach.
    const float pad = static_cast<float>(_uvReach / 1.04);
    const float bounds[4] = {static_cast<float>(_uvCentre[0]) - pad, static_cast<float>(_uvCentre[1]) - pad,
                             static_cast<float>(_uvCentre[0]) + pad, static_cast<float>(_uvCentre[1]) + pad};
    const Rect& r = GetLayoutRect();
    mesh::UVViewMatrices(bounds, static_cast<double>(r.width) / std::max(1.0f, r.height), spec.view, spec.projection);
    void* tex = renderer.RenderMeshViewReusing(list, spec, _texture);
    if (tex && tex != _texture) {
        if (_texture) renderer.ReleaseTexture(_texture);
        _texture = tex;
    }
}

void MeshViewElement::RenderUV(IRenderer& renderer, const Rect& r) {
    if (_texture) renderer.DrawTexturedQuad(r, _texture);
    // The selection's box, as the drag holds it, its corners' squares; none
    // while it turns (the faces show the turn).
    double box[4];
    if (_uvDrag == UVDrag::Turn || !UVSelectionBox(box)) return;
    if (_uvMoving) {
        const double* m = _uvMove;
        const double a[2] = {m[0] * box[0] + m[4], m[3] * box[1] + m[5]}, b[2] = {m[0] * box[2] + m[4], m[3] * box[3] + m[5]};
        box[0] = std::min(a[0], b[0]), box[1] = std::min(a[1], b[1]), box[2] = std::max(a[0], b[0]), box[3] = std::max(a[1], b[1]);
    }
    double x0, y0, x1, y1;
    FromUV(box[0], box[3], x0, y0);
    FromUV(box[2], box[1], x1, y1);
    const Color line(1.0f, 0.62f, 0.16f, 0.9f);
    renderer.StrokeRect(Rect(r.x + static_cast<float>(x0), r.y + static_cast<float>(y0), static_cast<float>(x1 - x0), static_cast<float>(y1 - y0)), 1.0f, line);
    const float side = 7.0f;
    for (int k = 0; k < 4; ++k) {
        const double x = (k == 1 || k == 2) ? x1 : x0, y = (k >= 2) ? y0 : y1;
        const Rect sq(r.x + static_cast<float>(x) - side * 0.5f, r.y + static_cast<float>(y) - side * 0.5f, side, side);
        renderer.FillRect(sq, Color(0.1f, 0.1f, 0.1f, 1.0f));
        renderer.StrokeRect(sq, 1.0f, line);
    }
}

std::string MeshViewElement::UVStateJson() const {
    const char* drags[] = {"none", "press", "move", "scale", "turn", "pan"};
    std::string s = "{\"centre\":[" + Num(_uvCentre[0]) + "," + Num(_uvCentre[1]) + "],\"reach\":" + Num(_uvReach) +
                    ",\"drag\":\"" + drags[static_cast<int>(_uvDrag)] + "\",\"checker\":" + (_textured ? "false" : "true");
    double box[4];
    if (UVSelectionBox(box)) {
        s += ",\"box\":{\"uv\":[" + Num(box[0]) + "," + Num(box[1]) + "," + Num(box[2]) + "," + Num(box[3]) + "],\"corners\":[";
        for (int k = 0; k < 4; ++k) {
            double u, v, x, y;
            BoxCorner(box, k, u, v);
            FromUV(u, v, x, y);
            s += std::string(k ? "," : "") + "{\"x\":" + Num(x) + ",\"y\":" + Num(y) + "}";
        }
        s += "]}";
    }
    return s + "}";
}

} // namespace magerie
