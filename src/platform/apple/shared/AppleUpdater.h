#pragma once

// AppleUpdater — Sparkle 2 wrapper that implements `magerie::IUpdater`.
//
// Owns an `SPUStandardUpdaterController` and a private Obj-C delegate that
// forwards Sparkle's `SPUUpdaterDelegate` callbacks into C++ state machine
// transitions. Also handles the macOS Sequoia App Management TCC denial
// case (the helpful "Open Privacy & Security" alert).
//
// main.mm constructs this at launch and installs it with the other platform
// services (runtime/PlatformServices.h). A manual check comes through `CheckForUpdates()` from
// About's Check for Updates button; there is no menu item.

#include "updater/Updater.h"

#include <functional>
#include <mutex>
#include <unordered_map>

#ifdef __OBJC__
@class SPUStandardUpdaterController;
@class MagerieSparkleDelegate;
#else
typedef struct objc_object SPUStandardUpdaterController;
typedef struct objc_object MagerieSparkleDelegate;
#endif

namespace magerie {

class AppleUpdater : public IUpdater {
public:
    AppleUpdater();
    ~AppleUpdater() override;

    // Non-copyable.
    AppleUpdater(const AppleUpdater&) = delete;
    AppleUpdater& operator=(const AppleUpdater&) = delete;

    void CheckForUpdates() override;
    UpdaterState GetState() const override;
    void InstallPendingUpdate() override;
    uint64_t Subscribe(StateCallback callback) override;
    void Unsubscribe(uint64_t id) override;

    // Called by the private Obj-C delegate when Sparkle reports state
    // transitions. Public so the Obj-C side can call without friendship
    // dance; not meant for general callers.
    void OnUpdateFound();
    void OnReadyToInstall(std::function<void()> install);
    void OnNoUpdate();
    void OnCycleFinished();
    void OnAborted();

private:
    void SetState(UpdaterState s);

    SPUStandardUpdaterController* _controller = nullptr;   // strong
    MagerieSparkleDelegate*       _delegate   = nullptr;   // strong

    // Sparkle's block that quits, installs and starts again; set while an
    // update waits. Main thread only, as every delegate call and binding is.
    std::function<void()> _install;

    mutable std::mutex _mu;
    UpdaterState _state = UpdaterState::Idle;
    std::unordered_map<uint64_t, StateCallback> _subscribers;
    uint64_t _nextSubId = 1;
};

} // namespace magerie
