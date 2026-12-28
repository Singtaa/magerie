#pragma once

#include "webpage/WebpageRenderer.h"

#include <memory>

namespace magerie {

// WKWebView behind IWebpageRenderer (#1089). The entry point installs one
// instance with the other platform services (runtime/PlatformServices.h).
class AppleWebpageRenderer final : public IWebpageRenderer {
public:
    AppleWebpageRenderer();
    ~AppleWebpageRenderer() override;

    uint64_t Render(const WebpageRenderRequest& request,
                    std::function<void(const WebpageRenderResult&)> done) override;
    void Cancel(uint64_t requestId) override;
    void CancelAll() override;

    struct Impl;

private:
    std::unique_ptr<Impl> _impl;
};

} // namespace magerie
