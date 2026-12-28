// Windows implementation of magerie::IWebSocketClient (declared in
// core/websocket/WebSocketClient.h).
//
// Backed by WinHTTP's WebSocket APIs (WinHttpWebSocketCompleteUpgrade and
// friends, Win8+/Server 2012+). One persistent connection per instance, a
// dedicated worker thread that runs the FULL connection lifecycle (TCP + TLS
// + HTTP upgrade handshake, then the receive loop), and lambdas marshalled
// back to the main thread via MainThreadQueue so the JS-side callbacks fire
// on the same thread that owns the script runtime.
//
// #402: Connect() returns immediately. The synchronous WinHTTP handshake runs
// on the worker thread - running it on the caller's (JS) thread froze the UI
// for the whole TCP+TLS+upgrade timeout (~60s) on a slow or unreachable host.
//
// Abort protocol (Close / reconnect / destruction):
//   1. Flip the connection's `alive` flag to false UNDER _handleMutex, then
//      WinHttpCloseHandle every published handle. Closing a handle aborts any
//      in-flight synchronous WinHTTP call on it (documented WinHTTP behavior),
//      so a worker blocked in SendRequest/ReceiveResponse/Receive wakes with
//      an error.
//   2. The worker publishes each handle via StoreHandle() before using it and
//      re-checks `alive` after every blocking call; when aborted it exits
//      silently (no error/close callbacks - the abort was intentional).
//   3. A handle created but not yet published when the abort lands is closed
//      by the worker itself inside StoreHandle().
// The remaining window (abort closing a handle in the instructions between
// the worker's alive-check and its blocking call) resolves as
// ERROR_INVALID_HANDLE on the worker, which takes the silent-abort path.

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include "websocket/WebSocketClient.h"
#include "os/WinString.h"
#include "async/MainThreadQueue.h"

#include <windows.h>
#include <winhttp.h>

#include <atomic>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#pragma comment(lib, "winhttp.lib")

namespace magerie {

namespace {

struct UrlParts {
    std::wstring host;
    INTERNET_PORT port;
    std::wstring path;
    bool isSecure = false;
    bool ok = false;
};

UrlParts ParseWsUrl(const std::wstring& url) {
    UrlParts result;
    URL_COMPONENTSW components{};
    components.dwStructSize = sizeof(components);
    components.dwSchemeLength    = (DWORD)-1;
    components.dwHostNameLength  = (DWORD)-1;
    components.dwUrlPathLength   = (DWORD)-1;
    components.dwExtraInfoLength = (DWORD)-1;

    if (!::WinHttpCrackUrl(url.c_str(), 0, 0, &components)) return result;

    std::wstring scheme(components.lpszScheme, components.dwSchemeLength);
    result.host.assign(components.lpszHostName, components.dwHostNameLength);
    result.path.assign(components.lpszUrlPath, components.dwUrlPathLength);
    if (components.lpszExtraInfo && components.dwExtraInfoLength > 0) {
        result.path.append(components.lpszExtraInfo, components.dwExtraInfoLength);
    }
    if (result.path.empty()) result.path = L"/";
    result.isSecure = (scheme == L"wss");
    // WinHttpCrackUrl maps ws/wss to the http/https default ports if no
    // explicit port is in the URL.
    result.port = components.nPort != 0 ? components.nPort
                  : (result.isSecure ? INTERNET_DEFAULT_HTTPS_PORT
                                     : INTERNET_DEFAULT_HTTP_PORT);
    result.ok = true;
    return result;
}

class WindowsWebSocketClient : public IWebSocketClient {
public:
    ~WindowsWebSocketClient() override {
        _intentionalClose.store(true);
        AbortConnection(1001, "client destroyed");
        if (_workerThread.joinable()) _workerThread.join();
    }

    void Connect(const std::string& url) override {
        // Tear down any previous connection first. Aborting the handles
        // unblocks a worker stuck in a blocking WinHTTP call, so the join is
        // bounded (it does not wait out a network timeout).
        _intentionalClose.store(true);
        AbortConnection(1000, "");
        if (_workerThread.joinable()) _workerThread.join();

        _alive = std::make_shared<std::atomic<bool>>(true);
        _connected.store(false);
        _intentionalClose.store(false);

        // #402 contract (WebSocketClient.h): Connect must not block. The full
        // handshake runs on the worker thread; the outcome reports via
        // onOpen / onError (+ onClose) on the main thread.
        _workerThread = std::thread([this, url, alive = _alive]() {
            HINTERNET wsHandle = RunHandshake(url, alive);
            if (wsHandle) ReceiveLoop(wsHandle, alive);
        });
    }

