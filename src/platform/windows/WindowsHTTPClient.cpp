// Windows implementation of magerie::PerformHTTPRequest (declared in core/http/HTTPClient.h).
//
// Backed by WinHTTP. Synchronous — must be called from a TaskQueue worker
// thread, matching the contract documented in HTTPClient.h.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include "http/HTTPClient.h"
#include "os/WinString.h"

#include <windows.h>
#include <winhttp.h>

#include <algorithm>
#include <cctype>
#include <cstdint>
#include <cstring>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

#pragma comment(lib, "winhttp.lib")

namespace magerie {

namespace {

struct UrlParts {
    std::wstring scheme;
    std::wstring host;
    INTERNET_PORT port = INTERNET_DEFAULT_HTTP_PORT;
    std::wstring path;        // includes query
    bool isHttps = false;
    bool ok = false;
};

UrlParts ParseUrl(const std::wstring& url) {
    UrlParts result;
    URL_COMPONENTSW components{};
    components.dwStructSize = sizeof(components);
    components.dwSchemeLength    = (DWORD)-1;
    components.dwHostNameLength  = (DWORD)-1;
    components.dwUrlPathLength   = (DWORD)-1;
    components.dwExtraInfoLength = (DWORD)-1;

    if (!::WinHttpCrackUrl(url.c_str(), 0, 0, &components)) {
        return result;
    }

    result.scheme.assign(components.lpszScheme, components.dwSchemeLength);
    result.host.assign(components.lpszHostName, components.dwHostNameLength);
    result.path.assign(components.lpszUrlPath, components.dwUrlPathLength);
    if (components.lpszExtraInfo && components.dwExtraInfoLength > 0) {
        result.path.append(components.lpszExtraInfo, components.dwExtraInfoLength);
    }
    if (result.path.empty()) result.path = L"/";
    result.port = components.nPort;
    result.isHttps = (components.nScheme == INTERNET_SCHEME_HTTPS);
    result.ok = true;
    return result;
}

// Format response error from the last WinHTTP error code. Caller already has
// the message context (e.g. "HTTP request failed") so we only need the
// localized OS string.
std::string LastWinHttpError() {
    DWORD code = ::GetLastError();
    if (code == 0) return {};
    char* msg = nullptr;
    ::FormatMessageA(
        FORMAT_MESSAGE_ALLOCATE_BUFFER | FORMAT_MESSAGE_FROM_SYSTEM
            | FORMAT_MESSAGE_FROM_HMODULE | FORMAT_MESSAGE_IGNORE_INSERTS,
        ::GetModuleHandleA("winhttp.dll"), code,
        MAKELANGID(LANG_NEUTRAL, SUBLANG_DEFAULT),
        reinterpret_cast<char*>(&msg), 0, nullptr);
    std::string out = msg ? msg : ("WinHTTP error " + std::to_string(code));
    if (msg) ::LocalFree(msg);
    // Strip trailing CRLF that FormatMessage appends.
    while (!out.empty() && (out.back() == '\r' || out.back() == '\n')) out.pop_back();
    return out;
}

class HInternetGuard {
public:
    explicit HInternetGuard(HINTERNET h = nullptr) : _h(h) {}
    ~HInternetGuard() { if (_h) ::WinHttpCloseHandle(_h); }
    HInternetGuard(const HInternetGuard&) = delete;
    HInternetGuard& operator=(const HInternetGuard&) = delete;
    void reset(HINTERNET h) { if (_h) ::WinHttpCloseHandle(_h); _h = h; }
    HINTERNET get() const { return _h; }
    explicit operator bool() const { return _h != nullptr; }
private:
    HINTERNET _h;
};

// The request handle, shared between the worker thread (which owns its lifetime)
// and the shutdown cancel hook (which runs on the main thread). Closing the
// handle is WinHTTP's documented way to abort a blocking Send/Receive/Read, so
// the cancel hook closes it to unblock the worker. The mutex + null-on-close
// guarantees exactly one WinHttpCloseHandle no matter who wins the race.
struct CancellableRequest {
    std::mutex m;
    HINTERNET h = nullptr;
    void close() {
        std::lock_guard<std::mutex> lock(m);
        if (h) { ::WinHttpCloseHandle(h); h = nullptr; }
    }
    ~CancellableRequest() { close(); }
};

} // namespace

HTTPResponse PerformHTTPRequest(const HTTPRequest& request,
                                HTTPCancelRegistry* cancelRegistry) {
    HTTPResponse response;

    std::wstring url = os::Utf8ToWide(request.url);
    UrlParts parts = ParseUrl(url);
    if (!parts.ok) {
        response.error = "Invalid URL: " + request.url;
        return response;
    }

    HInternetGuard session(::WinHttpOpen(
        L"Magerie/1.0",
        WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
        WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0));
    if (!session) {
        response.error = "WinHttpOpen: " + LastWinHttpError();
        return response;
    }

    // Per-request timeouts in ms (resolve, connect, send, receive). WinHTTP
    // doesn't expose a single total-timeout knob, so we copy the same value
    // into each phase — matches NSURLSession's `timeoutInterval` semantics
    // closely enough for our use.
    DWORD timeoutMs = static_cast<DWORD>(request.timeoutSeconds) * 1000;
    ::WinHttpSetTimeouts(session.get(), timeoutMs, timeoutMs, timeoutMs, timeoutMs);

    HInternetGuard connection(::WinHttpConnect(session.get(), parts.host.c_str(), parts.port, 0));
    if (!connection) {
        response.error = "WinHttpConnect: " + LastWinHttpError();
        return response;
    }

    std::wstring method = os::Utf8ToWide(request.method);
    DWORD requestFlags = parts.isHttps ? WINHTTP_FLAG_SECURE : 0;
    auto reqHolder = std::make_shared<CancellableRequest>();
    reqHolder->h = ::WinHttpOpenRequest(
        connection.get(), method.c_str(), parts.path.c_str(),
        nullptr, WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES, requestFlags);
    if (!reqHolder->h) {
        response.error = "WinHttpOpenRequest: " + LastWinHttpError();
        return response;
    }
    // Cached handle value for the WinHTTP calls below. The shutdown cancel hook
    // may close (and null) reqHolder->h from another thread; reading this local
    // copy avoids a data race, and a closed handle just makes the in-flight call
    // return an error, which we bail on. reqHolder owns the single close.
    HINTERNET reqH = reqHolder->h;

    // Arm the shutdown cancel hook: closing the request handle aborts whichever
    // blocking Send/Receive/Read the worker is parked in, so App::Shutdown does
    // not hang waiting on this thread. The guard unregisters on every exit path.
    uint64_t cancelToken = 0;
    if (cancelRegistry) {
        cancelToken = cancelRegistry->Register([reqHolder]() { reqHolder->close(); });
    }
    struct CancelHookGuard {
        HTTPCancelRegistry* reg;
        uint64_t token;
        ~CancelHookGuard() { if (reg && token) reg->Unregister(token); }
    } cancelGuard{cancelRegistry, cancelToken};

    // Compose all custom headers into one CRLF-delimited string. WinHTTP's
    // AddRequestHeaders concatenates onto an internal buffer.
    if (!request.headers.empty()) {
        std::wstring headerBlob;
        for (const auto& [k, v] : request.headers) {
            headerBlob += os::Utf8ToWide(k);
            headerBlob += L": ";
            headerBlob += os::Utf8ToWide(v);
            headerBlob += L"\r\n";
        }
        if (!::WinHttpAddRequestHeaders(reqH, headerBlob.c_str(),
                                        static_cast<DWORD>(headerBlob.size()),
                                        WINHTTP_ADDREQ_FLAG_ADD)) {
            response.error = "WinHttpAddRequestHeaders: " + LastWinHttpError();
            return response;
        }
    }

    LPVOID bodyPtr = request.body.empty()
        ? WINHTTP_NO_REQUEST_DATA
        : const_cast<char*>(request.body.data());
    DWORD bodyLen = static_cast<DWORD>(request.body.size());

    if (!::WinHttpSendRequest(reqH,
                              WINHTTP_NO_ADDITIONAL_HEADERS, 0,
                              bodyPtr, bodyLen,
                              bodyLen, 0)) {
        response.error = "WinHttpSendRequest: " + LastWinHttpError();
        return response;
    }

    if (!::WinHttpReceiveResponse(reqH, nullptr)) {
        response.error = "WinHttpReceiveResponse: " + LastWinHttpError();
        return response;
    }

    // Status code
    DWORD statusCode = 0;
    DWORD statusSize = sizeof(statusCode);
    if (!::WinHttpQueryHeaders(reqH,
                               WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                               WINHTTP_HEADER_NAME_BY_INDEX, &statusCode,
                               &statusSize, WINHTTP_NO_HEADER_INDEX)) {
        response.error = "WinHttpQueryHeaders(status): " + LastWinHttpError();
        return response;
    }
    response.statusCode = static_cast<int>(statusCode);
    response.ok = response.statusCode >= 200 && response.statusCode < 300;

    // Stream response body.
    std::vector<uint8_t> buffer;
    for (;;) {
        DWORD available = 0;
        if (!::WinHttpQueryDataAvailable(reqH, &available)) {
            response.error = "WinHttpQueryDataAvailable: " + LastWinHttpError();
            return response;
        }
        if (available == 0) break;

        size_t prevSize = buffer.size();
        buffer.resize(prevSize + available);
        DWORD read = 0;
        if (!::WinHttpReadData(reqH, buffer.data() + prevSize, available, &read)) {
            response.error = "WinHttpReadData: " + LastWinHttpError();
            return response;
        }
        buffer.resize(prevSize + read);
        if (read == 0) break;
    }

    if (request.binaryResponse) {
        response.data = std::move(buffer);
    } else if (!buffer.empty()) {
        response.body.assign(reinterpret_cast<const char*>(buffer.data()), buffer.size());
    }

    return response;
}

// ── Streaming / resumable download (#343) ─────────────────────────────────────
//
// Mirrors PerformHTTPRequest's WinHTTP flow, but streams the body to a
// DownloadSink (incremental hash + file write) with Range resume + progress +
// per-chunk cancellation. Written against the Mac reference; needs verification
// on a Windows machine (#355 / #162 conventions).

DownloadResult PerformDownload(const DownloadRequest& request,
                               const DownloadProgressFn& onProgress,
                               const DownloadIsCancelledFn& isCancelled,
                               HTTPCancelRegistry* cancelRegistry) {
    DownloadResult result;

    std::wstring url = os::Utf8ToWide(request.url);
    UrlParts parts = ParseUrl(url);
    if (!parts.ok) {
        result.error = "Invalid URL: " + request.url;
        return result;
    }

    DownloadSink sink;
    std::string openErr;
    if (!sink.Open(request.destPath, request.resume, openErr)) {
        result.error = openErr;
        return result;
    }

    HInternetGuard session(::WinHttpOpen(
        L"Magerie/1.0", WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
        WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0));
    if (!session) { result.error = "WinHttpOpen: " + LastWinHttpError(); return result; }

    DWORD timeoutMs = static_cast<DWORD>(request.timeoutSeconds) * 1000;
    ::WinHttpSetTimeouts(session.get(), timeoutMs, timeoutMs, timeoutMs, timeoutMs);

    HInternetGuard connection(::WinHttpConnect(session.get(), parts.host.c_str(), parts.port, 0));
    if (!connection) { result.error = "WinHttpConnect: " + LastWinHttpError(); return result; }

    DWORD requestFlags = parts.isHttps ? WINHTTP_FLAG_SECURE : 0;
    auto reqHolder = std::make_shared<CancellableRequest>();
    reqHolder->h = ::WinHttpOpenRequest(
        connection.get(), L"GET", parts.path.c_str(),
        nullptr, WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES, requestFlags);
    if (!reqHolder->h) { result.error = "WinHttpOpenRequest: " + LastWinHttpError(); return result; }
    HINTERNET reqH = reqHolder->h;

    uint64_t cancelToken = 0;
    if (cancelRegistry) {
        cancelToken = cancelRegistry->Register([reqHolder]() { reqHolder->close(); });
    }
    struct CancelHookGuard {
        HTTPCancelRegistry* reg;
        uint64_t token;
        ~CancelHookGuard() { if (reg && token) reg->Unregister(token); }
    } cancelGuard{cancelRegistry, cancelToken};

    // Custom headers + a Range header when resuming a partial.
    std::wstring headerBlob;
    for (const auto& [k, v] : request.headers) {
        headerBlob += os::Utf8ToWide(k) + L": " + os::Utf8ToWide(v) + L"\r\n";
    }
    if (sink.ExistingBytes() > 0) {
        headerBlob += L"Range: bytes=" + std::to_wstring(sink.ExistingBytes()) + L"-\r\n";
    }
    if (!headerBlob.empty()) {
        ::WinHttpAddRequestHeaders(reqH, headerBlob.c_str(),
                                   static_cast<DWORD>(headerBlob.size()),
                                   WINHTTP_ADDREQ_FLAG_ADD);
    }

    if (!::WinHttpSendRequest(reqH, WINHTTP_NO_ADDITIONAL_HEADERS, 0,
                              WINHTTP_NO_REQUEST_DATA, 0, 0, 0)) {
        result.error = "WinHttpSendRequest: " + LastWinHttpError();
        return result;
    }
    if (!::WinHttpReceiveResponse(reqH, nullptr)) {
        result.error = "WinHttpReceiveResponse: " + LastWinHttpError();
        return result;
    }

    DWORD statusCode = 0;
    DWORD statusSize = sizeof(statusCode);
    if (!::WinHttpQueryHeaders(reqH, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                               WINHTTP_HEADER_NAME_BY_INDEX, &statusCode, &statusSize,
                               WINHTTP_NO_HEADER_INDEX)) {
        result.error = "WinHttpQueryHeaders(status): " + LastWinHttpError();
        return result;
    }
    result.statusCode = static_cast<int>(statusCode);

    if (statusCode == 416) {
        // Range Not Satisfiable: the partial is already complete.
        result.ok = true;
        sink.Finish(result);
        return result;
    }
    if (sink.ExistingBytes() > 0 && statusCode == 200) {
        // Server ignored Range and resends from 0: restart.
        std::string err;
        if (!sink.Restart(err)) { result.error = err; return result; }
    }

    long long existing = sink.ExistingBytes();
    DWORD contentLen = 0;
    DWORD clSize = sizeof(contentLen);
    bool haveLen = ::WinHttpQueryHeaders(
        reqH, WINHTTP_QUERY_CONTENT_LENGTH | WINHTTP_QUERY_FLAG_NUMBER,
        WINHTTP_HEADER_NAME_BY_INDEX, &contentLen, &clSize, WINHTTP_NO_HEADER_INDEX);
    long long expectedTotal = haveLen ? (existing + static_cast<long long>(contentLen)) : 0;

    std::vector<uint8_t> chunk;
    for (;;) {
        if (isCancelled && isCancelled()) {
            result.error = "cancelled";
            sink.Finish(result);
            return result;
        }
        DWORD available = 0;
        if (!::WinHttpQueryDataAvailable(reqH, &available)) {
            result.error = "WinHttpQueryDataAvailable: " + LastWinHttpError();
            sink.Finish(result);
            return result;
        }
        if (available == 0) break;

        chunk.resize(available);
        DWORD read = 0;
        if (!::WinHttpReadData(reqH, chunk.data(), available, &read)) {
            result.error = "WinHttpReadData: " + LastWinHttpError();
            sink.Finish(result);
            return result;
        }
        if (read == 0) break;

        std::string werr;
        if (!sink.Write(chunk.data(), read, werr)) {
            result.error = werr;
            sink.Finish(result);
            return result;
        }
        if (onProgress) onProgress(sink.Written(), expectedTotal);
    }

    result.ok = result.error.empty() && statusCode >= 200 && statusCode < 300;
    sink.Finish(result);
    return result;
}

} // namespace magerie
