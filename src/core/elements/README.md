# Elements

UI element classes that form the visual tree.

## Files

### `Element.h` / `Element.cpp`
Base class for all UI elements.

**Responsibilities**:
- Yoga node management for flexbox layout
- Parent/child relationships
- Layout rect calculation (absolute screen coordinates)
- Interaction state (hovered, pressed, enabled)
- Event handlers (onClick, onMouseEnter, onMouseLeave)

**Key Methods**:
- `AddChild()` / `RemoveChild()` - Tree manipulation
- `CalculateLayout()` - Triggers Yoga layout pass
- `UpdateLayoutRects()` - Converts Yoga results to absolute coordinates. Incremental (#793): it skips a subtree whose Yoga node has no new layout, whose parent origin did not move and which is not stale; an input Yoga does not see (hit slop, absolute <-> fixed, a static transform, a path's geometry) calls `MarkLayoutRectsStale()`, and App runs a rects-only pass when the rects are stale and Yoga's layout is clean. `getActivityCounters().layoutRectsVisited` counts the visits (tests). The subtree AABB takes each child's box through the child's own static transform, plus what it draws outside its layout rect (`GetContentAABB()`: a path's geometry), so hit-testing and culling prune where things draw (#1001); a SharedValue-bound transform below leaves an ancestor unbounded (`IsSubtreeUnbounded()`), and it does not prune through it. `onLayout` handlers fire after the walk, in walk order (#1176): a handler may mount or unmount anything, itself included, and one an earlier handler took off the tree gets no event (`js/tests/layout-callback-unmount.test.tsx`).
- `InvokeHandler()` - Calls a stored handler (click, pointer, key, scroll, magnify, hover, layout; a text input's change, focus and blur; a terminal's and a spreadsheet's focus and blur; a mesh view's action) through a copy, so a handler whose own commit clears or replaces its slot keeps running; returns whether the element is still under its root, and a pointer or key event stops bubbling from an element its handler unmounted (#1182, `js/tests/handler-slot-lifetime.test.tsx`).
- `Render()` - Virtual method for drawing (overridden by subclasses)

**Painted setters mark the frame (#760 phase 2)**: a setter that changes a drawn value assigns through `SetPainted(_field, value)`, which marks the App's frame dirty only when the value changed (`MarkRenderDirty()` for anything else drawn). Layout setters dirty Yoga instead. Gated by `scripts/check-element-setters.mjs`.

**Retained layers (#1116)**: a View with `retainLayer` (`SetRetainLayer`; the board's `node-graph`) draws from a picture the renderer keeps while nothing under it changes. The mark is scoped: `MarkRenderDirty()` also marks every retaining element at or above the one that changed, a moved rect marks itself in `UpdateLayoutRects`, and a child list change marks the parent. A paint change no element can name (a texture written in place, a SharedValue, an animation, input, a resize) goes through `Element::MarkAllPaintDirty()`, a paint epoch every picture checks. `BoxElement::RenderRetained` runs Dirty (a mark: draw), Settling (a quiet frame: draw and keep the picture), Snapshot (draw the picture), and engages only on an opaque, clipping, square, untransformed box at whole device pixels. `MAGERIE_RETAIN_CHECK=1` (or `=eager`, a picture after every quiet draw) compares each frame a picture stood in for with the same scene drawn in full and logs `[RETAIN-CHECK]`; tests: `js/tests/board-retain-layer.test.tsx`.

**Yoga Style Setters**:
- Size: `SetWidth`, `SetHeight`, `SetMinWidth`, etc.
- Spacing: `SetPadding`, `SetMargin`
- Flex: `SetFlexDirection`, `SetFlexGrow`, `SetJustifyContent`, `SetAlignItems`
- Position: `SetPosition`, `SetPositionValue`
- Gap: `SetGap`, `SetRowGap`, `SetColumnGap`

### `BoxElement.h` / `BoxElement.cpp`
Colored box with optional rounded corners and borders.

**Properties**:
- `backgroundColor`, linear / radial gradient
- `cornerRadius` - Uniform rounded corners
- `cornerRadii` (TL, TR, BR, BL) - Per-corner rounded corners
- `borderColor`, `borderWidth` - Border styling
- `borderStyle` - Solid, Dashed, or Dotted (dashed/dotted fall back to solid on rounded rects)
- `borderScreenSpace` - the border width is screen px at any zoom (from `GetWorldTransform()` in `Render()`, as `GridElement` does) and the stroke sits just outside the box, with no clip inset (#1014)
- `boxShadow`, `glow` - single shadow / outer glow
- `blurRadius`, `backdropBlurRadius` (+ `backdropBlurFrozen`) - element blur and frosted-glass backdrop
- `maskTextureId` - layer mask (#638), `blendMode` - backdrop blend (#642, Metal only)
- `clipChildren` (on `Element`) - Enable clipping for overflow

**Rendering**: Draws background (gradient or solid), then border (solid stroke or dashed/dotted FillRect segments), then recursively renders children.

**Compositing**: When `opacity < 1` and the element has children, BoxElement automatically uses `PushCompositingLayer` to render the subtree to an offscreen texture at full opacity, then composites it back at the group opacity. This prevents overlap artifacts from overlapping children. The compositing bounds are expanded to include shadows/glows on both the element and its direct children.

### `TextElement.h` / `TextElement.cpp`
Text rendering element.

**Properties**:
- `text` - The text content
- `fontFamily` - Font name (default: "SF Pro"; DirectWrite substitutes Segoe UI on Windows)
- `fontSize` - Size in points (0 = engine default)
- `fontWeight` - Weight enum (Thin to Black)
- `textColor` - Text color
- `segments` (`std::vector<TextSegment>`) - Optional per-range styling. Each segment has its own `color`, `fontWeight`/`fontSize`/`fontStyle` overrides (gated by `has*` flags), a `textDecoration` override (gated by `hasTextDecoration`; underline and line-through drawn in the segment's colour; set natively only, by the spreadsheet grid), `backgroundColor` (gated by `hasBackgroundColor`), and bg geometry: `bgRadius` (0 = flat rect, > 0 uses `FillRoundedRect`), `bgPaddingX`/`bgPaddingY` (inflate the rect around the glyph extent for a "pill" feel). Per-segment backgrounds paint as `FillRect`/`FillRoundedRect` behind the glyphs *before* the glyphs draw, using the same per-line rect math as the selection-highlight loop, so a wrapping segment yields one rect per visible line, all line-aligned. Geometry knobs are paint-only and don't affect layout.

**Public methods of note**:
- `SetSegments(const std::vector<TextSegment>&)` - Replace styled-segment list. Concatenates `text` for layout/selection.
- `GetSegmentRects(size_t segIdx) const` - Returns one `Rect` per visual line that segment occupies, in this element's local coordinates (origin = layout rect's top-left, with `_textBoxTrim` and the segment's `bgPaddingX/Y` baked in, so the rect matches the visible pill, not the glyph-tight extent). Empty when the index is out of range or text/text-engine are unset. Used by JS to size overlays (e.g. hit-target Pressables) precisely on top of a styled run without a duplicate text node.

**Note**: Uses Yoga measure function for intrinsic sizing: text is automatically measured when layout is calculated. Per-segment backgrounds do **not** affect layout; they're paint-time only.

### `PathElement.h` / `PathElement.cpp`
Vector path rendering element for bezier curves, lines, and shapes.

**Path Data**:
- `SetPath(PathData)` - Set path from PathData object
- `SetPath(string)` - Set path from SVG path string (e.g., "M 0 0 C 50 0, 50 100, 100 100")

**Stroke Properties**:
- `stroke` - Stroke color
- `strokeWidth` - Line width (default: 1)
- `strokeScreenSpace` - the stroke width is screen px at any zoom: the width in local units comes from `GetWorldTransform()` at tessellation, which already reruns on a scale change (#1011)
- `strokeCap` - Line ending: `Butt`, `Round`, `Square`
- `strokeJoin` - Corner style: `Miter`, `Round`, `Bevel`
- `strokeMiterLimit` - Miter limit for sharp corners
- `strokeDash` - Dash pattern array and offset

**Fill Properties**:
- `fill` - Fill color
- `fillRule` - `NonZero` or `EvenOdd`

**Hit Testing**:
- `hitSlop` - Expand hit area for thin strokes

**Note**: PathElement uses absolute positioning within its parent. Coordinates in the path are relative to the element's layout position.

**Usage**: Ideal for nodegraph edges, custom shapes, and vector graphics. See `src/core/path/README.md` for path data documentation.

### `TextInputElement.h` / `TextInputElement.cpp`
Editable single-line text input field.

**Text Properties**:
- `text` - The text content
- `placeholder` - Placeholder text when empty
- `cursorPosition` - Current cursor position (byte offset)
- `selectionStart`, `selectionEnd` - Selection range

**Font Properties**:
- `fontFamily` - Font name (default: "SF Pro")
- `fontSize` - Size in points (0 = engine default)
- `fontWeight` - Weight enum (default: Regular)

**Color Properties**:
- `textColor` - Text color
- `placeholderColor` - Placeholder text color
- `cursorColor` - Cursor/caret color
- `selectionColor` - Selection highlight color
- `backgroundColor` - Input background
- `focusedBorderColor` - Border color when focused

**Visual Properties**:
- `borderRadius` - Corner radius
- `borderWidth` - Border width
- `paddingHorizontal`, `paddingVertical` - Internal padding

**Features**:
- Full keyboard navigation (arrow keys, Cmd+arrows for line, Alt+arrows for words)
- Selection support (Shift+arrows)
- Word/line deletion (Alt+Backspace, Cmd+Backspace)
- Cursor blinking (530ms interval)
- Horizontal scrolling for overflow text
- UTF-8 aware character/word boundaries
- `onChange` callback when text is modified

**Focus**: Set `focusable=true` (default) to receive keyboard events. Focus is managed by App.

### `IconElement.h` / `IconElement.cpp`
Renders an icon registered with `IconRegistry` (vector SVG → tessellated triangles). Resolves `currentColor` against the element's `color` prop.

### `GridElement.h` / `GridElement.cpp`
Infinite board background grid. Minor/major lines (`SetBaseSpacing`, `SetMajorEvery`, `SetMinorColor`, `SetMajorColor`, `SetStrokeWidthPx`); `SetMinScreenSpacing` fades minor lines out as the board zooms out. Reads the board transform at render time, so pan/zoom never re-lays-out.

### `RulerElement.h` / `RulerElement.cpp`

A ruler along one edge of a pan-and-zoom view (the board's rulers, Shift+R), in screen space. `Render()` reads the view's SharedValues (translate x/y and scale, set by `SetViewportIds`) each frame, so ticks and labels follow a pan or a pinch with no React render, as `GridElement` does for the grid. Labelled ticks fall on 1, 2 or 5 times a power of ten (`MajorStep`), at least 56 px apart, with minor ticks between; labels read from `SetOrigin` (the selected member's Frame corner, else 0), and `SetHighlight` lights the selection's extent. Wrapped by `js/src/components/Ruler.tsx`.

### `KeyBandElement.h` / `KeyBandElement.cpp`

The shared timeline's key band (docs/design/shared-timeline.md): the keys of a column of rows drawn from typed arrays a row (`SetKeys`: frames, eases, flags), batched into one triangle draw a colour, so a rig's clip (about 5,000 keys) paints with no React render. Rows nest by depth; a folded group hides its rows; a group row draws the union of its children's keys, and a click on a union mark resolves to the child keys. Click, Shift-click (toggle), box (Shift adds) and drag in whole frames (Alt: scale about the playhead) go out through `SetOnAction` as plain-words JSON, a drag as "live" then one "commit"; the band draws a drag's keys itself and never re-sorts mid-drag, and keeps the drag through a `SetRows` with the same ids in the same order (an adapter re-rendering on its select), cancelling it when the rows change. Derived keys (flag 4) draw hollow and are never picked. The view's first and last frame and the playhead read SharedValues in `Render()`. Pointer capture and redraw come from `SetAppCallbacks` (AppHostedElements.cpp). Wrapped by `js/src/timeline/KeyBand.tsx`.

### `PixelGridElement.h` / `PixelGridElement.cpp`

A hairline at each whole unit across the element's own rect, from a minimum zoom (`SetMinScale`, default 4 px per unit): the pixel grid over a Frame. Reads its world transform in `Render()` like `GridElement`, but stops at its rect and fills only the part on screen, so a dense grid stays cheap. A line starts at its unit and runs one device pixel (`SetStrokeWidthPx`), crisp at a whole-pixel pan. Wrapped by `js/src/components/PixelGrid.tsx`.

### `TerminalElement.h` / `TerminalElement.cpp`
Terminal grid surface for the Terminal node (#561). Binds to a `TerminalEngine` session by id and paints the cell grid in two passes (all background runs, then all glyph runs) to avoid flushing the textured batch per cell. Cell metrics come from live font metrics, never hard-coded. **Security:** keyboard input routes natively (`DispatchKeyboardEvent` feeds the engine directly, no JS handlers, no bubbling); this is the enforcement point of the "no JS write API" posture in `core/terminal/README.md`. Pointer/scroll handlers are installed in the ctor (JSX must not set pointer props); drag selection + Edit-menu Copy/Paste route through the native clipboard.

### `MeshViewElement.h` / `MeshViewElement.cpp`
The 3D editor's viewport (`<magerie-mesh-view>`, docs/design/3d-mesh.md section 9). Binds to an editable mesh by id and draws it through `IRenderer::RenderMeshView` with the editor's grid, overlay and gizmo (`mesh/MeshEditorDraw`, `mesh/MeshGizmo`). Input is native: the camera on Alt and the mouse buttons, the wheel and fly keys (`mesh/MeshNav`), hover, click and box select with Maya's modifiers (`mesh/MeshPick`), gizmo drags with X, V and C held for snapping, and Move's press-and-drag on a part (Maya's tweak). Each finished edit runs as one engine op and reaches JS as one `onAction` (`edit`, `selection`, `contextMenu`, `camera`), so JS adds the undo step and opens menus. It notices an undo itself through the engine's revision. The image planes, drawn behind the mesh and framed as one first shows, are `MeshViewElementPlanes.cpp`. With `setUVView` it is the UV Editor instead (`MeshViewElementUV.cpp`): the UV layout over the albedo or the checker (`setUVSlots`: the islands of those material slots alone, for the pick, the box, the drags and the menu's ops too), a click picking an island's faces (`uvSelect`), a drag moving it, the selection box's corners scaling and just outside them turning, each one `uvTransform` and one `edit`; the scroll pans, Cmd-scroll and a pinch zoom. Carrying the selection from one mode to another is `MeshViewElementSelect.cpp`. Each selection gesture (a click, a box, a menu's select, a mode switch) ends in one selection step in the engine's history (`MeshEngine::CommitSelection`, docs/design/3d-selection-undo.md), so Cmd+Z walks selections in order with edits; the Parts panel's `selectParts` and each material slot's picture (`setSlotAlbedos`) are `MeshViewElementParts.cpp` (its hovered part, `SetHoverPart`, lights through the overlay the frame starts from). With `setSkeleton` it is the Skeleton editor's view (`MeshViewElementJoints.cpp`, docs/design/3d-rigging-plan.md section 2): the mesh is the glass body and a skeleton's joints draw over it (a joint no vertex leans on, with none below it that does and a sibling under its parent, a socket or a helper, as a small dot with no bone), the left button selecting a joint (`joints`), dragging the selection in the view's plane (one `moveJoints`, mirrored under Symmetry X), and with `setJointTool` clicking a joint in at the middle of the body under the pointer (`addJoint`); each one `edit`. With `setSceneId` it draws a Scene instead (`MeshViewElementScene.cpp`, docs/design/3d-scene-node.md 8.1): the scene's instanced, culled draws under the same camera, a click picking an object (`sceneSelection`), its box drawn, F framing it; it draws under the scene's own light (its sky, sun, lights and effects' sprites, `MeshViewScenes::Light`), as `scene.render` does, and redraws on a new scene time (`MeshViewScenes::Time`) as well as a new revision. It reads scenes through `MeshViewScenes.h`, a service App hands it, never `scene/` itself (which reaches the renderer: the include would join the elements/renderer cycle). The view cube is `MeshViewElementCube.cpp`. JS methods: `ElementPrototypeMeshView.cpp`. Soft selection over the gizmo and the live Shrink/Fatten (its reach dotted, its radius ringed, the wheel resizing it) and the gizmo's orientation are `MeshViewElementShaping.cpp`; the typed numbers that drive a drag or a live op exactly are `MeshViewElementTyped.cpp`; F and A framing, an orbit by a delta and the camera's `camera` report are `MeshViewElementCamera.cpp`; `setMarks` dots over the mesh, never picked (Pose Check's faults), are `MeshViewElementMarks.cpp`. With `setShowJoints` (`MeshViewElementBend.cpp`) the joints drawn are the view's own mesh's rig, read-only: a click selects one (`joints`), a hover sends its name (`jointHover`), and with Rotate the gizmo sits on the selected joint and a drag bends the skin there through the engine's own posing, a copy shown in place of the mesh, never an op; Escape, an edit or another mesh returns it to rest. The live albedo during a stroke (through a canvas lookup App installs) and the Alt-click colour pick are `MeshViewElementPaint.cpp`. The weight brush (`setWeightBrush`, docs/design/3d-weight-brush.md) is `MeshViewElementWeights.cpp`: a left drag off a joint paints the selected joint's weights (and its twin under Symmetry) on a draft the engine shows, dab by dab, and lands on release as one `paintWeights` op and one `edit`.

### `SpreadsheetElement.h` / `SpreadsheetElement.cpp`
The Spreadsheet node's grid (#1088). Binds to a workbook in the `SheetRegistry` by id (`SetSheetId`; App installs the registry like the terminal engine) and paints the rows and columns on screen only: cell fills, the selection's tint, the headers, the gridlines in one batch, the cell text, then the selection's borders. The selection, the scroll position and the frozen panes are the engine's view (`SheetEngine::View`), so a `magerie.sheet` call marks the frame dirty and the next `Render()` reads them, with no React render. Like `PixelGridElement` it pushes its own opacity, transform and clip and reads its world transform for one-device-pixel lines at any zoom; below a legible size cell text draws as a block of its colour. Cell text and styles are cached per `SheetEngine::Revision()` and visible range, so a board pan does not ask the engine again. `HitAt` and `CellRect` map points and cells in its own space from the last layout. It tells the engine the grid's size (`SetWindow`) when it changes, so navigation scrolls by what is on screen. Scrolling is smooth: the view's `offsetX` / `offsetY` (points into the top row and left column, kept by `SheetEngine::ScrollBy` beside IronCalc's whole tracks) start the first scrolled track part way under the frozen panes, and each of the four panes draws under its own clip, so a part row never paints over the frozen ones or the headers; `HitAt` picks frozen tracks inside the frozen panes and scrolled ones past them. A merged cell (`SheetEngine::Merges`) draws as one, placed per pane each frame (`PlaceMerges`, its top-left may be scrolled off): its top-left's fill over the gridlines inside it, and its text across the span; `CellRect` on its top-left gives the whole merged cell. Rich text draws a segment per run: a link in the accent, underlined; a code span on a faint rounded fill it paints itself under the glyphs (the text engine draws glyphs only), on one-line cells. A cell whose text holds a line break draws every line, Wrap set or not (Excel turns Wrap on for one); the grid hands the engine its measured first line, line stride and margin (`SheetEngine::SetLinePitch`) so a row grows to exactly the block it draws. One rule places a cell's text in its row (`TextTop`, and `textTop` for the cell editor): a block that wraps sits at the top unless the cell is centred, and one line keeps the cell's alignment, bottom by default. A selection of several ranges (`SheetEngine::Ranges`) draws each one before the active range shaded, header-tinted and outlined as the active range is, and hides the fill handle.

### `TextSelectionHelpers.h`
Shared UTF-8 + word/line boundary helpers used by both `TextElement` and `TextInputElement`. Header-only.

### `ImageElement.h` / `ImageElement.cpp`
Image display element for rendering images from file paths or data.

**Properties**:
- `source` - Path to image file
- `resizeMode` - How image fills bounds: Cover, Contain, Stretch, Center
- `tintColor` - Color multiplied with image (for tinting)
- `cornerRadius` - Rounded corners (uses stencil clipping)
- `transparencyChecker` - A two-colour checker drawn under the texture in its draw rect (#1274), cells `cellSize` texture pixels square; the renderer draws it (`FillCheckerRect`), so it costs no texture

**Methods**:
- `SetSource(path, renderer)` - Load image from file path
- `SetImageData(data, length, renderer)` - Load image from raw bytes (PNG, JPEG, etc.)
- `SetTransparencyChecker(checker)` - The checker under the texture; a `cellSize` of 0 removes it
- `GetLiveCounts()` - Image elements alive and the textures they own (a decoded source, generated noise or a gradient; not a registry texture named by `textureId`), process-wide, for `_imageElementCountsForTests` (#1274)

**Resize Modes**:
- `Cover` (default) - Scale to fill, cropping as needed
- `Contain` - Scale to fit, letterboxing as needed
- `Stretch` - Stretch to fill exactly (may distort)
- `Center` - No scaling, center the image

- `SetSourceAsync(path, renderer, taskQueue)` - Decode on a `TaskQueue` worker, upload on the main thread; a `CancelToken` (`_loadingToken`) drops stale completions on source change / destroy.

**Note**: Images are drawn as GPU textures via `IRenderer::DrawTexturedQuad` (Metal on macOS, D3D11/D2D on Windows). Texture management is handled internally with automatic cleanup on element destruction.
