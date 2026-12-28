#pragma once

// The App Link's listener (docs/design/app-link.md): loopback TCP, one JSON
// message a line on a plain socket, or one a text frame on a WebSocket
// (`GET /link`). The protocol (the handshake, who may send, recording) is
// JS's (js/src/voice/link.ts): this only moves messages.
//
// One thread polls the listener and every connection; each opened
// connection, message and close is posted to the main thread
// (MainThreadQueue). Send and Close are called on the main thread.

#include <cstdint>
#include <functional>
#include <memory>
#include <string>

namespace magerie {

struct LinkEvent {
    enum class Kind { Open, Message, Close };
    Kind kind = Kind::Message;
    uint64_t conn = 0;
    // Message: the JSON text. Close: why, when it was not the peer's own.
    std::string text;
    // Open: "line" or "ws"; a WebSocket's Origin header ("" when none).
    std::string mode;
    std::string origin;
};

class LinkServer {
public:
    using Handler = std::function<void(const LinkEvent&)>;

    // Listens on the first free loopback port of [first, last] (0, 0: one the
    // OS picks), and writes `<dir>/<pid>.json` (the port and a fresh token,
    // readable by this user only) when `dir` is not empty. Null, with why in
    // *error, when no port is free. `handler` runs on the main thread.
    static std::unique_ptr<LinkServer> Start(int first, int last, const std::string& dir, Handler handler, std::string* error);

    virtual ~LinkServer() = default;
    virtual int Port() const = 0;
    virtual const std::string& Token() const = 0;
    // One message to a connection, framed for its kind. False when it is gone
    // or the send failed (then it is closed).
    virtual bool Send(uint64_t conn, const std::string& text) = 0;
    virtual void Close(uint64_t conn) = 0;
};

} // namespace magerie
