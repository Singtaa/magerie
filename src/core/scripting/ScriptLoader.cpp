#include "scripting/ScriptLoader.h"
#include "runtime/TestConfig.h"
#include <fstream>
#include <sstream>
#include <iostream>
#include <vector>
#include <sys/stat.h>

#if __APPLE__
#include <CoreFoundation/CoreFoundation.h>
#elif _WIN32
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#endif

namespace magerie {

std::string ScriptLoader::s_scriptPath;
std::string ScriptLoader::s_resolvedPath;
int64_t ScriptLoader::s_lastModTime = 0;
bool ScriptLoader::s_lastLoadWasBytecode = false;

// QuickJS bytecode bundles are identified by extension. Extension-based
// (not content-sniffed) so the choice is explicit and testable via
// --test=<path>.bin.
static bool IsBytecodePath(const std::string& path) {
    return path.size() >= 4 && path.compare(path.size() - 4, 4, ".bin") == 0;
}

// Debug mode loads js/dist first and hot-reloads it: a Debug build, or a
// dev run's build (MAGERIE_HOT_RELOAD, set only by run.sh --dev and run.ps1
// -Dev). Windows builds Release, so without the option -Dev never reloaded.
#if defined(NDEBUG) && !defined(MAGERIE_HOT_RELOAD)
bool ScriptLoader::s_debugMode = false;
#else
bool ScriptLoader::s_debugMode = true;
#endif

void ScriptLoader::SetScriptPath(const std::string& path) {
    s_scriptPath = path;
}

const std::string& ScriptLoader::GetScriptPath() {
    return s_scriptPath;
}

const std::string& ScriptLoader::GetResolvedBundlePath() {
    return s_resolvedPath;
}

bool ScriptLoader::IsDebugMode() {
    return s_debugMode;
}

int64_t ScriptLoader::GetFileModTime(const std::string& path) {
#if _WIN32
    struct _stat64 st;
    if (_stat64(path.c_str(), &st) == 0) {
        return static_cast<int64_t>(st.st_mtime);
    }
#else
    struct stat st;
    if (stat(path.c_str(), &st) == 0) {
        return static_cast<int64_t>(st.st_mtime);
    }
#endif
    return 0;
}

bool ScriptLoader::CheckForChanges() {
    if (s_resolvedPath.empty()) {
        return false;
    }

    int64_t currentModTime = GetFileModTime(s_resolvedPath);
    if (currentModTime > 0 && currentModTime != s_lastModTime) {
        std::cout << "ScriptLoader: File changed! old=" << s_lastModTime
                  << " new=" << currentModTime << std::endl;
        s_lastModTime = currentModTime;  // Update so we don't trigger again
        return true;
    }
    return false;
}

std::string ScriptLoader::LoadScript(const std::string& path) {
    std::ifstream file(path);
    if (!file.is_open()) {
        return "";
    }

    std::stringstream buffer;
    buffer << file.rdbuf();
    return buffer.str();
}

std::string ScriptLoader::LoadScriptBinary(const std::string& path) {
    // Binary mode is required: text mode on Windows would translate CRLF
    // and stop at a 0x1A byte, both of which occur in bytecode
    std::ifstream file(path, std::ios::binary);
    if (!file.is_open()) {
        return "";
    }

    std::stringstream buffer;
    buffer << file.rdbuf();
    return buffer.str();
}

bool ScriptLoader::LastLoadWasBytecode() {
    return s_lastLoadWasBytecode;
}

std::string ScriptLoader::TryLoadAndResolve(const std::string& path) {
    const bool bytecode = IsBytecodePath(path);
    std::string content = bytecode ? LoadScriptBinary(path) : LoadScript(path);
    if (!content.empty()) {
        s_resolvedPath = path;
        s_lastModTime = GetFileModTime(path);
        s_lastLoadWasBytecode = bytecode;
        std::cout << "ScriptLoader: Loaded bundle from " << path
                  << (bytecode ? " (bytecode)" : "") << std::endl;
    }
    return content;
}

std::string ScriptLoader::LoadBundle() {
    std::string content;
    s_lastLoadWasBytecode = false;

    // If custom path is set, use that first
    if (!s_scriptPath.empty()) {
        content = TryLoadAndResolve(s_scriptPath);
        if (!content.empty()) return content;
    }

    // Test mode: load test bundle instead
    if (g_testConfig.testMode) {
        std::vector<std::string> searchPaths = {
            "js/dist/test-bundle.js",
            "../js/dist/test-bundle.js",
            "../../js/dist/test-bundle.js",
            "../../../js/dist/test-bundle.js",
        };

        for (const auto& searchPath : searchPaths) {
            content = TryLoadAndResolve(searchPath);
            if (!content.empty()) return content;
        }
        std::cerr << "ScriptLoader: Test bundle not found" << std::endl;
        return "";
    }

    // Debug mode: try loading from project directory FIRST for hot reload
    if (s_debugMode) {
        std::vector<std::string> searchPaths = {
            "js/dist/bundle.js",
            "../js/dist/bundle.js",
            "../../js/dist/bundle.js",
            "../../../js/dist/bundle.js",
        };

        for (const auto& searchPath : searchPaths) {
            content = TryLoadAndResolve(searchPath);
            if (!content.empty()) return content;
        }
    }

    // In the fallbacks below, plain bundle.js is tried BEFORE bundle.bin
    // on purpose: local builds carry both (run.sh / run.ps1 copy a fresh
    // bundle.js on every launch, while bundle.bin only regenerates on a
    // C++ rebuild), so source-first can never run stale bytecode. Shipped
    // payloads contain ONLY bundle.bin — the release scripts prune
    // bundle.js — which is what flips a release install to bytecode.
#if __APPLE__
    // Fallback: Try to load from app bundle Resources
    CFBundleRef mainBundle = CFBundleGetMainBundle();
    if (mainBundle) {
        for (CFStringRef ext : { CFSTR("js"), CFSTR("bin") }) {
            CFURLRef bundleURL = CFBundleCopyResourceURL(mainBundle,
                                                          CFSTR("bundle"),
                                                          ext,
                                                          nullptr);
            if (bundleURL) {
                char path[PATH_MAX];
                if (CFURLGetFileSystemRepresentation(bundleURL, true,
                                                      (UInt8*)path, PATH_MAX)) {
                    CFRelease(bundleURL);
                    content = TryLoadAndResolve(path);
                    if (!content.empty()) return content;
                } else {
                    CFRelease(bundleURL);
                }
            }
        }
    }
#endif

#if _WIN32
    // Windows: Try loading from exe directory
    wchar_t exePath[MAX_PATH];
    if (GetModuleFileNameW(nullptr, exePath, MAX_PATH)) {
        std::wstring wpath(exePath);
        size_t lastSlash = wpath.find_last_of(L"\\/");
        if (lastSlash != std::wstring::npos) {
            std::wstring exeDir = wpath.substr(0, lastSlash);
            std::vector<std::wstring> searchPaths = {
                exeDir + L"\\Resources\\bundle.js",
                exeDir + L"\\bundle.js",
                exeDir + L"\\Resources\\bundle.bin",
                exeDir + L"\\bundle.bin",
            };
            for (const auto& wSearchPath : searchPaths) {
                std::string searchPath(wSearchPath.begin(), wSearchPath.end());
                content = TryLoadAndResolve(searchPath);
                if (!content.empty()) return content;
            }
        }
    }
#endif

    std::cerr << "ScriptLoader: No bundle found" << std::endl;
    return "";
}

} // namespace magerie
