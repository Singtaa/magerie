#pragma once

#include <string>
#include <map>
#include <vector>
#include <cstdint>
#include <functional>
#include <mutex>
#include <fstream>

#include "storage/Sha256.h"

namespace magerie {

struct HTTPRequest {
    std::string url;
    std::string method = "GET";
    std::map<std::string, std::string> headers;
    std::string body;
    bool binaryResponse = false;
    int timeoutSeconds = 120;
};

struct HTTPResponse {
    int statusCode = 0;
    std::string body;
    std::vector<uint8_t> data;
    std::string error;
    bool ok = false;
};

// Thread-safe registry of cancel hooks for in-flight HTTP requests.
//
// Each App owns one (via HTTPBindingState). A platform PerformHTTPRequest
// running on a TaskQueue worker registers a hook that aborts its native
// request, then unregisters when the request returns. App::Shutdown calls
// CancelAll() BEFORE joining the TaskQueue, so a request parked in a long
// (up to timeoutSeconds) network wait returns promptly instead of blocking
// the worker join and hanging the quit. The dropped completion is harmless:
// shutdown destroys the TaskQueue without running it (see App::Shutdown).
class HTTPCancelRegistry {
public:
    // Worker thread. Returns a token to pass to Unregister(). If CancelAll()
    // has already run (teardown in progress), the hook is invoked immediately
    // and 0 is returned, so a request that starts mid-teardown self-aborts.
    uint64_t Register(const std::function<void()>& cancelFn);
    // Worker thread. Drops the hook for a finished request. No-op on token 0.
    void Unregister(uint64_t token);
    // Main thread, at shutdown. Aborts every in-flight request and arms the
    // registry so any request starting during teardown self-cancels.
    void CancelAll();

private:
    std::mutex _mutex;
    uint64_t _nextToken = 1;
    std::map<uint64_t, std::function<void()>> _handlers;
    bool _cancelling = false;
};

// Perform a synchronous HTTP request.
// MUST be called from a background thread (TaskQueue worker), never the main thread.
// If cancelRegistry is non-null, the request registers a cancel hook so it can
// be aborted from the main thread at shutdown.
HTTPResponse PerformHTTPRequest(const HTTPRequest& request,
                                HTTPCancelRegistry* cancelRegistry = nullptr);

// Streaming / resumable download (for large model addons, #343)

struct DownloadRequest {
    std::string url;
    std::string destPath;                       // file to write (parent dirs created)
    bool resume = true;                          // attempt Range resume from a partial
    int timeoutSeconds = 600;
    std::map<std::string, std::string> headers;
};

struct DownloadResult {
    int statusCode = 0;
    bool ok = false;
    std::string error;
    int64_t bytesWritten = 0;                    // final on-disk size
    std::string sha256;                          // lowercase hex of the whole file
};

// Invoked from the worker thread as bytes arrive. `total` is the full expected
// size including any resumed bytes, or 0 if the server didn't report a length.
using DownloadProgressFn = std::function<void(int64_t received, int64_t total)>;
// Polled per chunk; returning true aborts the download promptly (user cancel).
using DownloadIsCancelledFn = std::function<bool()>;

// Resumable file sink that incrementally SHA-256s what it writes. Cross-platform;
// each PerformDownload feeds it network chunks. Keeps the resume/hash/file logic
// in one place so the platform code only does networking.
class DownloadSink {
public:
    // Opens destPath (creating parent dirs). If resumeIfExists and a partial is
    // present, opens for append and pre-hashes the existing bytes so the final
    // digest covers the whole file; otherwise truncates. Sets ExistingBytes().
    bool Open(const std::string& destPath, bool resumeIfExists, std::string& error);
    int64_t ExistingBytes() const { return _existing; }
    int64_t Written() const { return _written; }
    // Server ignored our Range and is resending from byte 0: truncate + reset hash.
    bool Restart(std::string& error);
    bool Write(const void* data, size_t len, std::string& error);
    // Flush + close, finalize the digest into `result` (sha256 + bytesWritten).
    void Finish(DownloadResult& result);

private:
    std::string _path;
    std::ofstream _out;
    Sha256 _hash;
    int64_t _written = 0;
    int64_t _existing = 0;
};

// Download `request.url` to `request.destPath` in chunks, hashing during transfer.
// MUST run on a background (TaskQueue worker) thread. onProgress/isCancelled may
// be empty. cancelRegistry (if set) lets App::Shutdown abort a parked download.
DownloadResult PerformDownload(const DownloadRequest& request,
                               const DownloadProgressFn& onProgress,
                               const DownloadIsCancelledFn& isCancelled,
                               HTTPCancelRegistry* cancelRegistry = nullptr);

} // namespace magerie
