#pragma once

#include "voice/SpeechEngine.h"

#include <mmdeviceapi.h>

#include <vector>

namespace magerie {

// The mics Windows has connected now, for Voice Notes' list. Opens no sound
// stream, so no mic light comes on and no headset changes its sound. Read anew
// only after Windows says a device, its volume or the default changed. Main thread.
std::vector<SpeechMicInfo> WindowsSpeechMics();

// The id and the name of one of them. Any thread with COM.
SpeechMicInfo WindowsMicName(IMMDevice* device);

} // namespace magerie
