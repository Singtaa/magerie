#pragma once

// The process-wide platform services (#926 A13): one struct, built and
// installed once by each entry point (macOS main.mm, Windows WinMain.cpp)
// before any window, App or session exists. Per-window things (renderer,
// text engine, the dialog parent window) stay with each App.
//
// Lifetime: the entry point allocates every service and never deletes it,
// and the installed copy is a trivially destructible static, so nothing
// tears it down at exit. A service is reachable from install until the
// process ends, through every App's Shutdown, static destructor and atexit
// handler. A service with a worker to stop says so in its interface
// (IUpdater::Shutdown); the object itself lives on.
//
// The video and terminal engines are per App, so the services carry their
// factories: App::Initialize calls CreateVideoEngine() / CreateTerminalEngine(),
// which read these fields.
//
// One spelling per service: the views GetFileSystem(), GetUpdater(),
// GetDialogs(), GetInference(), GetClipboard(), GetWebpageRenderer(), GetSpeech(),
// CreateVideoEngine() and CreateTerminalEngine() read these fields, and nothing else does
// (scripts/check-platform-services.mjs).

#include <memory>

namespace magerie {

class IFileSystem;
class IUpdater;
class DialogProvider;
class IInferenceRuntime;
class IClipboard;
class IVideoEngine;
class IRenderer;
class TextureRegistry;
class TerminalEngine;
class IWebpageRenderer;
class ISpeechEngine;
class IVoiceWindow;

struct PlatformServices {
    IFileSystem* fileSystem = nullptr;
    IUpdater* updater = nullptr;
    DialogProvider* dialogs = nullptr;
    IInferenceRuntime* inference = nullptr;
    IClipboard* clipboard = nullptr;
    IWebpageRenderer* webpage = nullptr;
    // Voice Notes' speech engine (voice/SpeechEngine.h): the Mac's, or the
    // null engine, which says why it cannot run.
    ISpeechEngine* speech = nullptr;
    // Voice Notes over another app's window (voice/VoiceWindow.h): the Mac's,
    // or the null one.
    IVoiceWindow* voiceWindow = nullptr;
    std::unique_ptr<IVideoEngine> (*createVideoEngine)(IRenderer* renderer, TextureRegistry* textures) = nullptr;
    std::unique_ptr<TerminalEngine> (*createTerminalEngine)() = nullptr;
    // This executable can run a background export's child: a headless host
    // that `--export-job` boots and a video file writer it writes with (the
    // Mac's HeadlessHost and AppleVideoFileWriter). False (Windows so far):
    // a take too big for the screen does not export, and its face does not
    // say it does. Read through BackgroundTakeExport::Available().
    bool headlessExport = false;
};

// Once per process, every field set. A second install, or a missing field,
// fails loudly.
void InstallPlatformServices(const PlatformServices& services);

// The installed services. Before install it fails loudly: it throws
// std::logic_error under --test and aborts otherwise, never returning a
// default. Any thread, once installed.
const PlatformServices& Platform();

// Whether Platform() would answer. ONE caller: the update-feed token, which
// Sparkle asks for while the updater is being built, before install
// (updater/FeedToken.cpp). Everything else calls Platform() and fails
// loudly instead of skipping work.
bool HasPlatform();

// Tests: on THIS thread only, make Platform() fail and HasPlatform() answer
// false as before install, so the fallback paths are testable in a running
// app without touching the worker threads that use the real services.
void SetPlatformHiddenForTests(bool hidden);

} // namespace magerie
