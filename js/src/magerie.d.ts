export interface Color {
  r: number;
  g: number;
  b: number;
  a: number;
}

// The event shapes native builds for the element handlers below
// (ElementPrototypeBase; styles re-exports them, #926).

/**
 * Coordinates:
 * - `x/y`: window. Rarely needed.
 * - `offsetX/offsetY`: the target element; fixed while bubbling, so it jumps
 *   between children.
 * - `containerX/containerY`: the current handler's element; recomputed while
 *   bubbling. Use these for drags. SCREEN pixels: under a scaled ancestor
 *   (node UI on a zoomed board) use `localPointer(e)` from `utils`.
 * - `scrollX/scrollY`: cumulative ancestor scroll; content position is
 *   `containerY + scrollY`.
 */
export interface PointerEvent {
  readonly x: number;
  readonly y: number;

  readonly offsetX: number;
  readonly offsetY: number;

  readonly containerX: number;
  readonly containerY: number;

  readonly scrollX: number;
  readonly scrollY: number;

  readonly pointerId: number;
  readonly pointerType: "mouse" | "touch" | "pen";

  /** 0 = left, 1 = middle, 2 = right. */
  readonly button: number;
  /** Bitmask of pressed buttons. */
  readonly buttons: number;

  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;

  /** 0-1; 1.0 for a mouse (#861). */
  readonly pressure: number;
  /** NORMALIZED to [-1, 1], 0 upright, as NSEvent.tilt; NOT W3C degrees.
   *  With tiltY: hypot is the altitude, atan2 the azimuth. 0 for a mouse. */
  readonly tiltX: number;
  /** See {@link tiltX}. */
  readonly tiltY: number;
  /** Barrel roll, 0-359 degrees, art pens only. */
  readonly twist: number;
  /** The pen is flipped over: this sample is its eraser end (#899). False
   *  for a mouse or touch. */
  readonly eraser: boolean;
  /** SECONDS on a monotonic platform clock: only deltas within a stroke mean
   *  anything (not Date.now()'s epoch, not the DOM `timeStamp`). Gives brush
   *  smoothing and replay a per-sample dt. 0 if the platform did not stamp
   *  it. */
  readonly timestamp: number;
  /** Synthesized by an injection binding (tests, benches, dev-ui CLI): no
   *  physical pointer behind it, so never judge it against the live cursor. */
  readonly injected: boolean;
  /** This handler's element is the first, from the element under the
   *  pointer up, with a press handler (onPointerDown / onClick): a press
   *  here goes to it first. On a captured move, which is not hit-tested:
   *  the element holding the capture. The brush ring shows only where the
   *  board's own handler is it (#912). */
  readonly isPressTarget: boolean;

  readonly currentTarget: Element;

  stopPropagation(): void;
  /** In an onPointerUp handler: pass this press through (#1017). After the
   *  up, native replays it (a down, then an up, at the down's point, with the
   *  down's button, pointer id and modifiers) to whatever is under this
   *  handler's element, as if the element weren't there. For chrome that
   *  takes a drag but lets a tap through. A no-op on other events. */
  passThrough(): void;
}

export interface KeyboardEvent {
  /** "a", "Enter", "ArrowUp". */
  readonly key: string;
  /** Physical key: "KeyA", "Enter", "ArrowUp". */
  readonly code: string;

  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;

  readonly repeat: boolean;

  stopPropagation(): void;
  preventDefault(): void;
}

/**
 * An onScroll handler that returns exactly `false` DECLINES the event: it
 * keeps bubbling to ancestor scroll handlers, and a wheel nobody consumes
 * becomes a board zoom toward the cursor on Windows (WindowsPointer.cpp). Any other
 * return, undefined included, consumes it.
 */
export interface ScrollEvent {
  readonly deltaX: number;
  readonly deltaY: number;
  /** A mouse wheel's notches (Mac: 10 points a line; Windows: 40 a notch),
   *  not a trackpad's continuous deltas. */
  readonly wheel?: boolean;
}

/** Trackpad pinch. */
export interface MagnifyEvent {
  /** Positive zooms in. */
  readonly magnification: number;
  /** Window coordinates. */
  readonly x: number;
  readonly y: number;
}

/** UTF-8 byte offsets. Ranges are sorted and do not overlap. */
export interface TextStyleRange {
  start: number;
  end: number;
  color: { r: number; g: number; b: number };
  fontWeight?: number;
  underline?: { r: number; g: number; b: number; a?: number };
}

export interface ColorStatic {
  fromHex(hex: string): Color;
  fromRGBA(r: number, g: number, b: number, a: number): Color;
  white(): Color;
  black(): Color;
  transparent(): Color;
}

/** The clipboard flavours smart paste classifies (getClipboardFlavors,
 *  #1090) beyond the text, file paths and image the other bindings read.
 *  Each string flavour over 50 MB comes back "" with truncated set. Windows
 *  reads the format names and html; tsv and urls stay empty there. */
export interface ClipboardFlavors {
  /** Raw flavour names (NSPasteboard types; Windows clipboard format names), for diagnostics. */
  types: string[];
  /** public.html; on Windows the "HTML Format" document (StartHTML..EndHTML) */
  html: string;
  /** public.utf8-tab-separated-values-text (Numbers, Excel); Mac only */
  tsv: string;
  /** Web URLs only; file URLs are getClipboardFilePaths'. Mac only for now. */
  urls: string[];
  truncated: boolean;
}

export interface Element {
  addChild(child: Element): this;
  insertChildBefore(child: Element, beforeChild: Element): this;
  removeChild(child: Element): this;
  removeAllChildren(): this;

  setWidth(value: number): this;
  setHeight(value: number): this;
  setWidthPercent(value: number): this;
  setHeightPercent(value: number): this;
  setMinWidth(value: number): this;
  setMinHeight(value: number): this;
  setMaxWidth(value: number): this;
  setMaxHeight(value: number): this;
  setPadding(edge: number, value: number): this;
  setMargin(edge: number, value: number): this;
  setGap(value: number): this;

  setPosition(position: number): this;
  setPositionValue(edge: number, value: number): this;
  setPositionPercent(edge: number, value: number): this;

  setFlexDirection(direction: number): this;
  setJustifyContent(justify: number): this;
  setAlignItems(align: number): this;
  setAlignSelf(align: number): this;
  setFlexWrap(wrap: number): this;
  setFlexGrow(value: number): this;
  setFlexShrink(value: number): this;
  setFlexBasis(value: number): this;

  setOverflow(overflow: number): this;

  setOnClick(handler: () => void): this;

  /** null clears it: native counts the element as taking a press only while
   *  this is set (Element::HasClickHandler, #912). */
  setOnPointerDown(handler: ((event: PointerEvent) => void) | null): this;
  setOnPointerMove(handler: (event: PointerEvent) => void): this;
  /** A move's capture phase, root first, before any bubbling handler can stop
   *  it (#912). null clears it. */
  setOnPointerMoveCapture(handler: ((event: PointerEvent) => void) | null): this;
  setOnPointerDownCapture(handler: ((event: PointerEvent) => void) | null): this;
  setOnPointerUp(handler: (event: PointerEvent) => void): this;
  setOnPointerEnter(handler: (event: PointerEvent) => void): this;
  setOnPointerLeave(handler: (event: PointerEvent) => void): this;
  /** OS focus loss, window deactivation. */
  setOnLostPointerCapture(handler: (event: PointerEvent) => void): this;

  // null clears.
  setOnKeyDown(handler: ((event: KeyboardEvent) => void) | null): this;
  setOnKeyUp(handler: ((event: KeyboardEvent) => void) | null): this;

  setOnMagnify(handler: ((event: MagnifyEvent) => void) | null): this;

  // Returning exactly false declines: it bubbles on.
  setOnScroll(handler: ((event: ScrollEvent) => void | boolean) | null): this;

  setHitSlop(slop: number): this;

  setOnLayout(handler: (event: { x: number; y: number; width: number; height: number }) => void): this;

  setPointerCapture(): void;
  releasePointerCapture(): void;
  hasPointerCapture(): boolean;

  setFocusable(focusable: boolean): this;

  setWindowDraggable(draggable: boolean): this;

