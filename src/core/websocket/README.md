# websocket/

Platform-agnostic WebSocket client abstraction. Powers the JS `magerie.ws` surface (`scripting/bindings/WebSocketBindings.cpp`, declared in `js/src/magerie-services.d.ts`). No production JS consumer today (the former chat client that used it was removed); `js/tests/websocket-nonblocking.test.tsx` keeps it verified.

## Public API

Defined in `WebSocketClient.h`:

```cpp
class IWebSocketClient {
public:
    virtual void Connect(const std::string& url) = 0;     // ws:// or wss://
    virtual void Send(const std::string& text) = 0;        // no-op if not connected
    virtual void Close(int code = 1000, const std::string& reason = "") = 0;
    virtual bool IsConnected() const = 0;

    WSOpenCallback    onOpen;
    WSMessageCallback onMessage;   // (const std::string& text)
    WSCloseCallback   onClose;     // (int code, const std::string& reason)
    WSErrorCallback   onError;     // (const std::string& error)
};

std::unique_ptr<IWebSocketClient> CreateWebSocketClient();
```

All callbacks are marshalled to the main thread before firing, so JS interop is safe.

## Platform implementations

- **macOS:** `NSURLSessionWebSocketTask` in `src/platform/apple/shared/AppleWebSocketClient.mm`
- **Windows:** WinHTTP WebSocket APIs in `src/platform/windows/WindowsWebSocketClient.cpp`

## Files

| File | Purpose |
|------|---------|
| `WebSocketClient.h` | `IWebSocketClient` interface and callback typedefs |
