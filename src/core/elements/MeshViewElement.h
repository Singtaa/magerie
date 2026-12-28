#pragma once

#include "elements/Element.h"
#include "elements/MeshViewScenes.h"
#include "mesh/MeshEditorDraw.h"
#include "mesh/MeshGizmo.h"
#include "mesh/MeshLiveOp.h"
#include "mesh/MeshShaping.h"
#include "mesh/MeshStroke.h"
#include "mesh/MeshSymmetry.h"
#include "mesh/MeshViewCube.h"
#include "mesh/MeshWeightPaint.h"
#include "mesh/anim/Animate.h"
#include "mesh/controls/Controls.h"

#include <array>
#include <chrono>
#include <functional>
#include <memory>
#include <string>
#include <vector>

namespace magerie {

namespace mesh { class MeshRegistry; class MeshEngine; }
class TextureRegistry;

// The 3D editor's viewport (docs/design/3d-mesh.md, 7.3 and 9.4): one
// editable mesh drawn by the mesh view pass into a texture this element owns,
// with the camera, hover, picking, box select and the Move, Rotate and Scale
// gizmos all native, so orbiting or dragging a gizmo is native input to a
// native render with no React commit per move.
//
// Rendering: PrepareAll, called by App just before the scene walk, re-renders
// each visible viewport whose camera, mesh, size or overlay changed; Render
// then draws the texture and the gizmo on top. A hidden one costs nothing.
//
// Input (section 10 and 11; Maya's and Unity's keys): Alt + left orbits,
// middle (or Alt + middle) pans, Alt + right and the wheel dolly, the right
// button held flies (look, with W A S D, Q down, E up, Shift faster); a right
// click that does not move is the menu. A plain left click selects (Shift
// toggles, Cmd removes, Cmd + Shift adds), a left drag on empty space box
// selects, a double-click on an edge selects its loop (Shift adds it, Cmd
// removes it), a left drag on a gizmo handle transforms, X V C held snap to
// the grid, vertices, edges (the magnet, SetSnap, holds one without a key).
// Trackpad: two fingers pan, Alt + two fingers orbit,
// pinch dollies. Pen: Space + drag pans, Alt + Cmd + drag dollies.

// A live modeling op (StartOp, MeshLiveOp.h) follows the pointer; a click or
// Enter applies it, Escape or a right click drops it, an undo under it too.
// A number typed during a gizmo drag on an axis or a live extrude, inset or
// bevel drives it instead of the pointer (TakesNumber), and the readout
// ("Move X  2.5 m") goes to JS as { type: "typed", text } (null when done).
// The view cube (MeshViewCube.h) sits top right: a click on an axis disc
// turns the camera to that side at once and makes it orthographic until
// the next orbit; a click on the cube switches
// perspective and orthographic; a drag on it orbits. Each sends
// { type: "view", name } ("Front", "Orthographic") for JS to show.
// JS hears what happened in words through one callback (setOnAction):
// { type: "edit", label } after an op made an undo step (JS appends the
// ActionLog step, node-graph's meshStep), { type: "selection", mode,
// count }, { type: "contextMenu", x, y } and { type: "camera" } when a
// camera move ends. JSX must not set pointer props on <magerie-mesh-view>:
// its pointer slots are native.
class MeshViewElement : public Element {
public:
    MeshViewElement();
    ~MeshViewElement() override;
    ElementKind GetKind() const override { return ElementKind::MeshView; }

