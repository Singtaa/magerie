#pragma once
// The bytes a binding was handed (#1093): an ArrayBuffer's, or a typed
// array's view into its buffer, borrowed for the synchronous call (the
// argument keeps its buffer alive).
//
// QuickJS's own readers throw on anything else: JS_GetArrayBuffer on a
// Uint8Array throws "ArrayBuffer object expected", JS_GetTypedArrayBuffer on
// a plain Array throws, and so does either on a detached buffer. A binding
// that probes one and falls back to another returns a good result with the
// probe's exception still pending, for the next unrelated call to find, and
// at a reload it is a root that keeps the whole runtime (#1092). ReadJSBytes
// never leaves an exception pending: what holds no bytes reads as none.
// Bindings read bytes only through it (scripts/check-js-boundary.mjs).
extern "C" {
#include "quickjs.h"
}
#include <cstddef>
#include <cstdint>

namespace magerie {

struct JSBytes {
    uint8_t* data = nullptr;   // null when the value holds no bytes (or none: an empty buffer)
    size_t size = 0;
    bool ok = false;           // an ArrayBuffer or a typed array, empty or not
    int typedArrayType = -1;   // JS_TYPED_ARRAY_*, or -1 for an ArrayBuffer
    size_t bytesPerElement = 1;
};

JSBytes ReadJSBytes(JSContext* c, ::JSValueConst value);

// JS_GetArrayBuffer's shape: the bytes, or null with *size 0.
inline uint8_t* ReadJSBytes(JSContext* c, size_t* size, ::JSValueConst value) {
    const JSBytes b = ReadJSBytes(c, value);
    *size = b.size;
    return b.data;
}

} // namespace magerie
