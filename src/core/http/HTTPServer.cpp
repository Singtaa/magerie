#include "http/HTTPServer.h"
#include "runtime/MainLoop.h"
#include "os/Socket.h"

#include <chrono>
#include <cstring>
#include <cstdio>
#include <cstdlib>
#include <sstream>
#include <algorithm>
#include <cctype>
#include <mutex>
#include <vector>


namespace {

// Worker pool: the accept thread hands sockets to these so a slow read can't
// stall accept. 4 workers cover bursts on a localhost dev tool; a slowloris
// ties up at most one worker until READ_DEADLINE.
constexpr int WORKER_POOL_SIZE = 4;
// Accepted-but-not-yet-read sockets the accept thread will queue before it
// starts dropping new connections (backpressure under flood).
constexpr size_t MAX_QUEUED_SOCKETS = 64;
// Wall-clock cap on reading one full request. The per-recv SO_RCVTIMEO (5s)
// can't catch a client that trickles 1 byte just inside each timeout, so this
// total deadline drops a slowloris that never completes its headers/body.
constexpr int READ_DEADLINE_SECONDS = 10;
// Wall-clock cap on the request HEAD alone (#693 L3). A local client sends its
// headers in one write; a connection that has not finished them in this long
// is idle or hostile, and holding a worker for the full READ_DEADLINE let four
// idle sockets stall every request for ten seconds at a time. Short, so an
// idle socket frees its worker in seconds.
constexpr int HEADER_DEADLINE_MS = 2000;
// Cap on concurrently-held SSE streams (each pins a socket on the main thread).
constexpr size_t MAX_SSE_CONNECTIONS = 8;

// Deferred (parked) responses: bound the parked-socket count, and sweep any
// the JS layer never completed (its own timeout is far shorter — this is a
// leak backstop, not a feature timeout).
constexpr size_t MAX_DEFERRED = 32;
constexpr int DEFERRED_TIMEOUT_SECONDS = 600;

// MAGERIE_HTTP_DEBUG=1: one stderr line per socket event (accept, parse,
// queue, send, close). Off by default; the getenv is read once.
bool HttpDebugEnabled() {
    static const bool on = []() { const char* v = std::getenv("MAGERIE_HTTP_DEBUG"); return v && *v && *v != '0'; }();
    return on;
}
#define HTTP_TRACE(...) do { if (HttpDebugEnabled()) { std::fprintf(stderr, "[http] " __VA_ARGS__); std::fputc('\n', stderr); std::fflush(stderr); } } while (0)

} // namespace

