#pragma once

#include <string>

namespace magerie {

// A Magerie with no window (docs/design/headless.md section 4): `--headless`
// outside `--test`, started by the launcher's `magerie start` / `magerie run`.
// The Windows twin of HeadlessHost.mm. No HWND of any kind: the renderer draws
// into an offscreen target it owns (D2DRenderer::InitializeOffscreen), the
// main loop runs MetalView's no-vsync timer clock (Update at 60 Hz while
// something wants frames, a dirty frame at most every 100 ms; a picture forces
// its own), and an idle board draws nothing. The agent server, the runtime
// file (kind=headless), the quit command and the agent log are core's and run
// unchanged once TestConfig::headlessHost is set.
struct HeadlessHostOptions {
    std::string documentPath;   // a .mage to open, or empty
    std::string bundlePath;     // the JS bundle, or empty for ScriptLoader's search
    int width = 1280;           // the board in points (--viewport)
    int height = 800;
    float scale = 2.0f;         // its backing scale (--scale)
    bool light = false;         // --light: a WARP device, off the graphics card
};

// Runs until the app quits (quit_app, `magerie stop`, Ctrl+C / Ctrl+Break or
// a console close). Platform services are installed already; COM is
// initialised on this thread. Returns the process exit code.
int RunHeadlessHost(const HeadlessHostOptions& options);

}  // namespace magerie