  setPointerEvents(mode: "auto" | "none" | "box-none"): this;

  setCursor(style: string): this;

  setTestId(testId: string): this;
  getTestId(): string | undefined;

  setScrollEnabled(enabled: boolean): this;
  setContentSize(width: number, height: number): this;
  setScrollOffset(x: number, y: number): this;
  getScrollOffset(): { x: number; y: number };

  setSharedTransform(translateXId: number, translateYId: number, scaleId: number): this;

  setViewportCull(enabled: boolean, margin?: number): this;
  // For zero-size grouping wrappers inside a viewportCull container.
  setInheritViewportCull(inherit: boolean): this;
  // Text in this subtree ignores the OS text-size factor (#889).
  setOsTextScaleExempt(exempt: boolean): this;
  // The subtree draws from a kept picture while nothing under it changed (#1116).
  setRetainLayer(retain: boolean): this;
  // An inactive control (a disabled Pressable): the contrast audit exempts
  // its text, as WCAG does (#922 H8). Paints nothing.
  setInactive(inactive: boolean): this;
  // Paint and hit-test order among siblings; ties keep document order.
  setZIndex(z: number): this;
  getZIndex(): number;

  setOpacity(opacity: number): this;
  getOpacity(): number;

  // React Offscreen / Suspense: the subtree leaves render and layout
  // (display:none).
  setHidden(hidden: boolean): this;
  isHidden(): boolean;

  // Layout rect through every ancestor transform.
  getScreenRect(): { x: number; y: number; width: number; height: number };

  // Viewport-relative without an ancestor.
  getLocalRect(ancestor?: Element | null): { x: number; y: number; width: number; height: number };

  convertPointFromScreen(screenX: number, screenY: number): { x: number; y: number };

  setTransform(
    translateX: number,
    translateY: number,
    scaleX: number,
    scaleY: number,
    rotation: number,
    skewX: number,
    skewY: number,
    originX: number,
    originY: number
  ): this;

  getTransform(): {
    translateX: number;
    translateY: number;
    scaleX: number;
    scaleY: number;
    rotation: number;
    skewX: number;
    skewY: number;
    originX: number;
    originY: number;
  };

  // For tests. Layout properties: opacity, width, height, flexGrow, flexShrink, flexBasis,
  //   flexDirection, justifyContent, alignItems, paddingTop, paddingBottom,
  //   paddingLeft, paddingRight, gap, rowGap, columnGap
  // Transform properties: translateX, translateY, scaleX, scaleY, rotation, skewX, skewY
  // Visual properties (BoxElement only): backgroundColor, borderColor, borderWidth,
  //   borderRadius, cornerRadius, hasBoxShadow, boxShadow, hasGlow, glow,
  //   hasLinearGradient, linearGradient, hasRadialGradient, radialGradient
  getStyle(property: string): unknown;
}

export interface BoxElement extends Element {
  setBackgroundColor(color: Color): this;
  setBorderColor(color: Color): this;
  setBorderWidth(width: number): this;
  setBorderStyle(style: number): this;
  /** borderWidth in screen px at any zoom, painted just outside the box (#1014). */
  setBorderScreenSpace(on: boolean): this;
  setCornerRadius(radius: number): this;
  setCornerRadii(topLeft: number, topRight: number, bottomRight: number, bottomLeft: number): this;

  getBackgroundColor(): Color;
  getBorderColor(): Color;
  getBorderWidth(): number;
  getCornerRadius(): number;

  setBoxShadow(offsetX: number, offsetY: number, blurRadius: number, spreadRadius: number, color: Color, inset?: boolean): this;
  clearBoxShadow(): this;
  setGlow(radius: number, color: Color): this;
  clearGlow(): this;

  setLinearGradient(angle: number, startColor: Color, endColor: Color): this;
  setRadialGradient(centerX: number, centerY: number, centerColor: Color, edgeColor: Color): this;
  clearGradient(): this;

  setBlurRadius(radius: number): this;
  getBlurRadius(): number;
  setBackdropBlurRadius(radius: number): this;
  getBackdropBlurRadius(): number;
  setBackdropBlurFrozen(frozen: boolean): this;
  /** Premultiplied-coverage texture id; null clears. */
  setMaskTextureId(textureId: string | null): this;
  /** A `gpu.blendTextures` code; non-zero makes the element a compositing
   *  layer. */
  setBlendMode(mode: number): this;
}

export interface TextElement extends Element {
  setText(text: string): this;
  getText(): string;
  setFontFamily(family: string): this;
  getFontFamily(): string;
  setFontSize(size: number): this;
  setFontWeight(weight: number): this;
  setFontStyle(style: number): this;
  setLetterSpacing(spacing: number): this;
  setLineHeight(height: number): this;
  setTextDecoration(decoration: number): this;
  getTextDecoration(): number;
  setTextBoxTrim(trim: boolean): this;
  setTextAlign(align: "left" | "center" | "right"): this;
  setTextColor(color: Color): this;
  setNumberOfLines(lines: number): this;
  getNumberOfLines(): number; // 0 = unlimited
  getTextBoxTrim(): "cap" | "none"; // "none" = full ascent + descent
  setTextOverflow(overflow: string): this;

  setTextShadow(offsetX: number, offsetY: number, blurRadius: number, color: Color): this;
  clearTextShadow(): this;

  getTextColor(): Color;
  getFontSize(): number;
  getFontWeight(): number;

  // bgR/G/B/A are 0..1; any one of them gives the segment a background, a
  // rect per line behind its glyphs. bgEdge: magerie.BackgroundEdge.
  setSegments(segments: Array<{
    text: string; r: number; g: number; b: number; a: number;
    fontWeight?: number; fontSize?: number; fontStyle?: number;
    bgR?: number; bgG?: number; bgB?: number; bgA?: number;
    bgRadius?: number; bgPaddingX?: number; bgPaddingY?: number;
    bgEdge?: number;
  }>): this;

  // Element-local, one rect per line the segment occupies; empty when out of
  // range.
  getSegmentRects(segIdx: number): Array<{ x: number; y: number; width: number; height: number }>;

  setSelectable(selectable: boolean): this;
  isSelectable(): boolean;
  handleSelectClick(x: number, y: number): this;
  handleSelectDragStart(x: number, y: number): this;
  handleSelectDragMove(x: number, y: number): this;
  handleSelectDragEnd(): this;
  getSelectedText(): string;
  selectAll(): this;
  clearSelection(): this;
  handleSelectKeyDown(key: string, modifiers: number): this;
}

export interface PathElement extends Element {
  setPath(d: string): this;

  setStroke(color: Color): this;
  setStrokeWidth(width: number): this;
  /** The stroke width in screen px at any zoom (a world-space hairline). */
  setStrokeScreenSpace(on: boolean): this;
  setStrokeCap(cap: number): this;
  setStrokeJoin(join: number): this;
  setStrokeMiterLimit(limit: number): this;
  setStrokeDash(pattern: number[], offset?: number): this;
  clearStrokeDash(): this;
  getStrokeDashOffset(): number;

  setFill(color: Color): this;
  setFillRule(rule: number): this;

  setHitSlop(slop: number): this;
}

export interface ImageElement extends Element {
  setSource(source: string): this;

  setResizeMode(mode: number): this;

  setTintColor(color: Color): this;

  setCornerRadius(radius: number): this;

  // Red channel as alpha.
  setLuminanceAsAlpha(enabled: number): this;

  // 0 = bilinear, 1 = pixelated (nearest from 4 device px per texel up).
  setImageFilter(filter: number): this;

  // type: 0=perlin, 1=simplex, 2=voronoi, 3=white
  generateNoise(
    width: number,
    height: number,
    type: number,
    scale: number,
    seed: number,
    octaves: number,
    persistence: number
  ): this;

  // type: 0=linear, 1=radial, 2=angular
  generateGradient(
    width: number,
    height: number,
    type: number,
    angle: number,
    centerX: number,
    centerY: number,
    // Flat [pos, r, g, b, a, ...], 5 per stop.
    stops: number[]
  ): this;

  // blendMode: 0=normal, 1=multiply, 2=screen, 3=overlay, 4=add, 5=subtract
  blendWith(other: ImageElement, blendMode: number, opacity: number): this;

