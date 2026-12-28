#pragma once

#include "webpage/WebpageRenderer.h"

#include <memory>

namespace magerie {

// Windows IWebpageRenderer (#1089) over an offscreen WebView2, the twin of
// AppleWebpageRenderer: one render at a time, the view kept warm 10 s, the
// same settle, full-page cap and address rules. CapturePreviewAsync takes the
// picture. The SDK is vendored (scripts/fetch-webview2.ps1,
// required at configure); without the WebView2 Runtime a render says the
// runtime is needed.
class WindowsWebpageRenderer final : public IWebpageRenderer {
public:
    WindowsWebpageRenderer();
    ~WindowsWebpageRenderer() override;

    uint64_t Render(const WebpageRenderRequest& request,
                    std::function<void(const WebpageRenderResult&)> done) override;
    void Cancel(uint64_t requestId) override;
    void CancelAll() override;

    struct Impl;

private:
    std::unique_ptr<Impl> _impl;
};

} // namespace magerie
