#pragma once

// Updater — abstract surface over the per-platform auto-updater (Sparkle on
// macOS, Velopack on Windows once wired).
//
// Process-level singleton (one auto-updater per app instance) rather than a
// per-App binding state — Sparkle's `SPUStandardUpdaterController` is itself
// a process-wide actor and there's no value in multi-window asymmetry.
//
// State transitions (no "checking" state — entry isn't cleanly observable
// across Sparkle's delegate surface, and the badge UI only cares whether
// there's a pending install. Adding "checking" later is additive):
//
//   Idle  ── updater finds an update ──▶  Downloading
//   Idle  ◀── no update / error / install completes ── (any)
//   Downloading ── download finishes ──▶ Ready
//   Ready ── install triggers, app relaunches ──▶ (process death)
//
// Cross-platform shape: `MakeNullUpdater()` (every method a no-op, state
// always Idle) is the entry point's explicit choice where nothing updates
// the app (test mode, Steam, a build without Sparkle or Velopack). The
// entry point installs the updater with the other platform services
// (runtime/PlatformServices.h).

#include <atomic>
#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <unordered_map>

namespace magerie {

enum class UpdaterState {
    Idle,         // Nothing in flight; user can trigger a check.
    Downloading,  // Update found, fetching DMG/delta in background.
    Ready,        // Download complete, install pending (typically on quit).
};

const char* UpdaterStateToString(UpdaterState s);

class IUpdater {
public:
    virtual ~IUpdater() = default;

    // Kick a check now. Behaves like the user picking "Check for Updates…"
    // from the menu. No-op if the platform updater isn't available.
    virtual void CheckForUpdates() = 0;

    virtual UpdaterState GetState() const = 0;

    // Quit, apply the pending update and start again. The person is asked to
    // save first, and Cancel keeps the app and the update as they were.
    // No-op if state != Ready.
    virtual void InstallPendingUpdate() = 0;

    using StateCallback = std::function<void(UpdaterState)>;

    // Subscribe to state transitions. Callback fires on whichever thread
    // the state change originates from — JS bindings marshal to the main
    // thread themselves. Returns a non-zero id used for Unsubscribe.
    virtual uint64_t Subscribe(StateCallback callback) = 0;

    virtual void Unsubscribe(uint64_t id) = 0;

    // Stop the updater's work and join any worker it runs, while the App and
    // QuickJS that its callbacks reach are still alive. The entry point
    // calls it before tearing the App down; the object itself lives until
    // the process ends (runtime/PlatformServices.h). Idempotent.
    virtual void Shutdown() {}

    // The entry point's last call, after the App is gone: starts the install
    // a confirmed InstallPendingUpdate left for the process's end.
    virtual void InstallOnExit() {}

    // TEST ONLY: "ready" and "idle" put the updater in that state with no
    // download behind it; "installs" answers whether InstallOnExit would
    // install. False where the updater has none of it.
    virtual bool CommandForTests(const std::string& command) { return false; }
};

// The process's updater: the one spelling of PlatformServices' updater.
// Fails loudly before install.
IUpdater& GetUpdater();

// The updater for an entry point where nothing updates the app.
std::unique_ptr<IUpdater> MakeNullUpdater();

} // namespace magerie