  // A TextureRegistry id (pipeline output).
  setTextureId(textureId: string): this;

  // The transparency checker under the texture (#1274), drawn in its draw
  // rect with no texture: cells `cellSize` texture pixels square, light at
  // the top-left. A cellSize of 0 removes it.
  setTransparencyChecker(cellSize: number, light?: Color, dark?: Color): this;
  // Its cell size in texture pixels, 0 with none.
  getTransparencyCheckerCellSize(): number;
}

export interface IconElement extends Element {
  setName(name: string): this;

  // Replaces currentColor.
  setColor(color: Color): this;

  setSize(size: number): this;

  setAccessibilityLabel(label: string): this;

  setShadow(offsetX: number, offsetY: number, color: Color): this;
  clearShadow(): this;
}

export interface GridElement extends Element {
  // In the parent's coordinate space: world units inside the board's world
  // container, logical pixels elsewhere.
  setBaseSpacing(spacing: number): this;

  // 1 = every line is major.
  setMajorEvery(n: number): this;

  setMinorColor(color: Color): this;
  setMajorColor(color: Color): this;

  // Device pixels at any zoom: compensated against the live world scale each
  // frame.
  setStrokeWidthPx(px: number): this;

  // Logical px; below it the grid coarsens 5x and minor lines fade. Default 8.
  setMinScreenSpacing(px: number): this;
}

// A ruler along one edge of a pan-and-zoom view: ticks at 1-2-5 steps and
// their labels, drawn from the view's SharedValues each frame.
/** One action from the shared timeline's key band (docs/design/shared-timeline.md 4). */
export type KeyBandKeyRef = { row: string; index: number }
export type KeyBandAction =
  | { type: "select"; keys: KeyBandKeyRef[]; mode: "set" | "add" | "toggle" }
  | { type: "move"; keys: KeyBandKeyRef[]; by: number; phase: "live" | "commit" }
  | { type: "scale"; keys: KeyBandKeyRef[]; about: number; factor: number; phase: "live" | "commit" }
  /** A right-click on a key: the keys its menu is for (a picked key's: the
   *  selection), at the pointer. */
  | { type: "menu"; keys: KeyBandKeyRef[]; x: number; y: number }

export interface KeyBandRowSpec {
  id: string;
  depth: number;
  kind: "group" | "track" | "blocks";
  folded?: boolean;
}

// The shared timeline's key band: the keys of a column of rows, drawn from
// typed arrays a row; click, Shift-click, box and drag (Alt: scale about the
// playhead) come back through setOnAction.
export interface KeyBandElement extends Element {
  // Parents first; a row that keeps its id keeps its keys.
  setRows(rows: KeyBandRowSpec[]): this;
  // Sorted by frame. eases: 0 linear, 1 smooth, 2 hold. flags: 1 selected, 2 locked, 4 derived. False: unknown row or mismatched lengths.
  setKeys(rowId: string, frames: Float32Array, eases: Uint8Array, flags: Uint8Array): boolean;
  setView(first: number, last: number, playhead: number): this;
  // SharedValue ids overriding setView; -1 keeps the static value.
  setViewIds(firstId: number, lastId: number, playheadId: number): this;
  // padX: frames map inside this inset on both sides.
  setRowLayout(rowHeight: number, scrollY: number, padX?: number): this;
  setColors(key: Color, selected: Color, group: Color, background: Color, playhead: Color, rowLine: Color, box: Color): this;
  setOnAction(fn: ((action: KeyBandAction) => void) | null): this;
  // Element-local x of a frame; y of a visible row's centre, -1 when hidden.
  frameX(frame: number): number;
  rowCenterY(rowId: string): number;
}

export interface RulerElement extends Element {
  // Down the left edge (ticks across y); false: along the top.
  setVertical(vertical: boolean): this;
  // SharedValue ids: screen = world * scale + translate.
  setViewportIds(translateXId: number, translateYId: number, scaleId: number): this;
  // This element's top-left in the view's container, logical px.
  setBoardOffset(x: number, y: number): this;
  // The world position on this axis that reads 0.
  setOrigin(origin: number): this;
  // World units on this axis; from > to clears the band.
  setHighlight(from: number, to: number): this;
  setColors(tick: Color, label: Color, highlight: Color): this;
  // Labels: logical px, and a family ("" for the system font).
  setFont(size: number, family: string): this;
}

// A hairline at each whole unit across its own rect, from a minimum zoom: the
// pixel grid over a Frame. Reads the live world transform each frame.
export interface PixelGridElement extends Element {
  setColor(color: Color): this;
  // On-screen px per unit at and above which it shows. Default 4 (400%).
  setMinScale(scale: number): this;
  // Device pixels at any zoom. Default 1.
  setStrokeWidthPx(px: number): this;
}

// Paints a magerie.terminal session's cells. Keyboard input routes natively
// while focused, never through JS (src/core/terminal/README.md, Security).
export interface TerminalElement extends Element {
  setSessionId(id: string): this;
  setFontSize(size: number): this;
  setOnFocus(handler: (() => void) | null): this;
  setOnBlur(handler: (() => void) | null): this;
  // Points. Null until a text engine is installed.
  getCellSize(): { width: number; height: number } | null;
}

// The Spreadsheet node's grid (#1088): paints a magerie.sheet workbook's
// visible range natively. The selection and scroll are the workbook's view.
export interface SpreadsheetElement extends Element {
  setSheetId(id: string): this;
  setFontSize(size: number): this;
  setBackgroundColor(color: Color): this;
  setTextColor(color: Color): this;
  setGridColor(color: Color): this;
  setHeaderColor(color: Color): this;
  setHeaderTextColor(color: Color): this;
  setAccentColor(color: Color): this;
  setOnFocus(handler: (() => void) | null): this;
  setOnBlur(handler: (() => void) | null): this;
  /** What lies under a point in the element's own space (localPointer), as
   *  the last frame laid it out. Rows and columns 1-based, 0 on a header's
   *  axis; past the last row or column, the last one. */
  hitAt(x: number, y: number): { area: "cell" | "rowHeader" | "columnHeader" | "corner" | "none"; row: number; column: number } | null;
  /** A cell's rect in the element's own space, or null when not on screen. */
  cellRect(row: number, column: number): { x: number; y: number; width: number; height: number } | null;
  /** The row header's width and the column header's height. */
  getHeaderSize(): { width: number; height: number } | null;
  /** The cell text's line metrics as the grid lays a cell's lines out: the
   *  first line's box, the step to each line after it, and the margin above
   *  and below the text. Null before the grid has drawn. */
  getLineMetrics(): { first: number; stride: number; margin: number } | null;
  /** Where the cell's text of that many lines starts, from the cell's top,
   *  by the rule the grid draws with (several lines at the top, one line in
   *  the cell's own alignment). Null when the cell is not laid out. */
  textTop(row: number, column: number, lines: number): number | null;
}

