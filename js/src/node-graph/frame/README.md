# js/src/node-graph/frame/

node-graph's frame domain (#926 A10): the Frame node (`vectorFrame`) and
everything that edits its members on the board. A wild path or text (no
`frameId`) is the same member model, so the vector and text tools live here
too. The Frame's data rules (two animation modes, blend modes, gradients,
morph keys, z-order, the playback lane) are beside their types: `VectorFrameParams` in
`js/src/node-types/types/paramsIO.ts` and the members in `js/src/graph-model/types.ts`.

## Contents

- The node: `VectorFrameNode.tsx` (the body), `VectorFrameHierarchy.tsx`
  (Contents, left of the Frame), `VectorFramePopover.tsx`,
  `VectorFrameInspector.tsx` (right of the Frame; `frameInspectorSlot.ts`
  carries it from `VectorEditOverlay`), `VectorFrameMemberFields.tsx`,
  `VectorFrameGroupFields.tsx`, `vectorPanelAtoms.tsx`,
  `VectorFrameAnimatePanel.tsx` / `VectorFrameKeyframesPanel.tsx` (the
  Animate tab; `useFrameKeyframesPanel`), `useVectorFrameSizing`.
- The member model, pure: `applyFrameAction.ts` (the Frame's actions,
  reduced; `applyGraphAction` hands them on), `frameActionPolicy.ts` (the
  same 38 actions' undo policy and History labels; `actionPolicy` asks it
  first), `frameRenderItems.ts` (THE
  builder for what the board paints, shared with the playback lane),
  `frameStates.ts`,
  `frameKeyframes.ts`, `frameAnimation.ts` (the mode-agnostic writer seam),
  `frameGroupChain.ts`, `frameMemberChain.ts`, `frameGroupFields.ts`,
  `frameGroupTransform.ts`, `frameMemberPlacement.ts`, `frameMemberSize.ts`,
  `frameMemberOrder.ts`, `frameMemberFlags.ts`, `frameMemberLabels.ts`,
  `frameJointTransform.ts`, `vectorFrameOps.ts`, `vectorFrameTree.ts`,
  `vectorFrameScale.ts`, `vectorFrameCapture.ts`, `vectorGroupMove.ts`,
  `vectorDuplicate.ts`, `vectorClipboard.ts`, `memberClipboard.ts`,
  `vectorPathBox.ts`, `pathArc.ts`, `pointsBoxGeometry.ts`,
  `pointsLassoGeometry.ts`.
