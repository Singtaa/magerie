# frame-snap/

Smart alignment for Frame members: snapping (move, resize, draw), guides and gap pills, align, distribute, tidy up, even spacing. Pure geometry: no React, no graph model.

Design: `docs/frame-alignment-design.md`.

## Space

Frame space: origin at the Frame's top-left, unrotated, Frame (world) units. Callers get boxes from `frame-hierarchy` (`frameElementsFrameBounds`) and write results back through its `frameDeltaToLocal`, so snapping holds inside rotated groups.

## Use

- Gesture start: `snapTargets(frame, boxes, exclude, frameLines, points?)` once. `points`: an anchor drag's other anchors (Frame space); each adds an x and a y line, its guide runs to the point, and it takes no part in equal spacing.
- Each move: `snapMove(rawBox, targets, opts)` or `snapPoint(x, y, targets, opts)` on the RAW position (base + pointer delta), never the last snapped one: no drift.
- A resize or draw whose point snapped: `snappedGaps(box, { x, y }, targets)` once the box has landed, for its distance marks to the members its snapped edges lined up with.
- `opts.tolerance` = screen px / zoom. `objects: false` while Ctrl is held. `distances` off drops distance marks; `ignore` = lines a `BreakAway` let go.
- `BreakAway`: per gesture; `update(lines, tol, rawRef)` after each snap, re-snap when it returns true.
- `FrameSnapPrefs` / `DEFAULT_FRAME_SNAP`: a Frame's ⋮ choices.
- `alignDeltas` / `distributeDeltas`: one-shot deltas for a selection.
- `measureBoxes(selection, target)`: Alt+hover measure marks (Figma's red distances). Apart on an axis: one mark across the gap, plus a dashed `extension` along the target's edge when the mark misses it. Overlapping on both axes: a mark from each edge to the matching edge.
- `tidyDeltas` (Tidy up), `evenSpacing` / `respaceDeltas` / `swapDeltas` (smart selection: gap handles, swap): `spacing.ts`.
- `withGuideLines(targets, guides)`: a Frame's ruler guides as more of its own lines, each with a box along it spanning the Frame (a feedback line across it), kept out of `boxes` (no distance pill, no equal spacing).

## Dependencies

None.