// The 3D editor's viewport (docs/design/3d-mesh.md 7.3): one editable mesh,
// with its camera, picking, box select and gizmos native. Pointer input is
// native: never set pointer props on it.
export interface MeshViewElement extends Element {
  setMeshId(id: string): this;
  setMode(mode: string): this;
  setTool(tool: string): this;
  setXray(on: boolean): this;
  /** The magnet: a snap that holds with no key ("none" lets go). */
  setSnap(snap: import("./magerie-mesh").MeshSnap): this;
  setGrid(on: boolean): this;
  /** Turns to that side as a click on the view cube's disc does: orthographic until the next orbit. "cube" is a click on its centre: the flat (orthographic) view on or off. */
  turnTo(part: import("./magerie-mesh").MeshViewCubePart): boolean;
  /** Frames that view's image plane and the mesh together when the plane first draws (an orbit first lets it go). */
  framePlane(view: import("./magerie-mesh").MeshPlaneView): this;
  /** Moves and ops in Component Mode mirrored across that axis's plane. */
  setSymmetry(symmetry: import("./magerie-mesh").MeshSymmetry): this;
  /** The Skeleton editor: the engine mesh id of the skeleton whose joints draw
   *  over this view's mesh (the glass body) and take the left button; "" off. */
  setSkeleton(meshId: string): this;
  /** The Joint tool: a click on the glass adds a joint, the child of the selected one. */
  setJointTool(on: boolean): this;
  /** The Skeleton editor's Animate view: the controls drawn on the kept
   *  pose (the glass body skinned with it) in place of the joints at rest;
   *  a click on a control or the body picks a joint, the Move and Rotate
   *  gizmos pose it (a live pose while dragging, one pose op on release). */
  setPosing(on: boolean): this;
  /** The Skeleton node id a pose drag sets the live pose of. */
  setSkeletonNode(nodeId: string): this;
  /** The controls shown when the skeleton stores none (a template's). */
  setControlDefaults(controls: import("./magerie-rig").MeshControlSpec[]): this;
  /** Control groups left out of Animate's drawing and picking. */
  setHiddenGroups(groups: import("./magerie-rig").MeshControlGroup[]): this;
  /** The Skeleton overlays (joint dots, bones, control lines): "world" sizes
   *  them with the body (the default), "screen" in fixed px. */
  setOverlaySize(size: "world" | "screen"): this;
  /** The user's size for those overlays: a factor on their line widths,
   *  joint dots and IK handles, held to 0.5 to 3 (1 as designed). */
  setOverlayScale(scale: number): this;
  /** Chrome over the view's top and bottom this many points tall (a title
   *  bar, a dock): F and A frame in the height between (0, the default). */
  setFrameInsets(top: number, bottom: number): this;
  /** Show Joints: the view's own mesh's rig drawn over it, read-only (a
   *  click selects a joint, hovering sends its name). With a joint selected
   *  the Rotate gizmo sits on it and a drag bends the body there: a pose
   *  shown, never kept (no op, no step); escape() returns it to rest. */
  setShowJoints(on: boolean): this;
  /** The joint selection, by id (ids not in the skeleton are dropped). */
  selectJoints(ids: number[]): void;
  selectedJoints(): number[];
  /** Animate: picks an IK square, pole or a hand's gear by name ("" lets go; a joint picked lets it go). */
  pickControl(name: string): void;
  /** Animate: the picked IK, pole or curl control's name, "" for none. */
  pickedControl(): string;
  /** Animate: a control's own values over the kept ones (a slider's roll, curl, ..), the live pose while
   *  it runs; `commit` keeps them as one pose op carrying the template's controls. null puts the kept pose back. */
  poseControl(entry: import("./magerie-rig").MeshControlSet | null, commit: boolean): void;
  /** Animate: the clip shown at `frame` of the played clip; every view of a wearer shows its pose there. A keyed clip
   *  (magerie.mesh.keyedClips): a drag or slider keys it there as one key op in place of posing. With `layer`, one of the
   *  clip's edit layers (any clip): the limbs show in FK and a drag keys the layer there (one layerKey op). Any other clip
   *  only shows. null: the kept pose. */
  editClip(clip: string | null, frame: number, layer?: string | null): void;
  /** A dot at each place over the mesh (x, y, z each), drawn over the surface, never picked; [] clears. */
  setMarks(xyz: number[]): this;
  /** A smaller amber dot at each place (x, y, z each), under setMarks' red ones: Pose Check's faults the body had before a conform; [] clears. */
  setKeptMarks(xyz: number[]): this;
  /** Soft selection (Blender's Proportional Editing, Maya's Soft Select) over Move, Rotate, Scale and Shrink/Fatten in Component Mode. */
  setSoftSelect(soft: import("./magerie-mesh").MeshSoftSelect): this;
  /** The weight brush: on, a left drag on the model (off a joint) paints the selected joint's weights, one paintWeights step a stroke. Radius in points on screen; strength and value 0 to 1. */
  setWeightBrush(brush: import("./magerie-mesh").MeshWeightBrush): this;
  /** The gizmo's axes: Global, Normal (the selection's, Z out of the surface) or Custom (kept by setCustomOrientation). */
  setOrientation(orientation: import("./magerie-mesh").MeshOrientation): this;
  /** Keeps the selection's frame as Custom and turns to it; false with nothing selected. */
  setCustomOrientation(): boolean;
  /** The mesh alone, as a node's preview draws it: no grid, gizmo, view cube or selection. */
  setBare(on: boolean): this;
  /** The UV Editor: the UV layout over its picture (the albedo, else the UV checker), islands picked, moved, scaled and turned. */
  setUVView(on: boolean): this;
  /** The material slots the UV Editor shows, those that draw with its picture; other slots' islands are not drawn, picked, moved or framed. Null: every slot. */
  setUVSlots(slots: number[] | null): this;
  /** Bump to redraw: the mesh changed outside the viewport, or the albedo's pixels changed under the same id. */
  setMeshRevision(revision: number): this;
  setCamera(camera: Partial<import("./magerie-mesh").MeshCamera>): this;
  /** The image planes, drawn behind the mesh in the orthographic views along their axes; never picked. */
  setPlanes(planes: import("./magerie-mesh").MeshViewPlane[]): this;
  /** The material's picture on the surface (a texture id), wherever the mesh has UVs; null: the plain surface. */
  setAlbedo(texture: string | null): this;
  /** Each further material slot's picture by slot (index 0 is setAlbedo's; null for none). */
  setSlotAlbedos(textures: Array<string | null>): this;
  /** The light each material slot gives off (its material's Emissive), its colour in the picture, slot 0's first (null for none); it shows under Lit. A mesh with no UVs takes only a 1x1 one. */
  setSlotGlows(textures: Array<string | null>): this;
  /** The canvas the albedo is painted on (a magerie.canvas id): its live output shows while a stroke is ahead of the settled albedo, until the next setMeshRevision. Null: none. */
  setLiveCanvas(canvasId: string | null): this;
  /** Play one of the mesh's clips in the view: a pose shown, never kept (the mesh is untouched, no step). `time` scrubs there; `range` loops (or holds at) its end; null, or a clip the mesh lacks, stops and goes back to rest. Each change and every frame while playing sends a "playback" action. */
  setPlayback(playback: { clip: string; playing?: boolean; speed?: number; loop?: boolean; range?: [number, number] | null; time?: number } | null): this;
  /** A frame forward (1) or back (-1) of the playing clip, and pause. */
  stepPlayback(frames: number): this;
  /** How the surface is lit: the editor's light, the colour as stored, or its luma in grey. */
  setShading(shading: import("./magerie-mesh").MeshShading): this;
  /** The albedo sampled nearest: a texel a square. */
  setPixels(on: boolean): this;
  /** A chosen light in place of the editor's under Lit; null: the editor's. Throws on one that is not a MeshLight. */
  setLight(light: import("./magerie-mesh").MeshLight | null): this;
  /** Paint on the model: a left press with no Alt or Space passes to the parent's stroke handler; nothing hovers; navigation stays. */
  setPaintMode(on: boolean): this;
  /** A window point in the view's own points. */
  localPoint(x: number, y: number): { x: number; y: number } | null;
  /** The surface under a view-local point on the body the eye sees (posed by a clip or a bend, else at rest): face, its part (the face's material), the picture's place, and screen points per UV unit there. Null over nothing; on a mesh with no UVs, `mapped` is false. */
  surfaceAt(x: number, y: number): import("./magerie-mesh").MeshSurfaceHit | null;
  /** The faces a stroke drawn over the view is on (window points, x and y in turn): inside it for a `loop`, along it for a line, under it for one point. Only what the view shows; in the UV Editor by the faces' places in the layout. Null with no mesh. */
  strokeFaces(points: number[], loop: boolean): import("./magerie-mesh").MeshStrokeFaces | null;
  /** The camera as a projection needs it: a world point p lands at view-local
   *  x = (dot(p - eye, right) / (s * tanHalfY * width / height) + 1) * width / 2,
   *  y = (1 - dot(p - eye, up) / (s * tanHalfY)) * height / 2, where s is
   *  `distance` orthographic and dot(p - eye, forward) otherwise. */
  paintCamera(): import("./magerie-mesh").MeshPaintCamera | null;
  /** 0 with the body at rest; else a number that changes whenever its pose does (a clip frame, a Show Joints bend). */
  paintPose(): number;
  /** A snapshot of the body the eye sees now, for magerie.mesh.bakeData; null with no mesh.
   *  @owns magerie.mesh.releaseSnapshot */
  paintSnapshot(): OwnedId | null;
  getCamera(): import("./magerie-mesh").MeshCamera | null;
  setOnAction(handler: ((action: import("./magerie-mesh").MeshViewAction) => void) | null): this;
  /** A camera drag or a fly is running (the editor's letter keys pass). */
  isNavigating(): boolean;
  /** Escape's chain: "cancelled" a drag, else "cleared" the selection, else "none". */
  escape(): "cancelled" | "cleared" | "none";
  /** Frames the selection (F), or everything (A, or nothing selected). */
  frame(all: boolean): void;
  /** A modeling op on the mode's selection: extrude, inset, bevel and loopCut
   *  start live (the pointer sizes them, a click or Enter applies, Escape or a
   *  right click drops); the others apply at once. False when it does not apply.
   *  `at`: merge's "centre" or "distance", Symmetrize's side kept, "+" or "-";
   *  duplicate's "part": the copy in new parts named after theirs (Cmd+D).
   *  `params`: more members for the op's record (Tris to Quads' faceAngle
   *  and shapeAngle); a record the mesh refuses is sent as a "notice" action.
   *  A replay (the Action Bar): extrude, inset, bevel, shrinkFatten and
   *  loopCut given params { amount } (metres; loopCut the factor along the
   *  first selected edge) apply at once instead of starting live. */
  runOp(name: import("./magerie-mesh").MeshModelingOpName, at?: "centre" | "distance" | "+" | "-" | "part", params?: Record<string, unknown>): boolean;
  /** Which modeling ops apply to the selection now (the menu's rows). */
  availableOps(): Record<import("./magerie-mesh").MeshModelingOpName, boolean> | null;
  /** The Select menu: all, none, invert, grow, shrink, linked, and in Edge
   *  selection the loop or ring of the selected edges. False when it does not
   *  apply (Object Mode takes all, none and invert). */
  selectBy(by: import("./magerie-mesh").MeshSelectBy): boolean;
  /** After an undo or a redo: a `selection` action with the count, and a redraw. */
  noteSelection(): this;
  /** The Parts panel: the part under its pointer lit faintly in every mode (-1: none). */
  setHoverPart(part: number): this;
  /** Scene mode (3d-scene-node.md 8.1): a magerie.scene id ("" none) drawn in place of a mesh, looked at and picked, never edited. */
  setSceneId(id: string): this;
  /** The scene's selected objects by id (the Hierarchy's): drawn as boxes; sends no action back. */
  setSceneSelection(objects: number[]): this;
  /** The parts' faces selected ("set", the default, "add" or "remove"); Face Mode only, false else. Hidden and locked parts' faces never are. */
  selectParts(parts: number[], how?: "set" | "add" | "remove"): boolean;
  /** A gizmo drag on an axis or a live extrude, inset, bevel, Shrink/Fatten or Slide Vertex is running:
   *  digits, a point, minus and Backspace drive it (the editor lets them through). */
  takesNumber(): boolean;
  viewState(): import("./magerie-mesh").MeshViewState | null;
}