    void Send(const std::string& text) override {
        // Snapshot the handle under the mutex; the send itself runs outside
        // it so an abort can still interrupt a wedged send.
        HINTERNET ws = nullptr;
        {
            std::lock_guard<std::mutex> lock(_handleMutex);
            if (!_connected.load()) return;
            ws = _wsHandle;
        }
        if (!ws) return;

        // Serialize sends; WinHTTP allows one outstanding send per socket
        // (concurrent with the receive on the worker).
        std::lock_guard<std::mutex> sendLock(_sendMutex);

        // WinHttpWebSocketSend takes a non-const pointer but does not modify
        // the buffer; const_cast is safe.
        DWORD result = ::WinHttpWebSocketSend(
            ws,
            WINHTTP_WEB_SOCKET_UTF8_MESSAGE_BUFFER_TYPE,
            const_cast<char*>(text.data()),
            static_cast<DWORD>(text.size()));

        if (result != NO_ERROR && !_intentionalClose.load()) {
            DispatchError(_alive, "WinHttpWebSocketSend failed: " + std::to_string(result));
        }
    }

    void Close(int code, const std::string& reason) override {
        _intentionalClose.store(true);
        AbortConnection(code, reason);
        // No join here: Close may run inside a main-thread callback while the
        // worker is mid-dispatch. The worker exits on its own once its
        // blocking call aborts; the destructor (or the next Connect) joins.
    }

    bool IsConnected() const override {
        return _connected.load();
    }

private:
    // --- Teardown --------------------------------------------------------------

    // Abort the live connection: flip `alive` first (so the worker classifies
    // subsequent call failures as intentional), then close every published
    // handle, which aborts any in-flight synchronous WinHTTP call.
    void AbortConnection(int code, const std::string& reason) {
        _connected.store(false);
        std::lock_guard<std::mutex> lock(_handleMutex);
        _alive->store(false);
        CloseHandlesLocked(code, reason);
    }

    // Requires _handleMutex.
    void CloseHandlesLocked(int code, const std::string& reason) {
        if (_wsHandle) {
            ::WinHttpWebSocketClose(_wsHandle, static_cast<USHORT>(code),
                                    reason.empty() ? nullptr : const_cast<char*>(reason.data()),
                                    static_cast<DWORD>(reason.size()));
            ::WinHttpCloseHandle(_wsHandle);
            _wsHandle = nullptr;
        }
        if (_request) {
            ::WinHttpCloseHandle(_request);
            _request = nullptr;
        }
        if (_connection) {
            ::WinHttpCloseHandle(_connection);
            _connection = nullptr;
        }
        if (_session) {
            ::WinHttpCloseHandle(_session);
            _session = nullptr;
        }
    }

    // --- Worker-thread handshake ------------------------------------------------

    // Publish a freshly created handle so AbortConnection can reach it. If
    // the connection was aborted before the handle could be published, closes
    // it and returns false; the worker exits silently.
    bool StoreHandle(HINTERNET& slot, HINTERNET value,
                     const std::shared_ptr<std::atomic<bool>>& alive) {
        {
            std::lock_guard<std::mutex> lock(_handleMutex);
            if (alive->load()) {
                slot = value;
                return true;
            }
        }
        ::WinHttpCloseHandle(value);
        return false;
    }

    // Handshake-step failure: tear down and report, unless the failure was
    // caused by an intentional abort (Close / reconnect / destruction) -
    // those exit silently, matching the receive loop's behavior.
    void FailHandshake(const std::shared_ptr<std::atomic<bool>>& alive,
                       std::string error, std::string closeReason) {
        {
            std::lock_guard<std::mutex> lock(_handleMutex);
            CloseHandlesLocked(1006, "");
        }
        if (!alive->load() || _intentionalClose.load()) return;
        DispatchError(alive, std::move(error));
        DispatchClose(alive, 1006, std::move(closeReason));
    }

