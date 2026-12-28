#pragma once
// What each Text reads as on screen, for the contrast audit (#922 H8):
// its final text colour and the ground under it, composited the way the
// renderer paints (paint order, leaf opacity multiplied in, group opacity as a
// layer over what lay beneath it). Test tooling: snapshotElementTree({ colors:
// true }) is the only caller.
//
// A fade or background transition in flight is judged where it lands: a test
// that audits mid-animation reads the state the UI settles in.
//
// A model of fills, not a pixel read. A ground under a gradient, image, blur,
// backdrop blur, mask, blend mode or rotation comes back unknown with that
// name, never as a colour. Two of those are judged after all, for text lighter
// than every colour the ground could be: a gradient, against its lightest
// stop, and frosted glass over plain fills, against the lightest of them.
// Where nothing opaque paints, the window's clear colour shows, and that is
// the ground.

#include "Types.h"
#include <unordered_map>
#include <vector>

namespace magerie {

class AnimationController;
class Element;

struct TextGround {
    struct Run {
        Color ink;                      // opaque, 0-1, after every opacity
        Color ground;                   // opaque, 0-1; meaningless when unknown
        const char* unknown = nullptr;  // "gradient", "image", "backdrop blur", ...
    };
    // Nothing of the text reaches the screen: zero opacity on the way down,
    // or clipped away.
    bool invisible = false;
    // Inside an inactive control (Element::IsInactive): exempt from contrast.
    bool inactive = false;
    // One per distinct (colour, segment background) pair; one for plain text.
    std::vector<Run> runs;
};

std::unordered_map<const Element*, TextGround> ComputeTextGrounds(Element* root, const AnimationController* animations);

}  // namespace magerie