export interface TextInputElement extends Element {
  setText(text: string): this;
  /** setText without the change notification: for controlled value props,
   *  so a programmatic write does not come back as onChangeText. */
  setTextSilent(text: string): this;
  getText(): string;
  setPlaceholder(placeholder: string): this;

  // Cursor and selection are UTF-16 indices (`value.length` is the end),
  // converted to UTF-8 bytes at the binding; an index inside a character
  // rounds down to its start.
  setCursorPosition(position: number): this;
  getCursorPosition(): number;

  setSelection(start: number, end: number): this;
  getSelection(): { start: number; end: number };
  getSelectedText(): string;

  setFontFamily(family: string): this;
  getFontFamily(): string;
  setFontSize(size: number): this;
  setFontWeight(weight: number): this;
  /** 0 = normal, 1 = italic. */
  setFontStyle(style: number): this;
  setLetterSpacing(spacing: number): this;
  /** 0 = from font metrics. */
  setLineHeight(height: number): this;

  setTextColor(color: Color): this;
  setPlaceholderColor(color: Color): this;
  setCursorColor(color: Color): this;
  setSelectionColor(color: Color): this;
  setInputBackgroundColor(color: Color): this;
  setFocusedBorderColor(color: Color): this;

  setInputBorderRadius(radius: number): this;
  setInputPadding(horizontal: number, vertical: number): this;
  /** Single-line only (multiline is always left-aligned). Text wider than
   *  the box falls back to the scrolled left position. */
  setTextAlign(align: "left" | "center" | "right"): this;

  setFocused(focused: boolean): this;
  isFocused(): boolean;

  setOnFocus(handler: (() => void) | null): this;

  setOnBlur(handler: () => void): this;

  setCursorVisible(visible: boolean): this;

  handleKeyDown(key: string, code: string, modifiers: number): this;

  // Double-click selects a word, triple-click all.
  handleClick(x: number, y: number): this;

  handleDragStart(x: number, y: number): this;
  handleDragMove(x: number, y: number): this;
  handleDragEnd(): this;

  setSecureTextEntry(secure: boolean): this;
  isSecureTextEntry(): boolean;

  setMultiline(multiline: boolean): this;
  /** Multiline where Enter means "done": only Option+Enter (Alt+Enter on
   *  Windows) breaks the line; a plain Enter inserts nothing. */
  setNewlineOnAltEnter(on: boolean): this;
  isMultiline(): boolean;

  // Multiline only.
  setShowLineNumbers(show: boolean): this;

  setStyleRanges(ranges: TextStyleRange[]): this;

  // Replaces the selection; clears IME marked text first.
  insertTextAtCursor(text: string): this;

  // IME composition, driven by NSTextInputClient on macOS. selStart/selEnd
  // are byte offsets in `text`, default its end. "" = unmarkText().
  setMarkedText(text: string, selStart?: number, selEnd?: number): this;
  unmarkText(): this;
  hasMarkedText(): boolean;
  getMarkedText(): string;

  // JS owns editing; native only draws.
  setRendererMode(mode: boolean): this;

  // Byte offset at (x, y), no side effects.
  hitTestPosition(x: number, y: number): number;

  getCursorScreenRect(): { x: number; y: number; height: number };

  // Layout pixels.
  getGutterWidth(): number;

  setOnChange(handler: (text: string) => void): this;
}

export interface EdgeEnum {
  Left: number;
  Top: number;
  Right: number;
  Bottom: number;
  Horizontal: number;
  Vertical: number;
  All: number;
}

export interface FlexDirectionEnum {
  Row: number;
  RowReverse: number;
  Column: number;
  ColumnReverse: number;
}

export interface JustifyEnum {
  FlexStart: number;
  Center: number;
  FlexEnd: number;
  SpaceBetween: number;
  SpaceAround: number;
  SpaceEvenly: number;
}

export interface AlignEnum {
  Auto: number;
  FlexStart: number;
  Center: number;
  FlexEnd: number;
  Stretch: number;
  Baseline: number;
}

export interface FlexWrapEnum {
  NoWrap: number;
  Wrap: number;
  WrapReverse: number;
}

export interface PositionEnum {
  Relative: number;
  Absolute: number;
  Fixed: number;  // Ignores parent transforms and scroll
}

export interface OverflowEnum {
  Visible: number;
  Hidden: number;
  // No Scroll: use scrollEnabled + overflow "hidden".
}

export interface FontWeightEnum {
  Thin: number;
  ExtraLight: number;
  Light: number;
  Regular: number;
  Medium: number;
  SemiBold: number;
  Bold: number;
  ExtraBold: number;
  Black: number;
}

// A Text segment background's vertical edges. Extent: the line-height slot.
// CapAlphabetic: cap line to baseline (CSS text-box-edge).
export interface BackgroundEdgeEnum {
  Extent: number;
  CapAlphabetic: number;
}

export interface StrokeCapEnum {
  Butt: number;
  Round: number;
  Square: number;
}

export interface StrokeJoinEnum {
  Miter: number;
  Round: number;
  Bevel: number;
}

export interface FillRuleEnum {
  NonZero: number;
  EvenOdd: number;
}

export interface ImageResizeModeEnum {
  Cover: number;
  Contain: number;
  Stretch: number;
  Center: number;
}

