#define WIN32_LEAN_AND_MEAN
#define NOMINMAX

#include "platform/windows/WindowsUpdater.h"

#include "async/MainThreadQueue.h"
#include "dialogs/DialogProvider.h"
#include "platform/windows/WindowsCloseFlow.h"
#include "platform/windows/WindowsInstances.h"
#include "updater/FeedToken.h"
#include "Velopack.hpp"

#include <windows.h>

#include <chrono>
#include <cstdio>
#include <exception>
#include <utility>
#include <vector>

namespace magerie {

namespace {

// R2 base URL Velopack reads `RELEASES` + nupkgs from. Mirrors Mac's
// `SUFeedURL` in `Info.plist.in` — both deployed to `dl.magerie.com`
// via Cloudflare R2, under the paid/ prefix (#615).
// Trailing slash is significant — Velopack appends filenames directly.
constexpr const char* kFeedUrlBase = "https://dl.magerie.com/paid/windows/";

// The Mac's SUScheduledCheckInterval (CMakeLists.txt): hourly.
constexpr std::chrono::hours kCheckInterval{1};

// A3: when an account is linked, embed the session token as a PATH
// prefix (a query string would not survive Velopack joining relative
// filenames onto the base). The dl worker validates it: paid/ needs an
// entitled session. Signed out falls back to the
// tokenless base, which the worker refuses (403) - Velopack's check then
// fails quietly and the in-app sign-in nudge carries the message. MAIN
// THREAD only (Settings).
std::string ComputeFeedUrl() {
    const std::string url = GetUpdateFeedUrl("windows/");
    return url.empty() ? kFeedUrlBase : url;
}

// The artifact marker release-windows.ps1 checks (#813): only a build that
// links vpkc and passes MAGERIE_UPDATES carries the first string; any other
// has no auto-update. Read through a volatile pointer so it is never folded away.
#if MAGERIE_UPDATES
const char* volatile g_updaterMarker = "magerie:updater=velopack";
#else
const char* volatile g_updaterMarker = "magerie:updater=off";
#endif

} // namespace

WindowsUpdater::WindowsUpdater(HWND window, bool live) : _window(window), _live(live) {
    (void)g_updaterMarker[0];
    if (!live) return;
    _worker = std::thread([this]() { WorkerLoop(); });

    // Installed apps find updates without the person asking, as Sparkle does
    // on the Mac: once at launch, then every kCheckInterval (WorkerLoop).
    // The launch check goes through the main queue, not straight from here:
    // WinMain builds the updater before it installs the platform services, so
    // the sign-in cannot be read yet, and a signed-out feed answers 403.
    PostAutomaticCheck();
}

void WindowsUpdater::PostAutomaticCheck() {
    // The object lives until the process ends (runtime/PlatformServices.h).
    MainThreadQueue::Post([this]() {
        // An update already found keeps its card; it installs first.
        if (GetState() == UpdaterState::Idle) CheckForUpdates();
    });
}

WindowsUpdater::~WindowsUpdater() {
    Shutdown();
    if (_worker.joinable()) _worker.join();
}

void WindowsUpdater::Shutdown() {
    {
        std::lock_guard<std::mutex> lk(_queueMu);
        _stop = true;
        // Velopack cannot be interrupted: waiting would keep the process
        // running, its window gone, for the rest of a download, or for as
        // long as a feed does not answer. The worker ends with the process
        // instead; NetworkCall sees _stop first, so it touches nothing but
        // this object, which is never freed.
        if (_onNetwork) return;
    }
    _queueCv.notify_all();
    if (_worker.joinable()) _worker.join();
}

void WindowsUpdater::CheckForUpdates() {
    // An update about to go in needs no check, and _manager must stay free.
    if (!_live || _installOnExit) return;
    // Called on the main thread (JS binding), so this is the safe place
    // to re-read the token — a sign-in since the last check lands here.
    RefreshFeedUrl();
    {
        std::lock_guard<std::mutex> lk(_queueMu);
        _checkAsked = true;
    }
    _queueCv.notify_one();
}

void WindowsUpdater::RefreshFeedUrl() {
    std::string url = ComputeFeedUrl();
    std::lock_guard<std::mutex> lk(_queueMu);
    _feedUrl = std::move(url);
}

UpdaterState WindowsUpdater::GetState() const {
    std::lock_guard<std::mutex> lk(_mu);
    return _state;
}

static void SayWhyNot(HWND window, OthersClosed others) {
    AlertOptions alert;
    alert.title = "Update not installed";
    alert.message = others == OthersClosed::AgentWork
        ? "An AI agent has unsaved changes on a board of its own. Let it finish, then restart again."
        : "Another Magerie window isn't responding. Close it, then restart again.";
    alert.buttons = {"OK"};
    alert.parentWindow = window;
    GetDialogs().ShowAlert(alert, [](int) {});
}

void WindowsUpdater::InstallPendingUpdate() {
    if (_askingToClose) return ShowAwaitedWindow();
    if (GetState() != UpdaterState::Ready) return;
    // Nothing is started here: Update.exe kills what still runs from the
    // install folder, and waits only 60 s for this process, less than a
    // question may stay open. The object lives until the process ends.
    _askingToClose = true;
    const auto answered = [this](bool closing) {
        _askingToClose = false;
        _installOnExit = closing;
    };
    CloseOtherWindows(_window, [this, answered](OthersClosed others) {
        if (others == OthersClosed::Yes) return RequestClose(_window, answered);
        answered(false);
        if (others != OthersClosed::KeptOpen) SayWhyNot(_window, others);
    });
}

void WindowsUpdater::InstallOnExit() {
    if (!_installOnExit) return;
    // Not joined: the worker still holds _manager in a call (Shutdown). The
    // next start installs what is downloaded.
    // Nor with one opened since the others closed: it would be killed.
    if (_worker.joinable() || !_manager || !_pendingUpdate || OthersHoldWork()) {
        std::fprintf(stderr, "[WindowsUpdater] the update was not started at exit\n");
        return;
    }
    try {
        // Update.exe waits for this process to end, installs, starts Magerie.
        _manager->WaitExitThenApplyUpdates(*_pendingUpdate);
    } catch (const std::exception& e) {
        std::fprintf(stderr, "[WindowsUpdater] WaitExitThenApplyUpdates failed: %s\n", WithoutFeedToken(e.what()).c_str());
    }
}

bool WindowsUpdater::CommandForTests(const std::string& command) {
    if (_live) return false;
    if (command == "installs") return _installOnExit;
    if (command != "ready" && command != "idle") return false;
    _installOnExit = false;
    SetState(command == "ready" ? UpdaterState::Ready : UpdaterState::Idle);
    return true;
}

uint64_t WindowsUpdater::Subscribe(StateCallback callback) {
    std::lock_guard<std::mutex> lk(_mu);
    uint64_t id = _nextSubId++;
    _subscribers[id] = std::move(callback);
    return id;
}

void WindowsUpdater::Unsubscribe(uint64_t id) {
    std::lock_guard<std::mutex> lk(_mu);
    _subscribers.erase(id);
}

void WindowsUpdater::WorkerLoop() {
    for (;;) {
        std::string feedUrl;
        {
            std::unique_lock<std::mutex> lk(_queueMu);
            if (!_queueCv.wait_for(lk, kCheckInterval, [this]() { return _stop || _checkAsked; })) {
                lk.unlock();
                PostAutomaticCheck();
                continue;
            }
            if (_stop) return;
            _checkAsked = false;
            feedUrl = _feedUrl;
        }

        // A sign-in/out between checks changes the feed URL; drop the
        // stale manager so it reconstructs against the current one.
        if (_manager && _managerUrl != feedUrl) {
            _manager.reset();
        }

        // Lazy `UpdateManager` construction: a Velopack constructor that
        // throws (bad URL, locator failure, missing install metadata
        // because we're running out of build/Release/ instead of an
        // installed location) would otherwise kill the worker on first
        // tick. Re-attempt construction each loop so a transient init
        // failure doesn't permanently disable updates.
        if (!_manager) {
            try {
                _manager = std::make_unique<Velopack::UpdateManager>(feedUrl);
                _managerUrl = feedUrl;
            } catch (const std::exception& e) {
                std::fprintf(stderr,
                    "[WindowsUpdater] UpdateManager construction failed: %s\n",
                    WithoutFeedToken(e.what()).c_str());
                _manager.reset();
                continue;
            }
        }

        RunCheckCycle();
    }
}

bool WindowsUpdater::NetworkCall(const char* name, const std::function<void()>& call) {
    {
        std::lock_guard<std::mutex> lk(_queueMu);
        if (_stop) return false;
        _onNetwork = true;
    }
    std::optional<std::string> error;
    try {
        call();
    } catch (const std::exception& e) {
        error = e.what();
    }
    {
        std::lock_guard<std::mutex> lk(_queueMu);
        _onNetwork = false;
        if (_stop) return false;
    }
    if (error) {
        std::fprintf(stderr, "[WindowsUpdater] %s failed: %s\n", name, WithoutFeedToken(*error).c_str());
        SetState(UpdaterState::Idle);
        return false;
    }
    return true;
}

void WindowsUpdater::RunCheckCycle() {
    // The check step itself is fast (one HTTP GET of RELEASES). We
    // optimistically move to `Downloading` only after CheckForUpdates
    // reports a hit, so a quick "no update available" return doesn't
    // briefly flash the badge.
    std::optional<Velopack::UpdateInfo> updInfo;
    if (!NetworkCall("CheckForUpdates", [&]() { updInfo = _manager->CheckForUpdates(); })) return;

    if (!updInfo.has_value()) {
        SetState(UpdaterState::Idle);
        return;
    }

    SetState(UpdaterState::Downloading);

    if (!NetworkCall("DownloadUpdates", [&]() { _manager->DownloadUpdates(updInfo.value()); })) return;

    // Stash the UpdateInfo so InstallOnExit has the asset to apply.
    _pendingUpdate = std::make_unique<Velopack::UpdateInfo>(std::move(updInfo.value()));
    SetState(UpdaterState::Ready);
}

void WindowsUpdater::SetState(UpdaterState s) {
    // Snapshot subscribers under the lock, invoke without. Lets a
    // subscriber unsubscribe / resubscribe from inside its callback
    // without deadlocking; matches AppleUpdater.
    std::vector<StateCallback> snapshot;
    {
        std::lock_guard<std::mutex> lk(_mu);
        if (_state == s) return;
        _state = s;
        snapshot.reserve(_subscribers.size());
        for (auto& kv : _subscribers) snapshot.push_back(kv.second);
    }
    for (auto& cb : snapshot) cb(s);
}

} // namespace magerie