    void SetMeshId(const std::string& id);
    void SetMode(mesh::EditMode mode);
    void SetTool(mesh::GizmoTool tool);
    void SetXray(bool xray) { if (SetPainted(_xray, xray)) _overlayDirty = true; }
    void SetGrid(bool grid) { if (SetPainted(_grid, grid)) _overlayDirty = true; }
    // The mesh alone, as the node's preview draws it: no grid, gizmo, view
    // cube or selection. The editor's way in and out (9.2) moves in bare.
    void SetBare(bool bare) { if (SetPainted(_bare, bare)) _overlayDirty = true; }
    // The magnet (section 14): a snap that holds without a key. A held X, V
    // or C still wins while it is down.
    void SetSnap(mesh::GizmoSnap snap) { _snap = snap; }
    // Symmetry across the plane of axis 0, 1 or 2 through the origin, -1 off
    // (MeshSymmetry.h): moves and ops in Component Mode run mirrored.
    void SetSymmetry(int axis) {
        if (!SetPainted(_symmetry, axis)) return;
        _overlayDirty = true;  // the mirror's light
        EmitSelection();       // and the mirrored count change with it
    }
    // Soft selection (MeshShaping.h; Blender's Proportional Editing, Maya's
    // Soft Select) over Move, Rotate, Scale and Shrink/Fatten in Component
    // Mode. Its reach shows on the vertices and round the pivot; the wheel
    // resizes it mid-drag and says so: { type: "softRadius", radius }.
    void SetSoftSelect(const mesh::SoftSelect& soft);
    // The gizmo's axes (MeshGizmo.h GizmoFrame): 0 Global, 1 Normal (the
    // selection's), 2 Custom (the frame SetCustomOrientation kept; Global
    // until one is kept). Component Mode only: Object Mode is Global.
    void SetOrientation(int orientation);
    // Keeps the selection's frame as Custom and turns to it (Blender's
    // Create Orientation, Maya's Set to Component). False with no selection.
    bool SetCustomOrientation();
    // Turns to a side as a click on the view cube's disc does ("x", "-z"...):
    // orthographic until the next orbit. False for another word.
    bool TurnTo(const std::string& part);
    // Bumped by JS when the mesh changed outside the viewport (an undo).
    void SetMeshRevision(double revision) {
        if (!SetPainted(_jsRevision, revision)) return;
        _overlayDirty = true;
        SettleLive();
    }
    void SetCamera(const mesh::OrbitCamera& camera);
    // Image planes (MeshEditorDraw.h), each with the TextureRegistry id of
    // its picture: drawn behind the mesh in the views that face them, never
    // picked.
    struct PlaneSlot {
        mesh::ImagePlane plane;
        std::string texture;
    };
    void SetPlanes(std::vector<PlaneSlot> planes);
    // Marks over the mesh (MeshViewElementMarks.cpp): a dot at each place,
    // x y z in the mesh's space, drawn over the surface and never picked
    // (Pose Check's faults). Empty: none.
    void SetMarks(std::vector<float> xyz);
    void SetKeptMarks(std::vector<float> xyz);
    // The material's picture on the surface (Set A 4), by TextureRegistry
    // id, as the node's preview draws it: wherever the mesh has UVs. Empty:
    // the plain grey surface.
    void SetAlbedo(const std::string& texture) { if (SetPainted(_albedo, texture)) _overlayDirty = true; }
    // Further material slots' pictures by slot (index 0 unused): texture ids, "" for none.
    void SetSlotAlbedos(std::vector<std::string> textures) {
        if (textures == _slotAlbedos) return;
        _slotAlbedos = std::move(textures);
        _overlayDirty = true;
        MarkRenderDirty();
    }
    // The light each material slot gives off (its material's Emissive) by
    // slot, slot 0's first: texture ids, "" for none.
    void SetSlotGlows(std::vector<std::string> textures) {
        if (textures == _slotGlows) return;
        _slotGlows = std::move(textures);
        _overlayDirty = true;
        MarkRenderDirty();
    }
    // The canvas the albedo is painted on (a CanvasRegistry id; empty: none).
    // Once it moves past where it stood when the albedo last settled (a new
    // SetMeshRevision or this call), both views draw its live output in the
    // albedo's place, so a stroke shows on the model as it is made, and the
    // settled albedo takes over again at the next SetMeshRevision
    // (docs/design/3d-hand-paint-workflow.md, item 1). Checked once a frame.
    void SetLiveCanvas(const std::string& canvasId);
    // Clip playback (MeshViewElementPlay.cpp): the view's mesh shown playing
    // one of its clips, a pose shown and never kept, as the bend is. Each
    // change of the clock and every frame while playing sends { type:
    // "playback", clip, time, frame, frames, length, playing }. Null stops
    // it and the mesh goes back to rest.
    struct Playback {
        std::string clip;
        bool playing = false;
        double speed = 1;
        bool loop = true;
        double rangeStart = 0, rangeEnd = -1;  // -1: to the clip's end
        bool setTime = false;                  // move to `time` (a scrub)
        double time = 0;
    };
    void SetPlayback(const Playback* playback);
    void StepPlayback(int frames);
    // How the surface is lit (MeshView.h's MeshShading), and Pixels: the
    // albedo sampled nearest. An Alt-click that does not move picks the
    // albedo's texel under the pointer ("pickColor").
    void SetShading(int shading) { if (SetPainted(_shading, shading)) _overlayDirty = true; }
    void SetPixels(bool pixels) { if (SetPainted(_pixels, pixels)) _overlayDirty = true; }
    // A chosen light in place of the editor's under Lit (docs/design/
    // mesh-light.md); `on` false: the editor's light. A scene's view keeps
    // the scene's own.
    void SetLight(const MeshSceneLight& light);
    // Paint on the model (docs/design/3d-paint-on-model.md): a left press
    // with no Alt or Space is left to the element's parent, the editor's
    // stroke handler, and nothing hovers; navigation stays.
    void SetPaintMode(bool on);
    bool PaintMode() const { return _paintMode; }
    // The weight brush (docs/design/3d-weight-brush.md 3): while on, a left
    // drag on the model (off a joint) paints the selected joint's weights on
    // the engine's draft, dab by dab, and lands as one paintWeights op. The
    // radius is in points on screen; Symmetry paints the twin joint too.
    struct WeightBrushSpec {
        bool on = false;
        mesh::WeightBrush mode = mesh::WeightBrush::Add;
        double radius = 40;
        float strength = 0.5f;
        float value = 1.0f;
    };
    void SetWeightBrush(const WeightBrushSpec& spec);
    // How many dabs the stroke in hand has laid (0 with none): a test reads it.
    int WeightStrokeDabs() const { return _weightStroke ? _weightStroke->dabs : 0; }
    // The body a stroke paints: the one the eye sees, posed by a clip or a
    // Show Joints bend, else the mesh at rest. Its UVs and faces are the
    // rest mesh's; only the places move.
    const mesh::MeshData* PaintBody() const;
    // 0 at rest; else a number that changes whenever the pose does (a
    // projector keeps its baked surface while it holds).
    uint64_t PaintPose() const;
    // A snapshot of PaintBody now (refcount 1, a copy when posed: a played
    // body is rewritten in place each frame); "" with no mesh.
    std::string PaintSnapshot() const;
    // The surface under a point (element-local) on PaintBody: face, its part,
    // the picture's place, and screen pixels per UV unit there (SurfaceScale).
    // False over nothing. A mesh with no UVs is hit, `mapped` false.
    struct SurfaceHit { int32_t face = -1; int part = 0; double u = 0, v = 0; double pixelsPerUV = 0; bool mapped = true; };
    bool SurfaceAt(double lx, double ly, SurfaceHit& hit) const;
    // What a stroke drawn over this view is on (mesh/MeshStroke.h): window
    // points, x and y in turn. In the UV Editor by the faces' places in the
    // layout, and `uv` is the stroke's own box there (u0, v0, u1, v1).
    struct StrokeHit {
        std::vector<mesh::StrokeFace> faces;
        const mesh::MeshData* body = nullptr;
        bool flat = false;
        double uv[4] = {0, 0, 0, 0};
    };
    StrokeHit FacesUnder(const std::vector<double>& points, bool loop) const;
    // The view's camera as a projection needs it.
    mesh::PickView PaintView() const { return View(); }
    // A window point in the element's own points.
    void LocalPoint(float x, float y, double& lx, double& ly) const { Local(x, y, lx, ly); }
    // The UV Editor (Set A 5): this view shows the mesh's UV layout flat
    // over its picture (the albedo, or the UV checker without one) in place
    // of the 3D view, and works on islands: a click selects the island under
    // it (the faces, shared with the 3D view), a drag moves it, the box round
    // the selection scales from a corner and turns just outside one (Shift:
    // 15 degree steps), one undo step a drag (uvTransform). The scroll pans,
    // Cmd-scroll and a pinch zoom; F frames the selection, A the picture.
    void SetUVView(bool uv);
    // The material slots the UV Editor shows: those that draw with the
    // picture it lies over (the albedo). The islands of any other slot are
    // not drawn, picked, moved or framed there (3d-material-slots.md 6).
    void SetUVSlots(mesh::SlotMask slots);
    const mesh::OrbitCamera& GetCamera() const { return _camera; }
    // The Skeleton editor (MeshViewElementJoints.cpp): the engine mesh id of
    // a skeleton whose joints draw over this view's mesh (the glass body)
    // and take the left button: a click selects a joint, a drag moves the
    // selection, the Joint tool clicks new joints in. Empty: off.
    void SetSkeleton(const std::string& id);
    void SetJointTool(bool on);
    // Show Joints (MeshViewElementBend.cpp): the view's own mesh's rig drawn
    // over it, read-only, as the Skeleton editor draws joints. A click on a
    // joint selects it; with one selected the Rotate gizmo sits on it and a
    // drag bends the body there (a pose shown, never kept: no op, no step).
    // Escape, an edit or another mesh goes back to rest.
    void SetShowJoints(bool on);
    // The Skeleton editor's Animate view (MeshViewElementPose.cpp): the rig
    // controls drawn on the skeleton's pose in place of its joints at rest,
    // the glass skinned with the pose. A click on a control or the body picks
    // a joint, or a limb's IK square, pole or a hand's gear; Rotate (and
    // Move, for a control that moves) poses it, and a square or pole drags
    // in the view: the Skeleton node's live pose while dragging, one pose op
    // on release.
    void SetPosing(bool on);
    // The Skeleton node a pose drag sets the live pose of.
    void SetSkeletonNode(const std::string& nodeId) { SetPainted(_skeletonNode, nodeId); }
    // A template's controls (JSON text, by joint name), shown while the
    // skeleton stores none.
    void SetControlDefaults(const std::string& json);
    // Control groups neither drawn nor picked (face, props, extras and hands by default).
    void SetHiddenGroups(std::vector<std::string> groups);
    // The Skeleton overlays (joint dots, bones, control lines): sized with
    // the body (World, the default) or in fixed px (Screen).
    void SetOverlayWorld(bool world);
    void SetOverlayMul(double mul);   // the user's Overlay Scale, 0.5 to 3
    void SetFrameInsets(double top, double bottom);  // F and A frame between chrome this tall at the top and bottom
    // Animate: the picked IK, pole or curl control ("" none). Picking one
    // lets the joints go, picking a joint lets it go.
    const std::string& PickedControl() const { return _controlSel; }
    void PickControl(const std::string& name);
    // Animate: a control's own values over the kept ones (a slider's
    // { control, roll?, rock?, toeTap?, curl?, spread? } as JSON), the live
    // pose while it runs; `commit` keeps it as one pose op. "" puts the kept
    // pose back.
    void PoseControl(const std::string& entryJson, bool commit);
    // The gear drag's entry at pointer x: {"control", "curl"}.
    std::string CurlDragEntry(double lx) const;
    // Animate: the clip shown at `frame` (of the played clip) and every
    // view of a wearer showing its pose there (the live pose). A keyed clip
    // (anim/Keys.h): a drag or slider keys it there (one key op) in place of
    // posing. With `layer`, one of the clip's edit layers (any clip, imported
    // too; anim/ClipEdit.h): the clip shows in FK and a drag keys the layer
    // there (one layerKey op). Any other clip only shows. "" back to the kept
    // pose.
    void SetEditClip(const std::string& clip, double frame, const std::string& layer = std::string());
    std::vector<uint32_t> SelectedJoints() const;
    // Sets the joint selection (ids not in the skeleton are dropped).
    void SelectJoints(const std::vector<uint32_t>& ids);
    void SetOnAction(std::function<void(const std::string& json)> fn) { _onAction = std::move(fn); }