export interface AnimatablePropertyEnum {
  Opacity: number;
  TranslateX: number;
  TranslateY: number;
  ScaleX: number;
  ScaleY: number;
  Rotation: number;
  SkewX: number;
  SkewY: number;
  BackgroundColorR: number;
  BackgroundColorG: number;
  BackgroundColorB: number;
  BackgroundColorA: number;
  BorderColorR: number;
  BorderColorG: number;
  BorderColorB: number;
  BorderColorA: number;
  CornerRadius: number;
  BorderWidth: number;
  BlurRadius: number;
  BackdropBlurRadius: number;
  Width: number;
  Height: number;
}

export interface SpringConfig {
  stiffness?: number;
  damping?: number;
  mass?: number;
}

export interface TimingConfig {
  duration?: number;
  delay?: number;
  easing?: string | number;
}

export interface AnimationConfig {
  type?: "spring" | "timing";
  stiffness?: number;
  damping?: number;
  mass?: number;
  duration?: number;
  delay?: number;
  easing?: string | number;
}

// Below the element/UI layer each domain has a magerie-<domain>.d.ts
// sibling that adds its `magerie.<domain>` member to MagerieGlobal by module
// augmentation (`declare module "./magerie"`). Their public types are
// re-exported here: import from "./magerie", never a sibling. A new native
// binding goes in the matching sibling (scripts/check-binding-decls.mjs fails
// on an undeclared binding or a local `declare const magerie`).

//   magerie-canvas      CanvasHandle + brush/layer/stroke option types
//   magerie-graph       GraphHandle + node/connection topology types
//   magerie-actionlog   ActionLogHandle + undo/redo record types
//   magerie-session     SessionHandle + autosave/backup/crash types
//   magerie-pipeline    PipelineHandle + execution scheduler types
//   magerie-services    ProgressEntry, InferenceBinding (+ http / ws / inference, members only)
//   magerie-gpu, -lasso members only (magerie.gpu.*, magerie.lasso.*)
//   magerie-platform    CommandLineOutcome, DocumentOwnerClaim/DocumentOwnerHolder, WorkingCopy* (+ fs/dialog/window/shell/settings/... members)
//   magerie-testing     members only (injection + diagnostics)
//   magerie-video       members only (magerie.video.*)
//   magerie-terminal    members only (magerie.terminal.*)
//   magerie-crypto      members only (magerie.crypto.*)
//   magerie-mcp         ClaudeRegisterOutcome, TransportRequest/TransportResponse (+ magerie.mcp.* members)
//   magerie-imaging     members only (magerie.imaging.*)
//   magerie-blobstore   BlobStoreHandle/BlobStoreAPI/AssetMetaNative (+ magerie.blobstore)
//   magerie-stroke      MagerieStrokeNS, the brush / dab / QuickShape shapes (+ magerie.stroke; members in magerie-stroke-<piece>.d.ts)
//   magerie-handles     OwnedTexture, BorrowedTexture, OwnedId, Subscription: who releases what a binding hands back
//   magerie-record      NativeTakeStartOptions/NativeTakeResult/NativeTakeStatus (+ magerie.record, Record Mode's take recorder)
//   magerie-mesh        MeshOp/MeshInfo/MeshCamera/... (+ magerie.mesh, the Mesh node's meshes; magerie-body its Creature parts' dials, types only)
//   magerie-scene       SceneViewStats/SceneViewRenderOptions/SceneInfo/... (+ magerie.sceneView, sources at many placements; magerie.scene, Scene nodes' scenes)
//   magerie-effect      EffectOp/EffectOpResult/EffectParticles/... (+ magerie.effect, Effect nodes' effects)
//   magerie-script      ScriptRunOptions/ScriptRunOutcome/ScriptHostAnswer (+ magerie.script, a build script's own JS context)
//   magerie-rig         MeshControlSpec/MeshJointPose/MeshJointInfo/MeshSkeletonMap/... (rig controls, the kept pose, the skeleton family; types only)
//   magerie-skin        SkinMesh/SkinSkeleton/SkinWeights/SkinBindReport/... (+ magerie.skin, automatic skin weights)
//   magerie-voice       members only (magerie.voice, Voice Notes' speech engine)

export type { OwnedTexture, BorrowedTexture, OwnedId, Subscription } from "./magerie-handles"
import type { OwnedId } from "./magerie-handles"
export type { NativeTakeStartOptions, NativeTakeCounts, NativeTakeResult, NativeTakeStatus, NativeBoardHashes, NativeTakeRecordings, NativeTakeRecording, NativeTakePathSpan, NativeExportSettings, NativeExportEvent, NativeExportStatus, NativeFrameClockScript, NativeFrameClockResult } from "./magerie-record"
export type { BlobStoreHandle, BlobStoreAPI, AssetMetaNative } from "./magerie-blobstore"
export type { MeshShape, MeshPrimitiveSettings, MeshOrigin, MeshOp, MeshWeights, MeshOpOutcome, MeshInfo, MeshPartInfo, MeshPartFrame, MeshCheckBodyProfile, MeshCheckBodyRule, MeshCheckBodyRow, MeshCheckBodyReport, MeshElements, MeshArrays, MeshPose, MeshCamera, MeshRenderOptions, MeshViewAction, MeshViewState, MeshModelingOpName, MeshSelectKind, MeshSelectBy, MeshSnap, MeshViewCubePart, MeshPlaneView, MeshViewPlane, MeshSymmetry, MeshCheck, MeshSoftSelect, MeshWeightBrush, MeshSoftFalloff, MeshOrientation, MeshShading, MeshLight, MeshSlotInfo, MeshSocketInfo } from "./magerie-mesh"
export type { MeshModifyOp, MeshModified, MeshMergePiece, MeshMerged } from "./magerie-modify"
export type { SceneViewStats, SceneViewRenderOptions, SceneGlbProbe, SceneImportFacts, SceneImportResult, SceneImportProgress, SceneBox, SceneInfo, SceneObjectRow, SceneRig, SceneSourceRow, SceneWiredRow, SceneLook, SceneClipBlock, SceneKey, SceneKeyEase, SceneEffect, SceneEffectKind, SceneLightObject, SceneLightKind, SceneLightPreset, SceneOp, SceneOpResult, ScenePick, SceneRenderOptions, SceneRenderEffect } from "./magerie-scene"
export type { EffectRange, EffectColour, EffectRamp, EffectField, EmitterField, EffectMotion, EffectPart, EffectTexture, EffectOp, EffectOpResult, EffectParticles, EffectInfo, EffectSheet } from "./magerie-effect"
export type { ClaudeRegisterOutcome, TransportRequest, TransportResponse } from "./magerie-mcp"
export type { ScriptHostAnswer, ScriptRunOptions, ScriptRunOutcome } from "./magerie-script"
export type { MeshControlSpec, MeshFkControlSpec, MeshIkControlSpec, MeshCurlControlSpec, MeshControlValue, MeshControlSet, MeshControlShape, MeshControlGroup, MeshControlKind, MeshControlInfo, MeshJointPose, MeshKeyEase, MeshKeyedClip, MeshJointInfo, MeshJointMotion, MeshTemplateJoint, MeshTemplateOrient, MeshMapEntry, MeshSkeletonMap, MeshMapProposal, MeshConformReport, MeshStockPose, MeshPoseCheck, MeshPosePreview, MeshPoseOptions, MeshPoseFaults, MeshBindReport } from "./magerie-rig"
export type { MeshRetargetProfile, MeshRetargetReport, MeshRetargetChain } from "./magerie-mesh"
export type { MeshClipEditInfo, MeshClipEditOverrides, MeshLayerKeyEntry } from "./magerie-mesh"
export type { MeshTorsoSettings, MeshTorsoSection, MeshTorsoStation, MeshTorsoPair, MeshTorsoShape, MeshTorsoProfile, MeshArmSettings, MeshLegSettings, MeshHandSettings, MeshFootSettings, MeshHeadSettings, MeshWeaponSettings, MeshHandGrip, MeshHeadLoop, MeshBodySocket, MeshBodyFacts } from "./magerie-body"
export type { SkinMesh, SkinSkeleton, SkinWeights, SkinBindOptions, SkinShellNote, SkinBindReport, SkinMirrorResult, SkinTransferResult, SkinResolutionPick, SkinMirrorOptions } from "./magerie-skin"
export type {
    BrushBlendMode, BrushPreviewBackdrop, BrushRenderingMode, RotationMode, CurvePoint, DynamicsMapping, BrushDynamics, DeviceClass, BrushSettings, Dab, WetDabTerms, DabCallback,
    Vec2, StrokePoint, RecognizedLine, RecognizedCircle, RecognizedEllipse, RecognizedRect, RecognizedQuad, RecognizedArc, RecognizedTriangle, RecognizedPolygon, RecognizedPolyline, RecognizedShape,
} from "./magerie-stroke"
export type { CommandLineOutcome, DocumentOwnerClaim, DocumentOwnerHolder, WorkingCopyIdentity, WorkingCopyOpenResult, WorkingCopyCopyBack, WorkingCopyClose } from "./magerie-platform"

