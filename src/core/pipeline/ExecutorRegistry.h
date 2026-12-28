#pragma once

// ExecutorRegistry: native node executors (AGR P3.2, spec C3, #305).
//
// One registry, keyed by node type. The binding-layer executor callback
// consults it FIRST: a registered-and-enabled type executes natively on
// this thread (no QuickJS dispatch); everything else runs its JS
// executor. JS keeps the node DEFINITION (ports / params / UI) either way.
//
// Each native executor replicates its JS counterpart's semantics
// byte-exactly (#305 item 3.1): the A/B parity test in
// js/tests/native-executor-registry.test.tsx toggles the revert flag and
// compares pixels.
//
// Per-kernel revert flag: `SetEnabled(type, false)` reverts a single
// node type to its JS executor at runtime, exposed to JS as
// `magerie.pipeline.setNativeExecutorEnabled` for tests and emergency
// rollback.
//
// Subgraph interiors run on the native scheduler too (#322); a JS
// `execute` is only the fallback when no native executor is registered.
//
// Threading: native executors run on the eval lane (App's single-worker
// TaskQueue, AGR P3.1); JS executors are bounced to the main thread. A native
// executor never touches QuickJS and calls only the eval-lane ops listed on
// IRenderer, through TextureRegistry.

#include "pipeline/Pipeline.h"

#include <functional>
#include <string>
#include <unordered_map>

namespace magerie {

class TextureRegistry;

// Everything a native executor may touch besides the request itself.
// Deliberately small: textures + cancellation. No graph, no JS.
struct NativeExecutorContext {
    TextureRegistry*      textures = nullptr;
    // Epoch cancellation token (spec C3): long multi-dispatch executors
    // poll between dispatches and return early WITHOUT caching partials.
    std::function<bool()> isCancelled;
};

using NativeExecutor =
    std::function<ExecutorResult(const ExecuteRequest&, const NativeExecutorContext&)>;

class ExecutorRegistry {
public:
    ExecutorRegistry();
    ~ExecutorRegistry();
    ExecutorRegistry(const ExecutorRegistry&) = delete;
    ExecutorRegistry& operator=(const ExecutorRegistry&) = delete;

    void Register(const std::string& nodeType, NativeExecutor executor);
    void Unregister(const std::string& nodeType);

    // The dispatch query: non-null only when registered AND enabled.
    const NativeExecutor* FindEnabled(const std::string& nodeType) const;

    bool Has(const std::string& nodeType) const;
    void SetEnabled(const std::string& nodeType, bool enabled);
    bool IsEnabled(const std::string& nodeType) const;

private:
    struct Entry {
        NativeExecutor executor;
        bool           enabled = true;
    };
    std::unordered_map<std::string, Entry> _executors;
};

// Registers the built-in native executors. Called once at App init.
void RegisterBuiltinNativeExecutors(ExecutorRegistry& registry);

} // namespace magerie