    // A camera drag or a fly is running: the editor's letter keys pass to
    // this element then (W is Move, and forward while flying).
    bool IsNavigating() const;
    // Escape's chain (9.1): cancels a running drag ("cancelled"), else clears
    // the selection ("cleared"), else "none" (the editor leaves).
    std::string Escape();
    // F frames the selection (all when none), A everything (FrameBounds).
    void Frame(bool all);
    // A plane just pinned: when that view's plane first draws (its picture
    // in, the camera along it), frame it and the mesh together. An orbit
    // first lets it go. 0 Front, 1 Side, 2 Top.
    void FramePlane(int view) { _framePlane = view; Repaint(); }
    // A modeling op on the mode's selection (MeshModeling.h): extrude, inset,
    // bevel and loopCut start live (the pointer sizes them); the others apply
    // at once. False when it does not apply. `at` is merge's.
    // `params`: more members for the op's record, a JSON object ("" none):
    // Tris to Quads' faceAngle and shapeAngle. A record the mesh refuses is
    // sent as {"type":"notice","text":<why>}, as is Select Unpaired's count.
    bool StartOp(const std::string& name, const std::string& at, const std::string& params = std::string());
    // Which ops apply to the selection now, as JSON (the menu's rows).
    std::string AvailableOps() const;
    // The Select menu and its keys (13.2): all, none, invert, grow, shrink,
    // linked, and in Edge selection loop and ring of the selected edges.
    // False when it does not apply (Object Mode takes all, none, invert).
    bool SelectBy(const std::string& by);
    // After an undo or a redo: the selection's count to JS, and a redraw.
    void NoteSelection() { EmitSelection(); Repaint(); }
    // The Parts panel (mesh/MeshParts.h): the part under its pointer lit
    // faintly in every mode (-1: none), and a row's parts selected as faces
    // ("set", "add" or "remove"; Face Mode only, MeshViewElementParts.cpp).
    void SetHoverPart(int part) { if (SetPainted(_kept.hoverPart, part)) _overlayDirty = true; }
    bool SelectParts(const std::vector<int>& parts, const std::string& how);
    // Scene mode (docs/design/3d-scene-node.md 8.1, phase 1;
    // MeshViewElementScene.cpp): a scene id ("" none) draws that scene in
    // place of a mesh, looked at and picked, never edited. The selection
    // (object ids) set from JS (the Hierarchy) sends nothing back.
    void SetSceneId(const std::string& id);
    void SetSceneSelection(std::vector<uint32_t> objects);
    static void SetScenes(MeshViewScenes* scenes) { s_scenes = scenes; }
    static MeshViewScenes* GetScenes() { return s_scenes; }
    // A gizmo drag on an axis or a live extrude, inset or bevel: a typed
    // number drives it (digits, a point, minus; Backspace edits; Enter or
    // the release applies). The editor lets Backspace and Delete through.
    bool TakesNumber() const;
    // Tests and the agent: mode, tool, hover, the drag, object selection,
    // the selection count and the camera, as JSON.
    std::string StateJson() const;