export type {
    CanvasBrushRenderingMode, CanvasGrainMode, CanvasBlendMode,
    CanvasBurntEdgesBlendMode, CanvasLayerProps, CanvasStrokeOpts,
    CanvasStrokeResult, CanvasHandle,
} from "./magerie-canvas"

export type {
    GraphPortType, GraphPortDef, GraphNodeTypeSchema, GraphNodeData,
    GraphConnectionData, GraphConnectResult, GraphCanConnectResult,
    GraphChangeEvent, GraphHandle,
} from "./magerie-graph"

export type {
    NativeActionRecord, NativeActionLogState, NativeAppendOptions,
    NativeActionLogEvent, NativeEvictReason, ActionLogHandle,
} from "./magerie-actionlog"

export type {
    NativeSessionDocument, NativeSessionState, NativeCrashCheckResult,
    NativeSessionManagerOptions, NativeBackupTrigger, NativeBackupFailureReason,
    NativeSessionEventKind, NativeSessionEvent, NativeDocumentUpdate,
    SessionHandle,
} from "./magerie-session"

export type {
    NativePipelineConfig, NativeNodeDirtyState, NativeNodePortOutput,
    NativeExecuteRequest, NativeExecutorResult, NativePipelineEventKind,
    NativePipelineEvent, NativeCacheStats, PipelineHandle, NativeRegionBinding,
    NativeRegionProbe,
} from "./magerie-pipeline"

export type { ProgressEntry, InferenceBinding } from "./magerie-services"

export interface MagerieGlobal {
  Color: ColorStatic;

  platform: "macos" | "windows" | "unknown";

  /** "steam" (MAGERIE_STEAM_BUILD) ships without Sparkle/Velopack: Steam owns
   * updates, so update UI stays hidden. */
  buildFlavor: "direct" | "steam";

  /** MAGERIE_DEV_BUILD: on for run/test scripts, off for release lanes. */
  isDevBuild: boolean;

  /** The OS's own version numbers: "15.5" on macOS, "10.0.26100" on Windows
   * (Windows 11 is build 22000 and up). Empty when unreadable. */
  osVersion: string;

  /** CMake PROJECT_VERSION, or "dev". */
  version: string;

  /** The content hash of the native sources this binary was built from
   * (scripts/source-stamp.mjs, #922 M18). */
  sourceStamp: string;

  /** Changes when the window moves to a monitor with another scale: read it
   * on demand, don't cache it. */
  getDevicePixelRatio(): number;

  createBoxElement(): BoxElement;
  createTextElement(): TextElement;
  createTextInputElement(): TextInputElement;
  createPathElement(): PathElement;
  createImageElement(): ImageElement;
  createIconElement(): IconElement;
  createGridElement(): GridElement;
  createRulerElement(): RulerElement;
  createKeyBandElement(): KeyBandElement;
  createPixelGridElement(): PixelGridElement;
  createTerminalElement(): TerminalElement;
  createSpreadsheetElement(): SpreadsheetElement;
  createMeshViewElement(): MeshViewElement;

  // After a style change that affects layout.
  markLayoutDirty(): void;
  // After a paint-only change (color, opacity, transform, texture): a frame,
  // no layout pass.
  markRenderDirty(): void;

  getTitlebarHeight(): number;

  /**
   * @internal Use createApp({ nativeTitlebar: true }) instead.
   * Direct usage causes content to render behind the titlebar.
   */
  setNativeTitlebar(useNative: boolean): void;

  /**
   * While true the OS menu bar stops consuming Cmd+key chords, so the shortcut
   * recorder captures them (Cmd+N records instead of opening "New").
   */
  setShortcutCaptureMode(capturing: boolean): void;
  /**
   * True while the board pans or zooms (clear it debounced). App::Update then
   * skips its per-frame hover catch-up walk, which is O(viewport) over large
   * image nodes; clearing runs one settle walk. Live mouseMoved hover is
   * unaffected.
   */
  setViewportInteracting(interacting: boolean): void;

  /**
   * Lets the OS menu run and validate JS commands by type (the macOS Edit menu
   * drives graph.undo/copy/...). `arg` is app.openRecent's path, "" otherwise.
   * The handler returns whether it routed the type. null clears.
   */
  setMenuCommandHandler(handler: ((commandType: string, arg?: string) => boolean) | null): void;
  setMenuCommandValidator(validator: (commandType: string) => boolean): void;
  /** The chord the native menu shows on the item that sends `commandType`
   *  (macOS; a no-op without a native menu). null shows none. It only labels
   *  the item: the chord still goes to the keybindings. */
  setMenuCommandShortcut(commandType: string, shortcut: { key: string; command: boolean; shift: boolean; option: boolean; control: boolean } | null): void;
  /** Hide or show the native menu's item that sends `commandType` (macOS; a
   *  no-op without a native menu): a pair that toggles one state shows only
   *  the item that applies. */
  setMenuCommandHidden(commandType: string, hidden: boolean): void;

  /** Most recent first; rebuilds the native Open Recent menu. Call on every
   *  change. */
  setRecentDocuments(paths: string[]): void;

  /** macOS fullscreen. null unregisters. */
  onFullScreenChange(callback: ((isFullScreen: boolean) => void) | null): void;

  /** The window is the key (active) one: an animation pauses when not. */
  isWindowFocused(): boolean;
  /** One listener (null unregisters); js/src/utils windowFocus fans it out. */
  onWindowFocusChange(callback: ((focused: boolean) => void) | null): void;

  /**
   * The pen flipped (#899): `eraser` is true when its eraser end is now the
   * one in use. Once per flip, before the pen event that flipped is
   * dispatched; a mouse never fires it. One slot (usePenEraserEnd's). null
   * unregisters.
   */
  onPenEndChange(callback: ((eraser: boolean) => void) | null): void;

  /**
   * One slot: the key held to talk, by its KeyboardEvent.code. Pressed with no
   * modifier it is offered here first, whatever has the keyboard, a Terminal
   * and a text field too. `handler` answers whether it takes it:
   * - "down": the key went down. true: nobody else hears it, nor its repeats.
   * - "up": it was let go after `heldMs` (-1: not known). false: a tap, so the
   *   press goes its usual way now.
   * - "other": another key went down meanwhile. false: a tap, sent before it.
   * - "key": during a hold, `key` was pressed with no modifier. true: it goes nowhere else.
   * - "escape": Esc went down. true: it goes nowhere else.
   * - "lost": the window lost the keyboard; the key is up, whatever is answered.
   * null, or no handler, clears it.
   */
  setHoldKey(code: string | null, handler?: (phase: "down" | "up" | "other" | "key" | "escape" | "lost", heldMs: number, key: string) => boolean): void;

  /** While true, Esc is offered to the hold key's handler with no key held (a hold made with the mouse). */
  setHoldTakesEscape(on: boolean): void;

  /**
   * One slot. Fires on every modifier-mask change, including modifier-only
   * presses that never become key events. Non-consuming, unlike
   * `setGlobalKeyHandler` (the keybindings system's). null unregisters.
   */
  setGlobalModifierObserver(
    callback: ((state: { altKey: boolean; ctrlKey: boolean; shiftKey: boolean; metaKey: boolean }) => void) | null
  ): void;

