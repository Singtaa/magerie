# vector/ - Vector Authoring Domain

**Tier:** execution, a domain engine with no UI (`ENGINES` in `scripts/check-module-dag.mjs`, docs/architecture.md). Its UI lives in node-graph.

Editable cubic-bezier paths authored with the **Path tool** (#350). This is the lazy-loadable "vector" domain: it owns the *algorithms*; the document *data shapes* (`VectorPath`, `VectorAnchor`, `VectorPathStyle`) live in `graph-model` so the document model stays free of UI-style coupling.

## Why a separate module

Magerie already renders and hit-tests arbitrary cubic paths GPU-first natively (`PathParser` / `PathTessellator` / `PathHitTest`, surfaced as the `<Path>` element + `PathStyle`). The one thing it lacked was an **editable anchor model** plus the freehand-to-cubic fit that produces it. That fit is the only genuinely new algorithm; everything downstream reuses the native stack.

## Public surface (`index.ts`)

| Export | Purpose |
|--------|---------|
| `fitAnchors(points, options?)` | Freehand sample run to a sparse editable `VectorAnchor[]` (Schneider least-squares fit + Douglas-Peucker corner detection). |
| `vectorPathToSvgPath(path)` | `VectorPath` to an SVG `d` string for the native `<Path>` element (one `M` per contour). |
| `contourRanges(anchors)` / `flattenVectorPathContours(path)` | Contour spans of a compound path; per-contour polylines. |
| `flattenVectorPath(path, samplesPerSegment?)` | Sample the path to a world-space polyline (tests, and the Image-node bake in `bake.ts`). |
| `vectorPathBounds(path)` | Conservative world-space bounds (anchor + control hull) for selection/transform. |
| `vectorStyleToPathStyle(path)` | `VectorPathStyle` to a renderer `PathStyle`. |
| `translateAnchors` | Pure translation of anchor geometry (handle deltas untouched). THE seam every anchor-move goes through (#536); do not open-code `a.x + dx` at call sites. |
| `transformAnchors` / `transformPath` | Full TRS (`PathTransform`: pivot/translate/scale/rotation, lasso-compatible composition). Points get the full matrix; handle deltas get the linear part only (R.S). |
| `morphAnchors` / `anchorDeltas` / `anchorDeltaFits` / `lerpAnchorDeltas` / `scaleAnchorDeltas` | Path morph (`morph.ts`, Frame Keyframes v3a #636): a member's `anchors` keys are per-anchor DELTAS from its base geometry (identity = `[]`); apply, derive, guard (count + `newSubpath` layout), lerp, scale. |
| `nearestOnOutline` / `insertPoint` / `removePoints` / `editPoints` / `segmentIsStraight` / `segmentEnd` (`SegmentPoint`, `PointEdit`) | Point edits (`points.ts`): the nearest spot on the outline (segment + curve parameter); a point inserted there with a de Casteljau split, so the shape stays (a straight segment gets a corner with no handles, as the shape tools make them); points removed in one pass with their neighbours joined, a contour left with one point dropped. `editPoints` applies one edit to the base and to every Shape key's delta, so keys keep the layout and an insert keeps every key's shape; a mirroring edit sets the base point's flag and turns each key's handle to match. Segment and parameter survive an affine map: find the spot on the drawn outline, edit the stored anchors. |
| `anchorMirroring` / `withMirroring` / `dragHandle` (`HandleMirroring`) | Handle mirroring per point (`mirror.ts`, Figma's three): none, angle (the other handle opposite at its own length), angle and length; stored as `corner` / `mirror`. `dragHandle` moves one handle and the other follows; Alt breaks the pair to none. |
| `bendSegment` | Bend (`bend.ts`, Cmd-drag on a segment): the grabbed spot follows the pointer, both inner handles moving by d / (3t(1-t)); each end's other handle follows its mirroring. |
| `trimVectorPath` / `isIdentityTrim` (`TrimValue`, `TrimmedPath`) | Trim path (`trim.ts`, #635): cut every contour to an arc-length window (start / end fractions + offset turns). |
| `applyMarkers` / `hasMarkers` / `markerReach` (`MarkedGeometry`, `MarkerStyle`) | Line-end heads (`markers.ts`, #847): an open arrow, a filled triangle or a dot on an open path's first and last anchor, every size a multiple of the stroke width. Applied to the geometry AS DRAWN (after morph, transform and trim) and returns the stroke cut back by arc length so its end hides inside the head, plus the heads as closed contours to FILL in the stroke's paint. One function for the board, the playback lane, the edit overlay, the Frame raster and Lottie export; `markerReach` is what a box around the stroke grows by to hold them. |
| `FitOptions`, `Point`, `VectorBounds`, `PathTransform` | Algorithm/geometry types (`types.ts`). |
| `rectAnchors` / `ellipseAnchors` / `lineAnchors` / `polygonAnchors` / `starAnchors` / `shapeFromDrag(mode, start, end, shift, fromCentre, opts)` | Primitive shape generators (`shapes.ts`, #350 Phase 3): rect / ellipse / line / polygon / star as ordinary editable anchor sets; `ShapeMode`, `ShapeOptions` (sides, points, star `innerRatio`), `DEFAULT_SHAPE_OPTIONS`, `ShapeResult`. A polygon or star fills its drag box, so its own bounds are the box. Shift constrains to square / circle / 45 deg / the regular polygon or star. `stepTo45(from, to)` is the 45° step a Shift line takes, shared with the Pen. |
| `EMPTY_PEN_DRAFT` / `penPlace` / `penPull` / `penClose` / `penBack` / `penPath` (`PenDraft`) | The Pen tool's draft (`penDraft.ts`): a press places a corner, the drag after it pulls mirrored handles (`broken`, Alt, moves the out handle alone), a press on the first point closes and its drag shapes the closing curve. Each press links to the draft before it, so `penBack` undoes a press with what its drag did. `penPath` is the committed `VectorPath`, null under two points. |
| `arcAnchors` / `fitEllipseFrame` / `arcForDisplay` / `arcWithEnd` / `ellipseAngleAt` / `ellipsePoint` / `arcRatioAt` | Ellipse arcs (`arc.ts`, docs/frame-arc-design.md): Start, Sweep and Ratio make the anchors (one count per kind); the ellipse is fitted back from them, null once the anchors miss the arc; a flip shows mirrored; the board dots' moves. `posedAnchors`: a path as a pose draws it, an arc key made again on that ellipse, else the morph (every board, raster and bounds site draws through it). `EllipseFrame`, `FULL_ELLIPSE_ARC`. |
| `paintToRamp` / `rampToImageGradient` / `paintToImageGradient` / `gradientPaintBox` (`GradientRampSpec`, `ImageGradientProp`) | Gradient paints (`gradientRamp.ts`, #639 A2/A4): the ONE conversion from a `VectorGradientPaint` to the flat `[pos, r, g, b, a]` stop array both renderers take - the raster's `renderVectorPathsToTexture` spec and the board's `<Image gradient>` prop - plus the one rule for the box a ramp spans (the base bbox, grown by half the stroke width, or by the line-end heads' reach when larger, when the STROKE is a gradient). A stop that is wrong is wrong in both places at once, which is the point. |
| `buildPathCoverage` | One path's fill or stroke as a coverage texture (`maskCoverage.ts`, #639 A4): what the board masks its gradient `<Image>` with, since `PathElement` fills with a colour. A stroke's coverage includes its line-end heads. |
| `buildMaskCoverage` / `resolveMasksAt` (`MaskCoverageGPU`, `ResolvedMask`, `AnimatableMask`, `MaskAnimationState`) | Layer masks (`maskCoverage.ts`, #637 / #638): resolve a group's masks at one instant (morph delta + layer TRS, no opacity), then combine them in list order into ONE premultiplied coverage texture (`rgb = a = coverage`; the `maskTexture` style prop input). Shared by the Frame raster and the board overlay; returns a +1 texture id the caller releases. |
| `bakeMapping` / `pathToFillOps` / `parseFill` (`BakeMapping`, `MaskOp`, `FillRGBA`) | Vector -> Image-node bake mapping (`bake.ts`, #350 Phase 4): world origin + pixels-per-unit aligning a coverage mask to the node texture (via `computeContainTransform`), the flattened fill polygon as `MaskOp[]` for `magerie.lasso.rasterizeOpsToMask`, and fill-string -> `FillRGBA`. Pure and GPU-free; the mask -> blend -> commit orchestration lives in `node-graph`. |
| `defaultVectorStyle()`, `VECTOR_STROKE_COLORS` / `VECTOR_FILL_COLORS` / `VECTOR_STROKE_WIDTHS`, `VECTOR_DASH_PRESETS` + `dashKeyForPattern` / `dashPatternForKey`, `VECTOR_CAP_OPTIONS` / `VECTOR_JOIN_OPTIONS` / `VECTOR_FILL_RULE_OPTIONS` / `VECTOR_MARKER_OPTIONS` | Editor style defaults + toolbar option lists (`style.ts`). |
| `importSvg(text, options)` | SVG document -> Frame members (`VectorPath[]` + `VectorGroup[]` + frame size) as `SvgImportResult` with `SvgImportStats`; `SvgImportOptions` carries `newId` (caller owns id policy), `frameId`, `origin`, `scale`, `currentColor`, `maxSide`. See § SVG import. |
| `describeSvgImportLoss(stats)` | One-line toast suffix for what an import dropped/approximated. |
| `parsePathData` / `parseTransform` / `parseColor` / `parseLength` / `parseStylesheet` / `parseXml` / `viewBoxMatrix` / `affineMultiply` (`Affine`) | The importer's building blocks, exported for tests. |
| `VectorPath`, `VectorAnchor`, `VectorPathStyle`, `VectorFillRule`, `VectorStrokeCap`, `VectorStrokeJoin`, `VectorMarker` | Re-exported document shapes from `graph-model`. |

## Data model

A `VectorPath` is an ordered list of `VectorAnchor`s. **Compound paths (#620):** an anchor flagged `newSubpath` starts a new contour; every contour shares the path's `closed` and `style.fillRule`, so an even-odd outline keeps its holes as ONE editable path (Figma's VectorPath-with-winding-rule). The flat list is deliberate: move / transform / bounds helpers walk anchors and need no contour awareness; `contourRanges` is the one seam for the d-string emitter, `flattenVectorPathContours`, the bake ops and the Frame raster. Anchor-editing chrome still treats the list as one run (insert / delete across a contour boundary is a known rough edge). Each anchor has an on-curve point `(x, y)` plus **relative** in/out handle vectors (`inDx/inDy`, `outDx/outDy`). Relative handles mean moving an anchor carries its handles for free and a smooth/corner toggle is symmetric. A zero handle collapses the adjacent cubic to a straight line. `corner` is an editing hint (independent vs. collinear handles); it does not affect rendering. Coordinates are world-space, matching `PenStroke`.

## The fit (`fit.ts`)

1. **Dedupe** samples below `minSampleDistance` (Schneider needs non-zero chord lengths).
2. **Corner detection**: Douglas-Peucker feature points + a turn-angle threshold, so an intentional sharp corner (a freehand rectangle, an L) is preserved, not rounded.
3. **Schneider fit** per corner-bounded run: least-squares solve for handle lengths along fixed endpoint tangents, Newton-Raphson reparameterization when close, recursive split at the worst-error sample otherwise, until every cubic is within `errorTolerance`.
4. **Stitch** cubics into anchors; run-boundary joins are marked `corner: true`.

The fit runs **once per committed stroke**, never per frame. Bounding the anchor count is what keeps a filled freehand path off the documented ~400ms/frame tessellator trap (see `node-graph/penStrokes.ts`).

## SVG import (`svgImport.ts`, #619)

One-shot ingest for a dropped `.svg` (`node-graph/hooks/useGraphFileDrop.ts` is the only production caller). Pure: no DOM, no filesystem, ids minted through the caller's `newId`.

- **Tokenizer**: a small tolerant XML reader (prolog, doctype with internal subset, comments, CDATA, entities). The icon parser in `components/Svg/parser.ts` is regex-based and stays untouched (startup path).
- **Geometry**: `d` -> cubic anchors for every command incl. relative forms; Q/T degree-elevated; A converted with the W3C endpoint-to-centre notes and cut into <= 90 deg cubics (`PathTessellator::FlattenArc` is the native reference). rect (incl. rx/ry), circle, ellipse, line, polyline, polygon. A compound `<path>` stays ONE `VectorPath` with `newSubpath` contour breaks, so holes survive; only an element mixing open and closed contours splits in two (counted in `stats.splitPaths`).
- **Transforms**: full 2x3 affine composed through the tree; points get the matrix, relative handles the linear part (the `transform.ts` rule, generalised to skew). Stroke width and dashes scale by sqrt(|det|) (SVG WG / Inkscape heuristic).
- **Styles**: presentation attrs < `<style>` rules (tag / .class / #id only) < `style=""`, inherited through groups from the root `<svg>` down. `opacity` / `fill-opacity` / `stroke-opacity` fold into the colour alpha (the path style has no opacity). `url(#gradient)` flattens to the first stop; patterns to grey, counted as skipped. SVG initial values apply (black fill, no stroke, butt/miter), not the editor's defaults.
- **Sizing**: width/height with CSS absolute units at 96 dpi (Figma ignores units; we convert), viewBox fit per `preserveAspectRatio`, a content-bounds fallback, and a uniform cap at `maxSide` (4096: the largest side the frame raster renders at full pixelRatio 2 under the 8192 backing cap).
- **Structure**: `<g>` / `<a>` / nested `<svg>` -> `VectorGroup` (name: `inkscape:label` > `id` > tag; empty groups are not created). Members carry `frameId`, `parentId` and a running document `order`. Without a `frameId` paths are wild and groups are dropped.
- **clip-path** (#1006): becomes the group's `masks` (a clipped shape gets a masked wrapper group): `userSpaceOnUse` or `objectBoundingBox`, `<use>` clip shapes, the shapes' union, a lone even-odd shape's holes as `difference`. A clip that holds all the content (Figma's artboard clip) is dropped without a word (`svgClip.ts`); an empty clip hides the element.
- **Counted in `stats.skipped` where used, not where defined**: `<use>` / `<symbol>`, `<text>`, `<image>`, a mask, filter or marker reference, a pattern paint (drawn grey), and a clip-path with no Frame to hold it (wild paths) or that can't be built (a CSS shape, text in the clip). `lossy` flips when anything was dropped or approximated so the drop toast can say so.

## Tests

`js/tests/svg-import.test.tsx`: the importer (tokenizer, every path command, arc/quad fidelity vs analytic shapes, transforms, style resolution, sizing, member structure, Figma / Inkscape / Illustrator-shaped fixtures). `js/tests/svg-drop-e2e.test.tsx`: the production drop path end to end.

`js/tests/vector-fit.test.tsx`: fit fidelity vs. known shapes (line / circle / sine / L-corner), anchor-count bounds, degenerate inputs, `d`-string format, and a native `<Path>` render smoke test confirming the emitted cubic d-string parses and renders.

Also `js/tests/vector-shapes.test.tsx` (shape generators), `vector-transform.test.tsx` (TRS + handle rule), `vector-bake.test.tsx` (bake mapping), `svg-multipath.test.tsx` (compound-path contours), `frame-keyframes-morph.test.tsx` / `frame-keyframes-trim.test.tsx` (morph, trim), `vector-gradient.test.tsx` (gradient ramp), `ui-layer-mask.test.tsx` (mask coverage), `vector-arrowheads.test.tsx` (line-end heads: the geometry, then the same heads on the board, in the raster, through the playback lane and in Lottie export). Tool / chrome / Frame behaviour is covered by the `vector-path-*`, `vector-toolbar` and `vector-frame-*` suites in `js/tests/`.

## Dependencies

- `graph-model` for the data shapes (types) plus `computeContainTransform` (bake), `isGradientPaint` and `paintToSolid` (paint helpers).
- `styles` for `PathStyle` (type-only, for the style mapping).

No dependency on `lasso` / `brush` / `node-graph`: the domain is self-contained and lazy-loadable.
