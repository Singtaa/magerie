// GPL-3.0 (LICENSE) with added permissions: LICENSE-EXCEPTION.md
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#ifndef UNICODE
#define UNICODE
#endif
#ifndef _UNICODE
#define _UNICODE
#endif

#include <windows.h>
#include <windowsx.h>
#include <shellapi.h>
#include <timeapi.h>     // timeBeginPeriod / timeEndPeriod

#include "platform/windows/D2DRenderer.h"
#include "os/WinString.h"
#include "os/Process.h"
#include "platform/windows/WindowsCloseFlow.h"
#include "platform/windows/DirectWriteEngine.h"
#include "platform/windows/WindowsFileSystem.h"
#include "platform/windows/WindowsDialogs.h"    // AnswerNextSavePanel (dev/test "answerSave" / "saveAs" document commands)
#include "platform/windows/WindowsVideoEngine.h"  // test-only video output seams (WM_MAGERIE_TEST_INPUT)
#include "platform/windows/WindowsFrameLoop.h"
#include "platform/windows/WindowsHeadlessHost.h"
#include "platform/windows/WindowsInstances.h"
#include "platform/windows/WindowsKeyboard.h"
#include "platform/windows/WindowsPointer.h"
#include "platform/windows/WindowsTestInput.h"
#include "platform/windows/WindowsStdioDrain.h"
#include "platform/windows/WindowsTestLog.h"
#include "platform/windows/WindowsWindow.h"
#include "platform/windows/WindowsWindowCapture.h"
#include "platform/windows/WintabInput.h"          // Wintab pens with Windows Ink off (#898)
#include "platform/windows/resource.h"
#include "app/App.h"
#include "runtime/TestConfig.h"
#include "runtime/AgentRuntimeFile.h"   // NoteFocused on WM_SETFOCUS (agent plan item 24)
#include "scripting/ScriptLoader.h"
#include "scripting/bindings/ElementBindings.h"  // DispatchMenuCommand (fixed File shortcuts)
#include "input/KeyboardEvent.h"
#include "input/PointerEvent.h"
#include "elements/TextInputElement.h"  // IME composition target (#168)
#include "fs/FileSystem.h"
#include "runtime/PlatformServices.h"
#include "runtime/MainLoop.h"
#include "updater/Updater.h"

#include "platform/windows/WindowsOnnxRuntime.h"
#include "platform/windows/WindowsClipboard.h"
#include "platform/windows/WindowsCommandPath.h"   // the magerie command on the user PATH (install hooks, Steam first launch)
#include "clipboard/ClipboardTestMode.h"
#include "platform/windows/WindowsWebpageRenderer.h"
#include "voice/SpeechEngine.h"
#include "platform/windows/WindowsSpeechEngine.h"
#include "voice/VoiceWindow.h"
#include "platform/windows/WindowsWebVideoPlayer.h"
#include "platform/windows/WindowsVideoEngine.h"
#include "platform/windows/ConPty.h"
#include "inference/InferenceRuntime.h"
// Only the updater depends on Velopack: a build without vendor/vpkc (the
// Steam channel, or a clone without it) still needs everything above.
#if MAGERIE_VELOPACK
#include "platform/windows/WindowsUpdater.h"
#include "Velopack.hpp"
#endif

#include <cmath>
#include <algorithm>
#include <cctype>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <map>
#include <memory>
#include <string>
#include <vector>
#include <iostream>

using namespace magerie;

// Globals
static std::unique_ptr<D2DRenderer> g_renderer;
static std::unique_ptr<DirectWriteEngine> g_textEngine;
static std::unique_ptr<App> g_app;

static bool g_inSizeMove = false;  // Track if we're in a resize/move operation
// The OS main queue (mainloop::SetOSMainQueuePost): a work item rides a message
// posted to the window and runs in WindowProc, the Win32 counterpart of the
// Mac's main dispatch queue. lParam owns a heap std::function<void()>; the
// procedure runs and deletes it in every mode (a modal loop dispatches it
// too). Posted from any thread; ones still queued at exit are deleted unrun.
// A window message, not a thread message, for the same modal-loop reason.
static constexpr UINT WM_MAGERIE_RUN_POSTED = WM_APP + 0x768;
// Closes the OS main queue: unregistered first, so no new post starts, then
// every item still queued deleted unrun. Runs at WM_DESTROY (a destroyed
// window's posts are flushed without reaching WindowProc) and at the top of
// shutdown; the second call finds nothing. An item already on its pool
// thread either finds the window gone and frees itself, or lands just
// before the window goes and is dropped with it at exit, unrun either way.
static void CloseOSMainQueue(HWND hwnd) {
    magerie::mainloop::SetOSMainQueuePost(nullptr);
    MSG m;
    while (::PeekMessageW(&m, hwnd, WM_MAGERIE_RUN_POSTED, WM_MAGERIE_RUN_POSTED, PM_REMOVE)) {
        delete reinterpret_cast<std::function<void()>*>(m.lParam);
    }
}
static int g_testExitCode = 0;     // Exit code for test mode
static std::string g_initialDocumentPath;  // Positional .mage argv — Finder-open twin
static HWND g_hwnd = nullptr;      // Window handle for exit callback
static magerie::WindowsWebVideoPlayer* g_webVideoPlayer = nullptr;  // owned by the App


