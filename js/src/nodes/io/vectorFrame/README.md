# Frame Node (type `vectorFrame`)

User-facing name **Frame** since #536 (the node accommodates raster + text
members going forward - see `docs/archive/design/frame-states-design.md`); the internal type
id stays `vectorFrame`, no document migration.

A Figma-Frame-style container for vector work. The frame groups vector
paths/shapes, exposes them through a bottom-pill hierarchy, and rasterizes them
to an image on `out-image`. A second `out-video` port carries a playable
descriptor once Frame States have been rendered (see § Frame States). No input
ports, no in-body parameter rows (everything is edited in the bottom-pill
popover).

## Raster route (#619)

`execute` paints members in list order. Runs of consecutive VECTOR members go through `paintVectorRun` -> `gpu.renderVectorPathsToTexture` (one native call per run: CoreGraphics on Mac, Direct2D on Windows, #625), drawn onto the frame canvas at identity. That is what makes a 300-member SVG import a ~35 ms raster instead of the canvas2d shim's 8.5 s (one CPU mask round trip per member), and what keeps even-odd holes: the shim cannot fill even-odd. Image and text members break a run and take their existing shim routes, so z-order interleaves exactly as the member list says. On a platform without the native op the run falls back to `paintMember` per member (slow, holes filled solid) - correctness of ORDER is the same either way.

## Layer masks (#637 P6a)

Masks live on a `VectorGroup` (`VectorGroup.masks`), because a mask clips a
LAYER and the Lottie importer already makes one group per layer.
`computeFrameMembers` walks each member's ancestor groups and hands the
executor the inherited masks plus a `maskGroupId`; adjacent members sharing
that id are one masked group.

Masking is a COMPOSITE step, not a per-path one: the group's members paint
into their own texture, the combined mask coverage modulates its alpha
(`gpu.applyMask`), and the result composites into the frame. Doing it per
group is what makes a partial-alpha mask correct where the group's members
overlap each other - distributing the same mask over the members individually
is only equivalent at coverage 0 or 1. It also means image and text members
inside a masked group are masked for free, and nothing is ever read back: the
member texture, the mask coverage and the composite all stay on the GPU.

The mask coverage is built by `buildMaskCoverage` (`js/src/vector/maskCoverage.ts`,
#638), shared with the board overlay so the two cannot drift. It is a
PREMULTIPLIED coverage texture (`rgb = a = coverage`), which `applyMask` and
D2D's opacity brush both read natively. Masks combine in list order:
intersect/darken and subtract go through `gpu.applyMask` (a per-pixel multiply
that also clears OUTSIDE the mask), add/lighten -> `blendTextures` Lighten,
difference -> Difference; a FIRST mask that subtracts or intersects starts
from full coverage, the After Effects rule.

A mask is animated geometry like a member: it has its own id, an animated
mask path keys the `anchors` (morph) channel under that id, and it takes the
layer's TRANSFORM tracks so an animated layer carries its mask with it. It
takes neither the opacity nor the visibility track - a mask is coverage, not
content. Mask geometry is world space like a path's, so frame capture, move
and `scaleVectorFrame` all treat it identically.

**Board (#638):** the board draws members as live `<Path>` elements; each
masked group's run is wrapped in a `pointerEvents: "box-none"` View carrying
the `maskTexture` style prop (`vector-mask-<frameId>-<groupId>`,
`node-graph/frame/BoardVectorContent.tsx`), with the coverage textures owned by
`node-graph/frame/useFrameMaskTextures.ts`. So the board and the raster mask
identically.

## Concept

- **Membership is tagged, not owned.** Vector paths stay in
  `graph.annotations.paths[]` (world space); a path belongs to a frame when its
  `frameId` equals the frame node's id. This keeps members editable with the
  existing vector chrome and makes capture/release a single field write.
- **Size is in world units.** `params.width` / `params.height` are the frame's
  world-space extent. Because members are world-space vectors, the on-board
  frame rect equals the frame's coordinate extent (a vector drawn inside the
  frame maps 1:1 into the raster).
- **Output is a separate number (display size vs output size, 2026-09-09).**
  `params.outputWidth` / `outputHeight` are the raster's pixel size, the frame's
  intrinsic size (the Image node's `canvasWidth/Height` analogue). Absent =
  legacy `width * pixelRatio` (default 2). The pipeline reports the OUTPUT
  pixels to downstream inherit-sized nodes (`outputSize` on the definition),
  never the world size. Three gestures, three semantics:
  - **Corner handle = Scale** (Figma's Scale tool for one frame;
    `scaleVectorFrame`, planner in `node-graph/frame/vectorFrameScale.ts`): frame +
    every member + every state override scale uniformly about the top-left;
    the output stays. A display-size change. Live preview is one transform per
    frame in the overlay (`frameDragOffsets[*].scale`); the commit is one undo
    entry.
  - **Size rows = window resize** (`setVectorFrameSize`, and a generic
    `resizeNode` on a frame): the world size changes, members stay put, an
    explicit output scales proportionally so the pixel ratio the user saw is
    kept.
  - **Output rows** (`setVectorFrameOutputSize`): pixels only, aspect-locked
    to the frame.
  - **Alt+Shift+F** (the Image node's real-size toggle): a centre-anchored
    Scale to half the output size, then to 1:1 (`useGraphFraming.imageRealSize`;
    the scale rides in the press's one `resizeNodes` action, `scales`, with
    `anchor: "center"`, so the press is one undo step with every other fit). With Animate Transitions
    on, the body, the outline and the members ease together
    (`useNodeFitTransition`, #759).
  During the corner gesture the frame reuses the shared live-resize path
  (`onResize`: native element size + port-layer nudge) so ports and wires track
  the rect, and hands the COMMITTED size back on release (`onResizeEnd`, a
  no-op resize history drops) before the one `scaleVectorFrame` write.
  An SVG drop lands at a long side of 1024 world units with the file's own
  pixel size as the output, so a 4000 px poster is workable next to the other
  nodes and still renders at 4000 px.
- **Output.** The rasterized image is `rasterDimensions(params)` (explicit
  output, else `width * pixelRatio`), clamped through one shared scale at 8192
  per side, clipped to the frame when `clipContents` is set. The bake stale
  hash is computed in output-pixel space, so a Scale never reads as a stale
  bake.
- **Member styles.** The capture (`node-graph/frame/vectorFrameCapture`) hands the
  raster each path's whole style with the model's defaults stated: a cap or
  join left unset is round, as the board draws it, because the raster's own
  fallbacks are canvas's butt and miter. Line-end heads (#847) are drawn here
  from the same geometry the board uses (`vector/markers.applyMarkers`).

## Frame States (#538 / #539)

`params.states` (+ `transitions`, `activeState`, `loop`) hold per-member
overrides evaluated by `pipeline-core`'s `evaluateStates` / `evaluateHold`
under the engine clock; with 2+ states the output animates during playback
(`capabilities.timeDependent` is `frameIsAnimated`, so a static Frame never
re-rasters on a tick, and `naturalDurationSec` is the animation's length, #863). **Render** bakes the animation into an in-doc H.264 asset
through the `useVideoRender` template; `buildVideoOutput` then serves a
single-clip descriptor on `out-video` from `assetRef` / `sourceGuid` /
`bakeFps` / `bakeDurationSec` / `bakeWidth` / `bakeHeight`. Before the
first Render an animated Frame's `out-video` is a video with no tracks that
names it (`pendingVideo`, #1060), so a Monitor it feeds offers its Render; a
still Frame's stays empty. `bakeRevision` / `lastBakeAt` drive the stale-bake badge.
`bakeRevision` is `computeFrameStatesContentHash`, which also folds in
`computeFrameUpstreamHash` when a member shows a node's picture: that node
and everything feeding it, by the shared upstream signature, so an edit there
stales the bake (#869). The board reads it from `SlotFacts.kindStamp`, which the Frame port's
`slotStamp` makes.
Agents press Render as `renderButton` (declared in `agentSurface`, agent plan
item 8), awaitable on `lastBakeAt`; on a Frame with nothing to animate the
handler alerts and writes nothing, so an await runs to its timeout.
`paramsVersion: 2` (#573): `pixelRatio` 1 -> 2 and an existing bake's
dimensions are pinned before the bump so its descriptor keeps the file's real
size.

## Animation: two modes, one evaluator seam (#631)

A Frame animates in ONE of two exclusive modes (`docs/frame-keyframes-design.md`):

- **States** (`params.states` + `transitions`, #537-#542): arrangements
  with one spring per transition. Ops in `node-graph/frame/frameStates.ts`,
  evaluator `pipeline-core/frameStateSchedule.ts`.
- **Keyframes** (`params.keyframes`, K-P0 shipped 2026-09-10): per member,
  per channel (translate / scale / rotation / opacity / visible in v1) a
  keyframe list over continuous seconds with per-segment easing (cubic
  bezier, linear, hold; default ease-in-out). Values are overrides relative
  to base about a pivot recorded on the track. Ops in
  `node-graph/frame/frameKeyframes.ts`, evaluator
  `pipeline-core/keyframeTracks.ts` + `bezierEase.ts`.

`animationMode` is explicit when the K-P1 segment control writes it and
DERIVED otherwise (keys on any track = Keyframes; states = States). The
executor, the board ticker (`useFrameStatePreview`) and the bake never read
`states` or `keyframes` directly: they call
`pipeline-core/frameAnimation.resolveFrameAnimation`, which returns the same
resolved-member map in both modes (idle = the selected state / the authoring
`keyframes.playhead`; playing = the clock). Board writers (transform box,
body drags, Hierarchy eye + opacity) go through the writer twin,
`node-graph/frame/frameAnimation.ts` (`memberEditTarget`,
`translateMemberOverride`, `setMemberOverrideTransform`, ...), which applies
THE RULE in Keyframes mode: keys on the channel write AT THE PLAYHEAD, no
keys at playhead 0 is a base edit, no keys past 0 writes two keys (identity
at 0, the value at the playhead). The playhead is written FINAL + TRANSIENT
like `activeState`. Pins: `frame-keyframes-{evaluator,model,e2e,raster,panel}.test.tsx`.

**The Animate tab (K-P1, #632).** The third pill button is Animate
(`framePill.animate`; the panel id stays `"states"` so testIDs are
unchanged). `VectorFrameAnimatePanel` renders a States | Keyframes segment
(`frame-animate-mode-<mode>-<id>`): picking one writes `animationMode` and
reveals that mode's body - the States strip + transition panel
(`StatesPanelBody`, moved verbatim from the popover) or the Keyframes
timeline (`VectorFrameKeyframesPanel`: transport, ruler, dope sheet, easing
card). States -> Keyframes with states present offers Convert
(`convertStatesToKeyframes`, springs approximated as beziers, stagger not
carried) or Start empty; Keyframes -> States with keys and no states is
refused with an inline toast. The panel widens to the Frame's width
(floored at 360) in Keyframes mode. `hooks/useFrameKeyframesPanel` builds
the bundle: rows from the hierarchy tree, key ops through the Keyframes
ops, the playhead written FINAL + TRANSIENT, a ruler scrub routed through
the board's live scrub channel (`useFrameStatePreview.scrubPlayhead`) so
the raster re-executes once on release. Shortcuts while the Frame is
selected: Enter play (either mode), `,` `.` step a frame, `Shift+,` /
`Shift+.` start / end, `[` `]` previous / next key; a Space TAP toggles
play (`hooks/useNodeGraphKeyHandlers`), held Space still pans. Deferred
from K-P1: key copy / paste, Alt-stretch retiming, a plain-click segment
ease menu, draggable easing handles, Flipbook Space tap.

**Lottie import (K-P2, #633).** Dropping a `.lottie` (dotLottie ZIP) or a
bodymovin `.json` lands a NEW Frame in Keyframes mode: members from the
layers / shapes, v1 tracks from each layer's transform + opacity + in/out
points, fps and duration from the composition, sized like an SVG drop
(display side capped, the composition's pixel size as the output). Losses
are counted and shown on the drop toast. See `js/src/lottie/README.md`.

**Lottie export (K-P3, #634).** "Export Lottie" in the Keyframes gear, and
the "Lottie" button on the States transport (States are sampled per frame
at 30 fps through the shared evaluator, so export == play). The button
routes `nodeButtonPress` (`exportLottieButton`) to `app/useLottieExport`,
which builds the frame-local members with `computeFrameMembers`, hands them
and the tracks to the pure exporter, and writes the JSON where the save
dialog says. Text / image members and visibility toggles past the first
in/out pair are counted on the completed toast. An agent (agent plan 8b)
passes the destination ON THE PRESS (MCP triggerButton `args.path`), never
on the node: a person's press has no args and always gets the dialog, so no
stored value or received document can choose where a person's export lands.
The path is checked by `mcp/pathPolicy` (`.json` only, no `AppData`, an
existing file only if it is already a Lottie) and the outcome lands in
`lottieExportResult` (`{ at, path }` or `{ at, error }`, any throw
included), the param the button's completion contract watches.

**Trim path (v2, #635).** A sixth channel, `trim` (start / end fractions +
offset turns, After Effects "Trim Paths" individual mode): the resolved
member state carries it, `vector/trim.ts` cuts the GEOMETRY by arc length
(de Casteljau splits on a 32-sample flattening; a closed contour becomes an
arc, a window crossing the seam stays one piece), and both the board
overlay and the raster cut the same arc. Authored from the Keyframes
panel's Trim card (Start / End / Offset, THE RULE at the playhead; a first
value at 0 is a key) and by Lottie import (`tm`); exported as `tm`. Fill
and stroke are both trimmed, so draw-on reads on strokes.

**Path morph (v3a, #636).** Channel `anchors` on `MemberKeyTracks` holds
per-anchor DELTAS from the member's base anchors (`vector/morph.ts`;
identity = the empty array), lerped anchor-wise when the layouts match
(anchor count + `newSubpath` flags; a mismatched delta is ignored). The
resolved state carries the delta and every geometry consumer applies it
FIRST, then the transform, then the trim. Authored on the board: the Shape
row's diamond (or Key all) starts morph authoring, the member keeps its
anchor chrome past playhead 0 and loses its transform box while it has no
transform / trim keys, and an anchor drag writes the delta as a key at the
playhead. Lottie: animated `sh` and `rc` / `el` import as morph keys;
export writes an animated `ks` per contour.

**Paint channels (v2, #635).** `fill`, `stroke` (hex with alpha) and
`strokeWidth` (world units) are ABSOLUTE keys: a keyed field wins over the
member's style, unkeyed fields follow base restyling, and the two-key rule
writes the member's base value at 0 (`writeKeyAt(..., baseValue)`). The
style bar routes through `frameAnimation.routeStylePatchToKeys`: in
Keyframes mode with keys or a playhead past 0 the patch becomes keys (one
`keyframes` write per Frame); otherwise it stays a base edit. Colours
lerp in straight-alpha sRGB (`pipeline-core.lerpHexColor`, "none" holds).
The resolved style rides `ResolvedElementState.style` / the render-data
record into the overlay and the raster. Lottie `c` / `o` / `w` keys
import and export. Dash offset is not a channel yet (native raster work on
both platforms).

## Gotchas

- `VectorFrameParams` (`js/src/node-types/types/paramsIO.ts`), beyond the `getDefaultParams` keys: `outputWidth` / `outputHeight`, the Frame States set (`states`, `transitions`, `activeState`, `loop`), the Keyframes set (`animationMode`, `keyframes`; #631), the bake set (`assetRef`, `sourceGuid`, `bakeFps`, `bakeDurationSec`, `bakeWidth`, `bakeHeight`, `bakeRevision`, `lastBakeAt`), `lottieExportResult` (the Export Lottie completion record)

## Build status (phased)

- **Phase 0 (done):** node shell - definition, registration, sizing, framed body.
- **Phase 1 (done):** membership data model - `frameId` on `VectorPath`,
  `setVectorPathFrame` action + reducer.
- **Phase 2 (done):** bottom-pill member hierarchy + Size editing
  (`VectorFramePopover`, `setVectorFrameSize`).
- **Phase 3 (done):** auto-capture on draw-over (bbox-center-inside, top-most
  frame; `node-graph/frame/vectorFrameCapture.ts`).
- **Phase 4 (done):** drag-in/out (whole-path move re-evaluates membership) +
  move-follows-children (`moveSelection` carries member `pathIds`).
- **Phase 5 (done):** member rasterization output. `execute()` rasterizes the
  frame's members (injected as the engine-only `_members` param by the
  graph->pipeline sync, in frame-local coords) via the native vector raster
  (`gpu.renderVectorPathsToTexture`, see § Raster route); image / text members
  still go through the canvas2d GPU mask pipeline.
- **Phase 6 (done):** delete cascade on frame delete (since 2026-09-10 the
  members, groups, images and texts are DELETED with the frame, coalesced
  into the delete's undo entry; before that they were released to the wild
  board, which read as "shapes left behind" on imports) and drag-in undo
  coalescing.
- **Color + Options + Clip (done):** the bottom pill was three tabs then (today: Contents, Frame Fill, Animate, Frame Options) - Hierarchy,
  Color, Options. The Color tab IS a live swatch of the current `backgroundColor`
  and opens the `ColorPickerPanel` DIRECTLY on click (mounted at the app-overlay
  slot via `useAppOverlay`, anchored to the swatch) - no intermediate pill panel,
  no second swatch click. Color drives the on-board body + the raster bg. Options
  = Size W/H + clip toggle.
- **`clipContents` (what it does):** clips a frame's MEMBERS to the frame rect,
  both on-board (per-frame `overflow:hidden` box in `node-graph/frame/BoardVectorContent.tsx` -
  the engine `PushClip`-scissors children) and in the raster (bounded to W*H). It
  only affects MEMBERS (paths whose `frameId` is this frame). A WILD path that
  merely overlaps the frame visually is not a member and is never clipped - drag
  it onto the frame (see one-motion move below) so a body-commit captures it.
- **Members ride the frame drag as ONE offset (#619 perf).** `frameClips` is
  derived from committed node positions (stale mid-drag, since node moves run
  via SharedValue, not setState - #267). While a frame is dragged the frame
  domain's drag carry (`node-graph/frame/frameDragCarry.ts`) publishes only
  the member store's drag offsets (frameId -> {dx,dy}), which the member layer,
  the Frame chrome and the rulers read themselves, so a move renders no
  NodeGraph; member anchors / images / texts are NOT rewritten per pointer move.
  `BoardVectorContent` applies the offset at render: a clipping frame's clip
  box shifts (its contents are frame-local and untouched), a non-clipping
  frame's members sit in a zero-size `vector-flat-<id>` wrapper that carries the
  offset as a transform. So 180 Path elements keep their tessellation and every
  `VectorPathView` memo holds for the length of the drag (a 182-path SVG import
  used to drop the board to ~30 fps). The final delta lands on the local
  mirrors ONCE at release, next to the `moveSelection` action.
- **Click the frame background to deselect a member.** The frame body's
  pointer-down clears the vector selection (`onSelectVectorPath("")`) before the
  normal node press - Figma-style "click empty frame area drops the child
  selection". Members `stopPropagation`, so this only fires on empty-area clicks.
- **On-board pointer model (Figma-like):** the clip box is `pointerEvents:"none"`
  (NOT `box-none`). Historical: before #630 `box-none` degraded to `"auto"`
  and made the overflow:hidden box a self-hit target that consumed empty-area
  clicks meant for the frame body (so the body wasn't draggable); `"none"`
  was chosen then and still reads correctly. With `"none"` the box is never a hit target and empty frame area falls
  through to the body (draggable). Since #630 `"none"` cascades to the subtree, so
  members stay pickable by setting `pointerEvents: "auto"` themselves.
- **One-motion vector move (`node-graph/frame/BoardVectorContent.tsx`):** in the
  Pointer tool a committed path is press-dragged in a single gesture - capture on
  pointer-down, live `onPathEdit(..., "live", "body")` translate on move,
  commit + select on up; a tap (no move) just selects. Select is deferred to
  pointer-up because selecting on down makes the path the edit path, which
  unmounts it from this layer and drops the capture. A drag that ends over a
  frame is captured (the body-commit re-evaluates membership) - this is how wild
  paths get into a frame and start clipping.
- **Nesting / hierarchy (done, Figma-style):**
  - Data: `VectorGroup` (annotation) + `parentId`/`order` on `VectorPath`;
    `frameId` stays the O(1) owner. Tree reconstructed by `vectorFrameTree.ts`.
  - Actions (`vectorFrameOps.ts`, shared by reducer + handlers): group / ungroup
    / reparent / reorder / group visibility / lock / rename.
  - Raster + on-board display both follow the tree paint order and the
    group-visibility cascade.
  - UI: `VectorFrameHierarchy.tsx` - an indented, collapsible tree with per-row
    select / remove (paths), visibility / lock / ungroup (groups), mask rows
    with an invert toggle (#637), a per-member eye when the Frame has states
    (#550), a Group
    button, and drag-and-drop (drop between rows to reorder, onto a group to
    nest). The list is a NATIVE-scrolling box capped at 12 visible rows
    (#619: a 180-row import made the popover taller than the screen) - the
    OmniMenu pattern: rows are plain absolutely-positioned children, the box
    offsets and culls them itself, and the drag / click math reads the true
    offset back from the element (`getScrollOffset`). Do not reintroduce a
    JS-windowed list here: mirroring wheel deltas drifts from the native
    position (rows vanished, clicks landed one row off - field 2026-09-08).
    The board's whole element selection (`selectedElementKey`, built by
    `frameElementSelectionKey`) is mirrored into the tree's highlight, so a
    click or a multi-select on the canvas shows up in the panel and reaches
    Group (#988). Drop math is `computeDropTarget` (unit-tested); the gesture is
    e2e-tested.

### Deferred / follow-ups

- Per-PATH visibility/lock (today only groups have visibility, which cascades).
- Inline group rename in the panel (groups default to "Group").
- Frame-in-frame nesting (a frame node inside another frame's hierarchy) - the
  membership model only tags vector paths/groups, not nodes.
- A drag-in e2e for a wild board path (Path elements report 0,0 layout rects).

### Data path (how members reach `execute()`)

The pipeline executes a node with params + inputs only; it never sees
`annotations`. So a frame's members are injected as a transient, engine-only
`_members` param by `useGraphPipelineSync` (`computeFrameMembers`): on full
graph swaps (`setPipelineGraph`) and incrementally after each
membership/geometry/size action (`syncFrameMembers`). `_members` is written via
`updateNodeParams` (engine only, never `graphRef`), so it never persists -
`annotations.paths` stays the single source of truth. Every OTHER writer to
the native graph (the history funnel's commit and restore) pushes graph-model
params without `_members`; the shadow funnel re-asserts them through
`installFrameMembersShadowProvider` (`node-graph/frame/vectorFrameCapture.ts`), or
a document open leaves every Frame empty until a frame edit
(`js/tests/frame-members-shadow-push.test.tsx`).

Groups as real parents (#993, docs/frame-hierarchy-design.md): when a
group in the Frame has a rest transform, or a track or state keys one,
each member carries `groups`, its ancestors outermost first. The raster
resolves the groups with the members (out of the States stagger, about
`groupAnimationPivots`) and draws each member through
`parentChainAffine`, its own override under it; opacity multiplies down,
and a mask takes its owning group's whole step. A Frame whose groups are
all folders gets no `groups` and takes today's path, byte for byte
(`js/tests/frame-hierarchy-raster.test.tsx`).

## Files and dependencies

- `keys.ts`: the keys a selected node takes (`keyTable`), data only: the Handbook's keys table is generated from it (`scripts/gen-handbook-keys.mjs`).
- `types.ts`: the member shape the sync hands `execute` (`FrameMember`, its anchors, groups and masks).
- `definition.ts`: node definition, `rasterDimensions`, the raster route
  (`paintVectorRun` / `paintMember`), `buildVideoOutput`, migration.
- `nodes/imageHandles.ts` for the output-port image handles.
- `node-graph/frame/VectorFrameNode.tsx`, the on-board body component.
- `node-graph/GraphNodeSlot.tsx`, the render-dispatch seam (selects the body by
  node type).
