#include "fs/FileSystem.h"
#include "runtime/PlatformServices.h"
#include <mutex>

namespace magerie {

std::string KeptAsidePath(const std::string& finalPath, int n) {
    const size_t slash = finalPath.find_last_of("/\\");
    const size_t nameStart = slash == std::string::npos ? 0 : slash + 1;
    size_t dot = finalPath.rfind('.');
    // No extension, or only a leading dot (".profile"): the suffix goes last.
    if (dot == std::string::npos || dot <= nameStart) dot = finalPath.size();
    return finalPath.substr(0, dot) + " (" + std::to_string(n) + ")" + finalPath.substr(dot);
}

// Glob Pattern Matching

// Match a single path component against a pattern (no ** support, just *)
bool MatchesGlobPattern(const std::string& text, const std::string& pattern) {
    size_t ti = 0, pi = 0;
    size_t textLen = text.size();
    size_t patLen = pattern.size();
    size_t starIdx = std::string::npos;
    size_t matchIdx = 0;

    while (ti < textLen) {
        if (pi < patLen && (pattern[pi] == '?' || pattern[pi] == text[ti])) {
            // Characters match or ? matches any single char
            ti++;
            pi++;
        } else if (pi < patLen && pattern[pi] == '*') {
            // * matches zero or more characters (except /)
            starIdx = pi;
            matchIdx = ti;
            pi++;
        } else if (starIdx != std::string::npos) {
            // Backtrack: try matching one more character with *
            pi = starIdx + 1;
            matchIdx++;
            ti = matchIdx;
        } else {
            // No match
            return false;
        }
    }

    // Check remaining pattern characters (must all be *)
    while (pi < patLen && pattern[pi] == '*') {
        pi++;
    }

    return pi == patLen;
}

// Check if path matches any ignore pattern
// Supports: * (any chars except /), ** (any path segments)
bool MatchesIgnorePattern(const std::string& path,
                          const std::vector<std::string>& patterns) {
    if (patterns.empty()) return false;

    // Extract just the filename for simple patterns
    size_t lastSlash = path.rfind('/');
    if (lastSlash == std::string::npos) lastSlash = path.rfind('\\');
    std::string filename = (lastSlash != std::string::npos)
        ? path.substr(lastSlash + 1)
        : path;

    // Also get path components for directory matching
    std::vector<std::string> pathComponents;
    size_t start = 0;
    for (size_t i = 0; i <= path.size(); i++) {
        if (i == path.size() || path[i] == '/' || path[i] == '\\') {
            if (i > start) {
                pathComponents.push_back(path.substr(start, i - start));
            }
            start = i + 1;
        }
    }

    for (const auto& pattern : patterns) {
        // Handle ** patterns (match any path depth)
        if (pattern.find("**") != std::string::npos) {
            // Pattern like ".git/**" or "node_modules/**"
            // Extract the prefix before **
            size_t starstar = pattern.find("**");
            std::string prefix = pattern.substr(0, starstar);

            // Remove trailing slash from prefix
            while (!prefix.empty() && (prefix.back() == '/' || prefix.back() == '\\')) {
                prefix.pop_back();
            }

            // Check if any path component matches the prefix
            for (const auto& component : pathComponents) {
                if (MatchesGlobPattern(component, prefix)) {
                    return true;
                }
            }
            continue;
        }

        // Handle patterns with / (directory patterns)
        if (pattern.find('/') != std::string::npos || pattern.find('\\') != std::string::npos) {
            // Full path pattern matching
            if (MatchesGlobPattern(path, pattern)) {
                return true;
            }
            continue;
        }

        // Simple filename pattern (e.g., "*.swp", ".DS_Store")
        if (MatchesGlobPattern(filename, pattern)) {
            return true;
        }

        // Also check if any path component matches (for directory names like ".git")
        for (const auto& component : pathComponents) {
            if (MatchesGlobPattern(component, pattern)) {
                return true;
            }
        }
    }

    return false;
}

IFileSystem& GetFileSystem() {
    return *Platform().fileSystem;
}

static std::mutex s_interruptMutex;
static std::string s_interruptSuffix;
static size_t s_interruptBytes = 0;

void InterruptNextWriteForTests(const std::string& pathSuffix, size_t bytes) {
    std::lock_guard<std::mutex> lock(s_interruptMutex);
    s_interruptSuffix = pathSuffix;
    s_interruptBytes = bytes;
}

bool WriteInterruptArmed() {
    std::lock_guard<std::mutex> lock(s_interruptMutex);
    return !s_interruptSuffix.empty();
}

static std::mutex s_replaceHookMutex;
static std::function<void(const std::string&)> s_replaceHook;

void SetBeforeReplaceForTests(std::function<void(const std::string& target)> hook) {
    std::lock_guard<std::mutex> lock(s_replaceHookMutex);
    s_replaceHook = std::move(hook);
}

void RunBeforeReplaceForTests(const std::string& target) {
    std::function<void(const std::string&)> hook;
    {
        std::lock_guard<std::mutex> lock(s_replaceHookMutex);
        hook.swap(s_replaceHook);
    }
    if (hook) hook(target);
}

static std::function<void(const std::string&)> s_restoreHook;

void SetBeforeRestoreForTests(std::function<void(const std::string& target)> hook) {
    std::lock_guard<std::mutex> lock(s_replaceHookMutex);
    s_restoreHook = std::move(hook);
}

void RunBeforeRestoreForTests(const std::string& target) {
    std::function<void(const std::string&)> hook;
    {
        std::lock_guard<std::mutex> lock(s_replaceHookMutex);
        hook.swap(s_restoreHook);
    }
    if (hook) hook(target);
}

namespace {
std::function<void(const std::string&)> AppendHook(const std::string& text) {
    if (text.empty()) return nullptr;
    return [text](const std::string& target) {
        IFileSystem& fs = GetFileSystem();
        auto read = fs.ReadFile(target);
        const std::string was = std::holds_alternative<std::string>(read) ? std::get<std::string>(read) : std::string();
        fs.WriteFile(target, was + text);
    };
}
} // namespace

void RaceNextReplaceForTests(const std::string& beforeReplace, const std::string& beforeRestore, bool deleteBeforeRestore) {
    SetBeforeReplaceForTests(AppendHook(beforeReplace));
    if (deleteBeforeRestore) {
        SetBeforeRestoreForTests([](const std::string& target) { GetFileSystem().Delete(target); });
    } else {
        SetBeforeRestoreForTests(AppendHook(beforeRestore));
    }
}

int64_t TakeWriteInterrupt(const std::string& path) {
    std::lock_guard<std::mutex> lock(s_interruptMutex);
    const std::string& sfx = s_interruptSuffix;
    if (sfx.empty() || path.size() < sfx.size()
        || path.compare(path.size() - sfx.size(), sfx.size(), sfx) != 0) {
        return -1;
    }
    s_interruptSuffix.clear();
    return static_cast<int64_t>(s_interruptBytes);
}

} // namespace magerie