  /** Test-only. Fires the modifier observer only when the mask changes (as
   *  `OnModifierChanged` dedups). */
  injectModifierState(modifiers: number): boolean;

  /** null unregisters. */
  registerFileDrop(
    callback: ((files: string[], x: number, y: number) => void) | null
  ): void;

  /**
   * Native calls the runner around each input dispatch step
   * (src/core/input/InputDispatch.h); it runs `run` inside one React batch and
   * returns how many commits it made, effects' renders included.
   * `defersEffects`: a continuous kind that leaves passive effects to the next
   * render. `nested`: an injected step inside another dispatch (an agent's
   * ui_* event inside its request), which must commit before it returns.
   * `kind` is the enum's value; 13 is AgentRequest (reconciler/renderer.ts
   * tells an agent's steps from a person's by it). `agent`: an event an
   * agent request posted to the OS queue, the agent's though it runs after.
   * Returns whether batching is on (`MAGERIE_INPUT_BATCH=0` turns it off).
   * Only the reconciler registers it.
   */
  setInputDispatchRunner(runner: ((kind: number, run: () => void, defersEffects: boolean, nested: boolean, agent: boolean) => number) | null): boolean;

  // After a layout change, so new elements pick up hover.
  refreshHoverState(): void;

  // 1.0 = the default system size.
  getFontScale(): number;

  // Text rasterizes at backingScale * this. Call when a zoom stops. Clamped
  // to [1, 8].
  setTextRasterScale(scale: number): void;

  // After the clamp. Raster quality only: layout never reads it.
  getTextRasterScale(): number;

  // TTF/OTF, then usable as fontFamily.
  registerFont(filePath: string): boolean;

  // Wins over hover resolution, for gesture cursors. "" clears.
  setCursorOverride(style: string): void;

  // Test-only. "" when nothing on the hover path sets one, and until the next
  // Update tick after an override is set or cleared.
  getCurrentCursorStyle(): string;

  // A hardware cursor, for zero latency. width*height*4 bytes, RGBA, not
  // premultiplied. pixelScale: the bitmap's pixels a point (default 1); the
  // Mac sizes the cursor by it, Windows shows the pixels 1:1.
  setCustomCursor(pixelData: ArrayBuffer, width: number, height: number, hotspotX: number, hotspotY: number, pixelScale?: number): void;

  clearCustomCursor(): void;

  findElementByTestId(testId: string): Element | undefined;

  // Points. fontWeight / fontStyle are the numeric enums (resolveFontWeight /
  // resolveFontStyle). leading is the extra per-line advance (0 on Windows,
  // whose UNIFORM spacing drops lineGap): the line stride is
  // ascent + descent + leading. osTextScale: false measures at the authored
  // size, as a Text under an osTextScaleExempt View lays out (board text, #889).
  getFontMetrics(style: {
    fontFamily?: string;
    fontSize?: number;
    fontWeight?: number;
    fontStyle?: number;
    osTextScale?: boolean;
  }): { ascent: number; descent: number; capHeight: number; xHeight: number; leading: number };

  // With the Measure the text elements use: one unwrapped line, or wrapped
  // at maxWidth (> 0) as a Text that wide lays out. Null pre-init.
  measureText(text: string, style?: {
    fontFamily?: string;
    fontSize?: number;
    fontWeight?: number;
    fontStyle?: number;
    osTextScale?: boolean;
    maxWidth?: number;
  }): { width: number; height: number } | null;

  // Sorted, de-duped. Cached after the first call (enumeration is slow). []
  // pre-init.
  getAvailableSystemFonts(): string[];

  // Bitmasks.
  Modifier: {
    None: number;
    Shift: number;
    Ctrl: number;
    Alt: number;
    Meta: number;
  };

  MouseButton: {
    None: number;
    Left: number;
    Right: number;
    Middle: number;
  };

  Edge: EdgeEnum;
  FlexDirection: FlexDirectionEnum;
  Justify: JustifyEnum;
  Align: AlignEnum;
  FlexWrap: FlexWrapEnum;
  Position: PositionEnum;
  Overflow: OverflowEnum;
  FontWeight: FontWeightEnum;
  BackgroundEdge: BackgroundEdgeEnum;
  StrokeCap: StrokeCapEnum;
  StrokeJoin: StrokeJoinEnum;
  FillRule: FillRuleEnum;
  ImageResizeMode: ImageResizeModeEnum;

  AnimatableProperty: AnimatablePropertyEnum;

  // Returns an animation id.
  animate(
    element: Element,
    property: string | number,
    toValue: number,
    config?: AnimationConfig
  ): number;

  animateSpring(
    element: Element,
    property: string | number,
    toValue: number,
    config?: SpringConfig
  ): number;

  animateTiming(
    element: Element,
    property: string | number,
    toValue: number,
    config?: TimingConfig
  ): number;

  cancelAnimation(animationId: number): void;

  cancelAllAnimations(element: Element): void;

  isAnimating(element: Element, property?: string | number): boolean;

  createSharedValue(initialValue: number): number;

  destroySharedValue(id: number): void;

  getSharedValue(id: number): number;

  // Cancels any animation.
  setSharedValue(id: number, value: number): void;

  animateSharedValueSpring(id: number, toValue: number, config?: SpringConfig): void;

  animateSharedValueTiming(id: number, toValue: number, config?: TimingConfig): void;

  cancelSharedValueAnimation(id: number): void;

  isSharedValueAnimating(id: number): boolean;

  copyToClipboard(text: string): boolean;
  /** Test-only, stripped in production: the text clipboard is a
   *  process-local buffer, not the system pasteboard. The suite pins it
   *  (#590): a bypass shows only as a cross-shard flake. */
  clipboardIsProcessLocal?(): boolean;
  getClipboardText(): string;
  getClipboardChangeCount(): number;
  hasClipboardImage(): boolean;
  /** Raw GIF / APNG / WebP bytes preferred, so animation survives; else a
   *  flattened PNG. The extension is advisory: sniff magic bytes. */
  getClipboardImagePath(destPath: string): string;
  /** The URL a browser noted with a copied image, "" if none (always "" on
   *  Windows for now). Chromium flattens animated GIFs, so this re-fetches
   *  the original. */
  getClipboardImageSourceURL(): string;
  copyImageToClipboard(srcPath: string): boolean;
  /** PNG bytes onto the clipboard as an image, nothing written to disk (the
   *  Mac: PNG and TIFF; Windows: CF_DIBV5 and "PNG"). False on failure. */
  copyImagePNGToClipboard(png: ArrayBuffer | Uint8Array): boolean;
  getClipboardFilePaths(): string[];
  getClipboardFlavors(): ClipboardFlavors;
  /** Replaces the clipboard with text plus HTML and tab-separated flavours,
   *  as one change, so other apps paste a table (the Spreadsheet's copy).
   *  On Windows: CF_UNICODETEXT (the TSV) and "HTML Format". */
  copyToClipboardFlavors(contents: { text: string; html?: string; tsv?: string }): boolean;

  getSelectedTextByTestId(testId: string): string;

  // The `magerie.<domain>` members come from the siblings (see above).
}

declare global {
  const magerie: MagerieGlobal;

  /** --dev or --watch builds. */
  const __DEV__: boolean;
  /** Only in the --test bundle: guards writes that must never reach a live
   *  backend from a test run. */
  const __TEST_BUNDLE__: boolean;
  /** The native source stamp of the tree the bundle was built from
   *  (scripts/source-stamp.mjs); magerie.sourceStamp is the binary's. */
  const __SOURCE_STAMP__: string;
  /** This build of the app bundle (js/build.js); "" in other bundles. The
   *  bundle file's first line carries it too, so `magerie ui version` can
   *  compare the running bundle with the ones on disk. */
  const __BUNDLE_ID__: string;

  const console: {
    log(...args: unknown[]): void;
    error(...args: unknown[]): void;
    warn(...args: unknown[]): void;
  };
}

export type {
  Color as MagerieColor,
  Element as MagerieElement,
  BoxElement as MagerieBoxElement,
  TextElement as MagerieTextElement,
  TextInputElement as MagerieTextInputElement,
  PathElement as MageriePathElement,
  ImageElement as MagerieImageElement,
};
