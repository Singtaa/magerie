#pragma once

#include <functional>
#include <string>

namespace magerie {

// The Windows screen colour sampler behind DialogProvider::ShowEyedropper, the
// counterpart of macOS's NSColorSampler: a clear overlay over every monitor
// takes the next click and answers the pixel under the cursor as "#rrggbb";
// Esc, a right-click, or the overlay losing activation answers "". A loupe
// beside the cursor shows the pixels around it, magnified, with the centre one
// outlined and its hex below. Main thread only; the answer arrives on the main
// thread after the click, never inside StartEyedropper.
//
// One sampler at a time: starting one while another is up cancels the first
// (it answers "").
using EyedropperAnswer = std::function<void(const std::string& hex)>;
void StartEyedropper(EyedropperAnswer answer);

// Tests (the #766 present probe, DialogProvider::PresentProbeForTests): "arm"
// makes the next samplers read a solid red screen and open no windows (the
// only parts replaced); "complete" picks with the one that is up, as a click
// would, and "cancel" cancels it, as Esc would, both answering at once;
// "disarm" drops a sampler still up without an answer and restores the real
// screen. `alive` is whether the last sampler presented still exists.
struct EyedropperProbeState {
    bool armed = false;
    int presented = 0;
    bool alive = false;
};
EyedropperProbeState EyedropperProbe(const std::string& op);
bool EyedropperProbeArmed();

} // namespace magerie