static void HandleTestInputMessage(HWND hwnd, WPARAM op, LPARAM lParam) {
    if (magerie::HandlePointerTestInput(hwnd, op, lParam)) return;
    switch (op) {
        case kTestInputReset: {
            magerie::SetVideoOutputDeviceMissingForTests(false);
            magerie::ForgetTestKeysHeld();
            BYTE keys[256];
            if (GetKeyboardState(keys)) {
                for (BYTE& k : keys) k &= ~0x80;
                SetKeyboardState(keys);
            }
            // A test that pressed and never sent the button's up left this
            // window holding the mouse capture (WM_LBUTTONDOWN's SetCapture),
            // and DefWindowProc drops a posted SC_CLOSE while it is held: the
            // next file's close never became WM_CLOSE (#1281). Released only
            // when this window holds it; ReleaseCapture sends the real
            // WM_CAPTURECHANGED, which ends any pointer capture JS holds.
            if (::GetCapture() == hwnd) ::ReleaseCapture();
            break;
        }
        case kTestKeyStateFromOS:
        case kTestKeyState: {
            BYTE keys[256];
            if (GetKeyboardState(keys)) {
                const BYTE vk = static_cast<BYTE>(lParam & 0xFF);
                // The test holds it; the OS's sync does not (the test senders pin it away).
                if (op == kTestKeyState) magerie::NoteTestKeyHeld(vk, ((lParam >> 8) & 1) != 0);
                keys[vk] = ((lParam >> 8) & 1) ? 0x80 : 0;
                SetKeyboardState(keys);
            }
            break;
        }
        case kTestKeySyncAfterPin:
            magerie::ArmTestKeySyncAfterPin(static_cast<int>(lParam & 0xFF), ((lParam >> 8) & 1) != 0);
            break;
        case kTestVideoOutputLost:
            magerie::InvalidateVideoOutputsForTests();
            break;
        case kTestVideoOutputDevice:
            magerie::SetVideoOutputDeviceMissingForTests(lParam == 0);
            break;
        case kTestTextScale:
            if (g_textEngine) g_textEngine->SetTextScaleOverride(static_cast<int>(lParam));
            break;
        case kTestHoldBackBuffer:
            if (g_renderer) g_renderer->HoldBackBufferForTests(lParam != 0);
            break;
        case kTestWebVideoRendererExit:
            if (g_webVideoPlayer) g_webVideoPlayer->EndProcessesForTests(false);
            break;
        case kTestWebVideoGpuExit:
            if (g_webVideoPlayer) g_webVideoPlayer->EndProcessesForTests(true);
            break;
        case kTestWebVideoLagPinStart:
            if (g_webVideoPlayer && g_renderer) {
                g_renderer->SetPresentObserverForTests([](unsigned count, IDXGISwapChain* sc) {
                    if (g_webVideoPlayer) g_webVideoPlayer->OnPresentForTests(count, sc);
                });
                g_webVideoPlayer->StartLagPinForTests(static_cast<int>(lParam));
            }
            break;
        case kTestWebVideoLagPinReport:
            if (g_renderer) g_renderer->SetPresentObserverForTests(nullptr);
            if (g_webVideoPlayer) g_webVideoPlayer->ReportLagPinForTests();
            break;
        case kTestWebVideoScale:
            if (g_webVideoPlayer) g_webVideoPlayer->SetScaleForTests(static_cast<float>(lParam) / 100.0f);
            magerie::MarkFrameDirty();
            break;
        case kTestWebVideoPlacementReport:
            if (g_webVideoPlayer) g_webVideoPlayer->ReportPlacementForTests();
            break;
        default:
            break;
    }
}

LRESULT CALLBACK WindowProc(HWND hwnd, UINT uMsg, WPARAM wParam, LPARAM lParam) {
    App* app = g_app.get();
    LRESULT instanceResult = 0;
    if (magerie::HandleInstanceMessage(hwnd, uMsg, wParam, lParam, &instanceResult)) return instanceResult;

    switch (uMsg) {
        case WM_CREATE:
            return 0;

        case WM_CLOSE:
        case WM_QUERYENDSESSION:
        case WM_ENDSESSION:
        case WM_TIMER: {
            LRESULT result = 0;
            if (magerie::HandleCloseMessage(hwnd, app, uMsg, wParam, lParam, &result)) return result;
            break;
        }

        // System sleep and wake reach the App (video sessions pause, #762),
        // the twin of the macOS window's NSWorkspace observers. A resume can
        // arrive twice (PBT_APMRESUMEAUTOMATIC always, PBT_APMRESUMESUSPEND
        // too when a person woke the machine); App::OnSystemWake is
        // idempotent. RegisterSuspendResumeNotification (wWinMain) brings
        // the same messages on Modern Standby machines.
        case WM_POWERBROADCAST: {
            if (app) {
                if (wParam == PBT_APMSUSPEND) app->OnSystemSleep();
                else if (wParam == PBT_APMRESUMEAUTOMATIC || wParam == PBT_APMRESUMESUSPEND) app->OnSystemWake();
            }
            magerie::VsyncPowerBroadcast(hwnd, wParam, lParam);
            return TRUE;
        }

        case WM_DESTROY:
            magerie::wintab::Close();
            CloseOSMainQueue(hwnd);
            PostQuitMessage(0);
            return 0;

        case WM_DISPLAYCHANGE:
            // A display mode changed (refresh rate, resolution, a monitor
            // added or removed): the vsync clock rebinds to the window's
            // display now, not only when the window changes monitors.
            magerie::RebindVsyncSource(hwnd);
            return 0;

        case WM_SIZE: {
            int width = LOWORD(lParam);
            int height = HIWORD(lParam);

            if (width > 0 && height > 0 && g_renderer) {
                // Resize renderer with physical pixels
                g_renderer->Resize(width, height);

                if (app) {
                    // App/layout gets logical pixels
                    UINT dpi = GetDpiForWindow(hwnd);
                    float dpiScale = dpi / 96.0f;
                    app->SetBackingScale(dpiScale);
                    app->SetWindowSize(static_cast<int>(width / dpiScale), static_cast<int>(height / dpiScale));
                    app->NoteWindowEvent();

                    // Force render during resize for realtime feedback
                    if (g_inSizeMove) {
                        app->Update();
                        app->Render();
                    }
                }
                magerie::MarkFrameDirty();
            }
            return 0;
        }

        case WM_MOUSELEAVE:
            if (g_webVideoPlayer) g_webVideoPlayer->HandleMouse(uMsg, wParam, lParam);
            return 0;

        case WM_ENTERSIZEMOVE:
            g_inSizeMove = true;
            return 0;

        case WM_EXITSIZEMOVE:
            g_inSizeMove = false;
            magerie::MarkFrameDirty();
            return 0;

        case WM_POINTERDOWN:
        case WM_POINTERUPDATE:
        case WM_POINTERUP:
        case WM_POINTERLEAVE:
        case magerie::wintab::kMsgPacket:
        case magerie::wintab::kMsgProximity:
        case WM_ACTIVATE:
        case WM_MOUSEMOVE:
        case WM_LBUTTONDOWN:
        case WM_LBUTTONUP:
        case WM_RBUTTONDOWN:
        case WM_RBUTTONUP:
        case WM_MBUTTONDOWN:
        case WM_MBUTTONUP:
        case WM_MOUSEWHEEL:
        case WM_MOUSEHWHEEL: {
            if (uMsg == WM_ACTIVATE) magerie::NoteTestWindowActivated(hwnd, wParam, lParam);
            // A video player's own strip, a press it holds, or fullscreen.
            if (uMsg != WM_POINTERDOWN && uMsg != WM_POINTERUPDATE && uMsg != WM_POINTERUP && uMsg != WM_POINTERLEAVE
                && uMsg != magerie::wintab::kMsgPacket && uMsg != magerie::wintab::kMsgProximity && uMsg != WM_ACTIVATE
                && g_webVideoPlayer && g_webVideoPlayer->HandleMouse(uMsg, wParam, lParam)) {
                return 0;
            }
            LRESULT result = 0;
            if (magerie::HandlePointerMessage(hwnd, app, uMsg, wParam, lParam, &result)) return result;
            break;
        }

        case WM_KEYDOWN:
        case WM_SYSKEYDOWN:
        case WM_KEYUP:
        case WM_SYSKEYUP:
        case WM_CHAR:
        case WM_IME_SETCONTEXT:
        case WM_IME_STARTCOMPOSITION:
        case WM_IME_COMPOSITION:
        case WM_IME_ENDCOMPOSITION: {
            if (g_webVideoPlayer && g_webVideoPlayer->HandleKey(uMsg, wParam))
                return (uMsg == WM_SYSKEYDOWN || uMsg == WM_SYSKEYUP) ? DefWindowProcW(hwnd, uMsg, wParam, lParam) : 0;
            LRESULT result = 0;
            if (magerie::HandleKeyboardMessage(hwnd, app, uMsg, wParam, lParam, &result)) return result;
            break;
        }

        case WM_PAINT: {
            PAINTSTRUCT ps;
            BeginPaint(hwnd, &ps);
            // Rendering is done in main loop
            EndPaint(hwnd, &ps);
            return 0;
        }

        case WM_ERASEBKGND:
            return 1; // Prevent background erase

        case WM_SETTINGCHANGE: {
            if (app) {
                app->RefreshFontScale();
            }
            return 0;
        }

        case WM_KILLFOCUS: {
            magerie::PointerContactLost();
            // Window lost keyboard focus (alt+tab, modal, etc.). Any pointer capture
            // we held is no longer reliable — fire LostCapture on the captured element.
            // Also reset modifier state — a release in another app won't reach us, so
            // without this we stay stuck in (e.g.) Alt-held mode after the user
            // switches away with Alt down and releases it elsewhere. Keys still down
            // are released the same way (#767 W7): a Space held through Alt+Tab
            // otherwise stayed held, and the next press on the board panned.
            if (app) app->OnWindowFocus(false);
            if (app) app->NotifyPointerCaptureLost();
            magerie::ReleaseHeldKeys(app);
            return 0;
        }

        case WM_MAGERIE_TEST_INPUT: {
            if (!g_testConfig.testMode) break;
            HandleTestInputMessage(hwnd, wParam, lParam);
            return 0;
        }

        case WM_MAGERIE_RUN_POSTED: {
            std::unique_ptr<std::function<void()>> fn(reinterpret_cast<std::function<void()>*>(lParam));
            if (fn && *fn) (*fn)();
            return 0;
        }

        case WM_SETFOCUS: {
            // The instance the user touched last is the one a CLI outside the
            // app picks when several run (agent plan item 24).
            AgentRuntimeFile::NoteFocused(app);
            // Window regained focus — re-seed modifier state from the OS.
            // GetKeyState reflects current global state regardless of which app
            // owns focus, so this catches an Alt-already-held case on return.
            if (app) {
                app->OnWindowFocus(true);
                app->OnModifierChanged(magerie::ModifiersNow());
            }
            return 0;
        }

        case WM_CAPTURECHANGED: {
            // OS-level pointer capture was stolen (Windows own notification).
            magerie::PointerContactLost();
            if (app) {
                app->NotifyPointerCaptureLost();
            }
            return 0;
        }

        case WM_NCCALCSIZE:
        case WM_NCHITTEST:
        case WM_DPICHANGED:
        case WM_GETMINMAXINFO:
        case WM_DROPFILES:
        case WM_SETCURSOR: {
            if (uMsg == WM_SETCURSOR && LOWORD(lParam) == HTCLIENT && g_webVideoPlayer && g_webVideoPlayer->HandleSetCursor()) return TRUE;
            LRESULT result = 0;
            if (magerie::HandleWindowMessage(hwnd, app, uMsg, wParam, lParam, &result)) return result;
            break;
        }

        default:
            return DefWindowProc(hwnd, uMsg, wParam, lParam);
    }

    // Any case that `break`s out of the switch (rather than returning) means
    // "let the OS handle this message normally" — WM_NCCALCSIZE / WM_NCHITTEST
    // in native-chrome mode, and WM_CLOSE once the save prompt has been
    // resolved (DefWindowProc(WM_CLOSE) calls DestroyWindow). Falling off the
    // end of the function instead returns an undefined value (the prior
    // C4715), so funnel every break here.
    return DefWindowProc(hwnd, uMsg, wParam, lParam);
}

