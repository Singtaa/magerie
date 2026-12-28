#include "scripting/JSBoundary.h"

#include <cstdio>
#include <deque>
#include <exception>
#include <map>
#include <new>
#include <string>
#include <utility>

namespace magerie {

namespace {

// One entry per distinct (function, name). QuickJS hands the index back as
// the function's `magic`, so one trampoline serves every guarded function.
// A deque, so an entry stays put while its function runs and registers more.
struct Entry {
    JSCFunction* fn = nullptr;
    JSCFunctionData* fnData = nullptr;
    std::string name;
};

std::deque<Entry>& Table() {
    static std::deque<Entry> table;
    return table;
}

int IndexFor(void* fn, const char* name, Entry entry) {
    static std::map<std::pair<void*, std::string>, int> index;
    std::string key = name ? name : "";
    auto it = index.find({fn, key});
    if (it != index.end()) return it->second;
    entry.name = key;
    Table().push_back(std::move(entry));
    const int i = static_cast<int>(Table().size() - 1);
    index.emplace(std::make_pair(fn, std::move(key)), i);
    return i;
}

::JSValue Trampoline(JSContext* ctx, ::JSValueConst thisVal, int argc, ::JSValueConst* argv, int magic) {
    const Entry& e = Table()[static_cast<size_t>(magic)];
    try {
        return e.fn(ctx, thisVal, argc, argv);
    } catch (...) {
        return ThrowFromNative(ctx, e.name.c_str());
    }
}

::JSValue DataTrampoline(JSContext* ctx, ::JSValueConst thisVal, int argc, ::JSValueConst* argv, int magic,
                         ::JSValueConst* data) {
    const Entry& e = Table()[static_cast<size_t>(magic)];
    try {
        return e.fnData(ctx, thisVal, argc, argv, 0, data);
    } catch (...) {
        return ThrowFromNative(ctx, e.name.c_str());
    }
}

JSCFunctionEnum MagicTwin(JSCFunctionEnum cproto) {
    switch (cproto) {
        case JS_CFUNC_constructor: return JS_CFUNC_constructor_magic;
        case JS_CFUNC_constructor_or_func: return JS_CFUNC_constructor_or_func_magic;
        default: return JS_CFUNC_generic_magic;
    }
}

}  // namespace

::JSValue NewGuardedCFunction(JSContext* ctx, JSCFunction* fn, const char* name, int length,
                              JSCFunctionEnum cproto) {
    Entry entry;
    entry.fn = fn;
    const int magic = IndexFor(reinterpret_cast<void*>(fn), name, std::move(entry));
    JSCFunctionType ft;
    ft.generic_magic = Trampoline;
    return JS_NewCFunction2(ctx, ft.generic, name, length, MagicTwin(cproto), magic);
}

::JSValue NewGuardedCFunctionData(JSContext* ctx, JSCFunctionData* fn, const char* name, int length,
                                  int dataLen, ::JSValueConst* data) {
    Entry entry;
    entry.fnData = fn;
    const int magic = IndexFor(reinterpret_cast<void*>(fn), name, std::move(entry));
    return JS_NewCFunctionData(ctx, DataTrampoline, length, magic, dataLen, data);
}

::JSValue ThrowFromNative(JSContext* ctx, const char* name) noexcept {
    const char* n = (name && *name) ? name : "(native)";
    try {
        throw;
    } catch (const std::bad_alloc&) {
        std::fprintf(stderr, "[js-boundary] %s: out of memory\n", n);
        return JS_ThrowOutOfMemory(ctx);
    } catch (const std::exception& e) {
        std::fprintf(stderr, "[js-boundary] %s threw: %s\n", n, e.what());
        return JS_ThrowInternalError(ctx, "%s: %s", n, e.what());
    } catch (...) {
        std::fprintf(stderr, "[js-boundary] %s threw a non-std exception\n", n);
        return JS_ThrowInternalError(ctx, "%s: native exception", n);
    }
}

}  // namespace magerie