    void Render(IRenderer& renderer, ITextEngine& textEngine) override;
    void DispatchKeyboardEvent(KeyboardEvent& event) override;
    void OnDetach() override;

    static void SetMeshRegistry(mesh::MeshRegistry* registry) { s_registry = registry; }
    static mesh::MeshRegistry* GetMeshRegistry() { return s_registry; }
    // Where an image plane finds its picture by id.
    static void SetTextureRegistry(TextureRegistry* registry) { s_textures = registry; }
    static TextureRegistry* GetTextureRegistry() { return s_textures; }
    // A canvas's live picture by id: its revision (it moves on each stroke
    // step) and its output texture. False for no such canvas. App installs
    // it: canvas sits above elements.
    using LiveCanvasLookup = std::function<bool(const std::string& canvasId, uint64_t& revision, std::string* texture)>;
    static void SetLiveCanvasLookup(LiveCanvasLookup lookup) { s_liveCanvas = std::move(lookup); }
    // Pointer capture, a repaint request, the modifier keys held now (a
    // scroll carries none: Alt + two fingers orbits), and where the pointer
    // is now in the window (a live op started from the menu begins there:
    // the viewport saw no move while the menu was up).
    static void SetAppCallbacks(std::function<void(Element*, bool)> capture, std::function<void()> requestRepaint,
                                std::function<uint32_t()> modifiers, std::function<Point()> pointer = nullptr) {
        s_captureHook = std::move(capture);
        s_repaintHook = std::move(requestRepaint);
        s_modifiersHook = std::move(modifiers);
        s_pointerHook = std::move(pointer);
    }
    // Renders every visible viewport that needs it (App, before the walk).
    static void PrepareAll(IRenderer& renderer);

private:
    // PendingTweak: Move pressed on a part (Maya's tweak); a drag moves it.
    // Cube: pressed on the view cube; a move past the threshold orbits.
    enum class Drag : uint8_t { None, PendingLeft, PendingTweak, Box, Gizmo, PendingOrbit, Orbit, Pan, Dolly, PendingRight, Fly, Cube, JointPress, JointEmpty, SoftRing, WeightStroke };

    mesh::MeshEngine* Engine() const;
    const mesh::MeshData* Mesh() const;  // the live preview during a gizmo drag
    mesh::PickView View() const;
    bool Local(float x, float y, double& lx, double& ly) const;
    bool VisibleInTree() const;
    void Prepare(IRenderer& renderer);
    void Repaint();
    void Emit(const std::string& json) { InvokeHandler(_onAction, [&](const auto& h) { h(json); }); }

    void HandlePointerDown(PointerEvent& e);
    void HandlePointerMove(PointerEvent& e);
    void HandlePointerUp(PointerEvent& e);
    bool HandleScroll(float dx, float dy);
    void HandleMagnify(float magnification);
    void UpdateHover(double lx, double ly);
    void ClickSelect(double lx, double ly, uint32_t modifiers);
    void BoxSelect(uint32_t modifiers);
    bool StartGizmo(double lx, double ly);
    bool BeginMove(mesh::GizmoHandle handle, double lx, double ly);
    bool PressTweak(double lx, double ly, uint32_t modifiers);
    void StartTweak(double lx, double ly);
    void UpdateGizmo(double lx, double ly);
    void ApplyMatrix();
    bool TypeKey(const std::string& code);
    // X, V and C held: the gizmo snaps to the grid, vertices, edges.
    bool HoldSnap(const KeyboardEvent& event, bool down);
    void ApplyTyped();
    void ClearTyped();
    void EmitTyped();
    void CommitGizmo();
    void CancelDrag();
    void CommitLive();
    void CancelLive();
    void DropStaleLive();
    // `command`: the op as the Action Bar replays it (mesh::CommandRecord),
    // "" for an edit that is not a command (a drag, an undo).
    void EmitEdit(const std::string& command = std::string());
    void EndCameraMove();
    void FlyTick();
    mesh::CubePart CubeHit(double lx, double ly) const;
    void PressCube(mesh::CubePart part);
    void RenderCube(IRenderer& renderer, const Rect& r);
    // An orbit (any way) leaves a view the cube made orthographic.
    void Orbited();
    /** An orbit by a pointer or trackpad step, held above the ground when it began in a flat side view. */
    void OrbitBy(double dx, double dy);

    // Scene mode's half (MeshViewElementScene.cpp).
    MeshViewScenes* SceneOf() const;
    void PrepareScene(IRenderer& renderer);
    void SceneClick(double lx, double ly, uint32_t modifiers);
    void SceneFrame(bool all);
    std::string SceneEscape();
    std::string SceneStateJson() const;
    void EmitSceneSelection();
    // Move (W) on the picked objects: the gizmo at their origins' middle; a
    // drag sends each object's place under its parent, live, then once on
    // the release ("commit") or "cancel" (the JS side makes the one step).
    bool ScenePivot(double out[3]) const;
    bool BeginSceneMove(mesh::GizmoHandle handle, double lx, double ly);
    void UpdateSceneMove();
    void EndSceneMove(bool commit);
    void EmitSceneMove(const char* phase);
    struct SceneFrameStats {
        uint64_t frames = 0, triangles = 0;
        uint32_t draws = 0, cells = 0, visibleCells = 0, instances = 0, visibleInstances = 0;
        double cpuMs = 0;   // the last frame's cull, gather and encode
    };
    static MeshViewScenes* s_scenes;
    std::string _sceneId;
    std::vector<uint32_t> _sceneSelected;
    int32_t _scenePlacement = -1;   // the last click's placement in a set
    uint64_t _sceneDrawnRevision = 0;
    double _sceneDrawnTime = 0;
    uint64_t _sceneDrawnLive = 0;   // LivePoseEpoch() drawn
    std::vector<MeshSprite> _sceneSprites;   // the scene's effects, kept across frames
    std::vector<MeshSpritePicture> _scenePictures; // the pictures its sprites name
    uint64_t _sceneGridRevision = ~0ull;
    SceneFrameStats _sceneFrame;
    bool _sceneMoving = false;
    std::vector<uint32_t> _sceneMoveObjects;
    std::vector<double> _sceneMoveStart;   // each object's place under its parent as the drag began, x y z

