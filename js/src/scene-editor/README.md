# scene-editor/

The Scene editor: a Scene node opened over the board, phase 1 of
`docs/design/3d-scene-node.md` (sections 8.1 and 12): open a place and look
around. Tier 7, a feature.

- **Imports:** components, keybindings, commands, theme, tooltip, panels
  (the title bar's content type), actions (the journal), the scene engine's
  directory (`scene`), the 3D editors' shared Hierarchy (`editor3d`), the
  shared Timeline (`timeline`), `animation` (its playhead) and `mesh` (a
  joint's plain name).
- **Entry:** `index.ts` only.

## How it works

- **State:** `useSceneEditor()` gives the app one controller: the open
  session (node id, name, preview camera), the selection (object ids) and
  whether the Hierarchy shows. `editNode(node)` opens a Scene node (the
  board's double-click); `leave()` hands the viewport's camera to the app's
  `onLeave`, which keeps it on the node, so the preview shows the last view.
- **Overlay:** `<SceneEditor>` draws the backdrop and the native viewport
  (`<magerie-mesh-view sceneId>`, `src/core/elements/MeshViewElementScene.cpp`)
  over the window; the title bar stays above it. The view draws the scene's
  own kept GPU view: one instanced draw a source over the cells the camera
  sees. The camera (Alt and the mouse buttons, the wheel, the trackpad, fly)
  and the view cube are the 3D editor's own, native.
- **Selection:** a click in the view picks the nearest shown object
  (`Scene::Pick`; Shift toggles, Cmd removes, Cmd + Shift adds, a miss
  clears) and sends `sceneSelection`; a Hierarchy row selects too. Both set
  the controller's selection, which the view draws as each object's box.
- **Hierarchy:** editor3d's `HierarchyPanel`, read-only
  (`sceneHierarchy.ts`): a row a mesh or instance set, the file's tree as
  folders (folders only: an object hung from a mesh sits in its parent's
  folder; its card says what it hangs from), the count column the placements, the detail the triangles (an
  effect's says Effect, a light's Light; a wired effect is named by its
  effect, "Fireball"). The corner counts what shows: triangles, and
  effects beside them ("1 effect shown" for an effect alone). Eyes
  (a click, a drag down the eyes, Alt-click solo, a folder's eye) are one
  undo step each (`sceneEyes.ts`, kind `scene-edit`); a shown object shows
  its hidden folders too.
- **Move (W):** the 3D editor's Move gizmo at the middle of the picked
  objects' world origins (native: `ScenePivot`, `BeginSceneMove` in
  `MeshViewElementScene.cpp`). A drag on an arrow, a plane or the centre
  sends `sceneMove` with each object's place under its parent or joint
  (`MeshViewScenes::MovedPlace` takes the parent's turn and size out), live,
  then `commit` on the release or `cancel` on Escape. `sceneMove.ts` puts
  live places straight on the scene and makes the commit one `set` step
  ("Move in Scene"), so undo sees the whole drag once. No typed number yet,
  and not a bar command (a place is absolute: a replay would only put the
  object back there).
- **The object's card** (`SceneObjectCard.tsx`): one object picked (not a
  folder) shows its card under the Hierarchy, with the Hierarchy: its name
  and kind. Hang from: None, or a body (a mesh object with a rig) or one
  of its joints by its plain name (`mesh`'s `plainJointName`; the card says the
  joint alone in a scene of one body, "Body · Joint" with more; `objects()`
  rows carry a body's joints). The menu lists the body, then a submenu a
  limb, Animate's (`mesh`'s `jointsByLimb` over `magerie.scene.rig`'s
  controls, its template's by `controlDefaultsOf`): "Left Arm", then "Left
  hand"; Face, Props and Other Joints one row each, their left joints,
  then right, then middle; with two bodies the limb says whose. One `parent` op: a joint picked, the object
  sits at it (`sit`: its place there nothing, a fireball in the palm) and
  follows its clip; None is checked for an object only in its
  folder, and picking it then changes nothing. Play (a mesh object with
  clips; `objects()` rows carry them too):
  the clip picked lands as a clip block at the playhead, one `play` op
  through `runSceneOps`, so the Action Bar can bind it. Fire (an effect):
  Fire at the Playhead or Not Fired, one `fire` op; a fired effect is held
  until then, plays once from it and lets go of what it hangs from there
  (native, `SceneFire.cpp`).
- **Ops as undo steps:** `sceneOpStep(log, nodeId, ops, label?)` applies
  one op or a batch to the node's scene as one step (kind `scene-edit`,
  the node's scope) over the native capture and restore: the editor, the
  Action Bar and agents use it alike. A failed op leaves the scene as it
  was and appends nothing; `dump` and a bare `time` are no step.
- **Keys:** `keys.ts` in the modal `edit:scene` scope: F and A frame,
  backtick the View menu (editor3d's `viewMenuItems`: 1 3 7 turn to a side,
  5 the flat view, picked inside the open menu), W Move, Q or V Select, G the laser, Space
  plays or stops the timeline (while it is docked), H the
  Hierarchy, Cmd+Z and Cmd+Shift+Z the board's history, Escape turns the laser off,
  else cancels a drag, else clears the selection, then leaves.
  The number row is the Action Bar's.
- **Action Bar** (`SceneActionBar.tsx`, `sceneCommands.ts`; Action Bar 2,
  phase 5): the board's bar over the editor, its slots the document's
  `workspace.viewBars.scene` (the app's `useAppViewBars`), its keys the
  `actionBar.*` commands in `edit:scene`. Cmd+Alt+digit binds the last
  command run; a digit replays it, one undo step. Every scene edit runs
  through `runSceneOps` (`sceneOpStep` plus the command it is noted as):
  an op on objects (set, effect, light, parent, key, play, fire) replays on
  the objects selected then, one on the scene (its light, add, mark, the
  frame rate) as it was; Key, Play, Fire and Mark land at the playhead
  (Not Fired stays not fired). The key mark is
  one such batch (`keyMarkOps`), and a bound Key replays as one
  (`keyNowOps`). Show and Hide are the eyes' (an eye change all one way,
  noted in `useSceneEditor`'s `setShown`). Cmd+digit says there is
  nothing to keep (no tools yet). Over a docked timeline the bar rises from the window's last
  6 pt only (`REVEAL.edgeZone`), so a rest on its last row's keys never
  raises it, and never during a scrub or key drag (the dock's
  `onBusyChange`).

- **Timeline:** when the scene has anything in time (keys, clips, a fired
  effect or events), or while a mesh or an effect is picked (so a first block has a
  row to land on), `SceneTimelineDock.tsx` docks the shared Timeline (`timeline`,
  docs/design/shared-timeline.md, phase 3) at the foot of the views.
  `sceneTimeline.ts` is the adapter: each mesh or effect object with keys
  or clip blocks, or picked, a group (a scene of a hundred props lists the
  few in time and the one in hand),
  its clip blocks, a fired effect's Fire block (from its fire time, once
  through) and keyed fields (position, size, shown) as rows, the
  scene's events as flags, times seconds natively and frames at the
  scene's fps here. A key drag or Alt scale, and a key mark (the field's
  value at the playhead), are one undo step each (kind `scene-edit`); a
  scrub or playback sets the scene's time, so bodies pose.

Not yet: adding and deleting objects, turning and sizing them by hand, the
`scene` port, lights and the sun.
