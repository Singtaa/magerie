#include "clipboard/ClipboardTestMode.h"

#include "clipboard/Clipboard.h"
#include "fs/FileSystem.h"
#include "runtime/TestConfig.h"

#include <cstdlib>
#include <cstring>
#include <mutex>

namespace magerie {
namespace clipboard_testmode {

namespace {
// Guarded because the platform clipboard is callable from any thread that can
// reach a paste; the real pasteboard has its own locking, so the replacement
// needs its own rather than inheriting it.
std::mutex g_mutex;
std::string g_text;
std::string g_imagePath;
std::string g_imagePNG;
ClipboardFlavors g_flavors;
std::vector<std::string> g_filePaths;
int g_changeCount = 0;

// Every write replaces the whole clipboard.
void ClearLocked() {
    g_text.clear();
    g_imagePath.clear();
    g_imagePNG.clear();
    g_flavors = {};
    g_filePaths.clear();
}
}  // namespace

bool Enabled() {
    static const bool system = [] {
        const char* v = std::getenv("MAGERIE_TEST_SYSTEM_CLIPBOARD");
        return v && std::strcmp(v, "1") == 0;
    }();
    return g_testConfig.testMode && !system;
}

void SetText(const std::string& text) {
    std::lock_guard<std::mutex> lock(g_mutex);
    ClearLocked();         // a text write replaces clipboard contents
    g_text = text;
    ++g_changeCount;
}

bool HasImage() {
    std::lock_guard<std::mutex> lock(g_mutex);
    return !g_imagePath.empty() || !g_imagePNG.empty();
}

std::string ImagePath() {
    std::lock_guard<std::mutex> lock(g_mutex);
    return g_imagePath;
}

void SetImagePath(const std::string& path) {
    std::lock_guard<std::mutex> lock(g_mutex);
    ClearLocked();         // an image write replaces clipboard contents
    g_imagePath = path;
    ++g_changeCount;
}

std::string ImagePNG() {
    std::lock_guard<std::mutex> lock(g_mutex);
    return g_imagePNG;
}

void SetImagePNG(const std::string& png) {
    std::lock_guard<std::mutex> lock(g_mutex);
    ClearLocked();
    g_imagePNG = png;
    ++g_changeCount;
}

void SetContents(const std::string& text, const ClipboardFlavors& flavors,
                 const std::vector<std::string>& filePaths) {
    std::lock_guard<std::mutex> lock(g_mutex);
    ClearLocked();
    g_text = text;
    g_flavors = flavors;
    g_filePaths = filePaths;
    ++g_changeCount;
}

ClipboardFlavors Flavors() {
    std::lock_guard<std::mutex> lock(g_mutex);
    return g_flavors;
}

std::vector<std::string> FilePaths() {
    std::lock_guard<std::mutex> lock(g_mutex);
    return g_filePaths;
}

int GetChangeCount() {
    std::lock_guard<std::mutex> lock(g_mutex);
    return g_changeCount;
}

std::string GetText() {
    std::lock_guard<std::mutex> lock(g_mutex);
    return g_text;
}

}  // namespace clipboard_testmode

namespace {

// The whole clipboard in process memory: nothing reaches NSPasteboard or the
// Win32 clipboard. An image is held as the path it was set from, and read
// back as a copy of that file.
class TestModeClipboard final : public IClipboard {
public:
    void SetText(const std::string& text) override { clipboard_testmode::SetText(text); }
    std::string GetText() override { return clipboard_testmode::GetText(); }
    bool HasImage() override { return clipboard_testmode::HasImage(); }
    bool GetImageAsFile(const std::string& destPath) override {
        IFileSystem& fs = GetFileSystem();
        const std::string png = clipboard_testmode::ImagePNG();
        if (!png.empty()) {
            fs.Delete(destPath);
            return std::holds_alternative<FSVoid>(fs.WriteFile(destPath, png));
        }
        const std::string src = clipboard_testmode::ImagePath();
        if (src.empty()) return false;
        fs.Delete(destPath);
        return std::holds_alternative<FSVoid>(fs.CopyFileData(src, destPath, {}, false));
    }
    std::string GetImageSourceURL() override { return ""; }
    bool SetImageFromFile(const std::string& srcPath) override {
        if (!GetFileSystem().Exists(srcPath)) return false;
        clipboard_testmode::SetImagePath(srcPath);
        return true;
    }
    bool SetImagePNG(const std::string& png) override {
        if (png.empty()) return false;
        clipboard_testmode::SetImagePNG(png);
        return true;
    }
    // Tracks the process-local buffer, so callers that invalidate off the
    // change count (the pixel clipboard) see every write.
    int GetChangeCount() override { return clipboard_testmode::GetChangeCount(); }
    std::vector<std::string> GetFilePaths() override { return clipboard_testmode::FilePaths(); }
    void SetFlavors(const std::string& text, const ClipboardFlavors& flavors) override {
        ClipboardFlavors written;
        written.html = flavors.html;
        written.tsv = flavors.tsv;
        clipboard_testmode::SetContents(text, written, {});
    }
    ClipboardFlavors GetFlavors(size_t maxBytes) override {
        ClipboardFlavors f = clipboard_testmode::Flavors();
        auto cap = [&](std::string& s) {
            if (s.size() > maxBytes) { s.clear(); f.truncated = true; }
        };
        cap(f.html);
        cap(f.tsv);
        return f;
    }
};

}  // namespace

std::unique_ptr<IClipboard> MakeTestModeClipboard() {
    return std::make_unique<TestModeClipboard>();
}

}  // namespace magerie
