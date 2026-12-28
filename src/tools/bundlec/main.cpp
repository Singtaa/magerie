// magerie-bundlec: compiles the esbuild JS bundle to QuickJS bytecode.
//
// Usage: magerie-bundlec <input.js> <output.bin>
//
// Links the exact vendored QuickJS static lib the app links, so the
// bytecode format is guaranteed to match the engine that loads it
// (bytecode has no cross-version stability contract).
//
// JS_WRITE_OBJ_STRIP_SOURCE is load-bearing: quickjs-ng embeds the full
// source text in serialized bytecode by default (Function.prototype
// .toString support). Stripping it is the point of shipping bytecode.
// Debug info (pc2line) is intentionally kept so runtime stack traces
// still carry bundle.js line numbers.

extern "C" {
#include "quickjs.h"
}

#include <cstdio>
#include <fstream>
#include <sstream>
#include <string>

int main(int argc, char** argv) {
    if (argc != 3) {
        std::fprintf(stderr, "Usage: magerie-bundlec <input.js> <output.bin>\n");
        return 2;
    }

    std::ifstream in(argv[1], std::ios::binary);
    if (!in.is_open()) {
        std::fprintf(stderr, "magerie-bundlec: cannot open input: %s\n", argv[1]);
        return 1;
    }
    std::stringstream buf;
    buf << in.rdbuf();
    const std::string source = buf.str();
    if (source.empty()) {
        std::fprintf(stderr, "magerie-bundlec: input is empty: %s\n", argv[1]);
        return 1;
    }

    JSRuntime* rt = JS_NewRuntime();
    JSContext* ctx = JS_NewContext(rt);

    // The filename baked in here is what runtime stack traces report,
    // matching JSRuntime::Evaluate's source-path behavior.
    JSValue obj = JS_Eval(ctx, source.c_str(), source.size(), "bundle.js",
                          JS_EVAL_TYPE_GLOBAL | JS_EVAL_FLAG_COMPILE_ONLY);
    if (JS_IsException(obj)) {
        JSValue exc = JS_GetException(ctx);
        const char* msg = JS_ToCString(ctx, exc);
        std::fprintf(stderr, "magerie-bundlec: compile error: %s\n",
                     msg ? msg : "(unknown)");
        if (msg) JS_FreeCString(ctx, msg);
        JS_FreeValue(ctx, exc);
        return 1;
    }

    size_t outLen = 0;
    uint8_t* out = JS_WriteObject(ctx, &outLen, obj,
                                  JS_WRITE_OBJ_BYTECODE | JS_WRITE_OBJ_STRIP_SOURCE);
    JS_FreeValue(ctx, obj);
    if (!out || outLen == 0) {
        std::fprintf(stderr, "magerie-bundlec: JS_WriteObject failed\n");
        return 1;
    }

    std::ofstream outFile(argv[2], std::ios::binary | std::ios::trunc);
    if (!outFile.is_open()) {
        std::fprintf(stderr, "magerie-bundlec: cannot open output: %s\n", argv[2]);
        js_free(ctx, out);
        return 1;
    }
    outFile.write(reinterpret_cast<const char*>(out),
                  static_cast<std::streamsize>(outLen));
    outFile.close();
    js_free(ctx, out);
    if (!outFile) {
        std::fprintf(stderr, "magerie-bundlec: write failed: %s\n", argv[2]);
        return 1;
    }

    JS_FreeContext(ctx);
    JS_FreeRuntime(rt);

    std::fprintf(stderr, "magerie-bundlec: %s -> %s (%zu bytes)\n",
                 argv[1], argv[2], outLen);
    return 0;
}
