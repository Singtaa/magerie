#pragma once

#include "webvideo/WebVideoPlayer.h"

#include <cstdint>
#include <memory>

struct HWND__;
struct IDXGISwapChain;

namespace magerie {

// Windows IWebVideoPlayer (core/webvideo/WebVideoPlayer.h): one WebView2
// composition controller per live player, its visual in a DirectComposition
// target over the main window. The twin of AppleWebVideoPlayer: the board
// takes every press (the view has no window of its own to take one), Click
// hands a press on as the person's own, and the bottom strip of a selected
// player passes presses through.
class WindowsWebVideoPlayer final : public IWebVideoPlayer {
public:
    explicit WindowsWebVideoPlayer(HWND__* window);
    ~WindowsWebVideoPlayer() override;

    int Open(const std::string& html, const std::string& baseUrl, const std::string& frameStyle) override;
    void Place(int id, const Rect& rect, const Rect& clip, bool shown) override;
    void Pause(int id) override;
    void Resume(int id) override;
    void SetPassthroughBottom(int id, float points) override;
    bool Click(int id, float x, float y, int clickCount) override;
    bool TakesPressAtForTests(float x, float y) override;
    void Close(int id) override;
    void SetEventSink(EventSink sink) override;

    // The main window's input, before the board sees it. True: the player
    // took it (the selected player's bottom strip, a press it holds, or
    // fullscreen). Hover reaches the player under the pointer either way.
    bool HandleMouse(unsigned msg, uintptr_t wParam, intptr_t lParam);
    // Escape leaves fullscreen; while fullscreen the board gets no keys
    // (true for a system key too: the caller hands those to Windows).
    bool HandleKey(unsigned msg, uintptr_t wParam);
    // WM_SETCURSOR over the part a player owns: its own cursor.
    bool HandleSetCursor();
    // Test only (WM_MAGERIE_TEST_INPUT): end every renderer process (or, gpu,
    // the GPU process, as a GPU reset does) of the players' environment, as a
    // crash would. Returns how many it ended.
    int EndProcessesForTests(bool gpu);
    // Test only, the per-frame lag pin: start recording (delayFrames > 0
    // holds each commit that many presents, the red check), take each
    // Present the renderer makes, and report through a frameReport event.
    void StartLagPinForTests(int delayFrames);
    void OnPresentForTests(unsigned presentCount, IDXGISwapChain* swapChain);
    void ReportLagPinForTests();
    // Test only, a DPI change: a window scale in place of the real one (0
    // for the real one), and each player's placement, through a frameReport.
    void SetScaleForTests(float scale);
    void ReportPlacementForTests();

    struct Impl;

private:
    std::unique_ptr<Impl> _impl;
};

} // namespace magerie
