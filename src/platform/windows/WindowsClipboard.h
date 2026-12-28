#pragma once

#include "clipboard/Clipboard.h"

namespace magerie {

// The Win32 clipboard (WIC for images) behind IClipboard. The entry point installs one instance with the
// other platform services (runtime/PlatformServices.h), except under --test,
// which installs MakeTestModeClipboard().
class WindowsClipboard final : public IClipboard {
public:
    void SetText(const std::string& text) override;
    std::string GetText() override;
    bool HasImage() override;
    bool GetImageAsFile(const std::string& destPath) override;
    std::string GetImageSourceURL() override;
    bool SetImageFromFile(const std::string& srcPath) override;
    // CF_DIBV5 and the registered "PNG" flavour, in one change (the laser's
    // Alt capture).
    bool SetImagePNG(const std::string& png) override;
    int GetChangeCount() override;
    std::vector<std::string> GetFilePaths() override;
    // The format names and the "HTML Format" document (CfHtml.h). No TSV
    // format exists on Windows: Excel and Sheets tab-separate the text.
    // Web URLs wait for #1090's Windows phase.
    ClipboardFlavors GetFlavors(size_t maxBytes) override;
    // One change: CF_UNICODETEXT and "HTML Format". The TSV flavour is the
    // text already, so it is not written twice.
    void SetFlavors(const std::string& text, const ClipboardFlavors& flavors) override;
};

} // namespace magerie
