#pragma once

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <functional>
#include <memory>
#include <mutex>
#include <optional>
#include <queue>
#include <string>
#include <thread>
#include <unordered_map>
#include <vector>

namespace magerie {

/**
 * Minimal HTTP server for MCP transport.
 * Listens on localhost only. Handles POST requests with JSON bodies.
 *
 * Thread model:
 *   - Accept thread: listens for connections, hands each accepted socket to a
 *     worker (never reads inline, so a slow client can't stall accept).
 *   - Worker pool: reads + parses each request, then queues it for the main
 *     thread. A bounded total-read deadline drops slowloris connections.
 *   - Main thread: runs the JS handler + writes responses via ProcessPending.
 *
 * Usage:
 *   HTTPServer server(7896, [](const HTTPServerRequest& req) -> HTTPServerResponse {
 *       return { 200, "application/json", "{\"result\":\"ok\"}" };
 *   });
 *   server.Start();
 *   // In frame loop: server.ProcessPending();
 *   server.Stop();
 */

struct HTTPServerRequest {
    /** Server-assigned id, unique per request for the server's lifetime.
     *  A handler that returns `deferred` completes the request later by
     *  passing this id to CompleteDeferred(). */
    uint64_t requestId = 0;
    std::string method;
    std::string path;
    std::string body;
    std::string contentType;
    /** Origin request header — empty if not present. Used by the handler to reject
     *  DNS rebinding attacks. Browsers set this automatically; CLI clients typically don't. */
    std::string origin;
    /** Host request header — empty if not present. Second DNS-rebinding guard: a
     *  rebound page sends its own hostname here, which the handler rejects. */
    std::string host;
    /** Accept request header, empty if not present. Negotiates
     *  application/json vs text/event-stream (SSE) per the MCP spec. */
    std::string accept;
    /** Mcp-Session-Id request header — empty if not present. The handler
     *  validates it against the active-session set (404 on unknown). */
    std::string mcpSessionId;
    /** MCP-Protocol-Version request header — empty if not present. */
    std::string mcpProtocolVersion;
    /** Authorization request header — empty if not present. The handler
     *  requires a "Bearer <token>" value matching the server token. */
    std::string authorization;
};

struct HTTPServerResponse {
    int statusCode = 200;
    std::string contentType = "application/json";
    std::string body;
    // Extra headers (e.g., Mcp-Session-Id)
    std::vector<std::pair<std::string, std::string>> headers;
    // If true, keep connection open for Server-Sent Events streaming.
    // Initial headers are sent but socket stays open for PushSSEEvent().
    bool isSSE = false;
    // If true, no response is written yet: the socket is parked and the
    // handler completes it later via CompleteDeferred(requestId, resp).
    // Lets a JS tool run async work (bakes, waits) without blocking the
    // main thread. Parked sockets are bounded (MAX_DEFERRED) and swept
    // after DEFERRED_TIMEOUT as a backstop; the JS layer enforces its own
    // shorter timeout with a well-formed JSON-RPC error.
    bool deferred = false;
};

class HTTPServer {
public:
    /**
     * Handler called on the MAIN THREAD to process a request.
     * Must return synchronously.
     */
    using RequestHandler = std::function<HTTPServerResponse(const HTTPServerRequest&)>;

    HTTPServer(int port, RequestHandler handler);
    ~HTTPServer();

    /** Start listening on localhost:port. Returns true on success. */
    bool Start();

    /** Stop the server and close all connections. */
    void Stop();

    /**
     * Process pending requests on the main thread.
     * Call this from App::Update() each frame.
     * Returns true if any requests were processed.
     */
    bool ProcessPending();

    // Any thread: requests are queued for ProcessPending (the main-loop
    // stall detector's probe, runtime/MainLoop.h).
    bool HasPending();

    // Main thread: when ProcessPending next has timed work even if no request
    // arrives (a parked request's timeout, the SSE keep-alive). nullopt =
    // none. Folded into App::NextDeadline so the loop wakes for it.
    std::optional<std::chrono::steady_clock::time_point> NextDeadline();

    /** Get the port the server is listening on. */
    int GetPort() const { return _port; }

    /** Check if the server is running. */
    bool IsRunning() const { return _running.load(); }

    /**
     * Push an SSE event to all connected SSE clients.
     * Data is sent as "data: <data>\n\n". Disconnected clients are pruned.
     * Returns the number of clients that received the event.
     */
    int PushSSEEvent(const std::string& data);

    /** Get the number of active SSE connections. */
    int GetSSEConnectionCount() const;

    /** Close every open SSE stream (the server keeps running). Returns how
     *  many were closed. The agent server going shell-only uses it (#714):
     *  a stream opened while public must not keep receiving events. */
    int CloseSSEConnections();