// File > New Window's twin. One window per process here, so another process;
// it inherits the environment, so a dev launch's settings carry over.
// `path`, when given, is the file it opens (a .mage, or a .mgr as a
// replay), as a double-click hands it over. `adopt`, when given, is a baked
// board the new window takes as its own (a replay's Continue from here): the
// queue openNewAdopting fills is this process's, so the path goes on the new
// process's command line and it queues it again at launch.
static bool LaunchNewWindow(const std::string& path = "", const std::string& adopt = "") {
    std::wstring exe(MAX_PATH, L'\0');
    for (;;) {
        const DWORD n = GetModuleFileNameW(nullptr, exe.data(), static_cast<DWORD>(exe.size()));
        if (n == 0) return false;
        if (n < exe.size()) { exe.resize(n); break; }
        exe.resize(exe.size() * 2);
    }
    std::wstring commandLine = L"\"" + exe + L"\"";
    // Before the document: the launch parse stops at the first one.
    if (!adopt.empty()) commandLine += L" \"--adopt=" + os::Utf8ToWide(adopt) + L"\"";
    if (!path.empty()) commandLine += L" \"" + os::Utf8ToWide(path) + L"\"";
    STARTUPINFOW si{};
    si.cb = sizeof(si);
    PROCESS_INFORMATION pi{};
    if (!CreateProcessW(exe.c_str(), commandLine.data(), nullptr, nullptr, FALSE, 0, nullptr, nullptr, &si, &pi)) {
        fprintf(stderr, "[window] could not start a new window: %lu\n", GetLastError());
        return false;
    }
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
    return true;
}

// The process's platform services (#926 A13), before the App. Allocated here
// and never deleted, so they outlive the App, every static destructor and
// atexit handler (runtime/PlatformServices.h). The Velopack updater checks
// nothing in test mode, is skipped headless (an agent's board; the windowed
// app updates the install they share, as on the Mac), and absent without a vendored vpkc
// (MAGERIE_VELOPACK): NullUpdater is then the explicit choice, and
// `magerie.updater.*` is inert.
static void InstallWindowsPlatformServices() {
    PlatformServices services;
    services.fileSystem = new WindowsFileSystem();
    services.dialogs = MakeWindowsDialogProvider().release();
    // Under --test the clipboard is process-local (#590): the Win32 clipboard
    // is machine-global, so parallel shards would clobber each other
    // (clipboard_testmode::Enabled has the one opt-out).
    services.clipboard = clipboard_testmode::Enabled() ? MakeTestModeClipboard().release() : new WindowsClipboard();
    services.webpage = new WindowsWebpageRenderer();
#if MAGERIE_SHERPA_ONNX
    services.speech = MakeWindowsSpeechEngine().release();
#else
    services.speech = MakeNullSpeechEngine("Voice Notes is not in this build.").release();  // no vendored sherpa-onnx
#endif
    services.voiceWindow = MakeNullVoiceWindow("Talking over another app's window is on the Mac only for now.").release();
    services.createVideoEngine = &MakeWindowsVideoEngine;
    services.createTerminalEngine = &MakeConPtyTerminalEngine;
    // A headless host runs (WindowsHeadlessHost.h), but there is no video
    // file writer for a background export's child yet.
    services.headlessExport = false;
#if MAGERIE_ONNX_DML
    services.inference = MakeOnnxInferenceRuntime().release();
#else
    services.inference = MakeNullInferenceRuntime().release();  // no vendored ONNX Runtime: AI nodes stay gated
#endif
    services.updater = MakeNullUpdater().release();
#if MAGERIE_VELOPACK
    // Only our release lanes build with MAGERIE_UPDATES. The tests still run the class; it checks nothing there.
    if ((MAGERIE_UPDATES || g_testConfig.testMode) && !g_testConfig.HeadlessApp()) services.updater = new WindowsUpdater(g_hwnd, !g_testConfig.testMode);
#endif
    InstallPlatformServices(services);
}

