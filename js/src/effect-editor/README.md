# effect-editor/

The Effect editor: an Effect node opened over the board (design:
`docs/design/effect-node.md` 3, the first cut; the mock is
`js/src/examples/recipes/effect-editor-mock-content.tsx`). Tier 7, a
feature, beside the Scene editor.

- **Imports:** components (the property kit, the colour row), node-graph
  (the effect's edits as undo steps, the Gradient node's stops and the
  Animation Curve's points), editor3d (the Hierarchy panel), effect (the
  node's effect), keybindings, commands, theme, tooltip, panels (the title
  bar's content type), actions (the journal's type).
- **Entry:** `index.ts` only.

## How it works

- **State:** `useEffectEditor()` gives the app one controller: the open
  session (node id, name), the picked part (an emitter by its place, or the
  light), the preview's motion (Still or Moving), its light (Dusk by
  default: effects are judged at dusk) and whether it plays. `editNode(node)`
  opens an Effect node (the board's double-click, or Open Effect in its
  menu); `leave()` closes it.
- **Preview:** a stage of its own (`effectStage.ts`): a scene, never saved,
  holding a 12 m ground, a person-sized figure for scale (a body and a
  head, 1.74 m) and the node's effect wired in as a Scene node holds an
  Effect node's, so the native viewport (`<magerie-mesh-view sceneId>`)
  draws it with the Scene's own sprites and light, and the camera moves as
  in the 3D editor. Two position keys move the effect: in place for Still,
  the figure beside it; 6 m along +z over the effect's length for Moving,
  from the figure's hand (it stands at the flight's start, to one side), so
  World particles are left behind as on a cast and nothing stands in the
  flight. An edit hands the stage the new effect (`refresh`), and so does
  the node's own run when its Texture inputs change (the executor notes it
  as a change from a run: `effect/`'s `noteEffectChanged(id, { ran: true })`),
  so a picture wired while the editor is open shows at once.
- **Framing:** opening, each motion picked and F turn the view to the
  stage's side and back it off until the figure and the effect (Moving:
  its whole flight) show between the Parts and Properties panels, over the
  foot (`stageDistance`, solved on the view's own projection, so it holds
  for any window size). The scene's own frame-all would take in the 12 m
  ground and leave the fire a speck.
- **Transport:** the foot's clock (a 30 fps timer) sets the stage's time:
  Still plays on through the loop's seam, Moving starts each loop's flight
  afresh, an effect that does not loop plays once. Only the time and the
  particle count it shows re-render, a few times a second; stopped, an
  edit (or its undo) counts again at the same time. The light's menu opens
  above its chip, clear of the transport.
- **Parts** (`EffectPartsPanel.tsx`): editor3d's `HierarchyPanel`, worked
  as the 3D editor's Hierarchy is: a row an emitter (its rate or its
  bursts, its shape), then the light. A row picks the part; its eye turns
  it off (no particles from it, the light no light, wherever the effect
  plays; Alt-click shows one alone); a double-click or Rename renames it;
  its grip reorders the emitters (the light stays last); its menu has
  Rename, Duplicate (the copy below its original), Show Only and Delete
  Part; New Part below adds one at the end and opens its rename. Each is
  one undo step through `effectOpStep` (an eye drag down several rows
  too: its ops are one step).
- **Properties** (`EffectProperties.tsx`): the effect's length and loop,
  then the picked part's fields on the property kit, in the design's groups
  (Emission, Bursts, Shape, Start, Over lifetime, Forces, Look; a burst is
  a row of its time and its count, with Add Burst below): numbers drag and
  type (`PropertyNumber`), a range is two numbers (low, high: Lifetime,
  Speed, Size, Spin), colours the
  board's colour row (`NodeColorEditor`), and the ramps over life the
  board's own controls: colour and alpha the Gradient node's stops
  (`GradientStopsEditor`), size and speed the Animation Curve's points
  (`CurvePointsEditor`). `effectModel.ts` reads the model (its saved form,
  once a revision) and turns ramps into those controls' values and back.
- **Undo:** a drag is live values and one step at its end
  (`effectDragStep`), a choice, a switch or a preset one step
  (`effectOpStep`); both live in node-graph's effect domain, which the
  node's body uses too.
- **Keys** (`keys.ts`, bound by `effectKeys.ts`, in the modal `edit:effect`
  scope): Space plays or stops, F frames, Cmd+Z and Cmd+Shift+Z run the
  board's history, Escape leaves. The Handbook's table is generated from
  `keys.ts`.

## Files

| File | What |
|---|---|
| `EffectEditor.tsx` | The overlay: backdrop, viewport, the Parts dock, the properties dock, the foot (motion, light, transport). |
| `EffectProperties.tsx` | The effect card and the picked part's card. |
| `EffectEditorTitleBar.tsx` | The title bar's pills: Undo, Redo; the board, the node, Preset and Done. |
| `effectStage.ts` | The preview's stage scene. |
| `effectModel.ts` | The model as the editor reads it, and the ramps in the controls' shapes. |
| `useEffectEditor.ts` | The controller. |
| `keys.ts`, `effectKeys.ts` | The keys, and their binding. |
| `types.ts` | Public types. |
| `index.ts` | Entry. |

## Not yet

The shared timeline (each part's run as a block, bursts as keys), the Hit
motion, adding, removing and reordering parts, eyes, bursts' editing,
sheets (a Flipbook's frames over life) and trails (E3, E4).
