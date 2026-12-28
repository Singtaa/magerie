/*
 * Copyright (c) Meta Platforms, Inc. and affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

#pragma once

#include <array>

#include <yoga/debug/AssertFatal.h>
#include <yoga/enums/Dimension.h>
#include <yoga/enums/Direction.h>
#include <yoga/enums/Edge.h>
#include <yoga/enums/PhysicalEdge.h>
#include <yoga/node/CachedMeasurement.h>
#include <yoga/numeric/FloatOptional.h>

namespace facebook::yoga {

struct LayoutResults {
  // This value was chosen based on empirical data:
  // 98% of analyzed layouts require less than 8 entries.
  static constexpr int32_t MaxCachedMeasurements = 8;

  uint32_t computedFlexBasisGeneration = 0;
  FloatOptional computedFlexBasis = {};

  // Instead of recomputing the entire layout every single time, we cache some
  // information to break early when nothing changed
  uint32_t generationCount = 0;
  Direction lastOwnerDirection = Direction::Inherit;

  uint32_t nextCachedMeasurementsIndex = 0;
  std::array<CachedMeasurement, MaxCachedMeasurements> cachedMeasurements = {};

  CachedMeasurement cachedLayout{};

  Direction direction() const {
    return direction_;
  }

  void setDirection(Direction direction) {
    direction_ = direction;
  }

  bool hadOverflow() const {
    return hadOverflow_;
  }

  void setHadOverflow(bool hadOverflow) {
    hadOverflow_ = hadOverflow;
  }

  float dimension(Dimension axis) const {
    return dimensions_[yoga::to_underlying(axis)];
  }

  void setDimension(Dimension axis, float dimension) {
    dimensions_[yoga::to_underlying(axis)] = dimension;
    dimensionsUnrounded_[yoga::to_underlying(axis)] = dimension;
  }

  // MAGERIE ADDITION (#811): the size as the flex algorithm computed it, the
  // twin of positionUnrounded below. A subtree served from the layout cache
  // keeps its rounded size, and the rounding pass rounds from the absolute
  // left plus the width: fed its own rounded width at a new fractional
  // origin, it can land one grid step wider than a fresh layout of the same
  // subtree. The rounding pass reads this and writes through
  // `setDimensionRounded`.
  float dimensionUnrounded(Dimension axis) const {
    return dimensionsUnrounded_[yoga::to_underlying(axis)];
  }

  void setDimensionRounded(Dimension axis, float dimension) {
    dimensions_[yoga::to_underlying(axis)] = dimension;
  }

  float measuredDimension(Dimension axis) const {
    return measuredDimensions_[yoga::to_underlying(axis)];
  }

  void setMeasuredDimension(Dimension axis, float dimension) {
    measuredDimensions_[yoga::to_underlying(axis)] = dimension;
  }

  float position(PhysicalEdge physicalEdge) const {
    return position_[yoga::to_underlying(physicalEdge)];
  }

  void setPosition(PhysicalEdge physicalEdge, float dimension) {
    position_[yoga::to_underlying(physicalEdge)] = dimension;
    positionUnrounded_[yoga::to_underlying(physicalEdge)] = dimension;
  }

  // MAGERIE ADDITION: the position as the flex algorithm computed it, before
  // roundLayoutResultsToPixelGrid overwrote it.
  //
  // The rounding pass runs on every CalculateLayout and reads each node's
  // position, but `calculateLayoutInternal` serves unchanged subtrees straight
  // from its layout cache without rewriting their positions. So the pass would
  // otherwise re-read its own previous output and round it AGAIN - and because
  // it deliberately rounds a text node's origin with a different mode than its
  // parent's (floor vs nearest, so a fractional text box can't be truncated),
  // re-rounding is not a fixed point. The node walked one grid step per layout,
  // forever: every keystroke beside a Button marched its label a pixel out of
  // its own background, and every frame of a vector-object drag did the same to
  // the style bar's labels.
  //
  // Keeping the pre-rounding value lets the pass stay a pure function of the
  // real layout, which is what makes it idempotent. The rounding pass writes
  // through `setPositionRounded` so it does NOT clobber this.
  // Regression: js/tests/text-layout-idempotence.test.tsx.
  float positionUnrounded(PhysicalEdge physicalEdge) const {
    return positionUnrounded_[yoga::to_underlying(physicalEdge)];
  }

  void setPositionRounded(PhysicalEdge physicalEdge, float dimension) {
    position_[yoga::to_underlying(physicalEdge)] = dimension;
  }

  float margin(PhysicalEdge physicalEdge) const {
    return margin_[yoga::to_underlying(physicalEdge)];
  }

  void setMargin(PhysicalEdge physicalEdge, float dimension) {
    margin_[yoga::to_underlying(physicalEdge)] = dimension;
  }

  float border(PhysicalEdge physicalEdge) const {
    return border_[yoga::to_underlying(physicalEdge)];
  }

  void setBorder(PhysicalEdge physicalEdge, float dimension) {
    border_[yoga::to_underlying(physicalEdge)] = dimension;
  }

  float padding(PhysicalEdge physicalEdge) const {
    return padding_[yoga::to_underlying(physicalEdge)];
  }

  void setPadding(PhysicalEdge physicalEdge, float dimension) {
    padding_[yoga::to_underlying(physicalEdge)] = dimension;
  }

  bool operator==(LayoutResults layout) const;
  bool operator!=(LayoutResults layout) const {
    return !(*this == layout);
  }

 private:
  Direction direction_ : bitCount<Direction>() = Direction::Inherit;
  bool hadOverflow_ : 1 = false;

  std::array<float, 2> dimensions_ = {{YGUndefined, YGUndefined}};
  std::array<float, 2> dimensionsUnrounded_ = {{YGUndefined, YGUndefined}};
  std::array<float, 2> measuredDimensions_ = {{YGUndefined, YGUndefined}};
  std::array<float, 4> position_ = {};
  std::array<float, 4> positionUnrounded_ = {};
  std::array<float, 4> margin_ = {};
  std::array<float, 4> border_ = {};
  std::array<float, 4> padding_ = {};
};

} // namespace facebook::yoga
