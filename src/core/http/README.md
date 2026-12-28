# HTTP Client

Platform-agnostic HTTP client interface for making external API requests.

## Architecture

- `HTTPClient.h` - Shared interface (`HTTPRequest`, `HTTPResponse`, `PerformHTTPRequest()`, `HTTPCancelRegistry`)
- `HTTPClient.cpp` - Platform-agnostic `HTTPCancelRegistry` implementation
- Platform implementations:
  - **macOS:** `AppleHTTPClient.mm` (NSURLSession)
  - **Windows:** `WindowsHTTPClient.cpp` (WinHTTP)

## Usage

`PerformHTTPRequest()` is **synchronous** and must be called from a TaskQueue worker thread, never the main thread. The `HTTPBindings` layer handles async dispatch via TaskQueue automatically.

## Shutdown cancellation

A long request (a multi-hundred-MB addon-model download, or a slow MCP
round-trip) parks its TaskQueue worker in the network wait. `App::Shutdown` joins workers before tearing down the JS context,
so a parked request would hang the quit. `HTTPCancelRegistry` (one per App, on
`HTTPBindingState`) fixes this: each `PerformHTTPRequest` registers a hook that
aborts its native request (`[task cancel]` on macOS, `WinHttpCloseHandle` on
Windows) and unregisters when it returns. `App::Shutdown` calls
`cancelRegistry->CancelAll()` **before** `_taskQueue.reset()`, so blocked workers
return promptly. The dropped completion is safe: `ProcessCompletions` no longer
runs during teardown, so the completion is destroyed without invoking the JS
callback. Registering after `CancelAll()` aborts immediately (returns token 0),
covering a request that starts mid-teardown. See #346.

## JS API

Exposed as `magerie.http.request(options, callback)` and `magerie.http.download(options, callbacks)` (streaming-to-file with cancel, used by the addon manager) via `src/core/scripting/bindings/HTTPBindings.cpp`; both submit to `App::GetTaskQueue()`.

## HTTP Server

`HTTPServer.h` / `HTTPServer.cpp` -- Minimal TCP server used as the MCP transport layer.

### Architecture

- **Accept thread:** polls both loopback listeners and hands each accepted socket to the worker pool; it never reads, so a slow client cannot stall accept. Past 64 queued sockets new ones are dropped.
- **Worker pool (4):** each reads and parses one request, then queues it for the main thread. Two wall-clock caps bound a read: the request HEAD within 2 s (#693: an idle socket frees its worker in seconds) and the whole request within 10 s (slowloris). Every `recv` waits in `poll()` for at most the time left.
- **Main thread:** `ProcessPending()` runs the handler and writes the response (or parks the socket for a deferred one, or keeps it for SSE). `CloseSSEConnections()` drops every kept SSE socket while the server runs on (the agent server going shell-only, #714).

This design ensures the JS handler callback runs on the main thread (required by QuickJS), while accepting connections without blocking the frame loop.

### Thread Safety

Workers hand requests to the main thread through the mutex-guarded `_pendingRequests` queue (64 max, then 503). The handler runs single-threaded on the main thread.

### Security

The server binds both loopbacks (127.0.0.1 and [::1]) only. No remote connections are accepted.

`ParseRequestHead` is strict (#693 L1): CRLF line endings only (a bare CR, LF or NUL is a 400), no obs-fold, one header per line matched by its exact name, and a second Host / Origin / Authorization / Content-Length / Mcp-Session-Id is a 400. Any Transfer-Encoding is refused; bodies are length-delimited. Origin / Host / bearer policy lives in JS (`js/src/mcp/transport.ts`).

### Windows socket gotchas

The socket calls are in `src/core/os/` (`Socket.h`, a POSIX and a Winsock body):

- `SO_RCVTIMEO` / `SO_SNDTIMEO` are a `DWORD` of milliseconds on Winsock, a
  `struct timeval` on POSIX. `os::SetSocketTimeouts` hides that. Passing a
  timeval on Windows read as a 5 ms receive timeout: the worker's first
  `recv` timed out before the request bytes landed, the socket got a 400 and
  a close, and clients saw about one request in four aborted (#618).
- The listener binds with `SO_EXCLUSIVEADDRUSE` on Windows. `SO_REUSEADDR`
  there lets a second process bind the same port next to a live listener,
  after which connections are split between them.
- `MAGERIE_HTTP_DEBUG=1` prints one stderr line per socket event (accept,
  recv failure, parse, send, close). That trace is how both of the above
  were found; reach for it before guessing at a loopback failure.

### Integration

`App::Update()` calls `HTTPServer::ProcessPending()` each frame to drain the request queue. The server is owned by `MCPBindingState` (one per app instance) and stopped automatically on destruction.
