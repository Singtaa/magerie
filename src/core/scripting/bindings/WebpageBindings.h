#pragma once

#include "scripting/JSRuntime.h"

#include <cstdint>
#include <map>
#include <memory>

namespace magerie {

// Per-runtime state for magerie.webpage (#1089): the callbacks of renders in
// flight. The renderer is process-wide and outlives a reload, so the state's
// end cancels this runtime's renders and frees their callbacks while the
// context is alive; a late completion finds its id gone and returns.
struct WebpageBindingState {
    static constexpr const char* kName = "WebpageBindingState";
    JSContext* ctx = nullptr;
    std::map<uint64_t, ::JSValue> callbacks;
    // False once this state is gone: a playing take's answer (TakePlayer::
    // AskWebRender), which the player may still hold, then calls nothing.
    std::shared_ptr<bool> alive = std::make_shared<bool>(true);

    WebpageBindingState() = default;
    ~WebpageBindingState();
    WebpageBindingState(const WebpageBindingState&) = delete;
    WebpageBindingState& operator=(const WebpageBindingState&) = delete;
};

class WebpageBindings {
public:
    static void Register(JSRuntime& runtime, JSValue& magerieNS);
};

// The proxy's test hooks (WebProxyTestBindings.cpp); Register calls it.
void RegisterWebProxyTestAPIs(JSRuntime& runtime, JSValue& webpage);

} // namespace magerie
