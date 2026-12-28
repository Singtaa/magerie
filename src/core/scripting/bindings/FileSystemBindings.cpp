#include "scripting/bindings/FileSystemBindings.h"
#include "scripting/bindings/JSBytes.h"
#include "scripting/bindings/TestOnlyBindings.h"
#include "scripting/JSBoundary.h"
#include "runtime/TestConfig.h"
#include "runtime/TestTempDir.h"
#include "runtime/ProcessCacheDir.h"
#include "runtime/AppDataDir.h"
#include "runtime/RealDataGuard.h"
#include "fs/FileSystem.h"
#include "fs/Quarantine.h"
#include "scripting/JSCallSafe.h"
#include <memory>
#include <string>
#include <sys/stat.h>
#ifdef _WIN32
    #include <io.h>
#endif

namespace magerie {

// Helper to convert FileStats to JS object
static ::JSValue FileStatsToJS(JSContext* ctx, const FileStats& stats) {
    ::JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "name", JS_NewString(ctx, stats.name.c_str()));
    JS_SetPropertyStr(ctx, obj, "path", JS_NewString(ctx, stats.path.c_str()));
    JS_SetPropertyStr(ctx, obj, "isDirectory", JS_NewBool(ctx, stats.isDirectory));
    JS_SetPropertyStr(ctx, obj, "isFile", JS_NewBool(ctx, stats.isFile));
    JS_SetPropertyStr(ctx, obj, "size", JS_NewFloat64(ctx, static_cast<double>(stats.size)));
    JS_SetPropertyStr(ctx, obj, "createdAt", JS_NewFloat64(ctx, static_cast<double>(stats.createdAt)));
    JS_SetPropertyStr(ctx, obj, "modifiedAt", JS_NewFloat64(ctx, static_cast<double>(stats.modifiedAt)));
    JS_SetPropertyStr(ctx, obj, "mode", JS_NewUint32(ctx, stats.mode));
    return obj;
}

// Helper to convert FSError to JS object
static ::JSValue FSErrorToJS(JSContext* ctx, const FSError& error) {
    ::JSValue obj = JS_NewObject(ctx);

    const char* codeStr;
    switch (error.code) {
        case FSErrorCode::NotFound: codeStr = "NOT_FOUND"; break;
        case FSErrorCode::Permission: codeStr = "PERMISSION"; break;
        case FSErrorCode::IsDirectory: codeStr = "IS_DIRECTORY"; break;
        case FSErrorCode::NotDirectory: codeStr = "NOT_DIRECTORY"; break;
        case FSErrorCode::AlreadyExists: codeStr = "ALREADY_EXISTS"; break;
        case FSErrorCode::NotEmpty: codeStr = "NOT_EMPTY"; break;
        case FSErrorCode::InvalidPath: codeStr = "INVALID_PATH"; break;
        default: codeStr = "UNKNOWN"; break;
    }

    JS_SetPropertyStr(ctx, obj, "code", JS_NewString(ctx, codeStr));
    JS_SetPropertyStr(ctx, obj, "message", JS_NewString(ctx, error.message.c_str()));
    JS_SetPropertyStr(ctx, obj, "path", JS_NewString(ctx, error.path.c_str()));
    return obj;
}

// Helper to create success result { ok: true, value: ... }
template<typename T>
static ::JSValue CreateSuccessResult(JSContext* ctx, T valueCreator) {
    ::JSValue result = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, result, "ok", JS_NewBool(ctx, true));
    JS_SetPropertyStr(ctx, result, "value", valueCreator());
    return result;
}

// Helper to create error result { ok: false, error: ... }
static ::JSValue CreateErrorResult(JSContext* ctx, const FSError& error) {
    ::JSValue result = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, result, "ok", JS_NewBool(ctx, false));
    JS_SetPropertyStr(ctx, result, "error", FSErrorToJS(ctx, error));
    return result;
}

// This runtime's file system state
static FileSystemBindingState* GetFSState(JSContext* ctx) {
    return JSRuntime::FindState<FileSystemBindingState>(ctx);
}

FileSystemBindingState::~FileSystemBindingState() {
    for (auto& [handle, data] : watchCallbacks) {
        GetFileSystem().Unwatch(handle);
        if (data && data->ctx) {
            JS_FreeValue(data->ctx, data->callback);
            data->ctx = nullptr;
            data->callback = JS_UNDEFINED;
        }
    }
}

