#pragma once

// The app's own sound as it plays, for a Record Mode export
// (WindowsWindowVideo.cpp; docs/design/record-mode.md section 5): WASAPI
// process loopback on this process and the processes it started (the
// WebView2 players' are among them), so it holds what the app played and
// nothing another program did. 48 kHz float stereo, each block stamped with
// the QPC time it played at, the clock the window capture's frames carry.
// Process loopback needs Windows 11 (or Windows Server 2022); Start says so
// where it is missing.

#include <cstdint>
#include <functional>
#include <memory>
#include <string>

namespace magerie {

class AppSoundCapture {
public:
    // Interleaved samples, `frames` of them, the first played at `hostNs`
    // (QPC in ns). On the capture's own thread. The blocks run on without a
    // gap, silence while the app plays nothing (the loopback itself sends no
    // packets then, and a video's muxer holds its frames back for sound that
    // never comes), at most kFillBehindMs behind the clock.
    using Block = std::function<void(const float* interleaved, int64_t frames, int64_t hostNs)>;

    static constexpr int kChannels = 2;
    static constexpr double kRate = 48000;
    // How far behind the clock silence is filled in: past the loopback's own
    // latency, so a packet is never later than the silence before it.
    static constexpr int kFillBehindMs = 100;

    AppSoundCapture();
    ~AppSoundCapture();  // Stop
    AppSoundCapture(const AppSoundCapture&) = delete;
    AppSoundCapture& operator=(const AppSoundCapture&) = delete;

    // Start hearing the app; blocks come until Stop. False with `error` when
    // the loopback cannot start (an older Windows, no audio service).
    bool Start(Block block, std::string* error);
    // The blocks stop; returns once the capture's thread is gone. Never on
    // the main thread (it waits on the audio thread).
    void Stop();

private:
    struct State;
    std::shared_ptr<State> _state;
};

}  // namespace magerie
