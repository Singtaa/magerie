// Internal to mesh/retarget: the conform's finger fit, so the skeleton is
// right for the hands. A body's own rig can keep its
// finger joints off its fingers (the R3 starter's sat 14 to 29 mm off), and a
// joint the template places by proportion knows nothing of the skin, so the
// last finger joint stopped short of the tip. Conform.cpp calls this on the
// new joints after the weights have moved, so each digit is found by its own
// weight. Plain data in and out, no names (Retarget.h's rule).
#pragma once

#include "mesh/retarget/Retarget.h"

#include <array>
#include <cstdint>
#include <vector>

namespace magerie::mesh::retarget {

struct DigitFit {
    uint32_t chains = 0;           // digits found
    uint32_t fitted = 0;           // of those, fitted to their skin
    uint32_t tips = 0;             // last joints with no weight put at their digit's tip
    uint32_t moved = 0;            // joints moved over 0.1 mm
    double worst = 0;              // the farthest one moved
    int32_t worstJoint = -1;
    std::vector<int32_t> skipped;  // the first joint of each digit left as it was (too few vertices of its own)
    std::vector<bool> joint;       // per joint: moved by the fit
};

/** Each digit of `parents`' skeleton fitted to the skin. A digit is a chain
 *  of two or more `eligible` joints, each with one eligible child but the
 *  last, that starts at one of three or more such chains from one joint (a
 *  hand's fingers, a foot's toes). Its own vertices are the shown ones
 *  carrying half their weight or more on it; its middle line runs down
 *  them. The first joint goes to the middle of the ring where the digit's
 *  skin meets the hand's (the hand's vertices on an edge with its own, in
 *  `edges`); with no such ring, onto the line like the rest. Each other
 *  joint goes onto that line, the middle of the digit's cross section there
 *  (between its back and front, the hand's flat read from the plane its
 *  digits span; between its sides) at a station along it: where its weight
 *  blends with the one before, and a last joint no vertex weighs on at the
 *  tip. A joint with no such blend keeps its own station. A digit whose first joint lacks `ownSkin` (its weight shared
 *  with another joint's, a mitten's knuckles from one finger bone), with
 *  fewer than three vertices of its own, at most twice as long as wide (by
 *  their spread) or not running the way its chain does, or whose stations do not run
 *  toward the tip, is left as it was, and so is a joint whose fitted place
 *  is within a quarter of the digit's width of its own. A cross section is taken over the
 *  digit's own vertices near the station, else the hand's with them. */
DigitFit FitDigits(const std::vector<int32_t>& parents, const std::vector<bool>& eligible, const std::vector<bool>& ownSkin, const std::vector<float>& rest,
                   const std::vector<bool>& shown, const std::vector<std::array<int32_t, 2>>& edges, const std::vector<Weights4>& weights,
                   std::vector<V3>& places);

} // namespace magerie::mesh::retarget
