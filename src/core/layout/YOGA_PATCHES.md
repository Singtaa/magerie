# Local patches to the vendored Yoga

`yoga/` is Meta's Yoga 3.1.0 with the patches below. Each is marked in the source
with a `MAGERIE MODIFICATION` / `MAGERIE ADDITION` comment. Re-apply them after
dropping in a newer release, and bring its `LICENSE` and the version in
`third-party/manifest.json` along (the shipped notices read both).

1. **Edge-consistent pixel-grid rounding** (`algorithm/PixelGrid.cpp`,
   ff916e42a). Positions round in ABSOLUTE space (rounded local =
   round(absolute) - round(parent absolute)), like the dimensions, so abutting
   siblings under a fractional origin do not open hairline gaps. Pinned by
   `js/tests/sdf-border-aa.test.tsx`.
2. **Pre-rounding positions survive a pass** (`node/LayoutResults.h`
   `positionUnrounded`, `Node::setLayoutPositionRounded`, 912e4a2c4). The
   rounding pass reads the flex algorithm's unrounded position, not its own
   previous output, because the asymmetric text rounding is not a fixed point.
   Pinned by `js/tests/text-layout-idempotence.test.tsx`. The size likewise
   (#811, `dimensionUnrounded`, `Node::setLayoutDimensionRounded`): a subtree
   served from cache keeps its rounded size, and rounding that at a new
   fractional origin came out a grid step off a fresh layout. Pinned by the
   fractional-move case in `js/tests/layout-rects-incremental.test.tsx`.
3. **Rounding flags what it changes** (`algorithm/PixelGrid.{h,cpp}`, #793).
   `roundLayoutResultsToPixelGrid` re-rounds every node, cached ones included,
   so it sets `hasNewLayout` on a node whose rounded position or size changed
   and on every ancestor of one, and returns whether the subtree changed.
   `Element::UpdateLayoutRects` skips a subtree whose flag is clear. Pinned by
   `js/tests/layout-rects-incremental.test.tsx` (the fractional-move case).
4. **Rounding skips what the flex pass left alone** (`algorithm/PixelGrid.cpp`,
   `node/Node.h` `roundedAt`, `algorithm/CalculateLayout.cpp`, #793). A node
   whose `hasNewLayout` is clear and whose absolute unrounded origin and scale
   match its last rounding keeps its results, subtree and all: on a board the
   full re-round was ~13k nodes and most of a layout pass. `YGNodeCalculateLayout`
   also rounds when the root's last rounding scale differs, so a
   `pointScaleFactor` change re-rounds every node with nothing dirty.
   `YGMagerieRoundedNodeCount` counts rounded nodes for tests. Pinned by
   `js/tests/layout-rounding-skip.test.tsx` (cost, size change, scale change)
   and the fractional-move case above (origin).

Note: `pointScaleFactor` is set once at launch
(`App::SetLayoutPointScale`, the text engine's content scale), and a Windows
`WM_DPICHANGED` does not update it. A runtime change goes through
`App::SetLayoutPointScale` and needs nothing else (patch 4).
