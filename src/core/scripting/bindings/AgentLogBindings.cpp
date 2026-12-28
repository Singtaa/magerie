// magerie.agentLog: the instance's log ring (runtime/AgentLog.h), read by the
// `logs` tool and written by the MCP server for each tool call.

#include "scripting/bindings/ElementBindings.h"
#include "scripting/bindings/ElementBindingsInternal.h"
#include "runtime/AgentLog.h"
#include "dialogs/DialogProvider.h"
#include "os/StderrTee.h"
#include "scripting/bindings/TestOnlyBindings.h"
#include <chrono>
#include <cstdio>
#include <string>
#include <thread>

namespace magerie {

namespace internal {

void RegisterAgentLogAPIs(JSRuntime& runtime, JSValue& magerie) {
    JSValue log = runtime.NewObject();

    // noteToolCall(text): one `tool` line (the server's record of a call).
    log.SetProperty("noteToolCall", runtime.NewFunction("noteToolCall",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc > 0) {
                if (const char* text = JS_ToCString(c, argv[0])) {
                    AgentLog::Append(AgentLog::Kind::Tool, text);
                    JS_FreeCString(c, text);
                }
            }
            return JSValue(c, JS_UNDEFINED);
        }));

    // read(since, max, kinds?): { lines: [{ seq, unixMs, kind, text }], next,
    // dropped, file }. `kinds` keeps only those kinds (names); `next` and
    // `dropped` count every kind. An empty `kinds` reads nothing.
    log.SetProperty("read", runtime.NewFunction("read",
        [](JSContext* c, int argc, ::JSValue* argv) {
            double since = 0, max = 200;
            if (argc > 0) JS_ToFloat64(c, &since, argv[0]);
            if (argc > 1) JS_ToFloat64(c, &max, argv[1]);
            unsigned kinds = AgentLog::kAllKinds;
            if (argc > 2 && JS_IsArray(argv[2])) {
                kinds = 0;
                ::JSValue lengthVal = JS_GetPropertyStr(c, argv[2], "length");
                int32_t length = 0;
                JS_ToInt32(c, &length, lengthVal);
                JS_FreeValue(c, lengthVal);
                for (int32_t i = 0; i < length; i++) {
                    ::JSValue item = JS_GetPropertyUint32(c, argv[2], static_cast<uint32_t>(i));
                    if (const char* name = JS_ToCString(c, item)) {
                        AgentLog::Kind kind;
                        if (AgentLog::KindFromName(name, kind)) kinds |= AgentLog::KindBit(kind);
                        JS_FreeCString(c, name);
                    }
                    JS_FreeValue(c, item);
                }
            }
            const AgentLog::ReadResult r = AgentLog::Read(since > 0 ? static_cast<uint64_t>(since) : 0,
                max > 0 ? static_cast<size_t>(max) : 0, kinds);
            ::JSValue lines = JS_NewArray(c);
            uint32_t out = 0;
            for (const AgentLog::Line& line : r.lines) {
                ::JSValue entry = JS_NewObject(c);
                JS_SetPropertyStr(c, entry, "seq", JS_NewFloat64(c, static_cast<double>(line.seq)));
                JS_SetPropertyStr(c, entry, "unixMs", JS_NewFloat64(c, static_cast<double>(line.unixMs)));
                JS_SetPropertyStr(c, entry, "kind", JS_NewString(c, AgentLog::KindName(line.kind)));
                JS_SetPropertyStr(c, entry, "text", JS_NewStringLen(c, line.text.data(), line.text.size()));
                JS_SetPropertyUint32(c, lines, out++, entry);
            }
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "lines", lines);
            JS_SetPropertyStr(c, obj, "next", JS_NewFloat64(c, static_cast<double>(r.next)));
            JS_SetPropertyStr(c, obj, "dropped", JS_NewFloat64(c, static_cast<double>(r.dropped)));
            const std::string file = AgentLog::FilePath();
            JS_SetPropertyStr(c, obj, "file", JS_NewStringLen(c, file.data(), file.size()));
            return JSValue(c, obj);
        }));

    // nextSeq(): the seq the next line will get.
    log.SetProperty("nextSeq", runtime.NewFunction("nextSeq",
        [](JSContext* c, int, ::JSValue*) {
            return JSValue(c, JS_NewFloat64(c, static_cast<double>(AgentLog::NextSeq())));
        }));

    // Tests: a line written to fd 2 natively, as a native fprintf is.
    // _writeStderrForTests(text, { readerDelayMs, flush }): the tee's thread
    // holds what it reads for readerDelayMs, this waits 20 ms so that thread
    // takes the line first, then FlushStderrTee when flush (a kill point's
    // order: the line must be forwarded when it returns; golden --crash, m217).
    SetTestOnlyProperty(log, "_writeStderrForTests", runtime.NewFunction("_writeStderrForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            int32_t delayMs = 0;
            bool flush = false;
            if (argc > 1 && JS_IsObject(argv[1])) {
                ::JSValue d = JS_GetPropertyStr(c, argv[1], "readerDelayMs");
                if (JS_IsNumber(d)) JS_ToInt32(c, &delayMs, d);
                JS_FreeValue(c, d);
                ::JSValue f = JS_GetPropertyStr(c, argv[1], "flush");
                flush = JS_ToBool(c, f) == 1;
                JS_FreeValue(c, f);
            }
            os::DelayStderrTeeReaderForTests(delayMs);
            if (argc > 0) {
                if (const char* text = JS_ToCString(c, argv[0])) {
                    std::fprintf(stderr, "%s\n", text);
                    std::fflush(stderr);
                    JS_FreeCString(c, text);
                }
            }
            if (delayMs > 0) std::this_thread::sleep_for(std::chrono::milliseconds(20));
            if (flush) os::FlushStderrTee();
            os::DelayStderrTeeReaderForTests(0);
            return JSValue(c, JS_UNDEFINED);
        }));
    SetTestOnlyProperty(log, "_stderrTeedForTests", runtime.NewFunction("_stderrTeedForTests",
        [](JSContext* c, int, ::JSValue*) {
            return JSValue(c, JS_NewBool(c, AgentLog::StderrTeed()));
        }));
    // Tests: the button a headless app answers an alert with
    // (UnattendedAlertAnswer), for buttons, cancelIndex, defaultIndex.
    SetTestOnlyProperty(log, "_unattendedAlertAnswerForTests", runtime.NewFunction("_unattendedAlertAnswerForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            AlertOptions opts;
            if (argc > 0 && JS_IsArray(argv[0])) {
                ::JSValue lengthVal = JS_GetPropertyStr(c, argv[0], "length");
                int32_t length = 0;
                JS_ToInt32(c, &length, lengthVal);
                JS_FreeValue(c, lengthVal);
                for (int32_t i = 0; i < length; i++) {
                    ::JSValue item = JS_GetPropertyUint32(c, argv[0], static_cast<uint32_t>(i));
                    if (const char* label = JS_ToCString(c, item)) {
                        opts.buttons.push_back(label);
                        JS_FreeCString(c, label);
                    }
                    JS_FreeValue(c, item);
                }
            }
            if (argc > 1) JS_ToInt32(c, &opts.cancelButtonIndex, argv[1]);
            if (argc > 2) JS_ToInt32(c, &opts.defaultButtonIndex, argv[2]);
            return JSValue(c, JS_NewInt32(c, UnattendedAlertAnswer(opts)));
        }));

    magerie.SetProperty("agentLog", std::move(log));
}

} // namespace internal

} // namespace magerie