    /** The agent server keeps the OS from throttling the app while an agent
     *  drives it (core/power/UserActivity.h). onQueued runs on the worker
     *  thread just before a request is queued (or refused as busy), so it
     *  must be cheap and thread-safe. beforeDispatch runs on the main thread
     *  in ProcessPending, before the first handler of a non-empty batch: a
     *  request it sees was always preceded by its onQueued. Set before Start. */
    void SetOnRequestQueued(std::function<void()> onQueued) { _onRequestQueued = std::move(onQueued); }
    void SetBeforeDispatch(std::function<void()> beforeDispatch) { _beforeDispatch = std::move(beforeDispatch); }

    /**
     * Complete a request that a handler deferred: writes the
     * response and closes the parked socket. Main thread only (same thread
     * that runs handlers). Returns false when the id is unknown (already
     * completed, swept by the timeout backstop, or never deferred).
     */
    bool CompleteDeferred(uint64_t requestId, const HTTPServerResponse& resp);

    /** Number of currently parked (deferred) requests. */
    int GetDeferredCount() const;

    /**
     * Parse a request HEAD: the bytes before the blank line, without the
     * trailing CRLFCRLF. Strict on purpose (#693 L1): CRLF line endings only
     * (a bare CR, LF or NUL is malformed), no obs-fold continuation lines,
     * one header per line, and Host / Origin / Authorization / Content-Length
     * / Mcp-Session-Id at most once each; any Transfer-Encoding is refused
     * (bodies are length-delimited). Fills `req`'s method, path and known
     * headers and sets `contentLength` (0 when absent). Returns false on
     * anything malformed, which the caller answers with 400. Pure; public so
     * the test surface can drive it without a socket.
     */
    static bool ParseRequestHead(const std::string& head, HTTPServerRequest& req,
                                 size_t& contentLength, bool& hasContentLength);

    /** Test-only (#693 L3): open `count` TCP connections to 127.0.0.1:port
     *  that send nothing and stay open until CloseIdleConnectionsForTests().
     *  Returns how many connected. */
    static int OpenIdleConnectionsForTests(int port, int count);
    static void CloseIdleConnectionsForTests();

    // Non-copyable
    HTTPServer(const HTTPServer&) = delete;
    HTTPServer& operator=(const HTTPServer&) = delete;

private:
    struct PendingRequest {
        HTTPServerRequest request;
        int clientSocket;
    };

    void AcceptLoop();
    void WorkerLoop();
    void HandleConnection(int clientSocket);
    bool ParseHTTPRequest(int clientSocket, HTTPServerRequest& req);
    void SendHTTPResponse(int clientSocket, const HTTPServerResponse& resp);
    void SendSSEHeaders(int clientSocket, const HTTPServerResponse& resp);

    int _port;
    RequestHandler _handler;
    std::function<void()> _onRequestQueued;
    std::function<void()> _beforeDispatch;
    std::atomic<bool> _running{false};
    int _probe = 0;   // mainloop::RegisterPendingProbe id (while running)
    int _serverSocket = -1;
    int _serverSocket6 = -1;  // [::1] on the same port (H1); -1 on a host with no IPv6 loopback
    std::thread _acceptThread;
    std::vector<std::thread> _workerThreads;

    // Accepted sockets awaiting a worker (accept thread → worker pool).
    // Bounded; the accept thread drops new sockets when full so it never blocks.
    std::mutex _acceptedMutex;
    std::condition_variable _acceptedCv;
    std::queue<int> _acceptedSockets;

    // Pending requests queued from worker threads → main thread
    std::mutex _pendingMutex;
    std::vector<PendingRequest> _pendingRequests;

    // Active SSE connections (managed on main thread)
    mutable std::mutex _sseMutex;
    std::vector<int> _sseConnections;

    // Deferred (parked) request sockets: requestId → socket + park time.
    // Touched on the main thread (ProcessPending / CompleteDeferred) and in
    // Stop(); the mutex covers the Stop-from-destructor path.
    struct DeferredEntry {
        int clientSocket;
        std::chrono::steady_clock::time_point since;
    };
    mutable std::mutex _deferredMutex;
    std::unordered_map<uint64_t, DeferredEntry> _deferred;
    std::atomic<uint64_t> _nextRequestId{1};
    void SweepDeferredTimeouts();

    // SSE resumability (light): a monotonic event id prefixes every data event
    // (so clients can track position / send Last-Event-ID), and a periodic
    // keep-alive comment is pushed so idle streams aren't reaped.
    std::atomic<uint64_t> _sseEventId{0};
    std::chrono::steady_clock::time_point _lastKeepAlive{};
    void MaybeSendKeepAlive();
};

} // namespace magerie
