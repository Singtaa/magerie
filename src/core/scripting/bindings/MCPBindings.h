#pragma once

#include "scripting/JSRuntime.h"
#include <chrono>
#include <memory>
#include <functional>
#include <optional>

namespace magerie {

class HTTPServer;

// Per-runtime state for MCP bindings, owned by the JSRuntime
struct MCPBindingState {
    static constexpr const char* kName = "MCPBindingState";
    std::unique_ptr<HTTPServer> server;

    // JS callback for handling incoming requests
    JSContext* handlerCtx = nullptr;
    ::JSValue handlerCallback = JS_UNDEFINED;

    // Both out of line: HTTPServer is complete only in MCPBindings.cpp.
    MCPBindingState();
    ~MCPBindingState();
};

class MCPBindings {
public:
    static void Register(JSRuntime& runtime, JSValue& magerieNS);
    // The main loop's two calls into the agent server (App::Update and
    // App::Service): serve the requests the server thread queued (true when
    // any ran), and the server's next deadline. Both are no-ops with no
    // runtime or no server.
    static bool ProcessPending(JSRuntime* runtime);
    static std::optional<std::chrono::steady_clock::time_point> NextDeadline(JSRuntime* runtime);
};

} // namespace magerie
