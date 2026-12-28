#pragma once

#include "scripting/JSRuntime.h"
#include "storage/BlobStore.h"
#include <unordered_map>
#include <memory>

namespace magerie {

// Per-runtime state for blobstore bindings, owned by the JSRuntime
struct BlobStoreBindingState {
    static constexpr const char* kName = "BlobStoreBindingState";
    uint64_t nextStoreId = 1;
    std::unordered_map<uint64_t, std::unique_ptr<BlobStore>> stores;
    JSContext* ctx = nullptr;
    ::JSValue storeProto = JS_UNDEFINED;
    ~BlobStoreBindingState();
};

class BlobStoreBindings {
public:
    // Register all blobstore bindings on the magerie.blobstore namespace
    static void Register(JSRuntime& runtime, JSValue& magerie);
};

} // namespace magerie
