#pragma once

#include "scripting/JSRuntime.h"
#include <cstdint>
#include <map>
#include <memory>

namespace magerie {

// A JS callback hooked to the Settings change listeners. ctx is null once
// released; the hook holds it weakly.
struct SettingsSubscriber {
    JSContext* ctx = nullptr;
    ::JSValue callback = JS_UNDEFINED;

    SettingsSubscriber() = default;
    SettingsSubscriber(const SettingsSubscriber&) = delete;
    SettingsSubscriber& operator=(const SettingsSubscriber&) = delete;
    ~SettingsSubscriber() { Release(); }
    void Release() {
        if (ctx && !JS_IsUndefined(callback)) JS_FreeValue(ctx, callback);
        ctx = nullptr;
        callback = JS_UNDEFINED;
    }
};

// Per-runtime state for the `magerie.settings.*` bindings, owned by the
// JSRuntime. Owns this window's JS subscriber (subscribe: one per runtime). Settings is one process-wide
// store, and each App's subscriber is its own change listener on it, keyed
// by the subscriber itself (Settings::AddOnChange, #748 follow-up), so
// every window hears every change and hooks and unhooks only its own.
struct SettingsBindingState {
    static constexpr const char* kName = "SettingsBindingState";
    JSContext* ctx = nullptr;
    std::shared_ptr<SettingsSubscriber> subscriber;
    // Tests: subscribers standing in for other windows' Apps, by id
    // (_subscribeAsOtherWindowForTests).
    std::map<int32_t, std::shared_ptr<SettingsSubscriber>> otherWindowsForTests;
    int32_t nextOtherWindowId = 1;

    SettingsBindingState() = default;
    // Unhooks and frees the subscribers while the context is alive
    // (App::TearDownJavaScript).
    ~SettingsBindingState();
    SettingsBindingState(const SettingsBindingState&) = delete;
    SettingsBindingState& operator=(const SettingsBindingState&) = delete;
};

class SettingsBindings {
public:
    // Register `magerie.settings.*` on the magerie object.
    static void Register(JSRuntime& runtime, JSValue& magerie);
};

}  // namespace magerie
