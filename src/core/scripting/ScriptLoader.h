#pragma once

#include <string>
#include <cstdint>

namespace magerie {

// Handles loading JavaScript bundles from different sources
// - Debug: Load from file with hot-reload support
// - Release: Load QuickJS bytecode (bundle.bin) from app Resources;
//   plain bundle.js is preferred when present so dev/test flows and
//   local builds behave exactly as before
// - Future: Support user scripts/modding
class ScriptLoader {
public:
    // Set custom script path (for modding support). Paths ending in
    // ".bin" are treated as QuickJS bytecode (see LastLoadWasBytecode).
    static void SetScriptPath(const std::string& path);

    // Get the current script path
    static const std::string& GetScriptPath();

    // Load the main bundle (also stores resolved path for hot reload)
    // Returns empty string on failure
    static std::string LoadBundle();

    // True if the last successful LoadBundle returned QuickJS bytecode
    // (feed to JSRuntime::EvaluateBinary) rather than JS source
    static bool LastLoadWasBytecode();

    // Load a script from a specific path
    static std::string LoadScript(const std::string& path);

    // Load a binary file (QuickJS bytecode) from a specific path
    static std::string LoadScriptBinary(const std::string& path);

    // Check if we're in debug mode (file-based loading)
    static bool IsDebugMode();

    // Hot reload support
    // Returns the resolved bundle path (set after LoadBundle succeeds)
    static const std::string& GetResolvedBundlePath();

    // Check if bundle file has been modified since last load
    // Returns true if reload is needed
    static bool CheckForChanges();

    // Get file modification time (platform-specific)
    static int64_t GetFileModTime(const std::string& path);

private:
    // Try loading `path` (source or bytecode by extension); on success
    // records it as the resolved bundle and updates the bytecode flag
    static std::string TryLoadAndResolve(const std::string& path);

    static std::string s_scriptPath;
    static std::string s_resolvedPath;
    static int64_t s_lastModTime;
    static bool s_debugMode;
    static bool s_lastLoadWasBytecode;
};

} // namespace magerie
