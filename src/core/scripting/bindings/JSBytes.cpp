#include "scripting/bindings/JSBytes.h"

namespace magerie {

JSBytes ReadJSBytes(JSContext* c, ::JSValueConst value) {
    JSBytes out;
    const bool pendingBefore = JS_HasException(c);
    if (JS_IsArrayBuffer(value)) {
        out.data = JS_GetArrayBuffer(c, &out.size, value);
        out.ok = out.data != nullptr || out.size == 0;
    } else if (JS_GetTypedArrayType(value) >= 0) {
        size_t offset = 0, length = 0, bpe = 0;
        ::JSValue buf = JS_GetTypedArrayBuffer(c, value, &offset, &length, &bpe);
        if (!JS_IsException(buf)) {
            size_t total = 0;
            uint8_t* base = JS_GetArrayBuffer(c, &total, buf);
            JS_FreeValue(c, buf);
            if (base && offset + length <= total) {
                out.data = base + offset;
                out.size = length;
                out.ok = true;
            } else if (length == 0) {
                out.ok = true;
            }
            out.typedArrayType = JS_GetTypedArrayType(value);
            out.bytesPerElement = bpe ? bpe : 1;
        }
    }
    // A detached buffer throws in either reader: it holds no bytes, and the
    // exception is ours to take. One already pending was the caller's.
    if (!pendingBefore && JS_HasException(c)) {
        JS_FreeValue(c, JS_GetException(c));
        out = JSBytes{};
    }
    if (!out.data) out.size = 0;
    return out;
}

} // namespace magerie
