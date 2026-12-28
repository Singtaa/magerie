#pragma once

// WindowsUpdater — Velopack-backed `magerie::IUpdater` impl.
//
// Wraps `Velopack::UpdateManager` (from vendor/vpkc/include/Velopack.hpp)
// and forwards its synchronous check / download / apply API into the
// cross-platform `Idle → Downloading → Ready` state machine. The Mac
// sibling is `AppleUpdater` (Sparkle); shape and lifecycle match.
//
// All Velopack calls run on a dedicated worker thread because they
// block on the network for tens of seconds at worst. State mutations
// follow AppleUpdater's snapshot-then-notify pattern so a subscriber
// can unsubscribe / resubscribe from inside its own callback without
// deadlocking.
//
// Auto-check on construction (matches Sparkle's
// `SPUStandardUpdaterController initWithStartingUpdater:YES` behavior
// — installed apps discover updates without manual user action; JS
// hooks like `UpdateReadyBadge` light up automatically when a new
// release is on R2).
//
// Build-gated on `MAGERIE_VELOPACK`: only compiled when `vendor/vpkc/`
// is present. Without it the `IUpdater` singleton stays on
// `NullUpdater` and `magerie.updater.*` is inert.

#include "updater/Updater.h"

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>

#include <atomic>
#include <condition_variable>
#include <functional>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <thread>
#include <unordered_map>

// Forward-declare instead of including Velopack.hpp publicly — keeps
// vpkc out of headers that don't need it (only WindowsUpdater.cpp
// instantiates Velopack types).
namespace Velopack {
    class UpdateManager;
    struct UpdateInfo;
}

namespace magerie {

class WindowsUpdater : public IUpdater {
public:
    // `window`: the one that asks to save before an install. `live` false
    // (--test): checks nothing, downloads nothing, installs nothing.
    WindowsUpdater(HWND window, bool live);
    ~WindowsUpdater() override;

    WindowsUpdater(const WindowsUpdater&) = delete;
    WindowsUpdater& operator=(const WindowsUpdater&) = delete;

    void CheckForUpdates() override;
    UpdaterState GetState() const override;
    void InstallPendingUpdate() override;
    uint64_t Subscribe(StateCallback callback) override;
    void Unsubscribe(uint64_t id) override;
    void Shutdown() override;
    void InstallOnExit() override;
    bool CommandForTests(const std::string& command) override;

private:
    void WorkerLoop();
    // CheckForUpdates, then DownloadUpdates when there is one: Idle ->
    // Downloading -> Ready.
    void RunCheckCycle();
    // Worker: a Velopack call that waits on the network. False when it failed
    // (logged, state back to Idle) or the app began to quit: return at once.
    bool NetworkCall(const char* name, const std::function<void()>& call);
    // Any thread: a check with no person behind it, on the main thread's next
    // turn, so it reads the sign-in as it is then.
    void PostAutomaticCheck();
    void SetState(UpdaterState s);
    // Main-thread only: recompute _feedUrl from the current sign-in state.
    void RefreshFeedUrl();

    // Worker thread state.
    std::thread _worker;
    std::mutex _queueMu;
    std::condition_variable _queueCv;
    bool _checkAsked = false;
    bool _stop = false;
    bool _onNetwork = false;   // the worker is inside NetworkCall's call

    // Feed URL for the next check, refreshed on the MAIN thread at every
    // check (CheckForUpdates) so the worker never touches
    // Settings. Token-prefixed when an account is linked (A3, see
    // core/updater/FeedToken.h); tokenless otherwise. Guarded by _queueMu.
    std::string _feedUrl;

    // Velopack handle — constructed lazily on first worker tick so a
    // throwing UpdateManager constructor doesn't crash app startup.
    // Reset to nullptr if construction fails so future ticks retry, and
    // whenever the feed URL changes (sign-in/out between checks).
    std::unique_ptr<Velopack::UpdateManager> _manager;
    std::string _managerUrl;

    // Cached UpdateInfo from the most recent successful check, used by
    // InstallOnExit. unique_ptr (not optional) because UpdateInfo
    // is forward-declared here and only fully-defined inside
    // WindowsUpdater.cpp.
    std::unique_ptr<Velopack::UpdateInfo> _pendingUpdate;

    const HWND _window;
    const bool _live;
    // Main thread. Restart was pressed and the windows are being asked; then
    // whether they all agreed, so the update goes in when this process ends.
    bool _askingToClose = false;
    bool _installOnExit = false;

    // Subscriber list + state — serialised by `_mu`. Snapshot-then-
    // notify matches AppleUpdater.
    mutable std::mutex _mu;
    UpdaterState _state = UpdaterState::Idle;
    std::unordered_map<uint64_t, StateCallback> _subscribers;
    uint64_t _nextSubId = 1;
};

} // namespace magerie