namespace magerie {

HTTPServer::HTTPServer(int port, RequestHandler handler)
    : _port(port), _handler(std::move(handler)) {
}

HTTPServer::~HTTPServer() {
    Stop();
}

bool HTTPServer::Start() {
    if (_running.load()) return true;

    if (!os::StartSockets()) return false;

    _serverSocket = os::OpenLoopbackListener(false, _port, nullptr);
    if (_serverSocket == -1) return false;

    // Own the IPv6 loopback on the same port too (H1, docs/agent-access-
    // research.md). Every URL a client may hold says or resolves `localhost`,
    // which macOS resolves to ::1 FIRST; with only 127.0.0.1 bound, any local
    // process could bind [::1]:<port> (no privilege, no collision with our
    // IPv4 socket) and receive the bearer token of every client that follows
    // such a URL. A ::1 that is TAKEN means the port is not ours: fail the
    // start so the caller's fallback moves on. A host with no IPv6 loopback at
    // all has nothing to squat, so the server runs IPv4-only there.
    int v6Error = 0;
    _serverSocket6 = os::OpenLoopbackListener(true, _port, &v6Error);
    if (_serverSocket6 == -1 && !os::IsIPv6Unavailable(v6Error)) {
        os::CloseSocket(_serverSocket);
        _serverSocket = -1;
        return false;
    }

    _running.store(true);
    _acceptThread = std::thread([this]() { AcceptLoop(); });
    _workerThreads.reserve(WORKER_POOL_SIZE);
    for (int i = 0; i < WORKER_POOL_SIZE; ++i) {
        _workerThreads.emplace_back([this]() { WorkerLoop(); });
    }
    // The main-loop stall detector watches the request queue while running.
    _probe = mainloop::RegisterPendingProbe("HTTPServer", [this] { return HasPending(); });

    return true;
}

void HTTPServer::Stop() {
    if (!_running.load()) return;

    _running.store(false);
    mainloop::UnregisterPendingProbe(_probe);
    _probe = 0;

    // Close the server socket to unblock accept()
    if (_serverSocket != -1) {
        os::CloseSocket(_serverSocket);
        _serverSocket = -1;
    }
    if (_serverSocket6 != -1) {
        os::CloseSocket(_serverSocket6);
        _serverSocket6 = -1;
    }

    if (_acceptThread.joinable()) {
        _acceptThread.join();
    }

    // Wake the worker pool and close any sockets still queued for it, then join.
    {
        std::lock_guard<std::mutex> lock(_acceptedMutex);
        while (!_acceptedSockets.empty()) {
            os::CloseSocket(_acceptedSockets.front());
            _acceptedSockets.pop();
        }
    }
    _acceptedCv.notify_all();
    for (auto& w : _workerThreads) {
        if (w.joinable()) w.join();
    }
    _workerThreads.clear();

    // Close any pending client sockets
    {
        std::lock_guard<std::mutex> lock(_pendingMutex);
        for (auto& pr : _pendingRequests) {
            os::CloseSocket(pr.clientSocket);
        }
        _pendingRequests.clear();
    }

    // Close all SSE connections
    {
        std::lock_guard<std::mutex> lock(_sseMutex);
        for (int sock : _sseConnections) {
            os::CloseSocket(sock);
        }
        _sseConnections.clear();
    }

    // Close any parked (deferred) sockets
    {
        std::lock_guard<std::mutex> lock(_deferredMutex);
        for (auto& [id, entry] : _deferred) {
            os::CloseSocket(entry.clientSocket);
        }
        _deferred.clear();
    }

    os::StopSockets();
}

bool HTTPServer::HasPending() {
    std::lock_guard<std::mutex> lock(_pendingMutex);
    return !_pendingRequests.empty();
}

bool HTTPServer::ProcessPending() {
    // Keep-alive runs every frame (including idle ones, which is when it
    // matters) — do it before the empty-request early-out below.
    MaybeSendKeepAlive();

    // Sweep leaked deferred sockets every frame too — a parked request whose
    // JS completion never fires must not pin its socket forever.
    SweepDeferredTimeouts();

    // Move pending requests out under lock
    std::vector<PendingRequest> requests;
    {
        std::lock_guard<std::mutex> lock(_pendingMutex);
        requests.swap(_pendingRequests);
    }

    if (requests.empty()) return false;
    if (_beforeDispatch) _beforeDispatch();

    // Process each request on the main thread
    for (auto& pr : requests) {
        HTTPServerResponse response;
        try {
            response = _handler(pr.request);
        } catch (...) {
            response.statusCode = 500;
            response.contentType = "application/json";
            response.body = R"({"error":"Internal server error"})";
        }

        if (response.isSSE) {
            // SSE connection — send headers but keep socket open. Cap the number
            // of concurrent streams so a client can't pin unbounded sockets on
            // the main thread.
            bool accept;
            {
                std::lock_guard<std::mutex> lock(_sseMutex);
                accept = _sseConnections.size() < MAX_SSE_CONNECTIONS;
            }
            if (accept) {
                SendSSEHeaders(pr.clientSocket, response);
                std::lock_guard<std::mutex> lock(_sseMutex);
                _sseConnections.push_back(pr.clientSocket);
            } else {
                HTTPServerResponse busy;
                busy.statusCode = 503;
                busy.body = R"({"error":"Too many SSE streams"})";
                SendHTTPResponse(pr.clientSocket, busy);
                os::CloseSocket(pr.clientSocket);
            }
        } else if (response.deferred) {
            // Deferred — park the socket; the handler completes it later via
            // CompleteDeferred(requestId, resp). Bounded so a stuck JS layer
            // can't pin unbounded sockets.
            bool parked = false;
            {
                std::lock_guard<std::mutex> lock(_deferredMutex);
                if (_deferred.size() < MAX_DEFERRED) {
                    _deferred[pr.request.requestId] = {pr.clientSocket, std::chrono::steady_clock::now()};
                    parked = true;
                }
            }
            if (!parked) {
                HTTPServerResponse busy;
                busy.statusCode = 503;
                busy.body = R"({"error":"Too many deferred requests"})";
                SendHTTPResponse(pr.clientSocket, busy);
                os::CloseSocket(pr.clientSocket);
            }
        } else {
            // Normal response — send and close
            SendHTTPResponse(pr.clientSocket, response);
            HTTP_TRACE("sock %d close (responded)", pr.clientSocket);
            os::CloseSocket(pr.clientSocket);
        }
    }

    return true;
}

bool HTTPServer::CompleteDeferred(uint64_t requestId, const HTTPServerResponse& resp) {
    int sock = -1;
    {
        std::lock_guard<std::mutex> lock(_deferredMutex);
        auto it = _deferred.find(requestId);
        if (it == _deferred.end()) return false;
        sock = it->second.clientSocket;
        _deferred.erase(it);
    }
    SendHTTPResponse(sock, resp);
    os::CloseSocket(sock);
    return true;
}

int HTTPServer::GetDeferredCount() const {
    std::lock_guard<std::mutex> lock(_deferredMutex);
    return static_cast<int>(_deferred.size());
}

std::optional<std::chrono::steady_clock::time_point> HTTPServer::NextDeadline() {
    std::optional<std::chrono::steady_clock::time_point> next;
    auto take = [&](std::chrono::steady_clock::time_point t) { if (!next || t < *next) next = t; };
    {
        std::lock_guard<std::mutex> lock(_deferredMutex);
        for (const auto& kv : _deferred) take(kv.second.since + std::chrono::seconds(DEFERRED_TIMEOUT_SECONDS));
    }
    {
        std::lock_guard<std::mutex> lock(_sseMutex);
        if (!_sseConnections.empty()) take(_lastKeepAlive + std::chrono::seconds(15));
    }
    return next;
}

void HTTPServer::SweepDeferredTimeouts() {
    std::vector<int> expired;
    {
        std::lock_guard<std::mutex> lock(_deferredMutex);
        if (_deferred.empty()) return;
        const auto now = std::chrono::steady_clock::now();
        for (auto it = _deferred.begin(); it != _deferred.end();) {
            const auto age = std::chrono::duration_cast<std::chrono::seconds>(now - it->second.since).count();
            if (age >= DEFERRED_TIMEOUT_SECONDS) {
                expired.push_back(it->second.clientSocket);
                it = _deferred.erase(it);
            } else {
                ++it;
            }
        }
    }
    for (int sock : expired) {
        HTTPServerResponse timeout;
        timeout.statusCode = 500;
        timeout.body = R"({"error":"Deferred request was never completed"})";
        SendHTTPResponse(sock, timeout);
        os::CloseSocket(sock);
    }
}

// Accept Loop (background thread)

void HTTPServer::AcceptLoop() {
    while (_running.load()) {
        // poll() both listeners with a timeout so we can check _running.
        int listeners[2] = { _serverSocket, _serverSocket6 };
        bool readable[2] = {};
        const int nfds = _serverSocket6 != -1 ? 2 : 1;
        const int ready = os::WaitReadable(listeners, readable, nfds, 100); // 100ms timeout

        if (ready <= 0) continue;

        for (int i = 0; i < nfds; ++i) {
            if (!readable[i]) continue;
            int clientSocket = os::Accept(listeners[i]);

            if (clientSocket < 0) continue;
            HTTP_TRACE("sock %d accept", clientSocket);

            // Hand the socket to a worker. The accept thread never reads inline, so
            // a slow client can't stall new connections. Drop under flood so the
            // queue (and memory) stay bounded.
            bool queued = false;
            {
                std::lock_guard<std::mutex> lock(_acceptedMutex);
                if (_acceptedSockets.size() < MAX_QUEUED_SOCKETS) {
                    _acceptedSockets.push(clientSocket);
                    queued = true;
                }
            }
            if (queued) {
                _acceptedCv.notify_one();
            } else {
                os::CloseSocket(clientSocket);
            }
        }
    }
}

void HTTPServer::WorkerLoop() {
    while (true) {
        int clientSocket = -1;
        {
            std::unique_lock<std::mutex> lock(_acceptedMutex);
            _acceptedCv.wait(lock, [this]() {
                return !_running.load() || !_acceptedSockets.empty();
            });
            if (!_running.load() && _acceptedSockets.empty()) return;
            if (_acceptedSockets.empty()) continue;
            clientSocket = _acceptedSockets.front();
            _acceptedSockets.pop();
        }
        HandleConnection(clientSocket);
    }
}

void HTTPServer::HandleConnection(int clientSocket) {
    // Set recv timeout so a slow/malicious client can't block the worker forever
    // Bound recv so a slow/malicious client can't block the worker forever,
    // and bound send so a stalled consumer can't freeze the editor (responses
    // and SSE pushes are written on the MAIN thread; 2s is generous on
    // loopback, past it we drop the client: SendAll -> prune).
    os::SetSocketTimeouts(clientSocket, 5000, 2000);
    os::SetNoSigPipe(clientSocket);

    HTTPServerRequest req;
    const bool parsed = ParseHTTPRequest(clientSocket, req);
    HTTP_TRACE("sock %d parsed=%d method=%s path=%s body=%zu", clientSocket, parsed ? 1 : 0, req.method.c_str(), req.path.c_str(), req.body.size());
    if (!parsed) {
        // Bad request
        HTTPServerResponse resp;
        resp.statusCode = 400;
        resp.body = R"({"error":"Bad request"})";
        SendHTTPResponse(clientSocket, resp);
        os::CloseSocket(clientSocket);
        return;
    }

    // OPTIONS (CORS preflight) is NOT answered here — it's queued like any other
    // request so the JS handler can run the Origin/Host allowlist and echo the
    // validated origin (never a blanket `*`). See createTransportHandler.

    // Before the push, outside the lock (the hook wakes the main loop, which
    // takes its own lock): the main thread takes a request only under
    // _pendingMutex, after this, so it never serves one whose hook has not run.
    if (_onRequestQueued) _onRequestQueued();

    // Queue for main thread processing (with backpressure limit)
    {
        std::lock_guard<std::mutex> lock(_pendingMutex);
        if (_pendingRequests.size() >= 64) {
            // Queue full — reject to prevent unbounded memory growth
            HTTPServerResponse resp;
            resp.statusCode = 503;
            resp.body = R"({"error":"Server busy"})";
            SendHTTPResponse(clientSocket, resp);
            os::CloseSocket(clientSocket);
            return;
        }
        req.requestId = _nextRequestId.fetch_add(1);
        _pendingRequests.push_back({std::move(req), clientSocket});
    }
    // Enqueued; wake the main loop so it is served without waiting for a frame.
    mainloop::Wake();
    // Note: clientSocket is NOT closed here — it stays open until ProcessPending()
    // sends the response and closes it.
}

// HTTP Parsing (minimal, sufficient for MCP JSON-RPC)

bool HTTPServer::ParseRequestHead(const std::string& head, HTTPServerRequest& req,
                                  size_t& contentLength, bool& hasContentLength) {
    contentLength = 0;
    hasContentLength = false;

    // Split on CRLF. A bare CR, a bare LF or a NUL anywhere is malformed: a
    // parser that tolerates them sees different header boundaries from one
    // that does not, which is how a header hides inside another's value.
    std::vector<std::string> lines;
    size_t lineStart = 0;
    for (size_t i = 0; i < head.size(); ++i) {
        const char ch = head[i];
        if (ch == '\r') {
            if (i + 1 >= head.size() || head[i + 1] != '\n') return false;
            lines.push_back(head.substr(lineStart, i - lineStart));
            ++i;
            lineStart = i + 1;
        } else if (ch == '\n' || ch == '\0') {
            return false;
        }
    }
    lines.push_back(head.substr(lineStart));

    // Request line: METHOD SP target SP HTTP/1.x, exactly two spaces.
    const std::string& requestLine = lines[0];
    const size_t sp1 = requestLine.find(' ');
    if (sp1 == std::string::npos || sp1 == 0) return false;
    const size_t sp2 = requestLine.find(' ', sp1 + 1);
    if (sp2 == std::string::npos || sp2 == sp1 + 1) return false;
    if (requestLine.find(' ', sp2 + 1) != std::string::npos) return false;
    const std::string version = requestLine.substr(sp2 + 1);
    if (version != "HTTP/1.1" && version != "HTTP/1.0") return false;
    req.method = requestLine.substr(0, sp1);
    req.path = requestLine.substr(sp1 + 1, sp2 - sp1 - 1);

    // One header per line, looked up by its exact lowercased NAME, so a
    // "host:" inside another header's value is just part of that value.
    bool seenHost = false, seenOrigin = false, seenAuth = false, seenLength = false, seenSession = false;
    auto once = [](bool& seen) { if (seen) return false; seen = true; return true; };
    for (size_t li = 1; li < lines.size(); ++li) {
        const std::string& line = lines[li];
        if (line.empty()) return false;                     // a blank line inside the head
        if (line[0] == ' ' || line[0] == '\t') return false; // obs-fold continuation
        const size_t colon = line.find(':');
        if (colon == std::string::npos || colon == 0) return false;
        std::string name = line.substr(0, colon);
        for (char& c : name) {
            if (c == ' ' || c == '\t') return false;         // "Host :" is not Host
            c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
        }
        std::string value = line.substr(colon + 1);
        const size_t first = value.find_first_not_of(" \t");
        if (first == std::string::npos) {
            value.clear();
        } else {
            value.erase(0, first);
            value.erase(value.find_last_not_of(" \t") + 1);
        }

        if (name == "host") {
            if (!once(seenHost)) return false;
            req.host = value;
        } else if (name == "origin") {
            if (!once(seenOrigin)) return false;
            req.origin = value;
        } else if (name == "authorization") {
            if (!once(seenAuth)) return false;
            req.authorization = value;
        } else if (name == "content-length") {
            if (!once(seenLength)) return false;
            if (value.empty() || value.size() > 9) return false; // > 999,999,999 is over any cap
            for (char c : value) if (c < '0' || c > '9') return false;
            contentLength = static_cast<size_t>(std::strtoul(value.c_str(), nullptr, 10));
            hasContentLength = true;
        } else if (name == "transfer-encoding") {
            return false; // length-delimited bodies only; MCP never sends one
        } else if (name == "mcp-session-id") {
            if (!once(seenSession)) return false;
            req.mcpSessionId = value;
        } else if (name == "content-type") {
            if (req.contentType.empty()) req.contentType = value;
        } else if (name == "accept") {
            if (req.accept.empty()) req.accept = value;
        } else if (name == "mcp-protocol-version") {
            if (req.mcpProtocolVersion.empty()) req.mcpProtocolVersion = value;
        }
    }
    return true;
}

bool HTTPServer::ParseHTTPRequest(int clientSocket, HTTPServerRequest& req) {
    // Read request data (up to 1MB)
    constexpr size_t MAX_REQUEST_SIZE = 1024 * 1024;
    std::string rawData;
    rawData.reserve(4096);

    char buf[4096];
    size_t headerEnd = std::string::npos;
    size_t contentLength = 0;
    bool hasContentLength = false;
    bool headParsed = false;
    bool bodyless = false;      // GET/HEAD/DELETE/OPTIONS carry no entity body

    // Two wall-clock caps. The HEAD must arrive within HEADER_DEADLINE_MS
    // (#693 L3: an idle socket frees its worker in seconds); the whole request
    // within READ_DEADLINE_SECONDS (slowloris: the per-recv SO_RCVTIMEO resets
    // on every byte, so a client trickling just inside it could read forever).
    // Each recv waits in poll() for at most the time left, so an idle socket
    // cannot hold the worker past its deadline inside one blocking recv.
    const auto startedAt = std::chrono::steady_clock::now();
    const auto headerDeadline = startedAt + std::chrono::milliseconds(HEADER_DEADLINE_MS);
    const auto readDeadline = startedAt + std::chrono::seconds(READ_DEADLINE_SECONDS);

    while (rawData.size() < MAX_REQUEST_SIZE) {
        const auto deadline = headParsed ? readDeadline : headerDeadline;
        const auto now = std::chrono::steady_clock::now();
        if (now >= deadline) {
            HTTP_TRACE("sock %d deadline (%s) have=%zu", clientSocket, headParsed ? "body" : "head", rawData.size());
            return false;
        }
        const int waitMs = static_cast<int>(
            std::chrono::duration_cast<std::chrono::milliseconds>(deadline - now).count()) + 1;
        bool readable = false;
        const int ready = os::WaitReadable(&clientSocket, &readable, 1, waitMs);
        if (ready < 0) return false;
        if (ready == 0) continue; // the loop re-checks the deadline

        const long n = os::Receive(clientSocket, buf, sizeof(buf));
        if (n <= 0) { HTTP_TRACE("sock %d recv=%lld err=%d have=%zu", clientSocket, (long long)n, os::LastSocketError(), rawData.size()); break; }
        rawData.append(buf, static_cast<size_t>(n));

        if (!headParsed) {
            headerEnd = rawData.find("\r\n\r\n");
            if (headerEnd == std::string::npos) continue;
            if (!ParseRequestHead(rawData.substr(0, headerEnd), req, contentLength, hasContentLength)) return false;
            if (contentLength > MAX_REQUEST_SIZE) return false;
            headParsed = true;
            // Bodyless methods (GET/HEAD/DELETE/OPTIONS) have no entity body,
            // so we must NOT wait for one - an SSE GET typically omits
            // Content-Length and would otherwise hang until the deadline.
            bodyless = (req.method == "GET" || req.method == "HEAD" || req.method == "DELETE" || req.method == "OPTIONS");
        }
        if (bodyless) break;

        // With a declared length, stop once the full body has arrived.
        // Without one (a body method that omits Content-Length), keep
        // draining until the peer half-closes (recv → 0) or we hit the cap -
        // breaking early here truncates a body split across TCP segments.
        if (hasContentLength && rawData.size() >= headerEnd + 4 + contentLength) break;
    }

    if (!headParsed) return false;

    // Extract body using Content-Length if available, otherwise use remaining data
    const size_t bodyStart = headerEnd + 4;
    if (bodyStart < rawData.size()) {
        if (hasContentLength) {
            req.body = rawData.substr(bodyStart, contentLength);
        } else {
            req.body = rawData.substr(bodyStart);
        }
    }

    return true;
}

// Test-only idle connections (#693 L3): held open, never written to.
namespace {
std::mutex g_idleTestMutex;
std::vector<int> g_idleTestSockets;
}

int HTTPServer::OpenIdleConnectionsForTests(int port, int count) {
    int opened = 0;
    for (int i = 0; i < count; ++i) {
        const int sock = os::ConnectLoopback(port);
        if (sock == os::kNoSocket) break;
        std::lock_guard<std::mutex> lock(g_idleTestMutex);
        g_idleTestSockets.push_back(sock);
        ++opened;
    }
    return opened;
}

void HTTPServer::CloseIdleConnectionsForTests() {
    std::lock_guard<std::mutex> lock(g_idleTestMutex);
    for (int sock : g_idleTestSockets) os::CloseSocket(sock);
    g_idleTestSockets.clear();
}

void HTTPServer::SendHTTPResponse(int clientSocket, const HTTPServerResponse& resp) {
    std::ostringstream oss;
    oss << "HTTP/1.1 " << resp.statusCode << " ";

    // Status text
    switch (resp.statusCode) {
        case 200: oss << "OK"; break;
        case 202: oss << "Accepted"; break;
        case 204: oss << "No Content"; break;
        case 400: oss << "Bad Request"; break;
        case 401: oss << "Unauthorized"; break;
        case 403: oss << "Forbidden"; break;
        case 404: oss << "Not Found"; break;
        case 405: oss << "Method Not Allowed"; break;
        case 406: oss << "Not Acceptable"; break;
        case 500: oss << "Internal Server Error"; break;
        case 503: oss << "Service Unavailable"; break;
        default: oss << "Unknown"; break;
    }
    oss << "\r\n";

    // Headers
    if (!resp.contentType.empty()) {
        oss << "Content-Type: " << resp.contentType << "\r\n";
    }
    oss << "Content-Length: " << resp.body.size() << "\r\n";
    // No blanket `Access-Control-Allow-Origin: *`. The JS handler echoes the
    // validated browser Origin (with Vary: Origin) via resp.headers when it
    // passes the allowlist; CLI clients get no CORS header.
    oss << "Connection: close\r\n";

    for (const auto& [key, value] : resp.headers) {
        oss << key << ": " << value << "\r\n";
    }

    oss << "\r\n";
    oss << resp.body;

    std::string data = oss.str();
    const bool ok = os::SendAll(clientSocket, data.c_str(), data.size());
    HTTP_TRACE("sock %d send status=%d bytes=%zu ok=%d err=%d", clientSocket, resp.statusCode, data.size(), ok ? 1 : 0, ok ? 0 : os::LastSocketError());
}

// SSE (Server-Sent Events)

void HTTPServer::SendSSEHeaders(int clientSocket, const HTTPServerResponse& resp) {
    std::ostringstream oss;
    oss << "HTTP/1.1 200 OK\r\n";
    oss << "Content-Type: text/event-stream\r\n";
    oss << "Cache-Control: no-cache\r\n";
    oss << "Connection: keep-alive\r\n";
    // CORS echo (if any) is supplied by the JS handler via resp.headers — no `*`.

    for (const auto& [key, value] : resp.headers) {
        oss << key << ": " << value << "\r\n";
    }

    oss << "\r\n";
    // Prime the stream: a reconnect-delay hint plus a comment line so the
    // client (and any intermediary) sees the stream is live before the first
    // real event, and flushes the response headers.
    oss << "retry: 3000\n";
    oss << ": connected\n\n";

    std::string data = oss.str();
    // Full write: a partial header flush would desync the SSE stream.
    os::SendAll(clientSocket, data.c_str(), data.size());
}

void HTTPServer::MaybeSendKeepAlive() {
    // Push a comment ping to idle SSE streams every ~15s so they aren't reaped
    // by the peer / intermediaries. Pruned like PushSSEEvent. Called each frame
    // from ProcessPending (cheap steady_clock check).
    std::lock_guard<std::mutex> lock(_sseMutex);
    if (_sseConnections.empty()) return;

    auto now = std::chrono::steady_clock::now();
    if (now - _lastKeepAlive < std::chrono::seconds(15)) return;
    _lastKeepAlive = now;

    static const std::string ping = ": keep-alive\n\n";
    std::vector<int> alive;
    alive.reserve(_sseConnections.size());
    for (int sock : _sseConnections) {
        if (os::SendAll(sock, ping.c_str(), ping.size())) {
            alive.push_back(sock);
        } else {
            os::CloseSocket(sock);
        }
    }
    _sseConnections.swap(alive);
}

int HTTPServer::PushSSEEvent(const std::string& data) {
    std::lock_guard<std::mutex> lock(_sseMutex);

    // Format as SSE with a monotonic event id: "id: <n>\ndata: <json>\n\n".
    // The id lets a client track stream position and echo Last-Event-ID on
    // reconnect (replay isn't implemented yet, but the wire format is ready).
    uint64_t id = ++_sseEventId;
    std::string event = "id: " + std::to_string(id) + "\ndata: " + data + "\n\n";

    std::vector<int> alive;
    alive.reserve(_sseConnections.size());

    for (int sock : _sseConnections) {
        // Full write or drop: a partial frame (send returning < size) corrupts
        // the event stream, so SendAll loops to completion and reports failure;
        // SO_SNDTIMEO bounds a stalled consumer so this can't hang the main
        // thread. A failed/disconnected client is pruned.
        if (os::SendAll(sock, event.c_str(), event.size())) {
            alive.push_back(sock);
        } else {
            os::CloseSocket(sock);
        }
    }

    _sseConnections.swap(alive);
    return static_cast<int>(_sseConnections.size());
}

int HTTPServer::GetSSEConnectionCount() const {
    std::lock_guard<std::mutex> lock(_sseMutex);
    return static_cast<int>(_sseConnections.size());
}

int HTTPServer::CloseSSEConnections() {
    std::lock_guard<std::mutex> lock(_sseMutex);
    const int closed = static_cast<int>(_sseConnections.size());
    for (int sock : _sseConnections) {
        os::CloseSocket(sock);
    }
    _sseConnections.clear();
    return closed;
}

} // namespace magerie
