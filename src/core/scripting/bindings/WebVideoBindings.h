#pragma once

#include "scripting/JSRuntime.h"

#include <map>

namespace magerie {

class WebVideoHost;

// Per-runtime state for magerie.webVideo: the event callbacks of the players
// this runtime opened. The players live in the App's WebVideoHost, which
// outlives a reload, so the state's end closes them, unhooks the host's
// element lookup and event sink, and frees the callbacks while the context
// is alive.
struct WebVideoBindingState {
    static constexpr const char* kName = "WebVideoBindingState";
    JSContext* ctx = nullptr;
    WebVideoHost* host = nullptr;
    std::map<int, ::JSValue> callbacks;

    WebVideoBindingState() = default;
    ~WebVideoBindingState();
    WebVideoBindingState(const WebVideoBindingState&) = delete;
    WebVideoBindingState& operator=(const WebVideoBindingState&) = delete;
};

class WebVideoBindings {
public:
    static void Register(JSRuntime& runtime, JSValue& magerieNS);
};

} // namespace magerie