// The JS bundle beside the exe, or in the checkout's js\dist (an explicit
// --test=<path> wins, as main.mm's SetScriptPath(testPath) does). Empty when
// none is found; `searched` gets every path tried.
static std::string FindBundlePath(std::vector<std::filesystem::path>* searched) {
    wchar_t exePath[MAX_PATH];
    GetModuleFileNameW(nullptr, exePath, MAX_PATH);
    std::filesystem::path exeDir = std::filesystem::path(exePath).parent_path();

    // Choose bundle name based on test mode
    std::string bundleName = g_testConfig.testMode ? "test-bundle.js" : "bundle.js";

    // Search for bundle
    std::vector<std::filesystem::path> searchPaths = {
        exeDir / "Resources" / bundleName,
        exeDir / bundleName,
        exeDir.parent_path() / "js" / "dist" / bundleName,
        exeDir.parent_path().parent_path() / "js" / "dist" / bundleName,
    };
    // Debug mode (a Debug build, or -Dev's MAGERIE_HOT_RELOAD) runs the
    // watcher's js/dist first, as ScriptLoader's own search does: hot reload
    // watches the path loaded, and the watcher writes only js/dist.
    if (ScriptLoader::IsDebugMode() && !g_testConfig.testMode) {
        std::rotate(searchPaths.begin(), searchPaths.begin() + 2, searchPaths.end());
    }
    if (searched) *searched = searchPaths;

    // An explicit --test=<path> wins over the bundle search. This is what
    // make-fixture's headless bake (`--test=<fixtures-bundle> --headless`)
    // and the parallel shard bundles rely on; without it the engine silently
    // runs Resources/test-bundle.js instead of the requested bundle. Each
    // shard also names its own log (--test-log=, above).
    if (g_testConfig.testMode && !g_testConfig.testPath.empty()) return g_testConfig.testPath;
    for (const auto& path : searchPaths) {
        if (std::filesystem::exists(path)) return path.string();
    }
    return "";
}

#if MAGERIE_VELOPACK
// Velopack's install hooks put the magerie command on the user PATH and take
// it away again (WindowsCommandPath.h). Each runs in a process of its own
// that exits after it, within Velopack's 30 s.
static void OnInstalledHook(void*, const char*) {
    magerie::windows::AddCommandDirToUserPath(magerie::windows::CommandDirOfThisApp());
}
static void OnUninstallHook(void*, const char*) {
    magerie::windows::RemoveCommandDirFromUserPath(magerie::windows::CommandDirOfThisApp());
}
#endif

