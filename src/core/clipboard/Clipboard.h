// IClipboard - cross-platform native clipboard access (#926 A13).
//
// One of the platform services (runtime/PlatformServices.h): the entry point
// installs AppleClipboard (macOS) or WindowsClipboard (Windows), or under
// --test the in-process clipboard (ClipboardTestMode.h), and the core reaches
// it through GetClipboard(). The JS surface is wired through
// TestInjectionBindings.
#pragma once

#include <memory>
#include <string>
#include <vector>

namespace magerie {

// The flavours smart paste classifies (js/src/paste, #1090) beyond text, file
// paths and the image: the raw type names, HTML, tab-separated values and web
// URLs. A string flavour longer than the caller's maxBytes is left empty and
// `truncated` is set.
struct ClipboardFlavors {
    std::vector<std::string> types;
    std::string html;
    std::string tsv;
    std::vector<std::string> urls;
    bool truncated = false;
};

class IClipboard {
public:
    virtual ~IClipboard() = default;

    // Replace clipboard contents with UTF-8 text.
    virtual void SetText(const std::string& text) = 0;

    // Read UTF-8 text from clipboard. Returns empty string if no text present.
    virtual std::string GetText() = 0;

    // Whether the clipboard currently holds image data the platform can decode.
    virtual bool HasImage() = 0;

    // Write clipboard image to destPath. Raw pasteboard flavors (GIF /
    // APNG / WebP bytes) are preferred so multi-frame images keep their
    // animation; falls back to a platform-decoded PNG flatten. The file's
    // extension is advisory - consumers sniff magic bytes. Returns true on
    // success; false when no image is present.
    virtual bool GetImageAsFile(const std::string& destPath) = 0;

    // A browser-copied image's original URL ("" when absent), so paste can
    // re-fetch an animated GIF the clipboard holds flattened. ImageSourceURL.h.
    virtual std::string GetImageSourceURL() = 0;

    // Load an image file from srcPath and place it on the clipboard so other
    // apps (and our own paste handler) can consume it. Supports PNG/JPEG/etc.
    // — anything the platform image loader decodes. Returns true on success.
    virtual bool SetImageFromFile(const std::string& srcPath) = 0;

    // Place PNG bytes on the clipboard as an image, nothing written to disk
    // (the laser's Alt capture). The Mac, Windows and test mode write it;
    // false where a platform has no writer.
    virtual bool SetImagePNG(const std::string& png) {
        (void)png;
        return false;
    }

    // Monotonically increasing per-process counter that increments on every
    // clipboard change (including changes from other apps). Used by JS to
    // invalidate cached reads without polling content.
    virtual int GetChangeCount() = 0;

    // File paths currently on the clipboard (file copies in Finder/Explorer).
    // Returns empty vector if the clipboard holds no file-list payload.
    virtual std::vector<std::string> GetFilePaths() = 0;

    // Smart paste's extra flavours (ClipboardFlavors). Windows reads the
    // types and the HTML (its "HTML Format" document, CfHtml.h) and no web
    // URLs yet (#1090's Windows phase); the default reads none.
    virtual ClipboardFlavors GetFlavors(size_t maxBytes) {
        (void)maxBytes;
        return {};
    }
    // Replaces the clipboard with text plus the HTML and tab-separated
    // flavours (the Spreadsheet's copy, #1088), as one change, so Excel,
    // Sheets and Numbers paste a table; an empty flavour is not written.
    // types / urls / truncated are ignored. Windows writes the HTML as
    // "HTML Format" and lets the text carry the TSV. The default writes the
    // text only.
    virtual void SetFlavors(const std::string& text, const ClipboardFlavors& flavors) {
        (void)flavors;
        SetText(text);
    }
};

// The process's clipboard: the one spelling of PlatformServices' clipboard.
// Fails loudly before install.
IClipboard& GetClipboard();

// The clipboard a --test run installs: process-local, never the machine's
// (ClipboardTestMode.h says why).
std::unique_ptr<IClipboard> MakeTestModeClipboard();

} // namespace magerie
