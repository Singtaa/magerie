#pragma once

#include <string>
#include <functional>
#include <memory>

namespace magerie {

// Callback types for WebSocket events.
// All callbacks are invoked on the main thread (safe for JS interop).
using WSOpenCallback = std::function<void()>;
using WSMessageCallback = std::function<void(const std::string& text)>;
using WSCloseCallback = std::function<void(int code, const std::string& reason)>;
using WSErrorCallback = std::function<void(const std::string& error)>;

// Platform-agnostic WebSocket client interface.
// Single persistent connection with event callbacks.
class IWebSocketClient {
public:
    virtual ~IWebSocketClient() = default;

    // Connect to the given WebSocket URL (ws:// or wss://).
    //
    // MUST NOT block (#402): implementations run the entire handshake (DNS,
    // TCP, TLS, HTTP upgrade) off the calling thread and report the outcome
    // via onOpen / onError (+ onClose). Connect is called from the JS thread
    // (WebSocketBindings), where a synchronous handshake against a slow or
    // unreachable host would freeze the UI for the whole timeout (~60s).
    // Callbacks fire on the main thread.
    virtual void Connect(const std::string& url) = 0;

    // Send a text message. No-op if not connected.
    virtual void Send(const std::string& text) = 0;

    // Close the connection gracefully.
    virtual void Close(int code = 1000, const std::string& reason = "") = 0;

    // Check if the connection is currently open.
    virtual bool IsConnected() const = 0;

    WSOpenCallback onOpen;
    WSMessageCallback onMessage;
    WSCloseCallback onClose;
    WSErrorCallback onError;
};

// Factory — returns the platform-specific implementation.
std::unique_ptr<IWebSocketClient> CreateWebSocketClient();

} // namespace magerie
