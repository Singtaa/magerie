/*
 * Copyright (c) Meta Platforms, Inc. and affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

#include <yoga/Yoga.h>

#include <yoga/algorithm/PixelGrid.h>
#include <yoga/numeric/Comparison.h>

namespace facebook::yoga {

static uint64_t gRoundedNodeCount = 0;

uint64_t roundedNodeCount() {
  return gRoundedNodeCount;
}

float roundValueToPixelGrid(
    const double value,
    const double pointScaleFactor,
    const bool forceCeil,
    const bool forceFloor) {
  double scaledValue = value * pointScaleFactor;
  // We want to calculate `fractial` such that `floor(scaledValue) = scaledValue
  // - fractial`.
  double fractial = fmod(scaledValue, 1.0);
  if (fractial < 0) {
    // This branch is for handling negative numbers for `value`.
    //
    // Regarding `floor` and `ceil`. Note that for a number x, `floor(x) <= x <=
    // ceil(x)` even for negative numbers. Here are a couple of examples:
    //   - x =  2.2: floor( 2.2) =  2, ceil( 2.2) =  3
    //   - x = -2.2: floor(-2.2) = -3, ceil(-2.2) = -2
    //
    // Regarding `fmodf`. For fractional negative numbers, `fmodf` returns a
    // negative number. For example, `fmodf(-2.2) = -0.2`. However, we want
    // `fractial` to be the number such that subtracting it from `value` will
    // give us `floor(value)`. In the case of negative numbers, adding 1 to
    // `fmodf(value)` gives us this. Let's continue the example from above:
    //   - fractial = fmodf(-2.2) = -0.2
    //   - Add 1 to the fraction: fractial2 = fractial + 1 = -0.2 + 1 = 0.8
    //   - Finding the `floor`: -2.2 - fractial2 = -2.2 - 0.8 = -3
    ++fractial;
  }
  if (yoga::inexactEquals(fractial, 0)) {
    // First we check if the value is already rounded
    scaledValue = scaledValue - fractial;
  } else if (yoga::inexactEquals(fractial, 1.0)) {
    scaledValue = scaledValue - fractial + 1.0;
  } else if (forceCeil) {
    // Next we check if we need to use forced rounding
    scaledValue = scaledValue - fractial + 1.0;
  } else if (forceFloor) {
    scaledValue = scaledValue - fractial;
  } else {
    // Finally we just round the value
    scaledValue = scaledValue - fractial +
        (!std::isnan(fractial) &&
                 (fractial > 0.5 || yoga::inexactEquals(fractial, 0.5))
             ? 1.0
             : 0.0);
  }
  return (std::isnan(scaledValue) || std::isnan(pointScaleFactor))
      ? YGUndefined
      : (float)(scaledValue / pointScaleFactor);
}

bool roundLayoutResultsToPixelGrid(
    yoga::Node* const node,
    const double absoluteLeft,
    const double absoluteTop) {
  const auto pointScaleFactor = node->getConfig()->getPointScaleFactor();
  bool changed = false;

  // Pre-rounding positions (see LayoutResults::positionUnrounded): this pass
  // re-runs on every CalculateLayout, but the flex algorithm does NOT rewrite
  // positions for a subtree it served from cache. Reading `position()` here
  // would therefore feed this pass its own previous output, and the asymmetric
  // text rounding below is not a fixed point under that - the node walks a grid
  // step per layout until it leaves its parent. Regression:
  // js/tests/text-layout-idempotence.test.tsx.
  const double nodeLeft =
      node->getLayout().positionUnrounded(PhysicalEdge::Left);
  const double nodeTop = node->getLayout().positionUnrounded(PhysicalEdge::Top);

  // The pre-rounding size, for the same reason (#811): a subtree served from
  // cache keeps its rounded size, and rounding that again at a new fractional
  // origin can come out a grid step off a fresh layout of the same subtree.
  // Regression: js/tests/layout-rects-incremental.test.tsx (fractional move).
  const double nodeWidth =
      node->getLayout().dimensionUnrounded(Dimension::Width);
  const double nodeHeight =
      node->getLayout().dimensionUnrounded(Dimension::Height);

  const double absoluteNodeLeft = absoluteLeft + nodeLeft;
  const double absoluteNodeTop = absoluteTop + nodeTop;

  // MAGERIE MODIFICATION (#793): skip a subtree the flex pass left alone.
  // Upstream re-rounds every node on every layout; on a board that is ~13k
  // nodes and most of a layout pass, for a change that touched a handful.
  // Only the flex pass rewrites a node's unrounded position and its size, it
  // sets hasNewLayout on every node it visits (cache hits included), and it
  // reaches a child only through its parent. So a node whose flag is clear and
  // whose absolute unrounded origin and scale match its last rounding has had
  // no input change below it either: every descendant's absolute origin is the
  // same sum as before. Its last results stand: re-rounding reads the same
  // unrounded position and size (#811) at the same origin, so the skip
  // changes no result, only the cost. A clear flag needs whoever
  // consumes the layout to clear it (Element::UpdateLayoutRects does); a tree
  // nobody clears is simply never skipped.
  if (!node->getHasNewLayout() &&
      node->roundedAt(absoluteNodeLeft, absoluteNodeTop, pointScaleFactor)) {
    return false;
  }
  node->setRoundedAt(absoluteNodeLeft, absoluteNodeTop, pointScaleFactor);
  gRoundedNodeCount++;

  const double absoluteNodeRight = absoluteNodeLeft + nodeWidth;
  const double absoluteNodeBottom = absoluteNodeTop + nodeHeight;

  if (pointScaleFactor != 0.0f) {
    // If a node has a custom measure function we never want to round down its
    // size as this could lead to unwanted text truncation.
    const bool textRounding = node->getNodeType() == NodeType::Text;

    // MAGERIE MODIFICATION (#793): this pass re-rounds EVERY node from its
    // absolute position, including nodes the flex pass served from cache and
    // left unflagged, so a fractional move of an ancestor can change a cached
    // node's rounded position or size by a grid step (even when its parent's
    // rounded results stay put). Element's incremental UpdateLayoutRects skips
    // a node whose hasNewLayout is clear and does not descend into it, so a
    // change flags the node AND every ancestor (the return value, below).
    const LayoutResults& results = node->getLayout();
    const float oldLeft = results.position(PhysicalEdge::Left);
    const float oldTop = results.position(PhysicalEdge::Top);
    const float oldWidth = results.dimension(Dimension::Width);
    const float oldHeight = results.dimension(Dimension::Height);

    // MAGERIE MODIFICATION (upstream rounds the LOCAL position here):
    // round the position edge-consistently in ABSOLUTE space, like the
    // dimensions below - rounded local = round(absolute) - round(parent
    // absolute). Rounded locals then telescope so every edge lands exactly
    // on its rounded absolute coordinate. Upstream's local rounding makes
    // sibling edges expressed as (top) vs (top + height) round up to 1px
    // apart whenever an ancestor sits at a fractional position (a dragged
    // node), which painted hairline gaps between abutting rects (crop
    // overlay dim seams, resize-handle vs selection-outline gap). Pinned
    // by js/tests/sdf-border-aa.test.tsx's junction sweep. Integer-origin
    // trees produce identical results to upstream.
    //
    // Writes go through setLayoutPositionRounded so the pre-rounding value
    // survives for the next pass. The rounding is deliberately asymmetric (a
    // text node's own origin floors, its parent's rounds to nearest) and is
    // therefore NOT a fixed point - re-running it on its own output walks the
    // node a grid step per layout. The floor bias is load-bearing for text
    // cap-centring, so the re-entrancy is what had to go, not the bias.
    node->setLayoutPositionRounded(
        roundValueToPixelGrid(
            absoluteNodeLeft, pointScaleFactor, false, textRounding) -
            roundValueToPixelGrid(absoluteLeft, pointScaleFactor, false, false),
        PhysicalEdge::Left);

    node->setLayoutPositionRounded(
        roundValueToPixelGrid(
            absoluteNodeTop, pointScaleFactor, false, textRounding) -
            roundValueToPixelGrid(absoluteTop, pointScaleFactor, false, false),
        PhysicalEdge::Top);

    // We multiply dimension by scale factor and if the result is close to the
    // whole number, we don't have any fraction To verify if the result is close
    // to whole number we want to check both floor and ceil numbers
    const bool hasFractionalWidth =
        !yoga::inexactEquals(fmod(nodeWidth * pointScaleFactor, 1.0), 0) &&
        !yoga::inexactEquals(fmod(nodeWidth * pointScaleFactor, 1.0), 1.0);
    const bool hasFractionalHeight =
        !yoga::inexactEquals(fmod(nodeHeight * pointScaleFactor, 1.0), 0) &&
        !yoga::inexactEquals(fmod(nodeHeight * pointScaleFactor, 1.0), 1.0);

    node->setLayoutDimensionRounded(
        roundValueToPixelGrid(
            absoluteNodeRight,
            pointScaleFactor,
            (textRounding && hasFractionalWidth),
            (textRounding && !hasFractionalWidth)) -
            roundValueToPixelGrid(
                absoluteNodeLeft, pointScaleFactor, false, textRounding),
        Dimension::Width);

    node->setLayoutDimensionRounded(
        roundValueToPixelGrid(
            absoluteNodeBottom,
            pointScaleFactor,
            (textRounding && hasFractionalHeight),
            (textRounding && !hasFractionalHeight)) -
            roundValueToPixelGrid(
                absoluteNodeTop, pointScaleFactor, false, textRounding),
        Dimension::Height);

    changed = !yoga::inexactEquals(results.position(PhysicalEdge::Left), oldLeft) ||
        !yoga::inexactEquals(results.position(PhysicalEdge::Top), oldTop) ||
        !yoga::inexactEquals(results.dimension(Dimension::Width), oldWidth) ||
        !yoga::inexactEquals(results.dimension(Dimension::Height), oldHeight);
  }

  for (yoga::Node* child : node->getChildren()) {
    if (roundLayoutResultsToPixelGrid(child, absoluteNodeLeft, absoluteNodeTop)) {
      changed = true;
    }
  }
  if (changed) {
    node->setHasNewLayout(true);
  }
  return changed;
}

} // namespace facebook::yoga
