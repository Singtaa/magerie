#pragma once

#include "webvideo/WebVideoPlayer.h"

#include <memory>

namespace magerie {

// WKWebView players behind IWebVideoPlayer (core/webvideo). One per window:
// the views are subviews of `parentView` (the window's Metal view).
class AppleWebVideoPlayer final : public IWebVideoPlayer {
public:
    explicit AppleWebVideoPlayer(void* parentView);
    ~AppleWebVideoPlayer() override;

    int Open(const std::string& html, const std::string& baseUrl, const std::string& frameStyle) override;
    void Place(int id, const Rect& rect, const Rect& clip, bool shown) override;
    void Pause(int id) override;
    void Resume(int id) override;
    void SetPassthroughBottom(int id, float points) override;
    bool Click(int id, float x, float y, int clickCount) override;
    bool TakesPressAtForTests(float x, float y) override;
    void Close(int id) override;
    void SetEventSink(EventSink sink) override;

    struct Impl;

private:
    std::unique_ptr<Impl> _impl;
};

} // namespace magerie