    // Runs the full connect handshake on the worker thread. Returns the live
    // WebSocket handle on success, null on failure or abort. On failure (not
    // abort) the error + close callbacks have already been dispatched.
    HINTERNET RunHandshake(const std::string& url,
                           const std::shared_ptr<std::atomic<bool>>& alive) {
        std::wstring wUrl = os::Utf8ToWide(url);
        UrlParts parts = ParseWsUrl(wUrl);
        if (!parts.ok) {
            FailHandshake(alive, "Invalid WebSocket URL: " + url, "Invalid URL");
            return nullptr;
        }

        HINTERNET session = ::WinHttpOpen(L"Magerie/1.0",
                                          WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
                                          WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
        if (!session) {
            FailHandshake(alive, "WinHttpOpen failed", "open failed");
            return nullptr;
        }
        if (!StoreHandle(_session, session, alive)) return nullptr;

        HINTERNET connection = ::WinHttpConnect(session, parts.host.c_str(), parts.port, 0);
        if (!connection) {
            FailHandshake(alive, "WinHttpConnect failed", "connect failed");
            return nullptr;
        }
        if (!StoreHandle(_connection, connection, alive)) return nullptr;

        DWORD requestFlags = parts.isSecure ? WINHTTP_FLAG_SECURE : 0;
        HINTERNET request = ::WinHttpOpenRequest(connection, L"GET", parts.path.c_str(),
                                                 nullptr, WINHTTP_NO_REFERER,
                                                 WINHTTP_DEFAULT_ACCEPT_TYPES, requestFlags);
        if (!request) {
            FailHandshake(alive, "WinHttpOpenRequest failed", "open request failed");
            return nullptr;
        }
        if (!StoreHandle(_request, request, alive)) return nullptr;

        // Required: opt the request into the WebSocket upgrade *before* sending.
        if (!::WinHttpSetOption(request,
                                WINHTTP_OPTION_UPGRADE_TO_WEB_SOCKET,
                                nullptr, 0)) {
            FailHandshake(alive, "WinHttpSetOption(upgrade) failed", "upgrade option failed");
            return nullptr;
        }

        // The two blocking calls of the handshake (TCP + TLS connect happen
        // inside SendRequest). Aborts surface as call failures; the alive
        // check inside FailHandshake keeps those silent.
        if (!::WinHttpSendRequest(request, WINHTTP_NO_ADDITIONAL_HEADERS, 0,
                                  WINHTTP_NO_REQUEST_DATA, 0, 0, 0)) {
            FailHandshake(alive, "WinHttpSendRequest failed", "send failed");
            return nullptr;
        }
        if (!::WinHttpReceiveResponse(request, nullptr)) {
            FailHandshake(alive, "WinHttpReceiveResponse failed", "receive failed");
            return nullptr;
        }

        HINTERNET wsHandle = ::WinHttpWebSocketCompleteUpgrade(request, 0);
        if (!wsHandle) {
            FailHandshake(alive, "WinHttpWebSocketCompleteUpgrade failed", "ws upgrade failed");
            return nullptr;
        }

        // Publish the socket + release the request handle in one critical
        // section. After the upgrade the connection lives on the WS handle;
        // the HTTP request handle can be closed (WinHTTP sample pattern).
        bool published = false;
        {
            std::lock_guard<std::mutex> lock(_handleMutex);
            if (alive->load()) {
                _wsHandle = wsHandle;
                if (_request) {
                    ::WinHttpCloseHandle(_request);
                    _request = nullptr;
                }
                _connected.store(true);
                published = true;
            }
        }
        if (!published) {
            ::WinHttpCloseHandle(wsHandle);
            return nullptr;
        }

        DispatchOpen(alive);
        return wsHandle;
    }

    // --- Worker-thread receive loop ----------------------------------------------

    void ReceiveLoop(HINTERNET wsHandle, const std::shared_ptr<std::atomic<bool>>& alive) {
        std::vector<char> chunk(4096);
        std::vector<char> message;

        while (alive->load() && _connected.load()) {
            DWORD bytesRead = 0;
            WINHTTP_WEB_SOCKET_BUFFER_TYPE bufferType{};

            DWORD result = ::WinHttpWebSocketReceive(
                wsHandle, chunk.data(),
                static_cast<DWORD>(chunk.size()),
                &bytesRead, &bufferType);

            if (!alive->load()) return;

            if (result != NO_ERROR) {
                if (!_intentionalClose.load()) {
                    DispatchError(alive, "WinHttpWebSocketReceive failed: " + std::to_string(result));
                    DispatchClose(alive, 1006, "receive error");
                }
                _connected.store(false);
                return;
            }

            // Stitch fragmented messages back together. WinHTTP delivers
            // FRAGMENT for intermediate chunks of a logical message; the
            // final chunk uses the matching non-FRAGMENT variant.
            message.insert(message.end(), chunk.data(), chunk.data() + bytesRead);

            switch (bufferType) {
                case WINHTTP_WEB_SOCKET_UTF8_MESSAGE_BUFFER_TYPE: {
                    std::string text(message.begin(), message.end());
                    message.clear();
                    DispatchMessage(alive, std::move(text));
                    break;
                }
                case WINHTTP_WEB_SOCKET_BINARY_MESSAGE_BUFFER_TYPE: {
                    // The IWebSocketClient surface only models text frames.
                    // Drop binary payloads silently; the chat protocol is
                    // JSON-over-text. Add a binary callback if we ever need it.
                    message.clear();
                    break;
                }
                case WINHTTP_WEB_SOCKET_CLOSE_BUFFER_TYPE: {
                    USHORT closeStatus = 1000;
                    DWORD reasonLen = 0;
                    char reasonBuf[123]{};  // RFC 6455 max reason length
                    ::WinHttpWebSocketQueryCloseStatus(
                        wsHandle, &closeStatus, reasonBuf, sizeof(reasonBuf), &reasonLen);
                    _connected.store(false);
                    DispatchClose(alive, static_cast<int>(closeStatus),
                                  std::string(reasonBuf, reasonLen));
                    return;
                }
                default:
                    // FRAGMENT types — keep collecting until the matching
                    // non-FRAGMENT delivery completes the message.
                    break;
            }
        }
    }

    // --- Callback marshalling -------------------------------------------------
    // The `alive` snapshot travels with each post: callbacks queued by a
    // connection that has since been closed/replaced are dropped at drain
    // time. The onX members are assigned by WebSocketBindings BEFORE Connect
    // and never reassigned; the worker-thread reads are ordered by the
    // std::thread construction in Connect.
    void DispatchOpen(const std::shared_ptr<std::atomic<bool>>& alive) {
        auto cb = onOpen;
        MainThreadQueue::Post([cb, alive]() {
            if (alive->load() && cb) cb();
        });
    }
    void DispatchMessage(const std::shared_ptr<std::atomic<bool>>& alive, std::string text) {
        auto cb = onMessage;
        MainThreadQueue::Post([cb, alive, text = std::move(text)]() {
            if (alive->load() && cb) cb(text);
        });
    }
    void DispatchClose(const std::shared_ptr<std::atomic<bool>>& alive, int code, std::string reason) {
        auto cb = onClose;
        MainThreadQueue::Post([cb, alive, code, reason = std::move(reason)]() {
            if (alive->load() && cb) cb(code, reason);
        });
    }
    void DispatchError(const std::shared_ptr<std::atomic<bool>>& alive, std::string err) {
        auto cb = onError;
        MainThreadQueue::Post([cb, alive, err = std::move(err)]() {
            if (alive->load() && cb) cb(err);
        });
    }

    // Handle members are published by the worker (StoreHandle) and torn down
    // by AbortConnection; _handleMutex guards every member access. The worker
    // uses local copies for its blocking calls so teardown never waits on the
    // network.
    HINTERNET _session = nullptr;
    HINTERNET _connection = nullptr;
    HINTERNET _request = nullptr;
    HINTERNET _wsHandle = nullptr;
    std::mutex _handleMutex;

    std::atomic<bool> _connected{false};
    std::atomic<bool> _intentionalClose{false};
    std::shared_ptr<std::atomic<bool>> _alive = std::make_shared<std::atomic<bool>>(true);

    std::thread _workerThread;
    std::mutex _sendMutex;
};

} // namespace

std::unique_ptr<IWebSocketClient> CreateWebSocketClient() {
    return std::make_unique<WindowsWebSocketClient>();
}

} // namespace magerie
