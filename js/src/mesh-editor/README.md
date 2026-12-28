# mesh-editor/

The 3D editor: a Mesh node opened over the board (design:
`docs/design/3d-mesh.md` sections 9 to 11 and 14), and the Skeleton editor,
a Skeleton node opened the same way (`docs/design/3d-rigging-plan.md`
section 2). Tier 7, a feature.

- **Imports:** components, keybindings, commands, theme, tooltip, the mesh
  engine's directory (`mesh`) and node-graph's `meshStep`.
- **Entry:** `index.ts` only.

## How it works

- **State:** `useMeshEditor()` gives the app one controller: the open session
  (node id, its name, its preview camera), the mode (Object, Vertex, Edge,
  Face) and the tool (Select, Move, Rotate, Scale). The mode and tool last
  across sessions. `editNode(node)` opens a Mesh node; `leave()` hands the
  viewport's camera to the app's `onLeave`, which keeps it on the node, so
  the preview shows the last view.
- **The Skeleton editor** (`SkeletonEditor.tsx`): `editNode` on a Skeleton
  node opens a session of kind `"skeleton"`. The shell is shared
  (`editorShell.ts`: the backdrop, the stage, growing from the node's
  `skeleton-preview-<id>` and shrinking back), so the way in, Done and
  Escape are the Mesh editor's. Its title bar reads Model | Build |
  Animate (`SkeletonView`, docs/design/3d-skeleton-mesh-ports.md 5): Model
  is `OpenEditor` itself on the node's own mesh (`skeletonForNode`, the
  engine mesh that holds the joints), every mode and tool a Mesh node has,
  and its menu's Add Shape (Model only: a primitive beside what is
  there, the joints kept) starts one; Build and Animate are this editor. The node's own mesh
  (while no Mesh node is wired into Mesh 1, the board's `meshOneWired`) and
  the meshes wired to it (the board's `wearers`) are joined into a glass
  mesh of the editor's own (`glassNodes`), drawn X-ray
  and released on leaving; the viewport's `skeleton` prop draws the joints
  over it and takes the left button (native). The Joint tool (J), Mirror
  (Symmetry X on the viewport, `removeJoints` with `mirror`), the
  right-click menu (Add Skeleton, a row a template from `templateChoices`:
  the shipped ones, the template files picked before (the
  `skeletonTemplateFiles` setting, five), the one this skeleton carries,
  then Choose Template File...; fitted to the glass's box, a file's
  template carried in the skeleton), Delete, Select All
  and the low-left card (the selected joint's name, renamed on Enter, and
  how it may turn: Motion Ball or Hinge, a hinge's Axis and Range, a ball's
  range per axis, `JointMotionRows.tsx`, the `jointMotion` op) are
  here. Every edit is `recordEdit` on the Skeleton node.
  Animate (Tab) draws the rig controls on the kept pose (native,
  `MeshViewElementPose.cpp`); its card (`PoseCard`) names the picked
  control in plain words (`controlNames.ts` over the native
  `mesh::controls::PlainName`, which the undo labels use too: "foot.L.ik"
  reads "Left Foot"; the data keeps the code name), switches a picked arm or leg between IK and FK (the `ikfk` op),
  and gives a foot's square Roll, Rock and Toe Tap and a hand's gear Curl
  and Spread (the view's `poseControl`: live while dragging, one step on
  release); a drag across the gear itself curls the fingers the same way
  (right closes them, a full curl over 160 points). Every pose op carries the template's controls, so the first
  stores them.
  Animate's timeline (`SkeletonTimelineDock.tsx` over `skeletonTimeline.ts`,
  the shared `timeline/` Timeline): New Clip (the `newClip` op) keys the pose
  at frame 0; the dock opens the clip on the view (`editClip(clip, frame)`),
  so a drag, a slider or the IK / FK switch commits a `key` op at the
  playhead instead of a pose op, one step each. Rows a limb (group and side:
  "Left Arm", "Body"), folding over a row a joint or control; a key move or
  scale is a `key` `move`, the row's key mark a `key` on all of it. Scrub
  and play set the view's frame, which shows the clip on every wearer (the
  live pose). The view's `frameInsets` are the title bar's pills and, in
  Animate, the timeline, so A and F frame the body between them; Animate
  opening, and a clip opening (the timeline grows), frame it so too. In a clip, Reset and Back to Rest Pose key rest at the
  playhead (`key` `reset`) and Delete takes the selected keys (`key`
  `remove`, each at its own frame). A right-click on a key mark opens Linear, Smooth and Hold (the keys' ease checked; a picked key's menu is the selection's): `key` `ease` + `keys`, one step. The clip's name renames in place
  (NodeListRowLabel); the arrow beside it opens the clip's menu (the clips,
  New Clip, Rename Clip, Length, Frame Rate, Delete Clip: `clipSettings`
  and the `clip` op's remove). A rename carries to each Scene's blocks
  playing the clip on an object wired from the Skeleton or a wearer, in the
  same step (`node-graph/mesh/meshHistory.ts`, the scene's `renameClip` op).
  The clip menu lists every clip; one the editor does not key (an imported
  one) opens over its edit (`clipEditTimeline.ts`, `src/core/mesh/anim/ClipEdit.h`),
  its own keys untouched: a Time row of retime pins (the key mark is
  `retime` `add` at the playhead, a move the `retime` op's new pins,
  Delete takes them) and a row a layer, folding over a row a joint it keys
  (a move is `layerKey` `move`, Delete `layerKey` `remove`). Add Layer is
  in the clip menu (`clipLayer` `add`, picked); a layer's row holds its
  weight (PropertyPercent) and mute (`clipLayer`), a press on its name picks
  it. The view opens the clip with the picked layer (`editClip(clip, frame,
  layer)`): it shows the clip in FK and a drag keys the layer at the
  playhead (`layerKey` `pose`), one step; with no layer the gizmo does not
  show.
  The joint dots, bones and control lines size with the body (the view's
  `overlaySize`, from Settings > 3D > Skeleton > Overlay Size: World, the
  default, or Screen), times the view's `overlayScale` (Overlay Scale beside
  it, 50% to 300%: line widths, joint dots and IK handles).
- **Overlay:** `<MeshEditor>` draws the backdrop and the native viewport
  (`<magerie-mesh-view>`, `src/core/elements/MeshViewElement`) over the whole
  window; the title bar stays above it. The board stays mounted underneath,
  so leaving takes one frame and there is no `documentKey` bump.
- **Native input:** the camera (Alt and the mouse buttons, the wheel, the
  trackpad, fly), hover, click and box select with Maya's modifiers, and the
  gizmos with X, V and C snapping are all native. JS hears what happened
  through one `onAction` callback: `edit` (the controller's `recordEdit`
  appends one step to the document's journal, from the `getLog` option,
  with `meshStep`, so the board's Undo walks the editor's edits too),
  `selection`, `contextMenu` and `camera`.
- **Keys:** `keys.ts` declares them in the modal `edit:mesh` scope (the
  board's keys are not reached; app keys such as Save are). Undo and Redo
  are the board's, so the editor binds Cmd+Z and Cmd+Shift+Z itself and
  runs the board's history (`onUndo`, `onRedo`), after the mesh's own
  selection steps: each selection and mode switch is a step there, in
  order with the edits, never on the board, the mode coming back with it
  (docs/design/3d-selection-undo.md). The viewport takes focus
  on opening, so a held X, V or C reaches it. V is also the board's pointer
  key: while a gizmo is up it goes on to the viewport, which tells a tap
  (Select) from a hold (the snap) on the release (`usePointerKey`).
  `useMeshKey` binds each; `registerMeshEditorKeys` lists them on the
  Shortcuts page. While the camera moves, the tool letters pass to the
  viewport (W is Move, and forward while flying). Escape runs the chain:
  turn the laser off, else cancel the drag or a live op, else clear the
  selection, else leave.
- **Duplicate, Copy, Paste** (`useMeshCopies.ts`): Cmd+D,
  Cmd+C and Cmd+V, Unity's. A copy is a part of its own, named after its
  source ("Cube" gives "Cube 2"; a paste into a mesh without the name keeps
  it), the whole selection, in Face Mode, with Move up unless a transform
  tool is: one undo step. They work on whole faces: Face Mode first (its
  own selection step), from Object Mode every face. Duplicate is the
  `duplicate` op with `part: "new"` (`runOp("duplicate", "part")`);
  Copy keeps `magerie.mesh.pieceBytes` (the faces, no skeleton or weights)
  for the session, and Paste is `join` with `part: "new"`, so it lands in
  any Mesh or Skeleton node's mesh where it was copied from.
- **UV Editor:** the title bar's Panels > UV Editor row sets the controller's `uvOpen`;
  `<MeshEditor>` then halves the stage: the 3D view on the left, a second
  `<magerie-mesh-view uvView>` on the same mesh on the right. Native, it
  picks, moves, scales and turns islands; its `uvSelect` puts the 3D view in
  Face Mode so the picked faces show there, and its right-click menu
  (`uvMenuItems`) offers Unwrap, Pack and Add Layout to Picture. It shows
  one picture with the islands of every slot on it; `UVEditorPane.tsx`
  picks which (a selected face's, or the chip's list) and `uvPictures.ts`
  groups the slots (docs/design/3d-material-slots.md section 6). The 3D
  menu's UV submenu (`UV_ROWS`, with Mark Seam and Clear Seam in Edge Mode)
  runs the same ops.
- **Add Layout to Picture** (`uvLayout.ts`): finds the Image node wired into
  the Mesh node's Material's Albedo, draws the outlines at its size
  (`magerie.mesh.uvLayout`) and hands the texture to that node's own layer
  op (`addPicture`, through the board's `MeshEditorBoard.addLayout` and
  `GraphCommandBridge.imageLayerAction`), so it is one undo step on the
  board. A port id matches bare or with its node's id in front
  (`isSamePortId`): a wire dragged on the board is stored as
  `<id>-in-albedo`. With nothing wired, the editor's notice names the input
  it looked in and says what to wire.
- **Voice Notes:** `voiceSurface.ts` names what a laser stroke or a click in the
  editors is on: faces, part and material, the place on the picture, joints
  (docs/design/voice-notes.md 10.2i; `editor3d/`'s `useVoiceSurface` has the rest).
- **Laser:** G (the board's laser key) sets the controller's `laser`; the
  board's `LaserPointerOverlay` (from node-graph) then draws in screen space
  over the viewport and takes the drags, with the board's Alt hold and
  window copy. V (the board's pointer key: Select), a tool key, Escape or
  the title bar's button turns it off; G only turns it on, as on the board.
  Each opening starts with it off.
- **Modeling:** the right-click menu (`meshMenus.ts`) lists the mode's
  modeling tools that apply now (the viewport's `availableOps()`); a row or
  its key calls `runOp`. The viewport runs the
  op natively: extrude, inset, bevel and loop cut follow the pointer until a
  click or Enter, the rest apply at once, and each reports one `edit`.
- **Selection:** a double-click on an edge selects its loop (native, Shift
  adds); Cmd+A, Cmd+Shift+I, > and < and the menu's Select rows call the
  viewport's `selectBy`, which runs the `select` op's selectors.
- **Typed numbers:** during a gizmo drag on an axis or a live extrude, inset
  or bevel, digits go to the viewport (`takesNumber()`; the editor's Delete
  and Backspace keys stand down), and `MeshReadout` shows the words the
  viewport sends in a `typed` action.
- **View cube:** native, in the viewport (drawn and hit there, so an orbit
  repaints it with no React commit); its `view` action ("Front",
  "Orthographic", and where the cube's bottom is) shows in `MeshViewName`,
  which fades after a moment.
- **The way in and out (9.2):** `MeshEditor` grows a stage from the node's
  preview (`mesh-preview-<id>`) to the window in `MESH_EDITOR_MOTION_MS`
  while the backdrop fades in; on leaving, the board is live at once and
  `ClosingEditor` (the controller's `closing`) shrinks a viewport of its
  own back into the node, in the node's material and look, ending when its
  stage lands there. The viewport
  draws `bare` (no grid, gizmo, view cube or selection) while it moves, so
  its first and last frames are the node's own picture. Native transitions
  run it; a stage is sized in numbers throughout, as a dropped size cuts a
  running size transition and one not laid out yet has none to start from.
- **Lasting choices:** the mode, the tool, X-ray and the snap live in the
  controller (`useMeshEditor`), so they last from one session to the next.
- **Title bar:** `useMeshEditorTitleBar(editor, options)` returns the
  content of the three pills, which `TitleBar`'s `editorContent` prop puts
  in its own pills: Undo and Redo; the breadcrumb, the four modes as glyphs
  (tooltips name them and their keys) and Done, the board's name dropped
  first when the bar is narrow (`compact`); and seven tool slots (tools
  only, related ones folded): Select, Transform (a flyout:
  Move W, Rotate E, Scale R, Axes, Soft Select...; its face the last
  transform tool, a dot on it while Soft Select is on), Paint, the laser,
  Snap and Symmetry (flyouts of their settings), Panels (a flyout:
  Hierarchy, UV Editor, Image Planes, ticked while open). The flyouts are the
  board's `ToolGroupFace` and `ToolFlyout` (panels/ToolGroup.tsx), the title
  bar drawing an open one (`flyout`) over a click-away backdrop, so a second
  press on the button closes it. Transform and Panels centre under their
  button; Snap and Symmetry open from the button's outer edge on the tools
  pill's side (panels `menuLeftUnder`: right-aligned on the Mac, left-aligned
  on Windows, where the pills swap). The magnet's flyout sets the controller's `snap`, the
  viewport's sticky snap (a held X, V or C wins); X-ray, a row of the Shading
  menu (Z, or View > Shading in the right-click menu), sets `xray`, which the viewport draws see-through and
  picks through.
- **Symmetry:** the tools pill's Symmetry flyout (Off, X, Y, Z) sets the
  controller's `symmetry`, which the viewport adds to every transform and
  modeling op it runs (`src/core/mesh/MeshSymmetry.h`). Mirror sits in the
  right-click menu in every mode.
- **Image planes** (`MeshPlanesPanel.tsx`): the picture button before the
  magnet opens a panel that pins one of the board's Image nodes as the
  open node's Front, Side or Top plane, with a height in metres. The planes
  are the node's `planes` param (one undo step a change). The editor reads
  them, the board's pictures and each picture's texture through the
  `board` prop (`MeshEditorBoard`; App builds it in `useAppMeshEditor`).
  The viewport draws them natively (`setPlanes`) behind the mesh, only in
  the orthographic view along each one's axis, and never picks them.
- **Inspector** (`MeshPartInspector.tsx`, in the Hierarchy's `detail` slot):
  one submesh selected whole shows its name, counts,
  Position, Rotation and Scale (its frame, `src/core/mesh/MeshPartFrame.h`),
  three numbers a row to drag or type; a drag moves the part as it goes
  (`applyLive`, no step) and lands as one `partFrame` step at its end, a
  typed value at Enter. The Apply Transforms button runs `applyFrame` on
  all three; a row's check mark, shown on hover while the row is off rest,
  applies that row alone; the row menu's Apply Transforms keeps Blender's
  Location, Rotation, Scale, All Transforms, Rotation & Scale. Pinned by
  `js/tests/mesh-part-inspector.test.tsx`.
- **Hierarchy** (`MeshPartsPanel.tsx`, the mesh adapter over
  `editor3d/`'s `HierarchyPanel`, which owns the rows, eyes, search and
  folds): the layers button docks the
  panel at the right, the viewports narrowed beside it; it stays open from
  editor to editor until the button closes it. The parts (`info().parts`,
  the table's order) at each level the parts first, then the folders (a
  part's `group` is its folder path, "Gear/Hands": the file's group extra,
  else its grouping nodes); folders in folders, indented a column a level,
  each folding, its eye, lock and count over everything in it. Per part: grip,
  name (double-click renames), variant (or the slot mark), triangles, lock,
  eye. The name comes first: the grip, the triangles, the lock and the eye
  show while the pointer is on the row, a locked part's lock and a hidden
  one's eye at rest too (editor3d/HierarchyRow.tsx). An eye click hides
  or shows; a drag down the eyes paints every row it crosses one way, one
  undo step; Alt-click shows that part (or folder) alone, and again every
  part. A row click selects its parts' faces in Face Mode (`selectParts`;
  Shift adds, or takes away a part all selected), a pick in the view lights
  the row, and hover tints the part in the view (`setHoverPart`). The grip
  moves a part, or a folder with all in it, into the folder of the row above
  where it lands (never into itself). F2 (`mesh.parts.rename`) renames the
  row the selection is; the panel is focusable, so a row press takes the keys
  from the search field. Row menu: Rename, Show Only,
  Lock, Move Selected Faces Here, New Part from Selection, Merge Selected
  Parts Here, Delete Part; folder menu: Rename Folder, Show Only, Lock,
  Delete Folder (what is in it moves up a level). The bottom row: the eye button's menu
  (Show All, Hide All, Reset to Default, Set as Default: the `parts` op's
  `reset` and `setDefault`), New Part (the selection, else an empty part)
  and New Folder (the selected parts). Search is the shared `SearchField`.
  One left and right edge (spacing.md) for title, search, rows, empty text
  and buttons, pinned by its test. Every change is one op and one undo step
  (`MeshPartsActions.apply`); the panel reads the mesh on every
  `onMeshChange` and the view's selection on its `selection` action. The
  one rule (`src/core/mesh/MeshParts.h`): an edit changes only shown,
  unlocked parts.
- **The right-click menus** (`meshMenus.ts`: show only
  what applies, and group the rest): a row that does not apply to the mode
  and selection is left out, never greyed. Each mode's most-used ops stand
  at the top; the rest sit in the groups Mode, Cut, Join, Delete, Shading,
  UV, Symmetry, Check, Select and View, and an empty group is left out.
  Symmetry (`symmetryRows`, also under the tools pill's Symmetry button):
  Symmetrize +X to -X and -X to +X (the selected faces in Face Mode, the
  whole mesh else; the symmetry's axis, X when off), Select Unpaired
  (where the halves differ, in two tiers in the notice: no twin, and off
  by a hair), Snap to Symmetry (the near twins put exact, vertices moved
  only; the shown, unlocked parts only, by the one rule in Parts below)
  and Symmetry Tolerance... (`MeshSymmetryPanel.tsx`: the pairing
  tolerance, Auto from the mesh's size, about 1 mm on a 1.3 m body; every
  Symmetry row passes it as runOp's params). Check > Check Body...
  (`MeshCheckBodyPanel.tsx`, docs/design/check-body.md; each kind by its plain name from `checkBodyLabels.ts`, a kind this build lacks greyed) measures the mesh
  against a profile, a standard written as data: a row a rule, pass, fail
  or not checked, measured again on every mesh change. The profile is the
  last one opened (the `lastCheckBodyProfile` setting), else the shipped
  example. A failed row's click (`pickCheckBodyRow`) takes the view to the
  offenders' mode and selects them through the viewport's `checkBody` op.
  Failures only hides the passing rows. Copy Report copies the report as
  text. The panel has no backdrop, so the view stays live under it. A row the mesh
  refuses says why in the notice (the viewport's `notice` action). The UV Editor's
  menu (`uvMenuItems`) keeps the same rule. Knife and Edge Slide are
  live tools the viewport runs (`src/core/mesh/MeshLiveOp.h`). Edge Mode's
  Split at Selected Loops (the `splitAtLoops` op, `MeshParts.h`) sorts the
  faces into one submesh per piece the selected loops cut off; a loop that
  doesn't close says so in the notice.
- **The material** (`useBoardAlbedo` in `MeshEditor.tsx`): the Mesh
  node's output texture (its material's albedo, the one its preview draws)
  from `board.textureOf`, set on the viewport as `albedo`; the view draws it
  wherever the mesh has UVs (`state.textured`). A stroke repaints that
  texture in place under the same id, so `board.revisionOf` (the node's
  settle count) rides along as `meshRevision` and redraws both views.
- **The triangle readout** (`MeshTriangleCount.tsx`): low left, the shown
  parts' triangles as the .glb writes them, following every edit and undo;
  while a part is hidden the whole mesh's beside it ("3,100 triangles
  (4,219 with hidden parts)").
- **The view chip** (`MeshViewChip.tsx`): above the triangle count, the
  view's name while it is not Lit under Studio ("Slots", "Value, Pixels",
  "Warm Noon"); a click goes back to Lit under Studio with Pixels off. A shading row picked again goes back to the
  view before (`toggleMeshShading`).
- **The Action Bar** (`EditorActionBar.tsx`, Action Bar 2 phase 4): the
  board's bar over the editor, holding the editor's own slots
  (`workspace.viewBars.mesh` / `.skeleton`, the stores built in
  `app/useAppMeshEditor.ts`). The digits are the bar's in every view: a digit
  replays a bound mesh command on the selection (a refusal notice when it
  cannot), Cmd+Alt+digit binds the last mesh command (after a stroke on the
  model, the Paint tool), Cmd+digit keeps the tool in hand. While a number is
  typed into a live op the digits are the op's. The bar rises on a rest at
  the window's bottom edge, empty or not, as on the board.
  Up in an editor under 1000 pt (`CROWDED_WIDTH`) it reaches the low left:
  the triangle count hides under it, and the view chip and the joint card
  sit above it (`lowLeftFloor`).
- **The View and Shading menus** (`viewMenuItems` from `editor3d`, `meshShadingItems` in
  `meshMenus.ts`): backtick opens the View menu at the pointer (1 Front,
  3 Side, 7 Top, 5 Flat), Z the Shading menu (8 Lit, 9 Unlit, 0 Value,
  M Slots, P Pixels, X X-ray, and a Light submenu with no key: Studio, Warm
  Noon, `mesh/lights.ts`), Blender's View and Shading pies. The menu's
  `pickKeys` option lets the old keys pick inside; the right-click View
  group has one Shading row that opens the same menu.
- **Rig rows** (`MeshRigTools.tsx`): on a mesh with a skeleton, the
  right-click menu adds Use Template Skeleton, one row (preparing a map is an
  agent's work, the `conform_skeleton` tool, so there are no map or template
  pickers here): the template the skeleton carries or fits, else the humanoid;
  a shipped map the body's names fit, else one proposed from its joints
  (`mapForBody`); one undo step, then a card of two lines (what was mapped and
  how, the faults by kind or none), the whole report in plain words under
  Details. Pose Check > the template's stock poses shows the body in one (a
  posed copy, `magerie.mesh.posePreview`), the vertices at fault marked red on
  it and counted in a card low left, by part too; shown parts only, a fault
  counting 25% past its line (`POSE_FLOOR`). After a Conform in this editor it
  compares: a copy of the body from before is kept, the pose put on it through
  the report's `from` map, and only the faults the conform added show red, the
  body's own smaller and amber (`setKeptMarks`). No edit records while it
  shows, and Escape returns to rest. Show Joints (checked, on by itself after
  a Conform) draws the mesh's own joints over it
  (`MeshViewElement.setShowJoints`): the hovered joint's name above it, a
  click selects one and a card low left names it and its parent; with Rotate
  (E) the gizmo sits on it and a drag bends the body there, a pose shown and
  never kept (Escape returns to rest, then lets the joint go). Over Pose Check
  the joints stand where the pose puts them, and the bend goes on top of the
  pose. Show Weights (the Weights shading, Show Joints on with it) draws each
  vertex's weight on the selected joints through the native ramp (MeshView.h
  `kMeshWeightRampDefault`): a dark neutral at none, then cyan, green, yellow,
  red at full; the view chip names it. The **Weights** tool (the title bar's
  Brush slot, with Paint; docs/design/3d-weight-brush.md) shows the weights
  and the joints: a click picks a joint, a drag paints it, natively in the
  view, one undo step a stroke; Symmetry paints the twin. Its card
  (`MeshWeightBrushCard.tsx`, low left; the triangle count steps aside) holds
  Mode, Size, Strength and Replace's Value; [ and ] (the brush size commands)
  size it through `nudgeWeightBrush` while the tool is up. The Skeleton
  editor's Use Template Skeleton fits its node's joints to a wearer's own
  skeleton the same way, the wearer itself left alone.
- **Tris to Quads Options** (`MeshQuadsPanel.tsx`): Join > Tris to Quads
  Options opens Face angle and Shape angle (Blender's Max Face Angle and
  Max Shape Angle, 40 each) and Join; the angles stay for the session and
  the plain Tris to Quads row uses them too.
- **Soft Select** (`MeshSoftPanel.tsx`): Transform's Soft Select... row
  opens On, Radius, Falloff and Connected Only (no key for now: B is the
  Paint tool), and the wheel resizes it mid-drag (native, the `softRadius` action writes
  it back). The Axes rows above it pick World, Normal or Custom and
  set Custom from the selection. Both are the controller's
  (`softSelect`, `orientation`) and reach the viewport as props.
- **Transform** in the right-click menu: Shrink/Fatten, Smooth Vertices,
  Relax, and Slide Vertex in Vertex Mode (`src/core/mesh/MeshShaping.h`).

## Usage

```tsx
const meshEditor = useMeshEditor({
    onLeave: (nodeId, camera) => keepCamera(nodeId, camera),
    onUndo, onRedo,
    getLog: () => historyLogRef.current,
})
meshEditor.editNode(node)
<MeshEditor editor={meshEditor} board={board} />
<TitleBar editorContent={useMeshEditorTitleBar(meshEditor, { boardName })} />
```