    // The UV Editor's half (MeshViewElementUV.cpp).
    enum class UVDrag : uint8_t { None, Press, Move, Scale, Turn, Pan };
    enum class UVHandle : uint8_t { None, Inside, Corner, Turn };
    void PrepareUV(IRenderer& renderer, int w, int h);
    void RenderUV(IRenderer& renderer, const Rect& r);
    void UVPointerDown(PointerEvent& e, double lx, double ly);
    void UVPointerMove(double lx, double ly, uint32_t modifiers);
    void UVPointerUp(PointerEvent& e, double lx, double ly);
    // A click's island: set, or with Shift / Cmd as a click in the 3D view.
    void UVPickIsland(double lx, double ly, uint32_t modifiers);
    bool SpaceHeld() const;
    bool UVScroll(float dx, float dy, uint32_t modifiers);
    void UVZoom(double factor, double lx, double ly);
    void UVFrame(bool all);
    void UVCancel();
    // Screen (local px) to UV and back, through the view's centre and reach.
    double UVScale() const;
    void ToUV(double lx, double ly, double& u, double& v) const;
    void FromUV(double u, double v, double& lx, double& ly) const;
    // The selected faces' UV box [u0, v0, u1, v1]; false with none selected.
    bool UVSelectionBox(double box[4]) const;
    UVHandle UVHandleAt(double lx, double ly, int* corner) const;
    // A face the UV Editor works on: not hidden, of a slot it shows, and
    // selected.
    bool UVHeld(const mesh::MeshData& m, size_t face) const;
    // Unwrap, Pack, Flip or Unstack kept to the islands shown: the faces the
    // op names in place of its own.
    std::string UVShownOp(const std::string& name, const std::string& op) const;
    std::string UVStateJson() const;

    // The Skeleton editor's half (MeshViewElementJoints.cpp).
    mesh::MeshEngine* SkeletonEngine() const;
    const mesh::Rig* SkeletonRig() const;
    void EmitJoints();
    // The joint selection lives in the engine whose rig it is (the
    // skeleton's in the Skeleton editor, else the mesh's own), so a pick is
    // a selection step (docs/design/3d-selection-undo.md). _jointSel is the
    // view's copy of it, the ids its rig has.
    mesh::MeshEngine* JointEngine() const;
    std::vector<uint32_t> LiveJoints(const std::vector<uint32_t>& ids) const;
    // A new joint selection: into the engine, a step when `commit`, and the
    // "joints" event.
    void SetJointSel(std::vector<uint32_t> next, bool commit = true);
    // The engine's selection after an undo or redo: taken, and the event.
    void SyncJoints();
    double JointRadius() const;
    double JointReach() const;
    std::vector<double> JointRadii(const mesh::Rig& rig) const;
    // World joint balls: the part of its shortest link a ball's radius may
    // take, how fast the ball shrinks under that (a power), the part of the
    // way to the nearest other joint it may reach, the least it is
    // of the body-level ball, and the most it grows on screen over its size
    // at the opening framing.
    static constexpr double kJointBoneFraction = 0.25;
    static constexpr double kJointFalloff = 1.6;
    static constexpr double kJointNeighbourFraction = 0.3;
    static constexpr double kJointWorldFloor = 0.1;
    static constexpr double kJointScreenCap = 2.0;
    double ControlReach() const;
    double OverlayUnit(const mesh::OrbitCamera& camera) const;
    double OverlayRefUnit() const;
    double OverlayScale() const;
    float OverlayWidth(float px, double scale) const;
    float OverlayEdge(double scale) const;
    std::vector<std::array<double, 3>> JointPlaces() const;
    // Per joint: no vertex leans on it or below it, and a sibling gives its parent a bone (drawn as a dot).
    std::vector<bool> LooseJoints(const mesh::Rig& rig) const;
    int32_t JointAt(double lx, double ly) const;
    bool ViewPlaneHit(const double through[3], double lx, double ly, double out[3]) const;
    bool JointsPointerDown(double lx, double ly, uint32_t modifiers);
    void JointsPointerMove(double lx, double ly);
    void JointsPointerUp(Drag drag, double lx, double ly);
    void UpdateJointHover(double lx, double ly);
    std::string JointsEscape();  // clears the joint selection, else "none"
    void PlaceJoint(double lx, double ly);
    bool RunSkeletonOp(const std::string& opJson, std::string* result = nullptr);
    void DrawJoints(IRenderer& renderer, const Rect& r);
    // The one selected joint's hinge: its axis as a line in the axis's
    // gizmo colour and its range as an arc the bone sweeps (Build: at rest;
    // Animate: carried by the parent's turn, so the range stays put while
    // the joint turns within it). `rot` is that carry, 9 numbers, column-major.
    void DrawHingeGuide(IRenderer& renderer, const Rect& r, size_t joint, const double origin[3], const double rot[9]);
    // The Move/Rotate gizmo's colour for axis 0 X, 1 Y, 2 Z.
    static Color AxisColour(int axis);
    std::string JointsStateJson() const;
    bool JointBounds(double mn[3], double mx[3]) const;
    // The glass body and the joints together (F, A and the first view);
    // false with neither.
    bool SkeletonFrameBounds(const mesh::MeshData* body, double mn[3], double mx[3]) const;
    // Show Joints and the bend (MeshViewElementBend.cpp).
    bool OwnJoints() const;     // Show Joints on, the Skeleton editor off, the mesh rigged
    bool JointsShown() const;   // the Skeleton editor's joints or the mesh's own
    bool BendPivot(double out[3]) const;
    bool BeginBend(mesh::GizmoHandle handle, double lx, double ly);
    void ApplyBend();
    void CommitBend();
    void CancelBend();
    void ClearBend();
    // Playback (MeshViewElementPlay.cpp).
    void PlayTick();
    void PosePlayed();
    void LiveTick();            // a wearer: its skeleton's live pose (mesh/anim/LivePose.h)
    void SkinPlayed(const std::vector<double>& world);
    void StopPlayback();
    void EmitPlayback();
    // The Animate view (MeshViewElementPose.cpp).
    std::vector<double> PosingWorld() const;   // the skeleton's joints' world matrices as shown
    std::vector<std::array<double, 3>> PosedPlaces() const;
    const std::vector<mesh::controls::Control>& ShownControls() const;
    const std::vector<mesh::ControlValue>& ShownValues() const;   // the controls' values as shown (a drag's while it runs)
    // The pose Animate shows and edits when no drag runs: the open keyed
    // clip's at its frame, else the kept pose.
    const std::vector<mesh::JointPose>& EditedPose() const;
    const std::vector<mesh::ControlValue>& EditedValues() const;
    const mesh::KeyedClip* EditedClip() const;
    // The open clip, keyed or not (null: the kept pose).
    const mesh::Clip* OpenClip() const;
    // A drag keys the open clip's picked edit layer: one it has, or on a
    // clip the editor does not key, one the first key adds.
    bool LayerTarget() const;
    // Whether the open clip has the layer named for the view to key.
    bool HasEditLayer() const;
    // An open clip shown from its played tracks (a picked layer, or a clip
    // that is not keyed): no keyed values to edit.
    bool ShownFromTracks() const;
    // A drag or slider has something to key: no clip open (the pose op),
    // a keyed clip, or a layer target. A clip only shown takes none.
    bool Keyable() const;
    // The op a drag or slider commits: the pose op, or a key op at the
    // open clip's frame. `setJson` is the set list's text.
    std::string PoseOrKeyOp(const std::string& setJson) const;
    std::string LayerKeyOp(const std::string& setJson) const;
    bool ControlHidden(const mesh::controls::Control& c) const;   // its group hidden
    bool ControlShown(const mesh::controls::Control& c, const std::vector<mesh::ControlValue>& values) const;
    int32_t LimbOfJoint(uint32_t joint, const std::vector<mesh::ControlValue>& values) const;   // the IK control in IK over it, -1 none
    const mesh::controls::Control* PickedControlOf() const;   // _controlSel's, while shown
    bool ControlMatrix(const mesh::controls::Control& c, double out[16]) const;   // an IK or pole control's world, as shown
    void SetControlSel(const std::string& name, bool commit = true);  // a selection step unless `commit` is false
    std::string WithControlDefaults(std::string op) const;   // the op carrying the template's controls, so they are stored
    int32_t ControlOfJoint(int32_t joint) const;   // the shown FK control on a joint, -1 for none
    struct ControlCurve {
        size_t control = 0;
        int32_t joint = -1;
        std::vector<std::vector<std::array<float, 2>>> lines;   // screen polylines, the viewport's own pixels
        std::array<float, 2> centre = {0, 0};                  // where the control sits
        std::array<float, 2> tip = {0, 0};                     // the point farthest from the joint
        std::vector<std::array<float, 2>> guide;                // a pole's line from its limb's middle joint
    };
    std::vector<ControlCurve> ControlCurves() const;
    int32_t ControlIndexAt(double lx, double ly) const;   // the shown control under the pointer (ShownControls' index), -1 for none
    int32_t ControlAt(double lx, double ly) const;        // the joint whose FK control is under the pointer, -1 for none
    int32_t GlassJointAt(double lx, double ly) const;     // the joint carrying most of the body under the pointer
    bool PosePointerDown(double lx, double ly, uint32_t modifiers);
    void PosePointerMove(double lx, double ly);
    void PosePointerUp(Drag drag, double lx, double ly);
    bool PosePivot(double out[3]) const;
    bool PosePivotFor(mesh::GizmoTool tool, double out[3]) const;
    mesh::GizmoFrame PoseGizmoFrame() const;
    bool BeginPoseDrag(mesh::GizmoHandle handle, double lx, double ly, mesh::GizmoTool tool);
    void ApplyPoseDrag();
    void ApplyControlDrag();
    void CommitPoseDrag();
    void CancelPoseDrag();
    void PoseTick();            // the glass skinned with the shown pose
    void PoseHover(double lx, double ly);
    void DrawControls(IRenderer& renderer, const Rect& r);
    std::string ControlsStateJson() const;
    void RebuildBent(const std::vector<std::array<double, 4>>& keys);
    void KeepBentCurrent();     // the mesh changed under the bend
    void EmitJointHover();
    size_t BentCount() const;  // joints the bend turns

