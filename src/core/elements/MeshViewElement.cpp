#include "elements/MeshViewElement.h"

#include "json/Json.h"
#include "mesh/MeshDraw.h"
#include "mesh/MeshEngine.h"
#include "mesh/MeshRegistry.h"
#include "mesh/anim/LivePose.h"
#include "mesh/MeshViewCube.h"
#include "renderer/IRenderer.h"
#include "renderer/TextureRegistry.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>

namespace magerie {

using mesh::EditMode;
using mesh::GizmoHandle;
using mesh::GizmoTool;

mesh::MeshRegistry* MeshViewElement::s_registry = nullptr;
TextureRegistry* MeshViewElement::s_textures = nullptr;
MeshViewElement::LiveCanvasLookup MeshViewElement::s_liveCanvas;
std::function<void(Element*, bool)> MeshViewElement::s_captureHook;
std::function<void()> MeshViewElement::s_repaintHook;
std::function<uint32_t()> MeshViewElement::s_modifiersHook;
std::function<Point()> MeshViewElement::s_pointerHook;
std::vector<MeshViewElement*> MeshViewElement::s_instances;

namespace {

constexpr double kDragThreshold = 3.0;     // px before a press is a drag
// A slow zoom: a notch dollies about 5%.
constexpr double kWheelDolly = 0.005;      // e-folds per wheel delta unit (a notch is 10)
constexpr double kMagnifyDolly = 0.5;      // e-folds per unit of a trackpad pinch
constexpr double kDragDolly = 0.008;       // e-folds per pixel of Alt + right drag
constexpr double kFlyBoost = 3.0;          // Shift
constexpr double kDoubleClickSeconds = 0.4;
constexpr double kDoubleClickSlop = 6.0;   // px between a double-click's two clicks

enum HeldKey { kW, kA, kS, kD, kQ, kE, kSpace, kShift };

// The keys a typed number takes: digits (and the keypad's), the point,
// minus, Backspace.
bool IsNumberCode(const std::string& c) {
    if (c.size() == 6 && c.compare(0, 5, "Digit") == 0) return c[5] >= '0' && c[5] <= '9';
    if (c.size() == 7 && c.compare(0, 6, "Numpad") == 0) return c[6] >= '0' && c[6] <= '9';
    return c == "Period" || c == "NumpadDecimal" || c == "Minus" || c == "NumpadSubtract" || c == "Backspace";
}

std::string Num(double v) {
    char buf[32];
    std::snprintf(buf, sizeof buf, "%.9g", std::isfinite(v) ? v : 0.0);
    return buf;
}

std::string Ids(const std::vector<uint32_t>& ids) {
    std::string s = "[";
    for (size_t i = 0; i < ids.size(); ++i) {
        if (i) s += ",";
        s += std::to_string(ids[i]);
    }
    return s + "]";
}

const char* KindKey(EditMode m) {
    switch (m) {
        case EditMode::Vertex: return "verts";
        case EditMode::Edge: return "edges";
        default: return "faces";
    }
}

const char* ModeWord(EditMode m) {
    switch (m) {
        case EditMode::Vertex: return "vertex";
        case EditMode::Edge: return "edge";
        case EditMode::Face: return "face";
        default: return "object";
    }
}

constexpr float kXraySurfaceAlpha = 0.45f;
// The Skeleton editor's body: a plain light grey, its materials left off,
// strong enough to see what is bound and weak enough for the joints to read
// through it (at 0.18 over the dark grid it read as black).
constexpr float kGlassSurfaceAlpha = 0.5f;
constexpr float kGlassSurfaceGrey = 0.78f;

const char* SnapWord(mesh::GizmoSnap s) {
    switch (s) {
        case mesh::GizmoSnap::Grid: return "grid";
        case mesh::GizmoSnap::Vertex: return "vertex";
        case mesh::GizmoSnap::Edge: return "edge";
        default: return "none";
    }
}

mesh::PickKind PickKindOf(EditMode m) {
    switch (m) {
        case EditMode::Vertex: return mesh::PickKind::Vertex;
        case EditMode::Edge: return mesh::PickKind::Edge;
        case EditMode::Face: return mesh::PickKind::Face;
        default: return mesh::PickKind::Object;
    }
}

uint32_t IdOf(const mesh::MeshData& m, EditMode mode, int32_t index) {
    switch (mode) {
        case EditMode::Vertex: return m.Vertices()[static_cast<size_t>(index)].id;
        case EditMode::Edge: return m.Edges()[static_cast<size_t>(index)].id;
        default: return m.Faces()[static_cast<size_t>(index)].id;
    }
}

uint8_t FlagsOf(const mesh::MeshData& m, EditMode mode, int32_t index) {
    switch (mode) {
        case EditMode::Vertex: return m.Vertices()[static_cast<size_t>(index)].flags;
        case EditMode::Edge: return m.Edges()[static_cast<size_t>(index)].flags;
        default: return m.Faces()[static_cast<size_t>(index)].flags;
    }
}

Color GizmoColour(uint8_t c) {
    switch (c) {
        case mesh::kGizmoX: return Color(0.93f, 0.30f, 0.30f, 1);
        case mesh::kGizmoY: return Color(0.45f, 0.82f, 0.32f, 1);
        case mesh::kGizmoZ: return Color(0.30f, 0.52f, 0.95f, 1);
        case mesh::kGizmoView: return Color(0.96f, 0.96f, 0.96f, 1);
        case mesh::kGizmoActive: return Color(1.0f, 0.84f, 0.25f, 1);
        case mesh::kGizmoPlaneX: return Color(0.93f, 0.30f, 0.30f, 0.35f);
        case mesh::kGizmoPlaneY: return Color(0.45f, 0.82f, 0.32f, 0.35f);
        case mesh::kGizmoPlaneZ: return Color(0.30f, 0.52f, 0.95f, 0.35f);
        case mesh::kGizmoSoftRing: return Color(1, 1, 1, 0.45f);
        case mesh::kGizmoSoft1: return Color(0.55f, 0.12f, 0.10f, 1);
        case mesh::kGizmoSoft2: return Color(0.90f, 0.25f, 0.15f, 1);
        case mesh::kGizmoSoft3: return Color(1.0f, 0.55f, 0.15f, 1);
        case mesh::kGizmoSoft4: return Color(1.0f, 0.86f, 0.25f, 1);
        default: return Color(0, 0, 0, 0.55f);
    }
}

} // namespace

MeshViewElement::MeshViewElement() {
    SetFocusable(true);
    // Native pointer slots: JSX must not set pointer props on this element.
    SetOnPointerDown([this](PointerEvent& e) { HandlePointerDown(e); });
    SetOnPointerMove([this](PointerEvent& e) { HandlePointerMove(e); });
    SetOnPointerUp([this](PointerEvent& e) { HandlePointerUp(e); });
    SetOnPointerCancel([this](PointerEvent&) { CancelDrag(); });
    SetOnScroll([this](float dx, float dy) { return HandleScroll(dx, dy); });
    SetOnMagnify([this](float m, float, float) { HandleMagnify(m); });
    s_instances.push_back(this);
}

MeshViewElement::~MeshViewElement() {
    s_instances.erase(std::remove(s_instances.begin(), s_instances.end(), this), s_instances.end());
    if (_texture && _renderer) _renderer->ReleaseTexture(_texture);
    if (_checker && _renderer) _renderer->ReleaseTexture(_checker);
    DropSurface();
}

void MeshViewElement::DropSurface() {
    if (_surface && _renderer) _renderer->ReleaseMeshSurface(_surface);
    _surface = nullptr;
    _surfaceKey = SurfaceKey{};
}

bool MeshViewElement::SpaceHeld() const { return _held[kSpace]; }

void MeshViewElement::OnDetach() {
    // A UV drag cut short: its draft goes with it.
    if (_uvDraft) {
        _uvDraft.reset();
        _uvDraftFaces.clear();
        if (mesh::MeshEngine* engine = Engine()) engine->SetDraft(nullptr);
    }
    if (_texture && _renderer) _renderer->ReleaseTexture(_texture);
    _texture = nullptr;
    if (_checker && _renderer) _renderer->ReleaseTexture(_checker);
    _checker = nullptr;
    DropSurface();
    _texW = _texH = 0;
    _drawnRevision = 0;
    _overlayDirty = true;
    // A clip shown for keying goes with the view (Done), and its live pose
    // with it: the board's wearers back in the kept pose.
    if (!_editClip.empty()) {
        _editClip.clear();
        if (!_skeletonNode.empty()) mesh::anim::ClearLivePose(_skeletonNode);
    }
    Element::OnDetach();
}

mesh::MeshEngine* MeshViewElement::Engine() const {
    return s_registry && !_meshId.empty() ? s_registry->Get(_meshId) : nullptr;
}

const mesh::MeshData* MeshViewElement::Mesh() const {
    if (_live && _live->preview) return _live->preview.get();
    if (_preview) return _preview.get();
    if (_played) return _played.get();  // a clip playing (MeshViewElementPlay.cpp)
    if (_posedGlass) return _posedGlass.get();  // the Animate view's pose (MeshViewElementPose.cpp)
    if (_bent) return _bent.get();  // Show Joints' bend (MeshViewElementBend.cpp)
    const mesh::MeshEngine* e = Engine();
    return e ? &e->Data() : nullptr;
}

mesh::PickView MeshViewElement::View() const {
    mesh::PickView v;
    v.camera = _camera;
    v.width = std::max(1.0f, GetLayoutRect().width);
    v.height = std::max(1.0f, GetLayoutRect().height);
    v.xray = _xray;
    return v;
}

bool MeshViewElement::Local(float x, float y, double& lx, double& ly) const {
    const Point p = GetWorldTransform().Inverse().Transform(Point(x, y));
    lx = p.x - GetLayoutRect().x;
    ly = p.y - GetLayoutRect().y;
    return true;
}

bool MeshViewElement::VisibleInTree() const {
    for (const Element* e = this; e; e = e->GetParent())
        if (e->IsHidden()) return false;
    return GetLayoutRect().width >= 1 && GetLayoutRect().height >= 1;
}

void MeshViewElement::Repaint() {
    _overlayDirty = true;
    MarkRenderDirty();
    if (s_repaintHook) s_repaintHook();
}

Color MeshViewElement::AxisColour(int axis) {
    return GizmoColour(static_cast<uint8_t>(mesh::kGizmoX + std::clamp(axis, 0, 2)));
}

void MeshViewElement::SetMeshId(const std::string& id) {
    if (!SetPainted(_meshId, id)) return;
    CancelDrag();
    CancelLive();
    ClearBend();
    StopPlayback();
    _jointHover = -1;
    _hover = mesh::kNone;
    _cameraSet = false;
    _drawnRevision = 0;
    _overlayDirty = true;
}

void MeshViewElement::SetMode(EditMode mode) {
    const EditMode from = _mode;
    if (!SetPainted(_mode, mode)) return;
    CancelDrag();
    CancelLive();
    _hover = mesh::kNone;
    // The editor names the mode to the engine first (magerie.mesh.setMode),
    // and the switch is a step with the selection it carried. A mode an
    // undo came back to is the engine's already, its selection with it.
    const mesh::MeshEngine* e = Engine();
    const bool tracked = e && e->Mode() == ModeWord(mode);
    if (!(tracked && e->ModeSettled()) && from != EditMode::Object && mode != EditMode::Object) ConvertSelection(from, mode);
    if (tracked) EmitSelection();
    _overlayDirty = true;
}

void MeshViewElement::SetTool(GizmoTool tool) {
    if (!SetPainted(_tool, tool)) return;
    if (_drag == Drag::Gizmo) CancelDrag();
    _hotHandle = GizmoHandle::None;
    _overlayDirty = true;
}

void MeshViewElement::SetLight(const MeshSceneLight& light) {
    const auto same3 = [](const float* a, const float* b) { return a[0] == b[0] && a[1] == b[1] && a[2] == b[2]; };
    const bool same = light.on == _light.on && light.lightFirst == _light.lightFirst && same3(light.sunDirection, _light.sunDirection) &&
                      same3(light.sunColor, _light.sunColor) && same3(light.skyLight, _light.skyLight) && same3(light.groundLight, _light.groundLight);
    if (same) return;
    _light = light;
    _overlayDirty = true;
    MarkRenderDirty();
}

// Selection.

std::vector<int32_t> MeshViewElement::SelectedOfMode() const {
    std::vector<int32_t> out;
    const mesh::MeshData* m = Mesh();
    if (!m || _mode == EditMode::Object) return out;
    const size_t n = _mode == EditMode::Vertex ? m->Vertices().size() : _mode == EditMode::Edge ? m->Edges().size() : m->Faces().size();
    for (size_t i = 0; i < n; ++i)
        if (FlagsOf(*m, _mode, static_cast<int32_t>(i)) & mesh::kSelected) out.push_back(static_cast<int32_t>(i));
    return out;
}

std::vector<int32_t> MeshViewElement::SelectedVertices() const {
    const mesh::MeshData* m = Mesh();
    std::vector<int32_t> out;
    if (!m) return out;
    if (_mode == EditMode::Object) {
        for (size_t i = 0; i < m->Vertices().size(); ++i) out.push_back(static_cast<int32_t>(i));
        return out;
    }
    std::vector<uint8_t> mark(m->Vertices().size(), 0);
    for (int32_t i : SelectedOfMode()) {
        if (_mode == EditMode::Vertex) mark[static_cast<size_t>(i)] = 1;
        else if (_mode == EditMode::Edge) for (int32_t v : m->Edges()[static_cast<size_t>(i)].v) mark[static_cast<size_t>(v)] = 1;
        else for (int32_t v : m->FaceVertices(i)) mark[static_cast<size_t>(v)] = 1;
    }
    for (size_t i = 0; i < mark.size(); ++i)
        if (mark[i]) out.push_back(static_cast<int32_t>(i));
    return out;
}

bool MeshViewElement::Pivot(double out[3]) const {
    if (!_sceneId.empty()) return _tool == GizmoTool::Move && ScenePivot(out);
    if (_posing) return PosePivot(out);
    if (BendPivot(out)) return true;
    const mesh::MeshData* m = Mesh();
    if (!m || m->Vertices().empty()) return false;
    if (_mode == EditMode::Object && !_objectSelected) return false;
    const std::vector<int32_t> vs = SelectedVertices();
    if (vs.empty()) return false;
    double mn[3] = {1e300, 1e300, 1e300}, mx[3] = {-1e300, -1e300, -1e300};
    for (int32_t v : vs) {
        const float* co = m->Vertices()[static_cast<size_t>(v)].co;
        for (int k = 0; k < 3; ++k) {
            mn[k] = std::min(mn[k], static_cast<double>(co[k]));
            mx[k] = std::max(mx[k], static_cast<double>(co[k]));
        }
    }
    for (int k = 0; k < 3; ++k) out[k] = 0.5 * (mn[k] + mx[k]);
    return true;
}

bool MeshViewElement::RunOp(const std::string& opJson, bool* edit, std::string* why) {
    mesh::MeshEngine* e = Engine();
    if (!e) return false;
    std::string result, error;
    bool isEdit = false;
    const bool ok = e->Apply(opJson, result, isEdit, error);
    if (edit) *edit = ok && isEdit;
    if (why) *why = ok ? std::string() : error;
    if (ok) Repaint();
    return ok;
}

void MeshViewElement::EmitSelection(bool merge) {
    if (mesh::MeshEngine* e = Engine()) e->CommitSelection(merge);
    const size_t count = _mode == EditMode::Object ? (_objectSelected ? 1 : 0) : SelectedOfMode().size();
    // Under symmetry, what the selection's mirror reaches beside it.
    size_t mirrored = 0;
    const mesh::MeshData* m = Mesh();
    if (m && _symmetry >= 0 && _mode != EditMode::Object && count > 0) {
        const int kind = _mode == EditMode::Vertex ? 0 : _mode == EditMode::Edge ? 1 : 2;
        for (uint8_t v : mesh::MirroredSelection(*m, _symmetry, kind)) mirrored += v;
    }
    Emit(std::string("{\"type\":\"selection\",\"mode\":\"") + ModeWord(_mode) + "\",\"count\":" + std::to_string(count) +
         ",\"mirrored\":" + std::to_string(mirrored) + "}");
}

void MeshViewElement::ClickSelect(double lx, double ly, uint32_t mods) {
    const mesh::MeshData* m = Mesh();
    if (!m) return;
    const mesh::PickHit hit = mesh::Pick(*m, View(), PickKindOf(_mode), lx, ly);
    if (_mode == EditMode::Object) {
        const bool before = _objectSelected;
        _objectSelected = hit.Hit();
        if (before != _objectSelected) EmitSelection();
        Repaint();
        return;
    }
    const bool shift = (mods & Modifier::Shift) != 0, cmd = Modifier::IsCommandKey(mods);
    std::string mode = "set";
    std::vector<uint32_t> ids;
    if (_mode == EditMode::Edge && hit.Hit()) {
        // A second click on the same edge soon after: its loop (Maya's double-click), with the click's modifiers.
        const auto now = std::chrono::steady_clock::now();
        const bool twice = hit.index == _clickEdge && std::chrono::duration<double>(now - _clickAt).count() < kDoubleClickSeconds &&
                           std::hypot(lx - _clickX, ly - _clickY) < kDoubleClickSlop;
        _clickEdge = twice ? mesh::kNone : hit.index;
        _clickAt = now;
        _clickX = lx;
        _clickY = ly;
        if (twice) {
            const char* loopMode = cmd && !shift ? "remove" : shift ? "add" : "set";
            RunOp(std::string("{\"op\":\"select\",\"mode\":\"") + loopMode + "\",\"edges\":{\"loop\":" + std::to_string(IdOf(*m, _mode, hit.index)) + "}}");
            EmitSelection(true);  // the double-click is one step
            return;
        }
    } else {
        _clickEdge = mesh::kNone;
    }
    if (hit.Hit()) {
        ids.push_back(IdOf(*m, _mode, hit.index));
        const bool selected = (FlagsOf(*m, _mode, hit.index) & mesh::kSelected) != 0;
        if (shift && cmd) mode = "add";
        else if (cmd) mode = "remove";
        else if (shift) mode = selected ? "remove" : "add";
    } else if (shift || cmd) {
        return;  // a modified click on nothing changes nothing
    }
    RunOp(std::string("{\"op\":\"select\",\"mode\":\"") + mode + "\",\"" + KindKey(_mode) + "\":" + Ids(ids) + "}");
    EmitSelection();
}

void MeshViewElement::BoxSelect(uint32_t mods) {
    const mesh::MeshData* m = Mesh();
    if (!m) return;
    const bool shift = (mods & Modifier::Shift) != 0, cmd = Modifier::IsCommandKey(mods);
    if (_mode == EditMode::Object) {
        const bool inside = !mesh::BoxSelect(*m, View(), mesh::PickKind::Vertex, _downX, _downY, _lastX, _lastY).empty();
        if (cmd && !shift) _objectSelected = _objectSelected && !inside;
        else if (shift || cmd) _objectSelected = _objectSelected || inside;
        else _objectSelected = inside;
        EmitSelection();
        Repaint();
        return;
    }
    const std::vector<int32_t> hits = mesh::BoxSelect(*m, View(), PickKindOf(_mode), _downX, _downY, _lastX, _lastY);
    std::vector<uint32_t> add, remove;
    for (int32_t i : hits) {
        const bool selected = (FlagsOf(*m, _mode, i) & mesh::kSelected) != 0;
        if (shift && !cmd && selected) remove.push_back(IdOf(*m, _mode, i));
        else if (cmd && !shift) remove.push_back(IdOf(*m, _mode, i));
        else add.push_back(IdOf(*m, _mode, i));
    }
    const std::string key = KindKey(_mode);
    if (!shift && !cmd) {
        RunOp("{\"op\":\"select\",\"mode\":\"set\",\"" + key + "\":" + Ids(add) + "}");
    } else {
        if (!add.empty()) RunOp("{\"op\":\"select\",\"mode\":\"add\",\"" + key + "\":" + Ids(add) + "}");
        if (!remove.empty()) RunOp("{\"op\":\"select\",\"mode\":\"remove\",\"" + key + "\":" + Ids(remove) + "}");
    }
    EmitSelection();
}

// Gizmo drags: a copy of the mesh shows the drag; one transform op commits.

bool MeshViewElement::StartGizmo(double lx, double ly) {
    if (_tool == GizmoTool::Select) return false;
    double pivot[3];
    if (!_sceneId.empty()) {
        if (!Pivot(pivot)) return false;
        const GizmoHandle h = mesh::HitGizmo(_tool, View(), pivot, lx, ly, mesh::GizmoFrame());
        return h != GizmoHandle::None && BeginSceneMove(h, lx, ly);
    }
    if (!Engine() || !Pivot(pivot)) return false;
    const GizmoHandle h = mesh::HitGizmo(_tool, View(), pivot, lx, ly, FrameNow());
    return h != GizmoHandle::None && BeginMove(h, lx, ly);
}

// The tool's drag on `handle` from (lx, ly), over the selection now.
bool MeshViewElement::BeginMove(GizmoHandle h, double lx, double ly) {
    double pivot[3];
    if (PosePivot(pivot)) return BeginPoseDrag(h, lx, ly, _tool);
    if (BendPivot(pivot)) return BeginBend(h, lx, ly);
    const mesh::MeshEngine* e = Engine();
    if (!e || !Pivot(pivot)) return false;
    if (!mesh::BeginGizmoDrag(_gizmo, _tool, h, View(), pivot, lx, ly, FrameNow())) return false;
    _moving = SelectedVertices();
    _movingSelected = _mode == EditMode::Object ? std::vector<int32_t>() : _moving;
    _movingWeight.clear();
    _movingMask.assign(e->Data().Vertices().size(), 0);
    _movingStart.clear();
    _mirror = {};
    if (_soft.on && _mode != EditMode::Object) {
        // Soft selection: the falloff's vertices move too, by their shares.
        PlanSoftMove();
    } else if (_symmetry >= 0 && _mode != EditMode::Object) {
        // Symmetry: the leaders move, their twins follow (never snapped to).
        _mirror = mesh::PlanSymmetricMove(e->Data(), _symmetry, _moving);
        _moving = _mirror.leaders;
        for (int32_t t : _mirror.follower) if (t != mesh::kNone) _movingMask[static_cast<size_t>(t)] = 1;
    }
    if (_movingStart.empty()) {
        for (int32_t i : _moving) {
            _movingMask[static_cast<size_t>(i)] = 1;
            const float* co = e->Data().Vertices()[static_cast<size_t>(i)].co;
            _movingStart.insert(_movingStart.end(), {co[0], co[1], co[2]});
        }
    }
    _preview = std::make_shared<mesh::MeshData>(e->Data());
    for (int i = 0; i < 16; ++i) _matrix[i] = (i % 5 == 0) ? 1.0 : 0.0;
    _hotHandle = h;
    _drag = Drag::Gizmo;
    Repaint();
    return true;
}

// Move in one motion (Maya's tweak): with Move in Component
// Mode, a plain press on a part, off the gizmo, waits for a drag. The drag
// makes an unselected part the selection, then moves the selection in the
// view plane, as the gizmo's centre does (X snaps). A click selects as
// before; Shift or Cmd keep their click and box select.
bool MeshViewElement::PressTweak(double lx, double ly, uint32_t mods) {
    _tweak = mesh::kNone;
    if (_tool != GizmoTool::Move || _mode == EditMode::Object) return false;
    if ((mods & Modifier::Shift) || Modifier::IsCommandKey(mods)) return false;
    const mesh::MeshData* m = Mesh();
    if (!m) return false;
    const mesh::PickHit hit = mesh::Pick(*m, View(), PickKindOf(_mode), lx, ly);
    if (!hit.Hit()) return false;
    _tweak = hit.index;
    return true;
}

void MeshViewElement::StartTweak(double lx, double ly) {
    const mesh::MeshData* m = Mesh();
    if (m && _tweak != mesh::kNone && !(FlagsOf(*m, _mode, _tweak) & mesh::kSelected)) {
        RunOp(std::string("{\"op\":\"select\",\"mode\":\"set\",\"") + KindKey(_mode) + "\":[" + std::to_string(IdOf(*m, _mode, _tweak)) + "]}");
        EmitSelection();
    }
    _tweak = mesh::kNone;
    // From the press, so the part moves as far as the pointer has.
    if (BeginMove(GizmoHandle::View, _downX, _downY)) UpdateGizmo(lx, ly);
    else _drag = Drag::Box;
}

void MeshViewElement::UpdateGizmo(double lx, double ly) {
    if (_sceneMoving) {
        UpdateSceneMove();
        return;
    }
    if (!_preview && !_bending && !_poseDragging) return;
    mesh::GizmoSnapContext snap;
    snap.snap = _snapX ? mesh::GizmoSnap::Grid : _snapV ? mesh::GizmoSnap::Vertex : _snapC ? mesh::GizmoSnap::Edge : _snap;
    const mesh::MeshEngine* e = Engine();
    snap.mesh = e ? &e->Data() : nullptr;
    snap.moving = &_movingMask;
    snap.gridStep = _gridStep;
    mesh::GizmoDragMatrix(_gizmo, View(), lx, ly, snap, _matrix);
    ApplyMatrix();
}

void MeshViewElement::CommitGizmo() {
    ClearTyped();
    if (_sceneMoving) {
        EndSceneMove(true);
        return;
    }
    if (_bending) {
        CommitBend();
        return;
    }
    if (_poseDragging) {
        CommitPoseDrag();
        return;
    }
    _preview.reset();
    bool identity = true;
    for (int i = 0; i < 16; ++i)
        if (std::fabs(_matrix[i] - ((i % 5 == 0) ? 1.0 : 0.0)) > 1e-9) identity = false;
    mesh::MeshEngine* e = Engine();
    if (!identity && e && !_moving.empty()) {
        std::string op = "{\"op\":\"transform\",\"tool\":\"" + std::string(mesh::GizmoToolWord(_gizmo.tool)) + "\",\"matrix\":[";
        for (int i = 0; i < 16; ++i) op += (i ? "," : "") + Num(_matrix[i]);
        op += "],\"pivot\":[" + Num(_gizmo.pivot[0]) + "," + Num(_gizmo.pivot[1]) + "," + Num(_gizmo.pivot[2]) + "]";
        // Object Mode moves the whole mesh: no list (and a primitive stays one).
        if (_mode != EditMode::Object && _soft.on) {
            // Soft: the selection, and the op spreads it as the preview did.
            std::vector<uint32_t> ids;
            for (int32_t i : _movingSelected) ids.push_back(e->Data().Vertices()[static_cast<size_t>(i)].id);
            op += ",\"verts\":" + Ids(ids) + ",\"soft\":" + mesh::SoftJson(_soft);
            if (_symmetry >= 0) op += std::string(",\"symmetry\":\"") + "xyz"[_symmetry] + "\"";
        } else if (_mode != EditMode::Object) {
            std::vector<uint32_t> ids;
            for (int32_t i : _moving) ids.push_back(e->Data().Vertices()[static_cast<size_t>(i)].id);
            op += ",\"verts\":" + Ids(ids);
            if (!_mirror.leaders.empty()) op += std::string(",\"symmetry\":\"") + "xyz"[_symmetry] + "\"";
        }
        op += "}";
        bool edit = false;
        if (RunOp(op, &edit) && edit) EmitEdit();
    }
    _moving.clear();
    _movingMask.clear();
    _movingStart.clear();
    _movingSelected.clear();
    _movingWeight.clear();
    _mirror = {};
    Repaint();
}

void MeshViewElement::EmitEdit(const std::string& command) {
    _marks = {};   // any edit: a refusal's marks are stale
    const mesh::MeshEngine* e = Engine();
    if (!e) return;
    Emit("{\"type\":\"edit\",\"label\":" + json::Quote(e->UndoLabel()) +
         (command.empty() ? std::string() : ",\"command\":" + command) + "}");
}

// Modeling ops: a live one shows its result on its own preview as the
// pointer moves, and applies once on a click or Enter.

bool MeshViewElement::StartOp(const std::string& name, const std::string& at, const std::string& params) {
    mesh::MeshEngine* e = Engine();
    if (!e || _drag != Drag::None) return false;
    CancelLive();
    const mesh::PickKind kind = PickKindOf(_mode);
    // A replay (the Action Bar) gives an amount op its number: it runs at
    // once on the selection, as the live op would have committed there.
    json::Value given;
    const json::Value* amount = mesh::IsAmountOpName(name) && !params.empty() && json::Parse(params, given) && given.IsObject()
        ? given.Find("amount") : nullptr;
    if (amount && amount->IsNumber()) {
        const std::string op = mesh::WithSymmetry(mesh::AmountOp(e->Data(), kind, name, amount->AsNumber()), SymmetryWord());
        if (op.empty()) return false;
        bool edit = false;
        std::string why;
        if (!RunOp(op, &edit, &why)) {
            if (!why.empty()) Emit("{\"type\":\"notice\",\"text\":" + json::Quote(why) + "}");
            Repaint();
            return false;
        }
        if (edit) EmitEdit(mesh::CommandRecord(name, at, params, op));
        EmitSelection();
        return true;
    }
    if (mesh::IsLiveOpName(name)) {
        const mesh::PickView v = View();
        // Where the pointer is now: from a key, the viewport saw it last;
        // from the menu, it moved over the menu, so the window says.
        if (s_pointerHook) {
            const Point p = s_pointerHook();
            Local(p.x, p.y, _pointerX, _pointerY);
        }
        const double px = _pointerX >= 0 ? _pointerX : v.width / 2, py = _pointerY >= 0 ? _pointerY : v.height / 2;
        auto live = std::make_unique<mesh::LiveOp>();
        if (!mesh::BeginLiveOp(name, e->Data(), kind, v, px, py, *live, SymmetryWord(), _soft.on ? mesh::SoftJson(_soft) : std::string()))
            return false;
        _live = std::move(live);
        _liveRevision = e->ContentRevision();
        _hover = mesh::kNone;
        _hotHandle = GizmoHandle::None;
        EmitTyped();
        Repaint();
        return true;
    }
    // Across the symmetry's plane (X when off): Mirror the + side, Symmetrize
    // the side `at` names (the selected faces in Face Mode), Select Unpaired.
    const std::string axis = _symmetry >= 0 ? SymmetryWord() : std::string("x");
    std::string op;
    if (name == "mirror") {
        op = "{\"op\":\"mirror\",\"axis\":\"" + axis + "\"}";
    } else if (name == "symmetrize") {
        op = mesh::SelectionOp(e->Data(), kind, name, at);
        if (!op.empty()) op = op.substr(0, op.size() - 1) + ",\"axis\":\"" + axis + "\"}";
    } else if (name == "selectUnpaired") {
        if (_mode == EditMode::Object) return false;
        const bool faces = _mode == EditMode::Face;
        op = std::string("{\"op\":\"select\",\"unpaired\":\"") + (faces ? "faces" : "verts") + "\",\"axis\":\"" + axis + "\"}";
        if (!RunOp(mesh::WithParams(op, params))) return false;
        EmitSelection();
        Emit("{\"type\":\"notice\",\"text\":" + json::Quote(mesh::UnpairedNotice(e->Data(), axis, faces, params)) + "}");
        Repaint();
        return true;
    } else if (name == "checkBody") {
        // A Check Body row: its rule's offenders selected (params: the op's profile, templates, body, select).
        if (_mode == EditMode::Object || !RunOp(mesh::WithParams("{\"op\":\"checkBody\"}", params))) return false;
        EmitSelection();
        Repaint();
        return true;
    } else if (name == "snapSymmetry") {
        op = std::string("{\"op\":\"snapSymmetry\",\"axis\":\"") + axis + "\"}";
    } else {
        op = mesh::SelectionOp(e->Data(), kind, name, at);
        if (_uvView) op = UVShownOp(name, op);
        op = mesh::WithSymmetry(op, SymmetryWord());
    }
    if (op.empty()) return false;
    op = mesh::WithParams(op, params);
    bool edit = false;
    std::string why;
    if (!RunOp(op, &edit, &why)) {
        _marks = mesh::RefusalMarks(e->Data(), op);
        if (!why.empty()) Emit("{\"type\":\"notice\",\"text\":" + json::Quote(why) + "}");
        Repaint();
        return false;
    }
    if (edit) EmitEdit(mesh::CommandRecord(name, at, params, op));
    EmitSelection();
    return true;
}

namespace {

// The knife's points so far and the one under the pointer, for the state.
std::string KnifeJson(const mesh::LiveOp& live) {
    if (live.name != "knife") return {};
    std::string s = ",\"points\":[";
    for (size_t i = 0; i < live.points.size(); ++i) s += (i ? "," : "") + live.points[i];
    return s + "],\"hover\":" + (live.hover.empty() ? std::string("null") : live.hover);
}

} // namespace

std::string MeshViewElement::AvailableOps() const {
    const mesh::MeshEngine* e = Engine();
    return e ? mesh::AvailableOpsJson(e->Data(), PickKindOf(_mode), _symmetry) : std::string("{}");
}

bool MeshViewElement::SelectBy(const std::string& by) {
    if (!Engine() || _drag != Drag::None) return false;
    if (_mode == EditMode::Object) {
        const bool before = _objectSelected;
        if (by == "all") _objectSelected = true;
        else if (by == "none") _objectSelected = false;
        else if (by == "invert") _objectSelected = !_objectSelected;
        else return false;
        if (before != _objectSelected) EmitSelection();
        Repaint();
        return true;
    }
    CancelLive();
    const std::string kind = KindKey(_mode);
    std::string op;
    if (by == "all") op = "{\"op\":\"select\",\"" + kind + "\":\"all\"}";
    else if (by == "none") op = "{\"op\":\"select\",\"mode\":\"set\"}";
    else if (by == "invert" || by == "grow" || by == "shrink" || by == "linked") op = "{\"op\":\"select\",\"" + by + "\":\"" + kind + "\"}";
    else if (by == "loop" || by == "ring") {
        const mesh::MeshData* m = Mesh();
        const std::vector<int32_t> sel = SelectedOfMode();
        if (_mode != EditMode::Edge || !m || sel.empty()) return false;
        std::vector<uint32_t> ids;
        for (int32_t i : sel) ids.push_back(IdOf(*m, _mode, i));
        op = "{\"op\":\"select\",\"edges\":{\"" + by + "\":" + Ids(ids) + "}}";
    } else {
        return false;
    }
    if (!RunOp(op)) return false;
    EmitSelection();
    return true;
}

void MeshViewElement::DropStaleLive() {
    const mesh::MeshEngine* e = Engine();
    if (_live && (!e || e->ContentRevision() != _liveRevision)) CancelLive();
}

void MeshViewElement::CommitLive() {
    DropStaleLive();
    ClearTyped();
    if (!_live) return;
    const std::string op = _live->op;
    const std::string name = _live->name;
    _live.reset();
    EmitTyped();
    bool edit = false;
    if (!op.empty() && RunOp(op, &edit) && edit) {
        EmitEdit(mesh::CommandRecord(name, std::string(), std::string(), op));
        EmitSelection();
    }
    Repaint();
}

void MeshViewElement::CancelLive() {
    ClearTyped();
    if (!_live) return;
    _live.reset();
    EmitTyped();
    Repaint();
}

void MeshViewElement::CancelDrag() {
    const bool had = _drag != Drag::None;
    if (_drag == Drag::Gizmo) ClearTyped();
    if (_bending) CancelBend();
    if (_poseDragging) CancelPoseDrag();
    if (_sceneMoving) EndSceneMove(false);
    if (_weightStroke) DropWeightStroke();
    _preview.reset();
    _moving.clear();
    _movingMask.clear();
    _movingStart.clear();
    _movingSelected.clear();
    _movingWeight.clear();
    _mirror = {};
    if (had && s_captureHook) s_captureHook(this, false);
    _drag = Drag::None;
    if (had) Repaint();
}

std::string MeshViewElement::Escape() {
    if (!_sceneId.empty()) return SceneEscape();
    if (_uvView && _uvDrag != UVDrag::None) {
        UVCancel();
        return "cancelled";
    }
    if (_live) {
        CancelLive();
        return "cancelled";
    }
    if (_drag == Drag::Gizmo || _drag == Drag::Box) {
        CancelDrag();
        return "cancelled";
    }
    if (!_skeletonId.empty()) return JointsEscape();
    // Show Joints: a bend goes back to rest, then the joint lets go.
    if (_bent || !_bendKeys.empty()) {
        ClearBend();
        return "cleared";
    }
    if (OwnJoints() && !_jointSel.empty()) return JointsEscape();
    if (_mode == EditMode::Object) {
        if (!_objectSelected) return "none";
        _objectSelected = false;
        EmitSelection();
        Repaint();
        return "cleared";
    }
    if (SelectedOfMode().empty()) return "none";
    RunOp("{\"op\":\"select\",\"mode\":\"set\"}");
    EmitSelection();
    return "cleared";
}

std::string MeshViewElement::StateJson() const {
    const char* drag = "none";
    switch (_drag) {
        case Drag::PendingLeft: case Drag::PendingTweak: drag = "press"; break;
        case Drag::Box: drag = "box"; break;
        case Drag::Gizmo: drag = "gizmo"; break;
        case Drag::Orbit: drag = "orbit"; break;
        case Drag::Pan: drag = "pan"; break;
        case Drag::Dolly: drag = "dolly"; break;
        case Drag::PendingRight: drag = "rightPress"; break;
        case Drag::Fly: drag = "fly"; break;
        case Drag::Cube: drag = "cube"; break;
        case Drag::SoftRing: drag = "softRing"; break;
        case Drag::WeightStroke: drag = "weightStroke"; break;
        case Drag::PendingOrbit: drag = "altPress"; break;
        default: break;
    }
    const char* handles[] = {"none", "x", "y", "z", "xy", "yz", "zx", "view"};
    const char* tools[] = {"select", "move", "rotate", "scale"};
    const mesh::MeshData* m = Mesh();
    uint32_t hoverId = 0;
    if (m && _hover != mesh::kNone && _mode != EditMode::Object) hoverId = IdOf(*m, _mode, _hover);
    std::vector<uint32_t> selected;
    if (m) for (int32_t i : SelectedOfMode()) selected.push_back(IdOf(*m, _mode, i));
    double pivot[3];
    const bool hasPivot = Pivot(pivot);
    double px = 0, py = 0, depth = 0;
    if (hasPivot) mesh::Project(_camera, View().Aspect(), View().width, View().height, pivot, px, py, depth);
    std::string s = "{\"mode\":\"" + std::string(ModeWord(_mode)) + "\",\"tool\":\"" + tools[static_cast<int>(_tool)] + "\",\"drag\":\"" + drag +
                    "\",\"hover\":" + std::to_string(hoverId) + ",\"objectHover\":" + (_objectHover ? "true" : "false") +
                    ",\"handle\":\"" + handles[static_cast<int>(_hotHandle)] + "\",\"objectSelected\":" + (_objectSelected ? "true" : "false") +
                    ",\"selected\":" + Ids(selected) + ",\"xray\":" + (_xray ? "true" : "false") + ",\"bare\":" + (_bare ? "true" : "false") +
                    ",\"camera\":{\"yaw\":" + Num(_camera.yaw) + ",\"pitch\":" + Num(_camera.pitch) + ",\"distance\":" + Num(_camera.distance) +
                    ",\"fovY\":" + Num(_camera.fovY) + ",\"ortho\":" + (_camera.ortho ? "true" : "false") + ",\"target\":[" + Num(_camera.target[0]) + "," + Num(_camera.target[1]) + "," + Num(_camera.target[2]) +
                    "]},\"gridStep\":" + Num(_gridStep) + ",\"rendered\":" + (_texture ? "true" : "false") + ",\"planes\":" + std::to_string(PlanesShown()) + ",\"textured\":" + (_textured ? "true" : "false") +
                    ",\"snap\":\"" + SnapWord(_snap) + "\"" +
                    ",\"symmetry\":\"" + (_symmetry >= 0 ? SymmetryWord() : std::string("none")) + "\"" +
                    SoftStateJson() +
                    ",\"typed\":" + (_typed.empty() ? std::string("null") : "\"" + _typed + "\"") +
                    ",\"live\":" + (_live ? "{\"name\":\"" + _live->name + "\",\"op\":" + (_live->op.empty() ? "null" : _live->op) + KnifeJson(*_live) + "}" : "null");
    if (hasPivot) s += ",\"pivot\":{\"x\":" + Num(px) + ",\"y\":" + Num(py) + "}";
    // The view cube: its centre, the part under the pointer, where each part is.
    double cx, cy;
    mesh::CubeCentre(View().width, cx, cy);
    const mesh::CameraBasis b = mesh::BasisOf(_camera);
    s += ",\"cube\":{\"x\":" + Num(cx) + ",\"y\":" + Num(cy) + ",\"hover\":\"" + mesh::CubePartWord(_cubeHover) +
         "\",\"parts\":{";
    const mesh::CubePart parts[] = {mesh::CubePart::PosX, mesh::CubePart::NegX, mesh::CubePart::PosY, mesh::CubePart::NegY,
                                    mesh::CubePart::PosZ, mesh::CubePart::NegZ, mesh::CubePart::Body};
    for (size_t i = 0; i < sizeof parts / sizeof parts[0]; ++i) {
        double x, y;
        mesh::CubePartAt(b, cx, cy, parts[i], x, y);
        s += std::string(i ? "," : "") + "\"" + mesh::CubePartWord(parts[i]) + "\":{\"x\":" + Num(x) + ",\"y\":" + Num(y) + "}";
    }
    s += "}}";
    if (_uvView) s += ",\"uv\":" + UVStateJson();
    if (JointsShown()) s += ",\"joints\":" + JointsStateJson();
    if (!_sceneId.empty()) s += ",\"scene\":" + SceneStateJson();
    return s + "}";
}

// Input.

void MeshViewElement::HandlePointerDown(PointerEvent& e) {
    double lx, ly;
    Local(e.x, e.y, lx, ly);
    _held[kShift] = (e.modifiers & Modifier::Shift) != 0;
    _tapV = false;
    if (_uvView) {
        UVPointerDown(e, lx, ly);
        return;
    }
    if (_drag != Drag::None) return;  // a second button during a drag
    _downX = _lastX = lx;
    _downY = _lastY = ly;
    _downModifiers = e.modifiers;
    _flyMoved = false;
    const bool alt = e.AltKey();
    // The view cube is on top of everything, a live op included.
    if (e.button == 0 && !alt) {
        const mesh::CubePart part = CubeHit(lx, ly);
        if (part != mesh::CubePart::None) {
            _drag = Drag::Cube;
            _cubePress = part;
            if (s_captureHook) s_captureHook(this, true);
            e.propagationStopped = true;
            Repaint();
            return;
        }
    }
    if (_live && !alt && (e.button == 0 || e.button == 2)) {
        // A left click applies the live op (the knife takes it as a point
        // instead, while it is on the mesh), a right click drops it.
        DropStaleLive();
        const mesh::MeshEngine* engine = Engine();
        if (e.button == 0 && _live && engine && mesh::LiveOpClick(*_live, engine->Data(), View(), lx, ly)) Repaint();
        else if (e.button == 0) CommitLive();
        else CancelLive();
        UpdateHover(lx, ly);
        e.propagationStopped = true;
        return;
    }
    // Painting: the press goes on to the editor's stroke handler.
    if (_paintMode && e.button == 0 && !alt && !_held[kSpace]) return;
    if (e.button == 0 && alt && e.CmdKey()) _drag = Drag::Dolly;  // the pen's dolly
    // A still Alt-click picks the albedo's colour (PickColour); it orbits
    // once it moves.
    else if (e.button == 0 && alt) _drag = Drag::PendingOrbit;
    else if (e.button == 0 && _held[kSpace]) _drag = Drag::Pan;  // the pen's pan
    else if (e.button == 1) _drag = Drag::Pan;
    else if (e.button == 2 && alt) _drag = Drag::Dolly;
    else if (e.button == 2) _drag = Drag::PendingRight;
    else if (e.button == 0 && _weightBrush.on) WeightPress(lx, ly, e.modifiers);
    else if (e.button == 0 && _posing && StartGizmo(lx, ly)) {}
    else if (e.button == 0 && !_skeletonId.empty()) JointsPointerDown(lx, ly, e.modifiers);
    else if (e.button == 0 && StartGizmo(lx, ly)) {}
    else if (e.button == 0 && OwnJoints() && JointAt(lx, ly) != -1) JointsPointerDown(lx, ly, e.modifiers);
    else if (e.button == 0 && !StartSoftRing(lx, ly)) _drag = PressTweak(lx, ly, e.modifiers) ? Drag::PendingTweak : Drag::PendingLeft;
    if (_drag == Drag::None) return;
    if (_drag == Drag::PendingRight) _lastFly = std::chrono::steady_clock::now();
    if (s_captureHook) s_captureHook(this, true);
    e.propagationStopped = true;
    Repaint();
}

void MeshViewElement::HandlePointerMove(PointerEvent& e) {
    double lx, ly;
    Local(e.x, e.y, lx, ly);
    _held[kShift] = (e.modifiers & Modifier::Shift) != 0;
    if (_uvView) {
        UVPointerMove(lx, ly, e.modifiers);
        if (_uvDrag != UVDrag::None) e.propagationStopped = true;
        return;
    }
    const double dx = lx - _lastX, dy = ly - _lastY;
    _pointerX = lx;
    _pointerY = ly;
    switch (_drag) {
        case Drag::None:
            DropStaleLive();
            if (_live) {
                if (!_typed.empty()) return;  // a typed number holds it
                if (const mesh::MeshEngine* engine = Engine()) {
                    if (mesh::UpdateLiveOp(*_live, engine->Data(), View(), lx, ly)) {
                        EmitTyped();
                        Repaint();
                    }
                }
                return;
            }
            if (!_paintMode) UpdateHover(lx, ly);
            return;
        case Drag::PendingOrbit:
        case Drag::Cube:
            if (std::hypot(lx - _downX, ly - _downY) < kDragThreshold) break;
            _drag = Drag::Orbit;
            [[fallthrough]];
        case Drag::Orbit: OrbitBy(dx, dy); break;
        case Drag::Pan: mesh::Pan(_camera, dx, dy, View().height); _cameraSet = true; break;
        case Drag::Dolly: mesh::Dolly(_camera, (dx - dy) * kDragDolly); _cameraSet = true; break;
        case Drag::PendingLeft:
            // A scene is looked at: a drag selects nothing.
            if (std::hypot(lx - _downX, ly - _downY) >= kDragThreshold) _drag = _sceneId.empty() ? Drag::Box : Drag::None;
            break;
        case Drag::PendingTweak:
            if (std::hypot(lx - _downX, ly - _downY) >= kDragThreshold) StartTweak(lx, ly);
            break;
        case Drag::Box: break;
        case Drag::JointPress: case Drag::JointEmpty: JointsPointerMove(lx, ly); break;
        case Drag::Gizmo: if (_typed.empty()) UpdateGizmo(lx, ly); break;
        case Drag::SoftRing: DragSoftRing(lx, ly); break;
        case Drag::WeightStroke: MoveWeightStroke(lx, ly); break;
        case Drag::PendingRight:
            if (std::hypot(lx - _downX, ly - _downY) < kDragThreshold) break;
            _drag = Drag::Fly;
            [[fallthrough]];
        case Drag::Fly:
            mesh::FlyLook(_camera, dx, dy);
            Orbited();
            _cameraSet = true;
            _flyMoved = true;
            break;
    }
    _lastX = lx;
    _lastY = ly;
    e.propagationStopped = true;
    Repaint();
}

void MeshViewElement::HandlePointerUp(PointerEvent& e) {
    double lx, ly;
    Local(e.x, e.y, lx, ly);
    if (_uvView) {
        UVPointerUp(e, lx, ly);
        return;
    }
    const Drag drag = _drag;
    if (drag == Drag::None) return;
    _lastX = lx;
    _lastY = ly;
    if (drag == Drag::PendingRight && ((e.button == 2) || e.button == 0)) {
        // A right click: the menu, unless it flew with the keys.
        _drag = Drag::None;
        if (s_captureHook) s_captureHook(this, false);
        if (!_flyMoved) Emit("{\"type\":\"contextMenu\",\"x\":" + Num(e.x) + ",\"y\":" + Num(e.y) + "}");
        else EndCameraMove();
        Repaint();
        return;
    }
    _drag = Drag::None;
    if (s_captureHook) s_captureHook(this, false);
    switch (drag) {
        case Drag::PendingLeft: case Drag::PendingTweak:
            // Show Joints: a plain click off the joints lets the joint go.
            // One step with the click's own selection.
            if (OwnJoints() && !_jointSel.empty() && !(_downModifiers & Modifier::Shift)) SetJointSel({}, false);
            if (_sceneId.empty()) ClickSelect(lx, ly, _downModifiers);
            else SceneClick(lx, ly, _downModifiers);
            if (OwnJoints()) if (mesh::MeshEngine* e = JointEngine()) e->CommitSelection();
            break;
        case Drag::Box: BoxSelect(_downModifiers); break;
        case Drag::Gizmo: CommitGizmo(); break;
        case Drag::Orbit: case Drag::Pan: case Drag::Dolly: case Drag::Fly: EndCameraMove(); break;
        case Drag::Cube: PressCube(_cubePress); break;
        case Drag::JointPress: case Drag::JointEmpty: JointsPointerUp(drag, lx, ly); break;
        case Drag::PendingOrbit: PickColour(lx, ly); break;
        case Drag::WeightStroke: EndWeightStroke(); break;
        default: break;
    }
    _hotHandle = GizmoHandle::None;
    UpdateHover(lx, ly);
    e.propagationStopped = true;
    Repaint();
}

void MeshViewElement::UpdateHover(double lx, double ly) {
    // The view cube is on top: over it, nothing of the mesh is hovered.
    const mesh::CubePart cube = CubeHit(lx, ly);
    if (cube != _cubeHover) {
        _cubeHover = cube;
        Repaint();
    }
    if (cube != mesh::CubePart::None) {
        SetSoftRingHot(false);
        if (_hotHandle != GizmoHandle::None || _hover != mesh::kNone || _objectHover) {
            _hotHandle = GizmoHandle::None;
            _hover = mesh::kNone;
            _objectHover = false;
            Repaint();
        }
        return;
    }
    if (!_skeletonId.empty()) {
        if (_posing) PoseHover(lx, ly);
        else UpdateJointHover(lx, ly);
        return;
    }
    if (!_sceneId.empty()) {
        // A scene's Move: the handle under the pointer lights.
        double pivot[3];
        const GizmoHandle handle = Pivot(pivot) ? mesh::HitGizmo(_tool, View(), pivot, lx, ly, mesh::GizmoFrame()) : GizmoHandle::None;
        if (handle != _hotHandle) {
            _hotHandle = handle;
            _overlayDirty = true;
            Repaint();
        }
        return;
    }
    if (OwnJoints()) UpdateJointHover(lx, ly);
    const mesh::MeshData* m = Mesh();
    if (!m) return;
    const mesh::PickView v = View();
    GizmoHandle handle = GizmoHandle::None;
    double pivot[3];
    if (_tool != GizmoTool::Select && Pivot(pivot)) handle = mesh::HitGizmo(_tool, v, pivot, lx, ly, FrameNow());
    int32_t hover = mesh::kNone;
    bool objectHover = false;
    // Soft selection's circle, under the gizmo: a press there sizes it.
    const bool ring = handle == GizmoHandle::None && OnSoftRing(lx, ly);
    SetSoftRingHot(ring);
    if (handle == GizmoHandle::None && !ring) {
        const mesh::PickHit hit = mesh::Pick(*m, v, PickKindOf(_mode), lx, ly);
        if (_mode == EditMode::Object) objectHover = hit.Hit();
        else hover = hit.index;
    }
    if (handle != _hotHandle || hover != _hover || objectHover != _objectHover) {
        _hotHandle = handle;
        _hover = hover;
        _objectHover = objectHover;
        Repaint();
    }
}

bool MeshViewElement::HandleScroll(float dx, float dy) {
    const uint32_t mods = s_modifiersHook ? s_modifiersHook() : 0;
    if (_uvView) return UVScroll(dx, dy, mods);
    if (Element::ScrollIsWheel()) {
        // Blender: the wheel sizes soft selection's reach while it moves.
        if (SoftWheel(dy)) return true;
        if (_drag == Drag::Fly || _drag == Drag::PendingRight) {
            // Unity: the wheel sets the fly speed while flying.
            if (_flySpeed <= 0) _flySpeed = std::max(0.5, _camera.distance);
            _flySpeed *= std::exp(dy * 0.02);
            return true;
        }
        _holdAboveGround = false;
        mesh::Dolly(_camera, dy * kWheelDolly);
    } else if (mods & Modifier::Alt) {
        // A trackpad: Alt + two fingers orbit, as Alt turns a drag into one.
        OrbitBy(-dx, -dy);
    } else {
        // Two fingers pan, following the fingers as on the board.
        _holdAboveGround = false;
        mesh::Pan(_camera, dx, dy, View().height);
    }
    _cameraSet = true;
    Repaint();
    return true;
}

void MeshViewElement::HandleMagnify(float magnification) {
    if (_uvView) {
        UVZoom(std::exp(static_cast<double>(magnification)), _pointerX, _pointerY);
        return;
    }
    _holdAboveGround = false;
    mesh::Dolly(_camera, magnification * kMagnifyDolly);
    _cameraSet = true;
    Repaint();
}

void MeshViewElement::DispatchKeyboardEvent(KeyboardEvent& event) {
    const bool down = event.type == KeyEventType::Down;
    _held[kShift] = event.ShiftKey();
    if (_uvView) {
        // The UV Editor takes Space (held, a left drag pans) and nothing else.
        if (event.code == "Space") {
            _held[kSpace] = down;
            event.received = true;
            event.receivedBy = GetTestId();
            event.propagationStopped = true;
            return;
        }
        Element::DispatchKeyboardEvent(event);
        return;
    }
    int fly = -1;
    if (event.code == "KeyW") fly = kW;
    else if (event.code == "KeyA") fly = kA;
    else if (event.code == "KeyS") fly = kS;
    else if (event.code == "KeyD") fly = kD;
    else if (event.code == "KeyQ") fly = kQ;
    else if (event.code == "KeyE") fly = kE;
    bool taken = false;
    if (TakesNumber() && !event.CmdKey() && !event.AltKey() && !event.ShiftKey() && IsNumberCode(event.code)) {
        // Digits, a point, minus and Backspace drive the drag or the op.
        if (down) {
            const std::string before = _typed;
            TypeKey(event.code);
            if (_typed != before) {
                ApplyTyped();
                EmitTyped();
            }
        }
        taken = true;
    } else if (fly >= 0) {
        // Fly keys only while the right button is held (else they are the
        // editor's tool keys, which JS takes before they reach here).
        if (down && (_drag == Drag::PendingRight || _drag == Drag::Fly)) {
            if (!_held[fly]) _lastFly = std::chrono::steady_clock::now();
            _held[fly] = true;
            if (_drag == Drag::PendingRight) _drag = Drag::Fly;
            _flyMoved = true;
            taken = true;
            Repaint();
        } else if (!down && _held[fly]) {
            _held[fly] = false;
            taken = true;
        }
    } else if ((event.code == "Enter" || event.code == "NumpadEnter") && _live) {
        if (down) CommitLive();
        taken = true;
    } else if ((event.code == "Enter" || event.code == "NumpadEnter") && _drag == Drag::Gizmo) {
        // Applies the drag as it stands (a typed number's), before the release.
        if (down) {
            _drag = Drag::None;
            if (s_captureHook) s_captureHook(this, false);
            CommitGizmo();
            _hotHandle = GizmoHandle::None;
        }
        taken = true;
    } else if (event.code == "Space") {
        _held[kSpace] = down;
        taken = true;
    } else if (event.code == "KeyX" || event.code == "KeyV" || event.code == "KeyC") {
        taken = HoldSnap(event, down);
    }
    if (taken) {
        event.received = true;
        event.receivedBy = GetTestId();
        event.propagationStopped = true;
        return;
    }
    Element::DispatchKeyboardEvent(event);
}

void MeshViewElement::FlyTick() {
    if (s_modifiersHook) _held[kShift] = (s_modifiersHook() & Modifier::Shift) != 0;
    const auto now = std::chrono::steady_clock::now();
    const double dt = std::clamp(std::chrono::duration<double>(now - _lastFly).count(), 0.0, 0.05);
    _lastFly = now;
    if (_drag != Drag::Fly) return;
    const double f = (_held[kW] ? 1 : 0) - (_held[kS] ? 1 : 0);
    const double r = (_held[kD] ? 1 : 0) - (_held[kA] ? 1 : 0);
    const double u = (_held[kE] ? 1 : 0) - (_held[kQ] ? 1 : 0);
    if (f == 0 && r == 0 && u == 0) return;
    if (_flySpeed <= 0) _flySpeed = std::max(0.5, _camera.distance);
    const double step = _flySpeed * (_held[kShift] ? kFlyBoost : 1.0) * dt;
    mesh::FlyMove(_camera, f * step, r * step, u * step);
    _cameraSet = true;
    // Keep frames coming while a key is held.
    Repaint();
}

// Rendering.

void MeshViewElement::PrepareAll(IRenderer& renderer) {
    for (MeshViewElement* e : s_instances) e->Prepare(renderer);
}

void MeshViewElement::Prepare(IRenderer& renderer) {
    _renderer = &renderer;
    if (!VisibleInTree() || !GetParent()) return;
    if (!_sceneId.empty()) return PrepareScene(renderer);
    mesh::MeshEngine* engine = Engine();
    if (!engine) return;
    DropStaleLive();
    KeepBentCurrent();
    SyncJoints();
    FlyTick();
    PlayTick();
    PoseTick();
    CheckLive();
    if (_framePlane >= 0) FramePendingPlane();
    const Rect& r = GetLayoutRect();
    const Mat3 world = GetWorldTransform();
    const float scale = std::max(1e-3f, std::sqrt(world.m[0] * world.m[0] + world.m[1] * world.m[1]));
    const float dpr = renderer.GetDevicePixelRatio();
    const int w = std::clamp(static_cast<int>(std::lround(r.width * scale * dpr)), 1, 8192);
    const int h = std::clamp(static_cast<int>(std::lround(r.height * scale * dpr)), 1, 8192);
    const uint64_t revision = engine->Revision();
    if (!_overlayDirty && revision == _drawnRevision && w == _texW && h == _texH && _texture) return;
    if (_uvView) {
        PrepareUV(renderer, w, h);
        _texW = w;
        _texH = h;
        _drawnRevision = revision;
        _overlayDirty = false;
        _gizmoShapes = mesh::GizmoShapes{};
        MarkRenderDirty();
        return;
    }

    const mesh::MeshData& live = engine->Data();
    if (engine->ContentRevision() != _gridRevision) {
        _gridRevision = engine->ContentRevision();
        _gridStep = mesh::GridStepFor(live);
    }
    const double aspect = static_cast<double>(r.width) / std::max(1.0f, r.height);
    if (!_cameraSet) {
        _camera = mesh::FrameMesh(live, aspect);
        _cameraSet = true;
        double mn[3], mx[3];
        // As A frames it: between the chrome at the top and bottom.
        const double h = std::max(1.0f, r.height);
        if (!_skeletonId.empty() && SkeletonFrameBounds(&live, mn, mx)) mesh::FrameBounds(_camera, mn, mx, aspect, std::min(_frameInsetTop, h) / h, std::min(_frameInsetBottom, h) / h);
    }
    // A UV drag in the other view: its draft, so the picture follows it here.
    const mesh::MeshData& m = (_live && _live->preview) ? *_live->preview : _preview ? *_preview : _played ? *_played : _posedGlass ? *_posedGlass : _bent ? *_bent : engine->Draft() ? *engine->Draft() : live;

    mesh::EditorOverlay o = _kept;
    o.mode = _bare ? mesh::EditMode::Object : _mode;
    // Under the Paint tool the outline stays off: it sits on the silhouette,
    // where a colour is judged. The selection itself stands.
    o.objectSelected = _objectSelected && !_bare && _skeletonId.empty() && !_paintMode;
    // The Skeleton editor's glass is for joints: its UV seams stay the Mesh editor's.
    o.seams = _skeletonId.empty();
    o.objectHovered = _objectHover && !_bare;
    o.hover = _bare ? mesh::kNone : _hover;
    const mesh::CameraBasis basis = mesh::BasisOf(_camera);
    for (int k = 0; k < 3; ++k) {
        o.eye[k] = basis.eye[k];
        o.forward[k] = basis.forward[k];
    }
    o.ortho = _camera.ortho;
    o.grid = _grid && !_bare;
    o.gridStep = _gridStep;
    o.symmetry = _bare ? -1 : _symmetry;
    o.marks = _live ? mesh::LiveOpMarks(*_live, live) : _marks;
    const std::vector<void*> pictures = SlotPictures(m);
    const std::vector<void*> glows = SlotGlows(m, pictures);
    const auto given = [](void* p) { return p != nullptr; };
    const bool pictured = std::any_of(pictures.begin(), pictures.end(), given);
    o.uvs = pictured || std::any_of(glows.begin(), glows.end(), given);
    // Weights: the selected joints' weights at each corner, drawn plain.
    // A bare view (the board's preview) selects no joint: it draws Lit.
    const bool weightsView = _shading == kMeshShadingWeights && !_bare;
    const std::vector<uint32_t> weightJoints = weightsView ? SelectedJoints() : std::vector<uint32_t>{};
    if (weightsView) {
        o.uvs = false;
        o.weights = mesh::JointWeights(m, weightJoints);
    }
    // The other looks, and the Skeleton editor's glass, show no glow.
    if ((_shading == kMeshShadingLit || (_shading == kMeshShadingWeights && !weightsView)) && !(_xray && !_skeletonId.empty())) o.glowLayers = mesh::GlowLayers(m, glows.data(), glows.size());
    // The surface from the kept one when nothing it shows changed, else
    // built and kept anew; a renderer that keeps none draws it in the list.
    MeshDrawList list;
    SurfaceKey key;
    const bool keepable = &m == &live || &m == engine->Draft();
    if (keepable) {
        key.data = &m;
        key.revision = revision;
        key.mode = o.mode;
        key.hover = o.mode == mesh::EditMode::Face ? o.hover : -1;
        key.hoverPart = o.hoverPart;
        key.symmetry = o.mode == mesh::EditMode::Face ? o.symmetry : -1;
        key.uvs = o.uvs;
        key.weights = weightsView;
        key.weightJoints = weightJoints;
        key.glowLayers = o.glowLayers;
    }
    if (!keepable || !_surface || !(key == _surfaceKey)) {
        DropSurface();
        mesh::BuildEditorSurface(m, o, list);
        if (keepable && !list.triangles.empty()) {
            _surface = renderer.CreateMeshSurface(list);
            if (_surface) {
                _surfaceKey = key;
                list = MeshDrawList{};
            }
        }
    }
    mesh::AppendEditorOverlay(m, o, list);

    MeshViewSpec spec;
    spec.width = w;
    spec.height = h;
    spec.supersample = dpr >= 2.0f ? 1 : 2;
    spec.drawLines = true;
    spec.lineWidth = 1.25f * dpr;
    for (int i = 2; i < kMeshInkCount; ++i) spec.inkWidths[i] *= dpr;
    spec.lineColor[0] = spec.lineColor[1] = spec.lineColor[2] = 0.09f;
    spec.lineColor[3] = 0.8f;
    spec.selectedColor[0] = 1.0f; spec.selectedColor[1] = 0.62f; spec.selectedColor[2] = 0.16f; spec.selectedColor[3] = 1.0f;
    spec.selectedFaceMix = 0.55f;
    // X-ray (Blender's and Maya's): the surface at half strength over the
    // grid, every edge and vertex drawn, the hidden ones too.
    spec.xray = _xray;
    spec.ortho = _camera.ortho;
    const bool glass = _xray && !_skeletonId.empty();
    if (_xray) spec.surfaceColor[3] = glass ? kGlassSurfaceAlpha : kXraySurfaceAlpha;
    if (weightsView) {
        // The ramp is the colour: no picture, no slots.
    } else if (glass) {
        spec.surfaceColor[0] = spec.surfaceColor[1] = spec.surfaceColor[2] = kGlassSurfaceGrey;
        spec.vertexColors = false;
    } else {
        spec.albedo = pictures[0];
        mesh::FillSlotSpecs(m, pictures.data(), pictures.size(), spec, glows.data(), glows.size());
    }
    spec.shading = _shading == kMeshShadingWeights && !weightsView ? kMeshShadingLit : _shading;
    if (_light.on && spec.shading == kMeshShadingLit && !weightsView) spec.light = _light;
    if (_shading == kMeshShadingSlots) mesh::ApplySlotsLook(m, spec);
    spec.pixels = _pixels;
    _textured = o.uvs && pictured;
    // Near and far hold the mesh and the grid's faded reach.
    const double reach = mesh::BoundsRadius(m) + std::sqrt(_camera.target[0] * _camera.target[0] + _camera.target[1] * _camera.target[1] +
                                                           _camera.target[2] * _camera.target[2]) + _gridStep * o.gridLines;
    mesh::CameraMatrices(_camera, aspect, reach, spec.view, spec.projection);
    MeshSurfaceDraw kept;
    kept.surface = _surface;
    kept.albedo = pictures[0];
    kept.slots = spec.slots;
    kept.slotCount = spec.slotCount;
    void* tex = _surface ? renderer.RenderMeshViewDraws(list, &kept, 1, spec, _texture) : renderer.RenderMeshViewReusing(list, spec, _texture);
    if (tex && tex != _texture) {
        if (_texture) renderer.ReleaseTexture(_texture);
        _texture = tex;
    }
    _texW = w;
    _texH = h;
    _drawnRevision = revision;
    _overlayDirty = false;

    double pivot[3];
    if (!_bare && _tool != GizmoTool::Select && _drag != Drag::Box && Pivot(pivot)) {
        mesh::PickView v = View();
        mesh::DrawGizmo(_tool, v, pivot, _hotHandle, _gizmoShapes, _drag == Drag::Gizmo ? _gizmo.frame : FrameNow());
    } else {
        _gizmoShapes = mesh::GizmoShapes{};
    }
    if (!_bare && _drag != Drag::Box && Pivot(pivot)) AppendSoftShapes(pivot);
    MarkRenderDirty();
}

void MeshViewElement::Render(IRenderer& renderer, ITextEngine& textEngine) {
    (void)textEngine;
    _renderer = &renderer;
    const Rect& r = GetLayoutRect();
    if (_uvView) {
        RenderUV(renderer, r);
        return;
    }
    // The image planes, behind the mesh (its picture is clear where there is no surface).
    DrawPlanes(renderer, r);
    if (_texture) renderer.DrawTexturedQuad(r, _texture);
    if (JointsShown()) DrawJoints(renderer, r);
    DrawMarks(renderer, r);

    // The gizmo, then the box, in the viewport's own pixels.
    const float ox = r.x, oy = r.y;
    // Soft selection's vertices: one batch a colour, a small square each.
    if (!_gizmoShapes.dots.empty()) {
        for (uint8_t colour : {mesh::kGizmoSoft1, mesh::kGizmoSoft2, mesh::kGizmoSoft3, mesh::kGizmoSoft4}) {
            std::vector<float> v;
            std::vector<uint32_t> idx;
            constexpr float h = 2.5f;
            for (const auto& d : _gizmoShapes.dots) {
                if (d.color != colour) continue;
                const uint32_t b = static_cast<uint32_t>(v.size() / 2);
                v.insert(v.end(), {d.x - h, d.y - h, d.x + h, d.y - h, d.x + h, d.y + h, d.x - h, d.y + h});
                idx.insert(idx.end(), {b, b + 1, b + 2, b, b + 2, b + 3});
            }
            if (!idx.empty()) renderer.DrawTriangles(v.data(), v.size() / 2, idx.data(), idx.size(), GizmoColour(colour), ox, oy);
        }
    }
    for (const auto& s : _gizmoShapes.segments) {
        const float dx = s.x1 - s.x0, dy = s.y1 - s.y0, len = std::sqrt(dx * dx + dy * dy);
        if (len < 1e-3f) continue;
        const float nx = -dy / len * s.width * 0.5f, ny = dx / len * s.width * 0.5f;
        const float v[8] = {s.x0 + nx, s.y0 + ny, s.x1 + nx, s.y1 + ny, s.x1 - nx, s.y1 - ny, s.x0 - nx, s.y0 - ny};
        const uint32_t idx[6] = {0, 1, 2, 0, 2, 3};
        renderer.DrawTriangles(v, 4, idx, 6, GizmoColour(s.color), ox, oy);
    }
    for (const auto& t : _gizmoShapes.triangles) {
        const float v[6] = {t.x0, t.y0, t.x1, t.y1, t.x2, t.y2};
        const uint32_t idx[3] = {0, 1, 2};
        renderer.DrawTriangles(v, 3, idx, 3, GizmoColour(t.color), ox, oy);
    }
    for (const auto& d : _gizmoShapes.discs) {
        constexpr int kSides = 20;
        float v[(kSides + 1) * 2];
        uint32_t idx[kSides * 3];
        v[0] = d.x;
        v[1] = d.y;
        for (int i = 0; i < kSides; ++i) {
            const float a = 6.2831853f * static_cast<float>(i) / kSides;
            v[2 + i * 2] = d.x + d.radius * std::cos(a);
            v[3 + i * 2] = d.y + d.radius * std::sin(a);
            idx[i * 3] = 0;
            idx[i * 3 + 1] = 1 + static_cast<uint32_t>(i);
            idx[i * 3 + 2] = 1 + static_cast<uint32_t>((i + 1) % kSides);
        }
        renderer.DrawTriangles(v, kSides + 1, idx, kSides * 3, GizmoColour(d.color), ox, oy);
    }
    if (_drag == Drag::Box) {
        const Rect box(ox + static_cast<float>(std::min(_downX, _lastX)), oy + static_cast<float>(std::min(_downY, _lastY)),
                       static_cast<float>(std::fabs(_lastX - _downX)), static_cast<float>(std::fabs(_lastY - _downY)));
        renderer.FillRect(box, Color(1, 1, 1, 0.06f));
        renderer.StrokeRect(box, 1.0f, Color(1, 1, 1, 0.6f));
    }
    // The view cube, over everything.
    if (!_bare) RenderCube(renderer, r);
    Element::Render(renderer, textEngine);
}

} // namespace magerie