int WINAPI wWinMain(HINSTANCE hInstance, HINSTANCE, PWSTR pCmdLine, int nCmdShow) {
#if MAGERIE_VELOPACK
    // Velopack startup hook. Must be the first thing in `wWinMain`.
    // Detects Setup.exe's `--veloapp-{install,uninstall,obsolete}`
    // arguments and fast-exits the process when present (otherwise
    // Velopack reports "application install hook failed" mid-install
    // because the unrecognized flag would otherwise cause normal
    // startup to proceed). Soft hooks (`--veloapp-firstrun`,
    // `--veloapp-updated`, `--veloapp-restarted`) fall through to
    // normal startup; the `OnFirstRun` / `OnRestarted` builder
    // methods could hang "what's new" UI off of them in the future.
    // After install and after update the command folder goes on the user
    // PATH (an install from before this hook gets it on its next update);
    // before uninstall it comes off.
    // An update already downloaded goes in at this start, unless another
    // Magerie of this install runs: Update.exe would kill it (#1512).
    const bool alone = !magerie::JoinInstall();
    Velopack::VelopackApp::Build()
        .SetAutoApplyOnStartup(alone)
        .OnAfterInstall(&OnInstalledHook)
        .OnAfterUpdate(&OnInstalledHook)
        .OnBeforeUninstall(&OnUninstallHook)
        .Run();
#endif

    // A sibling shard's hidden test window and nothing else, for the
    // foreground hand-back probe (_foregroundHandBackForTests("siblings")).
    if (pCmdLine && ::wcsstr(pCmdLine, magerie::kSiblingTestWindowArg)) return magerie::RunSiblingTestWindow(hInstance);

    // Enable Per-Monitor DPI awareness for crisp rendering on high-DPI displays
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);

    // Where stdout/stderr go (#1079). A launcher that redirected them (a file
    // or a pipe: Start-Process -RedirectStandardError, `2>log.txt`) keeps
    // them. .\run.ps1 (MAGERIE_STDERR_TO_CONSOLE=1) attaches its terminal, as
    // the Mac's stdio inherits the launcher's. Every other launch (Explorer,
    // a shortcut, the live session's relaunch from a hidden console, a hand
    // launch) writes the session log once test mode is known, below: a
    // GUI-subsystem process's output otherwise goes nowhere, or into a
    // console nobody sees.
    const char* toConsoleEnv = std::getenv("MAGERIE_STDERR_TO_CONSOLE");
    const bool toConsole = toConsoleEnv && std::string(toConsoleEnv) == "1";
    const bool stderrRedirected = [] {
        HANDLE h = GetStdHandle(STD_ERROR_HANDLE);
        if (!h || h == INVALID_HANDLE_VALUE) return false;
        const DWORD type = GetFileType(h);
        return type == FILE_TYPE_DISK || type == FILE_TYPE_PIPE;
    }();
    // A launcher's own destination (a file or a pipe: Start-Process
    // -RedirectStandardError, `Magerie.exe 2>log.txt`) is kept; re-wiring one
    // to CONOUT$ swallows the redirect (MAGERIE_FRAME_LOG captures came back
    // empty). The console is claimed only for a stream with no destination
    // (none, or the inherited console of a plain `.\run.ps1`). A pipe or a
    // console is written through a drain thread, never from here (#914):
    // either can stop taking writes, and the UI thread would stop with it.
    magerie::RouteStdioThroughDrains(toConsole && AttachConsole(ATTACH_PARENT_PROCESS));

    // MAGERIE_STDIO_FLOOD_FOR_TESTS=<KB>: write that much to stdout and to
    // stderr from this, the UI thread, for the golden path's check that a
    // stream nobody reads never blocks the window (#914). Off by default.
    if (const char* flood = std::getenv("MAGERIE_STDIO_FLOOD_FOR_TESTS"); flood && _fileno(stdout) >= 0 && _fileno(stderr) >= 0) {
        const long kb = std::strtol(flood, nullptr, 10);
        const std::string line = "[stdio-flood] " + std::string(85, 'x') + "\n";   // 100 bytes
        for (long i = 0; kb > 0 && i < kb * 1024 / static_cast<long>(line.size()); i++) {
            fputs(line.c_str(), stdout);
            fputs(line.c_str(), stderr);
        }
        fflush(stdout);
    }

    // Parse command line arguments for test mode
    int argc;
    LPWSTR* argvW = CommandLineToArgvW(GetCommandLineW(), &argc);
    if (argvW) {
        // Convert wide strings to narrow for TestConfig::Parse
        std::vector<std::string> argsStorage;
        std::vector<const char*> argv;
        for (int i = 0; i < argc; i++) {
            argsStorage.push_back(os::WideToUtf8(argvW[i]));
        }
        for (const auto& arg : argsStorage) {
            argv.push_back(arg.c_str());
        }
        g_testConfig = TestConfig::Parse(argc, argv.data());
        // This platform has a headless host: --headless outside --test runs
        // the app with no window (WindowsHeadlessHost.h).
        g_testConfig.headlessHost = g_testConfig.headless && !g_testConfig.testMode;
        // A background export's child runs only on a headless host with a
        // video file writer, which Windows has none of yet
        // (WindowsVideoFileWriter.cpp is the stub): never here, and never as
        // a person's windowed instance.
        if (!g_testConfig.exportJob.empty()) {
            std::fprintf(stderr, "Magerie: --export-job needs a video file writer, which this platform does not have yet\n");
            return 2;
        }
        // A headless app held by its launcher's pipe, with no pipe (run by
        // hand from a shell): no launcher could end it. Refused before
        // anything starts: no host, no App, no agent server, no runtime file
        // (#1286, main.mm's twin).
        if (g_testConfig.WatchesParent() && !os::StdinIsPipe()) {
            std::fprintf(stderr, "Magerie: --parent-pipe runs only with its launcher's pipe on stdin\n");
            return 2;
        }
        // A positional .mage argument (or a .mgr, a take, which opens as a
        // replay) is a document to open: the Windows twin of macOS
        // Finder-open (MagerieDocument.mm). Stashed here and handed to App
        // before JS init so getInitialFilePath() sees it. This is also the
        // path "Open with Magerie" / a file association delivers a
        // double-clicked document through (argv[1]), and the one another
        // window's openFile launches with.
        for (int i = 1; i < static_cast<int>(argsStorage.size()); i++) {
            const std::string& a = argsStorage[i];
            // --adopt=<archive>: the board another window's Continue from
            // here baked for this one (LaunchNewWindow); App.tsx takes it
            // with takePendingAdopt at boot.
            if (a.rfind("--adopt=", 0) == 0 && a.size() > 8) {
                ElementBindings::QueuePendingAdopt(a.substr(8));
                continue;
            }
            if (a.size() > 5 && a.rfind("--", 0) != 0) {
                std::string lower = a;
                std::transform(lower.begin(), lower.end(), lower.begin(),
                               [](unsigned char ch) { return static_cast<char>(std::tolower(ch)); });
                const bool mage = lower.compare(lower.size() - 5, 5, ".mage") == 0;
                const bool take = lower.compare(lower.size() - 4, 4, ".mgr") == 0;
                if ((mage || take) && std::filesystem::exists(a)) {
                    g_initialDocumentPath = std::filesystem::absolute(a).string();
                    break;
                }
            }
        }
        LocalFree(argvW);
    }

    // Set up test exit callback
    if (g_testConfig.testMode) {
        // GUI apps inherit no console: the log is a file (--test-log=, or
        // next to the exe) that test.ps1 reads.
        magerie::OpenTestLog(g_testConfig.testLogPath);

        g_testConfig.exitCallback = [](int code) {
            g_testExitCode = code;
            // Post quit message to exit the message loop
            PostQuitMessage(code);
        };

        // A test run is silent at the device, as the Mac's are (test.sh mutes
        // its binaries with scripts/app-audio-tap.m): the video engine plays
        // every output stream at a -160 dB stream volume (MAGERIE_MUTE_OUTPUT,
        // WindowsVideoEngine.cpp). Set here, not in test.ps1, so a test binary
        // started by hand is silent too. MAGERIE_TEST_AUDIBLE=1 plays aloud.
        {
            const char* audible = std::getenv("MAGERIE_TEST_AUDIBLE");
            if (!(audible && std::strcmp(audible, "1") == 0)) _putenv_s("MAGERIE_MUTE_OUTPUT", "1");
        }

        // An explicit --test=<path> must be set BEFORE App::Initialize —
        // the ScriptLoader loads its default bundle during init, so the
        // later bundle-search override never takes effect (the fixtures
        // bake ran the test suite instead). Mirrors main.mm, which calls
        // SetScriptPath(testPath) in applicationDidFinishLaunching.
        if (!g_testConfig.testPath.empty()) {   // Parse exits 2 on a missing one
            ScriptLoader::SetScriptPath(g_testConfig.testPath);
            std::cout << "[Test Mode] Using explicit bundle: "
                      << g_testConfig.testPath << std::endl;
        }

        std::cout << "[Test Mode] Initialized" << std::endl;
    } else if (!toConsole && !stderrRedirected) {
        // The session log (#1079, above). A launcher's console, if there is
        // one, is told once where the output went.
        const std::string logPath = magerie::OpenSessionLog();
        if (!logPath.empty() && AttachConsole(ATTACH_PARENT_PROCESS)) {
            HANDLE con = CreateFileW(L"CONOUT$", GENERIC_WRITE, FILE_SHARE_WRITE, nullptr, OPEN_EXISTING, 0, nullptr);
            if (con != INVALID_HANDLE_VALUE) {
                const std::string line = "Magerie writes its output to " + logPath + "\r\n";
                DWORD written = 0;
                WriteFile(con, line.data(), static_cast<DWORD>(line.size()), &written, nullptr);
                CloseHandle(con);
            }
            FreeConsole();
        }
    }

    // Initialize COM
    HRESULT hr = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
    if (FAILED(hr)) {
        return 1;
    }

    // Request 1ms timer resolution for the lifetime of the app. Without
    // this, Sleep(1) actually sleeps ~15.6 ms (the default Win32 scheduler
    // quantum), which makes the message-loop idle path stall a frame and
    // delays JS setTimeout firings to that granularity. Paired with
    // timeEndPeriod(1) at shutdown. (Mac equivalent is implicit — the
    // CVDisplayLink callback fires at vsync, no manual sleep involved.)
    timeBeginPeriod(1);

    // The main loop's wake, before App exists so no producer wakes first.
    magerie::InstallFrameWake();
    // The suite runs with the stall detector on throughout, as on the Mac: a
    // producer that forgot its wake fails the test that leaned on it.
    if (g_testConfig.testMode) magerie::mainloop::EnableStallDetector(true);

    // Headless (--headless outside --test): no window of any kind, its own
    // loop and wake (WindowsHeadlessHost.h). An agent's board beside a
    // person, so its thread keeps the NORMAL priority Windows starts it at.
    if (g_testConfig.HeadlessApp()) {
        magerie::RemoveFrameWake();
        InstallWindowsPlatformServices();
        HeadlessHostOptions options;
        options.documentPath = !g_initialDocumentPath.empty() ? g_initialDocumentPath : g_testConfig.openPath;
        options.bundlePath = FindBundlePath(nullptr);
        options.width = g_testConfig.viewportWidth;
        options.height = g_testConfig.viewportHeight;
        options.scale = g_testConfig.viewportScale;
        options.light = g_testConfig.light;
        const int code = RunHeadlessHost(options);
        GetUpdater().Shutdown();
        CoUninitialize();
        timeEndPeriod(1);
        return code;
    }

    // The UI thread outranks every worker in the process (#681). Windows starts
    // every thread at NORMAL, so a burst of in-process work - video decode,
    // Media Foundation's own software-decoder threads, filmstrip and audio
    // analysis - shares the CPU with the thread that draws the UI: #418's
    // post-drop lag. The old answer lowered the workers to BELOW_NORMAL, and
    // under full CPU load Windows then barely ran them (a preview that never
    // composited, playback at 0 fps). Raising this one thread instead is how
    // macOS already schedules (the main thread is user-interactive QoS, above
    // the workers' default), and one ABOVE_NORMAL thread can hold at most one
    // core, so it cannot starve the rest. Measured on a 16-thread box: a
    // 4-clip software-decode burst kept 81% of main-thread throughput with an
    // 11 ms worst gap, against 71% and 44 ms with lowered workers.
    SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_ABOVE_NORMAL);

    HWND hwnd = magerie::CreateMainWindow(hInstance, WindowProc);
    if (!hwnd) {
        CoUninitialize();
        return 1;
    }
    // Stash the handle for callbacks that need to call back into the window
    // after the JS layer is up (the test message sender, exit, etc.).
    g_hwnd = hwnd;
    // A Wintab pen (#898). Never under --test: a person's pen at the machine
    // must not reach the suite, which drives a fake context instead.
    if (!g_testConfig.testMode) magerie::wintab::Open(hwnd);
    // The OS main queue: WM_MAGERIE_RUN_POSTED carries each item to WindowProc,
    // posted from a thread-pool thread as Media Foundation and the shell post
    // their completions (the Mac hops through a global queue the same way). A
    // post the queue refuses (window gone, queue full) frees its item.
    struct OSQueuePost { HWND hwnd; std::function<void()>* item; };
    magerie::mainloop::SetOSMainQueuePost([hwnd](std::function<void()> fn) {
        auto* post = new OSQueuePost{hwnd, new std::function<void()>(std::move(fn))};
        const bool submitted = ::TrySubmitThreadpoolCallback([](PTP_CALLBACK_INSTANCE, void* ctx) {
            std::unique_ptr<OSQueuePost> p(static_cast<OSQueuePost*>(ctx));
            if (!::PostMessageW(p->hwnd, WM_MAGERIE_RUN_POSTED, 0, reinterpret_cast<LPARAM>(p->item))) delete p->item;
        }, post, nullptr);
        if (!submitted) { delete post->item; delete post; }
    });

    // Initialize renderer
    g_renderer = std::make_unique<D2DRenderer>();
    if (!g_renderer->Initialize(hwnd)) {
        DestroyWindow(hwnd);
        CoUninitialize();
        return 1;
    }

    // Initialize text engine
    g_textEngine = std::make_unique<DirectWriteEngine>();
    if (!g_textEngine->Initialize(g_renderer.get())) {
        g_renderer->Shutdown();
        DestroyWindow(hwnd);
        CoUninitialize();
        return 1;
    }
    // A test run measures text at 100% whatever the person at the machine set
    // in Settings > Accessibility > Text size (#889); kTestTextScale moves it.
    // A development build takes MAGERIE_TEXT_SCALE_PERCENT (100-225), to look
    // at the UI at a Text size without moving the machine's real setting.
    if (g_testConfig.testMode) {
        g_textEngine->SetTextScaleOverride(100);
        g_textEngine->RefreshFontScale();
    } else if (IsDevBuild()) {
        if (const char* pct = std::getenv("MAGERIE_TEXT_SCALE_PERCENT")) {
            int value = std::atoi(pct);
            if (value >= 100 && value <= 225) {
                g_textEngine->SetTextScaleOverride(value);
                g_textEngine->RefreshFontScale();
            }
        }
    }

