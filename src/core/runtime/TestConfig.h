#pragma once

#include <string>
#include <functional>
#include <cstdlib>
#include <cstdio>

namespace magerie {

// True in a development build (CMake MAGERIE_DEV_BUILD, agent plan item 20).
// Defined in TestConfig.cpp, the one includer of the generated
// MagerieDevBuild.h, so flipping the option recompiles one file.
bool IsDevBuild();

// Configuration for test mode, parsed from CLI arguments
struct TestConfig {
    bool testMode = false;           // --test flag present
    // --headless: outside --test, the app runs with no window at all
    // (HeadlessApp(), docs/design/headless.md): no Dock icon, no menu bar,
    // never activated, the board rendered offscreen. Mac test runs keep their
    // AppKit and Metal host but leave its window unordered by default.
    bool headless = false;
    // Mac only: the unattended screen slot opts in to real AppKit sheets.
    bool macNativeSheetTests = false;
    bool WindowlessMacTest() const { return testMode && !macNativeSheetTests; }
    // Headless only: the document to open (the first argument ending in
    // .mage, or a take's .mgr, opened as its replay), the instance's name
    // for the runtime file (--name=<n> or MAGERIE_INSTANCE_NAME), and the
    // offscreen board's size in points and backing scale
    // (--viewport=<w>x<h>, --scale=<s>).
    std::string openPath;
    std::string instanceName;
    int viewportWidth = 1280;
    int viewportHeight = 800;
    float viewportScale = 2.0f;
    // Set by a platform entry that has a headless host and runs this launch
    // with no window (main.mm, HeadlessHost.mm): only the Mac so far. Parse
    // never sets it, so on Windows --headless still changes nothing until
    // slice 2 builds a host.
    bool headlessHost = false;
    bool HeadlessApp() const { return headlessHost; }
    // --light (`magerie run --light`): a headless app that
    // never touches the graphics card, so a light check skips the PC's GPU
    // queue (D:/box-busy). On Windows its Direct3D device is WARP, the CPU
    // rasterizer: everything still runs, slower. The Mac has no queue and no
    // CPU Metal device, so there it changes nothing.
    bool light = false;
    // --export-job=<dir>: a headless app that is a windowed app's background
    // export of a take too big for its screen (record/BackgroundTakeExport.h):
    // it reads <dir>/job.json, keeps every bit of its state under <dir>/data
    // (AppDataDir), publishes no runtime file, starts no agent server, and
    // quits when the export ends. Implies --headless.
    std::string exportJob;
    bool ExportWorker() const { return headlessHost && !exportJob.empty(); }
    // --export-job where no headless host runs it (a platform with none, or
    // --test): the entry point exits before anything else.
    bool StrayExportJob() const { return !exportJob.empty() && !headlessHost; }
    // --parent-pipe (#1286): stdin is the pipe of the launcher that started
    // this headless app, the magerie CLI's run, export-take and start
    // (assets/terminal/bin/magerie). The pipe closing (the launcher closed
    // it, exited, crashed or was killed) quits the app as SIGTERM does, and a
    // quit not finished 15 s later ends it, so a launcher holds the app by
    // this pipe and never signals a pid. A `detach` line ends the watch: the
    // app outlives the pipe (start, once the app is up). Plumbing between
    // the CLI and the app, not in the user help. Implies --headless.
    bool parentPipe = false;
    // How long that quit may take before the process is ended. 15 s is the
    // wait the CLI gave a quit before it sent SIGKILL.
    // MAGERIE_PARENT_GRACE_MS shortens it for the tests, never past 15 s.
    int parentGraceMs = 15000;
    // The headless app's stdin is its parent's pipe (HeadlessHost
    // watchParent, WindowsHeadlessHost WatchParent): a background export's
    // worker, or --parent-pipe. A stdin that is not a pipe (run by hand from
    // a shell) has no parent to end it: the entry point exits 2 before
    // anything starts (main.mm, WinMain.cpp).
    bool WatchesParent() const { return headlessHost && (parentPipe || !exportJob.empty()); }
    // --agent-window: a window an agent session started for the person to
    // work in beside it (`magerie start --window`,
    // docs/agent-edit-session.md). Its runtime file names the session that
    // started it, its crash backups live in a folder of its own (it offers
    // no other launch's, and none of its own reach the person's launches),
    // and the session may quit it and answer its dialogs.
    bool agentWindow = false;
    bool AgentWindow() const { return agentWindow && !headlessHost && !testMode; }
    // --dev-ui flag or MAGERIE_DEV_UI=1: keep the test-only injection surface
    // (snapshotElementTree, injectClickOnElement, captureScreenshot, ...) in a
    // NORMAL app run so `magerie ui ...` / the ui_* MCP tools can see and drive
    // the screen. Honoured only in a development build (IsDevBuild(), item
    // 20): a release build refuses it with a stderr line. The strip in
    // TestInjectionBindings.cpp is the only reader. (`./run.sh --dev-ui`)
    bool devUI = false;
    // --background flag or MAGERIE_BACKGROUND=1: open the window WITHOUT
    // activating the app (no focus steal), for an agent launching Magerie
    // while a person is typing in another app. The startup activation in
    // AppDelegate / WinMain is the only reader. (`./run.sh --background`)
    bool background = false;
    std::string testPath;            // Path to test file or directory
    // --test-log=<path>: where a Windows test run writes its log (default:
    // magerie_test_output.txt next to the exe). test.ps1 -Parallel gives each
    // shard its own: on one shared file every shard truncated the others and
    // only one shard's results survived. macOS ignores it (test.sh redirects
    // stdout instead).
    std::string testLogPath;

