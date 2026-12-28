#pragma once

#include "scripting/JSRuntime.h"
#include "fs/FileSystem.h"
#include <unordered_map>
#include <memory>

namespace magerie {

// Callback data for file watching
struct WatchCallbackData {
    JSContext* ctx;
    ::JSValue callback;
    WatchHandle handle;

    ~WatchCallbackData() {
        if (ctx && !JS_IsUndefined(callback)) {
            JS_FreeValue(ctx, callback);
        }
    }
};

// Per-runtime state for file system bindings, owned by the JSRuntime
struct FileSystemBindingState {
    static constexpr const char* kName = "FileSystemBindingState";
    std::unordered_map<WatchHandle, std::shared_ptr<WatchCallbackData>> watchCallbacks;

    FileSystemBindingState() = default;
    // Ends every watch still running and frees its callback while the
    // context is alive (#748, App::TearDownJavaScript). The file system is
    // process-wide and outlives this App's runtime; a watch left running
    // called into it, and its data freed on it once unwatched.
    ~FileSystemBindingState();
    FileSystemBindingState(const FileSystemBindingState&) = delete;
    FileSystemBindingState& operator=(const FileSystemBindingState&) = delete;
};

class FileSystemBindings {
public:
    // Register all file system bindings on the magerie.fs namespace
    static void Register(JSRuntime& runtime, JSValue& magerie);
};

} // namespace magerie
