// Private to the Apple video engine: playback sessions that own their output
// (#762, see the design note there). The Mac's only playback path:
// the AVPlayer one it replaced was removed after 0.1.32.
//
// A session reads its composition itself, an AVAssetReader per pass, and
// shows the frame for its own clock: an AVSampleBufferRenderSynchronizer
// timebase that runs on across loop passes (pass k covers [k*D, (k+1)*D) on
// it), so a loop wrap is only more frames, never a switch of player items.
// AppleVideoEngine routes every session call to this class; probe,
// thumbnails, proxies, export and live providers stay in the engine.
// Main thread, except the decoding, which runs on each session's own queue.
#pragma once

#include "platform/apple/shared/AppleVideoInternal.h"
#include "video/IVideoEngine.h"
#include "video/IVideoEngineTestHooks.h"
#include "video/VideoTypes.h"

#include <memory>
#include <string>
#include <unordered_map>
#include <vector>

namespace magerie {
namespace avf {

class OwnedPlayback {
public:
    explicit OwnedPlayback(const VideoGpu& gpu);
    ~OwnedPlayback();
    OwnedPlayback(const OwnedPlayback&) = delete;
    OwnedPlayback& operator=(const OwnedPlayback&) = delete;

    // Tick has work only while a session plays, has frame work Tick can do
    // (a decoded frame due, or a reader still producing after a seek, an
    // open or an edit), has a clock-override flip to sync, or a live-filter
    // miss to answer. A frame that will never land (unreadable media) is not
    // work. A paused session with its
    // frame shown wants nothing; its decode queue and its compositor wake
    // the loop when that changes (core/runtime/MainLoop.h).
    bool WantsTick();
    bool Create(const std::string& id, const ParsedComposition& comp);
    bool SetDescriptor(const std::string& id, const ParsedComposition& comp);
    void Destroy(const std::string& id);
    void Play(const std::string& id);
    void Pause(const std::string& id);
    void SetLooping(const std::string& id, bool loop);
    void Seek(const std::string& id, double timeSec);
    void SeekAndPlay(const std::string& id, double timeSec);
    void SetVolume(const std::string& id, float volume01);
    VideoSessionStatus GetStatus(const std::string& id);
    bool AnyClockPending();
    std::vector<IVideoEngine::ClockPendingSession> ClockPendingSessions();
    // IVideoEngine::MixClockSound (AppleOwnedClockSound.h).
    void MixClockSound(double fromMs, int rate, int frames, float* outStereo);
    // TEST ONLY (#975, IVideoEngineTestHooks::GetClockDiagForTests).
    bool ClockDiagForTests(const std::string& id, IVideoEngineTestHooks::ClockDiagForTests& out);
    // TEST ONLY (#1043, IVideoEngineTestHooks::StallSessionOpenForTests).
    static void StallSessionOpenForTests(int ms);
    // TEST ONLY (#1476, IVideoEngineTestHooks::FailSessionReadsForTests).
    static void FailSessionReadsForTests(int n);
    // TEST ONLY (#1336, IVideoEngineTestHooks::LiveAudioFeedsForTests).
    static int LiveAudioFeedsForTests();
    bool Tick();
    // System sleep: every playing session pauses where it stands.
    void PauseAll();
    // IVideoEngine::RecomposeLive: each paused session with a live filter or
    // a custom transition decodes its shown time again, cooldowns cleared.
    void RecomposeLive();

    struct Session;

private:
    Session* Find(const std::string& id);

    VideoGpu _gpu;
    std::unordered_map<std::string, std::unique_ptr<Session>> _sessions;
};

}  // namespace avf
}  // namespace magerie