    // Exit handling for test mode
    bool exitRequested = false;      // Set by magerie.exitApp()
    int exitCode = 0;                // Exit code to return

    // Platform-specific exit callback (set by platform code)
    std::function<void(int)> exitCallback;

    // Request app exit with given code
    void RequestExit(int code) {
        exitRequested = true;
        exitCode = code;
        if (exitCallback) {
            exitCallback(code);
        }
    }

    // Parse CLI arguments and return config. A --test <path> that names
    // nothing on disk exits 2: a test filter belongs to the runner, and the
    // app ran its default bundle instead.
    static TestConfig Parse(int argc, const char* argv[]);
};

// Global test config (set at startup, read-only after)
extern TestConfig g_testConfig;

// Test audio. A --test run plays sound only under test.sh's muted tap
// (MAGERIE_TEST_AUDIO_MUTED=1, set as the tap starts) or with an explicit
// MAGERIE_TEST_AUDIBLE=1. Otherwise every audio output stays muted and each
// start it silenced is counted, and the runner fails the run on any: a
// harness run outside test.sh once played a test tone aloud (#1004). macOS only.
bool TestAudioSilenced();
void NoteSilencedAudioStart();
int SilencedAudioStarts();
// A test's pin of the untapped case, from inside a tapped run.
void ForceTestAudioUntapped(bool on);
void ResetSilencedAudioStarts();

// Sound output: a headless Magerie (a background export's
// child, `magerie export-take`'s, an agent's) never opens a sound output, so
// nothing it does reaches the person's speakers, during an export or after
// it. Its sessions play as sessions with no sound do; a headless export's
// track still has their sound, read from their compositions
// (IVideoEngine::MixClockSound), not an output. False there, or while a test
// forces the headless case in a windowed run. The Mac engine reads it.
bool SoundOutputAllowed();
void ForceSoundOutputOffForTests(bool on);
// Each sound output the engine opens (a session's audio renderer, the app's
// own silent output), counted for the tests.
void NoteSoundOutputOpened();
int SoundOutputsOpened();

// Whether the app may ask for the person's attention (the Dock bounce
// AppKit asks for when an inactive app shows a sheet; a taskbar flash). Never
// for a launch no person made, --test or --background (such launches kept
// bouncing in the Dock). Each request is counted, and
// each one declined.
bool MayRequestAttention();
struct AttentionRequests { int asked = 0; int declined = 0; };
AttentionRequests AttentionRequestsForTests();

} // namespace magerie
