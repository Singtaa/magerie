#pragma once

#include "clipboard/Clipboard.h"

namespace magerie {

// NSPasteboard behind IClipboard. The entry point installs one instance with the
// other platform services (runtime/PlatformServices.h), except under --test,
// which installs MakeTestModeClipboard().
class AppleClipboard final : public IClipboard {
public:
    void SetText(const std::string& text) override;
    std::string GetText() override;
    bool HasImage() override;
    bool GetImageAsFile(const std::string& destPath) override;
    std::string GetImageSourceURL() override;
    bool SetImageFromFile(const std::string& srcPath) override;
    bool SetImagePNG(const std::string& png) override;
    int GetChangeCount() override;
    std::vector<std::string> GetFilePaths() override;
    ClipboardFlavors GetFlavors(size_t maxBytes) override;
    void SetFlavors(const std::string& text, const ClipboardFlavors& flavors) override;
};

} // namespace magerie
