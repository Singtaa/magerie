#pragma once

extern "C" {
#include "quickjs.h"
}
#include <string>
#include <functional>

namespace magerie {

// Forward declaration
class JSRuntime;

// RAII wrapper for QuickJS values
class JSValue {
    JSContext* _ctx = nullptr;
    ::JSValue _value = JS_UNDEFINED;

public:
    JSValue() = default;

    JSValue(JSContext* ctx, ::JSValue value)
        : _ctx(ctx), _value(value) {}

    ~JSValue() {
        if (_ctx && !JS_IsUndefined(_value)) {
            JS_FreeValue(_ctx, _value);
        }
    }

    // Move semantics
    JSValue(JSValue&& other) noexcept
        : _ctx(other._ctx), _value(other._value) {
        other._ctx = nullptr;
        other._value = JS_UNDEFINED;
    }

    JSValue& operator=(JSValue&& other) noexcept {
        if (this != &other) {
            if (_ctx && !JS_IsUndefined(_value)) {
                JS_FreeValue(_ctx, _value);
            }
            _ctx = other._ctx;
            _value = other._value;
            other._ctx = nullptr;
            other._value = JS_UNDEFINED;
        }
        return *this;
    }

    // No copying
    JSValue(const JSValue&) = delete;
    JSValue& operator=(const JSValue&) = delete;

    // Duplicate (increment reference)
    JSValue Dup() const {
        if (_ctx) {
            return JSValue(_ctx, JS_DupValue(_ctx, _value));
        }
        return JSValue();
    }

    // Access raw value (for passing to QuickJS APIs)
    ::JSValue Raw() const { return _value; }
    JSContext* Context() const { return _ctx; }

    // Release ownership (caller takes responsibility for freeing)
    ::JSValue Release() {
        ::JSValue v = _value;
        _value = JS_UNDEFINED;
        _ctx = nullptr;
        return v;
    }

    // Type checks
    bool IsUndefined() const { return JS_IsUndefined(_value); }
    bool IsNull() const { return JS_IsNull(_value); }
    bool IsException() const { return JS_IsException(_value); }
    bool IsBool() const { return JS_IsBool(_value); }
    bool IsNumber() const { return JS_IsNumber(_value); }
    bool IsString() const { return JS_IsString(_value); }
    bool IsObject() const { return JS_IsObject(_value); }
    bool IsArray() const { return JS_IsArray(_value); }
    bool IsFunction() const { return JS_IsFunction(_ctx, _value); }

    // Conversions
    bool ToBool() const {
        return JS_ToBool(_ctx, _value) != 0;
    }

    double ToNumber() const {
        double result;
        JS_ToFloat64(_ctx, &result, _value);
        return result;
    }

    int32_t ToInt32() const {
        int32_t result;
        JS_ToInt32(_ctx, &result, _value);
        return result;
    }

    std::string ToString() const {
        if (!_ctx) return "";
        const char* str = JS_ToCString(_ctx, _value);
        if (!str) return "";
        std::string result(str);
        JS_FreeCString(_ctx, str);
        return result;
    }

    // Property access
    JSValue GetProperty(const std::string& name) const {
        if (!_ctx) return JSValue();
        return JSValue(_ctx, JS_GetPropertyStr(_ctx, _value, name.c_str()));
    }

    void SetProperty(const std::string& name, JSValue value) {
        if (_ctx) {
            JS_SetPropertyStr(_ctx, _value, name.c_str(), value.Release());
        }
    }

    // Array access
    JSValue GetIndex(uint32_t index) const {
        if (!_ctx) return JSValue();
        return JSValue(_ctx, JS_GetPropertyUint32(_ctx, _value, index));
    }

    uint32_t GetLength() const {
        auto len = GetProperty("length");
        return static_cast<uint32_t>(len.ToInt32());
    }

    // Call as function
    JSValue Call(JSValue thisVal, int argc, JSValue* argv) const;
};

} // namespace magerie