void FileSystemBindings::Register(JSRuntime& runtime, JSValue& magerie) {
    JSContext* ctx = runtime.GetContext();

    // Create fs namespace
    auto fs = runtime.NewObject();

    // Reading Operations

    fs.SetProperty("exists", runtime.NewFunction("exists",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1) return JSValue(c, JS_NewBool(c, false));

            const char* path = JS_ToCString(c, argv[0]);
            if (!path) return JSValue(c, JS_NewBool(c, false));

            bool result = GetFileSystem().Exists(path);
            JS_FreeCString(c, path);
            return JSValue(c, JS_NewBool(c, result));
        }));

    fs.SetProperty("volumeOf", runtime.NewFunction("volumeOf",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1) return JSValue(c, JS_NewString(c, VolumeKindName(VolumeKind::Unknown)));
            const char* path = JS_ToCString(c, argv[0]);
            if (!path) return JSValue(c, JS_NewString(c, VolumeKindName(VolumeKind::Unknown)));
            const VolumeKind kind = GetFileSystem().VolumeOf(path);
            JS_FreeCString(c, path);
            return JSValue(c, JS_NewString(c, VolumeKindName(kind)));
        }));

    fs.SetProperty("clearQuarantine", runtime.NewFunction("clearQuarantine",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1) return JSValue(c, JS_NewBool(c, false));
            const char* path = JS_ToCString(c, argv[0]);
            if (!path) return JSValue(c, JS_NewBool(c, false));
            bool ok = ClearQuarantine(path);
            JS_FreeCString(c, path);
            return JSValue(c, JS_NewBool(c, ok));
        }));

    fs.SetProperty("stat", runtime.NewFunction("stat",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1) return JSValue(c, JS_UNDEFINED);

            const char* path = JS_ToCString(c, argv[0]);
            if (!path) return JSValue(c, JS_UNDEFINED);

            auto result = GetFileSystem().Stat(path);
            JS_FreeCString(c, path);

            if (std::holds_alternative<FileStats>(result)) {
                return JSValue(c, CreateSuccessResult(c, [&]() {
                    return FileStatsToJS(c, std::get<FileStats>(result));
                }));
            } else {
                return JSValue(c, CreateErrorResult(c, std::get<FSError>(result)));
            }
        }));

    fs.SetProperty("readDir", runtime.NewFunction("readDir",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1) return JSValue(c, JS_UNDEFINED);

            const char* path = JS_ToCString(c, argv[0]);
            if (!path) return JSValue(c, JS_UNDEFINED);

            // Parse options
            ReadDirOptions options;
            if (argc >= 2 && JS_IsObject(argv[1])) {
                ::JSValue hidden = JS_GetPropertyStr(c, argv[1], "includeHidden");
                if (JS_IsBool(hidden)) {
                    options.includeHidden = JS_ToBool(c, hidden);
                }
                JS_FreeValue(c, hidden);

                ::JSValue recursive = JS_GetPropertyStr(c, argv[1], "recursive");
                if (JS_IsBool(recursive)) {
                    options.recursive = JS_ToBool(c, recursive);
                }
                JS_FreeValue(c, recursive);

                ::JSValue maxDepth = JS_GetPropertyStr(c, argv[1], "maxDepth");
                if (JS_IsNumber(maxDepth)) {
                    double d;
                    JS_ToFloat64(c, &d, maxDepth);
                    options.maxDepth = static_cast<int>(d);
                }
                JS_FreeValue(c, maxDepth);
            }

            auto result = GetFileSystem().ReadDir(path, options);
            JS_FreeCString(c, path);

            if (std::holds_alternative<std::vector<FileStats>>(result)) {
                return JSValue(c, CreateSuccessResult(c, [&]() {
                    auto& entries = std::get<std::vector<FileStats>>(result);
                    ::JSValue arr = JS_NewArray(c);
                    for (size_t i = 0; i < entries.size(); i++) {
                        JS_SetPropertyUint32(c, arr, static_cast<uint32_t>(i),
                                            FileStatsToJS(c, entries[i]));
                    }
                    return arr;
                }));
            } else {
                return JSValue(c, CreateErrorResult(c, std::get<FSError>(result)));
            }
        }));

    fs.SetProperty("readFile", runtime.NewFunction("readFile",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1) return JSValue(c, JS_UNDEFINED);

            const char* path = JS_ToCString(c, argv[0]);
            if (!path) return JSValue(c, JS_UNDEFINED);

            auto result = GetFileSystem().ReadFile(path);
            JS_FreeCString(c, path);

            if (std::holds_alternative<std::string>(result)) {
                return JSValue(c, CreateSuccessResult(c, [&]() {
                    return JS_NewString(c, std::get<std::string>(result).c_str());
                }));
            } else {
                return JSValue(c, CreateErrorResult(c, std::get<FSError>(result)));
            }
        }));

    fs.SetProperty("readFileBuffer", runtime.NewFunction("readFileBuffer",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1) return JSValue(c, JS_UNDEFINED);

            const char* path = JS_ToCString(c, argv[0]);
            if (!path) return JSValue(c, JS_UNDEFINED);

            auto result = GetFileSystem().ReadFileBuffer(path);
            JS_FreeCString(c, path);

            if (std::holds_alternative<std::vector<uint8_t>>(result)) {
                return JSValue(c, CreateSuccessResult(c, [&]() {
                    auto& data = std::get<std::vector<uint8_t>>(result);
                    return JS_NewArrayBufferCopy(c, data.data(), data.size());
                }));
            } else {
                return JSValue(c, CreateErrorResult(c, std::get<FSError>(result)));
            }
        }));

    // readFileBase64(path: string): FSResult<string>
    // Reads a file and returns its contents as a base64-encoded string.
    // Performs encoding natively for performance (avoids JS-side encoding of large buffers).
    static const char b64Table[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    fs.SetProperty("readFileBase64", runtime.NewFunction("readFileBase64",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1) return JSValue(c, JS_UNDEFINED);

            const char* path = JS_ToCString(c, argv[0]);
            if (!path) return JSValue(c, JS_UNDEFINED);

            auto result = GetFileSystem().ReadFileBuffer(path);
            JS_FreeCString(c, path);

            if (std::holds_alternative<std::vector<uint8_t>>(result)) {
                auto& data = std::get<std::vector<uint8_t>>(result);

                // Base64 encode in C++
                size_t inLen = data.size();
                size_t outLen = 4 * ((inLen + 2) / 3);
                std::string b64(outLen, '=');
                size_t j = 0;
                for (size_t i = 0; i < inLen; i += 3) {
                    uint8_t a = data[i];
                    uint8_t b = (i + 1 < inLen) ? data[i + 1] : 0;
                    uint8_t cb = (i + 2 < inLen) ? data[i + 2] : 0;
                    b64[j++] = b64Table[a >> 2];
                    b64[j++] = b64Table[((a & 3) << 4) | (b >> 4)];
                    if (i + 1 < inLen) b64[j++] = b64Table[((b & 15) << 2) | (cb >> 6)];
                    if (i + 2 < inLen) b64[j++] = b64Table[cb & 63];
                }

                return JSValue(c, CreateSuccessResult(c, [&]() {
                    return JS_NewStringLen(c, b64.c_str(), b64.size());
                }));
            } else {
                return JSValue(c, CreateErrorResult(c, std::get<FSError>(result)));
            }
        }));

    // Writing Operations

    fs.SetProperty("writeFile", runtime.NewFunction("writeFile",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 2) return JSValue(c, JS_UNDEFINED);

            const char* path = JS_ToCString(c, argv[0]);
            if (!path) return JSValue(c, JS_UNDEFINED);

            const char* content = JS_ToCString(c, argv[1]);
            if (!content) {
                JS_FreeCString(c, path);
                return JSValue(c, JS_UNDEFINED);
            }

            auto result = GetFileSystem().WriteFile(path, content);
            JS_FreeCString(c, path);
            JS_FreeCString(c, content);

            if (std::holds_alternative<FSVoid>(result)) {
                return JSValue(c, CreateSuccessResult(c, [&]() {
                    return JS_UNDEFINED;
                }));
            } else {
                return JSValue(c, CreateErrorResult(c, std::get<FSError>(result)));
            }
        }));

    fs.SetProperty("writeFileAtomic", runtime.NewFunction("writeFileAtomic",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 2) return JSValue(c, JS_UNDEFINED);
            const char* path = JS_ToCString(c, argv[0]);
            if (!path) return JSValue(c, JS_UNDEFINED);
            size_t len = 0;
            const char* content = JS_ToCStringLen(c, &len, argv[1]);
            if (!content) {
                JS_FreeCString(c, path);
                return JSValue(c, JS_UNDEFINED);
            }
            int32_t mode = 0600;
            bool exclusive = false;
            if (argc >= 3 && JS_IsObject(argv[2])) {
                ::JSValue m = JS_GetPropertyStr(c, argv[2], "mode");
                if (JS_IsNumber(m)) JS_ToInt32(c, &mode, m);
                JS_FreeValue(c, m);
                ::JSValue x = JS_GetPropertyStr(c, argv[2], "exclusive");
                exclusive = JS_ToBool(c, x) == 1;
                JS_FreeValue(c, x);
            }
            auto result = GetFileSystem().WriteFileAtomic(path, std::string(content, len), mode, exclusive);
            JS_FreeCString(c, path);
            JS_FreeCString(c, content);
            if (std::holds_alternative<AtomicWriteOutcome>(result)) {
                bool written = std::get<AtomicWriteOutcome>(result) == AtomicWriteOutcome::Written;
                return JSValue(c, CreateSuccessResult(c, [&]() {
                    return JS_NewString(c, written ? "written" : "exists");
                }));
            }
            return JSValue(c, CreateErrorResult(c, std::get<FSError>(result)));
        }));

    SetTestOnlyProperty(fs, "_interruptNextWriteForTests", runtime.NewFunction("_interruptNextWriteForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 2) return JSValue(c, JS_UNDEFINED);
            const char* sfx = JS_ToCString(c, argv[0]);
            if (!sfx) return JSValue(c, JS_UNDEFINED);
            int64_t bytes = 0;
            JS_ToInt64(c, &bytes, argv[1]);
            InterruptNextWriteForTests(sfx, static_cast<size_t>(bytes < 0 ? 0 : bytes));
            JS_FreeCString(c, sfx);
            return JSValue(c, JS_UNDEFINED);
        }));

    SetTestOnlyProperty(fs, "_holdFileForTests", runtime.NewFunction("_holdFileForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 3) return JSValue(c, JS_NewBool(c, false));
            const char* path = JS_ToCString(c, argv[0]);
            const char* share = JS_ToCString(c, argv[1]);
            int32_t ms = 0;
            JS_ToInt32(c, &ms, argv[2]);
            const bool held = path && share && HoldFileForTests(path, share, ms);
            if (path) JS_FreeCString(c, path);
            if (share) JS_FreeCString(c, share);
            return JSValue(c, JS_NewBool(c, held));
        }));

    SetTestOnlyProperty(fs, "_holdDeleteProbesForTests", runtime.NewFunction("_holdDeleteProbesForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            int32_t ms = 0;
            if (argc >= 1) JS_ToInt32(c, &ms, argv[0]);
            return JSValue(c, JS_NewBool(c, HoldDeleteProbesForTests(ms)));
        }));

    SetTestOnlyProperty(fs, "_deleteProbesHeldForTests", runtime.NewFunction("_deleteProbesHeldForTests",
        [](JSContext* c, int, ::JSValue*) {
            return JSValue(c, JS_NewInt32(c, DeleteProbesHeldForTests()));
        }));

    // _deletePendingForTests(path, releaseAfterMs): another program's delete
    // that leaves the name delete-pending until its handle closes
    // (DeletePendingForTests, #1117). False off Windows.
    SetTestOnlyProperty(fs, "_deletePendingForTests", runtime.NewFunction("_deletePendingForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 2) return JSValue(c, JS_NewBool(c, false));
            const char* path = JS_ToCString(c, argv[0]);
            int32_t ms = 0;
            JS_ToInt32(c, &ms, argv[1]);
            const bool pending = path && DeletePendingForTests(path, ms);
            if (path) JS_FreeCString(c, path);
            return JSValue(c, JS_NewBool(c, pending));
        }));

    SetTestOnlyProperty(fs, "_raceNextReplaceForTests", runtime.NewFunction("_raceNextReplaceForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            auto str = [&](int i) {
                std::string out;
                if (i < argc && JS_IsString(argv[i])) {
                    if (const char* p = JS_ToCString(c, argv[i])) { out = p; JS_FreeCString(c, p); }
                }
                return out;
            };
            RaceNextReplaceForTests(str(0), str(1), argc > 2 && JS_ToBool(c, argv[2]) == 1);
            return JSValue(c, JS_UNDEFINED);
        }));

    SetTestOnlyProperty(fs, "_symlinkForTests", runtime.NewFunction("_symlinkForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 2) return JSValue(c, JS_NewBool(c, false));
            const char* target = JS_ToCString(c, argv[0]);
            const char* link = JS_ToCString(c, argv[1]);
            const bool made = target && link && SymlinkForTests(target, link);
            if (target) JS_FreeCString(c, target);
            if (link) JS_FreeCString(c, link);
            return JSValue(c, JS_NewBool(c, made));
        }));

    SetTestOnlyProperty(fs, "_junctionForTests", runtime.NewFunction("_junctionForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 2) return JSValue(c, JS_NewBool(c, false));
            const char* target = JS_ToCString(c, argv[0]);
            const char* link = JS_ToCString(c, argv[1]);
            const bool made = target && link && JunctionForTests(target, link);
            if (target) JS_FreeCString(c, target);
            if (link) JS_FreeCString(c, link);
            return JSValue(c, JS_NewBool(c, made));
        }));

    SetTestOnlyProperty(fs, "_isExcludedFromBackupForTests", runtime.NewFunction("_isExcludedFromBackupForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1) return JSValue(c, JS_NewBool(c, false));
            const char* path = JS_ToCString(c, argv[0]);
            const bool excluded = path && GetFileSystem().IsExcludedFromBackup(path);
            if (path) JS_FreeCString(c, path);
            return JSValue(c, JS_NewBool(c, excluded));
        }));

    fs.SetProperty("_writeInterruptArmed", runtime.NewFunction("_writeInterruptArmed",
        [](JSContext* c, int, ::JSValue*) {
            return JSValue(c, JS_NewBool(c, WriteInterruptArmed()));
        }));

    fs.SetProperty("ensurePrivateDir", runtime.NewFunction("ensurePrivateDir",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1) return JSValue(c, JS_UNDEFINED);
            const char* path = JS_ToCString(c, argv[0]);
            if (!path) return JSValue(c, JS_UNDEFINED);
            auto result = GetFileSystem().EnsurePrivateDir(path);
            JS_FreeCString(c, path);
            if (std::holds_alternative<FSVoid>(result)) {
                return JSValue(c, CreateSuccessResult(c, [&]() { return JS_UNDEFINED; }));
            }
            return JSValue(c, CreateErrorResult(c, std::get<FSError>(result)));
        }));

    fs.SetProperty("chmod", runtime.NewFunction("chmod",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            auto makeResult = [&](bool ok) {
                ::JSValue obj = JS_NewObject(c);
                JS_SetPropertyStr(c, obj, "ok", JS_NewBool(c, ok));
                return JSValue(c, obj);
            };
            if (argc < 2) return makeResult(false);
            const char* path = JS_ToCString(c, argv[0]);
            if (!path) return makeResult(false);
            int32_t mode = 0;
            JS_ToInt32(c, &mode, argv[1]);
#ifdef _WIN32
            bool ok = (_chmod(path, _S_IREAD | _S_IWRITE) == 0);
#else
            bool ok = (::chmod(path, static_cast<mode_t>(mode)) == 0);
#endif
            JS_FreeCString(c, path);
            return makeResult(ok);
        }));

    fs.SetProperty("writeFileBuffer", runtime.NewFunction("writeFileBuffer",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 2) return JSValue(c, JS_UNDEFINED);

            const char* path = JS_ToCString(c, argv[0]);
            if (!path) return JSValue(c, JS_UNDEFINED);

            size_t size;
            uint8_t* data = ReadJSBytes(c, &size, argv[1]);
            if (!data) {
                JS_FreeCString(c, path);
                return JSValue(c, JS_UNDEFINED);
            }

            std::vector<uint8_t> content(data, data + size);
            auto result = GetFileSystem().WriteFileBuffer(path, content);
            JS_FreeCString(c, path);

            if (std::holds_alternative<FSVoid>(result)) {
                return JSValue(c, CreateSuccessResult(c, [&]() {
                    return JS_UNDEFINED;
                }));
            } else {
                return JSValue(c, CreateErrorResult(c, std::get<FSError>(result)));
            }
        }));

    fs.SetProperty("mkdir", runtime.NewFunction("mkdir",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1) return JSValue(c, JS_UNDEFINED);

            const char* path = JS_ToCString(c, argv[0]);
            if (!path) return JSValue(c, JS_UNDEFINED);

            auto result = GetFileSystem().Mkdir(path);
            JS_FreeCString(c, path);

            if (std::holds_alternative<FSVoid>(result)) {
                return JSValue(c, CreateSuccessResult(c, [&]() {
                    return JS_UNDEFINED;
                }));
            } else {
                return JSValue(c, CreateErrorResult(c, std::get<FSError>(result)));
            }
        }));

    // Modifying Operations

    fs.SetProperty("rename", runtime.NewFunction("rename",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 2) return JSValue(c, JS_UNDEFINED);

            const char* oldPath = JS_ToCString(c, argv[0]);
            if (!oldPath) return JSValue(c, JS_UNDEFINED);

            const char* newPath = JS_ToCString(c, argv[1]);
            if (!newPath) {
                JS_FreeCString(c, oldPath);
                return JSValue(c, JS_UNDEFINED);
            }

            auto result = GetFileSystem().Rename(oldPath, newPath);
            JS_FreeCString(c, oldPath);
            JS_FreeCString(c, newPath);

            if (std::holds_alternative<FSVoid>(result)) {
                return JSValue(c, CreateSuccessResult(c, [&]() {
                    return JS_UNDEFINED;
                }));
            } else {
                return JSValue(c, CreateErrorResult(c, std::get<FSError>(result)));
            }
        }));

    fs.SetProperty("copy", runtime.NewFunction("copy",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 2) return JSValue(c, JS_UNDEFINED);

            const char* srcPath = JS_ToCString(c, argv[0]);
            if (!srcPath) return JSValue(c, JS_UNDEFINED);

            const char* destPath = JS_ToCString(c, argv[1]);
            if (!destPath) {
                JS_FreeCString(c, srcPath);
                return JSValue(c, JS_UNDEFINED);
            }

            auto result = GetFileSystem().Copy(srcPath, destPath);
            JS_FreeCString(c, srcPath);
            JS_FreeCString(c, destPath);

            if (std::holds_alternative<FSVoid>(result)) {
                return JSValue(c, CreateSuccessResult(c, [&]() {
                    return JS_UNDEFINED;
                }));
            } else {
                return JSValue(c, CreateErrorResult(c, std::get<FSError>(result)));
            }
        }));

    fs.SetProperty("delete", runtime.NewFunction("delete",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1) return JSValue(c, JS_UNDEFINED);

            const char* path = JS_ToCString(c, argv[0]);
            if (!path) return JSValue(c, JS_UNDEFINED);

            auto result = GetFileSystem().Delete(path);
            JS_FreeCString(c, path);

            if (std::holds_alternative<FSVoid>(result)) {
                return JSValue(c, CreateSuccessResult(c, [&]() {
                    return JS_UNDEFINED;
                }));
            } else {
                return JSValue(c, CreateErrorResult(c, std::get<FSError>(result)));
            }
        }));

    fs.SetProperty("deleteRecursive", runtime.NewFunction("deleteRecursive",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1) return JSValue(c, JS_UNDEFINED);

            const char* path = JS_ToCString(c, argv[0]);
            if (!path) return JSValue(c, JS_UNDEFINED);

            auto result = GetFileSystem().DeleteRecursive(path);
            JS_FreeCString(c, path);

            if (std::holds_alternative<FSVoid>(result)) {
                return JSValue(c, CreateSuccessResult(c, [&]() {
                    return JS_UNDEFINED;
                }));
            } else {
                return JSValue(c, CreateErrorResult(c, std::get<FSError>(result)));
            }
        }));

    // Watching

    fs.SetProperty("watch", runtime.NewFunction("watch",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 2) return JSValue(c, JS_UNDEFINED);

            const char* path = JS_ToCString(c, argv[0]);
            if (!path) return JSValue(c, JS_UNDEFINED);

            if (!JS_IsFunction(c, argv[1])) {
                JS_FreeCString(c, path);
                return JSValue(c, JS_UNDEFINED);
            }

            // Parse options
            WatchOptions options;
            if (argc >= 3 && JS_IsObject(argv[2])) {
                ::JSValue recursive = JS_GetPropertyStr(c, argv[2], "recursive");
                if (JS_IsBool(recursive)) {
                    options.recursive = JS_ToBool(c, recursive);
                }
                JS_FreeValue(c, recursive);

                ::JSValue debounce = JS_GetPropertyStr(c, argv[2], "debounce");
                if (JS_IsNumber(debounce)) {
                    double d;
                    JS_ToFloat64(c, &d, debounce);
                    options.debounceMs = static_cast<int>(d);
                }
                JS_FreeValue(c, debounce);

                // Parse ignorePatterns array
                ::JSValue patterns = JS_GetPropertyStr(c, argv[2], "ignorePatterns");
                if (JS_IsArray(patterns)) {
                    // Clear default patterns if user provided custom ones
                    options.ignorePatterns.clear();

                    ::JSValue lenVal = JS_GetPropertyStr(c, patterns, "length");
                    int32_t len = 0;
                    JS_ToInt32(c, &len, lenVal);
                    JS_FreeValue(c, lenVal);

                    for (int32_t i = 0; i < len; i++) {
                        ::JSValue item = JS_GetPropertyUint32(c, patterns, static_cast<uint32_t>(i));
                        const char* pattern = JS_ToCString(c, item);
                        if (pattern) {
                            options.ignorePatterns.push_back(pattern);
                            JS_FreeCString(c, pattern);
                        }
                        JS_FreeValue(c, item);
                    }
                }
                JS_FreeValue(c, patterns);
            }

            // Create callback data
            auto callbackData = std::make_shared<WatchCallbackData>();
            callbackData->ctx = c;
            callbackData->callback = JS_DupValue(c, argv[1]);

            std::string pathStr = path;
            JS_FreeCString(c, path);

            // Create watch callback
            WatchHandle handle = GetFileSystem().Watch(pathStr,
                [callbackData](const WatchEvent& event) {
                    if (!callbackData->ctx) return;

                    // Create JS event object
                    ::JSValue jsEvent = JS_NewObject(callbackData->ctx);

                    const char* typeStr;
                    switch (event.type) {
                        case WatchEventType::Create: typeStr = "create"; break;
                        case WatchEventType::Modify: typeStr = "modify"; break;
                        case WatchEventType::Delete: typeStr = "delete"; break;
                        case WatchEventType::Rename: typeStr = "rename"; break;
                    }
                    JS_SetPropertyStr(callbackData->ctx, jsEvent, "type",
                                     JS_NewString(callbackData->ctx, typeStr));
                    JS_SetPropertyStr(callbackData->ctx, jsEvent, "path",
                                     JS_NewString(callbackData->ctx, event.path.c_str()));
                    if (!event.oldPath.empty()) {
                        JS_SetPropertyStr(callbackData->ctx, jsEvent, "oldPath",
                                         JS_NewString(callbackData->ctx, event.oldPath.c_str()));
                    }

                    // Call the callback using SafeJSCall to prevent reentrancy crash
                    ::JSValue result = SafeJSCall(callbackData->ctx, callbackData->callback,
                                                  JS_UNDEFINED, 1, &jsEvent, "fs.watch callback");
                    JS_FreeValue(callbackData->ctx, result);
                    JS_FreeValue(callbackData->ctx, jsEvent);
                },
                options);

            callbackData->handle = handle;
            auto* fsState = GetFSState(c);
            if (fsState) {
                fsState->watchCallbacks[handle] = callbackData;
            }

            // Create return object with unsubscribe method
            ::JSValue result = JS_NewObject(c);

            // Store handle for unsubscribe
            JS_SetPropertyStr(c, result, "_handle", JS_NewInt64(c, static_cast<int64_t>(handle)));

            // Create unsubscribe function
            JS_SetPropertyStr(c, result, "unsubscribe",
                NewGuardedCFunction(c, [](JSContext* ctx, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
                    ::JSValue handleVal = JS_GetPropertyStr(ctx, thisVal, "_handle");
                    int64_t handle;
                    JS_ToInt64(ctx, &handle, handleVal);
                    JS_FreeValue(ctx, handleVal);

                    GetFileSystem().Unwatch(static_cast<WatchHandle>(handle));
                    auto* fsState = GetFSState(ctx);
                    if (fsState) {
                        fsState->watchCallbacks.erase(static_cast<WatchHandle>(handle));
                    }

                    return JS_UNDEFINED;
                }, "unsubscribe", 0));

            return JSValue(c, result);
        }));

    // Path Utilities

    fs.SetProperty("join", runtime.NewFunction("join",
        [](JSContext* c, int argc, ::JSValue* argv) {
            std::vector<std::string> segments;
            for (int i = 0; i < argc; i++) {
                const char* seg = JS_ToCString(c, argv[i]);
                if (seg) {
                    segments.push_back(seg);
                    JS_FreeCString(c, seg);
                }
            }
            std::string result = GetFileSystem().Join(segments);
            return JSValue(c, JS_NewString(c, result.c_str()));
        }));

    fs.SetProperty("dirname", runtime.NewFunction("dirname",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1) return JSValue(c, JS_NewString(c, ""));

            const char* path = JS_ToCString(c, argv[0]);
            if (!path) return JSValue(c, JS_NewString(c, ""));

            std::string result = GetFileSystem().Dirname(path);
            JS_FreeCString(c, path);
            return JSValue(c, JS_NewString(c, result.c_str()));
        }));

    fs.SetProperty("basename", runtime.NewFunction("basename",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1) return JSValue(c, JS_NewString(c, ""));

            const char* path = JS_ToCString(c, argv[0]);
            if (!path) return JSValue(c, JS_NewString(c, ""));

            std::string result = GetFileSystem().Basename(path);
            JS_FreeCString(c, path);
            return JSValue(c, JS_NewString(c, result.c_str()));
        }));

    fs.SetProperty("extname", runtime.NewFunction("extname",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1) return JSValue(c, JS_NewString(c, ""));

            const char* path = JS_ToCString(c, argv[0]);
            if (!path) return JSValue(c, JS_NewString(c, ""));

            std::string result = GetFileSystem().Extname(path);
            JS_FreeCString(c, path);
            return JSValue(c, JS_NewString(c, result.c_str()));
        }));

    fs.SetProperty("resolve", runtime.NewFunction("resolve",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1) return JSValue(c, JS_NewString(c, ""));

            const char* path = JS_ToCString(c, argv[0]);
            if (!path) return JSValue(c, JS_NewString(c, ""));

            std::string result = GetFileSystem().Resolve(path);
            JS_FreeCString(c, path);
            return JSValue(c, JS_NewString(c, result.c_str()));
        }));

    fs.SetProperty("readLink", runtime.NewFunction("readLink",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1) return JSValue(c, JS_NewString(c, ""));
            const char* path = JS_ToCString(c, argv[0]);
            if (!path) return JSValue(c, JS_NewString(c, ""));
            std::string named = GetFileSystem().ReadLink(path);
            JS_FreeCString(c, path);
            return JSValue(c, JS_NewString(c, named.c_str()));
        }));

    fs.SetProperty("processCacheDir", runtime.NewFunction("processCacheDir",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1) return JSValue(c, JS_NewString(c, ""));

            const char* name = JS_ToCString(c, argv[0]);
            if (!name) return JSValue(c, JS_NewString(c, ""));

            const std::string base = g_testConfig.testMode ? TestTempDir::ForProcess() : GetFileSystem().TempDir();
            std::string result = ProcessCacheDir::For(base, name);
            JS_FreeCString(c, name);
            return JSValue(c, JS_NewString(c, result.c_str()));
        }));

    // Properties

    // separator: string (read-only)
    ::JSValue separatorVal = JS_NewString(ctx, GetFileSystem().Separator().c_str());
    JS_DefinePropertyGetSet(ctx, fs.Raw(), JS_NewAtom(ctx, "separator"),
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue, int, ::JSValue*) -> ::JSValue {
            return JS_NewString(c, GetFileSystem().Separator().c_str());
        }, "getSeparator", 0),
        JS_UNDEFINED,
        JS_PROP_HAS_GET);
    JS_FreeValue(ctx, separatorVal);

    // homeDir: string (read-only)
    JS_DefinePropertyGetSet(ctx, fs.Raw(), JS_NewAtom(ctx, "homeDir"),
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue, int, ::JSValue*) -> ::JSValue {
            return JS_NewString(c, GetFileSystem().HomeDir().c_str());
        }, "getHomeDir", 0),
        JS_UNDEFINED,
        JS_PROP_HAS_GET);

    // appDataDir / agentDir / appDataIsDev / userLibraryDir / extensionsDir (read-only,
    // runtime/AppDataDir.h): the user's Magerie data (~/.magerie, or ~/.magerie-dev
    // for a dev launch; the process's own under --test, #1403), the agent-discovery dir every build shares
    // (~/.magerie; the process's own under --test), which side this launch
    // is on, the User Library and the extensions folder (each the process's
    // own under --test).
    JS_DefinePropertyGetSet(ctx, fs.Raw(), JS_NewAtom(ctx, "appDataDir"),
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue, int, ::JSValue*) -> ::JSValue {
            return JS_NewString(c, AppData::ScriptDir(GetFileSystem()).c_str());
        }, "getAppDataDir", 0),
        JS_UNDEFINED,
        JS_PROP_HAS_GET);
    JS_DefinePropertyGetSet(ctx, fs.Raw(), JS_NewAtom(ctx, "agentDir"),
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue, int, ::JSValue*) -> ::JSValue {
            return JS_NewString(c, AppData::AgentDir(GetFileSystem()).c_str());
        }, "getAgentDir", 0),
        JS_UNDEFINED,
        JS_PROP_HAS_GET);
    JS_DefinePropertyGetSet(ctx, fs.Raw(), JS_NewAtom(ctx, "appDataIsDev"),
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue, int, ::JSValue*) -> ::JSValue {
            return JS_NewBool(c, AppData::IsDev(GetFileSystem()));
        }, "getAppDataIsDev", 0),
        JS_UNDEFINED,
        JS_PROP_HAS_GET);
    JS_DefinePropertyGetSet(ctx, fs.Raw(), JS_NewAtom(ctx, "userLibraryDir"),
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue, int, ::JSValue*) -> ::JSValue {
            return JS_NewString(c, AppData::UserLibraryDir(GetFileSystem()).c_str());
        }, "getUserLibraryDir", 0),
        JS_UNDEFINED,
        JS_PROP_HAS_GET);
    JS_DefinePropertyGetSet(ctx, fs.Raw(), JS_NewAtom(ctx, "extensionsDir"),
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue, int, ::JSValue*) -> ::JSValue {
            return JS_NewString(c, AppData::ExtensionsDir(GetFileSystem()).c_str());
        }, "getExtensionsDir", 0),
        JS_UNDEFINED,
        JS_PROP_HAS_GET);
    SetTestOnlyProperty(fs, "_userLibraryDirForTests", runtime.NewFunction("_userLibraryDirForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            const bool testMode = argc >= 1 && JS_ToBool(c, argv[0]) != 0;
            const std::string dir = AppData::UserLibraryDirFor(GetFileSystem(), testMode);
            return JSValue(c, JS_NewStringLen(c, dir.c_str(), dir.size()));
        }));
    SetTestOnlyProperty(fs, "_appDataDirForTests", runtime.NewFunction("_appDataDirForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            const bool testMode = argc >= 1 && JS_ToBool(c, argv[0]) != 0;
            const std::string dir = AppData::ScriptDirFor(GetFileSystem(), testMode);
            return JSValue(c, JS_NewStringLen(c, dir.c_str(), dir.size()));
        }));
    // _nativeRealDataTouchesForTests() -> { touches: [{ op, path }], dropped }:
    // the native file-system calls that named a path in the person's own
    // data since the last take (runtime/RealDataGuard.h, #1405); the test
    // framework's guard fails the test that made them.
    SetTestOnlyProperty(fs, "_nativeRealDataTouchesForTests", runtime.NewFunction("_nativeRealDataTouchesForTests",
        [](JSContext* c, int, ::JSValue*) {
            size_t dropped = 0;
            const std::vector<RealDataGuard::Touch> touches = RealDataGuard::TakeTouches(&dropped);
            ::JSValue arr = JS_NewArray(c);
            for (size_t i = 0; i < touches.size(); ++i) {
                ::JSValue t = JS_NewObject(c);
                JS_SetPropertyStr(c, t, "op", JS_NewStringLen(c, touches[i].op.c_str(), touches[i].op.size()));
                JS_SetPropertyStr(c, t, "path", JS_NewStringLen(c, touches[i].path.c_str(), touches[i].path.size()));
                JS_SetPropertyUint32(c, arr, static_cast<uint32_t>(i), t);
            }
            ::JSValue out = JS_NewObject(c);
            JS_SetPropertyStr(c, out, "touches", arr);
            JS_SetPropertyStr(c, out, "dropped", JS_NewInt64(c, static_cast<int64_t>(dropped)));
            return JSValue(c, out);
        }));
    // _nativeRealDataRootsForTests() -> string[]: the folders that guard watches.
    SetTestOnlyProperty(fs, "_nativeRealDataRootsForTests", runtime.NewFunction("_nativeRealDataRootsForTests",
        [](JSContext* c, int, ::JSValue*) {
            const std::vector<std::string> roots = RealDataGuard::Roots();
            ::JSValue arr = JS_NewArray(c);
            for (size_t i = 0; i < roots.size(); ++i) {
                JS_SetPropertyUint32(c, arr, static_cast<uint32_t>(i), JS_NewStringLen(c, roots[i].c_str(), roots[i].size()));
            }
            return JSValue(c, arr);
        }));
    SetTestOnlyProperty(fs, "_agentDirForTests", runtime.NewFunction("_agentDirForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            const bool testMode = argc >= 1 && JS_ToBool(c, argv[0]) != 0;
            const std::string dir = AppData::AgentDirFor(GetFileSystem(), testMode);
            return JSValue(c, JS_NewStringLen(c, dir.c_str(), dir.size()));
        }));

    // tempDir: string (read-only). Under --test, a folder of this process's
    // own (TestTempDir.h, #697): concurrent test binaries building
    // join(tempDir, name + Date.now()) never pick the same file.
    JS_DefinePropertyGetSet(ctx, fs.Raw(), JS_NewAtom(ctx, "tempDir"),
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue, int, ::JSValue*) -> ::JSValue {
            if (g_testConfig.testMode) return JS_NewString(c, TestTempDir::ForProcess().c_str());
            return JS_NewString(c, GetFileSystem().TempDir().c_str());
        }, "getTempDir", 0),
        JS_UNDEFINED,
        JS_PROP_HAS_GET);

    // bundleResourceDir: string (read-only) — app-bundle Resources dir.
    // Empty when running outside an app bundle. Used by the MAL loader
    // and any other code that needs to find files copied in at build
    // time (`assets/mal/library.mage`, etc.) when CWD isn't the project
    // root.
    JS_DefinePropertyGetSet(ctx, fs.Raw(), JS_NewAtom(ctx, "bundleResourceDir"),
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue, int, ::JSValue*) -> ::JSValue {
            return JS_NewString(c, GetFileSystem().BundleResourceDir().c_str());
        }, "getBundleResourceDir", 0),
        JS_UNDEFINED,
        JS_PROP_HAS_GET);

    magerie.SetProperty("fs", std::move(fs));
}

} // namespace magerie
