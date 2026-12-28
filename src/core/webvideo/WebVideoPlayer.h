// IWebVideoPlayer - live official players for YouTube and Vimeo links
// (docs/proposals/webpage-video.md). One per window: each player is a native
// web view laid over the board at a window rect the host gives it every
// frame. AppleWebVideoPlayer (WKWebView) on macOS, WindowsWebVideoPlayer
// (WebView2 visual hosting) on Windows.
#pragma once

#include "Types.h"

#include <functional>
#include <string>

namespace magerie {

/** What a player reports: "ready", "playing", "paused", "ended",
 *  "error" (message), "openExternal" (url: a link the view refused). */
struct WebVideoEvent {
    std::string type;
    std::string message;
    std::string url;
};

class IWebVideoPlayer {
public:
    using EventSink = std::function<void(int id, const WebVideoEvent&)>;
    virtual ~IWebVideoPlayer() = default;

    /** Create a hidden player loading `html` at `baseUrl`; it shows at its
     *  first Place. `frameStyle`: CSS for the player host's own frame
     *  ("" for none). Returns its id (> 0), or 0 when it could not. */
    virtual int Open(const std::string& html, const std::string& baseUrl, const std::string& frameStyle) = 0;
    /** Where it sits, in window points (top-left origin): `rect` is the
     *  whole player, `clip` the part that may show (the board's area). An
     *  empty clip or !shown hides it, and hiding pauses it. */
    virtual void Place(int id, const Rect& rect, const Rect& clip, bool shown) = 0;
    virtual void Pause(int id) = 0;
    /** Play again a player the person started and that was paused when
     *  covered. The engine may refuse it (no gesture); then it stays paused. */
    virtual void Resume(int id) = 0;
    /** The board takes every press on a player except within `points` of
     *  its bottom edge (the control strip: scrub bar, volume), which the
     *  player takes itself. 0: none. */
    virtual void SetPassthroughBottom(int id, float points) = 0;
    /** A click at (x, y), the player's own points from its top-left, as the
     *  person's (trusted, so it may start playback). False: not shown. */
    virtual bool Click(int id, float x, float y, int clickCount) = 0;
    /** Test-only: whether a player, not the board, takes a press at window
     *  point (x, y), top-left origin. */
    virtual bool TakesPressAtForTests(float x, float y) = 0;
    /** Remove the view and end its web process. */
    virtual void Close(int id) = 0;
    /** Events arrive on the main thread, through this one sink. */
    virtual void SetEventSink(EventSink sink) = 0;
};

} // namespace magerie