    // The selected elements of the mode's kind, by index, and their vertices.
    std::vector<int32_t> SelectedOfMode() const;
    std::vector<int32_t> SelectedVertices() const;
    bool Pivot(double out[3]) const;
    bool RunOp(const std::string& opJson, bool* edit = nullptr, std::string* why = nullptr);
    void ConvertSelection(mesh::EditMode from, mesh::EditMode to);
    // Ends a selection gesture: one step in the engine's history (`merge`
    // folds it into the one before), then the count to JS.
    void EmitSelection(bool merge = false);
    // The planes facing the camera, behind the mesh, in the viewport's rect.
    void DrawPlanes(IRenderer& renderer, const Rect& r);
    void DrawMarks(IRenderer& renderer, const Rect& r);
    void DrawMarkSet(IRenderer& renderer, const Rect& r, const std::vector<float>& marks, float rimRadius, float dotRadius, Color colour);
    int PlanesShown() const;
    // The shaping half (MeshViewElementShaping.cpp).
    mesh::GizmoFrame FrameNow() const;
    void PlanSoftMove();
    void ReplanSoft();
    bool SoftWheel(float dy);
    // Soft selection's circle on screen: its centre, radius and pixels a
    // metre at the pivot's depth (false: soft off or no circle drawn).
    bool SoftRing(double& cx, double& cy, double& r, double& perMetre) const;
    bool OnSoftRing(double lx, double ly) const;
    bool StartSoftRing(double lx, double ly);
    void DragSoftRing(double lx, double ly);
    void SetSoftRingHot(bool hot);
    void AppendSoftShapes(const double pivot[3]);
    std::string SoftStateJson() const;
    // "x", "y", "z", or "" with symmetry off.
    std::string SymmetryWord() const { return _symmetry >= 0 ? std::string(1, "xyz"[_symmetry]) : std::string(); }

    static mesh::MeshRegistry* s_registry;
    static TextureRegistry* s_textures;
    static LiveCanvasLookup s_liveCanvas;
    static std::function<void(Element*, bool)> s_captureHook;
    static std::function<void()> s_repaintHook;
    static std::function<uint32_t()> s_modifiersHook;
    static std::function<Point()> s_pointerHook;
    static std::vector<MeshViewElement*> s_instances;