- On the board: `BoardVectorContent.tsx` (the members, in the world
  container with their node's stride), `frameBoardContext.ts`
  (`FrameBoardContext`: the Frame's state and actions for its body, out of
  `slotCtx`; `FrameOverlaysContext`: the board's Frame values for the
  layers in DesignToolOverlays; `FrameContentContext`: the members and
  their handlers for `BoardVectorContent`), `FrameBoardProvider.tsx` (the
  host: it runs the late hooks below NodeGraph and provides the three,
  `FrameSnapContext` and the preview clock), `FrameOverlayLayers.tsx` (those
  layers, one component per run between the overlays' core ones:
  `FrameToolLayers`, `FrameMemberLayers`, `FrameRulerLayer`),
  `FrameChromeLayer.tsx`,
  `MemberChrome.tsx`, `TextObjectView.tsx`, `VectorPathRamp.tsx`;
  `useFrameImageTextures`, `useFrameMaskTextures`,
  `useVectorGradientTextures`, `useFrameStatePreview` + `useFramePlaybackLane`
  (playback, no React per tick).
- Selection and gestures: `frameMemberStore.ts` (`createFrameMemberStore`:
  the member lists, selection and session state outside React, one store per
  NodeGraph, with the selection's rules in `select`, `replace` and `clear`; the
  session state (drag offsets, live transform, a Frame's params mid-gesture,
  text rect version) in
  `valueChannel.ts` channels, the selection as read-only refs for event-time
  readers (`selectionRefs`), and the late values the board's earlier code
  reads (the commands, the state data, the transform box flag, the image
  textures, the host's handlers, the image members' add and snapshot),
  docs/frame-member-store-design.md),
  `frameBoardPort.ts` (`createFrameBoardPort`: what core asks of the Frame,
  made from the store and stable per store: the board View's handlers, the
  command bridge's Frame commands (Select All's Frame level among them), a
  node drag's carry, the node copy's member clip clear, the marquee's
  Frame half (the Frame under a press, the box's member pick) and the drops
  (`frameDrops.ts`: an SVG or Lottie into the Frame under the drop, or a
  new Frame sized from the file; an image file, or an image node alt-dropped,
  onto a Frame as a member, through the store's `imageDrop`) and the slot
  stamp (`slotStamp`, SlotFacts' `kindStamp`, `frameSlotStamp.ts`: the
  upstream hash of a Frame's node-sourced images; its members re-render its
  body through the store's `memberStamps`, a count per Frame that moves
  when its own members change, so an edit in one Frame renders no other) and
  every emitted action (`paramWritten`: a Frame's paramChange into the
  store's `liveParams`), the fit's Frame scale (`framing.scaleLocal`) and a
  dropped file's members (`drops.appendMembers`), the last two through the
  host's handlers, docs/frame-domain-seams-design.md), `useFrameBoard`
  (the late hooks' one mount), `useMemberSelection`, `useFrameGroupSelection`,
  `useMemberTransform`, `useJointTransform` + `jointLive.ts`, `frameDragCarry.ts`,
  `useMemberMarquee` (`frameMarquee.ts`), `frameHover.ts`,
  `frameSelectLevel.ts`, `frameElementSelection.ts`, `useMemberFields`,
  `useFrameImageMembers`, `useFrameVectorEditing` (the three early hooks,
  run by the host through `useFrameMembers` since #926 A10 step 7-4c), and
  the keys behind
  `useFrameMemberCommands`: `useMemberNudge`, `useMemberGroupMove`,
  `useMemberAlign`, `useMemberFlip`, `useMemberDuplicate`,
  `useMemberClipboard`, `useMemberGroupKeys`, `useMemberHideLockKeys`,
  `useMemberOrderKeys`.
- Tools: `VectorPenOverlay.tsx` (Path), `PenPathOverlay.tsx` (Pen),
  `VectorEditOverlay.tsx` (anchors, handles, the style bar),
  `PointsBox.tsx` + `usePointSelection` + `usePathPointsMode`,
  `EllipseArcHandles.tsx`, `TextToolOverlay.tsx` + `TextFormatToolbar.tsx` +
  `useTextTool`, `useShapeToolFinish`, `shapeOptionsContext.ts`,
  `VectorStyleToolbar.tsx` + `VectorGradientEditor.tsx` +
  `useVectorStyleBar`.
- Snapping, rulers and guides: `useFrameSnap` (`FrameSnapContext`),
  `frameSnapBounds.ts`, `frameSnapPrefs.ts`, `FrameSnapGuides.tsx`,
  `FrameSpacingHandles.tsx`, `useFrameRulers` + `FrameRulers.tsx` +
  `FrameGuidesLayer.tsx` + `FramePixelGrid.tsx` + `frameGuides.ts`,
  `useFrameMeasure`.
- `types.ts`: the public types; `index.ts`: the entry.

## Hooks

| Hook | Purpose |
|------|---------|
| `useTextTool` | Text tool (#408) state + placement/edit/move/style/delete handlers (all undoable) |
| `frameDragCarry` | `createFrameDragCarry` (made by `createFrameMemberStore`, beside the drag offsets' value channel, read with `useValueChannel`): what a dragged Frame does with its members. A snapshot at the drag's first move, one offset per Frame each move (the members stay put, #619), the delta landed on the lists once at release, the originals back on cancel. Core reaches it through the Frame port's `nodeDrag` (`createFrameBoardPort`, which picks the dragged Frames): `useNodeMoveHandler` calls `begin` / `move`, NodeGraph's drag end and capture loss `end` / `cancel`; the scale preview (`useVectorFrameSizing`) is the offsets' other writer. BoardVectorContent, FrameChromeLayer and DesignToolOverlays read the offsets themselves, so a Frame drag does not render NodeGraph (pinned in `vector-frame-move.test.tsx`). `shift` lands each listed Frame's own delta at once, with no gesture: the port's `nodeArrange`, for align / distribute on board nodes (`useNodeArrange`, #852). `shift` and the reducer's `moveNodes` / `arrangeNodes` move the members through core's `carryFrameMembers` (`../frameMemberCarry.ts`, #1080) |
| `jointLive` | `useJointLive` (the channel comes from `createFrameMemberStore`): the joint box's gesture in flight (the box's TRS, the roots, the world affine, the start graph) as a channel the member store holds; the box chrome (DesignToolOverlays) and BoardVectorContent subscribe, and NodeGraph's text measure holds its version bump while it is live, so a joint drag does not render NodeGraph |
| `useTextTool` | Text tool (#408) state + placement/edit/move/delete action handlers |
| `useFrameImageMembers` | Frame raster members (#541): dual-source add, COPY-on-alt-drop snapshot (both written to the store's `imageDrop` for the port's drops), member move gesture |
| `useFrameImageTextures` | Resolves Frame raster members' asset refs to GPU textures for the on-board overlay (one load per distinct assetRef) |
| `useFramePlaybackLane` | Native playback lane: a playing Frame's per-tick geometry / paint / placement / mask coverage written straight onto the native elements, so a tick re-renders nothing. All three member kinds (#640) |
| `useFrameStatePreview` | Frame States board-local play preview (#538): one ticker, overrides from the shared `pipeline-core/frameStateSchedule` evaluator. Drives the native lane when it applies |
| `useMemberGroupMove` | Mixed-selection (paths + images + text, selected groups' members included) group move with any member as drag lead; planner in `vectorGroupMove.planGroupMove`. Also `moveSelectedBy` (a total delta, live then commit: the nudge) `moveMembersBy` (a delta per member in one commit: align, tidy) and `previewMembersBy` (the same on the board only: a spacing drag) |
| `useMemberAlign` | Align / distribute / tidy up the selected Frame members, and their even spacing (`spacing`, `respaceMembers`, `swapMember`, `lifted`: drawn on top mid-swap): Frame-space boxes (`frameMemberBoxes`), `frame-snap` deltas, back to stored space (`frameDeltaToLocal`), one `moveMembersBy` |
| `useFrameBoard` | The board's late Frame hooks in one call from the host, `FrameBoardProvider` (#926 A10 step 5; below NodeGraph since step 6b-4): the state preview, `useFrameMemberCommands`, `useMemberTransform`, the snap and measure, `useFrameGroupSelection`, `useMemberFields`, the image textures and the style bar, reading the member store, plus the `FrameBoardContext` and `FrameOverlaysContext` values (step 6) and the `FrameContentContext` value (step 6b-3). Takes the store, the three early hooks' results whole (text tool, vector editing, image members, from `useFrameMembers`) and the board's services; returns `FrameBoardProvider`'s values and the group keys, and writes the measure handlers and the level pick into the store, for the Frame port |
| `useFrameMembers` | The board's member lists and the three early Frame hooks (`useTextTool`, `useFrameVectorEditing`, `useFrameImageMembers`), in one call from the host before `useMemberSelection` and `useFrameBoard` (#926 A10 step 7-4c). It syncs and subscribes to the store's list mirrors (step 7 B: a member edit renders the host, not NodeGraph), writes NodeGraph's list refs, prunes the selection, and publishes the Frame bodies' member stamps when the membership version moves or a graph arrives (a drag's live preview publishes nothing); plus the text tool's resync on a graph handed down |
| `useFrameMemberCommands` | `useFrameBoard`'s call for the member selection's commands: composes `useMemberGroupMove`, `useMemberAlign`, `useMemberNudge`, `useMemberDuplicate`, `useMemberClipboard`, `useMemberMarquee`, `useMemberGroupKeys` (its `groupKeys` element is rendered once by the host), `useShapeToolFinish` (its `finishShape` is the drawing overlays' path commit); its key handlers run Cmd+D and the nudge ahead of the board's keys; the nudge asks `pointNudge` first (VectorEditOverlay's selected points) |
| `useShapeToolFinish` | A shape tool's drag (Rectangle, Ellipse, Line, Polygon, Star) and the Pen's finished path select the new path and call `onActivatePointerTool`, as in Figma (#1024); the freehand Path tool keeps drawing |
| `useMemberMarquee` | The board marquee's Frame member half: `frameMarquee.marqueeHits` into the four member selections, replaced or added to |
| `useMemberDuplicate` | Cmd+D duplicates the selection in place (the next one repeats the last step); `beginCopyFor` is the Alt-drag copy behind `FrameSnapApi.beginCopyFor`: an interim `duplicateFrameMembers` the drag's commit closes as one undo entry |
| `useMemberClipboard` | Cmd+C / X / V for Frame members and groups (#1008), reached through the command bridge ahead of the node clipboard while members are selected. Paste lands in the selected Frame, else the hovered one, else its source, at its place in its source Frame (stepped by `PASTE_STEP` while a copy sits there, centred when off the Frame); with its source Frame gone, onto the board as loose shapes, where it was drawn when in view, else centred in the view; one `pasteFrameMembers` or `removeFrameMembers` each, applied on the board through `applyGraphAction` |
| `useMemberNudge` | Arrow nudge (1, Shift 10) for a selected point, selected members, or a selected Frame group (`useFrameGroupSelection.nudgeGroupBy`); a held arrow is one gesture, committed on key-up; it takes the key only from the board itself, a Frame's open Contents (`vector-frame-popover-*`) or its inspector (`frame-inspector-panel-*`), so any other control that holds the keys keeps them. `NudgeTarget` is the mover contract |
| `useFrameGroupSelection` | Frame groups as board selections (#993): Figma's click rules, the group's transform box, board body drags on grouped members routed to their group, the group nudge; Enter selects a group's children and Shift+Enter its parent (priority 1, under Enter's other uses); Select All at the selection's level (`selectFrameLevel`, which the bridge's Select All tries first); the hover outline's target (`frameHover`, the click rule without entering); calls the two key hooks below, `useJointTransform` and `useMemberFlip` |
| `useJointTransform` | The joint box (docs/frame-joint-box-design.md): one box around 2+ selected items of any kinds (a group with a member beside it included), their drawn union along the board's axes; a gesture previews through `jointLive` and commits one `transformFrameMembers`; after a turn the box stays turned while the same set stays selected and reads as the turn left it (a content key, so the board's round trip keeps it and an undo squares it) |
| `useMemberFlip` | Shift+H / Shift+V (the member keys `members.flipH` / `flipV`, remappable, in members and edit:path): the selected members mirrored about the centre of the box around them as drawn (`jointSelection`, shared with the joint box), one `transformFrameMembers`, one undo entry; with nothing it can flip the key passes on to Show Hidden Nodes |
| `useMemberOrderKeys` | Cmd+] / [ forward / back one step, to front / back (Cmd+Option on the Mac, Ctrl+Shift on Windows) for selected members and groups: `frameMemberOrder`, one `reorderVectorItems` |
| `useMemberGroupKeys` | Cmd+G groups the selected members (every kind, `groupSelection`: the front-most item's place, stacking kept), Cmd+Shift+G ungroups the selected groups and selects what was inside. Callback shortcuts, so they run ahead of Convert to Subgraph / Export Open Ports; they stand down only when a board node other than the members' own Frame is selected. Node selection lives in the interaction store, so a returned child element subscribes to it and registers the keys (#793) |
| `useMemberHideLockKeys` | Cmd+Shift+H / L: the selected groups' and members' eye and lock (#1009), as Contents' rows write them; `frameMemberFlags.applyHideLock` decides what each stores (a member's eye in an animated Frame is a state or key, THE RULE). One press is one `hideLockVectorItems`, one undo entry |
| `useFrameMeasure` | Alt+hover measure: takes the board's capture-phase move, scroll and zoom handlers and returns them composed; Alt from the modifier observer, the pointer from that move; while Alt is held with no button down (pointer tool), calls `useFrameSnap`'s `measureAt`, which publishes `frame-snap`'s `measureBoxes` marks on the guides channel |
| `useFrameRulers` | The rulers (Shift+R), the Frames' guides and the pixel grid (Cmd+') as layers: `FrameMemberLayers` mounts the grid and the guides, `FrameRulerLayer` the rulers; each guide edit is one `guides` param write |
| `useMemberSelection` | The mixed member selection's Delete (groups with their contents first, then each kind, the paths as one `removeVectorPaths`) and the members scope; the picks are the member store's `select`. The host calls it before `useFrameBoard`; it reads the selection from the store |
| `useMemberTransform` | Frame member transform handles (#550/#558): the seam between the selected member and the lasso `TransformOverlay` |
| `usePathPointsMode` | Points mode: a selected path in a Frame shows its box until Enter or a double-click opens its points; its `box` port lets an Alt press on the Frame's empty area start VectorEditOverlay's point box |
| `usePointSelection` | The selected points of the path whose points are open: indices, valid while the path keeps its id and anchor count (docs/frame-multi-point-design.md) |
| `useVectorFrameSizing` | Frame display-size handlers: corner Scale gesture (members scale together, output resolution preserved) + Options panel Output rows |
| `useVectorStyleBar` | Raster-action half of the vector style bar (#351): Stamp/Bake target image node, pressure-envelope editor, the stamp itself |
| `useVectorGradientTextures` | Board gradient paints (#639 A4): per-paint path coverage texture + memoized `gradient` prop behind `VectorPathRamp` |
| `useFrameMaskTextures` | Board mask coverage textures (#638) for masked Frame groups, built with the raster's `buildMaskCoverage` |
| `useFrameVectorEditing` | A Frame's member-level edit handlers (paths, images, text, groups) and their States-rule capture; frame size / output / scale via `useVectorFrameSizing`; `dropAcrossFrames`, the one place a board drop changes Frame (#997), used by the image, group and multi-selection drags. A point edit (`handleVectorPathEdit`'s `points`) lands on the base and every Shape key in ONE undo entry: the keys as an interim write, the path write closing the entry, the keys again as a final no-op write that lifts the interim hold |
| `useFrameKeyframesPanel` | Builds the Keyframes panel bundle (#632): dope-sheet rows, node-local view state, panel writes through the Keyframes ops |
| `useMemberFields` | Typed Position / W and H / Scale / Rotation fields for the selected Frame member; reads from `useMemberTransform`'s handle. W and H: at the design one `setVectorMemberSizes` per commit, past it a per-axis scale in one `paramChange` (`frameMemberSize`). Rotation typed for 2+ members at the design: one `transformFrameMembers`, each with its own turn about its own centre |

## File notes

- `BoardVectorContent`: every committed vector member on the board, INSIDE the world container as a sibling of the node slots
    - Why: native `zIndex` orders siblings only, so a Frame's art stacks with its node instead of floating above every node like an overlay layer
    - Each Frame's group takes `frameContentZIndex(zOrder)`, one step above its own body; wild paths (no frameId) and selection chrome keep their place above every node
    - Owns member gestures, mask runs, coverage textures
    - Reads the members and their handlers from `FrameContentContext`; NodeGraph hands it only the board's services (the interaction store, the clip boxes, node textures, playback, the viewport)
- `FrameChromeLayer`: a Frame's outline, one step above its members (`frameChromeZIndex`)
    - Renders as a FRAGMENT: each outline a direct child of the world container, so its zIndex interleaves with the slots
    - FILL stays on the slot (belongs behind the members); so does the resize handle, which owns the gesture and straddles the corner so its outer half clears the contents
- `TextToolOverlay`: Text tool (#408). Place board-native text objects, render committed texts, inline edit, select/move/re-edit
- `TextFormatToolbar`: floating format bar (font / size / bold / italic / align / color) for the selected/editing text object
- `VectorFrameAnimatePanel` / `VectorFrameKeyframesPanel`: the Frame's Animate tab (#632)
    - Mode PICKED ONCE from two choice cards, then out of the way: the switch is one low-emphasis row at the BOTTOM of the body, rendered only when legal, else replaced by the reason
    - Why (field 2026-09-13): the old permanent segmented control put a once-per-Frame decision at the top of every open, and half of it was a clickable dead end
    - Below it: States body or Keyframes timeline (transport, ruler, dope sheet, easing card)
    - Bundle built by `useFrameKeyframesPanel`
- `VectorEditOverlay`: anchor / handle chrome for the one selected vector path + its floating style bar. Points (docs/frame-multi-point-design.md): pressing an anchor selects it, Shift+click adds or takes one out, Cmd+A takes all, and in points mode an Alt press on the Frame's empty area starts the point box through `pointBox` (`usePointSelection` holds them; a ring each; two or more get the points box, `PointsBox` over `pointsBoxGeometry`, mounted between the body's layer and the points' layer, which scales and turns them; Q turns on the points lasso (docs/frame-points-lasso-design.md: a capture View under the box and the selected points draws a loop, `pointsInLoop` in `pointsLassoGeometry` picks the drawn points inside); a drag of a selected point moves them all, Delete removes them, Escape drops them first, the arrows move them through the `pointNudge` it registers, sending the same anchor edit a drag does, so THE RULE stays the writer's); the chrome draws and edits the playhead's pose (a Shape key's morph); a click within 6 screen px of the outline adds a point there (`vector-outline-hit`, an unpainted band, since a fill hit-tests only inside itself; `SegmentGhost` shows where on hover). Both go through `onEdit`'s `points` (vector/points.ts `PointEdit`)
- `VectorStyleToolbar`: floating style bar (fill / stroke chips, width + path read-outs, stamp / bake) for the selected vector path(s). Replaced the right-rail Inspector panel (#351)
    - Multi-selection: disagreeing fields read as mixed, preselect nothing; one edit patches every selected path in a single undo entry (`setVectorPathStyles`). Stamp / Bake stay single-path
    - `VectorFillPanel` / `VectorStrokePanel` / `VectorStampPanel` popovers mount through `VectorStylePopover`: always opens upward from the bar, never flipped, at most `VECTOR_PANEL_MAX_HEIGHT` (500) tall and scrolled past it
    - Each paint slot leads with a Solid | Linear | Radial kind row (`VectorGradientEditor`, #639 A3); a gradient swaps the swatches for the stop editor: per-stop alpha, live ramp preview, the kind's geometry field
- `VectorFrameNode.tsx` (+ `VectorFrameHierarchy`, `VectorFramePopover`, `VectorFrameInspector`: the inspector right of the Frame, the picked member's or group's fields, then the selected paths' Fill, Stroke, Align, Point and Stamp; `frameInspectorSlot.ts` carries them from `VectorEditOverlay`. Contents sits left of the Frame, one per board: `frameContentsSlot.ts` holds which Frame's is open, only its tab opens or closes it, and open it moves to the picked Frame)
- `frameGroupChain.ts`: groups as real parents on the board (#993): `makeFrameChainResolver` folds each element's group chain into the override `frameRenderItems` draws (a skewing chain bakes into a path), `frameGroupResolveInputs` puts group ids and pivots into a resolve. Null for a folder-only Frame, which keeps its exact path
- `frameMemberChain.ts`: editing a member inside a transformed group (#993): `memberDeltaToStored` maps a board (world) delta through the inverse group chain into the member's stored space; identity outside a transformed or keyed group. Read by a selected path's body drag (`handleVectorPathEdit`) and an image's (`handleFrameImageEdit`, its `chainSources` option). `memberChainDisplay` + `composeChain` / `stripChain`: the member box (`useMemberTransform`) shows G * T and writes G^-1 * T', its pivot kept in the stored rect's space; the handle's `chain` lets the Contents fields (`useMemberFields`) read the member as drawn and key its own part. `VectorEditOverlay`'s `chain` prop (`editPathChain` from `useMemberTransform`, beside `boardEditPathId`, through DesignToolOverlays): a grouped path's anchor chrome draws through G and an anchor or handle edit goes back through G^-1; body moves keep the stored-plus-world-delta contract
- `frameGroupFields.ts`: a selected group's Contents fields (#993), pure: `groupFieldsSnapshot` (rest composed with its animation, pivot X / Y) and `groupFieldsWrite` (THE RULE: one setVectorGroupProps at the design, one param write past it)
- `frameElementSelection.ts`: the board's whole Frame element selection as one sorted string (`frameElementSelectionKey`, `memberSelectionKey`), which Contents mirrors (#988), and the one selected member (`singleSelectedMember`); the Frame body reads both from the member store
- `frameMemberPlacement.ts`: where an IMAGE or TEXT member sits once its animation override is applied. Shared by the React views and the native playback lane
- `frameRenderItems.ts`: THE builder for what the board paints per member (geometry, paint order, clip space, mask grouping). Shared by the React overlay and the native playback lane, so an idle Frame and a playing one can never disagree. `makeDrawnAnchorReader` gives a path as the board draws it at rest (morph, group chain, override), what the selection and hover outlines box
- `frameMemberSize.ts`: W and H, pure: `memberSize` / `resizeMember` (a path's anchors about its box centre, an image's rect and a text block's wrap box about their centre, through the group chain's axis scales), `groupSize` / `resizeGroup` (the rest scale), `scaledSize` / `scaleForSize` / `alongOwnAxes` (past the design: the animation's per-axis scale), `applyMemberSizes` (the `setVectorMemberSizes` reducer and board mirror)
- `frameMarquee.ts`: what a board marquee picks among Frame members: every kind it touches as drawn, a grouped member as its outermost group (or itself, Cmd), locked and hidden left out
- `frameHover.ts`: Figma's hover outline: the member or group a click under the pointer would pick, set by the members' enter / leave and cleared by a press; Cmd/Ctrl, from the members' hover moves and the shared modifier observer, re-picks the member itself (`createFrameHover`, `useFrameHovered`, `useFrameHoverTarget`)
- `frameSelectLevel.ts`: Select All at the selection's level (Figma's Cmd+A): every member and group beside the selection, in its group or at the Frame's top, leaving out what the marquee leaves out
- `frameMemberOrder.ts`: stacking order among siblings from the keyboard: `reorderSelection` (each parent's children apart, selected neighbours as a block, the list renumbered so ties still step, only changed orders written) and `applyItemOrders`, the `reorderVectorItems` reducer and board mirror
- `vectorDuplicate.ts`: the `duplicateFrameMembers` reducer: copies beside their originals (above: Cmd+D, below: Alt-drag), subtrees, state overrides and key tracks under new ids, an optional world offset through the group chain. A paste composes on it
- `frameJointTransform.ts`: the joint box's model (docs/frame-joint-box-design.md): `applyJointTransform(graph, items, m)` takes one world affine for two or more members of any kinds, one `transformFrameMembers` action; an item's own `m` beats it (Contents' Rotation turns each member about its own centre). A path bakes it through pipeline-core's `bakePathAffine`, an image, a text and a group take the nearest TRS (a group through `groupBoxWrite`), and past base each element's override takes it (THE RULE). Pure and never reads a measured text box, so undo and redo replay it exactly. A mirror stays on an image as `flipX` (Ungroup's rule) and is a turn on a text. `jointDisplay` is the live preview: the board's lists with the gesture's elements swapped and their overrides merged into the render data
- `vectorFrameOps.ts` grouping: `groupSelection` builds Cmd+G's and Contents' `createVectorGroup` (one Frame, the front-most item's parent and place, an item under a selected group stays in it); `applyCreateVectorGroup` takes every kind and orders children by paint order, so stacking holds
- `vectorClipboard.ts` (#1008): `clipMembers` takes a copy's slice (the elements, their group chain, their Frames), `applyPasteMembers` duplicates inside it and moves the copies into the target Frame with #997's re-expression (the `pasteFrameMembers` reducer), or onto the board (a null target: a group flattened into loose shapes, its chain folded in; images left out and counted), `withoutMembers` is the cut's (`removeFrameMembers`). `memberClipboard.ts` holds the last copy; one clipboard with the node one
- `frameStates.ts`, `vectorFrameTree.ts`, `vectorFrameOps.ts`, `vectorFrameScale.ts`, `vectorGroupMove.ts`, `vectorFrameCapture.ts`
- `vectorPathBox.ts`: one path's box at base (docs/frame-path-box-design.md): the seed over its stored bounds and rest rotation, and a gesture as one affine for `bakePathAffine`
- `frameAnimation.ts` (the mode-agnostic WRITER seam) + `frameKeyframes.ts` (Keyframes ops)
- `VectorPenOverlay.tsx` (Path tool capture), `PenPathOverlay.tsx` (the Pen: click-to-place capture, the path in progress, its draft keys), `VectorPathRamp.tsx` (gradient ramp beside a `<Path>`)
- `VectorFrameMemberFields.tsx` (one member or a multi-selection, "Mixed"), `VectorFrameGroupFields.tsx` (a selected group's fields), `vectorPanelAtoms.tsx`
- `TextObjectView.tsx`: one committed text object, wild or Frame member
- Smart alignment: `useFrameSnap.ts` (snap sessions, `FrameSnapContext`), `FrameSnapGuides.tsx` (guides, pills, moving box; `FrameSizeLabel`, the W x H under the selection), `frameSnapBounds.ts`, `frameSnapPrefs.ts` (per-Frame choices, last used), `FrameSpacingHandles.tsx` (smart selection: gap handles, swap dots), `EllipseArcHandles.tsx` (an ellipse's arc dots: Start, Sweep, Ratio; they read `useMemberFields`' arc target, docs/frame-arc-design.md), `pathArc.ts` (`pathWithArc`: an ellipse's anchors made again for a new arc, the one function the board and the graph apply `setVectorPathArc` with; a turned path stays where it is drawn)
- Rulers and guides (Shift+R): `FrameRulers.tsx` (the strips, a guide pulled out of one), `FrameGuidesLayer.tsx` (each Frame's guides, moved or dropped back), `frameGuides.ts` (the stored list), `FramePixelGrid.tsx` (Cmd+', a hairline at each Frame unit from 400%), `useFrameRulers.tsx` (the layers for `FrameOverlayLayers`)
- `MemberChrome.tsx`: member selection box, 1 pt solid at every zoom (`borderScreenSpace`, #1014)

## Boundary

The rest of node-graph reaches this folder only through `index.ts`. Today
NodeGraph mounts the early Frame hooks and the layers, and wraps its board
in `FrameBoardProvider`, the host that runs the late ones below it (so a
member selection change does not render NodeGraph) with NodeGraph's
services as props; the board View and the command bridge ask the Frame
port (`createFrameBoardPort`), `actionPolicy` asks `frameActionPolicy`;
DesignToolOverlays places the Frame's runs (`FrameOverlayLayers`) between
its core layers and hands them only the tool and the viewport,
`applyGraphAction` hands the Frame's actions to `applyFrameAction` and
`nodeBodies.ts` calls `registerFrameNodeBody()` for its body. The layers gate
(`scripts/check-module-dag.mjs`) fails an import past `index.ts` and counts
the core's imports here (`CORE_TO_DOMAIN`), shrink-only.

Kept in node-graph core: `StateStrip` (the Flipbook's strip too), the ink pen
(`PenOverlay`, `penStrokes`, `penStrokeGeometry`), the Frame glide
(`boardGlide`, `hooks/useFrameGlide`: the camera), `stampPathStroke` (a paint
bake), `DesignToolOverlays` (the ink pen, the laser, the lasso and its box;
`ZoomTrackingTransformOverlay`, which the member box shares) and
`interactionStore`'s z strides.

## Dependencies

node-graph core (`types.ts`, hooks, `nodeKeys`, `controls`,
`interactionStore`, `NodePanelLayer`, `StateStrip`, `PreviewClockContext`,
`applyGraphAction`), node-graph's video domain (the upstream hash), and
graph-model, pipeline-core, vector, frame-hierarchy, frame-snap, animation,
node-types, components, styles, theme, utils, lasso, keybindings, tooltip,
settings, pipeline, nodes.
