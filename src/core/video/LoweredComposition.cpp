#include "video/LoweredComposition.h"

#include <algorithm>
#include <map>
#include <tuple>

namespace magerie {

void NormalizeLowered(LoweredComposition& comp) {
    // A clip at gain 0 with no envelope adds nothing to the mix.
    comp.audio.erase(std::remove_if(comp.audio.begin(), comp.audio.end(),
                                    [](const LoweredAudioClip& a) { return a.gain <= 0.0 && a.volumeRamps.empty(); }),
                     comp.audio.end());
    std::stable_sort(comp.audio.begin(), comp.audio.end(), [](const LoweredAudioClip& a, const LoweredAudioClip& b) {
        return std::tie(a.timelineStart, a.sourceIn, a.path, a.duration) <
               std::tie(b.timelineStart, b.sourceIn, b.path, b.duration);
    });

    std::vector<int> lanes;
    for (const LoweredVideoClip& v : comp.video) lanes.push_back(v.lane);
    std::sort(lanes.begin(), lanes.end());
    lanes.erase(std::unique(lanes.begin(), lanes.end()), lanes.end());
    for (LoweredVideoClip& v : comp.video)
        v.lane = (int)(std::lower_bound(lanes.begin(), lanes.end(), v.lane) - lanes.begin());
    std::stable_sort(comp.video.begin(), comp.video.end(), [](const LoweredVideoClip& a, const LoweredVideoClip& b) {
        return std::tie(a.lane, a.timelineStart) < std::tie(b.lane, b.timelineStart);
    });

    std::map<int, int> indexOfClipId;
    for (size_t i = 0; i < comp.video.size(); i++)
        if (comp.video[i].clipId >= 0) indexOfClipId[comp.video[i].clipId] = (int)i;
    for (LoweredVideoClip& v : comp.video) {
        if (v.transitionIncoming >= 0) {
            auto it = indexOfClipId.find(v.transitionIncoming);
            v.transitionIncoming = it == indexOfClipId.end() ? -1 : it->second;
        }
    }
    for (LoweredVideoClip& v : comp.video) v.clipId = -1;
}

}  // namespace magerie
