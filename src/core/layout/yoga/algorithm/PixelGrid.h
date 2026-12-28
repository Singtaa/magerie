/*
 * Copyright (c) Meta Platforms, Inc. and affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

#pragma once

#include <yoga/Yoga.h>
#include <yoga/node/Node.h>

namespace facebook::yoga {

// Round a point value to the nearest physical pixel based on DPI
// (pointScaleFactor)
float roundValueToPixelGrid(
    double value,
    double pointScaleFactor,
    bool forceCeil,
    bool forceFloor);

// Round the layout results of a node and its subtree to the pixel grid.
// MAGERIE MODIFICATION (#793): returns whether any rounded result in the
// subtree changed, and flags hasNewLayout on every node on such a path.
bool roundLayoutResultsToPixelGrid(
    yoga::Node* node,
    double absoluteLeft,
    double absoluteTop);

// MAGERIE ADDITION (#793): nodes rounded (not skipped) since launch.
uint64_t roundedNodeCount();

} // namespace facebook::yoga