    std::string _meshId;
    mesh::EditMode _mode = mesh::EditMode::Object;
    mesh::GizmoTool _tool = mesh::GizmoTool::Select;
    bool _xray = false;
    bool _grid = true;
    bool _bare = false;
    double _jsRevision = 0;
    mesh::OrbitCamera _camera;
    bool _cameraSet = false;   // false: framed on the first render
    bool _objectSelected = true;
    std::function<void(const std::string&)> _onAction;
    std::vector<PlaneSlot> _planes;
    std::string _albedo;
    std::vector<std::string> _slotAlbedos;
    std::vector<std::string> _slotGlows;
    // Each slot's picture for this frame, slot 0's the albedo (MeshViewElementParts.cpp).
    std::vector<void*> SlotPictures(const mesh::MeshData& m) const;
    // Each slot's glow for this frame, beside `pictures` (SlotPictures).
    std::vector<void*> SlotGlows(const mesh::MeshData& m, const std::vector<void*>& pictures) const;
    std::string _liveCanvas;
    uint64_t _liveBase = 0;    // its LiveRevision when the albedo last settled
    uint64_t _liveDrawn = 0;   // the revision the last redraw asked for
    int _shading = 0;          // MeshShading
    MeshSceneLight _light;     // SetLight; off: the editor's
    bool _pixels = false;
    bool _paintMode = false;
    // The weight brush and its stroke in hand (MeshViewElementWeights.cpp).
    WeightBrushSpec _weightBrush;
    struct WeightStroke {
        std::shared_ptr<mesh::MeshData> draft;  // the engine's draft while it runs
        uint16_t joint = 0, twin = 0;           // rig indices; twin == joint: none
        bool mirrored = false;
        int axis = -1;
        std::vector<uint8_t> touched;           // by vertex index
        double lastX = 0, lastY = 0;            // the last dab, element points
        int dabs = 0;
    };
    std::unique_ptr<WeightStroke> _weightStroke;
    // A left press with the brush on: a joint picks it, else a stroke starts.
    void WeightPress(double lx, double ly, uint32_t modifiers);
    bool StartWeightStroke(double lx, double ly);
    void MoveWeightStroke(double lx, double ly);
    void EndWeightStroke();
    void DropWeightStroke();
    bool WeightDabAt(double lx, double ly);
    bool LiveCanvas(uint64_t& revision, std::string* texture = nullptr) const;
    void SettleLive();
    void CheckLive();
    // The albedo to draw: the live canvas's output while it is ahead of the
    // settled albedo, else the albedo.
    std::string AlbedoNow() const;
    void PickColour(double lx, double ly);
    bool _textured = false;    // the last render drew the albedo

    // Hover: the element under the pointer (Component Mode), the mesh
    // (Object Mode), the gizmo handle.
    int32_t _hover = mesh::kNone;
    bool _objectHover = false;
    mesh::GizmoHandle _hotHandle = mesh::GizmoHandle::None;
    double _pointerX = -1, _pointerY = -1;  // local, last seen

    Drag _drag = Drag::None;
    double _downX = 0, _downY = 0, _lastX = 0, _lastY = 0;
    uint32_t _downModifiers = 0;
    int32_t _tweak = mesh::kNone;          // the part a tweak press is on
    // The last click on an edge: a second one there soon after is a
    // double-click, which selects the edge's loop (Maya).
    int32_t _clickEdge = mesh::kNone;
    double _clickX = 0, _clickY = 0;
    std::chrono::steady_clock::time_point _clickAt{};
    bool _flyMoved = false;
    mesh::GizmoDrag _gizmo;
    std::shared_ptr<mesh::MeshData> _preview;
    std::unique_ptr<mesh::LiveOp> _live;   // a modeling op the pointer sizes
    std::vector<float> _marks;             // a refused op's points (xyz), until the next op
    mesh::EditorOverlay _kept;             // what each frame's overlay starts from (the hovered part)
    uint64_t _liveRevision = 0;            // the mesh it began on (an undo drops it)
    std::vector<int32_t> _moving;          // vertex indices the drag moves
    std::vector<uint8_t> _movingMask;      // by vertex index
    std::vector<float> _movingStart;       // their positions at the press
    mesh::SymmetricMove _mirror;           // with symmetry: who follows whom
    int _symmetry = -1;
    // Soft selection: the drag's selection (its seeds) and each mover's share
    // (empty: all whole); the shares shown off a drag, kept by a key.
    mesh::SoftSelect _soft;
    std::vector<int32_t> _movingSelected;
    std::vector<float> _movingWeight;
    std::vector<std::pair<int32_t, float>> _softShares;
    std::vector<mesh::Vec3> _softNormals;
    uint64_t _softKey = 0;
    size_t _softReached = 0;
    // The circle as a handle: hovered, and a drag's pixels from the pointer
    // to the circle at the press (so the circle does not jump to it).
    bool _softRingHot = false;
    double _softRingGrab = 0;
    // The gizmo's orientation, the Custom frame, the Normal frame's cache.
    int _orientation = 0;
    double _custom[3][3] = {{1, 0, 0}, {0, 1, 0}, {0, 0, 1}};
    bool _hasCustom = false;
    mutable mesh::GizmoFrame _frame;
    mutable uint64_t _frameKey = 0;
    int _framePlane = -1;  // FramePlane: the view waiting to show
    void FramePendingPlane();
    std::string _typed;                    // the number typed so far ("" none)
    std::string _readout;                  // the readout last sent (EmitTyped)
    double _matrix[16] = {1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1};

    // Held keys (codes), for fly and snapping.
    bool _held[8] = {};  // W A S D Q E Space Shift
    bool _snapX = false, _snapV = false, _snapC = false;
    // V went down over a gizmo and no press came since: let go, it was a tap.
    bool _tapV = false;
    mesh::GizmoSnap _snap = mesh::GizmoSnap::None;   // the magnet's
    std::chrono::steady_clock::time_point _lastFly{};
    // Playback: the clip by name, its clock, and the posed copy drawn in the
    // mesh's place, its vertices rewritten in place each frame.
    std::string _playClip;
    mesh::anim::PlaybackClock _clock;
    std::chrono::steady_clock::time_point _lastPlay{};
    std::shared_ptr<mesh::MeshData> _played;
    std::shared_ptr<mesh::Rig> _playedRig;
    uint64_t _playedContent = 0;
    uint64_t _playedClipRevision = 0;
    double _posedAt = -1;
    // The live pose's version skinned into _played (0: none shown).
    uint64_t _liveVersion = 0;
    // Counts every new pose (a clip frame posed, a bend rebuilt): PaintPose.
    uint64_t _poseRevision = 0;
    std::vector<double> _playWorld;
    std::vector<float> _playPositions;
    double _flySpeed = 0;  // metres a second; 0 until the first fly