#if MAGERIE_STEAM_BUILD
    // Steam installs with no hook of ours, so its first launch puts the
    // magerie command on the user PATH, once (Velopack's install hooks do it
    // for the direct build, wWinMain's top). A dev build never touches PATH.
    if (!g_testConfig.testMode && !g_testConfig.HeadlessApp() && !IsDevBuild()) magerie::windows::OfferCommandPathOnce();
#endif

    // The process's platform services (#926 A13), before the App. Allocated
    // here and never deleted, so they outlive the App, every static
    // destructor and atexit handler (runtime/PlatformServices.h). The
    // Velopack updater checks nothing in test mode, and is absent without a
    // vendored vpkc (MAGERIE_VELOPACK): NullUpdater is then the explicit
    // choice, and `magerie.updater.*` is inert.
    InstallWindowsPlatformServices();

    // Initialize app
    g_app = std::make_unique<App>();
    // Its dialogs belong to this window (#748, dialogs/DialogProvider.h).
    g_app->SetDialogParentWindow(g_hwnd);
    // Live YouTube / Vimeo players over the board (core/webvideo). The App
    // owns it; the window procedure keeps a pointer to hand it input first.
    {
        auto player = std::make_unique<magerie::WindowsWebVideoPlayer>(g_hwnd);
        g_webVideoPlayer = player.get();
        g_app->SetWebVideoPlayer(std::move(player));
    }
    // Test setWindowSize grows the swap chain, not only layout (#922 M16).
    g_app->SetWindowResizeCallback([](int w, int h) { magerie::SizeMainWindowClient(g_hwnd, w, h); });

    // Positional .mage document from the command line (Finder-open twin):
    // must land before Initialize so getInitialFilePath() sees it when the
    // JS bundle boots.
    if (!g_initialDocumentPath.empty()) {
        g_app->SetDocumentFilePath(g_initialDocumentPath);
    }

    // captureWindow / readWindowPixel / windowCoverage: the window as DWM
    // composites it (#922 M23).
    g_app->SetWindowCaptureCallback([](const std::string& pngPath, magerie::WindowCapture* out) {
        return magerie::CaptureWindowImage(g_hwnd, pngPath, out);
    });
    // _testWindowForTests: the test window off the desktop unless a test shows it.
    g_app->SetTestWindowCallback([](int show, magerie::TestWindowState* out) {
        return magerie::TestWindowRequest(g_hwnd, show, out);
    });
    // _foregroundHandBackForTests: where a foreground the hidden window took goes back.
    g_app->SetForegroundHandBackCallback([](const std::string& track, magerie::ForegroundHandBack* out) {
        return magerie::ForegroundHandBackRequest(track.c_str(), out);
    });

    // TEST ONLY (#709): magerie._sendNativeMessageForTests delivers a raw Win32
    // message through WindowProc (SendMessageW is synchronous on this, the
    // window's own thread), so key tests can pin the OS-message mapping
    // itself. The binding is stripped outside --test / --dev-ui.
    g_app->SetNativeMessageSenderForTests([](uint32_t msg, uint64_t wParam, int64_t lParam) {
        if (!g_hwnd) return false;
        // The modifiers read are the tests' alone, not a key the person at the
        // box holds or moves in another app (NoteTestKeyHeld, TestKeyDispatch).
        magerie::TestKeyDispatch dispatch;
        ::SendMessageW(g_hwnd, msg, static_cast<WPARAM>(wParam), static_cast<LPARAM>(lParam));
        return true;
    });
    // TEST ONLY: the OS key path (docs/testing-api.md). Messages go to this
    // window only: no SendInput, no SetForegroundWindow, no focus taken.
    g_app->SetOSKeySenderForTests([](const std::string& code, uint32_t modifiers, bool down) {
        return magerie::SendOSKey(g_hwnd, code, modifiers, down);
    });
    // Alt+Tab's messages, away and back.
    g_app->SetOSFocusSenderForTests([](bool focused, uint32_t held) {
        if (!g_hwnd) return false;
        if (focused) {
            // As a real reactivation resyncs it: keys not held read up, so no
            // OS-path key outlives an away-and-back. Held means what the test
            // says the OS reports, never the real keyboard (#1097: a key held
            // by whoever sits at the box decided the test).
            BYTE keys[256];
            magerie::ForgetTestKeysHeld();
            if (::GetKeyboardState(keys)) {
                for (int vk = 1; vk < 256; ++vk) keys[vk] &= ~0x80;
                auto hold = [&keys](int vk) { keys[vk] |= 0x80; magerie::NoteTestKeyHeld(vk, true); };
                if (held & magerie::Modifier::Shift) { hold(VK_SHIFT); hold(VK_LSHIFT); }
                if (held & magerie::Modifier::Ctrl)  { hold(VK_CONTROL); hold(VK_LCONTROL); }
                if (held & magerie::Modifier::Alt)   { hold(VK_MENU); hold(VK_LMENU); }
                if (held & magerie::Modifier::Meta)  hold(VK_LWIN);
                ::SetKeyboardState(keys);
            }
            magerie::TestKeyDispatch dispatch;
            ::SendMessageW(g_hwnd, WM_ACTIVATEAPP, TRUE, 0);
            ::SendMessageW(g_hwnd, WM_ACTIVATE, WA_ACTIVE, 0);
            ::SendMessageW(g_hwnd, WM_SETFOCUS, 0, 0);
        } else {
            ::SendMessageW(g_hwnd, WM_ACTIVATE, WA_INACTIVE, 0);
            ::SendMessageW(g_hwnd, WM_ACTIVATEAPP, FALSE, 0);
            ::SendMessageW(g_hwnd, WM_KILLFOCUS, 0, 0);
        }
        return true;
    });

    // Chrome, window buttons, the cursor (WindowsWindow).
    magerie::ConnectWindowToApp(g_hwnd, g_app.get());

    // System sleep and wake (#762): WM_POWERBROADCAST reaches the window on
    // its own on classic S3 sleep; Modern Standby (S0ix) machines send it
    // only to a window registered here.
    HPOWERNOTIFY powerNotify = ::RegisterSuspendResumeNotification(hwnd, DEVICE_NOTIFY_WINDOW_HANDLE);
    // The vsync source follows the window's display, on and off (WindowsFrameLoop).
    magerie::InstallVsyncSource(hwnd);
    // TEST ONLY: deliver the very message the OS sends, so a test runs the
    // shipped path (WindowProc, App::OnSystemSleep, the engine). The Mac
    // window posts its NSWorkspace notifications the same way.
    g_app->SetPostSystemSleepForTests([](bool sleep) {
        if (g_hwnd) ::SendMessageW(g_hwnd, WM_POWERBROADCAST, sleep ? PBT_APMSUSPEND : PBT_APMRESUMEAUTOMATIC, 0);
    });

    // The save-on-close prompt's dirty bit (WindowsCloseFlow).
    magerie::ConnectCloseFlowToApp(g_app.get());

    // The board's name is the window's title, so the taskbar and Alt+Tab tell
    // windows apart ("Foobar - Magerie"); the drawn title bar is unchanged.
    g_app->SetDocumentNameCallback([](const std::string& name) {
        if (!g_hwnd) return;
        // The title the window was made with ("Magerie"), kept from the first call.
        static std::wstring base;
        if (base.empty()) {
            wchar_t buf[256] = {};
            ::GetWindowTextW(g_hwnd, buf, 256);
            base = buf[0] ? buf : L"Magerie";
        }
        const std::wstring title = name.empty() ? base : magerie::os::Utf8ToWide(name) + L" - " + base;
        ::SetWindowTextW(g_hwnd, title.c_str());
    });

    // Dev/test document commands (injectDocumentCommand). Each runs the
    // command or answers false, as on the Mac. Windows has no native File
    // menu: Save, Save As and Open Recent go through the menu bridge, as
    // Ctrl+S, Ctrl+Shift+S and the title bar's items do, and the save dialog
    // is the one piece JS cannot reach: "answerSave" arms its answer (the
    // panel's Save, without the panel), which "saveAs" does first. The
    // ui_menu tool arms, then presses the title bar's own items.
    g_app->SetDocumentCommandCallback([](const std::string& command, const std::string& path) -> bool {
        App* app = g_app.get();
        if (command == "newWindow") return !g_testConfig.testMode && LaunchNewWindow("", ElementBindings::TakePendingAdopt());
        if (command == "openWindow") return !g_testConfig.testMode && !path.empty() && LaunchNewWindow(path);
        // An agent window's quit (magerie stop): the session saved or
        // discarded first, so no prompt. A person's window never takes it.
        if (command == "quit") return g_testConfig.AgentWindow() && magerie::CloseWithoutPrompt(g_hwnd);
        if (command == "save") return ElementBindings::DispatchMenuCommand(app, "app.saveDocument");
        if (command == "answerSave" && !path.empty()) {
            AnswerNextSavePanel(path);
            return true;
        }
        if (command == "saveAs" && !path.empty()) {
            AnswerNextSavePanel(path);
            if (ElementBindings::DispatchMenuCommand(app, "app.saveDocumentAs")) return true;
            AnswerNextSavePanel("");
            return false;
        }
        if (command == "openRecent" && app->HasRecentDocument(path)) {
            return ElementBindings::DispatchMenuCommand(app, "app.openRecent", path);
        }
        // The window's close, as the title bar's X sends it (#711).
        if (command == "close") return g_hwnd && ::PostMessageW(g_hwnd, WM_SYSCOMMAND, SC_CLOSE, 0);
        // The save prompt (#711): "" asks whether it is up, "save",
        // "dontSave" or "cancel" presses that answer. Under --test,
        // "armForTests" makes the next close show it, and "choiceForTests"
        // answers whether it last closed with `path`'s answer.
        if (command == "closePrompt") return path.empty() ? magerie::ClosePromptOpen() : g_hwnd && magerie::AnswerClosePrompt(g_hwnd, path);
        if (command == "closePromptArmForTests" && g_testConfig.testMode) {
            magerie::ArmClosePromptForTests();
            return true;
        }
        if (command == "closePromptChoiceForTests" && g_testConfig.testMode) return magerie::TakeClosePromptChoiceForTests() == path;
        return false;
    });
    // Test listNativeMenuCommands (#922 H9).
    g_app->SetNativeMenuCommandsCallback(magerie::FileChordMenuCommands);

    // Logical kDefaultClientWidth x kDefaultClientHeight at the window's own DPI
    // (WindowsWindow); the #490 block below tells JS the size.
    magerie::FitMainWindow(hwnd);

    // #490: push the REAL client size (logical) before JS initialization.
    // The client rect is NOT the size CreateMainWindow asked for: custom chrome
    // (WM_NCCALCSIZE returning 0) promotes the whole window rect to client
    // area, and the window's per-monitor DPI can differ from the system DPI
    // CreateMainWindow's math used. The JS bundle mounts against
    // App's stored size during Initialize; if it mounts at App's default
    // size and only learns the real size from ShowWindow's WM_SIZE
    // (after mount), mount-time layout reads stay stale with no re-render
    // until the first user event. Field symptom: the empty-board hint
    // parked at the window's top edge and the caption buttons misplaced
    // until the window was moved or activated.
    {
        RECT cr;
        ::GetClientRect(hwnd, &cr);
        UINT dpi = ::GetDpiForWindow(hwnd);
        float scale = dpi / 96.0f;
        if (cr.right > 0 && cr.bottom > 0 && scale > 0) {
            g_app->SetWindowSize(static_cast<int>(cr.right / scale),
                                 static_cast<int>(cr.bottom / scale));
        }
    }

    g_app->Initialize(g_renderer.get(), g_textEngine.get());

    // Look for the JS bundle (FindBundlePath).
    std::vector<std::filesystem::path> searchPaths;
    const std::string bundlePath = FindBundlePath(&searchPaths);

    if (!bundlePath.empty()) {
        ScriptLoader::SetScriptPath(bundlePath);
        if (g_testConfig.testMode) {
            std::cout << "[Test Mode] Found bundle: " << bundlePath << std::endl;
        }
    } else {
        if (g_testConfig.testMode) {
            std::cout << "[Test Mode] ERROR: Bundle not found!" << std::endl;
            std::cout << "Searched paths:" << std::endl;
            for (const auto& path : searchPaths) {
                std::cout << "  - " << path.string() << std::endl;
            }
        }
    }

    // Show window. (The real client size was already pushed into App before
    // Initialize above; ShowWindow's synchronous WM_SIZE re-delivers the
    // same values as a no-op.)
    // --background shows it without activating (no focus steal), and so does
    // --test: a hidden test window that activates takes the keyboard of
    // whoever is at the machine (NoteTestWindowActivated).
    ShowWindow(hwnd, (g_testConfig.background || g_testConfig.testMode) ? SW_SHOWNOACTIVATE : nCmdShow);
    UpdateWindow(hwnd);

    // When launched from a console (e.g. cmd.exe running the binary), the
    // window appears behind the console. Force it to the foreground so the
    // user sees it immediately. Skip in test mode so test runs don't steal
    // focus from the user's editor; --background skips it too (an agent's
    // launch while someone types elsewhere).
    if (!g_testConfig.testMode && !g_testConfig.background) {
        SetForegroundWindow(hwnd);
    }

    const int quitCode = magerie::RunFrameLoop(hwnd, g_app.get(), g_renderer.get());

    // Nothing pumps from here on: queued OS-queue items are deleted unrun
    // while the App their captures may point at still exists.
    CloseOSMainQueue(hwnd);
    magerie::RemoveVsyncSource();
    // Stop the updater BEFORE App, so its worker thread ends while QuickJS +
    // main loop are still intact. One waiting on the network is left to end
    // with the process (WindowsUpdater::Shutdown). The updater object lives on to
    // process exit, like every platform service; NullUpdater's Shutdown is
    // a no-op.
    GetUpdater().Shutdown();
    // A recording under way closes its mic and model on its own thread: wait
    // for it (3 s at most), or the statics it uses are torn down under it.
    GetSpeech().Cancel();
    for (int waits = 0; waits < 300 && GetSpeech().HoldsFiles(); ++waits) ::Sleep(10);
    if (powerNotify) ::UnregisterSuspendResumeNotification(powerNotify);
    g_app->SetPostSystemSleepForTests(nullptr);
    g_app->Shutdown();
    magerie::DisconnectWindowFromApp();
    g_webVideoPlayer = nullptr;
    magerie::PrintTestWindowStats();
    g_app.reset();
    g_textEngine->Shutdown();
    g_renderer->Shutdown();
    g_textEngine.reset();
    g_renderer.reset();
    DestroyWindow(hwnd);
    CoUninitialize();
    timeEndPeriod(1);
    magerie::RemoveFrameWake();
    // Last: from here an update may replace the files this process runs from.
    GetUpdater().InstallOnExit();

    // Clean up test mode file redirection
    if (g_testConfig.testMode) {
        magerie::CloseTestLog();
        return g_testExitCode;
    }
    return quitCode;
}