    // The view cube: the part under the pointer, the one pressed; whether
    // the cube made it orthographic.
    mesh::CubePart _cubeHover = mesh::CubePart::None;
    mesh::CubePart _cubePress = mesh::CubePart::None;
    bool _autoOrtho = false;
    bool _holdAboveGround = false;  // this orbit began in a flat side view

    // The texture and what it shows.
    IRenderer* _renderer = nullptr;
    void* _texture = nullptr;
    int _texW = 0, _texH = 0;

    bool _uvView = false;
    mesh::SlotMask _uvSlots = mesh::kAllSlots;
    double _uvCentre[2] = {0.5, 0.5};
    double _uvReach = 0.55;                // half the shorter side, in UV
    UVDrag _uvDrag = UVDrag::None;
    UVHandle _uvPressOn = UVHandle::None;
    int _uvCorner = 0;                     // 0..3: u0v0, u1v0, u1v1, u0v1
    double _uvBox[4] = {0, 0, 0, 0};       // the selection's box at the press
    double _uvMove[6] = {1, 0, 0, 1, 0, 0};
    bool _uvMoving = false;                // _uvMove is drawn
    // The mesh with the drag's UVs, handed to the engine as its draft each
    // move so the 3D view shows the picture following the drag (made on the
    // drag's first move, over the faces it moves).
    std::shared_ptr<mesh::MeshData> _uvDraft;
    std::vector<int32_t> _uvDraftFaces;
    void* _checker = nullptr;              // the UV checker, made once
    bool _downButtonRight = false;         // the UV press is a right one
    uint64_t _drawnRevision = 0;
    bool _overlayDirty = true;   // camera, hover, mode, drag: re-render
    // The surface kept on the GPU (IRenderer::CreateMeshSurface) while what
    // it shows holds: an orbit redraws only the overlay. Only the engine's
    // own mesh or draft is kept (a drag's preview changes in place).
    struct SurfaceKey {
        const mesh::MeshData* data = nullptr;
        uint64_t revision = 0;
        mesh::EditMode mode = mesh::EditMode::Object;
        int32_t hover = -1;
        int hoverPart = -1;
        int symmetry = -1;
        bool uvs = false;
        bool weights = false;                  // the Weights view
        std::vector<uint32_t> weightJoints;    // whose weights it draws
        std::vector<uint8_t> glowLayers;       // the slots laid again as light
        bool operator==(const SurfaceKey&) const = default;
    };
    void* _surface = nullptr;
    SurfaceKey _surfaceKey;
    void DropSurface();
    double _gridStep = 0.5;
    uint64_t _gridRevision = 0;
    mesh::GizmoShapes _gizmoShapes;

    std::string _skeletonId;
    bool _jointTool = false;
    std::vector<uint32_t> _jointSel;
    int32_t _jointHover = -1;              // joint index under the pointer
    uint32_t _jointPress = 0;              // the joint pressed (0: empty glass)
    uint32_t _jointDownModifiers = 0;
    bool _jointDragging = false;
    double _jointMove[3] = {0, 0, 0};      // the drag so far, metres

    bool _showJoints = false;
    // The bend: each joint's turn from its parent (x, y, z, w), empty at
    // rest; the bent copy drawn and picked in place of the mesh.
    std::vector<std::array<double, 4>> _bendKeys, _bendStart;
    std::shared_ptr<mesh::MeshData> _bent;
    uint64_t _bentRevision = 0, _bentContent = 0;
    bool _bending = false;

    // The Animate view.
    bool _posing = false;
    std::string _skeletonNode;
    std::string _controlDefaults;   // JSON text
    std::vector<std::string> _hiddenGroups = {"face", "props", "extras", "hands"};
    double _overlayMul = 1;         // Overlay Scale: times the overlays' line widths, dots and IK handles
    double _frameInsetTop = 0;      // points chrome covers at the view's top and bottom (F and A frame between)
    double _frameInsetBottom = 0;
    bool _overlayWorld = true;      // Skeleton overlays sized with the body, not in px
    std::string _controlSel;        // the picked IK, pole or curl control
    std::string _controlPress;      // the square or pole pressed, dragged once the pointer moves
    bool _curlDragging = false;     // a hand's gear dragged: its curl follows the pointer across
    float _curlFrom = 0;            // the gear's curl when the drag began
    int32_t _controlHover = -1;     // ShownControls' index under the pointer
    bool _poseDragging = false;
    std::string _poseDragControl;   // the control a drag moves ("" a joint)
    std::vector<mesh::JointPose> _poseStart, _poseDrag;
    std::vector<mesh::ControlValue> _valuesStart, _valuesDrag;
    std::vector<double> _poseDragWorld;
    uint64_t _poseDragTick = 0;
    std::string _editClip;          // the keyed clip Animate keys ("" the kept pose)
    double _editFrame = 0;
    std::string _editLayer;         // the open clip's layer a drag keys, made by the first if new ("" none)
    mutable const mesh::Rig* _editFor = nullptr;   // what _editPose was made for
    mutable std::string _editClipFor;
    mutable std::string _editLayerFor;
    mutable double _editFrameFor = -1;
    mutable std::vector<mesh::JointPose> _editPose;
    mutable std::vector<mesh::ControlValue> _editValues;
    const mesh::Rig* _editLiveRig = nullptr;   // the live pose set for the open clip
    double _editLiveFrame = -1;
    mutable const mesh::Rig* _controlsFor = nullptr;
    mutable std::string _controlsDefaultsFor;
    mutable std::vector<mesh::controls::Control> _controls;
    std::shared_ptr<mesh::MeshData> _posedGlass;
    uint64_t _posedGlassKey = 0, _posedGlassContent = 0;
    const mesh::Rig* _posedGlassRig = nullptr;

    std::vector<float> _poseMarks;  // setMarks: Pose Check's dots (MeshViewElementMarks.cpp)
    std::vector<float> _keptMarks;  // setKeptMarks: the faults the body had before a conform
};

} // namespace magerie
